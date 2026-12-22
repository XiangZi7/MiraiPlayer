// 扫码预览、已确认资料和历史关联共用头像校验，仅为已知图片域名升级 HTTP。
export function publicAvatar(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 2048) return null
  try {
    const url = new URL(value)
    if (url.username || url.password) return null
    const kugou =
      url.hostname === 'imge.kugou.com' || url.hostname === 'img.kugou.com'
    if (
      url.protocol === 'http:' &&
      !url.port &&
      (kugou || /^p\d+\.music\.126\.net$/.test(url.hostname))
    )
      url.protocol = 'https:'
    if (url.protocol !== 'https:') return null
    // URL 会将 {size} 编码。只替换路径中的尺寸占位段，保留已有尺寸和查询参数。
    if (kugou && !url.port)
      url.pathname = url.pathname.replace(/\/%7Bsize%7D\//i, '/165/')
    return url.href
  } catch {
    return null
  }
}
