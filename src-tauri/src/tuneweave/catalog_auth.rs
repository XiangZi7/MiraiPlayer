use super::{
    CHANGED, INVALID, Reply, credential_for, numeric_id, release_platform_account, request_for,
    require_main_window,
};
use reqwest::{Method, StatusCode};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::VecDeque,
    sync::{Mutex, MutexGuard},
    time::{Duration, Instant},
};
use tauri::{State, WebviewWindow};

const FLOW_LIFETIME: Duration = Duration::from_secs(300);
const RECENT_CANCELLATIONS: usize = 32;
const INVALID_ACTION: &str = "当前步骤不接受这项操作，请检查验证状态";
// TuneWeave 固定版本的 qrcode 渲染器以 XML 声明及 SVG 命名空间起始。
const QR_SVG_HEADER: &str = "PD94bWwgdmVyc2lvbj0iMS4wIiBzdGFuZGFsb25lPSJ5ZXMiPz48c3ZnIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2";

#[derive(Clone, Copy, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "lowercase")]
pub(crate) enum CatalogPlatform {
    Qq,
    Bilibili,
    Migu,
    Soda,
}

impl CatalogPlatform {
    // 将窗口传入的平台枚举变成固定的 TuneWeave 平台参数。
    fn name(self) -> &'static str {
        match self {
            Self::Qq => "qq",
            Self::Bilibili => "bilibili",
            Self::Migu => "migu",
            Self::Soda => "soda",
        }
    }
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum LoginAction {
    Poll,
    SubmitSms,
    SubmitImage,
    RefreshImage,
    SendSms,
    VerifyUpSms,
}

#[derive(Clone, Serialize)]
pub(crate) struct CatalogAccount {
    uid: String,
    name: String,
}

struct CatalogSession {
    account: CatalogAccount,
    // 仅原生内存保留账号凭据，查询公开资料时从不序列化它。
    credential: String,
}

#[derive(Clone, Copy)]
enum Stage {
    Qr,
    SmsCode,
    Image(ImageKind),
    QrSms { sms: bool, up_sms: bool },
}

#[derive(Clone, Copy)]
enum ImageKind {
    Arithmetic,
    Chinese,
}

struct Attempt {
    id: String,
    generation: u64,
    deadline: Instant,
    transaction: Option<String>,
    stage: Option<Stage>,
    advancing: bool,
}

#[derive(Default)]
struct AccountState {
    generation: u64,
    pending: Option<Attempt>,
    session: Option<CatalogSession>,
    confirmed_flow: Option<String>,
    cancelled: VecDeque<String>,
}

impl AccountState {
    // 网络请求开始前登记流程，关闭旧弹窗或取消尚未调度的创建都会使该流程失效。
    fn begin(&mut self, id: String) -> Result<u64, String> {
        if self.session.is_some() {
            return Err("请先退出当前平台账号".into());
        }
        if self.cancelled.contains(&id)
            || self
                .pending
                .as_ref()
                .is_some_and(|attempt| attempt.id == id)
        {
            return Err(CHANGED.into());
        }
        self.generation = self.generation.wrapping_add(1);
        self.pending = Some(Attempt {
            id,
            generation: self.generation,
            deadline: Instant::now() + FLOW_LIFETIME,
            transaction: None,
            stage: None,
            advancing: false,
        });
        Ok(self.generation)
    }

    // 每次异步返回都核对事务世代，避免切换账号或弹窗后的旧响应回写。
    fn matching(&mut self, generation: u64) -> Result<&mut Attempt, String> {
        self.pending
            .as_mut()
            .filter(|attempt| attempt.generation == generation)
            .ok_or_else(|| CHANGED.into())
    }

    // 关闭只影响同一流程。保留有限的近期取消标识，覆盖 IPC 创建和取消交叉到达。
    fn cancel(&mut self, id: String) {
        if self
            .pending
            .as_ref()
            .is_some_and(|attempt| attempt.id == id)
        {
            self.pending = None;
        }
        // 后台刚确认而窗口尚未来得及接收回执时，关闭仍能撤销这一次登录。
        if self.confirmed_flow.as_deref() == Some(&id) {
            self.confirmed_flow = None;
            self.session = None;
        }
        if !self.cancelled.contains(&id) {
            if self.cancelled.len() >= RECENT_CANCELLATIONS {
                self.cancelled.pop_front();
            }
            self.cancelled.push_back(id);
        }
    }

