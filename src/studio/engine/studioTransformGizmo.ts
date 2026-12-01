// @env browser
/**
 * 隧道场景编辑器专用三维变换控制器（独立模块，不修改旧版 src/engines/positionGizmo.ts）
 *
 * 相比旧版仅支持单模式切换，新增：
 * - `all`（默认一体化模式）：轴线上同时展示 X/Y/Z 三向平移箭头 + 绕 X/Y/Z 三轴的 3D 旋转环，
 *   选中设备后直接拖箭头移动、拖圆环旋转，无需反复切模式或去右侧输入角度；
 * - 仍支持切换到 `translate`（仅平移）、`rotate`（仅旋转）、`scale`（仅缩放）；
 * - 按住 Shift 键支持角度 15° 吸附、平移 0.1 m 吸附；实时显示浮动数值 HUD。
 */
import { Cartesian2, Cartesian3, Matrix4, SceneTransforms } from 'cesium'
import type { Viewer } from 'cesium'

export type StudioGizmoMode = 'all' | 'translate' | 'rotate' | 'scale'

export interface StudioGizmoCommitState {
  offset: Cartesian3
  yawDelta: number
  pitchDelta: number
  rollDelta: number
  scale: number
}

export interface StudioTransformGizmoOptions {
  mode?: StudioGizmoMode
  /** 是否允许旋转与缩放（土建设施可关闭旋转，机电设备全部开启） */
  allowRotate?: boolean
  allowScale?: boolean
  initialScale?: number
  onCommit?: (state: StudioGizmoCommitState) => void
  onCancel?: () => void
}

type AxisIndex = 0 | 1 | 2

interface PlaneDef {
  id: string
  a: AxisIndex
  b: AxisIndex
  normalAxis: AxisIndex
  fill: string
  stroke: string
  label: string
}

interface RotateRingDef {
  id: 'yaw' | 'pitch' | 'roll'
  /** 旋转轴索引：2=Z(水平Yaw), 1=Y(俯仰Pitch), 0=X(横滚Roll) */
  axis: AxisIndex
  planeA: AxisIndex
  planeB: AxisIndex
  radiusScale: number
  color: string
  glow: string
  label: string
}

const BOX_EDGES: readonly [number, number][] = [
  [0, 1], [1, 3], [3, 2], [2, 0],
  [4, 5], [5, 7], [7, 6], [6, 4],
  [0, 4], [1, 5], [2, 6], [3, 7],
]

const PLANES: readonly PlaneDef[] = [
  { id: 'xy', a: 0, b: 1, normalAxis: 2, fill: 'rgba(56, 224, 255, 0.28)', stroke: '#54e8ff', label: 'XY 水平面' },
  { id: 'xz', a: 0, b: 2, normalAxis: 1, fill: 'rgba(240, 108, 255, 0.26)', stroke: '#f584ff', label: 'XZ 纵断面' },
  { id: 'yz', a: 1, b: 2, normalAxis: 0, fill: 'rgba(255, 174, 76, 0.28)', stroke: '#ffbe66', label: 'YZ 横断面' },
]

const ROTATE_RINGS: readonly RotateRingDef[] = [
  { id: 'yaw', axis: 2, planeA: 0, planeB: 1, radiusScale: 0.86, color: '#38bdf8', glow: '#bae6fd', label: '水平旋转' },
  { id: 'pitch', axis: 1, planeA: 0, planeB: 2, radiusScale: 0.72, color: '#4ade80', glow: '#bbf7d0', label: '俯仰旋转' },
  { id: 'roll', axis: 0, planeA: 1, planeB: 2, radiusScale: 0.72, color: '#fb7185', glow: '#fecdd3', label: '横滚旋转' },
]

const RING_SEGMENTS = 48

/** 计算鼠标射线与指定世界空间轴线之间的最近投影距离（用于单轴平移/缩放拖拽） */
function axisDistance(
  rayOrigin: Cartesian3,
  rayDirection: Cartesian3,
  origin: Cartesian3,
  axis: Cartesian3,
): number | undefined {
  const dot = Cartesian3.dot(rayDirection, axis)
  const denom = 1 - dot * dot
  if (denom < 0.015) return undefined
  const offset = Cartesian3.subtract(rayOrigin, origin, new Cartesian3())
  return (Cartesian3.dot(offset, axis) - dot * Cartesian3.dot(offset, rayDirection)) / denom
}

