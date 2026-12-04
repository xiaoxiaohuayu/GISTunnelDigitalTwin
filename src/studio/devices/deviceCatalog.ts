/**
 * 隧道机电设备声明式目录（Single Source of Truth）
 *
 * 新增设备时只需在此文件中登记一条描述符：
 * - 左侧设备库菜单会自动展示；
 * - 3D 渲染器会自动按 modelAsset 加载 GLB 并定位；
 * - 3D 选中拖拽 Gizmo 会自动按 gizmoSize / gizmoOffset 精确贴合包裹模型；
 * - 右侧属性面板会自动按 capabilities 显示专属参数控件。
 */
import type { TunnelBodyConfig } from '../schema/tunnelSchema'
import { computeAlignmentMetrics } from '../geometry/alignmentMath'
import type {
  DeviceCategory,
  DeviceKind,
  DeviceRuntimeParams,
  TunnelDeviceItem,
} from './deviceSchema'

export interface DeviceCapabilityFlags {
  vmsText?: boolean
  laneState?: boolean
  laneAligned?: boolean
  signalState?: boolean
  shutterToggle?: boolean
  escapeDirection?: boolean
  powerToggle?: boolean
  lightingControl?: boolean
  streetlightControl?: boolean
  fanControl?: boolean
  liveStream?: boolean
}

export const DEFAULT_CAMERA_STREAM_URL =
  'https://hlslive1-txy-21.live.cntv.cn/livechina/hsxksqj/index.m3u8'
export interface DeviceCatalogEntry {
  kind: DeviceKind
  label: string
  shortLabel: string
  codePrefix: string
  category: DeviceCategory
  description: string
  /** 对应 src/assets/modelAssets/equipment/<modelAsset>.glb（null 表示程序化几何体灯具） */
  modelAsset: string | null
  /** 默认安装横向位置（米，相对洞筒中心线） */
  defaultLateral: number
  /** 默认安装高度（米，相对路面） */
  defaultHeight: number
  /** 默认朝向角（度） */
  defaultHeading: number
  /** 模型基础缩放系数 */
  baseScale: number
  /** 是否需要沿 X 轴翻转 180°（如射流风机吊顶安装使吊脚朝上） */
  flipCeiling?: boolean
  /** 3D 拖拽 Gizmo 包围盒尺寸 [沿线路X, 横向Y, 高度Z]（与 GLB 实测尺寸一致） */
  gizmoSize: [number, number, number]
  /** 3D 拖拽 Gizmo 相对模型原点的局部中心偏移 [dx, dy, dz]（米） */
  gizmoOffset?: [number, number, number]
  /** 专属交互能力标记 */
  capabilities?: DeviceCapabilityFlags
  /** 新建时的默认专属参数 */
  defaultParams?: DeviceRuntimeParams
}

export const DEVICE_CATEGORIES: readonly { key: DeviceCategory; label: string }[] = [
  { key: 'fire_safety', label: '消防与应急' },
  { key: 'traffic', label: '交通诱导与监控' },
  { key: 'ventilation', label: '通风与照明' },
  { key: 'monitoring', label: '环境监测与供配电' },
] as const

