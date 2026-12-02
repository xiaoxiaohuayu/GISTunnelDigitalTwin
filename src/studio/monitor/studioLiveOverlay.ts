// @env browser
/**
 * 实景地图运行监控 3D 实时图层（500 车级两级 LOD 高性能引擎，零侵入编辑器）
 *
 * 两级 LOD 混排架构（支持 500 辆车稳定高帧率运行）：
 * 1. Tier 1 近景高保真 GLB 模型池（固定 56 台可复用 Model，按 5 种车型共享 5 个 CustomShader）：
 *    每帧自动分配给距离相机最近的 56 辆在途车辆（240m 内），近景与洞内始终是完整 3D GLB 车模；
 * 2. Tier 2 中远景单 DrawCall 车流批次（BillboardCollection）：
 *    超出近景池的其余 440+ 辆车用预烘焙彩色车体图标在 1 次 DrawCall 内完成绘制，远景车流绵延流畅；
 * 3. Tier 3 固定 12 槽位近景车牌 HUD 池：
 *    每 260ms 按「异常停车优先 + 距相机最近 150m 内」动态绑定，彻底消除 TextureAtlas 膨胀；
 * 4. 分车道 O(N log N) 线性跟车防追尾 + 预分配 scratch 矩阵消除每帧 GC 抖动。
 */
import {
  Axis,
  BillboardCollection,
  BoxGeometry,
  Cartesian2,
  Cartesian3,
  Color,
  ColorGeometryInstanceAttribute,
  CylinderGeometry,
  DistanceDisplayCondition,
  GeometryInstance,
  HorizontalOrigin,
  LabelCollection,
  LabelStyle,
  Matrix3,
  Matrix4,
  Model,
  NearFarScalar,
  PerInstanceColorAppearance,
  Primitive,
  VerticalOrigin,
} from 'cesium'
import type { Billboard, CustomShader, Viewer } from 'cesium'
import type { TunnelSurvey } from '../../types/tunnel'
import { modelAssetUrl } from '../../engines/modelAssets'
import { surveyFrame } from '../../engines/projectSurvey'
import { tunnelPoint } from '../../engines/tunnelDetails'
import { equipmentShader, setEquipmentLighting } from '../../engines/tunnelSystems'
import { illuminationAt, initialSystems } from '../../engines/tunnelSystemsState'
import type { TunnelSceneDocument } from '../schema/tunnelSchema'
import { formatChainage } from '../geometry/alignmentMath'
import { computeLaneCenters } from '../devices/devicePlacement'
import {
  pickRandomCruiseSpeed,
  type LiveVehicleSnapshot,
  type MockDeviceAlert,
  type MockTrafficEvent,
  type MockVehicleConfig,
  type TrafficDensity,
  type VehicleModelKind,
} from './studioMockOperations'

interface RuntimeVehicle {
  cfg: MockVehicleConfig
  laneKey: string
  currentLaneIndex: number
  currentLateral: number
  targetLateral: number
  laneSlotIndex: number
  laneSlotTotal: number
  active: boolean
  entryCooldown: number
  speedPhase: number
  farMarker: Billboard
  worldPos: Cartesian3
  station: number
  currentSpeedKmh: number
  status: LiveVehicleSnapshot['status']
  distToCam: number
}

interface GlbPoolSlot {
  kind: VehicleModelKind
  model: Model | null
  lastLightLevel: number
}

interface HudSlot {
  billboard: Billboard
  boundVehicleId: string | null
  lastRenderKey: string
}

const MAX_HUD_CARDS = 12
const HUD_MAX_DISTANCE = 150
const HUD_REFRESH_INTERVAL_MS = 260
const NEAR_GLB_RADIUS = 260

/** 近景 GLB 复用池配额（共 56 台高保真 3D 车模，覆盖全部 5 种车型） */
const GLB_POOL_QUOTA: Record<VehicleModelKind, number> = {
  'car-blue': 14,
  'car-white': 14,
  'car-orange': 12,
  'car-van': 10,
  'car-audi': 6,
}

const DENSITY_RATIO: Record<TrafficDensity, number> = {
  low: 0.032,    // ~16 辆（稀疏低峰）
  normal: 0.072, // ~36 辆（日常自然车流）
  high: 0.2,     // ~100 辆（高峰密集）
  peak: 0.48,    // ~240 辆（超高峰）
  extreme: 1.0,  // 500 辆全开压测
}

/** 预烘焙中远景车体图标（5 种车型各生成 1 张 48×24 纹理，500 辆车共用 1 次 DrawCall） */
function renderFarVehicleSprite(kind: VehicleModelKind): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = 48
  canvas.height = 24
  const ctx = canvas.getContext('2d')!
  const bodyColors: Record<VehicleModelKind, string> = {
    'car-blue': '#3b82f6',
    'car-white': '#e2e8f0',
    'car-orange': '#f97316',
    'car-van': '#cbd5e1',
    'car-audi': '#38bdf8',
  }
  ctx.clearRect(0, 0, 48, 24)
  ctx.fillStyle = 'rgba(8, 14, 26, 0.55)'
  ctx.beginPath()
  ctx.roundRect(4, 5, 40, 16, 6)
  ctx.fill()

  ctx.fillStyle = bodyColors[kind]
  ctx.beginPath()
  ctx.roundRect(6, 4, 36, 14, 5)
  ctx.fill()

  // 前大灯暖白点 + 尾灯微红点，高空俯视呈现逼真车流光点感
  ctx.fillStyle = '#fef08a'
  ctx.fillRect(38, 6, 4, 3)
  ctx.fillRect(38, 13, 4, 3)
  ctx.fillStyle = '#f87171'
  ctx.fillRect(6, 6, 3, 3)
  ctx.fillRect(6, 13, 3, 3)
  return canvas
}

