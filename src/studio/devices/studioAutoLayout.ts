/**
 * 隧道设施与机电设备一键智能布设引擎（独立纯函数模块，零渲染耦合）
 *
 * 坐标系与洞口基准（与 studioTunnelInterior.ts / studioFacilityLayout.ts 严格一致）：
 * - 隧道衬砌与拱形洞门端面位于 `station = -PORTAL_EXTENSION (-60m)`（起点洞口）与 `length + 60m`（终点洞口）；
 * - 洞筒中心在局部坐标系中位于 `-bore.lateralOffset`：
 *   - `innerSide`（横洞开孔与防火门所在侧）：`bore.lateralOffset <= mid ? -1 : 1`；
 *   - `outerSide`（紧急停车带与常规侧壁设备所在侧）：`-innerSide`。
 */
import type {
  ConnectingPassageFacility,
  ParkingBayFacility,
  PedestrianPassageFacility,
  PortalSignFacility,
  PortalTrafficSignFacility,
  RainCanopyFacility,
  TunnelBodyConfig,
  TunnelBoreConfig,
  TunnelFacilityItem,
  VehiclePassageFacility,
} from '../schema/tunnelSchema'
import { PORTAL_EXTENSION } from '../../engines/tunnelDetails'
import { computeAlignmentMetrics, resolveApproachLengths } from '../geometry/alignmentMath'
import { createDefaultDevice } from './deviceCatalog'
import { computeLaneCenters } from './devicePlacement'
import type { DeviceKind, EscapeSignDirection, TunnelDeviceItem } from './deviceSchema'

/**
 * 计算某洞筒指向对向洞筒的内侧方向（与 studioFacilityLayout.ts 的 studioBoreInnerSide 完全一致）：
 * - bore.lateralOffset <= mid 时洞筒在 +Y 侧，内侧指向 -1，外侧指向 +1；
 * - 反之内侧指向 +1，外侧指向 -1。
 */
function resolveBoreInnerSide(bores: readonly TunnelBoreConfig[], bore: TunnelBoreConfig): -1 | 1 {
  if (bores.length <= 1) return 1
  const sorted = [...bores].sort((a, b) => a.lateralOffset - b.lateralOffset)
  const mid = (sorted[0]!.lateralOffset + sorted[sorted.length - 1]!.lateralOffset) / 2
  return bore.lateralOffset <= mid ? -1 : 1
}

/** 计算指定桩号处某洞筒指定侧（side = -1 或 +1）因紧急停车带产生的平滑加宽量（米） */
function layByExtraWidthAt(
  station: number,
  bore: TunnelBoreConfig,
  outer: -1 | 1,
  side: -1 | 1,
  facilities: readonly TunnelFacilityItem[],
): number {
  const travelSign = bore.direction === 'downbound' ? -1 : 1
  let maxExtra = 0
  for (const f of facilities) {
    if (!f.visible || f.type !== 'parking_bay' || f.boreId !== bore.id) continue
    const desiredLateralSign = (f.side === 'right' ? 1 : -1) * travelSign
    const sideSign: 1 | -1 = desiredLateralSign === outer ? 1 : -1
    const baySide = sideSign === 1 ? outer : -outer
    if (baySide !== side) continue

    const halfFlat = Math.max(5, f.length / 2)
    const taper = Math.max(4, f.taperLength)
    const start = f.station - halfFlat - taper
    const end = f.station + halfFlat + taper
    if (station <= start || station >= end) continue
    const ramp = Math.min((station - start) / taper, (end - station) / taper, 1)
    const t = Math.max(0, ramp)
    const smooth = f.extraWidth * t * t * (3 - 2 * t)
    if (smooth > maxExtra) maxExtra = smooth
  }
  return Math.round(maxExtra * 100) / 100
}

/** 计算指定桩号处疏散指示牌应指向最近人行横洞的方向 */
function resolveEscapeDirection(
  station: number,
  outer: -1 | 1,
  pedStations: readonly number[],
  tunnelLength: number,
): EscapeSignDirection {
  if (pedStations.length === 0) {
    return station < tunnelLength / 2 ? (outer === -1 ? 'left' : 'right') : outer === -1 ? 'right' : 'left'
  }
  let nearest = pedStations[0]!
  let minDist = Math.abs(station - nearest)
  for (const p of pedStations) {
    const d = Math.abs(station - p)
    if (d < minDist) {
      minDist = d
      nearest = p
    }
  }
  if (minDist < 12) return 'center'
  const forward = nearest > station
  return forward ? (outer === -1 ? 'right' : 'left') : outer === -1 ? 'left' : 'right'
}