    // 校验已请求的世代后发布账号，确认回执只包含公开显示字段。
    fn confirm(&mut self, generation: u64, session: CatalogSession) -> Result<Value, String> {
        let id = self.matching(generation)?.id.clone();
        let view = json!({"status":"confirmed", "account":session.account});
        self.pending = None;
        self.confirmed_flow = Some(id);
        self.session = Some(session);
        Ok(view)
    }

    // 本机退出后取出旧凭据，并废弃当前流程以拒绝迟到的确认结果。
    fn logout(&mut self) -> Option<String> {
        if let Some(attempt) = self.pending.take() {
            self.cancel(attempt.id);
        }
        self.confirmed_flow = None;
        self.session.take().map(|session| session.credential)
    }
}

#[derive(Default)]
pub(crate) struct CatalogAccounts {
    qq: Mutex<AccountState>,
    bilibili: Mutex<AccountState>,
    migu: Mutex<AccountState>,
    soda: Mutex<AccountState>,
}

impl CatalogAccounts {
    // 各平台独立持有会话，只有播放器主窗口能调用这些命令。
    fn state(
        &self,
        window: &WebviewWindow,
        platform: CatalogPlatform,
    ) -> Result<MutexGuard<'_, AccountState>, String> {
        require_main_window(window)?;
        match platform {
            CatalogPlatform::Qq => &self.qq,
            CatalogPlatform::Bilibili => &self.bilibili,
            CatalogPlatform::Migu => &self.migu,
            CatalogPlatform::Soda => &self.soda,
        }
        .lock()
        .map_err(|_| CHANGED.into())
    }
}

// 渲染端只用 UUID 标记自己的操作，不接触 TuneWeave 事务标识。
fn validate_flow(id: &str) -> Result<(), String> {
    if id.len() == 36
        && id.bytes().enumerate().all(|(index, byte)| match index {
            8 | 13 | 18 | 23 => byte == b'-',
            _ => byte.is_ascii_hexdigit(),
        })
    {
        Ok(())
    } else {
        Err(INVALID_ACTION.into())
    }
}

// 启动请求只使用已知的扫码或短信方式，不接受账号别名或其他凭据模式。
fn begin_request(
    platform: CatalogPlatform,
    mode: Option<&str>,
    phone: Option<&str>,
) -> Result<(&'static str, Value), String> {
    match (platform, mode, phone) {
        (CatalogPlatform::Migu, None, Some(phone))
            if phone.len() == 11
                && phone.starts_with('1')
                && phone.bytes().all(|byte| byte.is_ascii_digit()) =>
        {
            Ok((
                "auth/challenges",
                json!({"platform":"migu","principal":phone,"method":"sms","backend":"standard","country_code":"86","credential_mode":"client"}),
            ))
        }
        (CatalogPlatform::Migu, _, _) => Err("请输入 11 位中国大陆手机号".into()),
        (CatalogPlatform::Qq, None | Some("qq" | "wechat" | "app"), None) => Ok((
            "auth/qr",
            json!({"platform":"qq","login_type":mode.unwrap_or("qq"),"credential_mode":"client"}),
        )),
        (CatalogPlatform::Bilibili | CatalogPlatform::Soda, None, None) => Ok((
            "auth/qr",
            json!({"platform":platform.name(),"credential_mode":"client"}),
        )),
        _ => Err(INVALID_ACTION.into()),
    }
}

// 事务号将进入固定路由，仅接受上游定义的短标识。
fn transaction_id(data: &Value) -> Result<&str, String> {
    data["transaction_id"]
        .as_str()
        .filter(|value| {
            !value.is_empty()
                && value.len() <= 200
                && value
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
        })
        .ok_or_else(|| INVALID.into())
}

// 返回有界的内嵌图片，只让 B 站和汽水的扫码步骤接收固定渲染器前缀的 SVG。
fn image(value: &Value, allow_qr_svg: bool) -> Option<&str> {
    let value = value.as_str().filter(|value| value.len() <= 250_000)?;
    let (kind, body) = value.split_once(',')?;
    let valid_header = match kind {
        "data:image/png;base64" => body.starts_with("iVBORw0KGgo"),
        "data:image/jpeg;base64" => body.starts_with("/9j/"),
        "data:image/svg+xml;base64" if allow_qr_svg => body.starts_with(QR_SVG_HEADER),
        _ => false,
    };
    let data = body.trim_end_matches('=');
    (valid_header
        && body.len() % 4 == 0
        && body.len() - data.len() <= 2
        && data
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'+' | b'/')))
    .then_some(value)
}

