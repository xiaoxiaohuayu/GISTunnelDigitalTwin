/**
 * 隧道编辑器图标注册表（Iconify 驱动）
 *
 * 所有图标在构建期由 unplugin-icons 从 @iconify-json/mdi 与 @iconify-json/lucide
 * 编译为内联 SVG 组件，运行时不发起任何网络请求，可离线部署。
 *
 * - UI 类图标统一使用 Lucide（1.8px 线性风格，与深色 CAD 界面一致）
 * - 设施 / 机电设备使用 Material Design Icons（更强的行业象形能力）
 *
 * 新增设施或设备时，只需在下方映射中补一条记录，左侧资源库、场景大纲、
 * 属性面板与详情头部会自动使用对应图标。
 */
import type { Component } from 'vue'
import type { FacilityCategory, FacilityType } from '../schema/tunnelSchema'
import type { DeviceCategory, DeviceKind } from '../devices/deviceSchema'

// ── UI / 操作图标（Lucide） ───────────────────────────────────────────────
import IconAlert from '~icons/lucide/triangle-alert'
import IconArrowLeft from '~icons/lucide/arrow-left'
import IconArrowLeftRight from '~icons/lucide/arrow-left-right'
import IconActivity from '~icons/lucide/activity'
import IconBox from '~icons/lucide/box'
import IconBrickWall from '~icons/lucide/brick-wall'
import IconCamera from '~icons/lucide/camera'
import IconCheck from '~icons/lucide/check'
import IconChevronDown from '~icons/lucide/chevron-down'
import IconChevronRight from '~icons/lucide/chevron-right'
import IconCloudFog from '~icons/lucide/cloud-fog'
import IconCloudRain from '~icons/lucide/cloud-rain'
import IconCopy from '~icons/lucide/copy'
import IconCpu from '~icons/lucide/cpu'
import IconCrosshair from '~icons/lucide/crosshair'
import IconDownload from '~icons/lucide/download'
import IconEye from '~icons/lucide/eye'
import IconEyeOff from '~icons/lucide/eye-off'
import IconGauge from '~icons/lucide/gauge'
import IconGlobe from '~icons/lucide/globe'
import IconInfo from '~icons/lucide/info'
import IconLayers from '~icons/lucide/layers'
import IconLightbulb from '~icons/lucide/lightbulb'
import IconMapPin from '~icons/lucide/map-pin'
import IconMaximize from '~icons/lucide/maximize-2'
import IconMinimize from '~icons/lucide/minimize-2'
import IconMoon from '~icons/lucide/moon'
import IconMountain from '~icons/lucide/mountain'
import IconNavigation from '~icons/lucide/navigation'
import IconPackage from '~icons/lucide/package'
import IconPause from '~icons/lucide/pause'
import IconPlay from '~icons/lucide/play'
import IconSnowflake from '~icons/lucide/snowflake'
import IconSun from '~icons/lucide/sun'
import IconSunset from '~icons/lucide/sunset'
import IconPanelLeft from '~icons/lucide/panel-left'
import IconPanelRight from '~icons/lucide/panel-right'
import IconPlus from '~icons/lucide/plus'
import IconRedo from '~icons/lucide/redo-2'
import IconReset from '~icons/lucide/rotate-ccw'
import IconRoadVariant from '~icons/mdi/road-variant'
import IconRuler from '~icons/lucide/ruler'
import IconSearch from '~icons/lucide/search'
import IconSettings from '~icons/lucide/settings-2'
import IconShield from '~icons/lucide/shield-check'
import IconSliders from '~icons/lucide/sliders-horizontal'
import IconSparkles from '~icons/lucide/sparkles'
import IconTrash from '~icons/lucide/trash-2'
import IconUndo from '~icons/lucide/undo-2'
import IconUpload from '~icons/lucide/upload'
import IconX from '~icons/lucide/x'
import IconZap from '~icons/lucide/zap'

// ── 设施图标（Material Design Icons） ─────────────────────────────────────
import IconCanopy from '~icons/mdi/home-roof'
import IconCar from '~icons/mdi/car'
import IconConnectingPassage from '~icons/mdi/transit-connection-variant'
import IconParking from '~icons/mdi/parking'
import IconPedestrian from '~icons/mdi/walk'
import IconPortalSign from '~icons/mdi/sign-direction'
import IconPortalTrafficSign from '~icons/mdi/sign-caution'
import IconTunnel from '~icons/mdi/tunnel-outline'

