import {
  BoxGeometry,
  BufferGeometry,
  Color,
  CylinderGeometry,
  Float32BufferAttribute,
  Group,
  Mesh,
  MeshBasicMaterial,
  MeshLambertMaterial,
} from 'three'
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js'

// 车体和自发光部分各写入一份顶点数据，车窗和轮架不单独产生绘制调用。
class TrainParts {
  private positions: number[] = []
  private normals: number[] = []
  private colors: number[] = []
  private indices: number[] = []

  // 烘焙零件的平移、缩放和侧面旋转，保留圆顶的平滑法线及各窗独立的颜色。
  add(
    shape: BufferGeometry,
    color: number,
    x: number,
    y: number,
    z: number,
    width = 1,
    height = 1,
    depth = 1,
    angle = 0
  ) {
    const offset = this.positions.length / 3
    const p = shape.getAttribute('position')
    const n = shape.getAttribute('normal')
    const { r, g, b } = new Color(color)
    const c = Math.cos(angle)
    const s = Math.sin(angle)
    for (let i = 0; i < p.count; i++) {
      const dx = p.getX(i) * width
      const dy = p.getY(i) * height
      this.positions.push(
        x + c * dx - s * dy,
        y + s * dx + c * dy,
        z + depth * p.getZ(i)
      )
      const nx = n.getX(i) / width
      const ny = n.getY(i) / height
      this.normals.push(c * nx - s * ny, s * nx + c * ny, n.getZ(i) / depth)
      this.colors.push(r, g, b)
    }
    const index = shape.index
    for (let i = 0; i < (index?.count ?? p.count); i++) {
      this.indices.push(offset + (index ? index.getX(i) : i))
    }
  }

  // 对合并后的车组统一建立索引和包围球，供整车进出镜头时剔除。
  geometry(): BufferGeometry {
    const result = new BufferGeometry()
    result.setAttribute(
      'position',
      new Float32BufferAttribute(this.positions, 3)
    )
    result.setAttribute('normal', new Float32BufferAttribute(this.normals, 3))
    result.setAttribute('color', new Float32BufferAttribute(this.colors, 3))
    result.setIndex(this.indices)
    result.normalizeNormals()
    result.computeBoundingSphere()
    return result
  }
}

