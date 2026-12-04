/**
 * 隧道机电设备智能落位与三维防重叠模块（独立纯函数模块，易测试、零渲染耦合）
 *
 * 解决两个核心工程问题：
 * 1. 车道槽位对齐（方案 1）：车道指示器、射流风机等跨车道设备按所属洞筒的 `laneCount` 与 `laneWidth`
 *    自动分配 | 1 | 2 | 3 | 车道中心横向位置，并支持一键补齐同桩号整排；
 * 2. 通用三维包围盒防重叠（方案 2）：任意设备（A+A 或 A+B）在同一桩号落位时，
 *    基于 DEVICE_CATALOG[kind].gizmoSize 检测 (X 桩号, Y 横向, Z 高度) 三维碰撞；
 *    高度错开（如 4.5m 摄像机与 1.45m 手报）允许同桩号共存，同高度带冲突时自动错开安全间距。
 */
import type { TunnelBoreConfig, TunnelBodyConfig } from '../schema/tunnelSchema'
import { computeAlignmentMetrics } from '../geometry/alignmentMath'
import { DEVICE_CATALOG, createDefaultDevice } from './deviceCatalog'
import type { DeviceKind, TunnelDeviceItem } from './deviceSchema'

export interface PlacementResult {
  boreId: string
  station: number
  lateralOffset: number
  adjusted: boolean
  reason?: string
}

interface Aabb3D {
  minX: number
  maxX: number
  minY: number
  maxY: number
  minZ: number
  maxZ: number
}

/** 三维碰撞检测的最小安全间隙（米）：沿线路 X / 横向 Y / 高度 Z */
const GAP_X = 0.35
const GAP_Y = 0.25
const GAP_Z = 0.25

/** 判断该设备类型是否支持按车道中心分槽对齐 */
export function isLaneAlignedDevice(kind: DeviceKind): boolean {
  return Boolean(DEVICE_CATALOG[kind]?.capabilities?.laneAligned)
}

/**
 * 【按车道中心分槽】计算指定洞筒各条车道的中心横向偏移（米，相对洞筒中心线，从左到右排列）
 * 示例：3 车道、每车道宽 3.75m -> 中心分别为 [-3.75, 0, +3.75]
 */
export function computeLaneCenters(bore: TunnelBoreConfig): number[] {
  const count = Math.max(1, Math.min(6, Math.round(bore.laneCount)))
  const width = Math.max(2.5, Math.min(4.5, bore.laneWidth))
  return Array.from({ length: count }, (_, idx) => {
    // 以洞筒中心线为 0 点对称分布每条车道的中心位置
    const offset = (idx - (count - 1) / 2) * width
    return Math.round(offset * 1000) / 1000
  })
}

/** 计算单台设备在局部 (station, lateralOffset, heightOffset) 坐标系中的 3D 包围盒 */
function buildDeviceAabb(
  device: Pick<TunnelDeviceItem, 'kind' | 'station' | 'lateralOffset' | 'heightOffset' | 'heading' | 'scale'>,
): Aabb3D {
  const spec = DEVICE_CATALOG[device.kind]
  const scale = device.scale || 1
  const [sx, sy, sz] = spec.gizmoSize
  const [ox, oy, oz] = spec.gizmoOffset ?? [0, 0, 0]

  const rad = ((device.heading ?? 0) * Math.PI) / 180
  const c = Math.abs(Math.cos(rad))
  const s = Math.abs(Math.sin(rad))

  const hx = ((sx * c + sy * s) * scale) / 2
  const hy = ((sx * s + sy * c) * scale) / 2
  const hz = (sz * scale) / 2

  const cx = device.station + (ox * Math.cos(rad) - oy * Math.sin(rad)) * scale
  const cy = device.lateralOffset + (ox * Math.sin(rad) + oy * Math.cos(rad)) * scale
  const cz = device.heightOffset + oz * scale

  return {
    minX: cx - hx,
    maxX: cx + hx,
    minY: cy - hy,
    maxY: cy + hy,
    minZ: cz - hz,
    maxZ: cz + hz,
  }
}

/** 判断两个三维包围盒（含安全间隙）是否在 X/Y/Z 三个维度同时重叠 */
function aabbIntersects(a: Aabb3D, b: Aabb3D): boolean {
  return (
    a.minX < b.maxX + GAP_X &&
    a.maxX + GAP_X > b.minX &&
    a.minY < b.maxY + GAP_Y &&
    a.maxY + GAP_Y > b.minY &&
    a.minZ < b.maxZ + GAP_Z &&
    a.maxZ + GAP_Z > b.minZ
  )
}

