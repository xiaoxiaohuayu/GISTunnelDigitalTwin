// @env browser
/**
 * 实景地图运行监控 3D 实时图层（百车级高性能版本，零侵入编辑器）
 *
 * 高密度车流（100+ 辆车同时在途）核心优化：
 * 1. 按车型共享 CustomShader + 按需懒加载模型池：仅在密度提升激活槽位时加载对应 GLB，并配置视距裁剪；
 * 2. 固定 12 槽位近景车牌 HUD 池（BillboardCollection）：每 250ms 按「异常停车优先 + 距离相机最近（150m 内）」动态分配，
 *    彻底杜绝百车场景下车牌满屏遮挡与 TextureAtlas 显存膨胀；
 * 3. 分车道线性跟车防追尾（O(N log N)）：按洞筒+车道排序后每车仅对比正前方 1 辆车，替代 O(N²) 双重遍历；
 * 4. 复用预分配 scratch Matrix3/Matrix4/Cartesian3 与照度阈值节流，消除每帧 GC 抖动。
 */
import {
  Axis,
  BillboardCollection,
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
import {
  generateDynamicPlate,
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
  laneSlotIndex: number
  laneSlotTotal: number
  active: boolean
  /** 驶出隧道后重新进入洞口前的随机间隔倒计时（秒） */
  entryCooldown: number
  speedPhase: number
  model: Model | null
  modelRequested: boolean
  lastLightLevel: number
  worldPos: Cartesian3
  station: number
  currentSpeedKmh: number
  status: LiveVehicleSnapshot['status']
}

interface HudSlot {
  billboard: Billboard
  lastRenderKey: string
}

const MAX_HUD_CARDS = 12
const HUD_MAX_DISTANCE = 155
const HUD_REFRESH_INTERVAL_MS = 260
const MODEL_MAX_VISIBLE_DISTANCE = 850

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

export interface StudioLiveOverlayHandle {
  setTrafficVisible: (visible: boolean) => void
  setTrafficPaused: (paused: boolean) => void
  setTrafficDensity: (density: TrafficDensity) => void
  updateAlerts: (alerts: readonly MockDeviceAlert[]) => void
  updateEvents: (events: readonly MockTrafficEvent[]) => void
  getVehicleSnapshots: () => LiveVehicleSnapshot[]
  dispose: () => void
}

const DENSITY_RATIO: Record<TrafficDensity, number> = {
  low: 0.18,
  normal: 0.34,
  high: 0.62,
  peak: 1.0,
}

export function createStudioLiveOverlay(
  viewer: Viewer,
  survey: TunnelSurvey,
  doc: TunnelSceneDocument,
  vehicleConfigs: readonly MockVehicleConfig[],
  initialAlerts: readonly MockDeviceAlert[],
  initialEvents: readonly MockTrafficEvent[],
  onSnapshots?: (snapshots: LiveVehicleSnapshot[]) => void,
): StudioLiveOverlayHandle {
  let disposed = false
  let trafficVisible = true
  let trafficPaused = false
  let trafficDensity: TrafficDensity = 'peak'
  let activeEvents: MockTrafficEvent[] = [...initialEvents]

  const boreStartMap = new Map(doc.tunnel.bores.map(b => [b.id, b.startChainage]))
  const gradeRot = Matrix3.fromRotationY(-Math.atan(survey.grade / 100))
  const rotForward = Matrix3.multiply(gradeRot, Matrix3.fromRotationZ(0), new Matrix3())
  const rotBackward = Matrix3.multiply(gradeRot, Matrix3.fromRotationZ(Math.PI), new Matrix3())
  const modelDisplayCondition = new DistanceDisplayCondition(0, MODEL_MAX_VISIBLE_DISTANCE)

  // 复用预分配变换矩阵与着色器（5 种车型共 5 个 CustomShader，彻底避免百车重复编译）
  const sharedShaders = new Map<VehicleModelKind, CustomShader>()
  const scratchRotTrans = new Matrix4()
  const scratchFrame = new Matrix4()

  function getSharedShader(kind: VehicleModelKind): CustomShader {
    let shader = sharedShaders.get(kind)
    if (!shader) {
      shader = equipmentShader()
      sharedShaders.set(kind, shader)
    }
    return shader
  }

  // 统计每条车道在车辆池中的槽位总数
  const laneTotals = new Map<string, number>()
  const laneCursors = new Map<string, number>()
  for (const cfg of vehicleConfigs) {
    const laneKey = `${cfg.boreId}:${cfg.laneIndex}`
    laneTotals.set(laneKey, (laneTotals.get(laneKey) ?? 0) + 1)
  }

  function isSlotActive(slotIndex: number, total: number, density: TrafficDensity): boolean {
    const count = Math.max(2, Math.round(total * DENSITY_RATIO[density]))
    return slotIndex < count
  }

  // ── 1. 固定 12 槽位近景车牌 HUD 池（防满屏重叠与显存膨胀） ─────────────────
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
    lastRenderKey: '',
  }))

  // ── 2. 百车级车辆状态池 + 按需懒加载 GLB 模型 ────────────────────────────────
  const vehicles: RuntimeVehicle[] = vehicleConfigs.map(cfg => {
    const laneKey = `${cfg.boreId}:${cfg.laneIndex}`
    const laneSlotIndex = laneCursors.get(laneKey) ?? 0
    laneCursors.set(laneKey, laneSlotIndex + 1)
    const laneSlotTotal = laneTotals.get(laneKey) ?? 1
    const active = isSlotActive(laneSlotIndex, laneSlotTotal, trafficDensity)
    return {
      cfg: { ...cfg },
      laneKey,
      laneSlotIndex,
      laneSlotTotal,
      active,
      entryCooldown: 0,
      speedPhase: Math.random() * Math.PI * 2,
      model: null,
      modelRequested: false,
      lastLightLevel: -1,
      worldPos: tunnelPoint(survey, cfg.tubeIndex, cfg.initialStation, cfg.lateralOffset, 0.25),
      station: cfg.initialStation,
      currentSpeedKmh: cfg.cruiseSpeedKmh,
      status: 'normal',
    }
  })

  function ensureVehicleModel(v: RuntimeVehicle): void {
    if (v.modelRequested || disposed || viewer.isDestroyed()) return
    v.modelRequested = true
    void Model.fromGltfAsync({
      url: modelAssetUrl(v.cfg.modelKind),
      upAxis: Axis.Y,
      forwardAxis: Axis.X,
      modelMatrix: Matrix4.IDENTITY,
      customShader: getSharedShader(v.cfg.modelKind),
      distanceDisplayCondition: modelDisplayCondition,
    })
      .then(model => {
        if (disposed || viewer.isDestroyed()) return
        model.id = `studio-live-vehicle:${v.cfg.id}`
        model.show = trafficVisible && v.active && v.entryCooldown <= 0
        viewer.scene.primitives.add(model)
        v.model = model
        viewer.scene.requestRender()
      })
      .catch(() => {
        // 单个车辆模型加载失败时静默跳过
      })
  }

  for (const v of vehicles) {
    if (v.active) ensureVehicleModel(v)
  }

  // ── 3. 告警与事件 3D 标注集合 ─────────────────────────────────────────────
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

  // ── 4. 百车级车流仿真循环（分车道线性跟车 + 限量近景 HUD 池） ────────────────
  let lastTick = performance.now()
  let lastReport = 0
  let lastHudSync = 0
  const minS = -170
  const maxS = survey.length + 170
  let elapsedSec = 0

  // 预分配每车道数组容器，避免每帧重复创建 Map/Array
  const laneBuckets = new Map<string, RuntimeVehicle[]>()
  for (const laneKey of laneTotals.keys()) {
    laneBuckets.set(laneKey, [])
  }

  function respawnAsNewVehicle(v: RuntimeVehicle, waitSec: number): void {
    const nextPlate = generateDynamicPlate(v.cfg.plateColor)
    const nextSpeed = pickRandomCruiseSpeed(v.cfg.vehicleType, v.cfg.laneIndex)
    v.cfg = {
      ...v.cfg,
      plate: nextPlate,
      cruiseSpeedKmh: nextSpeed,
    }
    v.station = v.cfg.direction === 1 ? minS : maxS
    v.currentSpeedKmh = nextSpeed
    v.status = 'normal'
    v.entryCooldown = waitSec
    v.speedPhase = Math.random() * Math.PI * 2
  }

  function isEntranceClear(v: RuntimeVehicle): boolean {
    const entryS = v.cfg.direction === 1 ? minS : maxS
    const minEntryGap = trafficDensity === 'peak' ? 14 : 22
    const bucket = laneBuckets.get(v.laneKey)
    if (!bucket) return true
    for (let i = 0; i < bucket.length; i++) {
      const other = bucket[i]!
      if (other === v) continue
      if (Math.abs(other.station - entryS) < minEntryGap) return false
    }
    return true
  }

  function buildSnapshots(): LiveVehicleSnapshot[] {
    return vehicles
      .filter(v => v.active && v.entryCooldown <= 0)
      .map(v => {
        const startCh = boreStartMap.get(v.cfg.boreId) ?? 0
        return {
          id: v.cfg.id,
          plate: v.cfg.plate,
          plateColor: v.cfg.plateColor,
          plateColorLabel: v.cfg.plateColorLabel,
          vehicleType: v.cfg.vehicleType,
          boreId: v.cfg.boreId,
          boreName: v.cfg.boreName,
          laneIndex: v.cfg.laneIndex,
          station: Math.round(v.station),
          chainageLabel: formatChainage(startCh + v.station),
          speedKmh: Math.round(v.currentSpeedKmh),
          status: v.status,
        }
      })
  }

  /** 将有限的 12 个车牌 HUD 槽位动态分配给距离相机最近或异常停车的车辆 */
  function syncNearestHudCards(nowMs: number): void {
    if (!trafficVisible) {
      for (const slot of hudPool) slot.billboard.show = false
      return
    }

    const camPos = viewer.camera.positionWC
    const candidates: Array<{ v: RuntimeVehicle; score: number }> = []

    for (let i = 0; i < vehicles.length; i++) {
      const v = vehicles[i]!
      if (!v.active || v.entryCooldown > 0) continue
      const dist = Cartesian3.distance(camPos, v.worldPos)
      if (dist > HUD_MAX_DISTANCE) continue
      // 异常停车与缓行车辆优先展示
      const priorityBias = v.status === 'stopped' ? -60 : v.status === 'slow' ? -25 : 0
      candidates.push({ v, score: dist + priorityBias })
    }

    candidates.sort((a, b) => a.score - b.score)
    const redrawAllowed = nowMs - lastHudSync >= HUD_REFRESH_INTERVAL_MS
    if (redrawAllowed) lastHudSync = nowMs

    for (let i = 0; i < hudPool.length; i++) {
      const slot = hudPool[i]!
      const picked = candidates[i]?.v
      if (!picked) {
        slot.billboard.show = false
        continue
      }
      slot.billboard.show = true
      slot.billboard.position = tunnelPoint(
        survey,
        picked.cfg.tubeIndex,
        picked.station,
        picked.cfg.lateralOffset,
        2.55,
      )

      const displaySpeed = picked.status === 'stopped' ? 0 : Math.round(picked.currentSpeedKmh)
      const quantizedSpeed = displaySpeed === 0 ? 0 : Math.round(displaySpeed / 2) * 2
      const renderKey = `${picked.cfg.id}:${picked.cfg.plate}:${quantizedSpeed}:${picked.status}`
      if (renderKey !== slot.lastRenderKey && (redrawAllowed || slot.lastRenderKey === '')) {
        slot.lastRenderKey = renderKey
        // 复用固定槽位 ID，防止 Cesium TextureAtlas 无限增长
        slot.billboard.setImage(
          `studio-hud-slot-${i}`,
          renderVehicleHudCanvas(picked.cfg, displaySpeed, picked.status),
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

    // 1. 清空并按车道收集在途车辆
    for (const bucket of laneBuckets.values()) bucket.length = 0

    for (let i = 0; i < vehicles.length; i++) {
      const v = vehicles[i]!
      if (!v.active) {
        if (v.model) v.model.show = false
        continue
      }
      if (v.entryCooldown > 0) {
        v.entryCooldown = Math.max(0, v.entryCooldown - delta)
        if (v.entryCooldown > 0) {
          if (v.model) v.model.show = false
          continue
        }
      }
      laneBuckets.get(v.laneKey)?.push(v)
    }

    // 2. 每条车道按行驶方向从头车到尾车排序（O(N log N)），实现线性跟车防追尾
    let anyShown = false
    for (const bucket of laneBuckets.values()) {
      if (bucket.length === 0) continue
      const dir = bucket[0]!.cfg.direction
      bucket.sort((a, b) => (b.station - a.station) * dir)

      for (let i = 0; i < bucket.length; i++) {
        const v = bucket[i]!
        const { cfg } = v
        const naturalWave = Math.sin(elapsedSec * 0.45 + v.speedPhase) * 3.2
        let targetSpeed = Math.max(42, cfg.cruiseSpeedKmh + naturalWave)
        let status: LiveVehicleSnapshot['status'] = 'normal'

        // 仅检查正前方 1 辆同车道前车（O(1)）
        if (i > 0) {
          const leader = bucket[i - 1]!
          const gap = (leader.station - v.station) * dir
          if (gap > 0 && gap < 14) {
            if (gap < 8.8) {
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

        // 检查前方同车道阻断事件
        for (let eIdx = 0; eIdx < blockingEvents.length; eIdx++) {
          const ev = blockingEvents[eIdx]!
          if (ev.boreId !== cfg.boreId || ev.laneIndex !== cfg.laneIndex) continue
          const ahead = (ev.station - v.station) * dir
          if (ahead > 0 && ahead < 42) {
            if (ahead < 11) {
              targetSpeed = 0
              status = 'stopped'
            } else {
              targetSpeed = Math.min(targetSpeed, 18)
              status = 'slow'
            }
          }
        }

        // 检查拥堵缓行区段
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
        if ((dir === 1 && nextS > maxS) || (dir === -1 && nextS < minS)) {
          const waitRange =
            trafficDensity === 'peak' ? 0.5 : trafficDensity === 'high' ? 1.4 : trafficDensity === 'low' ? 6.0 : 3.2
          respawnAsNewVehicle(v, 0.25 + Math.random() * waitRange)
          if (v.model) v.model.show = false
          continue
        }
        v.station = nextS

        const pos = tunnelPoint(survey, cfg.tubeIndex, v.station, cfg.lateralOffset, 0.25)
        Cartesian3.clone(pos, v.worldPos)

        if (v.model) {
          v.model.show = trafficVisible
          if (trafficVisible) {
            anyShown = true
            Matrix4.fromRotationTranslation(dir === 1 ? rotForward : rotBackward, Cartesian3.ZERO, scratchRotTrans)
            Matrix4.clone(surveyFrame(survey, pos), scratchFrame)
            Matrix4.multiply(scratchFrame, scratchRotTrans, v.model.modelMatrix)

            const nextLight = Math.max(0.45, illuminationAt(v.station, survey.length, initialSystems, cfg.tubeIndex))
            if (Math.abs(nextLight - v.lastLightLevel) > 0.04) {
              v.lastLightLevel = nextLight
              setEquipmentLighting(v.model, nextLight)
            }
          }
        }
      }
    }

    // 3. 刚结束冷却的车辆检查洞口净空后再放行
    for (let i = 0; i < vehicles.length; i++) {
      const v = vehicles[i]!
      if (v.active && v.entryCooldown === 0 && v.station === (v.cfg.direction === 1 ? minS : maxS)) {
        if (!isEntranceClear(v)) {
          v.entryCooldown = 0.45
          if (v.model) v.model.show = false
        }
      }
    }

    // 4. 更新有限 12 槽位近景车牌 HUD
    syncNearestHudCards(now)

    if (anyShown && !trafficPaused) {
      viewer.scene.requestRender()
    }

    if (onSnapshots && now - lastReport >= 650) {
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
      for (const v of vehicles) {
        const visibleNow = visible && v.active && v.entryCooldown <= 0
        if (v.model) v.model.show = visibleNow
      }
      if (!visible) {
        for (const slot of hudPool) slot.billboard.show = false
      }
      viewer.scene.requestRender()
    },
    setTrafficPaused(paused: boolean) {
      trafficPaused = paused
      lastTick = performance.now()
    },
    setTrafficDensity(density: TrafficDensity) {
      trafficDensity = density
      for (const v of vehicles) {
        const wasActive = v.active
        v.active = isSlotActive(v.laneSlotIndex, v.laneSlotTotal, density)
        if (v.active) {
          ensureVehicleModel(v)
          if (!wasActive) {
            // 切换更高密度时直接按预分配的沿线桩号即时铺开，不再全部挤在洞口排队慢放
            v.station = v.cfg.initialStation
            v.currentSpeedKmh = v.cfg.cruiseSpeedKmh
            v.status = 'normal'
            v.entryCooldown = 0
          }
        }
        const visibleNow = trafficVisible && v.active && v.entryCooldown <= 0
        if (v.model) v.model.show = visibleNow
      }
      stepTraffic()
      onSnapshots?.(buildSnapshots())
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
        for (const v of vehicles) {
          if (v.model && viewer.scene.primitives.contains(v.model)) {
            viewer.scene.primitives.remove(v.model)
          }
        }
        if (viewer.scene.primitives.contains(vehicleCards)) viewer.scene.primitives.remove(vehicleCards)
        if (viewer.scene.primitives.contains(alertLabels)) viewer.scene.primitives.remove(alertLabels)
        if (viewer.scene.primitives.contains(eventLabels)) viewer.scene.primitives.remove(eventLabels)
      }
    },
  }
}
