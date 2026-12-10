/**
 * 隧道数字孪生场景编辑器 —— 可扩展领域数据模型（Schema v1）
 *
 * 设计原则：
 * 1. 数据与渲染解耦：所有配置均为可序列化纯 JSON，方便与后端接口或本地存储对接。
 * 2. 面向拓展：
 *    - 洞筒使用数组建模，天然支持单洞、双洞乃至未来的连拱/多洞结构；
 *    - 设施采用可辨识联合类型（Discriminated Union）+ 注册表模式，新增设施/机电设备无需改动核心框架；
 *    - 顶层及设施节点均预留 `extensions` 扩展槽，用于后续挂接物联网遥测、照明控制、应急预案等模块。
 */

import type { TunnelDeviceItem } from '../devices/deviceSchema'

export type { TunnelDeviceItem }
export const STUDIO_SCHEMA_VERSION = '1.0' as const

/** 地理经纬度高程点（WGS84） */
export interface GeoPoint {
  /** 经度（度，-180 ~ 180） */
  longitude: number
  /** 纬度（度，-85 ~ 85） */
  latitude: number
  /** 高程（米，相对于椭球面/海平面） */
  elevation: number
}

/** 隧道中线中间控制点（按起点 -> 终点顺序排列，驱动弯曲中线样条插值） */
export interface CenterlineControlPoint extends GeoPoint {
  /** 稳定唯一标识 */
  id: string
  /** 可选备注名称（例如：缓和弯道顶点） */
  label?: string
}

/** 洞筒行车方向：上行、下行或双向 */
export type BoreDirection = 'upbound' | 'downbound' | 'bidirectional'

/** 隧道洞口拱形门头结构形式 */
export type PortalArchStyle = 'bamboo_cut' | 'end_wall' | 'wing_wall' | 'canopy_arch'

/** 洞口拱形门头名称渲染模式：文字绘制或图片贴图 */
export type PortalTitleMode = 'text' | 'image'

/** 洞口端墙写实贴图预设 */
export type PortalFacadeTexture = 'default' | 'stone_masonry' | 'weathered_concrete'

/** 隧道洞口拱形结构配置 */
export interface PortalArchConfig {
  /** 洞口建筑形式 */
  style: PortalArchStyle
  /** 拱门混凝土主色 */
  archColor: string
  /** 门头字牌文字颜色 */
  textColor: string
  /** 拱门纵深厚度（米） */
  depth: number
  /** 门头高度附加量（米） */
  headwallHeight: number
  /** 起始端洞口自定义名称（留空则使用隧道主名称） */
  startPortalTitle: string
  /** 结束端洞口自定义名称（留空则使用隧道主名称） */
  endPortalTitle: string
  /** 门头名称显示方式（默认 text，可选 image 图片贴图） */
  titleMode?: PortalTitleMode
  /** 门头统一图片贴图地址（支持内置相对路径或上传的 Data URL） */
  titleImageUrl?: string
  /** 门头图片贴图宽度（米，默认 5.4） */
  titleImageWidth?: number
  /** 门头图片贴图高度（米，默认 1.05） */
  titleImageHeight?: number
  /** 洞门端墙表面写实贴图风格（默认 default 素混凝土） */
  facadeTexture?: PortalFacadeTexture
}

/** 单个隧道洞筒配置 */
export interface TunnelBoreConfig {
  id: string
  /** 洞筒显示名称（例如：上行洞、下行洞） */
  name: string
  /** 行车方向（上下行可自由更改） */
  direction: BoreDirection
  /** 洞内车道数（1 ~ 6） */
  laneCount: number
  /** 单车道宽度（米，默认 3.75） */
  laneWidth: number
  /** 相对隧道中轴线的横向偏移（米，左负右正） */
  lateralOffset: number
  /** 起始桩号（米，例如 10000 表示 K10+000） */
  startChainage: number
  /** 起点洞口门头自定义文字（留空则跟随隧道主名称） */
  startPortalName?: string
  /** 终点洞口门头自定义文字（留空则跟随隧道主名称） */
  endPortalName?: string
  /** 起点洞口门头独立图片贴图（留空则跟随门头统一图片） */
  startPortalImageUrl?: string
  /** 终点洞口门头独立图片贴图（留空则跟随门头统一图片） */
  endPortalImageUrl?: string
  /** 是否启用渲染 */
  visible: boolean
}