export const DEVICE_CATALOG: Record<DeviceKind, DeviceCatalogEntry> = {
  // ── 一、消防与应急 ──────────────────────────────────────────────────────────
  pedestrian_shutter: {
    kind: 'pedestrian_shutter',
    label: '人行防火门',
    shortLabel: '人行防火门',
    codePrefix: 'PSH',
    category: 'fire_safety',
    description: '安装于人行横洞洞口的钢制防火卷帘门，支持 0%～100% 连续开合度调节。',
    modelAsset: null,
    defaultLateral: 5.2,
    defaultHeight: 0,
    defaultHeading: 0,
    baseScale: 1,
    gizmoSize: [2.6, 0.5, 3.1],
    gizmoOffset: [0, 0, 1.65],
    capabilities: { shutterToggle: true },
    defaultParams: { shutterOpenRatio: 50 },
  },
  vehicle_shutter: {
    kind: 'vehicle_shutter',
    label: '车行防火卷帘门',
    shortLabel: '防火卷帘门',
    codePrefix: 'VSH',
    category: 'fire_safety',
    description: '安装于车行横洞洞口的工业电动钢制防火卷帘门，支持 0%～100% 连续开合度调节。',
    modelAsset: null,
    defaultLateral: 5.2,
    defaultHeight: 0,
    defaultHeading: 0,
    baseScale: 1,
    gizmoSize: [5.2, 0.65, 5.4],
    gizmoOffset: [0, 0, 2.85],
    capabilities: { shutterToggle: true },
    defaultParams: { shutterOpenRatio: 50 },
  },
  fire_cabinet: {
    kind: 'fire_cabinet',
    label: '消防栓箱',
    shortLabel: '消防栓箱',
    codePrefix: 'FC',
    category: 'fire_safety',
    description: '洞壁综合消火栓与灭火器箱，常规每 50 m 间隔布设。',
    modelAsset: 'fire-cabinet',
    defaultLateral: -5.05,
    defaultHeight: 0.45,
    defaultHeading: 180,
    baseScale: 1,
    gizmoSize: [1.1, 0.6, 1.62],
    gizmoOffset: [0, 0, 0.75],
  },
  manual_alarm: {
    kind: 'manual_alarm',
    label: '手动报警按钮',
    shortLabel: '手报按钮',
    codePrefix: 'MA',
    category: 'fire_safety',
    description: '洞壁火灾手动报警触发器，通常紧邻消防箱布设。',
    modelAsset: 'manual',
    defaultLateral: -5.26,
    defaultHeight: 1.45,
    defaultHeading: 180,
    baseScale: 1,
    gizmoSize: [0.45, 0.45, 0.45],
  },
  flame_detector: {
    kind: 'flame_detector',
    label: '火焰探测器',
    shortLabel: '火焰探测',
    codePrefix: 'FD',
    category: 'fire_safety',
    description: '侧墙高位红外/双波段火焰火灾探测器。',
    modelAsset: 'flame',
    defaultLateral: -4.65,
    defaultHeight: 4.25,
    defaultHeading: 180,
    baseScale: 1,
    gizmoSize: [0.45, 0.45, 0.45],
  },
  emergency_phone: {
    kind: 'emergency_phone',
    label: '紧急电话',
    shortLabel: '紧急电话',
    codePrefix: 'ET',
    category: 'fire_safety',
    description: '洞内直通监控中心的应急救援电话亭。',
    modelAsset: 'emergency-telephone',
    defaultLateral: -5.26,
    defaultHeight: 1.45,
    defaultHeading: 180,
    baseScale: 1,
    gizmoSize: [0.6, 0.78, 0.95],
  },
  speaker: {
    kind: 'speaker',
    label: '应急广播',
    shortLabel: '应急广播',
    codePrefix: 'SPK',
    category: 'fire_safety',
    description: '侧墙定向号角式应急语音广播扬声器。',
    modelAsset: 'speaker',
    defaultLateral: -5.26,
    defaultHeight: 3.15,
    defaultHeading: 180,
    baseScale: 1,
    gizmoSize: [0.58, 0.58, 0.82],
    gizmoOffset: [0, 0, 0.17],
  },
  escape_sign: {
    kind: 'escape_sign',
    label: '疏散指示牌',
    shortLabel: '疏散指示',
    codePrefix: 'ESC',
    category: 'fire_safety',
    description: '侧墙发光应急疏散标志，支持切换左向、右向或双向指示。',
    modelAsset: 'escape-sign',
    defaultLateral: -5.26,
    defaultHeight: 2.0,
    defaultHeading: 180,
    baseScale: 1,
    gizmoSize: [1.32, 0.32, 0.46],
    capabilities: { escapeDirection: true },
    defaultParams: { escapeDirection: 'center' },
  },
  fire_pump: {
    kind: 'fire_pump',
    label: '消防水泵',
    shortLabel: '消防水泵',
    codePrefix: 'FP',
    category: 'fire_safety',
    description: '洞口外消防泵房加压供水机组。',
    modelAsset: 'fire-pump',
    defaultLateral: 12,
    defaultHeight: 0.2,
    defaultHeading: 0,
    baseScale: 1,
    gizmoSize: [2.35, 1.65, 2.35],
    gizmoOffset: [0, -0.17, 0.3],
  },
  water_tank: {
    kind: 'water_tank',
    label: '消防水池',
    shortLabel: '消防水池',
    codePrefix: 'WT',
    category: 'fire_safety',
    description: '洞口高位或地面消防储水罐体。',
    modelAsset: 'water-tank',
    defaultLateral: 12,
    defaultHeight: 0.2,
    defaultHeading: 0,
    baseScale: 1,
    gizmoSize: [2.3, 1.7, 2.25],
    gizmoOffset: [0, 0.67, -0.55],
  },

  // ── 二、交通诱导与监控 ──────────────────────────────────────────────────────
  lane_indicator: {
    kind: 'lane_indicator',
    label: '车道指示器',
    shortLabel: '车道指示器',
    codePrefix: 'LI',
    category: 'traffic',
    description: '拱顶车道上方双面 LED 通行/禁行指示标志。',
    modelAsset: 'lane-head',
    defaultLateral: -2.15,
    defaultHeight: 0,
    defaultHeading: 0,
    baseScale: 1,
    gizmoSize: [0.55, 1.05, 1.15],
    gizmoOffset: [0, 0, 5.85],
    capabilities: { laneState: true, laneAligned: true },
    defaultParams: { laneState: 'open' },
  },
  vms: {
    kind: 'vms',
    label: '可变情报板',
    shortLabel: '情报板 VMS',
    codePrefix: 'VMS',
    category: 'traffic',
    description: '洞内悬吊式 LED 可变信息情报板，支持 LED 点阵灯光、板面尺寸、字体排版与滚动方式配置。',
    modelAsset: 'vms-body',
    defaultLateral: 0,
    defaultHeight: 0,
    defaultHeading: 0,
    baseScale: 1,
    gizmoSize: [0.65, 6.95, 1.24],
    gizmoOffset: [0, 0, 5.85],
    capabilities: { vmsText: true },
    defaultParams: {
      vmsText: '隧道畅通 请开灯减速行驶',
      vmsColor: '#ffb000',
      vmsEnabled: true,
      vmsDots: true,
      vmsWidth: 6.6,
      vmsHeight: 0.88,
      vmsFontSize: 56,
      vmsFont: 'sans',
      vmsAlign: 'center',
      vmsVertical: 'middle',
      vmsScroll: 'none',
      vmsSpeed: 60,
    },
  },
  traffic_signal: {
    kind: 'traffic_signal',
    label: '交通信号灯',
    shortLabel: '交通信号灯',
    codePrefix: 'TS',
    category: 'traffic',
    description: '洞口或车道控制红黄绿三色交通信号灯，支持红灯、黄灯、绿灯、全开与全灭切换。',
    modelAsset: 'traffic-signal',
    defaultLateral: -4.6,
    defaultHeight: 0.2,
    defaultHeading: 0,
    baseScale: 1,
    gizmoSize: [0.8, 0.9, 5.4],
    gizmoOffset: [0, 0, 2.7],
    capabilities: { signalState: true },
    defaultParams: { signalState: 'green' },
  },
  camera: {
    kind: 'camera',
    label: '监控摄像机',
    shortLabel: '摄像机',
    codePrefix: 'CAM',
    category: 'traffic',
    description: '侧墙高位固定/枪式视频事件检测摄像机。',
    modelAsset: 'camera',
    defaultLateral: -4.5,
    defaultHeight: 4.5,
    defaultHeading: 180,
    baseScale: 1,
    gizmoSize: [0.55, 1.1, 0.65],
    capabilities: { liveStream: true },
    defaultParams: { streamUrl: DEFAULT_CAMERA_STREAM_URL },
  },
  vehicle_detector: {
    kind: 'vehicle_detector',
    label: '微波车检器',
    shortLabel: '车检器',
    codePrefix: 'VD',
    category: 'traffic',
    description: '拱顶安装式车流量、车速与占有率雷达检测器。',
    modelAsset: 'vehicle-detector',
    defaultLateral: 0,
    defaultHeight: 7.2,
    defaultHeading: 0,
    baseScale: 1,
    gizmoSize: [0.45, 0.68, 0.95],
    gizmoOffset: [0, -0.08, 0.24],
  },

  // ── 三、通风与照明 ──────────────────────────────────────────────────────────
  basic_light: {
    kind: 'basic_light',
    label: '基本照明灯具',
    shortLabel: '基本照明',
    codePrefix: 'BL',
    category: 'ventilation',
    description: '洞内拱腰工业级 LED 基本照明灯具，支持亮度、照射范围与色温实时调节并照亮隧道壁面。',
    modelAsset: null,
    defaultLateral: -4.55,
    defaultHeight: 4.65,
    defaultHeading: 0,
    baseScale: 1,
    gizmoSize: [1.7, 0.58, 0.56],
    gizmoOffset: [0, 0, 0.14],
    capabilities: { powerToggle: true, lightingControl: true },
    defaultParams: { enabled: true, lightIntensity: 1.0, lightRange: 10, lightBeamAngle: 110, lightColor: '#f3f7ea' },
  },
  enhanced_light: {
    kind: 'enhanced_light',
    label: '加强/应急照明',
    shortLabel: '加强/应急照明',
    codePrefix: 'EL',
    category: 'ventilation',
    description: '洞口加强照明或洞内应急照明 LED 灯具，支持高亮度、色温切换与局部照度增强。',
    modelAsset: null,
    defaultLateral: -3.85,
    defaultHeight: 5.49,
    defaultHeading: 0,
    baseScale: 1,
    gizmoSize: [1.9, 0.65, 0.56],
    gizmoOffset: [0, 0, 0.12],
    capabilities: { powerToggle: true, lightingControl: true },
    defaultParams: { enabled: true, lightIntensity: 1.35, lightRange: 14, lightBeamAngle: 120, lightColor: '#ffe6b3' },
  },
  jet_fan: {
    kind: 'jet_fan',
    label: '射流风机',
    shortLabel: '射流风机',
    codePrefix: 'JF',
    category: 'ventilation',
    description: '拱顶悬吊式纵向通风射流风机，支持启停、转速调节及正反转控制。',
    modelAsset: 'fan',
    defaultLateral: -1.6,
    defaultHeight: 6.25,
    defaultHeading: 0,
    baseScale: 2,
    flipCeiling: true,
    gizmoSize: [3.8, 1.9, 1.9],
    gizmoOffset: [0, 0, 0.47],
    capabilities: { powerToggle: true, laneAligned: true, fanControl: true },
    defaultParams: { enabled: true, fanDirection: 'forward', fanSpeed: 1000 },
  },
  streetlight: {
    kind: 'streetlight',
    label: '洞口路灯',
    shortLabel: '洞口路灯',
    codePrefix: 'SL',
    category: 'ventilation',
    description: '洞口引道外侧高杆照明路灯，支持开关与亮度调节。',
    modelAsset: 'streetlight',
    defaultLateral: -5.4,
    defaultHeight: 0.2,
    defaultHeading: 0,
    baseScale: 1,
    gizmoSize: [0.8, 3.1, 8.2],
    gizmoOffset: [0, 0, 4.0],
    capabilities: { powerToggle: true, streetlightControl: true },
    defaultParams: { enabled: true, lightIntensity: 1.0 },
  },

  // ── 四、环境监测与供配电 ────────────────────────────────────────────────────
  covi: {
    kind: 'covi',
    label: 'CO/VI 检测器',
    shortLabel: 'CO/VI 检测',
    codePrefix: 'COVI',
    category: 'monitoring',
    description: '洞内一氧化碳浓度与能见度综合监测仪。',
    modelAsset: 'covi',
    defaultLateral: -5.26,
    defaultHeight: 2.0,
    defaultHeading: 180,
    baseScale: 1,
    gizmoSize: [0.8, 0.52, 0.74],
  },
  no2: {
    kind: 'no2',
    label: 'NO2 检测器',
    shortLabel: 'NO2 检测',
    codePrefix: 'NO2',
    category: 'monitoring',
    description: '二氧化氮气体浓度在线监测传感器。',
    modelAsset: 'no2',
    defaultLateral: -5.26,
    defaultHeight: 2.0,
    defaultHeading: 180,
    baseScale: 1,
    gizmoSize: [0.5, 0.52, 0.88],
  },
  wind_sensor: {
    kind: 'wind_sensor',
    label: '风速风向仪',
    shortLabel: '风速风向',
    codePrefix: 'WS',
    category: 'monitoring',
    description: '洞内纵向风速与风向超声波监测仪。',
    modelAsset: 'wind',
    defaultLateral: -5.26,
    defaultHeight: 3.2,
    defaultHeading: 180,
    baseScale: 1,
    gizmoSize: [0.6, 0.6, 0.55],
  },
  humidity_sensor: {
    kind: 'humidity_sensor',
    label: '温湿度传感器',
    shortLabel: '温湿度',
    codePrefix: 'TH',
    category: 'monitoring',
    description: '洞内环境温度与相对湿度采集模块。',
    modelAsset: 'humidity',
    defaultLateral: -5.26,
    defaultHeight: 2.0,
    defaultHeading: 180,
    baseScale: 1,
    gizmoSize: [0.42, 0.54, 0.84],
  },
  fbg_sensor: {
    kind: 'fbg_sensor',
    label: '光纤感温模块',
    shortLabel: '光纤感温',
    codePrefix: 'FBG',
    category: 'monitoring',
    description: '分布式光纤光栅火灾感温接线盒。',
    modelAsset: 'fbg',
    defaultLateral: -5.26,
    defaultHeight: 3.5,
    defaultHeading: 180,
    baseScale: 1,
    gizmoSize: [0.55, 0.52, 0.74],
  },
  plc: {
    kind: 'plc',
    label: '区域控制器 PLC',
    shortLabel: '区域 PLC',
    codePrefix: 'PLC',
    category: 'monitoring',
    description: '洞壁机电联动控制柜（PLC 分站）。',
    modelAsset: 'plc',
    defaultLateral: -5.26,
    defaultHeight: 1.15,
    defaultHeading: 180,
    baseScale: 1,
    gizmoSize: [0.85, 0.52, 1.52],
  },
  distribution_box: {
    kind: 'distribution_box',
    label: '配电箱',
    shortLabel: '配电箱',
    codePrefix: 'DB',
    category: 'monitoring',
    description: '洞内照明与机电设备就地配电箱。',
    modelAsset: 'distribution',
    defaultLateral: -5.26,
    defaultHeight: 1.2,
    defaultHeading: 180,
    baseScale: 1,
    gizmoSize: [1.02, 0.52, 1.72],
  },
}