/**
 * 【按车道中心分槽】查找同桩号下尚未被同类设备占用的车道中心位置
 * - 车道指示器与射流风机各自按 d.kind === kind 独立分槽，互不抢占
 * - 若当前桩号容差范围内所有车道均已占用，返回 null
 */
export function findFreeLaneSlot(
  bore: TunnelBoreConfig,
  existingDevices: readonly TunnelDeviceItem[],
  station: number,
  kind: DeviceKind,
  excludeId?: string,
): number | null {
  const centers = computeLaneCenters(bore)
  const laneWidth = Math.max(2.5, Math.min(4.5, bore.laneWidth))
  // 射流风机机身较长，同排桩号判定容差放大到 ±2.5m；车道指示器为 ±1.5m
  const stationTolerance = kind === 'jet_fan' ? 2.5 : 1.5
  const occupied = existingDevices.filter(
    d =>
      d.id !== excludeId &&
      d.kind === kind &&
      d.boreId === bore.id &&
      Math.abs(d.station - station) <= stationTolerance,
  )

  for (const center of centers) {
    // 只要已有同类设备横向偏移落在当前车道中心 ±0.45 * laneWidth 内，即视为该车道已占用
    const taken = occupied.some(d => Math.abs(d.lateralOffset - center) < laneWidth * 0.45)
    if (!taken) return center
  }
  return null
}

/**
 * 为候选设备解析不重叠的落位坐标：
 * - 分车道设备（车道指示器、射流风机）：优先填入当前桩号的空闲车道槽位；若 N 车道均已占满，则向后顺延寻找下一个空位；
 * - 其它所有设备：基于 3D 包围盒检测同洞筒碰撞，若高度错开则允许同桩号共存，否则沿 X（或横向 Y）错开安全间距。
 */
