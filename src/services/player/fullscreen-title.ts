export type FullscreenTitleClass = '' | 't-mid' | 't-long' | 't-xlong'

// 估算中英文混排宽度，同时用于标题分档和单行刊头字号。
export function fullscreenTitleWidth(title: string): number {
  let weight = 0
  for (let index = 0; index < title.length; index++)
    weight += title.charCodeAt(index) > 255 ? 1 : 0.55
  return weight
}

// 沿用原稿的三个标题阈值，字号由全屏页的响应式 CSS 决定。
export function fullscreenTitleClass(title: string): FullscreenTitleClass {
  const weight = fullscreenTitleWidth(title)
  return weight > 26
    ? 't-xlong'
    : weight > 18
      ? 't-long'
      : weight > 11
        ? 't-mid'
        : ''
}