// 公开展示文字限制长度和控制字符，缺失的账号昵称回退到 UID。
fn printable(value: &Value, max_chars: usize) -> Option<&str> {
    let text = value.as_str()?.trim();
    (!text.is_empty()
        && text.len() <= max_chars * 4
        && text.chars().count() <= max_chars
        && !text.chars().any(char::is_control))
    .then_some(text)
}

// 认证响应必须属于当前平台，其他平台或带服务器账号的响应不得创建会话。
fn checked_data(reply: &Reply, platform: CatalogPlatform) -> Result<&Value, String> {
    let data = reply.data()?;
    if reply.body["meta"]["platform"] != platform.name() || !reply.body["meta"]["account"].is_null()
    {
        return Err(INVALID.into());
    }
    Ok(data)
}

// 将开始扫码返回的安全图片与可选到期时间作为首个进度，短信则按真实验证阶段显示。
fn start_progress(platform: CatalogPlatform, data: &Value) -> Result<(Value, Stage), String> {
    if platform == CatalogPlatform::Migu {
        let (view, stage) = pending_progress(platform, data)?;
        return Ok((view, stage.ok_or(INVALID)?));
    }
    let allow_qr_svg = matches!(platform, CatalogPlatform::Bilibili | CatalogPlatform::Soda);
    let qr = image(&data["image_data_url"], allow_qr_svg)
        .or_else(|| image(&data["url"], allow_qr_svg))
        .ok_or(INVALID)?;
    let mut view = json!({"status":"waiting","qrImage":qr});
    if let Some(expires) = printable(&data["expires_at"], 40).filter(|value| {
        value.contains('T')
            && value.bytes().all(|byte| {
                byte.is_ascii_digit() || matches!(byte, b':' | b'-' | b'+' | b'T' | b'.' | b'Z')
            })
    }) {
        view["expiresAt"] = json!(expires);
    }
    Ok((view, Stage::Qr))
}

// 只映射当前平台支持的验证状态；未知验证方式不跳过，也不当作登录成功。
fn pending_progress(
    platform: CatalogPlatform,
    data: &Value,
) -> Result<(Value, Option<Stage>), String> {
    let state = data["state"].as_str().ok_or(INVALID)?;
    let stage = match (platform, state) {
        (CatalogPlatform::Migu, "waiting") => {
            return Ok((json!({"status":"sms_code"}), Some(Stage::SmsCode)));
        }
        (_, "waiting" | "scanned") if platform != CatalogPlatform::Migu => Some(Stage::Qr),
        (_, "expired" | "failed") => None,
        (CatalogPlatform::Migu, "verification_required") => {
            return image_progress(&data["verification"]);
        }
        (CatalogPlatform::Soda, "verification_required") => {
            return sms_progress(&data["verification"]);
        }
        _ => return Err("平台要求额外验证，请在官方客户端核对后重试".into()),
    };
    Ok((json!({"status":state}), stage))
}

// 咪咕只显示已接入的算术和汉字图形验证，并使用平台返回的刷新限制。
fn image_progress(data: &Value) -> Result<(Value, Option<Stage>), String> {
    let prompt = data["answer_kind"].as_str().ok_or(INVALID)?;
    let kind = match prompt {
        "arithmetic" => ImageKind::Arithmetic,
        "chinese" => ImageKind::Chinese,
        _ => return Err("当前图形验证类型无法处理，请重新登录".into()),
    };
    let url = image(&data["image_data_url"], false)
        .filter(|url| url.starts_with("data:image/jpeg;base64,") && url.len() <= 44 * 1024)
        .ok_or(INVALID)?;
    let mut view = json!({"status":"image","image":url,"imagePrompt":prompt});
    if let Some(attempts) = data["remaining_attempts"]
        .as_u64()
        .filter(|count| *count <= 5)
    {
        view["remainingAttempts"] = json!(attempts);
    }
    if let Some(wait) = data["refresh_after_secs"]
        .as_u64()
        .filter(|wait| *wait <= 300)
    {
        view["retryAfterSeconds"] = json!(wait);
    }
    Ok((view, Some(Stage::Image(kind))))
}