/** 计算鼠标射线与指定局部平面（原点 + 法线）的交点在平面双轴上的坐标（用于双轴平移与旋转环角度拾取） */
function planeIntersection(
  rayOrigin: Cartesian3,
  rayDirection: Cartesian3,
  planeOrigin: Cartesian3,
  normal: Cartesian3,
  axisA: Cartesian3,
  axisB: Cartesian3,
): [number, number] | undefined {
  const denom = Cartesian3.dot(rayDirection, normal)
  if (Math.abs(denom) < 0.06) return undefined
  const diff = Cartesian3.subtract(planeOrigin, rayOrigin, new Cartesian3())
  const t = Cartesian3.dot(diff, normal) / denom
  if (t < 0) return undefined
  const hit = Cartesian3.add(rayOrigin, Cartesian3.multiplyByScalar(rayDirection, t, new Cartesian3()), new Cartesian3())
  const rel = Cartesian3.subtract(hit, planeOrigin, new Cartesian3())
  return [Cartesian3.dot(rel, axisA), Cartesian3.dot(rel, axisB)]
}

/** 将角度差值归一化到 [-180°, 180°]，防止旋转跨越 ±180° 边界时发生跳变 */
function normalizeDeltaDeg(deg: number): number {
  let d = deg
  while (d > 180) d -= 360
  while (d < -180) d += 360
  return d
}