/** 隧道纵断面高程计算模式：linear 为平纵分离（按起止高程恒定纵坡），custom 为各控制点自由高程 */
export type VerticalProfileMode = 'linear' | 'custom'

/** 隧道本体几何与线形配置 */
export interface TunnelBodyConfig {
  /** 隧道名称（同步显示在洞口拱形门头上） */
  name: string
  /** 隧道编号（可选，便于工程台账对接） */
  code: string
  /** 起始点经纬度与高程 */
  startPoint: GeoPoint
  /** 结束点经纬度与高程 */
  endPoint: GeoPoint
  /** 中线中间控制点列表（不含起终点；为空时退化为起终点直线） */
  controlPoints?: CenterlineControlPoint[]
  /** 纵断面高程模式（默认 linear：平纵分离，洞身保持恒定纵坡，不随中间弯道点起伏） */
  verticalProfileMode?: VerticalProfileMode
  /** 起点洞口外引道长度（米，默认 240，范围 60 ~ 1000） */
  startApproachLength?: number
  /** 终点洞口外引道长度（米，默认 240，范围 60 ~ 1000） */
  endApproachLength?: number
  /** 洞口拱形结构配置 */
  portalArch: PortalArchConfig
  /** 隧道洞筒列表（支持单洞、双洞及后续多洞拓展） */
  bores: TunnelBoreConfig[]
}

/** 隧道墙体衬砌材质预设 */
export type WallMaterialPreset = 'concrete' | 'fireproof_paint' | 'ceramic_tile' | 'dark_antiglare'

/** 隧道墙体与断面配置 */
export interface TunnelWallConfig {
  /** 墙体是否可见（关闭便于透视内部设施） */
  visible: boolean
  /** 墙体不透明度（0.15 ~ 1.0，支持半透明剖视） */
  opacity: number
  /** 衬砌材质预设 */
  materialPreset: WallMaterialPreset
  /** 侧墙主色 */
  wallColor: string
  /** 拱顶颜色 */
  archColor: string
  /** 墙裙/防火装饰板高度（米） */
  wainscotHeight: number
  /** 墙裙颜色 */
  wainscotColor: string
  /** 起拱线高度（米） */
  springLineHeight: number
  /** 拱顶净高（米） */
  archCrownHeight: number
  /** 两侧检修道宽度（米） */
  sidewalkWidth: number
  /** 检修道高度（米） */
  sidewalkHeight: number
  /** 衬砌环缝/分段间距（米） */
  jointSpacing: number
}

/** 隧道设施类型枚举（后续可扩展更多机电或土建设施） */
export type FacilityType =
  | 'rain_canopy'
  | 'pedestrian_passage'
  | 'vehicle_passage'
  | 'connecting_passage'
  | 'parking_bay'
  | 'portal_sign'
  | 'portal_traffic_sign'

/** 设施分类 */
export type FacilityCategory = 'portal' | 'passage' | 'roadside' | 'signage'

/** 洞口端枚举 */
export type PortalEnd = 'start' | 'end'

/** 所有设施共享的基础字段 */
export interface BaseFacilityItem {
  id: string
  type: FacilityType
  name: string
  visible: boolean
  /** 相对默认基准的横向偏移（Y 轴，米，支持 3D 视口自由拖拽） */
  lateralOffset?: number
  /** 相对默认基准的高度偏移（Z 轴，米，支持 3D 视口自由拖拽） */
  heightOffset?: number
  /** 水平朝向角（度，仅支持独立旋转的设施使用） */
  heading?: number
  /** 预留扩展字段（例如台账编码、遥测绑定、施工批次） */
  extensions?: Record<string, unknown>
}

/** 1. 防雨棚 */
export interface RainCanopyFacility extends BaseFacilityItem {
  type: 'rain_canopy'
  boreId: string
  portalEnd: PortalEnd
  /** 距洞口端面的外延起始距离（米，正值向洞外延伸） */
  offsetFromPortal: number
  /** 防雨棚总长度（米） */
  length: number
  /** 拱肋/钢架间距（米） */
  ribSpacing: number
  /** 顶棚颜色 */
  roofColor: string
  /** 顶棚不透明度（0.2 ~ 0.95） */
  roofOpacity: number
  /** 钢架颜色 */
  frameColor: string
}