export const DEVICE_CATALOG_LIST: readonly DeviceCatalogEntry[] = Object.values(DEVICE_CATALOG)

/** 判断设备是否具备可交互的运行态控制能力（场景编辑器与实景预览共用） */
export function hasDeviceRuntimeControls(kind: DeviceKind): boolean {
  const caps = DEVICE_CATALOG[kind]?.capabilities
  if (!caps) return false
  return Boolean(
    caps.vmsText ||
      caps.laneState ||
      caps.signalState ||
      caps.shutterToggle ||
      caps.escapeDirection ||
      caps.powerToggle ||
      caps.streetlightControl ||
      caps.fanControl ||
      caps.lightingControl,
  )
}

/** 判断设备在编辑器属性面板中是否应展示专属参数区（包含编辑期车道对齐工具） */
export function hasDeviceInspectorControls(kind: DeviceKind): boolean {
  const caps = DEVICE_CATALOG[kind]?.capabilities
  if (!caps) return false
  return hasDeviceRuntimeControls(kind) || Boolean(caps.laneAligned || caps.liveStream)
}

function createDeviceId(prefix: string): string {
  const random = Math.random().toString(36).slice(2, 6)
  return `dev-${prefix.toLowerCase()}-${Date.now().toString(36)}-${random}`
}

