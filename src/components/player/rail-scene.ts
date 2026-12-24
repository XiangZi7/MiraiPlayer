import {
  BoxGeometry,
  Color,
  DataTexture,
  DirectionalLight,
  Group,
  HemisphereLight,
  InstancedMesh,
  LinearFilter,
  Mesh,
  MeshBasicMaterial,
  Object3D,
  PerspectiveCamera,
  PlaneGeometry,
  RedFormat,
  RepeatWrapping,
  Scene,
  ShaderMaterial,
  Vector3,
  WebGLRenderer,
} from 'three'
import { createTrain } from '@/components/player/rail-train'
import sky from '@/components/player/rail-sky.frag?raw'
import type { ArtworkColor } from '@/services/player/artwork-color'

// 将所有桥墩、钢桁架、钢轨与接触网汇集到同一次实例绘制。
function buildViaduct() {
  const beam = new Object3D()
  const parts: { matrix: typeof beam.matrix; color: number }[] = []
  const ink = 0x0e192e,
    edge = 0x314569,
    rust = 0x944857
  // 梁的长轴沿 X 排列，绕 Z 旋转后也能表示斜撑和垂落的电缆。
  function bar(
    x: number,
    y: number,
    z: number,
    w: number,
    h: number,
    d: number,
    color: number,
    angle = 0
  ) {
    beam.position.set(x, y, z)
    beam.scale.set(w, h, d)
    beam.rotation.z = angle
    beam.updateMatrix()
    parts.push({ matrix: beam.matrix.clone(), color })
  }
  const span = 244
  for (let index = -7; index <= 16; index++) {
    const x = index * span + 47
    bar(x, -145, 0, 19, 212, 32, ink)
    bar(x - 8, -145, 17, 4, 212, 2, edge)
    bar(x, -46, 0, 33, 10, 39, ink)
    bar(x, -39, 0, 42, 6, 42, edge)
    bar(x + span / 2, -7, 0, span, 10, 47, ink)
    bar(x + span / 2, -14, 23, span, 3, 2, edge)
    bar(x + span / 2, -37, 21, span, 4, 4, ink)
    bar(x + span / 2, -2, 23.6, span, 1, 1, rust)
    for (const z of [-10, 10]) bar(x + span / 2, -1, z, span, 2, 2, edge)
    for (let i = 0; i < 12; i++) {
      const start = x + (i * span) / 12
      bar(start, -24, 21, 2, 24, 3, ink)
      bar(start + span / 24, -24, 21, 33, 3, 3, ink, (i % 2 ? 1 : -1) * 0.86)
      bar(start, 3, 22, 1, 10, 1, ink)
    }
    bar(x + span / 2, 7, 22, span, 1, 1, ink)
    // 电杆立在车厢远侧，接触线高度与车顶受电弓一致。
    bar(x, 31, -25, 3, 66, 3, ink)
    bar(x - 1.7, 31, -25, 0.6, 66, 2, 0xe08b75)
    bar(x, 50, -10, 2, 2, 39, ink)
    bar(x, 61, -17, 2, 2, 22, ink)
    bar(x - 5, 57, -16, 16, 1.5, 2, ink, 0.76)
    bar(x + span / 2, 49, 0, span, 0.9, 0.8, ink)
    for (let j = 0; j < 8; j++) {
      const y = 61 - 9 * Math.sin((Math.PI * j) / 8)
      const next = 61 - 9 * Math.sin((Math.PI * (j + 1)) / 8)
      bar(
        x + ((j + 0.5) * span) / 8,
        (y + next) / 2,
        -1,
        span / 8 + 0.3,
        1,
        1,
        ink,
        Math.atan2(next - y, span / 8)
      )
      bar(x + (j * span) / 8, (49 + y) / 2, -1, 0.75, y - 49, 0.75, ink)
    }
  }
  const bridge = new InstancedMesh(
    new BoxGeometry(),
    new MeshBasicMaterial(),
    parts.length
  )
  parts.forEach(({ matrix, color }, index) => {
    bridge.setMatrixAt(index, matrix)
    bridge.setColorAt(index, new Color(color))
  })
  return bridge
}

