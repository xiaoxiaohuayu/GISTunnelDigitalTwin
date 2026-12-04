/**
 * 隧道实景运行监控 Mock 数据生成器（纯逻辑模块，零 Cesium 渲染依赖）
 *
 * 根据工作台配置的真实隧道参数（洞筒、车道、长度、起始桩号与已布设机电设备），
 * 自动生成一套结构真实的车辆、设备告警/故障及交通事件 Mock 数据，用于实景地图业务联调展示。
 */
import type { TunnelBoreConfig, TunnelFacilityItem, TunnelSceneDocument } from '../schema/tunnelSchema'
import type { TunnelDeviceItem } from '../devices/deviceSchema'
import { DEVICE_CATALOG } from '../devices/deviceCatalog'
import { FACILITY_REGISTRY } from '../registry/facilityRegistry'
import { computeAlignmentMetrics, formatChainage } from '../geometry/alignmentMath'
import { computeLaneCenters } from '../devices/devicePlacement'

export type VehicleModelKind = 'car-audi' | 'car-van' | 'car-blue' | 'car-white' | 'car-orange'
export type VehiclePlateColor = 'blue' | 'green' | 'yellow'
export type TrafficDensity = 'low' | 'normal' | 'high' | 'peak' | 'extreme'

export interface MockVehicleConfig {
  id: string
  plate: string
  plateColor: VehiclePlateColor
  plateColorLabel: '蓝牌' | '绿牌' | '黄牌'
  vehicleType: '小客车' | '新能源SUV' | '厢式货车' | '巡检车'
  modelKind: VehicleModelKind
  boreId: string
  boreName: string
  tubeIndex: number
  laneIndex: number
  lateralOffset: number
  direction: 1 | -1
  /** 巡航目标速度（km/h） */
  cruiseSpeedKmh: number
  /** 初始位置桩号（距起点米数） */
  initialStation: number
}

export interface LiveVehicleSnapshot {
  id: string
  plate: string
  plateColor: VehiclePlateColor
  plateColorLabel: '蓝牌' | '绿牌' | '黄牌'
  vehicleType: MockVehicleConfig['vehicleType']
  boreId: string
  boreName: string
  laneIndex: number
  station: number
  chainageLabel: string
  speedKmh: number
  status: 'normal' | 'slow' | 'stopped'
}

export type AlertSeverity = 'alarm' | 'fault'

export interface MockDeviceAlert {
  id: string
  deviceId: string | null
  deviceName: string
  deviceCode: string
  deviceCategory: string
  severity: AlertSeverity
  title: string
  detail: string
  boreId: string
  boreName: string
  station: number
  lateralOffset: number
  heightOffset: number
  chainageLabel: string
  reportedAt: string
  resolved: boolean
}

export type TrafficEventType = 'stopped_vehicle' | 'debris' | 'congestion' | 'overspeed'

export interface MockTrafficEvent {
  id: string
  type: TrafficEventType
  level: 'high' | 'medium'
  title: string
  description: string
  boreId: string
  boreName: string
  tubeIndex: number
  laneIndex: number
  station: number
  lateralOffset: number
  chainageLabel: string
  reportedAt: string
  /** 是否阻断当前车道（会触发后方模拟车流减速排队） */
  blocksLane: boolean
  resolved: boolean
}

const PLATE_PREFIXES = [
  '川A',
  '川F',
  '渝A',
  '川E',
  '川B',
  '云A',
  '贵A',
  '陕A',
  '粤B',
  '浙A',
  '苏A',
  '京A',
  '鄂A',
  '湘A',
] as const
const PLATE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ0123456789'
const PLATE_DIGITS = '0123456789'

function formatTimeOffset(minutesAgo: number): string {
  const date = new Date(Date.now() - minutesAgo * 60_000)
  const hh = String(date.getHours()).padStart(2, '0')
  const mm = String(date.getMinutes()).padStart(2, '0')
  const ss = String(date.getSeconds()).padStart(2, '0')
  return `${hh}:${mm}:${ss}`
}

/** 动态生成随机真实感中国车牌（每次车辆新驶入洞口时刷新，避免同一批车牌无限循环） */
export function generateDynamicPlate(plateColor: VehiclePlateColor): string {
  const prefix = PLATE_PREFIXES[Math.floor(Math.random() * PLATE_PREFIXES.length)]!
  const isEv = plateColor === 'green'
  const len = isEv ? 6 : 5
  let code = isEv ? (Math.random() < 0.72 ? 'D' : 'F') : ''
  while (code.length < len) {
    // 末两位偏数字，整体更贴近真实号牌观感
    const pool = code.length >= len - 2 ? PLATE_DIGITS : PLATE_CHARS
    code += pool[Math.floor(Math.random() * pool.length)]!
  }
  return `${prefix}·${code}`
}