/** 绘制随车悬浮小窗体（展示真实车牌色徽章、车型、车牌颜色与实时移动速度） */
function renderVehicleHudCanvas(
  cfg: MockVehicleConfig,
  speedKmh: number,
  status: LiveVehicleSnapshot['status'],
): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = 296
  canvas.height = 104
  const ctx = canvas.getContext('2d')!

  const drawRoundRect = (x: number, y: number, w: number, h: number, r: number) => {
    ctx.beginPath()
    ctx.moveTo(x + r, y)
    ctx.lineTo(x + w - r, y)
    ctx.quadraticCurveTo(x + w, y, x + w, y + r)
    ctx.lineTo(x + w, y + h - r)
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h)
    ctx.lineTo(x + r, y + h)
    ctx.quadraticCurveTo(x, y + h, x, y + h - r)
    ctx.lineTo(x, y + r)
    ctx.quadraticCurveTo(x, y, x + r, y)
    ctx.closePath()
  }

  const borderCol =
    status === 'stopped' ? '#ff6b63' : status === 'slow' ? '#ffb84d' : '#4ea8ff'
  drawRoundRect(4, 4, 288, 84, 12)
  ctx.fillStyle = 'rgba(11, 18, 32, 0.90)'
  ctx.fill()
  ctx.lineWidth = 2.2
  ctx.strokeStyle = borderCol
  ctx.stroke()

  ctx.beginPath()
  ctx.moveTo(140, 88)
  ctx.lineTo(156, 88)
  ctx.lineTo(148, 100)
  ctx.closePath()
  ctx.fillStyle = borderCol
  ctx.fill()

  drawRoundRect(14, 14, 152, 34, 6)
  if (cfg.plateColor === 'green') {
    const grad = ctx.createLinearGradient(14, 14, 14, 48)
    grad.addColorStop(0, '#eefcf3')
    grad.addColorStop(1, '#34d17a')
    ctx.fillStyle = grad
  } else if (cfg.plateColor === 'yellow') {
    ctx.fillStyle = '#f5bd1f'
  } else {
    ctx.fillStyle = '#1456c8'
  }
  ctx.fill()
  ctx.lineWidth = 1.6
  ctx.strokeStyle = cfg.plateColor === 'blue' ? 'rgba(255,255,255,0.75)' : 'rgba(15,23,42,0.55)'
  ctx.stroke()

  ctx.font = '700 20px "DIN Alternate", "PingFang SC", "Microsoft YaHei", sans-serif'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillStyle = cfg.plateColor === 'blue' ? '#ffffff' : '#0f172a'
  ctx.fillText(cfg.plate, 90, 32)

  ctx.textAlign = 'right'
  ctx.font = '700 22px "DIN Alternate", "Helvetica Neue", sans-serif'
  ctx.fillStyle =
    status === 'stopped' ? '#ff7b72' : status === 'slow' ? '#ffb84d' : '#4ce0a2'
  ctx.fillText(`${speedKmh}`, 246, 32)
  ctx.font = '600 13px "PingFang SC", sans-serif'
  ctx.fillStyle = 'rgba(216, 228, 248, 0.85)'
  ctx.fillText('km/h', 282, 34)

  ctx.textAlign = 'left'
  ctx.font = '500 15px "PingFang SC", "Microsoft YaHei", sans-serif'
  ctx.fillStyle = '#dbe7fa'
  ctx.fillText(`车型: ${cfg.vehicleType}`, 16, 68)

  ctx.textAlign = 'right'
  const tagColor =
    cfg.plateColor === 'green' ? '#58e296' : cfg.plateColor === 'yellow' ? '#ffd052' : '#7eb6ff'
  ctx.fillStyle = tagColor
  ctx.fillText(`${cfg.plateColorLabel}`, 282, 68)

  return canvas
}

export interface LiveTrafficPerfStats {
  fps: number
  glbCount: number
  farCount: number
  totalActive: number
  lodEnabled: boolean
}

export interface StudioLiveOverlayHandle {
  setTrafficVisible: (visible: boolean) => void
  setTrafficPaused: (paused: boolean) => void
  setTrafficDensity: (density: TrafficDensity) => void
  setTrafficLodEnabled: (enabled: boolean) => void
  updateAlerts: (alerts: readonly MockDeviceAlert[]) => void
  updateEvents: (events: readonly MockTrafficEvent[]) => void
  getVehicleSnapshots: () => LiveVehicleSnapshot[]
  dispose: () => void
}