// 汽水按平台实际给出的方式展示二次验证，上行短信说明仅作为可核对的纯文字。
fn sms_progress(data: &Value) -> Result<(Value, Option<Stage>), String> {
    let methods = data["methods"].as_array().ok_or(INVALID)?;
    let sms = methods.iter().any(|method| method == "sms");
    let target = printable(&data["up_sms"]["destination"], 32).filter(|value| {
        let digits = value.trim_start_matches('+');
        digits.len() >= 3 && digits.bytes().all(|byte| byte.is_ascii_digit())
    });
    let text = printable(&data["up_sms"]["message"], 256);
    let up_sms =
        methods.iter().any(|method| method == "up_sms") && target.is_some() && text.is_some();
    if !(sms || up_sms) {
        return Err(INVALID.into());
    }
    let options: Vec<_> = [sms.then_some("sms"), up_sms.then_some("up_sms")]
        .into_iter()
        .flatten()
        .collect();
    let mut view = json!({"status":"qr_sms","smsOptions":options});
    if let Some(phone) = printable(&data["masked_destination"], 32).filter(|value| {
        value.contains('*')
            && value
                .bytes()
                .all(|byte| byte.is_ascii_digit() || matches!(byte, b'*' | b'+' | b' ' | b'-'))
    }) {
        view["maskedPhone"] = json!(phone);
    }
    if let Some(wait) = data["resend_after_secs"]
        .as_u64()
        .filter(|wait| *wait <= 86400)
    {
        view["retryAfterSeconds"] = json!(wait);
    }
    if up_sms {
        view["upSmsPhone"] = json!(target);
        view["upSmsText"] = json!(text);
    }
    Ok((view, Some(Stage::QrSms { sms, up_sms })))
}

// 只有实际需要的输入能进入自己的验证事务。用户答案和短信验证码不写入状态。
fn advance_request(
    stage: Stage,
    transaction: &str,
    action: LoginAction,
    code: Option<&str>,
    answer: Option<&str>,
) -> Result<(Method, String, Option<Value>), String> {
    use LoginAction::*;
    let qr = || format!("auth/qr/{transaction}/verification");
    let challenge = || format!("auth/challenges/{transaction}/verify");
    let result = match (stage, action, code, answer) {
        (Stage::Qr, Poll, None, None) => {
            return Ok((Method::GET, format!("auth/qr/{transaction}"), None));
        }
        (Stage::QrSms { sms: true, .. }, SendSms, None, None) => {
            (qr(), json!({"action":"send_sms"}))
        }
        (Stage::QrSms { sms: true, .. }, SubmitSms, Some(code), None) if valid_code(code, &[6]) => {
            (qr(), json!({"action":"submit_sms","code":code}))
        }
        (Stage::QrSms { up_sms: true, .. }, VerifyUpSms, None, None) => {
            (qr(), json!({"action":"verify_up_sms"}))
        }
        (Stage::SmsCode, SubmitSms, Some(code), None) if valid_code(code, &[4, 6]) => {
            (challenge(), json!({"action":"submit_code","code":code}))
        }
        (Stage::Image(kind), SubmitImage, None, Some(answer)) if valid_answer(kind, answer) => (
            challenge(),
            json!({"action":"submit_image","answer":answer}),
        ),
        (Stage::Image(_), RefreshImage, None, None) => {
            (challenge(), json!({"action":"refresh_image"}))
        }
        _ => return Err(INVALID_ACTION.into()),
    };
    Ok((Method::POST, result.0, Some(result.1)))
}

// 依据平台约定限制验证码长度与字符，不转发空值或其他字段。
fn valid_code(code: &str, lengths: &[usize]) -> bool {
    lengths.contains(&code.len()) && code.bytes().all(|byte| byte.is_ascii_digit())
}

// 验证图形答案格式；答案必须由用户填写，不在客户端推断或求解。
fn valid_answer(kind: ImageKind, answer: &str) -> bool {
    match kind {
        ImageKind::Arithmetic => {
            valid_code(answer, &[1, 2]) && (answer.len() == 1 || !answer.starts_with('0'))
        }
        ImageKind::Chinese => {
            (2..=4).contains(&answer.chars().count())
                && answer
                    .chars()
                    .all(|ch| ('\u{4e00}'..='\u{9fa5}').contains(&ch))
        }
    }
}

