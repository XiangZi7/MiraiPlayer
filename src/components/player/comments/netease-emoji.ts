// 网易云官方网页的表情名称与 CDN 图片编号。
// https://s3.music.126.net/web/s/core_bed3a891fcb580c670f4f4c1580f79b0.js
const ids: Readonly<Record<string, number>> = {
  大笑: 86,
  可爱: 85,
  憨笑: 359,
  色: 95,
  亲亲: 363,
  惊恐: 96,
  流泪: 356,
  亲: 362,
  呆: 352,
  哀伤: 342,
  龇牙: 343,
  吐舌: 348,
  撇嘴: 353,
  怒: 361,
  奸笑: 341,
  汗: 97,
  痛苦: 346,
  惶恐: 354,
  生病: 350,
  口罩: 351,
  大哭: 357,
  晕: 355,
  发怒: 115,
  开心: 360,
  鬼脸: 94,
  皱眉: 87,
  流感: 358,
  爱心: 33,
  心碎: 34,
  钟情: 303,
  星星: 309,
  生气: 314,
  便便: 89,
  强: 13,
  弱: 372,
  拜: 14,
  牵手: 379,
  跳舞: 380,
  禁止: 374,
  这边: 262,
  爱意: 106,
  示爱: 376,
  嘴唇: 367,
  狗: 81,
  猫: 78,
  猪: 100,
  兔子: 459,
  小鸡: 450,
  公鸡: 461,
  幽灵: 116,
  圣诞: 411,
  外星: 101,
  钻石: 52,
  礼物: 107,
  男孩: 0,
  女孩: 1,
  蛋糕: 337,
  18: 186,
  圈: 312,
  叉: 313,
}

type CommentPart = { text: string; iconId?: number }

// 按网易云的名称精确识别括号表情，其余内容原样留在文本节点中。
export function splitNeteaseEmoji(text: string): CommentPart[] {
  const parts: CommentPart[] = []
  let offset = 0
  for (const match of text.matchAll(/\[(.*?)\]/g)) {
    const name = match[1]!
    if (!Object.prototype.hasOwnProperty.call(ids, name)) continue
    const index = match.index
    if (index > offset) parts.push({ text: text.slice(offset, index) })
    parts.push({ text: match[0], iconId: ids[name]! })
    offset = index + match[0].length
  }
  if (offset < text.length) parts.push({ text: text.slice(offset) })
  return parts
}