// ── 机电设备图标（Material Design Icons） ─────────────────────────────────
import IconAlarmLight from '~icons/mdi/alarm-light'
import IconBillboard from '~icons/mdi/billboard'
import IconCeilingLight from '~icons/mdi/ceiling-light'
import IconCctv from '~icons/mdi/cctv'
import IconDoorClosed from '~icons/mdi/door-closed'
import IconElectricSwitch from '~icons/mdi/electric-switch'
import IconExitRun from '~icons/mdi/exit-run'
import IconFan from '~icons/mdi/fan'
import IconFire from '~icons/mdi/fire'
import IconFireAlert from '~icons/mdi/fire-alert'
import IconFireExtinguisher from '~icons/mdi/fire-extinguisher'
import IconGarage from '~icons/mdi/garage'
import IconLaneIndicator from '~icons/mdi/arrow-up-bold-box-outline'
import IconLightbulbOn from '~icons/mdi/lightbulb-on'
import IconMemory from '~icons/mdi/memory'
import IconMolecule from '~icons/mdi/molecule'
import IconMoleculeCo2 from '~icons/mdi/molecule-co2'
import IconPhone from '~icons/mdi/phone'
import IconPostLamp from '~icons/mdi/post-lamp'
import IconPulse from '~icons/mdi/pulse'
import IconPump from '~icons/mdi/pump'
import IconRadar from '~icons/mdi/radar'
import IconSpeaker from '~icons/mdi/bullhorn'
import IconStorageTank from '~icons/mdi/storage-tank'
import IconTrafficLight from '~icons/mdi/traffic-light'
import IconWaterPercent from '~icons/mdi/water-percent'
import IconWeatherWindy from '~icons/mdi/weather-windy'
import IconSwapHorizontal from '~icons/mdi/swap-horizontal'
import IconDoorOpen from '~icons/mdi/door-open'

export const STUDIO_ICONS = {
  // 操作与导航
  undo: IconUndo,
  redo: IconRedo,
  upload: IconUpload,
  download: IconDownload,
  reset: IconReset,
  back: IconArrowLeft,
  'panel-left': IconPanelLeft,
  'panel-right': IconPanelRight,
  play: IconPlay,
  pause: IconPause,
  navigation: IconNavigation,
  search: IconSearch,
  x: IconX,
  plus: IconPlus,
  eye: IconEye,
  'eye-off': IconEyeOff,
  crosshair: IconCrosshair,
  trash: IconTrash,
  copy: IconCopy,
  swap: IconArrowLeftRight,
  'chevron-down': IconChevronDown,
  'chevron-right': IconChevronRight,
  alert: IconAlert,
  check: IconCheck,
  sliders: IconSliders,
  sparkles: IconSparkles,
  info: IconInfo,
  globe: IconGlobe,
  mountain: IconMountain,
  sun: IconSun,
  sunset: IconSunset,
  moon: IconMoon,
  'cloud-fog': IconCloudFog,
  'cloud-rain': IconCloudRain,
  snowflake: IconSnowflake,
  maximize: IconMaximize,
  minimize: IconMinimize,
  ruler: IconRuler,
  package: IconPackage,
  settings: IconSettings,
  'map-pin': IconMapPin,
  activity: IconActivity,
  zap: IconZap,
  lightbulb: IconLightbulb,
  shield: IconShield,
  gauge: IconGauge,
  camera: IconCamera,
  cube: IconBox,
  layers: IconLayers,
  cpu: IconCpu,
  tunnel: IconTunnel,
  wall: IconBrickWall,
  bore: IconRoadVariant,

  // 土建设施
  canopy: IconCanopy,
  'pedestrian-passage': IconPedestrian,
  'vehicle-passage': IconCar,
  'connecting-passage': IconConnectingPassage,
  'parking-bay': IconParking,
  'portal-sign': IconPortalSign,
  'portal-traffic-sign': IconPortalTrafficSign,
  'door-open': IconDoorOpen,
  'swap-horizontal': IconSwapHorizontal,

  // 机电设备
  fire: IconFire,
  'fire-cabinet': IconFireExtinguisher,
  'fire-pump': IconPump,
  'flame-detector': IconFireAlert,
  'manual-alarm': IconAlarmLight,
  'pedestrian-shutter': IconDoorClosed,
  'vehicle-shutter': IconGarage,
  'emergency-phone': IconPhone,
  speaker: IconSpeaker,
  'escape-sign': IconExitRun,
  'water-tank': IconStorageTank,
  'lane-indicator': IconLaneIndicator,
  vms: IconBillboard,
  'traffic-light': IconTrafficLight,
  cctv: IconCctv,
  'vehicle-detector': IconRadar,
  'basic-light': IconCeilingLight,
  'enhanced-light': IconLightbulbOn,
  'jet-fan': IconFan,
  streetlight: IconPostLamp,
  covi: IconMoleculeCo2,
  no2: IconMolecule,
  'wind-sensor': IconWeatherWindy,
  'humidity-sensor': IconWaterPercent,
  'fbg-sensor': IconPulse,
  plc: IconMemory,
  'distribution-box': IconElectricSwitch,
} as const satisfies Record<string, Component>