// 只接受后端明确核验的同平台 UID；快照允许上游省略昵称。
fn parse_account(data: &Value, platform: CatalogPlatform) -> Result<CatalogAccount, String> {
    if data["platform"] != platform.name() || data["authenticated"] != true {
        return Err(INVALID.into());
    }
    let uid = data["user_id"]
        .as_str()
        .filter(|uid| numeric_id(uid))
        .ok_or(INVALID)?;
    Ok(CatalogAccount {
        uid: uid.into(),
        name: printable(&data["nickname"], 200)
            .map(str::to_owned)
            .unwrap_or_else(|| format!("UID {uid}")),
    })
}

// 确认之后独立读取当前凭据对应的账户，拒绝平台、UID 或凭据与原事务不一致。
async fn verify_account(
    platform: CatalogPlatform,
    data: &Value,
    reply: &Reply,
) -> Result<CatalogSession, String> {
    let expected = parse_account(&data["profile"], platform)?;
    let token = credential_for(&data["caller_credential"], platform.name()).ok_or(INVALID)?;
    let token = reply.rotated.as_deref().unwrap_or(token);
    let path = format!("auth/session?platform={}", platform.name());
    let verified = request_for(platform.name(), Method::GET, &path, None, Some(token)).await?;
    finish_account(platform, expected, token, verified)
}

// 独立回读后核对同一 UID，再保留最新凭据和可用的昵称。
fn finish_account(
    platform: CatalogPlatform,
    expected: CatalogAccount,
    token: &str,
    verified: Reply,
) -> Result<CatalogSession, String> {
    let data = checked_data(&verified, platform)?;
    let account = parse_account(data, platform)?;
    if account.uid != expected.uid {
        return Err("登录确认的账号与平台返回资料不一致".into());
    }
    Ok(CatalogSession {
        account: if printable(&data["nickname"], 200).is_some() {
            account
        } else {
            expected
        },
        credential: verified.rotated.unwrap_or_else(|| token.to_owned()),
    })
}

// 启动平台账号验证。任何失败均只释放该次流程，保留此前已核验的账号。
#[tauri::command]
pub(crate) async fn tuneweave_catalog_begin_login(
    window: WebviewWindow,
    state: State<'_, CatalogAccounts>,
    platform: CatalogPlatform,
    flow_id: String,
    mode: Option<String>,
    phone: Option<String>,
) -> Result<Value, String> {
    validate_flow(&flow_id)?;
    let (path, body) = begin_request(platform, mode.as_deref(), phone.as_deref())?;
    let generation = state.state(&window, platform)?.begin(flow_id)?;
    let result = async {
        let reply = request_for(platform.name(), Method::POST, path, Some(body), None).await?;
        let data = checked_data(&reply, platform)?;
        let (view, stage) = start_progress(platform, data)?;
        Ok::<_, String>((view, stage, transaction_id(data)?.to_owned()))
    }
    .await;
    let mut local = state.state(&window, platform)?;
    let attempt = local.matching(generation)?;
    match result {
        Ok((view, stage, transaction)) if attempt.deadline > Instant::now() => {
            attempt.transaction = Some(transaction);
            attempt.stage = Some(stage);
            Ok(view)
        }
        _ => {
            local.pending = None;
            result.map(|_| json!({"status":"expired"}))
        }
    }
}

enum AdvanceResult {
    Progress(Value, Option<Stage>),
    Confirmed(CatalogSession),
}

// 上游消费或清理事务时切到重新登录状态，其他明确输入错误仍允许用户修正。
fn consumed(reply: &Reply) -> bool {
    matches!(
        reply.status,
        StatusCode::NOT_FOUND | StatusCode::GONE | StatusCode::CONFLICT
    ) || reply
        .body
        .pointer("/error/details/challenge_consumed")
        .and_then(Value::as_bool)
        == Some(true)
}

// 获取验证结果，不把上游错误、额外挑战参数或临时凭据直接交给窗口。
async fn advance(
    platform: CatalogPlatform,
    transaction: &str,
    method: Method,
    path: &str,
    body: Option<Value>,
) -> Result<AdvanceResult, String> {
    let reply = request_for(platform.name(), method, path, body, None).await?;
    if consumed(&reply) {
        return Ok(AdvanceResult::Progress(json!({"status":"expired"}), None));
    }
    let data = checked_data(&reply, platform)?;
    if platform != CatalogPlatform::Migu && transaction_id(data)? != transaction {
        return Err(INVALID.into());
    }
    if data["state"] == "confirmed" {
        return verify_account(platform, data, &reply)
            .await
            .map(AdvanceResult::Confirmed);
    }
    let (view, stage) = pending_progress(platform, data)?;
    Ok(AdvanceResult::Progress(view, stage))
}