/** 2. 人行横洞 */
export interface PedestrianPassageFacility extends BaseFacilityItem {
  type: 'pedestrian_passage'
  /** 沿隧道轴线距离起点的位置（米） */
  station: number
  /** 横洞长度（米，留空则自动匹配双洞内壁净距） */
  length?: number
  /** 净宽（米，常规 2.0 ~ 2.5m） */
  width: number
  /** 净高（米，常规 2.5 ~ 3.0m） */
  height: number
  /** 预留：早期字段，防火门已改为独立设备 */
  hasFireDoor?: boolean
  /** 通道墙体颜色 */
  wallColor: string
}

/** 3. 车行横洞 */
export interface VehiclePassageFacility extends BaseFacilityItem {
  type: 'vehicle_passage'
  /** 沿隧道轴线距离起点的位置（米） */
  station: number
  /** 横洞长度（米，留空则自动匹配双洞内壁净距） */
  length?: number
  /** 净宽（米，常规 4.5m） */
  width: number
  /** 净高（米，常规 5.0m） */
  height: number
  /** 与主洞夹角（度，60° 斜交或 90° 正交） */
  skewAngle: number
  /** 预留：早期字段，防火卷帘门已改为独立设备 */
  hasRollerDoor?: boolean
  /** 通道墙体颜色 */
  wallColor: string
}

/** 4. 联络通道（支持洞口外转换通道与洞内联络通道） */
export interface ConnectingPassageFacility extends BaseFacilityItem {
  type: 'connecting_passage'
  /** 布设位置：洞口外中央开口 / 洞内联络 */
  placement: 'portal_outside' | 'interior'
  /** 当 placement 为 portal_outside 时，指定所在洞口端 */
  portalEnd: PortalEnd
  /** 沿隧道轴线位置（洞内为距起点米数；洞口外为距洞口外延米数） */
  station: number
  /** 通道纵向开口长度（米） */
  length: number
  /** 通道宽度（米） */
  width: number
  /** 通道净高（仅洞内联络通道生效，米） */
  height: number
  /** 是否绘制导流/边缘标线 */
  showMarkings: boolean
}

/** 5. 停车带（紧急停车带） */
export interface ParkingBayFacility extends BaseFacilityItem {
  type: 'parking_bay'
  boreId: string
  /** 停车带中心距起点位置（米） */
  station: number
  /** 有效停车段长度（米，常规 30 ~ 40m） */
  length: number
  /** 两端渐变过渡段长度（米，常规 10 ~ 15m） */
  taperLength: number
  /** 相对行车道外侧的加宽宽度（米，常规 3.5m） */
  extraWidth: number
  /** 布设侧（按洞筒行车方向右侧或左侧） */
  side: 'right' | 'left'
  /** 是否显示停车带 P 标志与地面标线 */
  showSignage: boolean
}

/** 6. 入口标牌（隧道名牌/概况牌） */
export interface PortalSignFacility extends BaseFacilityItem {
  type: 'portal_sign'
  boreId: string
  portalEnd: PortalEnd
  /** 距洞口外侧距离（米） */
  offsetFromPortal: number
  /** 支撑结构形式：悬臂式 / 门架式 */
  mountType: 'cantilever' | 'gantry'
  /** 标牌主标题（留空自动读取隧道名称） */
  title: string
  /** 英文副标题 */
  subtitle: string
  /** 长度标注（留空自动读取计算后的隧道长度） */
  lengthText: string
  /** 底部安全提示语 */
  notice: string
  /** 牌面主背景色（默认高速绿 #007d65） */
  backgroundColor: string
}

/** 单个交通标志牌内容 */
export interface TrafficSignBadge {
  id: string
  /** 预设图标类型（支持上传自定义图片） */
  preset:
    | 'speed_limit'
    | 'no_lane_change'
    | 'height_limit'
    | 'turn_on_lights'
    | 'no_horn'
    | 'custom_text'
    | 'custom_image'
  /** 主显示值（如 80、4.5m 等） */
  value: string
  /** 辅助文字说明 */
  label: string
  /** 自定义上传图片的 Data URL（base64） */
  imageDataUrl?: string
}

