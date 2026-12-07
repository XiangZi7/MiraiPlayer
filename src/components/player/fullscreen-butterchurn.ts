import butterchurnModule from 'butterchurn'
import {
  stageLight,
  type StageRenderer,
} from '@/components/player/fullscreen-visualizer'
import type { ArtworkColor } from '@/services/player/artwork-color'
import type { StageSpectrumFrame } from '@/services/player/spectrum'

// 2.6.7 的 UMD 导出在开发预构建和生产打包中可能保留一层默认导出。
const butterchurn =
  'createVisualizer' in butterchurnModule
    ? butterchurnModule
    : butterchurnModule.default

// 直接保留预设变量，避免 Butterchurn 在运行时生成 JavaScript 函数。
function keepPresetValues<T>(values: T): T {
  return values
}

// 预设只使用低亮度的专辑色回授与柔和扭曲，避免随机切换或全屏闪白。
function stagePreset(color: ArtworkColor) {
  const light = stageLight(color)
  const r = light[0] / 255
  const g = light[1] / 255
  const b = light[2] / 255
  const tint = [r, g, b].map(channel => channel.toFixed(3)).join(', ')
  return {
    baseVals: {
      decay: 0.9,
      gammaadj: 1,
      zoom: 1.013,
      rot: 0.005,
      warp: 0.116,
      warpscale: 2.8,
      warpanimspeed: 0.32,
      wave_mode: 6,
      wave_scale: 0.83,
      wave_smoothing: 0.82,
      wave_r: r,
      wave_g: g,
      wave_b: b,
      wave_a: 0.31,
      wave_brighten: 0,
      bmotionvectorson: 0,
      brighten: 0,
      invert: 0,
      solarize: 0,
      wrap: 0,
      ob_a: 0,
      ib_a: 0,
    },
    init_eqs: keepPresetValues,
    frame_eqs: keepPresetValues,
    pixel_eqs: '',
    shapes: [],
    waves: [],
    warp: `shader_body {
      vec2 point = uv_orig - 0.5;
      float boost = clamp(bass_att - 0.55, 0.0, 1.0) * 0.10;
      float position = point.y + sin(point.x * 5.8 + time * 0.44) * (0.16 + boost);
      float arc = exp(-37.0 * abs(position - 0.028));
      float wash = exp(-11.0 * abs(position + 0.077));
      float edge = 1.0 - smoothstep(0.27, 0.60, length(point));
      vec3 trace = texture2D(sampler_main, uv).rgb * 0.81;
      ret = min(trace + vec3(${tint}) * edge * (arc * 0.061 + wash * 0.021), vec3(0.58));
    }`,
    comp: '',
  }
}

// 用一个不通扬声器的临时采样支路接入现有音频节点，仅断开本效果自己的连接。
export function createStageButterchurn(
  canvas: HTMLCanvasElement,
  color: ArtworkColor,
  frame: StageSpectrumFrame,
  width: number,
  height: number
): StageRenderer {
  const { source, context } = frame
  if (!source || !context || source.context !== context)
    throw new Error('Stage audio unavailable')

  canvas.width = width
  canvas.height = height
  const gl = canvas.getContext('webgl2', {
    alpha: false,
    antialias: false,
    depth: false,
    stencil: false,
    premultipliedAlpha: false,
    powerPreference: 'low-power',
  })
  if (!gl) throw new Error('WebGL 2 unavailable')
  const loseContext = gl.getExtension('WEBGL_lose_context')
  const tap = context.createGain()
  let attached = false

  // 设备或路由先关闭时，原节点可能已经切断，仍释放 WebGL 资源。
  function dispose(): void {
    if (attached) {
      try {
        source?.disconnect(tap)
      } catch {
        // 其他音频路由可能已经断开同一分支。
      }
    }
    tap.disconnect()
    loseContext?.loseContext()
  }

  let visualizer: ReturnType<typeof butterchurn.createVisualizer>
  try {
    visualizer = butterchurn.createVisualizer(context, canvas, {
      width,
      height,
      pixelRatio: 1,
      textureRatio: 1,
      meshWidth: 32,
      meshHeight: 24,
    })
    visualizer.loadPreset(stagePreset(color), 0.12)
    source.connect(tap)
    attached = true
    visualizer.connectAudio(tap)
  } catch (error) {
    dispose()
    throw error
  }

  return {
    // 内部渲染和输出尺寸一致，CSS 决定全屏铺放和边缘遮罩。
    resize(nextWidth, nextHeight) {
      if (canvas.width === nextWidth && canvas.height === nextHeight) return
      canvas.width = nextWidth
      canvas.height = nextHeight
      visualizer.setRendererSize(nextWidth, nextHeight)
    },
    // 采样时钟由主播放器提供，WebGL 上下文丢失时由舞台恢复细弧。
    draw() {
      if (gl.isContextLost()) throw new Error('WebGL context lost')
      visualizer.render()
    },
    dispose,
  }
}