export type StudioIconName = keyof typeof STUDIO_ICONS

/** 土建设施类型 → 图标 */
export const FACILITY_TYPE_ICONS: Record<FacilityType, StudioIconName> = {
  rain_canopy: 'canopy',
  pedestrian_passage: 'pedestrian-passage',
  vehicle_passage: 'vehicle-passage',
  connecting_passage: 'connecting-passage',
  parking_bay: 'parking-bay',
  portal_sign: 'portal-sign',
  portal_traffic_sign: 'portal-traffic-sign',
}

/** 土建设施分类 → 图标 */
export const FACILITY_CATEGORY_ICONS: Record<FacilityCategory, StudioIconName> = {
  portal: 'door-open',
  passage: 'swap-horizontal',
  roadside: 'parking-bay',
  signage: 'portal-sign',
}

/** 机电设备类型 → 图标 */
export const DEVICE_KIND_ICONS: Record<DeviceKind, StudioIconName> = {
  pedestrian_shutter: 'pedestrian-shutter',
  vehicle_shutter: 'vehicle-shutter',
  fire_cabinet: 'fire-cabinet',
  manual_alarm: 'manual-alarm',
  flame_detector: 'flame-detector',
  emergency_phone: 'emergency-phone',
  speaker: 'speaker',
  escape_sign: 'escape-sign',
  fire_pump: 'fire-pump',
  water_tank: 'water-tank',
  lane_indicator: 'lane-indicator',
  vms: 'vms',
  traffic_signal: 'traffic-light',
  camera: 'cctv',
  vehicle_detector: 'vehicle-detector',
  basic_light: 'basic-light',
  enhanced_light: 'enhanced-light',
  jet_fan: 'jet-fan',
  streetlight: 'streetlight',
  covi: 'covi',
  no2: 'no2',
  wind_sensor: 'wind-sensor',
  humidity_sensor: 'humidity-sensor',
  fbg_sensor: 'fbg-sensor',
  plc: 'plc',
  distribution_box: 'distribution-box',
}

/** 机电设备专业分类 → 图标 */
export const DEVICE_CATEGORY_ICONS: Record<DeviceCategory, StudioIconName> = {
  fire_safety: 'fire',
  traffic: 'traffic-light',
  ventilation: 'jet-fan',
  monitoring: 'gauge',
}

export function facilityIconName(type: FacilityType): StudioIconName {
  return FACILITY_TYPE_ICONS[type] ?? 'layers'
}

export function deviceIconName(kind: DeviceKind): StudioIconName {
  return DEVICE_KIND_ICONS[kind] ?? 'cpu'
}

export function facilityCategoryIconName(category: FacilityCategory): StudioIconName {
  return FACILITY_CATEGORY_ICONS[category] ?? 'layers'
}

export function deviceCategoryIconName(category: DeviceCategory): StudioIconName {
  return DEVICE_CATEGORY_ICONS[category] ?? 'cpu'
}