// 四节海岸电车以车组中心为原点，车头朝 -X，轮缘贴轨面，弓头接触 y=49 的架空线。
export function createTrain(seed: number): Group {
  const body = new TrainParts()
  const lights = new TrainParts()
  const box = new BoxGeometry()
  const wheel = new CylinderGeometry(0.5, 0.5, 1, 12).rotateX(Math.PI / 2)
  const lamp = new CylinderGeometry(0.5, 0.5, 1, 12).rotateZ(Math.PI / 2)
  const shell = new RoundedBoxGeometry(139, 27, 29.8, 1, 1.8)
  const skirt = new RoundedBoxGeometry(139.6, 10.8, 30.4, 1, 1.4)
  const roof = new RoundedBoxGeometry(139.5, 5, 30.6, 2, 2.45)
  const cream = 0xffe7b1
  const red = 0xff4824
  const navy = 0x122339
  const metal = 0x415268
  const roofGray = 0x888d98
  const trim = 0xffb14f
  const panes = [0xffdfa2, 0xfff1bb, 0xffbc65, 0xffd388, 0x617073, 0xffe4ad]
  let random = seed >>> 0

  // 每辆车的明暗窗格由歌曲种子决定，进度或镜头变化时不闪烁。
  function windowLight(): number {
    random = (Math.imul(random, 1664525) + 1013904223) >>> 0
    return panes[(random >>> 16) % panes.length]
  }

  // 车身两侧重复三组双扇门，车端较窄的边窗与驾驶室挡风玻璃相接。
  function side(cx: number, sign: number) {
    body.add(box, red, cx, 31.1, sign * 14.9, 137, 2.5, 0.45)
    body.add(box, trim, cx, 18, sign * 15.16, 137, 0.8, 0.28)
    body.add(box, 0xae2420, cx, 9.3, sign * 15.16, 137, 1.5, 0.24)
    for (const offset of [-44, 0, 44]) {
      const x = cx + offset
      body.add(box, navy, x, 19.5, sign * 15.22, 13.2, 21.5, 0.38)
      for (const leaf of [-1, 1]) {
        const mid = x + leaf * 3.1
        body.add(box, cream, mid, 23.6, sign * 15.44, 5.8, 11.9, 0.28)
        body.add(box, red, mid, 13.5, sign * 15.44, 5.8, 8.4, 0.28)
        body.add(box, metal, mid, 24, sign * 15.6, 4.8, 9.8, 0.27)
        lights.add(box, 0xffbe69, mid, 24, sign * 15.73, 3.6, 8.6, 0.16)
      }
    }
    for (const end of [-1, 1]) {
      for (const offset of [12.5, 22, 31.5, 56.5, 64.3]) {
        const x = cx + offset * end
        const width = offset > 60 ? 6 : 8.8
        body.add(box, navy, x, 24, sign * 14.96, width, 10.3, 0.42)
        lights.add(
          box,
          windowLight(),
          x,
          24,
          sign * 15.2,
          width - 1.35,
          8.8,
          0.28
        )
        body.add(box, metal, x, 26.8, sign * 15.36, width, 0.55, 0.16)
      }
    }
  }

  // 轮对和转向架按车厢端点布置，车底保留露出天空的空隙。
  function bogie(x: number) {
    body.add(box, navy, x, 6, 0, 25, 3, 22)
    for (const flank of [-1, 1]) {
      for (const axle of [-7, 7]) {
        body.add(wheel, navy, x + axle, 3.5, flank * 10, 7, 7, 3)
        body.add(wheel, metal, x + axle, 3.5, flank * 11.7, 3.2, 3.2, 0.6)
      }
      body.add(box, metal, x, 4, flank * 11.5, 11, 2.4, 0.5)
    }
  }

  // 中间两节车顶的菱形受电弓和横向滑板，最高点与接触线重合。
  function pantograph(x: number) {
    body.add(box, metal, x, 37.6, 0, 18, 1.4, 10)
    for (const direction of [-1, 1]) {
      for (const arm of [-1, 1]) {
        body.add(
          box,
          navy,
          x + direction * 5,
          43 + arm * 2.5,
          0,
          11.6,
          1.25,
          2.4,
          -arm * direction * Math.atan(0.5)
        )
      }
    }
    body.add(box, navy, x, 48.35, 0, 5, 1.3, 20)
  }

  // 车端保留深蓝风挡、琥珀色目的地灯箱、双圆前灯与红色尾灯。
  function cabin(cx: number, end: number) {
    body.add(box, navy, cx + end * 69.5, 24.5, 0, 0.7, 13.4, 26.5)
    for (const side of [-1, 1]) {
      lights.add(
        box,
        0x39607b,
        cx + end * 69.95,
        23.8,
        side * 6.4,
        0.4,
        9.2,
        11.4
      )
      lights.add(
        box,
        0x92b5bb,
        cx + end * 70.2,
        27.4,
        side * 6.4,
        0.3,
        1.2,
        11.4
      )
      body.add(lamp, navy, cx + end * 70, 14, side * 10.1, 1.15, 4.8, 4.8)
      lights.add(
        lamp,
        end < 0 ? 0xfff9cc : 0xff4024,
        cx + end * 70.6,
        14,
        side * 10.1,
        0.52,
        3.6,
        3.6
      )
    }
    lights.add(box, 0xffbe58, cx + end * 70, 29.9, 0, 0.55, 1.5, 8.6)
    body.add(box, navy, cx + end * 69.5, 7.8, 0, 2.1, 3.8, 23.5)
    body.add(box, metal, cx + end * 70.8, 6.6, 0, 2.4, 2.6, 6)
  }

  for (let car = 0; car < 4; car++) {
    const x = (car - 1.5) * 144
    body.add(shell, cream, x, 21, 0)
    body.add(skirt, red, x, 12.6, 0)
    body.add(roof, roofGray, x, 34.5, 0)
    body.add(box, navy, x, 7.1, 0, 137, 2, 27)
    body.add(box, metal, x, 4.7, 0, 57, 4.3, 19)
    for (const sign of [-1, 1]) {
      side(x, sign)
      bogie(x + sign * 48)
      const vent = x + sign * 31
      body.add(box, metal, vent, 37.8, 0, 29, 2, 18)
      body.add(box, roofGray, vent, 39.2, 0, 27, 1.2, 17)
      for (const slit of [-8, -4, 0, 4, 8]) {
        body.add(box, metal, vent + slit, 39.9, 0, 1.8, 0.35, 13)
      }
    }
    if (car < 3) body.add(box, navy, x + 72, 19.8, 0, 6, 24, 20)
    if (car === 0 || car === 3) cabin(x, car === 0 ? -1 : 1)
    else pantograph(x)
  }

  const train = new Group()
  train.name = 'coastal-train'
  train.add(
    new Mesh(body.geometry(), new MeshLambertMaterial({ vertexColors: true })),
    new Mesh(
      lights.geometry(),
      new MeshBasicMaterial({ vertexColors: true, toneMapped: false })
    )
  )
  return train
}