/**
 * 1. 按当前隧道实际长度、洞筒与引道参数生成标准土建设施
 */
export function generateStandardFacilitiesForTunnel(tunnel: TunnelBodyConfig): TunnelFacilityItem[] {
  const length = Math.max(80, Math.round(computeAlignmentMetrics(tunnel.startPoint, tunnel.endPoint, tunnel.controlPoints).horizontalLength))
  const visibleBores = tunnel.bores.filter(b => b.visible)
  const bores = visibleBores.length > 0 ? visibleBores : tunnel.bores
  const facilities: TunnelFacilityItem[] = []
  const { start: startApproach } = resolveApproachLengths(tunnel)

  // 1) 各洞筒起终点洞口防雨棚
  for (const bore of bores) {
    for (const portalEnd of ['start', 'end'] as const) {
      const canopy: RainCanopyFacility = {
        id: `auto-canopy-${portalEnd}-${bore.id}`,
        type: 'rain_canopy',
        name: `${portalEnd === 'start' ? '起点' : '终点'}防雨棚（${bore.name}）`,
        visible: true,
        boreId: bore.id,
        portalEnd,
        offsetFromPortal: 1,
        length: 21,
        ribSpacing: 7,
        roofColor: '#b8cedb',
        roofOpacity: 0.45,
        frameColor: '#7c929f',
      }
      facilities.push(canopy)
    }
  }

  // 2) 各洞筒入口端洞口名牌与交通标志门架
  for (const bore of bores) {
    const portalEnd = bore.direction === 'downbound' ? 'end' : 'start'
    const sign: PortalSignFacility = {
      id: `auto-portal-sign-${bore.id}`,
      type: 'portal_sign',
      name: `${bore.name}入口标牌`,
      visible: true,
      boreId: bore.id,
      portalEnd,
      offsetFromPortal: 35,
      mountType: 'cantilever',
      title: '',
      subtitle: `${tunnel.code || 'TUNNEL'}`,
      lengthText: '',
      notice: '请开灯减速行驶',
      backgroundColor: '#007d65',
    }
    const trafficSign: PortalTrafficSignFacility = {
      id: `auto-traffic-sign-${bore.id}`,
      type: 'portal_traffic_sign',
      name: `${bore.name}洞口交通标志`,
      visible: true,
      boreId: bore.id,
      portalEnd,
      offsetFromPortal: 36,
      mountType: 'gantry',
      signs: [
        { id: `ts-nlc-${bore.id}`, preset: 'no_lane_change', value: '', label: '禁止变道' },
        { id: `ts-spd-${bore.id}`, preset: 'speed_limit', value: '80', label: '限速 80' },
        { id: `ts-hgt-${bore.id}`, preset: 'height_limit', value: '4.5m', label: '限高 4.5m' },
      ],
    }
    facilities.push(sign, trafficSign)
  }

  // 3) 双洞及以上：沿隧道均匀交替布设人行横洞（至少 5 处）与车行横洞（至少 4 处），互不重叠
  if (bores.length >= 2 && length >= 300) {
    const vehCount = length >= 500 ? Math.max(4, Math.min(6, Math.floor(length / 500) + 2)) : 1
    const pedCount = Math.max(5, Math.min(8, Math.floor(length / 300) + 1))
    const totalSlots = vehCount + pedCount
    const margin = Math.min(100, Math.round(length * 0.08))
    const span = Math.max(80, length - margin * 2)

    // 均匀交替排布人行横洞与车行横洞（两端优先为人行横洞）
    let pedPlaced = 0
    let vehPlaced = 0
    for (let idx = 0; idx < totalSlots; idx++) {
      const ratio = totalSlots === 1 ? 0.5 : idx / (totalSlots - 1)
      const station = Math.round(margin + span * ratio)
      const placeVeh =
        vehPlaced < vehCount &&
        (pedPlaced >= pedCount || (idx % 2 === 1 && vehPlaced / vehCount <= pedPlaced / pedCount))

      if (placeVeh) {
        vehPlaced += 1
        const veh: VehiclePassageFacility = {
          id: `auto-veh-passage-${vehPlaced}`,
          type: 'vehicle_passage',
          name: `车行横洞 #${vehPlaced}`,
          visible: true,
          station,
          width: 4.5,
          height: 5.0,
          skewAngle: 60,
          wallColor: '#cfd8e3',
        }
        facilities.push(veh)
      } else {
        pedPlaced += 1
        const ped: PedestrianPassageFacility = {
          id: `auto-ped-passage-${pedPlaced}`,
          type: 'pedestrian_passage',
          name: `人行横洞 #${pedPlaced}`,
          visible: true,
          station,
          width: 2.2,
          height: 2.8,
          wallColor: '#d5dde5',
        }
        facilities.push(ped)
      }
    }

    // 起点洞口外中央联络通道
    const conn: ConnectingPassageFacility = {
      id: 'auto-conn-portal-start',
      type: 'connecting_passage',
      name: '起点洞口联络通道',
      visible: true,
      placement: 'portal_outside',
      portalEnd: 'start',
      station: Math.min(80, Math.max(40, startApproach - PORTAL_EXTENSION - 40)),
      length: 24,
      width: 15,
      height: 3.4,
      showMarkings: true,
    }
    facilities.push(conn)
  }

  // 4) 紧急停车带（长度 >= 500m 时，每洞筒按约 750m 间隔在行车右侧外侧壁布设）
  if (length >= 500) {
    const bayCount = Math.max(1, Math.min(4, Math.floor(length / 750)))
    for (const bore of bores) {
      for (let i = 1; i <= bayCount; i++) {
        const s = Math.round((length * i) / (bayCount + 1))
        const bay: ParkingBayFacility = {
          id: `auto-parking-bay-${bore.id}-${i}`,
          type: 'parking_bay',
          name: `${bore.name}紧急停车带 #${i}`,
          visible: true,
          boreId: bore.id,
          station: s,
          length: 40,
          taperLength: 12,
          extraWidth: 3.0,
          side: 'right',
          showSignage: true,
        }
        facilities.push(bay)
      }
    }
  }

  return facilities
}