/** 创建单个默认机电设备实例 */
export function createDefaultDevice(
  kind: DeviceKind,
  tunnel: TunnelBodyConfig,
  existingDevices: readonly TunnelDeviceItem[],
  overrides?: Partial<TunnelDeviceItem>,
): TunnelDeviceItem {
  const spec = DEVICE_CATALOG[kind]
  const sameKindCount = existingDevices.filter(d => d.kind === kind).length
  const serial = sameKindCount + 1
  const horizontalLength = Math.max(
    120,
    computeAlignmentMetrics(tunnel.startPoint, tunnel.endPoint, tunnel.controlPoints).horizontalLength,
  )

  const defaultBoreId = overrides?.boreId ?? tunnel.bores[0]?.id ?? 'bore-up'
  const isPortalDevice = kind === 'streetlight' || kind === 'fire_pump' || kind === 'water_tank'
  const defaultStation = isPortalDevice
    ? -40 - sameKindCount * 18
    : Math.min(Math.round(horizontalLength - 20), 40 + sameKindCount * 50)

  return {
    id: createDeviceId(spec.codePrefix),
    kind,
    name: `${spec.label} #${serial}`,
    code: `${spec.codePrefix}-${String(serial).padStart(3, '0')}`,
    visible: true,
    boreId: defaultBoreId,
    station: defaultStation,
    lateralOffset: spec.defaultLateral,
    heightOffset: spec.defaultHeight,
    heading: spec.defaultHeading,
    scale: 1,
    params: spec.defaultParams ? { ...spec.defaultParams } : undefined,
    ...overrides,
  }
}