// 低分辨率单通道纹理提供连续噪声，片元着色器按歌曲重新选取采样位置。
function waterTexture() {
  const bytes = new Uint8Array(256 * 256)
  let n = 123413
  for (let i = 0; i < bytes.length; i++) {
    n = (Math.imul(n, 1664525) + 1013904223) >>> 0
    bytes[i] = n >>> 24
  }
  const texture = new DataTexture(bytes, 256, 256, RedFormat)
  texture.magFilter = texture.minFilter = LinearFilter
  texture.wrapS = texture.wrapT = RepeatWrapping
  texture.needsUpdate = true
  return texture
}

// 车组切换及舞台退出时释放 GPU 缓冲，避免反复切换后保留旧材质。
function releaseMeshes(root: Object3D) {
  root.traverse(node => {
    if (!(node instanceof Mesh)) return
    node.geometry.dispose()
    for (const material of [node.material].flat()) material.dispose()
    if (node instanceof InstancedMesh) node.dispose()
  })
}

// 透视相机从海侧看向轨道，让车头、侧窗、车顶以及远处的桥跨同时可见。
export function createRailScene(canvas: HTMLCanvasElement) {
  const context = canvas.getContext('webgl2', {
    alpha: false,
    antialias: true,
    powerPreference: 'low-power',
  })
  if (!context) return
  const renderer = new WebGLRenderer({ canvas, context, antialias: true })
  const scene = new Scene()
  const camera = new PerspectiveCamera(30, 1, 5, 6000)
  camera.position.set(-520, 155, 1510)
  camera.lookAt(0, 0, 0)
  const sun = new DirectionalLight(0xffdfbf, 1.8)
  sun.position.set(-5, 7, 2)
  scene.add(sun, new HemisphereLight(0xfff5f2, 0x8491c4, 1.65))
  const field = waterTexture()
  const uniforms = {
    aspect: { value: 1 },
    travel: { value: 0 },
    seconds: { value: 0 },
    seed: { value: 0 },
    tint: { value: new Vector3() },
    field: { value: field },
  }
  // 天空和海水先绘满视口，实际几何体在同一帧使用透视投影和深度测试。
  const material = new ShaderMaterial({
    uniforms,
    depthWrite: false,
    depthTest: false,
    fragmentShader: sky,
    vertexShader:
      'varying vec2 vUv; void main(){vUv=uv;gl_Position=vec4(position.xy,0.,1.);}',
  })
  const scenery = new Mesh(new PlaneGeometry(2, 2), material)
  scenery.frustumCulled = false
  scenery.renderOrder = -1
  const track = new Group()
  track.position.y = -222
  track.add(buildViaduct())
  scene.add(scenery, track)
  let train: Group
  let trackSeed = -1

  // 位置和配色来自播放器，仅在切歌时重新创建车组。
  function draw(
    seed: number,
    rgb: ArtworkColor | undefined,
    travel: number,
    seconds: number
  ) {
    if (trackSeed !== seed) {
      if (train) {
        track.remove(train)
        releaseMeshes(train)
      }
      train = createTrain(seed)
      track.add(train)
      trackSeed = seed
      uniforms.seed.value = (seed % 4001) / 71
    }
    const tint = uniforms.tint.value
    if (rgb) tint.fromArray(rgb).multiplyScalar(1 / 255)
    else
      tint.set(
        (seed % 256) / 255,
        ((seed >>> 8) % 256) / 255,
        ((seed >>> 16) % 256) / 255
      )
    uniforms.travel.value = travel
    uniforms.seconds.value = seconds
    // 以投影后的可见位置作为起终点，窄窗也能看到车厢和车头。
    const screenX = (0.9 - travel * 0.6) * 2 - 1
    const scale = screenX * camera.aspect * Math.tan(Math.PI / 12)
    train.position.x = (scale * 1625) / (0.946 - 0.324 * scale)
    renderer.render(scene, camera)
  }

  // 以画布的实际尺寸调整视锥，限制超高分屏的渲染像素数。
  function resize(width: number, height: number) {
    const ratio = Math.min(
      window.devicePixelRatio,
      1.4,
      Math.sqrt(2200000 / (width * height))
    )
    renderer.setSize(
      Math.round(width * ratio),
      Math.round(height * ratio),
      false
    )
    camera.aspect = width / height
    camera.updateProjectionMatrix()
    uniforms.aspect.value = camera.aspect
  }

  // 退出车票舞台后停止占用浏览器的 WebGL 上下文名额。
  function dispose() {
    releaseMeshes(scene)
    field.dispose()
    renderer.dispose()
    renderer.forceContextLoss()
  }
  return { draw, resize, dispose }
}
