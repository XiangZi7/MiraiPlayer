// 根据圆角轮廓生成双轴位移场。限制采样数时仍以 CSS 像素计算位移距离。
export function createNavigationField(
  width: number,
  height: number,
  radius: number,
  maxSamples = Infinity
) {
  let pixelWidth = Math.max(1, Math.ceil(width))
  let pixelHeight = Math.max(1, Math.ceil(height))
  if (Number.isFinite(maxSamples)) {
    const density = Math.min(0.5, Math.sqrt(maxSamples / (width * height)))
    pixelWidth = Math.max(1, Math.min(maxSamples, Math.floor(width * density)))
    pixelHeight = Math.max(
      1,
      Math.min(
        Math.floor(maxSamples / pixelWidth),
        Math.floor(height * density)
      )
    )
  }
  const cornerRadius = Math.max(0, Math.min(radius, width / 2, height / 2))
  const band = Math.min(width, height) * 0.3
  const amplitude = Math.min(9, band * 0.39)
  const range = Math.max(1, Math.ceil(amplitude) + 1)
  const pixels = new Uint8ClampedArray(pixelWidth * pixelHeight * 4)

  for (let y = 0; y < pixelHeight; y++) {
    for (let x = 0; x < pixelWidth; x++) {
      const px = ((x + 0.5) * width) / pixelWidth - width / 2
      const py = ((y + 0.5) * height) / pixelHeight - height / 2
      const ax = Math.abs(px) - width / 2 + cornerRadius
      const ay = Math.abs(py) - height / 2 + cornerRadius
      const cx = Math.max(ax, 0)
      const cy = Math.max(ay, 0)
      const norm = Math.hypot(cx, cy)
      const depth = cornerRadius - norm - Math.min(Math.max(ax, ay), 0)
      let dx = 0
      let dy = 0

      if (depth >= 0 && depth < band) {
        const t = depth / band
        // 三次曲线两端斜率为零，轮廓内的法向位移每像素至多变化 0.585px。
        const shift = amplitude * (1 - t) ** 2 * (1 + 2 * t)
        const normalX =
          norm > 0 ? (Math.sign(px) * cx) / norm : ax > ay ? Math.sign(px) : 0
        const normalY =
          norm > 0 ? (Math.sign(py) * cy) / norm : ax <= ay ? Math.sign(py) : 0
        // 长边加入切向收束，使穿过上下边缘的竖线弯向中央。
        const convergence = (px / (width / 2)) * normalY ** 2 * 0.55
        dx = -(normalX + convergence) * shift
        dy = -normalY * shift
      }

      // R/G 对应两个位移轴，保持不透明可直接由合成器读取坐标。
      const index = (y * pixelWidth + x) * 4
      pixels[index] = 128 + (127 * dx) / range
      pixels[index + 1] = 128 + (127 * dy) / range
      pixels[index + 3] = 255
    }
  }

  return { width: pixelWidth, height: pixelHeight, pixels, scale: range * 2 }
}