/** 按车型与车道随机分配巡航速度（km/h） */
export function pickRandomCruiseSpeed(
  vehicleType: MockVehicleConfig['vehicleType'],
  laneIndex: number,
): number {
  if (vehicleType === '厢式货车') return Math.round(52 + Math.random() * 14)
  if (vehicleType === '巡检车') return Math.round(60 + Math.random() * 14)
  const base = laneIndex === 1 ? 70 : 62
  return Math.round(base + Math.random() * 16)
}

/**
 * 1. 按当前隧道的洞筒数、车道数与长度生成 500 车级实时行驶车辆池（支持低峰/正常/高峰/超高峰/500车五档动态调度）
 */
export function createMockVehiclesForDoc(doc: TunnelSceneDocument): MockVehicleConfig[] {
  const TARGET_POOL_SIZE = 500
  const length = Math.max(120, Math.round(computeAlignmentMetrics(doc.tunnel.startPoint, doc.tunnel.endPoint, doc.tunnel.controlPoints).horizontalLength))
  const visibleBores = doc.tunnel.bores.filter(b => b.visible)
  const bores = visibleBores.length > 0 ? visibleBores : doc.tunnel.bores
  const totalLanes = Math.max(1, bores.reduce((acc, b) => acc + Math.max(1, b.laneCount), 0))

  const basePerLane = Math.floor(TARGET_POOL_SIZE / totalLanes)
  const remainder = TARGET_POOL_SIZE % totalLanes
  const maxPerLane = basePerLane + (remainder > 0 ? 1 : 0)
  // 动态延展洞口前后虚拟引道走廊，确保 500 辆车按 >=11.2m 安全间距均匀排布、绝不初始重叠
  const span = Math.max(length + 340, maxPerLane * 11.2)
  const halfExtra = (span - length) / 2
  const minStation = -halfExtra
  const maxStation = length + halfExtra

  const vehicles: MockVehicleConfig[] = []
  let seq = 1
  let globalLaneIdx = 0

  bores.forEach((bore, tubeIndex) => {
    const centers = computeLaneCenters(bore)

    centers.forEach((lateralOffset, laneIndex) => {
      const laneCount = basePerLane + (globalLaneIdx < remainder ? 1 : 0)
      globalLaneIdx += 1
      const slotGap = span / Math.max(1, laneCount)
      let direction: 1 | -1 = 1
      if (bore.direction === 'downbound') direction = -1
      else if (bore.direction === 'bidirectional') direction = laneIndex < centers.length / 2 ? -1 : 1

      for (let slot = 0; slot < laneCount; slot++) {
        const idx = seq++
        const isVan = idx % 5 === 0
        const isAudi = idx % 8 === 0
        const isEv = !isVan && idx % 3 === 0
        const modelKind: VehicleModelKind = isAudi
          ? 'car-audi'
          : isVan
            ? 'car-van'
            : (['car-blue', 'car-white', 'car-orange'] as const)[idx % 3]!
        const vehicleType: MockVehicleConfig['vehicleType'] = isVan
          ? '厢式货车'
          : isAudi
            ? '巡检车'
            : isEv
              ? '新能源SUV'
              : '小客车'
        const plateColor: VehiclePlateColor = isEv ? 'green' : isVan ? 'yellow' : 'blue'
        const plateColorLabel: MockVehicleConfig['plateColorLabel'] =
          plateColor === 'green' ? '绿牌' : plateColor === 'yellow' ? '黄牌' : '蓝牌'

        // 微幅非均匀间距抖动，同时严控幅度确保 500 车密度下不重叠
        const jitterMeters = (Math.random() - 0.5) * Math.min(3.2, slotGap * 0.24)
        const rawOffset = minStation + ((slot + ((laneIndex * 0.37) % 1)) % laneCount) * slotGap + jitterMeters
        const clampedOffset = Math.max(minStation, Math.min(maxStation, rawOffset))

        vehicles.push({
          id: `mock-veh-${idx}`,
          plate: generateDynamicPlate(plateColor),
          plateColor,
          plateColorLabel,
          vehicleType,
          modelKind,
          boreId: bore.id,
          boreName: bore.name,
          tubeIndex,
          laneIndex: laneIndex + 1,
          lateralOffset,
          direction,
          cruiseSpeedKmh: pickRandomCruiseSpeed(vehicleType, laneIndex + 1),
          initialStation: Math.round(clampedOffset),
        })
      }
    })
  })

  return vehicles
}

