// @env browser
/**
 * 实景地图运行监控 3D 实时图层（独立模块，仅在实景预览页挂载，零侵入编辑器）
 *
 * 包含三类动态业务可视化：
 * 1. 实时行驶车流：按当前隧道各洞筒车道与上下行方向行驶，遇到未解除的阻断类交通事件自动减速排队；
 * 2. 设备告警/故障 3D 标牌：在告警/故障设备上方悬浮高对比度脉冲红/橙标识；
 * 3. 交通事件 3D 现场标注：在事件桩号与车道中心渲染三维警示锥与事件浮标。
 */
import {
  Axis,
  BillboardCollection,
  Cartesian2,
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
import type { Billboard, Viewer } from 'cesium'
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
} from './studioMockOperations'

interface RuntimeVehicle {
  cfg: MockVehicleConfig
  laneSlotIndex: number
  laneSlotTotal: number
  active: boolean
  /** 驶出隧道后重新进入洞口前的随机间隔倒计时（秒），避免固定节奏机械循环 */
  entryCooldown: number
  /** 速度自然微波动相位 */
  speedPhase: number
  model: Model | null
  card: Billboard | null
  lastCardKey: string
  station: number
  currentSpeedKmh: number
  status: LiveVehicleSnapshot['status']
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

  // 卡片深色毛玻璃底板 + 底部指向三角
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

  // 第一行左侧：真实车牌色徽章（蓝牌 / 绿牌渐变 / 黄牌）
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

  // 第一行右侧：实时车速
  ctx.textAlign = 'right'
  ctx.font = '700 22px "DIN Alternate", "Helvetica Neue", sans-serif'
  ctx.fillStyle =
    status === 'stopped' ? '#ff7b72' : status === 'slow' ? '#ffb84d' : '#4ce0a2'
  ctx.fillText(`${speedKmh}`, 246, 32)
  ctx.font = '600 13px "PingFang SC", sans-serif'
  ctx.fillStyle = 'rgba(216, 228, 248, 0.85)'
  ctx.fillText('km/h', 282, 34)

  // 第二行：车型 + 车牌颜色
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
  low: 0.45,
  normal: 0.72,
  high: 1.0,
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
  let trafficDensity: TrafficDensity = 'normal'
  let activeEvents: MockTrafficEvent[] = [...initialEvents]

  const boreStartMap = new Map(doc.tunnel.bores.map(b => [b.id, b.startChainage]))
  const gradeRot = Matrix3.fromRotationY(-Math.atan(survey.grade / 100))

  // 统计每条车道在车辆池中的槽位总数，便于按低峰/正常/高峰平滑启停车辆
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

  // ── 1. 实时行驶车辆模型与随车小窗体 ─────────────────────────────────────────
  const vehicleCards = viewer.scene.primitives.add(new BillboardCollection())
  const cardScaleByDistance = new NearFarScalar(18, 1.0, 260, 0.52)
  const cardDisplayCondition = new DistanceDisplayCondition(0, 280)

  const vehicles: RuntimeVehicle[] = vehicleConfigs.map(cfg => {
    const laneKey = `${cfg.boreId}:${cfg.laneIndex}`
    const laneSlotIndex = laneCursors.get(laneKey) ?? 0
    laneCursors.set(laneKey, laneSlotIndex + 1)
    const laneSlotTotal = laneTotals.get(laneKey) ?? 1
    const active = isSlotActive(laneSlotIndex, laneSlotTotal, trafficDensity)
    const initialSpeed = Math.round(cfg.cruiseSpeedKmh)
    const initialPos = tunnelPoint(survey, cfg.tubeIndex, cfg.initialStation, cfg.lateralOffset, 2.55)
    const card = vehicleCards.add({
      id: `studio-live-vehicle-card:${cfg.id}`,
      position: initialPos,
      image: renderVehicleHudCanvas(cfg, initialSpeed, 'normal'),
      width: 148,
      height: 52,
      horizontalOrigin: HorizontalOrigin.CENTER,
      verticalOrigin: VerticalOrigin.BOTTOM,
      pixelOffset: new Cartesian2(0, -6),
      scaleByDistance: cardScaleByDistance,
      distanceDisplayCondition: cardDisplayCondition,
      disableDepthTestDistance: Number.POSITIVE_INFINITY,
      show: trafficVisible && active,
    })
    return {
      cfg: { ...cfg },
      laneSlotIndex,
      laneSlotTotal,
      active,
      entryCooldown: 0,
      speedPhase: Math.random() * Math.PI * 2,
      model: null,
      card,
      lastCardKey: `${cfg.plate}:${initialSpeed}:normal`,
      station: cfg.initialStation,
      currentSpeedKmh: cfg.cruiseSpeedKmh,
      status: 'normal',
    }
  })