/** 按起止桩号与间隔批量生成同类设备（如每 100 m 沿上行洞布设一台摄像机） */
export function createBatchDevices(
  kind: DeviceKind,
  tunnel: TunnelBodyConfig,
  existingDevices: readonly TunnelDeviceItem[],
  options: {
    boreId: string
    startStation: number
    endStation: number
    spacing: number
    lateralOffset?: number
    heightOffset?: number
    heading?: number
    scale?: number
    params?: DeviceRuntimeParams
  },
): TunnelDeviceItem[] {
  const step = Math.max(5, Math.abs(options.spacing))
  const from = Math.min(options.startStation, options.endStation)
  const to = Math.max(options.startStation, options.endStation)
  const created: TunnelDeviceItem[] = []
  const pool = [...existingDevices]

  for (let s = from; s <= to && created.length < 40; s += step) {
    const item = createDefaultDevice(kind, tunnel, pool, {
      boreId: options.boreId,
      station: Math.round(s * 10) / 10,
      ...(options.lateralOffset !== undefined ? { lateralOffset: options.lateralOffset } : {}),
      ...(options.heightOffset !== undefined ? { heightOffset: options.heightOffset } : {}),
      ...(options.heading !== undefined ? { heading: options.heading } : {}),
      ...(options.scale !== undefined ? { scale: options.scale } : {}),
      ...(options.params ? { params: { ...options.params } } : {}),
    })
    created.push(item)
    pool.push(item)
  }

  return created
}