/**
 * 2. 按当前隧道实际几何参数、洞口基准（±PORTAL_EXTENSION）与横洞/停车带位置生成全套标准机电设备
 */
export function generateStandardDevicesForTunnel(
  tunnel: TunnelBodyConfig,
  facilities: readonly TunnelFacilityItem[],
): TunnelDeviceItem[] {
  const length = Math.max(80, Math.round(computeAlignmentMetrics(tunnel.startPoint, tunnel.endPoint, tunnel.controlPoints).horizontalLength))
  const { start: startApproach, end: endApproach } = resolveApproachLengths(tunnel)
  const visibleBores = tunnel.bores.filter(b => b.visible)
  const bores = visibleBores.length > 0 ? visibleBores : tunnel.bores

  // 真实拱形洞门起止位置：[-60, length + 60]
  const portalStart = -PORTAL_EXTENSION
  const portalEnd = length + PORTAL_EXTENSION

  const devices: TunnelDeviceItem[] = []
  const add = (kind: DeviceKind, overrides: Partial<TunnelDeviceItem>) => {
    const item = createDefaultDevice(kind, tunnel, devices, overrides)
    devices.push(item)
  }

  const pedPassages = facilities.filter(
    (f): f is PedestrianPassageFacility => f.visible && f.type === 'pedestrian_passage',
  )
  const vehPassages = facilities.filter(
    (f): f is VehiclePassageFacility => f.visible && f.type === 'vehicle_passage',
  )
  const pedStations = pedPassages.map(p => p.station)

  // 根据隧道长度自适应布设间距，兼顾公路隧道规范与 3D 渲染帧率
  const laneIndStep = length > 2000 ? 220 : 150
  const fanStep = length > 2000 ? 280 : 200
  const vmsStep = length > 1500 ? 420 : 340
  const fireStep = length > 2000 ? 150 : 100
  const camStep = length > 2000 ? 110 : 80
  const interiorSpan = portalEnd - portalStart
  const basicLightStep = Math.max(16, Math.ceil(interiorSpan / 36 / 2) * 2)

  for (const bore of bores) {
    const inner = resolveBoreInnerSide(bores, bore)
    const outer: -1 | 1 = inner === 1 ? -1 : 1
    const wallHeading = outer === -1 ? 180 : 0
    const travelHeading = bore.direction === 'downbound' ? 180 : 0
    const laneCenters = computeLaneCenters(bore)
    const wallY = (s: number, base = 5.26) =>
      Math.round(outer * (base + layByExtraWidthAt(s, bore, outer, outer, facilities)) * 100) / 100

    // 1. 车道指示器（从洞口内侧 20m 起按当前洞筒实际车道数整排布设）
    for (let s = portalStart + 25; s <= portalEnd - 25; s += laneIndStep) {
      for (const center of laneCenters) {
        add('lane_indicator', {
          boreId: bore.id,
          station: s,
          lateralOffset: center,
          heightOffset: 0,
          heading: travelHeading,
          params: { laneState: 'open' },
        })
      }
    }

    // 2. 射流风机（按车道中心对称吊装于拱顶）
    const fanCenters =
      laneCenters.length >= 3
        ? [laneCenters[0]!, laneCenters[laneCenters.length - 1]!]
        : laneCenters
    for (let s = 80; s <= length - 80; s += fanStep) {
      for (const center of fanCenters) {
        add('jet_fan', {
          boreId: bore.id,
          station: s,
          lateralOffset: center,
          heightOffset: 6.25,
          heading: travelHeading,
          params: { enabled: true },
        })
      }
    }

    // 3. 可变情报板 VMS（拱顶居中）
    for (let s = 120; s <= length - 100; s += vmsStep) {
      add('vms', {
        boreId: bore.id,
        station: s,
        lateralOffset: 0,
        heightOffset: 0,
        heading: travelHeading,
        params: { vmsText: `${tunnel.name || '隧道'}畅通 请开灯减速行驶`, vmsColor: '#ffb703' },
      })
    }

    // 4. 洞口交通信号灯（严格布设在拱形洞门外面 22m 处的引道入口侧）
    const signalStation = bore.direction === 'downbound' ? portalEnd + 22 : portalStart - 22
    add('traffic_signal', {
      boreId: bore.id,
      station: signalStation,
      lateralOffset: outer * 4.6,
      heightOffset: 0.2,
      heading: travelHeading,
      params: { signalState: 'green' },
    })

    // 5. 监控摄像机（从洞口内侧起每 80m 连续覆盖，确保无盲区）
    for (let s = portalStart + 18; s <= portalEnd - 18; s += camStep) {
      add('camera', {
        boreId: bore.id,
        station: s,
        lateralOffset: wallY(s, 4.5),
        heightOffset: 4.5,
        heading: wallHeading,
      })
    }

    // 6. 微波车检器（洞口内起点、中点、终点拱顶）
    const vdStations =
      length >= 300
        ? [portalStart + 35, Math.round(length / 2), portalEnd - 35]
        : [Math.round(length / 2)]
    for (const s of vdStations) {
      add('vehicle_detector', {
        boreId: bore.id,
        station: s,
        lateralOffset: 0,
        heightOffset: 7.2,
        heading: travelHeading,
      })
    }

    // 7. 基本照明灯具（紧贴拱形洞口内侧 [-52, length + 52] 全段双侧对称连续布设）
    for (let s = portalStart + 8; s <= portalEnd - 8; s += basicLightStep) {
      for (const side of [-1, 1] as const) {
        add('basic_light', {
          boreId: bore.id,
          station: s,
          lateralOffset: side * 4.55,
          heightOffset: 4.65,
          heading: 0,
          params: {
            enabled: true,
            lightIntensity: 1.0,
            lightRange: Math.min(24, Math.round(basicLightStep * 0.7)),
            lightBeamAngle: 110,
            lightColor: '#f3f7ea',
          },
        })
      }
    }

    // 8. 加强/应急照明（紧贴起点洞口 [-58 ~ -10] 与终点洞口 [length+10 ~ length+58] 过渡段双侧加密）
    const enhancedStations: number[] = []
    for (let offset = 2; offset <= 48; offset += 8) {
      enhancedStations.push(portalStart + offset)
      enhancedStations.push(portalEnd - offset)
    }
    for (const s of enhancedStations) {
      for (const side of [-1, 1] as const) {
        add('enhanced_light', {
          boreId: bore.id,
          station: s,
          lateralOffset: side * 3.85,
          heightOffset: 5.49,
          heading: 0,
          params: {
            enabled: true,
            lightIntensity: 1.35,
            lightRange: 14,
            lightBeamAngle: 120,
            lightColor: '#ffe6b3',
          },
        })
      }
    }

    // 9. 消防与应急设备（全部安装在远离横洞的外侧衬砌墙，遇停车带自动外扩贴墙）
    let fireIdx = 0
    for (let s = 30; s <= length - 30; s += fireStep) {
      fireIdx += 1
      add('fire_cabinet', {
        boreId: bore.id,
        station: s,
        lateralOffset: wallY(s, 5.05),
        heightOffset: 0.45,
        heading: wallHeading,
      })
      add('manual_alarm', {
        boreId: bore.id,
        station: s + 1.5,
        lateralOffset: wallY(s + 1.5, 5.26),
        heightOffset: 1.45,
        heading: wallHeading,
      })
      add('escape_sign', {
        boreId: bore.id,
        station: s + 25,
        lateralOffset: wallY(s + 25, 5.26),
        heightOffset: 2.0,
        heading: wallHeading,
        params: {
          escapeDirection: resolveEscapeDirection(s + 25, outer, pedStations, length),
        },
      })
      if (fireIdx % 2 === 1) {
        add('emergency_phone', {
          boreId: bore.id,
          station: s + 5,
          lateralOffset: wallY(s + 5, 5.26),
          heightOffset: 1.45,
          heading: wallHeading,
        })
        add('flame_detector', {
          boreId: bore.id,
          station: s + 8,
          lateralOffset: wallY(s + 8, 4.65),
          heightOffset: 4.25,
          heading: wallHeading,
        })
        add('speaker', {
          boreId: bore.id,
          station: s + 12,
          lateralOffset: wallY(s + 12, 5.26),
          heightOffset: 3.15,
          heading: wallHeading,
        })
      }
    }

    // 10. 人行横洞防火门 & 车行横洞防火卷帘门（对齐 inner 内侧横洞洞口，lateralOffset 4.95m 紧贴检修道内缘防遮挡）
    if (bores.length >= 2) {
      for (const ped of pedPassages) {
        add('pedestrian_shutter', {
          boreId: bore.id,
          station: ped.station,
          lateralOffset: inner * 4.95,
          heightOffset: 0,
          heading: 0,
          params: { shutterOpenRatio: 30, shutterOpen: true },
        })
      }
      for (const veh of vehPassages) {
        add('vehicle_shutter', {
          boreId: bore.id,
          station: veh.station,
          lateralOffset: inner * 4.95,
          heightOffset: 0,
          heading: 0,
          params: { shutterOpenRatio: 30, shutterOpen: true },
        })
      }
    }

    // 11. 环境监测与供配电（CO/VI、NO2、风速风向、温湿度、光纤感温、PLC、配电箱）
    const envStations =
      length >= 600
        ? [Math.round(length * 0.25), Math.round(length * 0.5), Math.round(length * 0.75)]
        : [Math.round(length * 0.5)]
    for (const s of envStations) {
      add('covi', { boreId: bore.id, station: s, lateralOffset: wallY(s), heightOffset: 2.0, heading: wallHeading })
      add('no2', { boreId: bore.id, station: s + 3, lateralOffset: wallY(s + 3), heightOffset: 2.0, heading: wallHeading })
      add('wind_sensor', { boreId: bore.id, station: s + 6, lateralOffset: wallY(s + 6), heightOffset: 3.2, heading: wallHeading })
      add('humidity_sensor', { boreId: bore.id, station: s + 9, lateralOffset: wallY(s + 9), heightOffset: 2.0, heading: wallHeading })
      add('fbg_sensor', { boreId: bore.id, station: s + 12, lateralOffset: wallY(s + 12), heightOffset: 3.5, heading: wallHeading })
      add('plc', { boreId: bore.id, station: s + 18, lateralOffset: wallY(s + 18), heightOffset: 1.15, heading: wallHeading })
      add('distribution_box', { boreId: bore.id, station: s + 22, lateralOffset: wallY(s + 22), heightOffset: 1.2, heading: wallHeading })
    }

    // 12. 洞口外引道路灯（从拱形洞口与防雨棚外侧 28m 起沿引道等距布设）
    const lampStep = 38
    for (let d = PORTAL_EXTENSION + 28; d <= Math.min(startApproach - 15, 280); d += lampStep) {
      add('streetlight', {
        boreId: bore.id,
        station: -d,
        lateralOffset: outer * 5.4,
        heightOffset: 0.2,
        heading: outer === -1 ? 0 : 180,
      })
    }
    for (let d = PORTAL_EXTENSION + 28; d <= Math.min(endApproach - 15, 280); d += lampStep) {
      add('streetlight', {
        boreId: bore.id,
        station: length + d,
        lateralOffset: outer * 5.4,
        heightOffset: 0.2,
        heading: outer === -1 ? 0 : 180,
      })
    }
  }

  // 13. 洞口外消防泵房配套（位于拱形洞口外侧引道旁）
  const firstBore = bores[0]
  if (firstBore) {
    const pumpStation = -(PORTAL_EXTENSION + Math.min(95, Math.max(45, startApproach - PORTAL_EXTENSION - 30)))
    add('fire_pump', {
      boreId: firstBore.id,
      station: pumpStation - 4,
      lateralOffset: 12,
      heightOffset: 0.2,
      heading: 0,
    })
    add('water_tank', {
      boreId: firstBore.id,
      station: pumpStation,
      lateralOffset: 12,
      heightOffset: 0.2,
      heading: 0,
    })
  }

  return devices
}
