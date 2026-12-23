use serde::{Serialize, de::DeserializeOwned};
use windows_sys::Win32::{
    Foundation::{ERROR_NOT_FOUND, GetLastError},
    Security::Credentials::{
        CRED_PERSIST_LOCAL_MACHINE, CRED_TYPE_GENERIC, CREDENTIALW, CredDeleteW, CredFree,
        CredReadW, CredWriteW,
    },
};

// 复制凭据内容后立即归还 Windows 分配的缓冲区，不输出原始数据。
pub(crate) fn read<T: DeserializeOwned>(target: &str) -> Result<Option<T>, String> {
    let target: Vec<u16> = target.encode_utf16().chain([0]).collect();
    let mut ptr = std::ptr::null_mut();
    unsafe {
        if CredReadW(target.as_ptr(), CRED_TYPE_GENERIC, 0, &mut ptr) == 0 {
            return if GetLastError() == ERROR_NOT_FOUND {
                Ok(None)
            } else {
                Err("读取 Windows 凭据管理器失败".into())
            };
        }
        let item = &*ptr;
        let result = if item.CredentialBlob.is_null() || item.CredentialBlobSize > 2560 {
            Err("保存的凭据无效".into())
        } else {
            serde_json::from_slice(std::slice::from_raw_parts(
                item.CredentialBlob,
                item.CredentialBlobSize as usize,
            ))
            .map(Some)
            .map_err(|_| "保存的凭据无效".into())
        };
        CredFree(ptr.cast());
        result
    }
}

// 凭据由当前 Windows 用户保管，只在本机保存。
pub(crate) fn write<T: Serialize>(target: &str, credential: Option<&T>) -> Result<(), String> {
    let mut target: Vec<u16> = target.encode_utf16().chain([0]).collect();
    let Some(credential) = credential else {
        return unsafe {
            if CredDeleteW(target.as_ptr(), CRED_TYPE_GENERIC, 0) != 0
                || GetLastError() == ERROR_NOT_FOUND
            {
                Ok(())
            } else {
                Err("移除 Windows 凭据失败".into())
            }
        };
    };
    let mut blob = serde_json::to_vec(credential).map_err(|_| "凭据格式无效")?;
    if blob.len() > 2560 {
        return Err("凭据过大".into());
    }
    let item = CREDENTIALW {
        Type: CRED_TYPE_GENERIC,
        TargetName: target.as_mut_ptr(),
        CredentialBlobSize: blob.len() as u32,
        CredentialBlob: blob.as_mut_ptr(),
        Persist: CRED_PERSIST_LOCAL_MACHINE,
        ..Default::default()
    };
    if unsafe { CredWriteW(&item, 0) } == 0 {
        return Err("保存 Windows 凭据失败".into());
    }
    Ok(())
}
