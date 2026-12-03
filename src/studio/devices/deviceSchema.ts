/**
 * 隧道机电设备领域数据模型（独立于土建设施，面向插件化扩展）
 *
 * 设计原则：
 * 1. 所有设备共享统一的空间定位字段（boreId / station / lateralOffset / heightOffset / heading / scale），
 *    从而天然支持 3D 点击选中、三轴拖拽移动、批量按间距布设与 JSON 序列化；
 * 2. 少量设备的动态交互参数收敛在可选字段 `params` 中，避免为几十种设备写几十个重复接口。
 */

/** 机电设备专业分类 */
export type DeviceCategory = 'traffic' | 'fire_safety' | 'ventilation' | 'monitoring'

/** 机电设备类型标识（与 deviceCatalog.ts 一一对应） */
export type DeviceKind =
  // 交通诱导与监控
  | 'lane_indicator'
  | 'vms'
  | 'traffic_signal'
  | 'camera'
  | 'vehicle_detector'
  // 消防与应急
  | 'pedestrian_shutter'
  | 'vehicle_shutter'
  | 'fire_cabinet'
  | 'manual_alarm'
  | 'flame_detector'
  | 'emergency_phone'
  | 'speaker'
  | 'escape_sign'
  | 'fire_pump'
  | 'water_tank'
  // 通风与照明
  | 'basic_light'
  | 'enhanced_light'
  | 'jet_fan'
  | 'streetlight'
  // 环境监测与供配电
  | 'covi'
  | 'no2'
  | 'wind_sensor'
  | 'humidity_sensor'
  | 'fbg_sensor'
  | 'plc'
  | 'distribution_box'

/** 车道指示器显示状态 */
export type LaneIndicatorState = 'open' | 'closed' | 'left' | 'right'

/** 疏散指示牌指向方向 */
export type EscapeSignDirection = 'center' | 'left' | 'right'

/** 交通信号灯显示状态 */
export type TrafficSignalState = 'red' | 'yellow' | 'green' | 'all_on' | 'all_off'

/** 情报板字体家族 */
export type VmsFontFamily = 'sans' | 'serif' | 'kai'

/** 情报板水平排版 */
export type VmsHorizontalAlign = 'left' | 'center' | 'right'

/** 情报板垂直排版 */
export type VmsVerticalAlign = 'top' | 'middle' | 'bottom'

/** 情报板文字滚动方式 */
export type VmsScrollMode = 'none' | 'left' | 'right' | 'up' | 'down'

/** 射流风机旋转方向 */
export type JetFanDirection = 'forward' | 'reverse'

/** 设备专属交互参数（按设备能力按需使用） */
export interface DeviceRuntimeParams {
  /** 情报板显示文字 */
  vmsText?: string
  /** 情报板文字颜色 */
  vmsColor?: string
  /** 情报板 LED 屏开关（默认 true） */
  vmsEnabled?: boolean
  /** 情报板 LED 点阵灯光效果（默认 false） */
  vmsDots?: boolean
  /** 情报板宽度（米，默认 6.6） */
  vmsWidth?: number
  /** 情报板高度（米，默认 0.88） */
  vmsHeight?: number
  /** 情报板字号（px，默认 56） */
  vmsFontSize?: number
  /** 情报板字体：黑体 / 宋体 / 楷体 */
  vmsFont?: VmsFontFamily
  /** 情报板水平对齐 */
  vmsAlign?: VmsHorizontalAlign
  /** 情报板垂直对齐 */
  vmsVertical?: VmsVerticalAlign
  /** 情报板滚动方式 */
  vmsScroll?: VmsScrollMode
  /** 情报板滚动速度（px/s，默认 60） */
  vmsSpeed?: number
  /** 车道指示器状态：绿箭通行 / 红叉禁行 / 左转 / 右转 */
  laneState?: LaneIndicatorState
  /** 防火门 / 防火卷帘门是否开启（兼容旧字段，优先使用 shutterOpenRatio） */
  shutterOpen?: boolean
  /** 防火门 / 防火卷帘门开合度百分比（0 = 全关，100 = 全开，支持 30%、40% 等任意开度） */
  shutterOpenRatio?: number
  /** 疏散指示牌箭头方向 */
  escapeDirection?: EscapeSignDirection
  /** 交通信号灯状态（红灯 / 黄灯 / 绿灯 / 全开 / 全灭） */
  signalState?: TrafficSignalState
  /** 射流风机 / 照明 / 路灯等设备启停状态 */
  enabled?: boolean
  /** 射流风机旋转方向（正转 / 反转，默认 forward） */
  fanDirection?: JetFanDirection
  /** 射流风机转速（RPM，300 ~ 1800，默认 1000） */
  fanSpeed?: number
  /** 照明灯具 / 路灯光照强度/亮度倍率（0.0 ~ 2.0，默认 1.0） */
  lightIntensity?: number
  /** 照明灯具沿隧道照射范围（米，4 ~ 30，默认 10 / 14） */
  lightRange?: number
  /** 照明灯具光束照射角度（度，45 ~ 150，默认 110 / 120） */
  lightBeamAngle?: number
  /** 照明灯具色温/光色（CSS 十六进制颜色） */
  lightColor?: string
  /** 监控摄像机 HLS 直播流地址（.m3u8） */
  streamUrl?: string
}

/** 单个隧道机电设备实例（纯 JSON 可序列化） */
export interface TunnelDeviceItem {
  id: string
  /** 设备类型 */
  kind: DeviceKind
  /** 设备显示名称（如：射流风机 #1） */
  name: string
  /** 工程台账编号（如：JF-001） */
  code: string
  /** 是否在 3D 视口中显示 */
  visible: boolean
  /** 所属洞筒 ID */
  boreId: string
  /** 沿隧道轴线位置（距起点米数，负值表示起点洞外，大于洞长表示终点洞外） */
  station: number
  /** 相对所属洞筒中心线的横向位置（Y 轴，米，左负右正） */
  lateralOffset: number
  /** 相对路面基准的安装高度（Z 轴，米） */
  heightOffset: number
  /** 水平朝向角 Yaw（度，0 表示沿隧道正向） */
  heading: number
  /** 俯仰角 Pitch（度，默认 0） */
  pitch?: number
  /** 横滚角 Roll（度，默认 0） */
  roll?: number
  /** 整体模型缩放比例（默认 1） */
  scale: number
  /** 设备专属交互参数 */
  params?: DeviceRuntimeParams
  /** 预留扩展槽（物联网点位 ID、告警阈值、维保台账等） */
  extensions?: Record<string, unknown>
}