const ALERT_TEMPLATES: Partial<
  Record<
    TunnelDeviceItem['kind'],
    { severity: AlertSeverity; title: string; detail: string }
  >
> = {
  covi: {
    severity: 'alarm',
    title: 'CO 浓度超限告警',
    detail: '当前一氧化碳浓度 118 ppm（阈值 100 ppm），建议联动开启射流风机排烟通风',
  },
  flame_detector: {
    severity: 'alarm',
    title: '疑似明火特征告警',
    detail: '双波段红外火焰传感触发高置信度告警，请立即联动附近摄像机复核现场',
  },
  fbg_sensor: {
    severity: 'alarm',
    title: '光纤感温异常升温',
    detail: '拱顶局部温升速率达到 8.4 ℃/min，超过火灾预警基线',
  },
  jet_fan: {
    severity: 'fault',
    title: '风机变频器过流故障',
    detail: '电机三相电流不平衡触发保护停机，请通知机电运维班组检修',
  },
  camera: {
    severity: 'fault',
    title: '视频流信号中断',
    detail: 'RTSP 心跳超时 45 秒，前端光端机或供电回路可能异常',
  },
  basic_light: {
    severity: 'fault',
    title: '照明回路离线',
    detail: '单灯控制器无响应，当前区段照度下降约 18%',
  },
  lane_indicator: {
    severity: 'fault',
    title: '车道指示器通信超时',
    detail: 'RS485 总线轮询连续 3 次未应答，当前状态保持离线前指示',
  },
  vms: {
    severity: 'fault',
    title: '情报板内容下发失败',
    detail: 'LED 控制卡返回校验异常，请检查区域 PLC 通信链路',
  },
  fire_cabinet: {
    severity: 'alarm',
    title: '消火栓箱门非法开启',
    detail: '门磁开关触发打开信号，水压监测 0.62 MPa',
  },
  plc: {
    severity: 'fault',
    title: '区域 PLC 备电切换告警',
    detail: '主电源电压波动已自动切至 UPS 备电运行（剩余续航 42 分钟）',
  },
}

/**
 * 2. 基于工作台已布设的真实设备列表生成 Mock 设备告警与故障（若设备为空则自动兜底）
 */