// 读取或推进当前事务，同一流程禁止并发验证，迟到确认不得写回已关闭的界面。
#[tauri::command]
pub(crate) async fn tuneweave_catalog_advance_login(
    window: WebviewWindow,
    state: State<'_, CatalogAccounts>,
    platform: CatalogPlatform,
    flow_id: String,
    action: LoginAction,
    code: Option<String>,
    answer: Option<String>,
) -> Result<Value, String> {
    validate_flow(&flow_id)?;
    let (generation, transaction, method, path, body) = {
        let mut local = state.state(&window, platform)?;
        let attempt = local
            .pending
            .as_mut()
            .filter(|attempt| attempt.id == flow_id && !attempt.advancing)
            .ok_or(CHANGED)?;
        if attempt.deadline <= Instant::now() {
            local.pending = None;
            return Ok(json!({"status":"expired"}));
        }
        let stage = attempt.stage.ok_or(CHANGED)?;
        let transaction = attempt.transaction.as_deref().ok_or(CHANGED)?;
        let (method, path, body) = advance_request(
            stage,
            transaction,
            action,
            code.as_deref(),
            answer.as_deref(),
        )?;
        let transaction = transaction.to_owned();
        attempt.advancing = true;
        (attempt.generation, transaction, method, path, body)
    };

    let result = advance(platform, &transaction, method, &path, body).await;
    let mut local = state.state(&window, platform)?;
    let attempt = local.matching(generation)?;
    attempt.advancing = false;
    if attempt.deadline <= Instant::now() {
        local.pending = None;
        return Ok(json!({"status":"expired"}));
    }
    match result? {
        AdvanceResult::Progress(view, Some(stage)) => {
            attempt.stage = Some(stage);
            Ok(view)
        }
        AdvanceResult::Progress(view, None) => {
            local.pending = None;
            Ok(view)
        }
        AdvanceResult::Confirmed(session) => local.confirm(generation, session),
    }
}

// 上游短期事务自行过期，本机取消立即失效且不影响已登录账号。
#[tauri::command]
pub(crate) fn tuneweave_catalog_cancel_login(
    window: WebviewWindow,
    state: State<'_, CatalogAccounts>,
    platform: CatalogPlatform,
    flow_id: String,
) -> Result<(), String> {
    validate_flow(&flow_id)?;
    state.state(&window, platform)?.cancel(flow_id);
    Ok(())
}

// 只返回已确认的账号显示资料，凭据始终留在本机原生进程。
#[tauri::command]
pub(crate) fn tuneweave_catalog_account(
    window: WebviewWindow,
    state: State<'_, CatalogAccounts>,
    platform: CatalogPlatform,
) -> Result<Option<CatalogAccount>, String> {
    Ok(state
        .state(&window, platform)?
        .session
        .as_ref()
        .map(|session| session.account.clone()))
}