/** 7. 洞口交通标志（门架/悬臂组合标志） */
export interface PortalTrafficSignFacility extends BaseFacilityItem {
  type: 'portal_traffic_sign'
  boreId: string
  portalEnd: PortalEnd
  /** 距洞口外侧距离（米） */
  offsetFromPortal: number
  /** 支撑结构形式 */
  mountType: 'cantilever' | 'gantry'
  /** 挂载的交通标志牌列表（支持自由增删） */
  signs: TrafficSignBadge[]
}

/** 隧道设施联合类型 */
export type TunnelFacilityItem =
  | RainCanopyFacility
  | PedestrianPassageFacility
  | VehiclePassageFacility
  | ConnectingPassageFacility
  | ParkingBayFacility
  | PortalSignFacility
  | PortalTrafficSignFacility

/** 单座隧道完整数据单元（用于隧道群中的每一座独立隧道） */
export interface TunnelUnitDocument {
  id: string
  tunnel: TunnelBodyConfig
  wall: TunnelWallConfig
  facilities: TunnelFacilityItem[]
  devices?: TunnelDeviceItem[]
}

/** 相邻两座隧道之间连接段的结构形态 */
export type ConnectorStructureType =
  | 'open_road' // 露天高速路基（沥青路面 + 护栏 + 虚线车道线）
  | 'bridge'    // 桥梁连接段（桥面 + 混凝土防撞护栏 + 桥墩）
  | 'shed'      // 明洞 / 棚洞（半封闭采光顶棚 + 钢拱肋；0m 紧邻时自动形成连拱过渡）

/** 连接段在业务台账中的归属方式 */
export type ConnectorOwnership =
  | 'none'        // 不属于任何隧道（仅做道路/桥梁连接展示）
  | 'prev_tunnel' // 归属前一座隧道（如 A 隧道出口管辖段）
  | 'next_tunnel' // 归属后一座隧道（如 B 隧道进口管辖段）
  | 'group'       // 归属隧道群公共管辖段

/** 相邻隧道之间的连接段配置（描述 A -> B 或 B -> C 之间的 0m / 400m / 800m 等间隔段） */
export interface TunnelConnectorConfig {
  id: string
  name: string
  /** 前一座隧道 ID */
  fromTunnelId: string
  /** 后一座隧道 ID */
  toTunnelId: string
  /** 设定的参考间隔距离（米，0 表示紧邻直连） */
  gapMeters: number
  /** 连接段物理结构形态 */
  structureType: ConnectorStructureType
  /** 业务归属（决定是否计入隧道管辖与台账） */
  ownership: ConnectorOwnership
  /** 是否在 3D 视口中显示 */
  visible: boolean
  /** 连接段弯曲中线控制点（为空时自动按前后隧道洞门切线生成光滑曲线） */
  controlPoints?: CenterlineControlPoint[]
  /** 布设在该连接段道路上的设施列表（如中央联络通道、路侧紧急停车带等） */
  facilities?: TunnelFacilityItem[]
  /** 布设在该连接段道路上的机电设备列表（如路灯、情报板、信号灯、摄像头等） */
  devices?: TunnelDeviceItem[]
}

/** 隧道群配置容器（包含按路线顺序排列的多座隧道与相邻连接段） */
export interface TunnelGroupConfig {
  /** 隧道群名称（例如：青山隧道群） */
  name: string
  /** 当前正在编辑/聚焦的隧道 ID */
  activeTunnelId: string
  /** 隧道列表（按 A -> D 行车/里程顺序排列） */
  tunnels: TunnelUnitDocument[]
  /** 相邻隧道连接段列表（与相邻隧道一一对应） */
  connectors: TunnelConnectorConfig[]
}

/** 完整的隧道数字孪生场景配置文档 */
export interface TunnelSceneDocument {
  schemaVersion: typeof STUDIO_SCHEMA_VERSION
  id: string
  updatedAt: string
  tunnel: TunnelBodyConfig
  wall: TunnelWallConfig
  facilities: TunnelFacilityItem[]
  /** 隧道机电设备列表（按插件目录独立建模，向后兼容旧存档） */
  devices?: TunnelDeviceItem[]
  /** 隧道群多隧道容器（存在时表示隧道群项目；顶层 tunnel/wall/facilities/devices 与当前激活隧道实时同步） */
  group?: TunnelGroupConfig
  /** 顶层扩展字段：预留给传感器遥测绑定、视角书签、环境光影等模块 */
  extensions: Record<string, unknown>
}
