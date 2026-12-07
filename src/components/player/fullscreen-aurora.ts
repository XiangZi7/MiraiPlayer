import {
  Mesh,
  OrthographicCamera,
  PlaneGeometry,
  Scene,
  ShaderMaterial,
  Vector2,
  Vector3,
  WebGLRenderer,
} from 'three'
import {
  stageLight,
  type StageRenderer,
} from '@/components/player/fullscreen-visualizer'
import type { ArtworkColor } from '@/services/player/artwork-color'

const vertexShader = /* glsl */ `
  varying vec2 vUv;

  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`

const fragmentShader = /* glsl */ `
  varying vec2 vUv;
  uniform vec3 uTint;
  uniform vec2 uEnergy;
  uniform float uTime;

  float ribbon(float center, float width) {
    float distance = (vUv.y - center) / width;
    return exp(-distance * distance);
  }

  void main() {
    float x = vUv.x;
    float window = smoothstep(0.0, 0.26, x) * (1.0 - smoothstep(0.72, 1.0, x));
    float ridge = 0.31 + 0.29 * sin(x * 2.12) + 0.105 * sin(x * 6.4 + uTime * 0.37);
    ridge += sin(x * 3.14159) * uEnergy.x * 0.13;
    float silk = ribbon(ridge, 0.01 + uEnergy.y * 0.015);
    float glow = ribbon(ridge - 0.021, 0.061 + uEnergy.x * 0.046);
    float refraction = ribbon(ridge - 0.065 - 0.022 * sin(x * 10.0 - uTime * 0.3), 0.024);
    float wash = ribbon(ridge - 0.10, 0.17);
    vec3 tint = mix(uTint * 0.36, uTint, silk * 0.62 + glow * 0.31);
    gl_FragColor = vec4(tint, window * (silk * 0.39 + glow * 0.23 + refraction * 0.18 + wash * 0.12));
  }
`

// 使用现有 Three.js 技术栈在受限分辨率绘制双层丝带，频带仅改变宽度与弧度。
export function createStageAurora(
  canvas: HTMLCanvasElement,
  color: ArtworkColor
): StageRenderer {
  const [r, g, b] = stageLight(color)
  const renderer = new WebGLRenderer({
    canvas,
    alpha: true,
    antialias: false,
    powerPreference: 'low-power',
  })
  const scene = new Scene()
  const camera = new OrthographicCamera()
  const uniforms = {
    uTint: { value: new Vector3(r / 255, g / 255, b / 255) },
    uEnergy: { value: new Vector2() },
    uTime: { value: 0 },
  }
  const material = new ShaderMaterial({
    vertexShader,
    fragmentShader,
    transparent: true,
    depthTest: false,
    depthWrite: false,
    uniforms,
  })
  const geometry = new PlaneGeometry(2, 2)
  const surface = new Mesh(geometry, material)
  surface.frustumCulled = false
  scene.add(surface)
  let startTime: number | undefined

  return {
    // 宿主给出已受像素预算约束的大小，保留 CSS 布局尺寸。
    resize(width, height) {
      renderer.setSize(width, height, false)
    },
    // 低频控制光带弯曲，中高频控制锐利受光的厚度。
    draw(levels, timestamp) {
      if (renderer.getContext().isContextLost())
        throw new Error('WebGL context lost')
      const lowerEnd = Math.max(1, Math.floor(levels.length * 0.32))
      let low = 0
      let upper = 0
      for (let index = 0; index < levels.length; index++) {
        if (index < lowerEnd) low += levels[index]!
        else upper += levels[index]!
      }
      uniforms.uEnergy.value.set(
        low / lowerEnd,
        upper / Math.max(1, levels.length - lowerEnd)
      )
      startTime ??= timestamp
      uniforms.uTime.value = (timestamp - startTime) / 1000
      renderer.render(scene, camera)
    },
    // 退出全屏或降级时立刻释放几何体、材质及渲染上下文。
    dispose() {
      geometry.dispose()
      material.dispose()
      renderer.dispose()
      renderer.forceContextLoss()
    },
  }
}