// 退出本机账号后撤销 MiraiMusic-Server 会话，保留用户在官方应用的登录。
#[tauri::command]
pub(crate) fn tuneweave_catalog_logout(
    window: WebviewWindow,
    state: State<'_, CatalogAccounts>,
    platform: CatalogPlatform,
) -> Result<(), String> {
    let credential = state.state(&window, platform)?.logout();
    if let Some(credential) = credential {
        release_platform_account(platform.name(), credential);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const FIRST: &str = "00000000-0000-4000-8000-000000000001";
    const SECOND: &str = "00000000-0000-4000-8000-000000000002";
    const SVG_QR: &str = concat!(
        "data:image/svg+xml;base64,",
        "PD94bWwgdmVyc2lvbj0iMS4wIiBzdGFuZGFsb25lPSJ5ZXMiPz48c3ZnIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2",
        "ZyIgdmVyc2lvbj0iMS4xIiB3aWR0aD0iMzIwIiBoZWlnaHQ9IjMyMCIgdmlld0JveD0iMCAwIDMyMCAzMjAiIHNoYXBlLXJlbmRl",
        "cmluZz0iY3Jpc3BFZGdlcyI+PHJlY3QgeD0iMCIgeT0iMCIgd2lkdGg9IjMyMCIgaGVpZ2h0PSIzMjAiIGZpbGw9IiNmZmZm",
        "ZmYiLz48cGF0aCBmaWxsPSIjMDAwMDAwIiBkPSJNMTAgMTBoMTB2MTBIMTBWMTAiLz48L3N2Zz4=",
    );
    const JPEG: &str = "data:image/jpeg;base64,/9j/2Q==";

    // 固定呼叫方模式和路径，QQ 扫码参数以及咪咕号码不移入其他平台请求。
    #[test]
    fn begins_only_supported_client_authentication() {
        for (platform, name, mode) in [
            (CatalogPlatform::Qq, "qq", Some("wechat")),
            (CatalogPlatform::Bilibili, "bilibili", None),
            (CatalogPlatform::Soda, "soda", None),
        ] {
            let (path, body) = begin_request(platform, mode, None).unwrap();
            assert_eq!(path, "auth/qr");
            assert_eq!(body["platform"], name);
            assert_eq!(body["credential_mode"], "client");
            assert!(body.get("account").is_none());
        }
        let (path, body) = begin_request(CatalogPlatform::Migu, None, Some("13800138000")).unwrap();
        assert_eq!(path, "auth/challenges");
        assert_eq!(body["principal"], "13800138000");
        assert_eq!(body["country_code"], "86");
        assert_eq!(body["credential_mode"], "client");
        assert!(begin_request(CatalogPlatform::Qq, Some("qq_music"), None).is_err());
        assert!(begin_request(CatalogPlatform::Migu, None, Some("+8613800138000")).is_err());
        assert!(begin_request(CatalogPlatform::Soda, None, Some("13800138000")).is_err());
        assert!(validate_flow(FIRST).is_ok());
        assert!(validate_flow("../poll").is_err());
        assert!(transaction_id(&json!({"transaction_id":"../../users"})).is_err());
    }

    // B 站和汽水的图形实际来自同一 SVG 渲染器，不把扫码图塞进咪咕验证码。
    #[test]
    fn displays_real_svg_qr_only_for_supported_platforms() {
        let data = json!({"image_data_url":SVG_QR,"expires_at":"2030-01-01T00:00:00Z"});
        for platform in [CatalogPlatform::Bilibili, CatalogPlatform::Soda] {
            let (view, stage) = start_progress(platform, &data).unwrap();
            assert_eq!(view["status"], "waiting");
            assert_eq!(view["qrImage"], SVG_QR);
            assert_eq!(view["expiresAt"], "2030-01-01T00:00:00Z");
            assert!(matches!(stage, Stage::Qr));
        }
        assert!(start_progress(CatalogPlatform::Qq, &data).is_err());
        assert!(image_progress(&json!({"answer_kind":"chinese","image_data_url":SVG_QR})).is_err());
        assert!(
            image(
                &json!("data:image/svg+xml;base64,PHN2Zz48c2NyaXB0Pg=="),
                true
            )
            .is_none()
        );
        assert!(image(&json!("https://elsewhere.example/qr.png"), true).is_none());
    }

    // 咪咕图形验证码和短信同一个事务，汽水二次验证尊重平台的方法和号码保护范围。
    #[test]
    fn advances_only_actions_supported_by_current_step() {
        let (_, img) = pending_progress(CatalogPlatform::Migu, &json!({
            "state":"verification_required", "verification":{"image_data_url":JPEG,"answer_kind":"arithmetic","remaining_attempts":3}
        })).unwrap();
        let image_stage = img.unwrap();
        let (method, path, body) = advance_request(
            image_stage,
            "tx-1",
            LoginAction::SubmitImage,
            None,
            Some("12"),
        )
        .unwrap();
        assert_eq!(method, Method::POST);
        assert_eq!(path, "auth/challenges/tx-1/verify");
        assert_eq!(
            body.unwrap(),
            json!({"action":"submit_image","answer":"12"})
        );
        assert!(
            advance_request(
                image_stage,
                "tx-1",
                LoginAction::SubmitImage,
                None,
                Some("01")
            )
            .is_err()
        );
        let (_, sms) =
            pending_progress(CatalogPlatform::Migu, &json!({"state":"waiting"})).unwrap();
        let (_, _, body) = advance_request(
            sms.unwrap(),
            "tx-1",
            LoginAction::SubmitSms,
            Some("0234"),
            None,
        )
        .unwrap();
        assert_eq!(body.unwrap(), json!({"action":"submit_code","code":"0234"}));
        let (view, stage) = pending_progress(CatalogPlatform::Soda, &json!({
            "state":"verification_required", "verification":{"methods":["sms","up_sms"],"masked_destination":"138****8000", "resend_after_secs":60,
            "up_sms":{"destination":"1069000","message":"验证 7766"}}
        })).unwrap();
        assert_eq!(view["smsOptions"], json!(["sms", "up_sms"]));
        assert_eq!(view["maskedPhone"], "138****8000");
        assert_eq!(view["upSmsText"], "验证 7766");
        assert_eq!(view["retryAfterSeconds"], 60);
        let stage = stage.unwrap();
        assert!(
            advance_request(stage, "tx-1", LoginAction::SubmitSms, Some("1234"), None).is_err()
        );
        let (_, path, body) =
            advance_request(stage, "tx-1", LoginAction::VerifyUpSms, None, None).unwrap();
        assert_eq!(path, "auth/qr/tx-1/verification");
        assert_eq!(body.unwrap(), json!({"action":"verify_up_sms"}));
        assert!(
            pending_progress(
                CatalogPlatform::Bilibili,
                &json!({"state":"verification_required"})
            )
            .is_err()
        );
    }

    // 构造固定版 caller-managed 的真实数据信封，跟踪同账号回读及凭据轮转。
    fn verified_reply(platform: &str, uid: &str) -> Reply {
        Reply {
            status: StatusCode::OK,
            body: json!({"ok":true,"meta":{"platform":platform},"data":{"platform":platform,"authenticated":true,"user_id":uid}}),
            rotated: Some("twc1_replaced".into()),
        }
    }

    // 平台或独立回读中的 UID 不一致时拒绝会话，渲染回执只返回公开账号。
    #[test]
    fn confirmation_requires_same_verified_identity() {
        let expected = CatalogAccount {
            uid: "103".into(),
            name: "测试昵称".into(),
        };
        assert!(
            finish_account(
                CatalogPlatform::Qq,
                expected.clone(),
                "twc1_old",
                verified_reply("soda", "103")
            )
            .is_err()
        );
        assert!(
            finish_account(
                CatalogPlatform::Qq,
                expected.clone(),
                "twc1_old",
                verified_reply("qq", "105")
            )
            .is_err()
        );
        let verified = finish_account(
            CatalogPlatform::Qq,
            expected,
            "twc1_old",
            verified_reply("qq", "103"),
        )
        .unwrap();
        assert_eq!(verified.credential, "twc1_replaced");
        let mut activity = AccountState::default();
        let generation = activity.begin(FIRST.into()).unwrap();
        let output = activity.confirm(generation, verified).unwrap();
        assert_eq!(
            output,
            json!({"status":"confirmed","account":{"uid":"103","name":"测试昵称"}})
        );
        assert!(!output.to_string().contains("twc1_"));
    }

    // IPC 取消在创建之前、请求执行期间、回执形成之后发生时都可使相同流程失效。
    #[test]
    fn cancellation_and_logout_reject_late_confirmations() {
        let mut activity = AccountState::default();
        activity.cancel(FIRST.into());
        assert!(activity.begin(FIRST.into()).is_err());
        let old = activity.begin(SECOND.into()).unwrap();
        assert!(activity.logout().is_none());
        assert!(activity.matching(old).is_err());

        let mut activity = AccountState::default();
        let old = activity.begin(FIRST.into()).unwrap();
        let latest = activity.begin(SECOND.into()).unwrap();
        activity.cancel(FIRST.into());
        assert!(activity.matching(old).is_err());
        let session = CatalogSession {
            account: CatalogAccount {
                uid: "81".into(),
                name: "测试".into(),
            },
            credential: "twc1_private".into(),
        };
        activity.confirm(latest, session).unwrap();
        assert!(activity.session.is_some());
        activity.cancel(SECOND.into());
        assert!(activity.session.is_none());
        assert!(activity.confirmed_flow.is_none());
    }

    // 退出只交回本次已确认的服务端凭据，后续重复退出不再撤销其他会话。
    #[test]
    fn logout_extracts_only_current_server_credential() {
        let mut activity = AccountState::default();
        let generation = activity.begin(FIRST.into()).unwrap();
        let session = CatalogSession {
            account: CatalogAccount {
                uid: "81".into(),
                name: "测试".into(),
            },
            credential: "twc1_current".into(),
        };
        activity.confirm(generation, session).unwrap();
        assert_eq!(activity.logout().as_deref(), Some("twc1_current"));
        assert!(activity.session.is_none());
        assert!(activity.confirmed_flow.is_none());
        assert!(activity.logout().is_none());
    }
}