export function resolveNonOverlappingPlacement(
  candidate: TunnelDeviceItem,
  existingDevices: readonly TunnelDeviceItem[],
  tunnel: TunnelBodyConfig,
): PlacementResult {
  const bore = tunnel.bores.find(b => b.id === candidate.boreId) ?? tunnel.bores[0]
  if (!bore) {
    return {
      boreId: candidate.boreId,
      station: candidate.station,
      lateralOffset: candidate.lateralOffset,
      adjusted: false,
    }
  }

  const horizontalLength = Math.max(
    120,
    computeAlignmentMetrics(tunnel.startPoint, tunnel.endPoint, tunnel.controlPoints).horizontalLength,
  )
  const minStation = -200
  const maxStation = Math.round(horizontalLength + 200)
  const clampStation = (s: number) => Math.max(minStation, Math.min(maxStation, Math.round(s * 10) / 10))

  // 1. 【按车道中心分槽】优先把车道指示器 / 射流风机自动落到当前桩号的空闲车道中心
  if (isLaneAlignedDevice(candidate.kind)) {
    const freeAtTarget = findFreeLaneSlot(bore, existingDevices, candidate.station, candidate.kind, candidate.id)
    if (freeAtTarget !== null) {
      return {
        boreId: bore.id,
        station: clampStation(candidate.station),
        lateralOffset: freeAtTarget,
        adjusted: Math.abs(freeAtTarget - candidate.lateralOffset) > 0.01,
        reason: '已自动对齐到空闲车道中心',
      }
    }

    // 当前桩号 N 个车道已全部占满：按 +50m 步长向后顺延寻找下一个可用桩号与车道槽位（最多尝试 20 步）
    for (let step = 1; step <= 20; step++) {
      const nextStation = clampStation(candidate.station + step * 50)
      const freeSlot = findFreeLaneSlot(bore, existingDevices, nextStation, candidate.kind, candidate.id)
      if (freeSlot !== null) {
        return {
          boreId: bore.id,
          station: nextStation,
          lateralOffset: freeSlot,
          adjusted: true,
          reason: '当前桩号车道已满，已顺延至下一空闲车道',
        }
      }
    }
  }

  // 2. 通用三维包围盒防重叠检测
  const peerBoxes = existingDevices
    .filter(d => d.id !== candidate.id && d.boreId === bore.id)
    .map(d => ({ device: d, box: buildDeviceAabb(d) }))

  const probe = (station: number, lateralOffset: number): boolean => {
    const candBox = buildDeviceAabb({ ...candidate, station, lateralOffset })
    return peerBoxes.some(peer => aabbIntersects(candBox, peer.box))
  }

  if (!probe(candidate.station, candidate.lateralOffset)) {
    return {
      boreId: bore.id,
      station: clampStation(candidate.station),
      lateralOffset: candidate.lateralOffset,
      adjusted: false,
    }
  }

  const candBox = buildDeviceAabb(candidate)
  const widthX = Math.max(0.6, candBox.maxX - candBox.minX)
  const widthY = Math.max(0.5, candBox.maxY - candBox.minY)
  const stepX = Math.round((widthX + GAP_X + 0.5) * 10) / 10

  // 对顶部居中设备（如车检器），先尝试对称错开 Y；其余侧壁/立柱设备沿 X 桩号前后错开
  const isCenteredOverhead =
    Math.abs(candidate.lateralOffset) < 1.8 && candidate.kind === 'vehicle_detector'

  if (isCenteredOverhead) {
    const stepY = Math.round((widthY + GAP_Y + 0.6) * 10) / 10
    for (const sign of [-1, 1] as const) {
      const tryY = Math.round((candidate.lateralOffset + sign * stepY) * 100) / 100
      if (Math.abs(tryY) <= 4.2 && !probe(candidate.station, tryY)) {
        return {
          boreId: bore.id,
          station: clampStation(candidate.station),
          lateralOffset: tryY,
          adjusted: true,
          reason: '同桩号检测到重叠，已自动横向错开',
        }
      }
    }
  }

  // 沿线路 X 方向正负交替（+1, -1, +2, -2...）寻找离目标桩号最近的无碰撞位置
  for (let i = 1; i <= 24; i++) {
    const delta = Math.ceil(i / 2) * stepX * (i % 2 === 1 ? 1 : -1)
    const tryStation = clampStation(candidate.station + delta)
    if (!probe(tryStation, candidate.lateralOffset)) {
      return {
        boreId: bore.id,
        station: tryStation,
        lateralOffset: candidate.lateralOffset,
        adjusted: true,
        reason: '同桩号同高度检测到设备重叠，已自动错开安全间距',
      }
    }
  }

  return {
    boreId: bore.id,
    station: clampStation(candidate.station),
    lateralOffset: candidate.lateralOffset,
    adjusted: false,
  }
}

/**
 * 【一键补齐整排】为指定桩号补齐当前洞筒缺失的全部同类分车道设备（车道指示器 / 射流风机）
 * - 自动跳过已占用的车道中心，仅生成空缺车道的设备
 * - 新生成设备继承参照设备（reference）的安装高度、偏航角、缩放及业务参数（如指示状态）
 */
export function createMissingLaneDevicesForRow(
  bore: TunnelBoreConfig,
  station: number,
  reference: TunnelDeviceItem,
  tunnel: TunnelBodyConfig,
  existingDevices: readonly TunnelDeviceItem[],
): TunnelDeviceItem[] {
  if (!isLaneAlignedDevice(reference.kind)) return []
  const centers = computeLaneCenters(bore)
  const laneWidth = Math.max(2.5, Math.min(4.5, bore.laneWidth))
  const stationTolerance = reference.kind === 'jet_fan' ? 2.5 : 1.5
  const occupied = existingDevices.filter(
    d =>
      d.kind === reference.kind &&
      d.boreId === bore.id &&
      Math.abs(d.station - station) <= stationTolerance,
  )

  const created: TunnelDeviceItem[] = []
  // 维护临时设备池，确保同批补齐的多台设备自增命名/ID 不会冲突
  const pool = [...existingDevices]

  for (const center of centers) {
    const taken = occupied.some(d => Math.abs(d.lateralOffset - center) < laneWidth * 0.45)
    if (taken) continue

    const item = createDefaultDevice(reference.kind, tunnel, pool, {
      boreId: bore.id,
      station: Math.round(station * 10) / 10,
      lateralOffset: center,
      heightOffset: reference.heightOffset,
      heading: reference.heading,
      scale: reference.scale,
      params: reference.params ? { ...reference.params } : undefined,
    })
    created.push(item)
    pool.push(item)
  }

  return created
}