  for (const v of vehicles) {
    const shader = equipmentShader()
    void Model.fromGltfAsync({
      url: modelAssetUrl(v.cfg.modelKind),
      upAxis: Axis.Y,
      forwardAxis: Axis.X,
      modelMatrix: Matrix4.IDENTITY,
      customShader: shader,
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

  // ── 2. 告警与事件 3D 标注集合 ─────────────────────────────────────────────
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

      // 三维警示锥 + 发光底座（便于俯视与洞内一眼识别事故现场）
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

  // ── 3. 实时车流仿真循环（动态进出刷新车牌/速度 + 事件阻断排队 + 定时推送快照） ──
  let lastTick = performance.now()
  let lastReport = 0
  const minS = -170
  const maxS = survey.length + 170
  let elapsedSec = 0

  /** 驶出隧道后重新生成一辆新车（新车牌、新巡航速度、随机入洞间隔） */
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
    v.lastCardKey = ''
  }

  /** 检查洞口入口处是否有足够安全车距供新车驶入 */
  function isEntranceClear(v: RuntimeVehicle): boolean {
    const entryS = v.cfg.direction === 1 ? minS : maxS
    for (const other of vehicles) {
      if (other === v || !other.active || other.entryCooldown > 0) continue
      if (other.cfg.boreId !== v.cfg.boreId || other.cfg.laneIndex !== v.cfg.laneIndex) continue
      if (Math.abs(other.station - entryS) < 24) return false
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

    let anyShown = false
    for (const v of vehicles) {
      if (!v.active) {
        if (v.model) v.model.show = false
        if (v.card) v.card.show = false
        continue
      }

      // 正在洞口外等待随机间隔的新车
      if (v.entryCooldown > 0) {
        v.entryCooldown = Math.max(0, v.entryCooldown - delta)
        if (v.entryCooldown === 0 && !isEntranceClear(v)) {
          v.entryCooldown = 0.6
        }
        if (v.entryCooldown > 0) {
          if (v.model) v.model.show = false
          if (v.card) v.card.show = false
          continue
        }
      }

      const { cfg } = v
      const dir = cfg.direction
      // 正常巡航时叠加 ±3.5 km/h 的自然车速微波动，避免死板匀速
      const naturalWave = Math.sin(elapsedSec * 0.45 + v.speedPhase) * 3.5
      let targetSpeed = Math.max(42, cfg.cruiseSpeedKmh + naturalWave)
      let status: LiveVehicleSnapshot['status'] = 'normal'

      // 检查前方是否有同洞筒同车道的阻断事件
      for (const ev of blockingEvents) {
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

      // 检查前方是否紧邻同车道静止/低速前车（防止追尾穿模）
      for (const other of vehicles) {
        if (
          other === v ||
          !other.active ||
          other.entryCooldown > 0 ||
          other.cfg.boreId !== cfg.boreId ||
          other.cfg.laneIndex !== cfg.laneIndex
        ) {
          continue
        }
        const gap = (other.station - v.station) * dir
        if (gap > 0 && gap < 14) {
          if (gap < 8.5) {
            targetSpeed = Math.min(targetSpeed, other.currentSpeedKmh)
            if (other.status === 'stopped') {
              targetSpeed = 0
              status = 'stopped'
            }
          } else {
            targetSpeed = Math.min(targetSpeed, Math.max(12, other.currentSpeedKmh))
            if (status === 'normal' && targetSpeed < cfg.cruiseSpeedKmh * 0.7) status = 'slow'
          }
        }
      }

      // 检查拥堵缓行区段
      if (status === 'normal') {
        for (const ev of congestionEvents) {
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
        // 车辆已驶出隧道：以全新车牌与速度、随机入洞间隔重新投入车流
        const waitRange = trafficDensity === 'high' ? 1.8 : trafficDensity === 'low' ? 6.5 : 3.6
        respawnAsNewVehicle(v, 0.5 + Math.random() * waitRange)
        if (v.model) v.model.show = false
        if (v.card) v.card.show = false
        continue
      }
      v.station = nextS

      if (v.model) {
        v.model.show = trafficVisible
        if (trafficVisible) {
          anyShown = true
          const point = tunnelPoint(survey, cfg.tubeIndex, v.station, cfg.lateralOffset, 0.25)
          const bearing = Matrix3.multiply(
            gradeRot,
            Matrix3.fromRotationZ(dir === 1 ? 0 : Math.PI),
            new Matrix3(),
          )
          v.model.modelMatrix = Matrix4.multiply(
            surveyFrame(survey, point),
            Matrix4.fromRotationTranslation(bearing),
            new Matrix4(),
          )
          setEquipmentLighting(v.model, Math.max(0.45, illuminationAt(v.station, survey.length, initialSystems, cfg.tubeIndex)))
        }
      }

      // 同步更新车辆上方悬浮小窗体位置、车牌与实时速度
      if (v.card) {
        v.card.show = trafficVisible
        if (trafficVisible) {
          v.card.position = tunnelPoint(survey, cfg.tubeIndex, v.station, cfg.lateralOffset, 2.55)
          // 速度按 2 km/h 步进刷新小窗贴图，兼顾实时感与纹理缓存开销
          const displaySpeed = v.status === 'stopped' ? 0 : Math.round(v.currentSpeedKmh)
          const quantizedSpeed = displaySpeed === 0 ? 0 : Math.round(displaySpeed / 2) * 2
          const cardKey = `${v.cfg.plate}:${quantizedSpeed}:${v.status}`
          if (cardKey !== v.lastCardKey) {
            v.lastCardKey = cardKey
            v.card.setImage(cardKey, renderVehicleHudCanvas(v.cfg, displaySpeed, v.status))
          }
        }
      }
    }

    if (anyShown && !trafficPaused) {
      viewer.scene.requestRender()
    }

    if (onSnapshots && now - lastReport >= 600) {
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
        if (v.card) v.card.show = visibleNow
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
        if (v.active && !wasActive) {
          // 新激活的车辆以全新车牌与错峰时间自然驶入洞口
          respawnAsNewVehicle(v, 0.3 + Math.random() * 2.5)
        }
        const visibleNow = trafficVisible && v.active && v.entryCooldown <= 0
        if (v.model) v.model.show = visibleNow
        if (v.card) v.card.show = visibleNow
      }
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