export function createMockDeviceAlertsForDoc(doc: TunnelSceneDocument): MockDeviceAlert[] {
  const devices = (doc.devices ?? []).filter(d => d.visible)
  const bores = doc.tunnel.bores
  const boreMap = new Map(bores.map(b => [b.id, b]))
  const length = Math.max(120, Math.round(computeAlignmentMetrics(doc.tunnel.startPoint, doc.tunnel.endPoint, doc.tunnel.controlPoints).horizontalLength))

  const alerts: MockDeviceAlert[] = []
  const usedDeviceIds = new Set<string>()

  // 优先按典型设备类型从真实已布设设备中挑选最多 6 条告警/故障
  const preferredKinds: TunnelDeviceItem['kind'][] = [
    'covi',
    'camera',
    'jet_fan',
    'flame_detector',
    'basic_light',
    'lane_indicator',
    'vms',
    'plc',
  ]

  for (const kind of preferredKinds) {
    if (alerts.length >= 6) break
    const matched = devices.filter(d => d.kind === kind && !usedDeviceIds.has(d.id))
    if (matched.length === 0) continue
    const target = matched[Math.min(matched.length - 1, Math.floor(matched.length / 2))]!
    usedDeviceIds.add(target.id)

    const tpl = ALERT_TEMPLATES[kind] ?? {
      severity: 'fault' as const,
      title: '设备通信异常',
      detail: '设备心跳超时，请检查现场供电与通信链路',
    }
    const bore = boreMap.get(target.boreId) ?? bores[0]
    const spec = DEVICE_CATALOG[target.kind]
    alerts.push({
      id: `mock-alert-${alerts.length + 1}`,
      deviceId: target.id,
      deviceName: target.name,
      deviceCode: target.code,
      deviceCategory: spec?.shortLabel ?? target.kind,
      severity: tpl.severity,
      title: tpl.title,
      detail: tpl.detail,
      boreId: target.boreId,
      boreName: bore?.name ?? '主洞',
      station: target.station,
      lateralOffset: target.lateralOffset,
      heightOffset: target.heightOffset + (spec?.gizmoOffset?.[2] ?? 0.6),
      chainageLabel: formatChainage((bore?.startChainage ?? 0) + target.station),
      reportedAt: formatTimeOffset(2 + alerts.length * 4),
      resolved: false,
    })
  }

  // 如果工作台尚未布设任何设备，则基于隧道实际长度生成 3 条兜底演示告警
  if (alerts.length === 0 && bores[0]) {
    const b0 = bores[0]
    const b1 = bores[1] ?? b0
    const fallbacks: Array<{
      bore: typeof b0
      station: number
      lateral: number
      height: number
      severity: AlertSeverity
      name: string
      code: string
      cat: string
      title: string
      detail: string
    }> = [
      {
        bore: b0,
        station: Math.round(length * 0.35),
        lateral: 4.8,
        height: 2.2,
        severity: 'alarm',
        name: 'CO/VI 检测器 #1',
        code: 'COVI-001',
        cat: 'CO/VI 检测',
        title: 'CO 浓度超限告警',
        detail: '当前一氧化碳浓度 118 ppm（阈值 100 ppm），建议联动开启排烟风机',
      },
      {
        bore: b1,
        station: Math.round(length * 0.55),
        lateral: -4.5,
        height: 4.5,
        severity: 'fault',
        name: '监控摄像机 #2',
        code: 'CAM-002',
        cat: '摄像机',
        title: '视频流信号中断',
        detail: 'RTSP 心跳超时 45 秒，请检查光端机供电回路',
      },
      {
        bore: b0,
        station: Math.round(length * 0.72),
        lateral: -1.75,
        height: 6.25,
        severity: 'fault',
        name: '射流风机 #3',
        code: 'JF-003',
        cat: '射流风机',
        title: '风机变频器过流故障',
        detail: '三相电流不平衡触发保护停机，需现场复核',
      },
    ]

    fallbacks.forEach((f, idx) => {
      alerts.push({
        id: `mock-alert-fb-${idx + 1}`,
        deviceId: null,
        deviceName: f.name,
        deviceCode: f.code,
        deviceCategory: f.cat,
        severity: f.severity,
        title: f.title,
        detail: f.detail,
        boreId: f.bore.id,
        boreName: f.bore.name,
        station: f.station,
        lateralOffset: f.lateral,
        heightOffset: f.height,
        chainageLabel: formatChainage(f.bore.startChainage + f.station),
        reportedAt: formatTimeOffset(3 + idx * 5),
        resolved: false,
      })
    })
  }

  return alerts
}

/**
 * 3. 按当前隧道洞筒与长度生成典型交通事件 Mock（含阻断车道触发后方车辆排队）
 */
export function createMockTrafficEventsForDoc(doc: TunnelSceneDocument): MockTrafficEvent[] {
  const length = Math.max(120, Math.round(computeAlignmentMetrics(doc.tunnel.startPoint, doc.tunnel.endPoint, doc.tunnel.controlPoints).horizontalLength))
  const visibleBores = doc.tunnel.bores.filter(b => b.visible)
  const bores = visibleBores.length > 0 ? visibleBores : doc.tunnel.bores
  if (bores.length === 0) return []

  const b0 = bores[0]!
  const b1 = bores[1] ?? b0
  const centers0 = computeLaneCenters(b0)
  const centers1 = computeLaneCenters(b1)

  const s1 = Math.round(length * 0.34)
  const s2 = Math.round(length * 0.62)
  const s3 = Math.round(length * 0.78)

  const lane0Lateral = centers0[0] ?? -1.75
  const lane1Lateral = centers1[centers1.length - 1] ?? 1.75
  const lane0Right = centers0[centers0.length - 1] ?? 1.75

  return [
    {
      id: 'mock-event-1',
      type: 'stopped_vehicle',
      level: 'high',
      title: '异常停车占道',
      description: `${b0.name} 1 车道检测到故障小客车异常滞留，车后 100m 已布设警示三脚架，后方来车自动变道绕行`,
      boreId: b0.id,
      boreName: b0.name,
      tubeIndex: 0,
      laneIndex: 1,
      station: s1,
      lateralOffset: lane0Lateral,
      chainageLabel: formatChainage(b0.startChainage + s1),
      reportedAt: formatTimeOffset(1),
      blocksLane: true,
      resolved: false,
    },
    {
      id: 'mock-event-2',
      type: 'debris',
      level: 'medium',
      title: '路面抛洒物预警',
      description: `${b1.name} ${centers1.length} 车道 AI 视频事件检测发现疑似货物散落物，建议情报板提示变道避让`,
      boreId: b1.id,
      boreName: b1.name,
      tubeIndex: bores.length > 1 ? 1 : 0,
      laneIndex: centers1.length,
      station: s2,
      lateralOffset: lane1Lateral,
      chainageLabel: formatChainage(b1.startChainage + s2),
      reportedAt: formatTimeOffset(6),
      blocksLane: true,
      resolved: false,
    },
    {
      id: 'mock-event-3',
      type: 'congestion',
      level: 'medium',
      title: '洞内缓行拥堵',
      description: `${b0.name}出口前区段断面平均车速降至 28 km/h，车流密度偏高`,
      boreId: b0.id,
      boreName: b0.name,
      tubeIndex: 0,
      laneIndex: centers0.length,
      station: s3,
      lateralOffset: lane0Right,
      chainageLabel: formatChainage(b0.startChainage + s3),
      reportedAt: formatTimeOffset(11),
      blocksLane: false,
      resolved: false,
    },
  ]
}