export function createStudioLiveOverlay(
  viewer: Viewer,
  survey: TunnelSurvey,
  doc: TunnelSceneDocument,
  vehicleConfigs: readonly MockVehicleConfig[],
  initialAlerts: readonly MockDeviceAlert[],
  initialEvents: readonly MockTrafficEvent[],
  onSnapshots?: (snapshots: LiveVehicleSnapshot[]) => void,
  onPerfStats?: (stats: LiveTrafficPerfStats) => void,
): StudioLiveOverlayHandle {
  let disposed = false
  let trafficVisible = true
  let trafficPaused = false
  let trafficDensity: TrafficDensity = 'normal'
  let lodEnabled = true
  let fullGlbPoolExpanded = false
  let activeEvents: MockTrafficEvent[] = [...initialEvents]

  const boreStartMap = new Map(doc.tunnel.bores.map(b => [b.id, b.startChainage]))
  const boreInfoMap = new Map(
    doc.tunnel.bores.map(b => [
      b.id,
      {
        direction: b.direction,
        laneCenters: computeLaneCenters(b),
      },
    ]),
  )
  const gradeRot = Matrix3.fromRotationY(-Math.atan(survey.grade / 100))
  const rotForward = Matrix3.multiply(gradeRot, Matrix3.fromRotationZ(0), new Matrix3())
  const rotBackward = Matrix3.multiply(gradeRot, Matrix3.fromRotationZ(Math.PI), new Matrix3())

  const scratchRotTrans = new Matrix4()
  const scratchFrame = new Matrix4()

  // 统计每条车道在车辆池中的槽位总数，并按当前密度动态计算走廊边界（避免低中密度下车辆扎堆或藏在洞外过远处）
  const laneTotals = new Map<string, number>()
  const laneCursors = new Map<string, number>()
  for (const cfg of vehicleConfigs) {
    const laneKey = `${cfg.boreId}:${cfg.laneIndex}`
    laneTotals.set(laneKey, (laneTotals.get(laneKey) ?? 0) + 1)
  }
  let activeMinS = -130
  let activeMaxS = survey.length + 130

  function targetActiveCountForLane(total: number, density: TrafficDensity): number {
    return Math.max(2, Math.min(total, Math.round(total * DENSITY_RATIO[density])))
  }

  function updateCorridorBounds(density: TrafficDensity): void {
    let maxActivePerLane = 2
    for (const total of laneTotals.values()) {
      const c = targetActiveCountForLane(total, density)
      if (c > maxActivePerLane) maxActivePerLane = c
    }
    const span = Math.max(survey.length + 260, maxActivePerLane * 11.5)
    const halfExtra = (span - survey.length) / 2
    activeMinS = -halfExtra
    activeMaxS = survey.length + halfExtra
  }

  function randomEntryCooldown(density: TrafficDensity): number {
    switch (density) {
      case 'low':
        return 2.5 + Math.random() * 6.5
      case 'normal':
        return 1.2 + Math.random() * 4.2
      case 'high':
        return 0.4 + Math.random() * 1.8
      case 'peak':
        return 0.15 + Math.random() * 0.75
      case 'extreme':
        return 0.05 + Math.random() * 0.2
    }
  }

  // ── 1. Tier 1: 近景高保真 GLB 模型复用池（56 台，5 种车型共享 5 个 CustomShader） ──
  const sharedShaders = new Map<VehicleModelKind, CustomShader>()
  const glbPools = new Map<VehicleModelKind, GlbPoolSlot[]>()
  const allGlbSlots: GlbPoolSlot[] = []

  function spawnGlbSlot(kind: VehicleModelKind, shader: CustomShader): GlbPoolSlot {
    const slot: GlbPoolSlot = { kind, model: null, lastLightLevel: -1 }
    allGlbSlots.push(slot)
    void Model.fromGltfAsync({
      url: modelAssetUrl(kind),
      upAxis: Axis.Y,
      forwardAxis: Axis.X,
      modelMatrix: Matrix4.IDENTITY,
      customShader: shader,
    })
      .then(model => {
        if (disposed || viewer.isDestroyed()) return
        model.show = false
        viewer.scene.primitives.add(model)
        slot.model = model
        viewer.scene.requestRender()
      })
      .catch(() => {
        // 单个模型加载失败时静默跳过
      })
    return slot
  }

  ;(Object.keys(GLB_POOL_QUOTA) as VehicleModelKind[]).forEach(kind => {
    const shader = equipmentShader()
    sharedShaders.set(kind, shader)
    const count = GLB_POOL_QUOTA[kind]
    const slots: GlbPoolSlot[] = []
    for (let i = 0; i < count; i++) {
      slots.push(spawnGlbSlot(kind, shader))
    }
    glbPools.set(kind, slots)
  })

  /** 关闭 LOD 时按需将 GLB 池扩容到全量 500 台，便于直接对比全 GLB 与两级 LOD 帧率 */
  function ensureFullGlbPool(): void {
    if (fullGlbPoolExpanded) return
    fullGlbPoolExpanded = true
    const neededByKind = new Map<VehicleModelKind, number>()
    for (const v of vehicles) {
      neededByKind.set(v.cfg.modelKind, (neededByKind.get(v.cfg.modelKind) ?? 0) + 1)
    }
    neededByKind.forEach((needed, kind) => {
      const slots = glbPools.get(kind)
      const shader = sharedShaders.get(kind)
      if (!slots || !shader) return
      while (slots.length < needed) {
        slots.push(spawnGlbSlot(kind, shader))
      }
    })
  }

  // ── 2. Tier 2: 中远景 500 车单 DrawCall 车体图标批次 ─────────────────────────
  const farVehicleBillboards = viewer.scene.primitives.add(new BillboardCollection())
  const farScaleByDistance = new NearFarScalar(120, 1.0, 1600, 0.38)
  const farSprites = new Map<VehicleModelKind, HTMLCanvasElement>()
  ;(Object.keys(GLB_POOL_QUOTA) as VehicleModelKind[]).forEach(kind => {
    farSprites.set(kind, renderFarVehicleSprite(kind))
  })

  // ── 3. Tier 3: 固定 12 槽位近景车牌 HUD 池 ────────────────────────────────────
  const vehicleCards = viewer.scene.primitives.add(new BillboardCollection())
  const cardScaleByDistance = new NearFarScalar(18, 1.0, HUD_MAX_DISTANCE, 0.56)
  const cardDisplayCondition = new DistanceDisplayCondition(0, HUD_MAX_DISTANCE + 20)
  const hudPool: HudSlot[] = Array.from({ length: MAX_HUD_CARDS }, (_, idx) => ({
    billboard: vehicleCards.add({
      id: `studio-live-vehicle-hud-slot:${idx}`,
      position: survey.center,
      width: 148,
      height: 52,
      horizontalOrigin: HorizontalOrigin.CENTER,
      verticalOrigin: VerticalOrigin.BOTTOM,
      pixelOffset: new Cartesian2(0, -6),
      scaleByDistance: cardScaleByDistance,
      distanceDisplayCondition: cardDisplayCondition,
      disableDepthTestDistance: Number.POSITIVE_INFINITY,
      show: false,
    }),
    boundVehicleId: null,
    lastRenderKey: '',
  }))

  // ── 4. 500 辆车运行态数组初始化（按分层随机均匀分布到整条隧道） ─────────────────
  const vehiclesByLane = new Map<string, RuntimeVehicle[]>()
  const vehicles: RuntimeVehicle[] = vehicleConfigs.map(cfg => {
    const laneKey = `${cfg.boreId}:${cfg.laneIndex}`
    const laneSlotIndex = laneCursors.get(laneKey) ?? 0
    laneCursors.set(laneKey, laneSlotIndex + 1)
    const laneSlotTotal = laneTotals.get(laneKey) ?? 1
    const initialPos = tunnelPoint(survey, cfg.tubeIndex, cfg.initialStation, cfg.lateralOffset, 0.95)
    const farMarker = farVehicleBillboards.add({
      id: `studio-live-vehicle-far:${cfg.id}`,
      position: initialPos,
      width: 24,
      height: 12,
      horizontalOrigin: HorizontalOrigin.CENTER,
      verticalOrigin: VerticalOrigin.CENTER,
      scaleByDistance: farScaleByDistance,
      show: false,
    })
    farMarker.setImage(`studio-far-car-${cfg.modelKind}`, farSprites.get(cfg.modelKind)!)
    const rv: RuntimeVehicle = {
      cfg: { ...cfg },
      laneKey,
      currentLaneIndex: cfg.laneIndex,
      currentLateral: cfg.lateralOffset,
      targetLateral: cfg.lateralOffset,
      laneSlotIndex,
      laneSlotTotal,
      active: false,
      entryCooldown: 0,
      speedPhase: Math.random() * Math.PI * 2,
      farMarker,
      worldPos: initialPos,
      station: cfg.initialStation,
      currentSpeedKmh: cfg.cruiseSpeedKmh,
      status: 'normal',
      distToCam: 9999,
    }
    const list = vehiclesByLane.get(laneKey)
    if (list) list.push(rv)
    else vehiclesByLane.set(laneKey, [rv])
    return rv
  })

  /** 按当前密度将每条车道的活跃车辆分层随机打散到整条隧道（既均匀覆盖全洞，又保持自然随机间距） */
  function applyDensityLayout(density: TrafficDensity): void {
    updateCorridorBounds(density)
    const span = Math.max(120, activeMaxS - activeMinS)
    const minGap = density === 'extreme' ? 10.5 : density === 'peak' ? 11.5 : 16

    for (const laneList of vehiclesByLane.values()) {
      const activeCount = targetActiveCountForLane(laneList.length, density)
      const stratum = span / activeCount
      let prevStation = activeMinS - minGap

      for (let i = 0; i < laneList.length; i++) {
        const v = laneList[i]!
        if (i < activeCount) {
          v.active = true
          v.entryCooldown = 0
          v.currentLaneIndex = v.cfg.laneIndex
          v.currentLateral = v.cfg.lateralOffset
          v.targetLateral = v.cfg.lateralOffset
          v.laneKey = `${v.cfg.boreId}:${v.cfg.laneIndex}`
          v.status = 'normal'
          v.currentSpeedKmh = pickRandomCruiseSpeed(v.cfg.vehicleType, v.cfg.laneIndex)
          v.cfg = { ...v.cfg, cruiseSpeedKmh: v.currentSpeedKmh }
          v.speedPhase = Math.random() * Math.PI * 2

          // 在各自区间 [12%, 88%] 内随机抖动，避免机械等距也避免扎堆
          const raw = activeMinS + (i + 0.12 + Math.random() * 0.76) * stratum
          const station = Math.min(activeMaxS - 6, Math.max(prevStation + minGap, raw))
          prevStation = station
          v.station = station
        } else {
          v.active = false
          v.entryCooldown = 0
          v.farMarker.show = false
        }
      }
    }
  }

  applyDensityLayout(trafficDensity)

  // ── 5. 告警与事件 3D 标注集合 ────────────────────────────────────────────────
  const alertLabels = viewer.scene.primitives.add(new LabelCollection())
  const eventLabels = viewer.scene.primitives.add(new LabelCollection())
  let markerPrimitives: Primitive[] = []

  function clearMarkerPrimitives(): void {
    if (viewer.isDestroyed()) {
      markerPrimitives = []
      return
    }
    for (const p of markerPrimitives) {
      if (viewer.scene.primitives.contains(p)) {
        viewer.scene.primitives.remove(p)
      }
    }
    markerPrimitives = []
  }

  function resolveTube(boreId: string): number {
    const idx = survey.project?.bores.findIndex(b => b.id === boreId) ?? -1
    return idx >= 0 ? idx : 0
  }

  function rebuildAlerts(alerts: readonly MockDeviceAlert[]): void {
    if (disposed || viewer.isDestroyed()) return
    alertLabels.removeAll()

    for (const a of alerts) {
      if (a.resolved) continue
      const tube = resolveTube(a.boreId)
      const isAlarm = a.severity === 'alarm'
      const pos = tunnelPoint(survey, tube, a.station, a.lateralOffset, a.heightOffset + 0.9)
      alertLabels.add({
        position: pos,
        text: `${isAlarm ? '▲ 告警' : '● 故障'} · ${a.deviceName}\n${a.title}`,
        font: '600 12px "PingFang SC", "Microsoft YaHei", sans-serif',
        style: LabelStyle.FILL_AND_OUTLINE,
        fillColor: Color.fromCssColorString(isAlarm ? '#ffd4d0' : '#ffe9b8'),
        outlineColor: Color.fromCssColorString('#12080a'),
        outlineWidth: 3,
        showBackground: true,
        backgroundColor: Color.fromCssColorString(isAlarm ? '#8f1d1d' : '#8a520c').withAlpha(0.9),
        backgroundPadding: new Cartesian2(8, 5),
        horizontalOrigin: HorizontalOrigin.CENTER,
        verticalOrigin: VerticalOrigin.BOTTOM,
        pixelOffset: new Cartesian2(0, -6),
        scaleByDistance: new NearFarScalar(30, 1.0, 900, 0.65),
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
      })
    }
    viewer.scene.requestRender()
  }

  function rebuildEvents(events: readonly MockTrafficEvent[]): void {
    activeEvents = [...events]
    if (disposed || viewer.isDestroyed()) return
    eventLabels.removeAll()
    clearMarkerPrimitives()

    const instances: GeometryInstance[] = []

    for (const ev of events) {
      if (ev.resolved) continue
      const tube = resolveTube(ev.boreId)
      const isHigh = ev.level === 'high'
      const basePos = tunnelPoint(survey, tube, ev.station, ev.lateralOffset, 0.25)

      const coneMatrix = Matrix4.multiply(
        surveyFrame(survey, tunnelPoint(survey, tube, ev.station, ev.lateralOffset, 0.85)),
        Matrix4.IDENTITY,
        new Matrix4(),
      )
      instances.push(
        new GeometryInstance({
          id: `studio-live-event:${ev.id}:cone`,
          geometry: new CylinderGeometry({
            length: 1.2,
            topRadius: 0.06,
            bottomRadius: 0.42,
            slices: 16,
            vertexFormat: PerInstanceColorAppearance.VERTEX_FORMAT,
          }),
          modelMatrix: coneMatrix,
          attributes: {
            color: ColorGeometryInstanceAttribute.fromColor(
              Color.fromCssColorString(isHigh ? '#ff3b30' : '#ff9f0a'),
            ),
          },
        }),
      )

      const ringMatrix = Matrix4.multiply(
        surveyFrame(survey, basePos),
        Matrix4.IDENTITY,
        new Matrix4(),
      )
      instances.push(
        new GeometryInstance({
          id: `studio-live-event:${ev.id}:base`,
          geometry: new CylinderGeometry({
            length: 0.08,
            topRadius: 1.45,
            bottomRadius: 1.45,
            slices: 24,
            vertexFormat: PerInstanceColorAppearance.VERTEX_FORMAT,
          }),
          modelMatrix: ringMatrix,
          attributes: {
            color: ColorGeometryInstanceAttribute.fromColor(
              Color.fromCssColorString(isHigh ? '#ff3b30' : '#ffb800').withAlpha(0.55),
            ),
          },
        }),
      )

      eventLabels.add({
        position: tunnelPoint(survey, tube, ev.station, ev.lateralOffset, 2.3),
        text: `⚡ ${ev.title} (${ev.chainageLabel})`,
        font: '700 12.5px "PingFang SC", "Microsoft YaHei", sans-serif',
        style: LabelStyle.FILL_AND_OUTLINE,
        fillColor: Color.WHITE,
        outlineColor: Color.fromCssColorString('#1a0808'),
        outlineWidth: 3,
        showBackground: true,
        backgroundColor: Color.fromCssColorString(isHigh ? '#c92a2a' : '#b86e00').withAlpha(0.92),
        backgroundPadding: new Cartesian2(9, 5),
        horizontalOrigin: HorizontalOrigin.CENTER,
        verticalOrigin: VerticalOrigin.BOTTOM,
        pixelOffset: new Cartesian2(0, -8),
        scaleByDistance: new NearFarScalar(30, 1.0, 1100, 0.68),
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
      })

      // 异常停车占道事件：在车后 100m 来车方向放置 3D 警示三脚架
      if (ev.type === 'stopped_vehicle') {
        const boreInfo = boreInfoMap.get(ev.boreId)
        let trafficDir: 1 | -1 = 1
        if (boreInfo?.direction === 'downbound') {
          trafficDir = -1
        } else if (boreInfo?.direction === 'bidirectional') {
          trafficDir = ev.laneIndex <= Math.ceil(boreInfo.laneCenters.length / 2) ? -1 : 1
        }
        const tripodStation = ev.station - 100 * trafficDir
        const tripodBasePos = tunnelPoint(survey, tube, tripodStation, ev.lateralOffset, 0.25)
        const tripodColor = ColorGeometryInstanceAttribute.fromColor(Color.fromCssColorString('#ff2d20'))
        const standColor = ColorGeometryInstanceAttribute.fromColor(Color.fromCssColorString('#d0d7e2'))
        const legAngles = [0, (Math.PI * 2) / 3, (Math.PI * 4) / 3]
        for (let l = 0; l < legAngles.length; l++) {
          const a = legAngles[l]!
          const legRot = Matrix3.multiply(
            Matrix3.fromRotationZ(a),
            Matrix3.fromRotationX(0.38),
            new Matrix3(),
          )
          const legMat = Matrix4.multiply(
            surveyFrame(survey, tunnelPoint(survey, tube, tripodStation, ev.lateralOffset, 0.48)),
            Matrix4.fromRotationTranslation(legRot),
            new Matrix4(),
          )
          instances.push(
            new GeometryInstance({
              id: `studio-live-event:${ev.id}:tripod-leg-${l}`,
              geometry: new CylinderGeometry({
                length: 0.56,
                topRadius: 0.022,
                bottomRadius: 0.022,
                slices: 8,
                vertexFormat: PerInstanceColorAppearance.VERTEX_FORMAT,
              }),
              modelMatrix: legMat,
              attributes: { color: standColor },
            }),
          )
        }
        const barSpecs: Array<{ dy: number; dz: number; rotX: number }> = [
          { dy: 0, dz: 0.72, rotX: 0 },
          { dy: -0.21, dz: 1.06, rotX: Math.PI / 3 },
          { dy: 0.21, dz: 1.06, rotX: -Math.PI / 3 },
        ]
        for (let b = 0; b < barSpecs.length; b++) {
          const spec = barSpecs[b]!
          const barMat = Matrix4.multiply(
            surveyFrame(survey, tunnelPoint(survey, tube, tripodStation, ev.lateralOffset + spec.dy, spec.dz)),
            Matrix4.fromRotationTranslation(Matrix3.fromRotationX(spec.rotX)),
            new Matrix4(),
          )
          instances.push(
            new GeometryInstance({
              id: `studio-live-event:${ev.id}:tripod-bar-${b}`,
              geometry: new BoxGeometry({
                minimum: new Cartesian3(-0.03, -0.44, -0.045),
                maximum: new Cartesian3(0.03, 0.44, 0.045),
                vertexFormat: PerInstanceColorAppearance.VERTEX_FORMAT,
              }),
              modelMatrix: barMat,
              attributes: { color: tripodColor },
            }),
          )
        }
        eventLabels.add({
          position: Matrix4.multiplyByPoint(surveyFrame(survey, tripodBasePos), new Cartesian3(0, 0, 1.45), new Cartesian3()),
          text: '⚠ 警示三脚架 (车后100m)',
          font: '600 11.5px "PingFang SC", "Microsoft YaHei", sans-serif',
          style: LabelStyle.FILL_AND_OUTLINE,
          fillColor: Color.fromCssColorString('#ffe5e0'),
          outlineColor: Color.fromCssColorString('#1a0808'),
          outlineWidth: 3,
          showBackground: true,
          backgroundColor: Color.fromCssColorString('#b91c1c').withAlpha(0.92),
          backgroundPadding: new Cartesian2(7, 4),
          horizontalOrigin: HorizontalOrigin.CENTER,
          verticalOrigin: VerticalOrigin.BOTTOM,
          pixelOffset: new Cartesian2(0, -6),
          scaleByDistance: new NearFarScalar(20, 1.0, 600, 0.65),
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
        })
      }
    }

    if (instances.length > 0) {
      const prim = viewer.scene.primitives.add(
        new Primitive({
          asynchronous: false,
          geometryInstances: instances,
          appearance: new PerInstanceColorAppearance({
            flat: true,
            translucent: true,
            closed: true,
          }),
        }),
      )
      markerPrimitives.push(prim)
    }

    viewer.scene.requestRender()
  }

  rebuildAlerts(initialAlerts)
  rebuildEvents(initialEvents)

  // ── 6. 500 车两级 LOD 实时仿真循环 ───────────────────────────────────────────
  let lastTick = performance.now()
  let lastReport = 0
  let lastHudSync = 0
  let elapsedSec = 0
  let fpsWindowStart = performance.now()
  let fpsFrames = 0
  let currentFps = 0

  const laneBuckets = new Map<string, RuntimeVehicle[]>()
  for (const laneKey of laneTotals.keys()) {
    laneBuckets.set(laneKey, [])
  }
  const activePool: RuntimeVehicle[] = []

  function respawnAsNewVehicle(v: RuntimeVehicle, waitSec: number): void {
    const nextSpeed = pickRandomCruiseSpeed(v.cfg.vehicleType, v.cfg.laneIndex)
    v.cfg = {
      ...v.cfg,
      cruiseSpeedKmh: nextSpeed,
    }
    v.currentLaneIndex = v.cfg.laneIndex
    v.currentLateral = v.cfg.lateralOffset
    v.targetLateral = v.cfg.lateralOffset
    v.laneKey = `${v.cfg.boreId}:${v.cfg.laneIndex}`
    v.station = v.cfg.direction === 1 ? activeMinS : activeMaxS
    v.currentSpeedKmh = nextSpeed
    v.status = 'normal'
    v.entryCooldown = waitSec
    v.speedPhase = Math.random() * Math.PI * 2
  }

  function buildSnapshots(): LiveVehicleSnapshot[] {
    const out: LiveVehicleSnapshot[] = []
    for (let i = 0; i < vehicles.length; i++) {
      const v = vehicles[i]!
      if (!v.active || v.entryCooldown > 0) continue
      const startCh = boreStartMap.get(v.cfg.boreId) ?? 0
      out.push({
        id: v.cfg.id,
        plate: v.cfg.plate,
        plateColor: v.cfg.plateColor,
        plateColorLabel: v.cfg.plateColorLabel,
        vehicleType: v.cfg.vehicleType,
        boreId: v.cfg.boreId,
        boreName: v.cfg.boreName,
        laneIndex: v.currentLaneIndex,
        station: Math.round(v.station),
        chainageLabel: formatChainage(startCh + v.station),
        speedKmh: Math.round(v.currentSpeedKmh),
        status: v.status,
      })
    }
    return out
  }

  function syncNearestHudCards(nowMs: number): void {
    if (!trafficVisible) {
      for (const slot of hudPool) {
        slot.boundVehicleId = null
        slot.billboard.show = false
      }
      return
    }

    const candidates: Array<{ v: RuntimeVehicle; score: number }> = []
    for (let i = 0; i < activePool.length; i++) {
      const v = activePool[i]!
      if (v.distToCam > HUD_MAX_DISTANCE) continue
      const priorityBias = v.status === 'stopped' ? -60 : v.status === 'slow' ? -25 : 0
      candidates.push({ v, score: v.distToCam + priorityBias })
    }

    candidates.sort((a, b) => a.score - b.score)
    const topVehicles = new Map<string, RuntimeVehicle>()
    const topLimit = Math.min(MAX_HUD_CARDS, candidates.length)
    for (let i = 0; i < topLimit; i++) {
      const v = candidates[i]!.v
      topVehicles.set(v.cfg.id, v)
    }

    // 粘性槽位绑定：同一辆车在 150m 范围内始终绑定同一个 HUD 槽位，避免车牌在不同车之间串位闪烁
    const alreadyBound = new Set<string>()
    for (const slot of hudPool) {
      if (slot.boundVehicleId && topVehicles.has(slot.boundVehicleId)) {
        alreadyBound.add(slot.boundVehicleId)
      } else {
        slot.boundVehicleId = null
        slot.billboard.show = false
      }
    }

    const freeSlots = hudPool.filter(s => s.boundVehicleId === null)
    let freeIdx = 0
    for (const [vehId] of topVehicles) {
      if (alreadyBound.has(vehId)) continue
      const slot = freeSlots[freeIdx++]
      if (!slot) break
      slot.boundVehicleId = vehId
      slot.lastRenderKey = ''
    }

    const redrawAllowed = nowMs - lastHudSync >= HUD_REFRESH_INTERVAL_MS
    if (redrawAllowed) lastHudSync = nowMs

    for (let i = 0; i < hudPool.length; i++) {
      const slot = hudPool[i]!
      if (!slot.boundVehicleId) continue
      const picked = topVehicles.get(slot.boundVehicleId)
      if (!picked) {
        slot.boundVehicleId = null
        slot.billboard.show = false
        continue
      }

      slot.billboard.show = true
      slot.billboard.position = tunnelPoint(
        survey,
        picked.cfg.tubeIndex,
        picked.station,
        picked.currentLateral,
        2.55,
      )

      const displaySpeed = picked.status === 'stopped' ? 0 : Math.round(picked.currentSpeedKmh)
      const quantizedSpeed = displaySpeed === 0 ? 0 : Math.round(displaySpeed / 5) * 5
      const renderKey = `studio-hud:${picked.cfg.id}:${quantizedSpeed}:${picked.status}`
      const isFreshBind = slot.lastRenderKey === ''
      if (renderKey !== slot.lastRenderKey && (isFreshBind || redrawAllowed)) {
        slot.lastRenderKey = renderKey
        slot.billboard.setImage(
          renderKey,
          renderVehicleHudCanvas(picked.cfg, quantizedSpeed, picked.status),
        )
      }
    }
  }

  function stepTraffic(): void {
    if (disposed || viewer.isDestroyed()) return
    const now = performance.now()
    if (typeof document !== 'undefined' && document.hidden) {
      lastTick = now
      return
    }

    const delta = trafficPaused ? 0 : Math.min((now - lastTick) / 1000, 0.1)
    lastTick = now
    elapsedSec += delta

    const blockingEvents = activeEvents.filter(e => !e.resolved && e.blocksLane)
    const congestionEvents = activeEvents.filter(e => !e.resolved && e.type === 'congestion')
    const camPos = viewer.camera.positionWC

    // 1. 清空分车道桶与在途列表
    for (const bucket of laneBuckets.values()) bucket.length = 0
    activePool.length = 0

    for (let i = 0; i < vehicles.length; i++) {
      const v = vehicles[i]!
      if (!v.active) {
        v.farMarker.show = false
        continue
      }
      if (v.entryCooldown > 0) {
        v.entryCooldown = Math.max(0, v.entryCooldown - delta)
        if (v.entryCooldown > 0) {
          v.farMarker.show = false
          continue
        }
      }
      laneBuckets.get(v.laneKey)?.push(v)
    }

    // 2. 分车道线性跟车物理更新
    for (const bucket of laneBuckets.values()) {
      if (bucket.length === 0) continue
      const dir = bucket[0]!.cfg.direction
      bucket.sort((a, b) => (b.station - a.station) * dir)

      for (let i = 0; i < bucket.length; i++) {
        const v = bucket[i]!
        const { cfg } = v
        const naturalWave = Math.sin(elapsedSec * 0.45 + v.speedPhase) * 3.0
        let targetSpeed = Math.max(40, cfg.cruiseSpeedKmh + naturalWave)
        let status: LiveVehicleSnapshot['status'] = 'normal'

        // 正前方 1 辆同车道前车防追尾
        if (i > 0) {
          const leader = bucket[i - 1]!
          const gap = (leader.station - v.station) * dir
          if (gap > 0 && gap < 12) {
            if (gap < 8.2) {
              targetSpeed = Math.min(targetSpeed, leader.currentSpeedKmh)
              if (leader.status === 'stopped') {
                targetSpeed = 0
                status = 'stopped'
              }
            } else {
              targetSpeed = Math.min(targetSpeed, Math.max(12, leader.currentSpeedKmh))
              if (targetSpeed < cfg.cruiseSpeedKmh * 0.72) status = 'slow'
            }
          }
        }

        // 前方阻断事件：若有相邻同向车道则自动变道从旁边车道绕行；无相邻车道才排队停车
        for (let eIdx = 0; eIdx < blockingEvents.length; eIdx++) {
          const ev = blockingEvents[eIdx]!
          if (ev.boreId !== cfg.boreId || ev.laneIndex !== v.currentLaneIndex) continue
          const ahead = (ev.station - v.station) * dir
          if (ahead > 4 && ahead < 115) {
            const boreInfo = boreInfoMap.get(cfg.boreId)
            let switched = false
            if (boreInfo && boreInfo.laneCenters.length >= 2) {
              const totalLanes = boreInfo.laneCenters.length
              const half = Math.ceil(totalLanes / 2)
              const candidates = [v.currentLaneIndex + 1, v.currentLaneIndex - 1].filter(candidateLane => {
                if (candidateLane < 1 || candidateLane > totalLanes) return false
                if (boreInfo.direction === 'bidirectional') {
                  const origIsNeg = v.cfg.laneIndex <= half
                  const candIsNeg = candidateLane <= half
                  if (origIsNeg !== candIsNeg) return false
                }
                const laneBlocked = blockingEvents.some(
                  other =>
                    other.boreId === cfg.boreId &&
                    other.laneIndex === candidateLane &&
                    Math.abs(other.station - ev.station) < 55,
                )
                if (laneBlocked) return false
                const targetBucket = laneBuckets.get(`${cfg.boreId}:${candidateLane}`)
                if (targetBucket?.some(other => Math.abs(other.station - v.station) < 9.5)) {
                  return false
                }
                return true
              })
              if (candidates.length > 0) {
                const nextLane = candidates[0]!
                v.currentLaneIndex = nextLane
                v.targetLateral = boreInfo.laneCenters[nextLane - 1] ?? v.targetLateral
                v.laneKey = `${cfg.boreId}:${nextLane}`
                targetSpeed = Math.min(targetSpeed, 46)
                status = 'slow'
                switched = true
              }
            }
            if (!switched && ahead < 40) {
              if (ahead < 10.5) {
                targetSpeed = 0
                status = 'stopped'
              } else {
                targetSpeed = Math.min(targetSpeed, 18)
                status = 'slow'
              }
            }
          }
        }

        // 平滑完成变道横向过渡
        if (Math.abs(v.targetLateral - v.currentLateral) > 0.01) {
          v.currentLateral += (v.targetLateral - v.currentLateral) * Math.min(1, delta * 5.0 + 0.08)
        } else {
          v.currentLateral = v.targetLateral
        }

        // 拥堵缓行区段
        if (status === 'normal') {
          for (let eIdx = 0; eIdx < congestionEvents.length; eIdx++) {
            const ev = congestionEvents[eIdx]!
            if (ev.boreId === cfg.boreId && Math.abs(v.station - ev.station) < 90) {
              targetSpeed = Math.min(targetSpeed, 28)
              status = 'slow'
            }
          }
        }

        v.currentSpeedKmh += (targetSpeed - v.currentSpeedKmh) * Math.min(1, delta * 3.5 + 0.12)
        if (targetSpeed === 0 && v.currentSpeedKmh < 1) v.currentSpeedKmh = 0
        v.status = status

        const moveMeters = (v.currentSpeedKmh / 3.6) * delta * dir
        const nextS = v.station + moveMeters
        if ((dir === 1 && nextS > activeMaxS) || (dir === -1 && nextS < activeMinS)) {
          respawnAsNewVehicle(v, randomEntryCooldown(trafficDensity))
          v.farMarker.show = false
          continue
        }
        v.station = nextS

        const pos = tunnelPoint(survey, cfg.tubeIndex, v.station, v.currentLateral, 0.25)
        Cartesian3.clone(pos, v.worldPos)
        v.distToCam = Cartesian3.distance(camPos, pos)
        activePool.push(v)
      }
    }

    // 3. 两级 LOD 分配：LOD 开启时仅近景 260m 内最多 56 辆用 GLB，关闭时全部 500 辆直接用独立 GLB
    const poolCursors = new Map<VehicleModelKind, number>()
    for (const slot of allGlbSlots) {
      if (slot.model) slot.model.show = false
    }
    let glbCount = 0
    let farCount = 0

    if (trafficVisible && activePool.length > 0) {
      if (lodEnabled) {
        activePool.sort((a, b) => a.distToCam - b.distToCam)
      }

      for (let i = 0; i < activePool.length; i++) {
        const v = activePool[i]!
        const { cfg } = v
        let renderedAsGlb = false

        const allowGlb = !lodEnabled || v.distToCam <= NEAR_GLB_RADIUS
        if (allowGlb) {
          const slots = glbPools.get(cfg.modelKind)
          const cursor = poolCursors.get(cfg.modelKind) ?? 0
          const quotaLimit = lodEnabled ? GLB_POOL_QUOTA[cfg.modelKind] : (slots?.length ?? 0)
          if (slots && cursor < Math.min(slots.length, quotaLimit)) {
            const slot = slots[cursor]!
            poolCursors.set(cfg.modelKind, cursor + 1)
            if (slot.model) {
              slot.model.show = true
              Matrix4.fromRotationTranslation(
                cfg.direction === 1 ? rotForward : rotBackward,
                Cartesian3.ZERO,
                scratchRotTrans,
              )
              Matrix4.clone(surveyFrame(survey, v.worldPos), scratchFrame)
              Matrix4.multiply(scratchFrame, scratchRotTrans, slot.model.modelMatrix)

              const nextLight = Math.max(
                0.45,
                illuminationAt(v.station, survey.length, initialSystems, cfg.tubeIndex),
              )
              if (Math.abs(nextLight - slot.lastLightLevel) > 0.05) {
                slot.lastLightLevel = nextLight
                setEquipmentLighting(slot.model, nextLight)
              }
              renderedAsGlb = true
              glbCount += 1
            }
          }
        }

        // 未分到 GLB 槽位的中远景车辆直接由 1 个 BillboardCollection 绘制
        if (renderedAsGlb) {
          v.farMarker.show = false
        } else {
          v.farMarker.show = true
          farCount += 1
          v.farMarker.position = tunnelPoint(
            survey,
            cfg.tubeIndex,
            v.station,
            v.currentLateral,
            0.95,
          )
        }
      }
    } else {
      for (let i = 0; i < activePool.length; i++) {
        activePool[i]!.farMarker.show = false
      }
    }

    // 4. 更新有限 12 槽位近景车牌 HUD
    syncNearestHudCards(now)

    // 5. 实时统计渲染 FPS 与 LOD 分层占比
    fpsFrames += 1
    const fpsElapsed = now - fpsWindowStart
    if (fpsElapsed >= 500) {
      currentFps = Math.round((fpsFrames * 1000) / fpsElapsed)
      fpsFrames = 0
      fpsWindowStart = now
      onPerfStats?.({
        fps: currentFps,
        glbCount,
        farCount,
        totalActive: activePool.length,
        lodEnabled,
      })
    }

    if (trafficVisible && activePool.length > 0 && !trafficPaused) {
      viewer.scene.requestRender()
    }

    if (onSnapshots && now - lastReport >= 700) {
      lastReport = now
      onSnapshots(buildSnapshots())
    }
  }

  const removeTick = viewer.scene.preUpdate.addEventListener(stepTraffic)
  stepTraffic()
  onSnapshots?.(buildSnapshots())

  return {
    setTrafficVisible(visible: boolean) {
      trafficVisible = visible
      if (!visible) {
        for (const slot of allGlbSlots) {
          if (slot.model) slot.model.show = false
        }
        for (const v of vehicles) v.farMarker.show = false
        for (const slot of hudPool) slot.billboard.show = false
      } else {
        stepTraffic()
      }
      viewer.scene.requestRender()
    },
    setTrafficPaused(paused: boolean) {
      trafficPaused = paused
      lastTick = performance.now()
    },
    setTrafficDensity(density: TrafficDensity) {
      trafficDensity = density
      applyDensityLayout(density)
      stepTraffic()
      onSnapshots?.(buildSnapshots())
      viewer.scene.requestRender()
    },
    setTrafficLodEnabled(enabled: boolean) {
      lodEnabled = enabled
      if (!enabled) {
        ensureFullGlbPool()
      }
      stepTraffic()
      viewer.scene.requestRender()
    },
    updateAlerts: rebuildAlerts,
    updateEvents: rebuildEvents,
    getVehicleSnapshots: buildSnapshots,
    dispose() {
      disposed = true
      removeTick()
      clearMarkerPrimitives()
      if (!viewer.isDestroyed()) {
        for (const slot of allGlbSlots) {
          if (slot.model && viewer.scene.primitives.contains(slot.model)) {
            viewer.scene.primitives.remove(slot.model)
          }
        }
        if (viewer.scene.primitives.contains(farVehicleBillboards)) {
          viewer.scene.primitives.remove(farVehicleBillboards)
        }
        if (viewer.scene.primitives.contains(vehicleCards)) {
          viewer.scene.primitives.remove(vehicleCards)
        }
        if (viewer.scene.primitives.contains(alertLabels)) {
          viewer.scene.primitives.remove(alertLabels)
        }
        if (viewer.scene.primitives.contains(eventLabels)) {
          viewer.scene.primitives.remove(eventLabels)
        }
      }
    },
  }
}