export function createStudioTransformGizmo(
  viewer: Viewer,
  frame: Matrix4,
  boxSize: [number, number, number] = [1.2, 1.0, 0.9],
  options: StudioTransformGizmoOptions = {},
) {
  const allowRotate = options.allowRotate !== false
  const allowScale = options.allowScale !== false

  const axes = [
    Cartesian3.UNIT_X,
    Cartesian3.negate(Cartesian3.UNIT_Y, new Cartesian3()),
    Cartesian3.UNIT_Z,
  ].map(a => Cartesian3.normalize(Matrix4.multiplyByPointAsVector(frame, a, new Cartesian3()), new Cartesian3()))

  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  svg.setAttribute('class', 'studio-transform-gizmo')
  svg.setAttribute('aria-label', '三维变换控制器')
  Object.assign(svg.style, {
    position: 'absolute',
    inset: '0',
    width: '100%',
    height: '100%',
    pointerEvents: 'none',
    overflow: 'visible',
    zIndex: '7',
  })
  viewer.container.append(svg)

  const offset = new Cartesian3()
  let mode: StudioGizmoMode = options.mode ?? (allowRotate ? 'all' : 'translate')
  let yawDelta = 0
  let pitchDelta = 0
  let rollDelta = 0
  let scale = options.initialScale ?? 1
  const initialScale = scale

  // 1. 黄色 3D 选中包围线框
  const boxGroup = document.createElementNS(ns, 'g')
  const boxLines = BOX_EDGES.map(() => {
    const line = document.createElementNS(ns, 'line')
    line.setAttribute('stroke', '#ffe63b')
    line.setAttribute('stroke-width', '1.5')
    line.setAttribute('stroke-opacity', '0.92')
    boxGroup.append(line)
    return line
  })
  svg.append(boxGroup)

  // 2. 三平面平移手柄
  const planesGroup = document.createElementNS(ns, 'g')
  const planeHandles = PLANES.map(def => {
    const group = document.createElementNS(ns, 'g')
    const poly = document.createElementNS(ns, 'polygon')
    poly.setAttribute('fill', def.fill)
    poly.setAttribute('stroke', def.stroke)
    poly.setAttribute('stroke-width', '1.4')
    poly.style.pointerEvents = 'all'
    poly.style.cursor = 'move'
    poly.setAttribute('aria-label', def.label)
    group.append(poly)
    planesGroup.append(group)
    return { def, group, poly }
  })
  svg.append(planesGroup)

  // 3. 绕 X / Y / Z 三轴的 3D 旋转圆环（在 all 和 rotate 模式下直接显示在轴线上）
  const rotateGroup = document.createElementNS(ns, 'g')
  const rotateHandles = ROTATE_RINGS.map(def => {
    const group = document.createElementNS(ns, 'g')
    const ring = document.createElementNS(ns, 'path')
    ring.setAttribute('fill', 'none')
    ring.setAttribute('stroke', def.color)
    ring.setAttribute('stroke-width', def.id === 'yaw' ? '2.8' : '2.1')
    ring.setAttribute('stroke-opacity', def.id === 'yaw' ? '0.92' : '0.78')
    if (def.id !== 'yaw') {
      ring.setAttribute('stroke-dasharray', '6 4')
    }

    const hit = document.createElementNS(ns, 'path')
    hit.setAttribute('fill', 'none')
    hit.setAttribute('stroke', 'transparent')
    hit.setAttribute('stroke-width', '18')
    hit.style.pointerEvents = 'stroke'
    hit.style.cursor = 'grab'
    hit.setAttribute('aria-label', def.label)

    const ray = document.createElementNS(ns, 'line')
    ray.setAttribute('stroke', '#ffe63b')
    ray.setAttribute('stroke-width', '2')
    ray.setAttribute('stroke-dasharray', '4 3')
    ray.style.display = 'none'

    const badge = document.createElementNS(ns, 'text')
    badge.textContent = def.label
    badge.setAttribute('fill', def.glow)
    badge.setAttribute('font-size', '11')
    badge.setAttribute('font-weight', '600')
    badge.setAttribute('stroke', '#081326')
    badge.setAttribute('stroke-width', '3')
    badge.style.paintOrder = 'stroke'

    group.append(ring, ray, badge, hit)
    rotateGroup.append(group)
    return { def, group, ring, hit, ray, badge }
  })
  svg.append(rotateGroup)

  // 4. 三轴平移 / 缩放手柄
  const axisColors = [
    { main: '#ff3b3b', dark: '#b81d1d', glow: '#ff8a8a', label: 'X 沿线路' },
    { main: '#24e058', dark: '#119638', glow: '#7dff9e', label: 'Y 横向' },
    { main: '#2e88ff', dark: '#1554b5', glow: '#8ac2ff', label: 'Z 高度' },
  ] as const

  const axisGroup = document.createElementNS(ns, 'g')
  const handles = axes.map((_, i) => {
    const spec = axisColors[i]!
    const group = document.createElementNS(ns, 'g')
    const line = document.createElementNS(ns, 'line')
    const hit = document.createElementNS(ns, 'line')
    const coneLeft = document.createElementNS(ns, 'polygon')
    const coneRight = document.createElementNS(ns, 'polygon')
    const scaleBox = document.createElementNS(ns, 'rect')
    const tipHit = document.createElementNS(ns, 'circle')
    const label = document.createElementNS(ns, 'text')

    line.setAttribute('stroke', spec.main)
    line.setAttribute('stroke-width', '2.6')
    line.setAttribute('stroke-linecap', 'round')
    hit.setAttribute('stroke', 'transparent')
    hit.setAttribute('stroke-width', '22')
    hit.style.pointerEvents = 'stroke'
    hit.style.cursor = 'grab'

    coneLeft.setAttribute('fill', spec.main)
    coneRight.setAttribute('fill', spec.dark)

    scaleBox.setAttribute('width', '12')
    scaleBox.setAttribute('height', '12')
    scaleBox.setAttribute('rx', '2')
    scaleBox.setAttribute('fill', spec.main)
    scaleBox.setAttribute('stroke', '#081326')
    scaleBox.setAttribute('stroke-width', '1.4')
    scaleBox.style.display = 'none'

    tipHit.setAttribute('r', '14')
    tipHit.setAttribute('fill', 'transparent')
    tipHit.style.pointerEvents = 'all'
    tipHit.style.cursor = 'grab'

    label.textContent = spec.label
    label.setAttribute('fill', spec.glow)
    label.setAttribute('font-size', '11.5')
    label.setAttribute('font-weight', '600')
    label.setAttribute('stroke', '#081326')
    label.setAttribute('stroke-width', '3')
    label.style.paintOrder = 'stroke'

    group.append(line, coneLeft, coneRight, scaleBox, label, hit, tipHit)
    axisGroup.append(group)
    return { group, line, hit, tipHit, coneLeft, coneRight, scaleBox, label, spec }
  })
  svg.append(axisGroup)

  // 中心原点圆点
  const originDot = document.createElementNS(ns, 'circle')
  originDot.setAttribute('r', '4.8')
  originDot.setAttribute('fill', '#ffffff')
  originDot.setAttribute('stroke', '#0b1730')
  originDot.setAttribute('stroke-width', '1.6')
  originDot.style.pointerEvents = 'all'
  svg.append(originDot)

  // 实时拖拽数值 HUD
  const readoutGroup = document.createElementNS(ns, 'g')
  readoutGroup.style.display = 'none'
  const readoutBg = document.createElementNS(ns, 'rect')
  readoutBg.setAttribute('rx', '6')
  readoutBg.setAttribute('fill', 'rgba(8, 17, 38, 0.92)')
  readoutBg.setAttribute('stroke', '#ffe63b')
  readoutBg.setAttribute('stroke-width', '1')
  const readoutText = document.createElementNS(ns, 'text')
  readoutText.setAttribute('fill', '#fff5b8')
  readoutText.setAttribute('font-size', '12')
  readoutText.setAttribute('font-weight', '600')
  readoutGroup.append(readoutBg, readoutText)
  svg.append(readoutGroup)

  type HoverTarget =
    | { kind: 'axis'; index: number }
    | { kind: 'plane'; id: string }
    | { kind: 'rotate'; id: RotateRingDef['id'] }
    | { kind: 'uniform-scale' }
    | null

  type DragState =
    | { kind: 'axis'; axis: AxisIndex; start: number; offset: Cartesian3; originAtStart: Cartesian3; moved: boolean }
    | { kind: 'plane'; def: PlaneDef; startA: number; startB: number; offset: Cartesian3; originAtStart: Cartesian3; moved: boolean }
    | { kind: 'rotate'; def: RotateRingDef; startAngleRad: number; startDeg: number; originAtStart: Cartesian3; moved: boolean }
    | { kind: 'scale'; axis?: AxisIndex; startScreenX: number; startScale: number; startDist?: number; originAtStart: Cartesian3; moved: boolean }
    | undefined

  let hovered: HoverTarget = null
  let drag: DragState
  let inputs = true
  let pointerScreen: { x: number; y: number } | null = null

  function currentCenter(): Cartesian3 {
    return Matrix4.multiplyByPoint(frame, new Cartesian3(offset.x, -offset.y, offset.z), new Cartesian3())
  }

  function getRingDelta(id: RotateRingDef['id']): number {
    if (id === 'yaw') return yawDelta
    if (id === 'pitch') return pitchDelta
    return rollDelta
  }

  function setRingDelta(id: RotateRingDef['id'], deg: number): void {
    if (id === 'yaw') yawDelta = deg
    else if (id === 'pitch') pitchDelta = deg
    else rollDelta = deg
  }

  function applyHighlightStyles(): void {
    const activeAxis =
      (drag?.kind === 'axis' || drag?.kind === 'scale') && drag.axis !== undefined
        ? drag.axis
        : hovered?.kind === 'axis'
          ? hovered.index
          : -1
    const activePlane = drag?.kind === 'plane' ? drag.def.id : hovered?.kind === 'plane' ? hovered.id : ''
    const activeRotate = drag?.kind === 'rotate' ? drag.def.id : hovered?.kind === 'rotate' ? hovered.id : ''
    const hasFocus = activeAxis !== -1 || activePlane !== '' || activeRotate !== ''

    handles.forEach((h, i) => {
      const active = activeAxis === i || (drag?.kind === 'plane' && (drag.def.a === i || drag.def.b === i))
      h.line.setAttribute('stroke-width', active ? '4' : '2.6')
      h.line.setAttribute('stroke', active ? h.spec.glow : h.spec.main)
      h.group.style.opacity = hasFocus && !active ? '0.38' : '1'
      const cursor = drag ? 'grabbing' : 'grab'
      h.hit.style.cursor = cursor
      h.tipHit.style.cursor = cursor
    })

    planeHandles.forEach(p => {
      const active = activePlane === p.def.id
      p.poly.setAttribute('fill-opacity', active ? '1' : hasFocus ? '0.28' : '0.72')
      p.poly.setAttribute('stroke-width', active ? '2.4' : '1.4')
      p.poly.style.cursor = drag ? 'grabbing' : 'move'
    })

    rotateHandles.forEach(r => {
      const active = activeRotate === r.def.id
      r.ring.setAttribute('stroke-width', active ? '4.4' : r.def.id === 'yaw' ? '2.8' : '2.1')
      r.ring.setAttribute('stroke', active ? r.def.glow : r.def.color)
      r.group.style.opacity = hasFocus && !active ? '0.32' : '1'
      r.ray.style.display = drag?.kind === 'rotate' && drag.def.id === r.def.id ? '' : 'none'
      r.hit.style.cursor = drag?.kind === 'rotate' ? 'grabbing' : 'grab'
    })

    originDot.setAttribute('r', mode === 'scale' ? '7' : '4.6')
    originDot.setAttribute('fill', mode === 'scale' ? '#ffe63b' : '#ffffff')
    originDot.style.cursor = mode === 'scale' ? (drag ? 'grabbing' : 'ew-resize') : 'default'
  }

  function updateReadout(): void {
    if (!drag || !pointerScreen) {
      readoutGroup.style.display = 'none'
      return
    }
    const fmtM = (v: number) => `${v >= 0 ? '+' : ''}${v.toFixed(2)} m`
    const fmtDeg = (v: number) => `${v >= 0 ? '+' : ''}${v.toFixed(1)}°`
    const names = ['X', 'Y', 'Z'] as const
    const vals = [offset.x, offset.y, offset.z] as const
    let text = ''
    if (drag.kind === 'axis') {
      text = `Δ${names[drag.axis]} ${fmtM(vals[drag.axis]!)}`
    } else if (drag.kind === 'plane') {
      text = `Δ${names[drag.def.a]} ${fmtM(vals[drag.def.a]!)} · Δ${names[drag.def.b]} ${fmtM(vals[drag.def.b]!)}`
    } else if (drag.kind === 'rotate') {
      text = `${drag.def.label} ${fmtDeg(getRingDelta(drag.def.id))}`
    } else {
      text = `缩放 ×${scale.toFixed(2)}`
    }

    readoutText.textContent = text
    const x = pointerScreen.x + 16
    const y = pointerScreen.y - 18
    readoutText.setAttribute('x', String(x + 8))
    readoutText.setAttribute('y', String(y + 16))
    const width = Math.max(108, text.length * 8.6 + 18)
    readoutBg.setAttribute('x', String(x))
    readoutBg.setAttribute('y', String(y))
    readoutBg.setAttribute('width', String(width))
    readoutBg.setAttribute('height', '24')
    readoutGroup.style.display = ''
  }

  function render(): void {
    const center = currentCenter()
    const camDist = Cartesian3.distance(viewer.camera.positionWC, center)
    const size = Math.max(1.15, Math.min(16, camDist * 0.14))
    const maxBoxDim = Math.max(boxSize[0], boxSize[1], boxSize[2])
    const ringBase = Math.max(size, Math.min(18, maxBoxDim * 0.62))
    const start = SceneTransforms.worldToWindowCoordinates(viewer.scene, center)

    // 1. 黄色包围盒线框
    const relScale = initialScale > 0 ? scale / initialScale : 1
    const hx = boxSize[0] * 0.5 * relScale
    const hy = boxSize[1] * 0.5 * relScale
    const hz = boxSize[2] * 0.5 * relScale
    const corners: (Cartesian2 | undefined)[] = []
    for (const sx of [-1, 1]) {
      for (const sy of [-1, 1]) {
        for (const sz of [-1, 1]) {
          const p = Matrix4.multiplyByPoint(
            frame,
            new Cartesian3(offset.x + sx * hx, -offset.y + sy * hy, offset.z + sz * hz),
            new Cartesian3(),
          )
          corners.push(SceneTransforms.worldToWindowCoordinates(viewer.scene, p))
        }
      }
    }
    const boxVisible = corners.every(Boolean)
    boxGroup.style.display = boxVisible ? '' : 'none'
    if (boxVisible) {
      BOX_EDGES.forEach(([a, b], idx) => {
        const p1 = corners[a]!
        const p2 = corners[b]!
        const line = boxLines[idx]!
        line.setAttribute('x1', String(p1.x))
        line.setAttribute('y1', String(p1.y))
        line.setAttribute('x2', String(p2.x))
        line.setAttribute('y2', String(p2.y))
      })
    }

    originDot.style.display = start ? '' : 'none'
    if (start) {
      originDot.setAttribute('cx', String(start.x))
      originDot.setAttribute('cy', String(start.y))
    }

    const showAxes = mode === 'all' || mode === 'translate' || mode === 'scale'
    const showPlanes = mode === 'all' || mode === 'translate'
    const showRotate = allowRotate && (mode === 'all' || mode === 'rotate')

    axisGroup.style.display = showAxes ? '' : 'none'
    planesGroup.style.display = showPlanes ? '' : 'none'
    rotateGroup.style.display = showRotate ? '' : 'none'

    // 2. 平面平移手柄
    if (showPlanes && start) {
      const planeSpan = size * 0.3
      for (const p of planeHandles) {
        const va = Cartesian3.multiplyByScalar(axes[p.def.a]!, planeSpan, new Cartesian3())
        const vb = Cartesian3.multiplyByScalar(axes[p.def.b]!, planeSpan, new Cartesian3())
        const pA = SceneTransforms.worldToWindowCoordinates(viewer.scene, Cartesian3.add(center, va, new Cartesian3()))
        const pB = SceneTransforms.worldToWindowCoordinates(viewer.scene, Cartesian3.add(center, vb, new Cartesian3()))
        const pAB = SceneTransforms.worldToWindowCoordinates(
          viewer.scene,
          Cartesian3.add(Cartesian3.add(center, va, new Cartesian3()), vb, new Cartesian3()),
        )
        if (!pA || !pB || !pAB) {
          p.group.style.display = 'none'
          continue
        }
        p.group.style.display = ''
        p.poly.setAttribute('points', `${start.x},${start.y} ${pA.x},${pA.y} ${pAB.x},${pAB.y} ${pB.x},${pB.y}`)
      }
    }

    // 3. X/Y/Z 旋转圆环（分段绘制可见弧段，近距离视角也不会整圈消失）
    if (showRotate && start) {
      for (const r of rotateHandles) {
        const radius = ringBase * r.def.radiusScale
        let pathData = ''
        let penDown = false
        let visiblePts = 0
        for (let step = 0; step <= RING_SEGMENTS; step++) {
          const angle = (step / RING_SEGMENTS) * Math.PI * 2
          const worldPt = Cartesian3.add(
            center,
            Cartesian3.add(
              Cartesian3.multiplyByScalar(axes[r.def.planeA]!, Math.cos(angle) * radius, new Cartesian3()),
              Cartesian3.multiplyByScalar(axes[r.def.planeB]!, Math.sin(angle) * radius, new Cartesian3()),
              new Cartesian3(),
            ),
            new Cartesian3(),
          )
          const screenPt = SceneTransforms.worldToWindowCoordinates(viewer.scene, worldPt)
          if (!screenPt || !Number.isFinite(screenPt.x) || !Number.isFinite(screenPt.y)) {
            penDown = false
            continue
          }
          pathData += `${penDown ? 'L' : 'M'}${screenPt.x.toFixed(1)},${screenPt.y.toFixed(1)} `
          penDown = true
          visiblePts++
        }
        r.group.style.display = visiblePts >= 4 ? '' : 'none'
        if (visiblePts < 4) continue

        r.ring.setAttribute('d', pathData)
        r.hit.setAttribute('d', pathData)

        // 标签贴在各自圆环的不同象限位置，避免彼此重叠
        const labelAngle = r.def.id === 'yaw' ? Math.PI * 0.75 : r.def.id === 'pitch' ? Math.PI * 0.35 : Math.PI * 1.65
        const labelWorld = Cartesian3.add(
          center,
          Cartesian3.add(
            Cartesian3.multiplyByScalar(axes[r.def.planeA]!, Math.cos(labelAngle) * radius, new Cartesian3()),
            Cartesian3.multiplyByScalar(axes[r.def.planeB]!, Math.sin(labelAngle) * radius, new Cartesian3()),
            new Cartesian3(),
          ),
          new Cartesian3(),
        )
        const labelScreen = SceneTransforms.worldToWindowCoordinates(viewer.scene, labelWorld)
        if (labelScreen) {
          r.badge.style.display = mode === 'rotate' || r.def.id === 'yaw' ? '' : 'none'
          r.badge.setAttribute('x', String(labelScreen.x + 6))
          r.badge.setAttribute('y', String(labelScreen.y - 4))
        }

        // 拖拽旋转时画出实时角度射线
        if (drag?.kind === 'rotate' && drag.def.id === r.def.id) {
          const rad = (-getRingDelta(r.def.id) * Math.PI) / 180
          const tipWorld = Cartesian3.add(
            center,
            Cartesian3.add(
              Cartesian3.multiplyByScalar(axes[r.def.planeA]!, Math.cos(rad) * radius, new Cartesian3()),
              Cartesian3.multiplyByScalar(axes[r.def.planeB]!, Math.sin(rad) * radius, new Cartesian3()),
              new Cartesian3(),
            ),
            new Cartesian3(),
          )
          const tipScreen = SceneTransforms.worldToWindowCoordinates(viewer.scene, tipWorld)
          if (tipScreen) {
            r.ray.setAttribute('x1', String(start.x))
            r.ray.setAttribute('y1', String(start.y))
            r.ray.setAttribute('x2', String(tipScreen.x))
            r.ray.setAttribute('y2', String(tipScreen.y))
          }
        }
      }
    }

    // 4. 三轴平移箭头 / 缩放方块
    if (showAxes && start) {
      handles.forEach((h, i) => {
        const end = SceneTransforms.worldToWindowCoordinates(
          viewer.scene,
          Cartesian3.add(center, Cartesian3.multiplyByScalar(axes[i]!, size, new Cartesian3()), new Cartesian3()),
        )
        h.group.style.display = end ? '' : 'none'
        if (!end) return

        const dx = end.x - start.x
        const dy = end.y - start.y
        const len = Math.max(1, Math.hypot(dx, dy))
        const ux = dx / len
        const uy = dy / len

        if (mode !== 'scale') {
          const coneLen = 17
          const coneHalf = 6
          const baseX = end.x - ux * coneLen
          const baseY = end.y - uy * coneLen
          const leftX = baseX - uy * coneHalf
          const leftY = baseY + ux * coneHalf
          const rightX = baseX + uy * coneHalf
          const rightY = baseY - ux * coneHalf

          for (const line of [h.line, h.hit]) {
            line.setAttribute('x1', String(start.x))
            line.setAttribute('y1', String(start.y))
            line.setAttribute('x2', String(baseX))
            line.setAttribute('y2', String(baseY))
          }
          h.coneLeft.style.display = ''
          h.coneRight.style.display = ''
          h.scaleBox.style.display = 'none'
          h.coneLeft.setAttribute('points', `${end.x},${end.y} ${leftX},${leftY} ${baseX},${baseY}`)
          h.coneRight.setAttribute('points', `${end.x},${end.y} ${baseX},${baseY} ${rightX},${rightY}`)
        } else {
          for (const line of [h.line, h.hit]) {
            line.setAttribute('x1', String(start.x))
            line.setAttribute('y1', String(start.y))
            line.setAttribute('x2', String(end.x))
            line.setAttribute('y2', String(end.y))
          }
          h.coneLeft.style.display = 'none'
          h.coneRight.style.display = 'none'
          h.scaleBox.style.display = ''
          h.scaleBox.setAttribute('x', String(end.x - 6))
          h.scaleBox.setAttribute('y', String(end.y - 6))
        }
        h.tipHit.setAttribute('cx', String(end.x - ux * 6))
        h.tipHit.setAttribute('cy', String(end.y - uy * 6))
        h.label.setAttribute('x', String(end.x + ux * 10 + 4))
        h.label.setAttribute('y', String(end.y + uy * 10 + 4))
      })
    }

    applyHighlightStyles()
    updateReadout()
  }

  const rayAt = (event: PointerEvent) => {
    const bounds = viewer.canvas.getBoundingClientRect()
    pointerScreen = { x: event.clientX - bounds.left, y: event.clientY - bounds.top }
    return viewer.camera.getPickRay(new Cartesian2(pointerScreen.x, pointerScreen.y))
  }

  const release = () => {
    const finished = drag
    if (drag) viewer.scene.screenSpaceCameraController.enableInputs = inputs
    drag = undefined
    pointerScreen = null
    applyHighlightStyles()
    updateReadout()
    if (finished?.moved) {
      options.onCommit?.({
        offset: Cartesian3.clone(offset),
        yawDelta,
        pitchDelta,
        rollDelta,
        scale,
      })
    }
  }

  // 绑定平移 / 缩放轴拖拽
  handles.forEach((h, i) => {
    const axis = i as AxisIndex
    for (const el of [h.hit, h.tipHit]) {
      el.addEventListener('pointerenter', () => {
        hovered = { kind: 'axis', index: axis }
        applyHighlightStyles()
      })
      el.addEventListener('pointerleave', () => {
        if (hovered?.kind === 'axis' && hovered.index === axis) hovered = null
        applyHighlightStyles()
      })
      el.addEventListener('pointerdown', event => {
        const e = event as PointerEvent
        const ray = rayAt(e)
        if (!ray) return
        const originAtStart = currentCenter()
        const start = axisDistance(ray.origin, ray.direction, originAtStart, axes[axis]!)
        if (start === undefined) return
        e.preventDefault()
        e.stopPropagation()
        inputs = viewer.scene.screenSpaceCameraController.enableInputs
        if (mode === 'scale' && allowScale) {
          drag = { kind: 'scale', axis, startScreenX: e.clientX, startScale: scale, startDist: start, originAtStart, moved: false }
        } else {
          drag = { kind: 'axis', axis, start, offset: Cartesian3.clone(offset), originAtStart, moved: false }
        }
        viewer.scene.screenSpaceCameraController.enableInputs = false
        el.setPointerCapture(e.pointerId)
        applyHighlightStyles()
        updateReadout()
      })
    }
  })

  // 绑定平面平移拖拽
  planeHandles.forEach(p => {
    p.poly.addEventListener('pointerenter', () => {
      hovered = { kind: 'plane', id: p.def.id }
      applyHighlightStyles()
    })
    p.poly.addEventListener('pointerleave', () => {
      if (hovered?.kind === 'plane' && hovered.id === p.def.id) hovered = null
      applyHighlightStyles()
    })
    p.poly.addEventListener('pointerdown', event => {
      const e = event as PointerEvent
      const ray = rayAt(e)
      if (!ray) return
      const originAtStart = currentCenter()
      const hit = planeIntersection(
        ray.origin,
        ray.direction,
        originAtStart,
        axes[p.def.normalAxis]!,
        axes[p.def.a]!,
        axes[p.def.b]!,
      )
      if (!hit) return
      e.preventDefault()
      e.stopPropagation()
      inputs = viewer.scene.screenSpaceCameraController.enableInputs
      drag = { kind: 'plane', def: p.def, startA: hit[0], startB: hit[1], offset: Cartesian3.clone(offset), originAtStart, moved: false }
      viewer.scene.screenSpaceCameraController.enableInputs = false
      p.poly.setPointerCapture(e.pointerId)
      applyHighlightStyles()
      updateReadout()
    })
  })

  // 绑定三轴旋转圆环拖拽
  rotateHandles.forEach(r => {
    r.hit.addEventListener('pointerenter', () => {
      hovered = { kind: 'rotate', id: r.def.id }
      applyHighlightStyles()
    })
    r.hit.addEventListener('pointerleave', () => {
      if (hovered?.kind === 'rotate' && hovered.id === r.def.id) hovered = null
      applyHighlightStyles()
    })
    r.hit.addEventListener('pointerdown', event => {
      if (!allowRotate) return
      const e = event as PointerEvent
      const ray = rayAt(e)
      if (!ray) return
      const originAtStart = currentCenter()
      const hit = planeIntersection(
        ray.origin,
        ray.direction,
        originAtStart,
        axes[r.def.axis]!,
        axes[r.def.planeA]!,
        axes[r.def.planeB]!,
      )
      if (!hit) return
      e.preventDefault()
      e.stopPropagation()
      inputs = viewer.scene.screenSpaceCameraController.enableInputs
      drag = {
        kind: 'rotate',
        def: r.def,
        startAngleRad: Math.atan2(hit[1], hit[0]),
        startDeg: getRingDelta(r.def.id),
        originAtStart,
        moved: false,
      }
      viewer.scene.screenSpaceCameraController.enableInputs = false
      r.hit.setPointerCapture(e.pointerId)
      applyHighlightStyles()
      updateReadout()
    })
  })

  // 中心点统一缩放（缩放模式下）
  originDot.addEventListener('pointerdown', event => {
    if (mode !== 'scale' || !allowScale) return
    const e = event as PointerEvent
    e.preventDefault()
    e.stopPropagation()
    rayAt(e)
    inputs = viewer.scene.screenSpaceCameraController.enableInputs
    drag = { kind: 'scale', startScreenX: e.clientX, startScale: scale, originAtStart: currentCenter(), moved: false }
    viewer.scene.screenSpaceCameraController.enableInputs = false
    originDot.setPointerCapture(e.pointerId)
    applyHighlightStyles()
    updateReadout()
  })

  const move = (event: PointerEvent) => {
    if (!drag) return
    const ray = rayAt(event)
    if (!ray) return
    const keys = ['x', 'y', 'z'] as const
    const snapPos = (v: number) => (event.shiftKey ? Math.round(v * 10) / 10 : v)
    const snapDeg = (v: number) => (event.shiftKey ? Math.round(v / 15) * 15 : v)

    if (drag.kind === 'axis') {
      const dist = axisDistance(ray.origin, ray.direction, drag.originAtStart, axes[drag.axis]!)
      if (dist === undefined) return
      Cartesian3.clone(drag.offset, offset)
      const k = keys[drag.axis]!
      offset[k] = snapPos(offset[k] + (dist - drag.start))
      drag.moved = true
    } else if (drag.kind === 'plane') {
      const hit = planeIntersection(
        ray.origin,
        ray.direction,
        drag.originAtStart,
        axes[drag.def.normalAxis]!,
        axes[drag.def.a]!,
        axes[drag.def.b]!,
      )
      if (!hit) return
      Cartesian3.clone(drag.offset, offset)
      const kA = keys[drag.def.a]!
      const kB = keys[drag.def.b]!
      offset[kA] = snapPos(offset[kA] + (hit[0] - drag.startA))
      offset[kB] = snapPos(offset[kB] + (hit[1] - drag.startB))
      drag.moved = true
    } else if (drag.kind === 'rotate') {
      const hit = planeIntersection(
        ray.origin,
        ray.direction,
        drag.originAtStart,
        axes[drag.def.axis]!,
        axes[drag.def.planeA]!,
        axes[drag.def.planeB]!,
      )
      if (!hit) return
      const currentAngleRad = Math.atan2(hit[1], hit[0])
      const deltaDeg = normalizeDeltaDeg(((drag.startAngleRad - currentAngleRad) * 180) / Math.PI)
      setRingDelta(drag.def.id, snapDeg(drag.startDeg + deltaDeg))
      drag.moved = true
    } else if (drag.kind === 'scale') {
      let factor = drag.startScale
      if (drag.axis !== undefined && drag.startDist !== undefined) {
        const dist = axisDistance(ray.origin, ray.direction, drag.originAtStart, axes[drag.axis]!)
        if (dist !== undefined) factor = drag.startScale + (dist - drag.startDist) * 0.35
      } else {
        factor = drag.startScale + (event.clientX - drag.startScreenX) * 0.008
      }
      scale = Math.max(0.2, Math.min(5, factor))
      drag.moved = true
    }

    render()
    viewer.scene.requestRender()
  }

  const keyHandler = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopImmediatePropagation()
      options.onCancel?.()
    }
  }

  render()
  const stopTick = viewer.scene.preRender.addEventListener(render)
  window.addEventListener('keydown', keyHandler, true)
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', release)
  window.addEventListener('pointercancel', release)

  return {
    setMode(next: StudioGizmoMode) {
      mode = !allowRotate && (next === 'rotate' || next === 'all') ? 'translate' : next
      render()
      viewer.scene.requestRender()
    },
    dispose() {
      drag = undefined
      viewer.scene.screenSpaceCameraController.enableInputs = inputs
      stopTick()
      svg.remove()
      window.removeEventListener('keydown', keyHandler, true)
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', release)
      window.removeEventListener('pointercancel', release)
      viewer.scene.requestRender()
    },
  }
}