export interface LiveTelemetryMetric {
  label: string
  value: string
  unit?: string
  tone?: 'normal' | 'warn' | 'danger' | 'accent'
}

export interface LiveEntityDetail {
  entityType: 'device' | 'facility'
  id: string
  name: string
  code: string
  categoryLabel: string
  boreId: string
  boreName: string
  station: number
  lateralOffset: number
  heightOffset: number
  chainageLabel: string
  status: 'normal' | 'alarm' | 'fault'
  statusLabel: string
  updatedAt: string
  description: string
  metrics: LiveTelemetryMetric[]
  activeAlert?: MockDeviceAlert
}

/** 基于字符串生成稳定的伪随机小数 [0, 1)，确保同一设备每次点开数值连贯 */
function stableSeed(key: string): number {
  let h = 2166136261
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return ((h >>> 0) % 1000) / 1000
}

/**
 * 4. 点击 3D 场景中的机电设备时，生成实时运行状态与详细遥测数值
 */
export function buildDeviceLiveDetail(
  device: TunnelDeviceItem,
  bore: TunnelBoreConfig | undefined,
  alerts: readonly MockDeviceAlert[],
): LiveEntityDetail {
  const spec = DEVICE_CATALOG[device.kind]
  const activeAlert = alerts.find(a => !a.resolved && a.deviceId === device.id)
  const status: LiveEntityDetail['status'] = activeAlert ? activeAlert.severity : 'normal'
  const statusLabel = status === 'alarm' ? '实时告警' : status === 'fault' ? '设备故障' : '运行正常'
  const seed = stableSeed(device.id)
  const now = new Date()
  const updatedAt = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}`

  let metrics: LiveTelemetryMetric[] = []

  switch (device.kind) {
    case 'covi': {
      const co = status === 'alarm' ? 118 : Math.round(18 + seed * 24)
      const vi = status === 'alarm' ? 0.0085 : Number((0.0018 + seed * 0.0022).toFixed(4))
      metrics = [
        { label: 'CO 浓度', value: String(co), unit: 'ppm', tone: co > 100 ? 'danger' : 'normal' },
        { label: '能见度 VI', value: String(vi), unit: 'm⁻¹', tone: vi > 0.007 ? 'warn' : 'normal' },
        { label: '采集周期', value: '5', unit: '秒' },
        { label: '零点校准', value: '有效', tone: 'accent' },
      ]
      break
    }
    case 'no2': {
      const no2 = Number((0.18 + seed * 0.35).toFixed(2))
      metrics = [
        { label: 'NO₂ 浓度', value: String(no2), unit: 'ppm', tone: no2 > 0.8 ? 'danger' : 'normal' },
        { label: '传感器温度', value: (21.5 + seed * 4).toFixed(1), unit: '℃' },
        { label: '供电电压', value: '24.1', unit: 'V' },
        { label: '通信链路', value: status === 'fault' ? '超时' : '在线', tone: status === 'fault' ? 'warn' : 'accent' },
      ]
      break
    }
    case 'wind_sensor': {
      const wind = (2.1 + seed * 2.8).toFixed(1)
      metrics = [
        { label: '洞内风速', value: wind, unit: 'm/s', tone: 'accent' },
        { label: '风向', value: bore?.direction === 'downbound' ? '逆桩号顺流' : '顺桩号顺流' },
        { label: '静压差', value: String(Math.round(14 + seed * 18)), unit: 'Pa' },
        { label: '工作状态', value: status === 'fault' ? '异常' : '正常', tone: status === 'fault' ? 'warn' : 'normal' },
      ]
      break
    }
    case 'humidity_sensor': {
      metrics = [
        { label: '环境温度', value: (17.2 + seed * 5.6).toFixed(1), unit: '℃', tone: 'accent' },
        { label: '相对湿度', value: String(Math.round(56 + seed * 22)), unit: '%RH' },
        { label: '露点温度', value: (11.4 + seed * 2.5).toFixed(1), unit: '℃' },
        { label: '采集状态', value: '实时同步' },
      ]
      break
    }
    case 'fbg_sensor': {
      const temp = status === 'alarm' ? 68.4 : Number((22.5 + seed * 5.5).toFixed(1))
      const rate = status === 'alarm' ? 8.4 : Number((0.2 + seed * 0.4).toFixed(1))
      metrics = [
        { label: '分区最高温度', value: String(temp), unit: '℃', tone: temp > 55 ? 'danger' : 'normal' },
        { label: '温升速率', value: String(rate), unit: '℃/min', tone: rate > 5 ? 'danger' : 'normal' },
        { label: '光功率衰减', value: (0.28 + seed * 0.12).toFixed(2), unit: 'dB' },
        { label: '感温防区', value: `Z-${Math.max(1, Math.round(device.station / 100))}` },
      ]
      break
    }
    case 'camera': {
      const online = status !== 'fault'
      metrics = [
        { label: '视频推流', value: online ? '在线' : '中断', tone: online ? 'accent' : 'danger' },
        { label: '分辨率', value: online ? '1080P @ 25fps' : '--' },
        { label: '实时码率', value: online ? (3.6 + seed * 1.4).toFixed(1) : '0', unit: 'Mbps' },
        { label: 'AI 事件分析', value: online ? '已启用' : '待恢复', tone: online ? 'accent' : 'warn' },
      ]
      break
    }
    case 'vehicle_detector': {
      metrics = [
        { label: '小时流量', value: String(Math.round(620 + seed * 420)), unit: 'veh/h', tone: 'accent' },
        { label: '断面均速', value: String(Math.round(62 + seed * 16)), unit: 'km/h' },
        { label: '车道占有率', value: (11.5 + seed * 9.5).toFixed(1), unit: '%' },
        { label: '雷达回波', value: '良好' },
      ]
      break
    }
    case 'jet_fan': {
      const running = status !== 'fault' && device.params?.enabled !== false
      const fanDir = device.params?.fanDirection === 'reverse' ? '反转送风' : '正转排风'
      const rpm = running ? Math.round(device.params?.fanSpeed ?? 1000) : 0
      metrics = [
        { label: '运行状态', value: running ? fanDir : status === 'fault' ? '过流停机' : '待机停止', tone: status === 'fault' ? 'danger' : running ? 'accent' : 'normal' },
        { label: '叶轮转速', value: String(rpm), unit: 'rpm' },
        { label: '工作电流', value: running ? (22 + (rpm / 1800) * 28).toFixed(1) : '0.0', unit: 'A' },
        { label: '振动烈度', value: running ? (1.1 + (rpm / 1800) * 1.1).toFixed(1) : '0.0', unit: 'mm/s' },
      ]
      break
    }
    case 'basic_light':
    case 'enhanced_light': {
      const on = status !== 'fault' && device.params?.enabled !== false
      const brightness = Math.round((device.params?.lightIntensity ?? (device.kind === 'basic_light' ? 1 : 1.35)) * 100)
      const powerW = on ? Math.round((device.kind === 'enhanced_light' ? 180 : 120) * (brightness / 100)) : 0
      metrics = [
        { label: '回路状态', value: status === 'fault' ? '离线' : on ? '开启' : '关闭', tone: status === 'fault' ? 'danger' : on ? 'accent' : 'normal' },
        { label: '调光亮度', value: String(brightness), unit: '%' },
        { label: '实时功率', value: String(powerW), unit: 'W' },
        { label: '回路电压', value: status === 'fault' ? '0' : (221 + seed * 4).toFixed(1), unit: 'V' },
      ]
      break
    }
    case 'streetlight': {
      const on = status !== 'fault' && device.params?.enabled !== false
      const brightness = Math.round((device.params?.lightIntensity ?? 1) * 100)
      const powerW = on ? Math.round(240 * (brightness / 100)) : 0
      metrics = [
        { label: '路灯状态', value: status === 'fault' ? '离线' : on ? '亮灯' : '关闭', tone: status === 'fault' ? 'danger' : on ? 'accent' : 'normal' },
        { label: '调光亮度', value: String(brightness), unit: '%' },
        { label: '实时功率', value: String(powerW), unit: 'W' },
        { label: '回路电压', value: status === 'fault' ? '0' : (220.8 + seed * 3.5).toFixed(1), unit: 'V' },
      ]
      break
    }
    case 'lane_indicator': {
      const stateText =
        device.params?.laneState === 'closed'
          ? '红叉禁行'
          : device.params?.laneState === 'left'
            ? '左转引导'
            : device.params?.laneState === 'right'
              ? '右转引导'
              : '绿箭通行'
      metrics = [
        { label: '当前指示', value: stateText, tone: device.params?.laneState === 'closed' ? 'danger' : 'accent' },
        { label: '通信总线', value: status === 'fault' ? 'RS485 超时' : 'RS485 正常', tone: status === 'fault' ? 'warn' : 'normal' },
        { label: 'LED 亮度', value: '85', unit: '%' },
        { label: '单灯功耗', value: '28', unit: 'W' },
      ]
      break
    }
    case 'vms': {
      const vmsOn = device.params?.vmsEnabled !== false
      metrics = [
        { label: '发布内容', value: vmsOn ? (device.params?.vmsText || '隧道畅通 请开灯减速行驶') : '已息屏', tone: vmsOn ? 'accent' : 'normal' },
        { label: '通信状态', value: status === 'fault' ? '下发失败' : '同步正常', tone: status === 'fault' ? 'warn' : 'normal' },
        { label: '屏体温度', value: (34 + seed * 6).toFixed(1), unit: '℃' },
        { label: '显示状态', value: vmsOn ? (device.params?.vmsDots !== false ? '点阵亮屏' : '平滑亮屏') : '关闭' },
      ]
      break
    }
    case 'traffic_signal': {
      const sigMap: Record<string, string> = { red: '红灯禁行', yellow: '黄灯警示', green: '绿灯放行', all_on: '全亮测试', all_off: '熄灭' }
      metrics = [
        { label: '当前灯色', value: sigMap[device.params?.signalState ?? 'green'] ?? '绿灯放行', tone: device.params?.signalState === 'red' ? 'danger' : 'accent' },
        { label: '控制模式', value: '联控自动' },
        { label: '供电状态', value: 'AC 220V 正常' },
        { label: '故障反馈', value: '无灯珠损坏' },
      ]
      break
    }
    case 'pedestrian_shutter':
    case 'vehicle_shutter': {
      const ratio = device.params?.shutterOpenRatio ?? (device.params?.shutterOpen === false ? 0 : 50)
      metrics = [
        { label: '当前开合度', value: String(ratio), unit: '%', tone: 'accent' },
        { label: '防火状态', value: ratio === 0 ? '已完全闭合' : ratio === 100 ? '已完全开启' : '部分开启' },
        { label: '卷门电机', value: '待命正常' },
        { label: '消防联动', value: '已接入 FAS' },
      ]
      break
    }
    case 'escape_sign': {
      const dirMap: Record<string, string> = { left: '向左疏散', center: '双向指示', right: '向右疏散' }
      metrics = [
        { label: '疏散方向', value: dirMap[device.params?.escapeDirection ?? 'center'] ?? '双向指示', tone: 'accent' },
        { label: '巡检状态', value: status === 'alarm' ? '触发告警' : '在线正常', tone: status === 'alarm' ? 'danger' : 'accent' },
        { label: '供电回路', value: 'DC 24V 正常' },
        { label: '联动分区', value: `${bore?.name ?? '主洞'}消防段` },
      ]
      break
    }
    case 'flame_detector': {
      metrics = [
        { label: '火警状态', value: status === 'alarm' ? '触发火警' : '正常布防', tone: status === 'alarm' ? 'danger' : 'accent' },
        { label: '红外灵敏度', value: '高 (双波段)' },
        { label: '自检状态', value: '光学窗口清洁' },
        { label: '回路电流', value: status === 'alarm' ? '22.4' : '4.2', unit: 'mA' },
      ]
      break
    }
    case 'emergency_phone': {
      const online = status !== 'fault'
      metrics = [
        { label: '终端状态', value: status === 'alarm' ? '紧急呼叫中' : online ? '待机在线' : '线路离线', tone: status === 'alarm' ? 'danger' : online ? 'accent' : 'warn' },
        { label: '通信链路', value: online ? 'VoIP / 光纤正常' : '链路中断', tone: online ? 'normal' : 'warn' },
        { label: '话机音量', value: '85', unit: 'dB' },
        { label: '所属分区', value: `${bore?.name ?? '主洞'}应急通信区` },
      ]
      break
    }
    case 'speaker': {
      const online = status !== 'fault'
      metrics = [
        { label: '功放状态', value: online ? '在线待命' : '功放离线', tone: online ? 'accent' : 'warn' },
        { label: '定压输出', value: online ? '100' : '0', unit: 'V' },
        { label: '额定声压', value: '92', unit: 'dB' },
        { label: '广播分区', value: `${bore?.name ?? '主洞'}广播分区` },
      ]
      break
    }
    case 'fire_cabinet': {
      metrics = [
        { label: '巡检状态', value: status === 'alarm' ? '箱门异常开启' : '在线正常', tone: status === 'alarm' ? 'danger' : 'accent' },
        { label: '管网水压', value: '0.64', unit: 'MPa' },
        { label: '最近巡检', value: '今日 08:30' },
        { label: '联动分区', value: `${bore?.name ?? '主洞'}消防段` },
      ]
      break
    }
    case 'manual_alarm': {
      metrics = [
        { label: '报警状态', value: status === 'alarm' ? '触发报警' : '正常布防', tone: status === 'alarm' ? 'danger' : 'accent' },
        { label: '供电回路', value: 'DC 24V 正常' },
        { label: '最近巡检', value: '今日 08:30' },
        { label: '联动分区', value: `${bore?.name ?? '主洞'}报警分区` },
      ]
      break
    }
    default: {
      metrics = [
        { label: '运行状态', value: statusLabel, tone: status === 'normal' ? 'accent' : 'warn' },
        { label: '供电电压', value: (220.4 + seed * 3).toFixed(1), unit: 'V' },
        { label: '通信延迟', value: String(Math.round(12 + seed * 18)), unit: 'ms' },
        { label: '安装高度', value: String(device.heightOffset), unit: 'm' },
      ]
      break
    }
  }

  return {
    entityType: 'device',
    id: device.id,
    name: device.name,
    code: device.code,
    categoryLabel: spec?.shortLabel ?? device.kind,
    boreId: device.boreId,
    boreName: bore?.name ?? '主洞',
    station: device.station,
    lateralOffset: device.lateralOffset,
    heightOffset: device.heightOffset + (spec?.gizmoOffset?.[2] ?? 0.6),
    chainageLabel: formatChainage((bore?.startChainage ?? 0) + device.station),
    status,
    statusLabel,
    updatedAt,
    description: spec?.description ?? '',
    metrics,
    activeAlert,
  }
}

/**
 * 5. 点击 3D 场景中的土建设施时，生成结构参数与巡检状态详情
 */
export function buildFacilityLiveDetail(
  facility: TunnelFacilityItem,
  bores: readonly TunnelBoreConfig[],
): LiveEntityDetail {
  const spec = FACILITY_REGISTRY[facility.type]
  const boreId = 'boreId' in facility ? facility.boreId : (bores[0]?.id ?? '')
  const bore = bores.find(b => b.id === boreId) ?? bores[0]
  const station = 'station' in facility ? facility.station : 'offsetFromPortal' in facility ? -60 - facility.offsetFromPortal : 0
  const now = new Date()
  const updatedAt = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}`

  const metrics: LiveTelemetryMetric[] = []
  if ('length' in facility && typeof facility.length === 'number') {
    metrics.push({ label: '设施长度', value: String(facility.length), unit: 'm', tone: 'accent' })
  }
  if ('width' in facility && typeof facility.width === 'number') {
    metrics.push({ label: '净宽', value: String(facility.width), unit: 'm' })
  }
  if ('height' in facility && typeof facility.height === 'number') {
    metrics.push({ label: '净高', value: String(facility.height), unit: 'm' })
  }
  if ('extraWidth' in facility) {
    metrics.push({ label: '加宽宽度', value: String(facility.extraWidth), unit: 'm', tone: 'accent' })
  }
  metrics.push({ label: '结构健康度', value: '良好 (A 级)', tone: 'accent' })

  return {
    entityType: 'facility',
    id: facility.id,
    name: facility.name,
    code: facility.id.slice(0, 14).toUpperCase(),
    categoryLabel: spec?.shortLabel ?? '土建设施',
    boreId,
    boreName: bore?.name ?? '双洞贯通',
    station,
    lateralOffset: facility.lateralOffset ?? 0,
    heightOffset: 2.2,
    chainageLabel: formatChainage((bore?.startChainage ?? 0) + station),
    status: 'normal',
    statusLabel: '结构正常',
    updatedAt,
    description: spec?.description ?? '',
    metrics,
  }
}
