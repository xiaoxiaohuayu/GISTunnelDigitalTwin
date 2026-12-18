/**
 * 通用露天道路 / 桥隧引道地形压平纯数学库（零 Cesium 依赖，便于单元测试与跨模块复用）
 *
 * 核心能力：
 * 1. 从任意隧道群文档自动提取所有露天自由引道、桥头与露天连接段，生成带局部 ENU 坐标与经纬度包围盒的压平走廊；
 * 2. 提供严格只依赖地理经纬度 (lonRad, latRad) 的纯函数 `evaluateCorridorsFlattenedHeight`，
 *    保证相邻地形瓦片共享边界顶点的压平高程严格一致（零瓦片撕裂），且只降不升（cut-only，保留深谷地貌）。
 */
import type { TunnelSceneDocument, TunnelUnitDocument } from '../schema/tunnelSchema'
import { buildCenterlineAlignment, ecefToGeo } from './centerlineMath.ts'
import {
  GROUP_PORTAL_EXTENSION,
  ZERO_GAP_THRESHOLD_METERS,
  resolveConnectorGeometry,
} from './tunnelGroupMath.ts'

const DEG_TO_RAD = Math.PI / 180
const WGS84_A = 6378137.0

export interface FlattenCorridorPoint {
  /** 相对走廊原点的东向局部坐标（米） */
  e: number
  /** 相对走廊原点的北向局部坐标（米） */
  n: number
  /** 该处路面设计高程（米，椭球高） */
  z: number
  /** 沿走廊累计水平距离（米） */
  s: number
}

export interface GeoBoundingBoxRad {
  west: number
  south: number
  east: number
  north: number
}

export interface TerrainFlattenCorridor {
  /** 走廊唯一标识 */
  id: string
  /** 局部投影原点经度（弧度） */
  originLonRad: number
  /** 局部投影原点纬度（弧度） */
  originLatRad: number
  /** 每弧度经度对应米数 */
  metersPerRadLon: number
  /** 每弧度纬度对应米数 */
  metersPerRadLat: number
  /** 含放坡外扩的经纬度包围盒（弧度，用于瓦片级 O(1) 快速剔除） */
  bbox: GeoBoundingBoxRad
  /** 沿道路中心线的采样折线 */
  points: FlattenCorridorPoint[]
  /** 走廊总长度（米） */
  totalLength: number
  /** 路面与路肩半宽（米，该范围内压平至路面下方 clearanceBelowRoad） */
  halfWidth: number
  /** 外侧放坡过渡带宽度（米，采用平滑曲线过渡回原山体高度） */
  slopeWidth: number
  /** 路面下方压平净空深度（米） */
  clearanceBelowRoad: number
  /** 走廊起点端淡入保护距离（米，用于保护紧邻洞门正上方的原生山峰不被压塌） */
  startFadeMeters: number
  /** 走廊终点端淡入保护距离（米） */
  endFadeMeters: number
}

export interface BuildCorridorInput {
  id: string
  /** 沿道路中心线的有序地理点列（经纬度度 + 椭球高程米） */
  geoPoints: Array<{ longitude: number; latitude: number; elevation: number }>
  halfWidth: number
  slopeWidth?: number
  clearanceBelowRoad?: number
  startFadeMeters?: number
  endFadeMeters?: number
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 <= edge0) return x >= edge1 ? 1 : 0
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)))
  return t * t * (3 - 2 * t)
}

/**
 * 通用走廊构造器：将任意地理折线转换为可高速求值的地形压平走廊
 */
export function buildTerrainFlattenCorridor(input: BuildCorridorInput): TerrainFlattenCorridor | null {
  if (input.geoPoints.length < 2) return null

  const origin = input.geoPoints[0]!
  const originLonRad = origin.longitude * DEG_TO_RAD
  const originLatRad = origin.latitude * DEG_TO_RAD
  const metersPerRadLat = WGS84_A
  const metersPerRadLon = Math.max(1e-3, WGS84_A * Math.cos(originLatRad))

  const halfWidth = Math.max(3, input.halfWidth)
  const slopeWidth = Math.max(4, input.slopeWidth ?? 24)
  const clearanceBelowRoad = Math.max(0.2, input.clearanceBelowRoad ?? 1.8)
  const totalOuterMargin = halfWidth + slopeWidth + 4

  const points: FlattenCorridorPoint[] = []
  let accS = 0
  let west = Infinity
  let south = Infinity
  let east = -Infinity
  let north = -Infinity

  for (let i = 0; i < input.geoPoints.length; i++) {
    const g = input.geoPoints[i]!
    const lonRad = g.longitude * DEG_TO_RAD
    const latRad = g.latitude * DEG_TO_RAD
    const e = (lonRad - originLonRad) * metersPerRadLon
    const n = (latRad - originLatRad) * metersPerRadLat
    if (i > 0) {
      const prev = points[i - 1]!
      accS += Math.hypot(e - prev.e, n - prev.n)
    }
    points.push({ e, n, z: g.elevation, s: accS })
    west = Math.min(west, lonRad)
    east = Math.max(east, lonRad)
    south = Math.min(south, latRad)
    north = Math.max(north, latRad)
  }

  if (accS < 1) return null

  const padLon = totalOuterMargin / metersPerRadLon
  const padLat = totalOuterMargin / metersPerRadLat

  return {
    id: input.id,
    originLonRad,
    originLatRad,
    metersPerRadLon,
    metersPerRadLat,
    bbox: {
      west: west - padLon,
      south: south - padLat,
      east: east + padLon,
      north: north + padLat,
    },
    points,
    totalLength: accS,
    halfWidth,
    slopeWidth,
    clearanceBelowRoad,
    startFadeMeters: Math.max(0, input.startFadeMeters ?? 0),
    endFadeMeters: Math.max(0, input.endFadeMeters ?? 0),
  }
}

/**
 * 判断两个经纬度弧度包围盒是否相交（用于瓦片级快速裁剪）
 */
export function geoBboxesIntersect(a: GeoBoundingBoxRad, b: GeoBoundingBoxRad): boolean {
  return !(a.east < b.west || a.west > b.east || a.north < b.south || a.south > b.north)
}

/**
 * 计算单个地理坐标点在多条走廊共同作用下的压平后高程（只降不升 cut-only，跨瓦片边界严格一致）
 */
export function evaluateCorridorsFlattenedHeight(
  lonRad: number,
  latRad: number,
  rawHeight: number,
  corridors: readonly TerrainFlattenCorridor[],
): number {
  let resultHeight = rawHeight

  for (let cIdx = 0; cIdx < corridors.length; cIdx++) {
    const c = corridors[cIdx]!
    if (
      lonRad < c.bbox.west ||
      lonRad > c.bbox.east ||
      latRad < c.bbox.south ||
      latRad > c.bbox.north
    ) {
      continue
    }

    const pe = (lonRad - c.originLonRad) * c.metersPerRadLon
    const pn = (latRad - c.originLatRad) * c.metersPerRadLat
    const maxRange = c.halfWidth + c.slopeWidth
    const maxRangeSq = maxRange * maxRange

    let bestDistSq = Infinity
    let bestZ = 0
    let bestS = 0

    const pts = c.points
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i]!
      const b = pts[i + 1]!
      const de = b.e - a.e
      const dn = b.n - a.n
      const lenSq = de * de + dn * dn
      let t = 0
      if (lenSq > 1e-6) {
        t = ((pe - a.e) * de + (pn - a.n) * dn) / lenSq
        if (t < 0) t = 0
        else if (t > 1) t = 1
      }
      const projE = a.e + de * t
      const projN = a.n + dn * t
      const distSq = (pe - projE) * (pe - projE) + (pn - projN) * (pn - projN)
      if (distSq < bestDistSq) {
        bestDistSq = distSq
        bestZ = a.z + (b.z - a.z) * t
        bestS = a.s + (b.s - a.s) * t
      }
    }

    if (bestDistSq >= maxRangeSq) continue

    const targetRoadFloor = bestZ - c.clearanceBelowRoad
    if (rawHeight <= targetRoadFloor) continue

    // 纵向起止端平滑淡入淡出权重（保护洞门正上方原生山峰不被压塌）
    let longWeight = 1
    if (c.startFadeMeters > 0) {
      longWeight = Math.min(longWeight, smoothstep(0, c.startFadeMeters, bestS))
    }
    if (c.endFadeMeters > 0) {
      longWeight = Math.min(longWeight, smoothstep(0, c.endFadeMeters, c.totalLength - bestS))
    }
    if (longWeight <= 1e-4) continue

    // 横向放坡权重：净宽内 1.0 全压平，外侧 slopeWidth 内平滑过渡至 0
    const dist = Math.sqrt(bestDistSq)
    const latWeight = dist <= c.halfWidth ? 1 : 1 - smoothstep(c.halfWidth, maxRange, dist)
    const weight = longWeight * latWeight
    if (weight <= 1e-4) continue

    const candidateHeight = rawHeight * (1 - weight) + targetRoadFloor * weight
    if (candidateHeight < resultHeight) {
      resultHeight = candidateHeight
    }
  }

  return resultHeight
}

/** 计算单座隧道所有可见洞筒的横向最大包络半宽（米） */
function computeTunnelRoadHalfWidth(bores: TunnelSceneDocument['tunnel']['bores']): number {
  let maxExtent = 7.5
  for (const b of bores) {
    if (!b.visible) continue
    const half = (b.laneCount * b.laneWidth) * 0.5 + 1.8
    maxExtent = Math.max(maxExtent, Math.abs(b.lateralOffset) + half)
  }
  return maxExtent
}

/**
 * 通用函数：从任意隧道群场景文档自动提取全部露天道路/引道/桥头压平走廊
 *
 * 自动涵盖：
 * 1. 每座隧道未接连接段的西/东端露天自由引道（距洞门外 8m 起平滑淡入，保护洞顶山峰）；
 * 2. 所有非 0m 紧邻的露天连接段与跨谷高架桥（两端各距洞门 8m 起平滑淡入，只降不升保留深谷地貌）。
 */
export function extractTunnelGroupFlattenCorridors(
  doc: TunnelSceneDocument,
): TerrainFlattenCorridor[] {
  const ordered: TunnelUnitDocument[] =
    doc.group && doc.group.tunnels.length > 0
      ? doc.group.tunnels
      : [
          {
            id: doc.id || 'tunnel-1',
            tunnel: doc.tunnel,
            wall: doc.wall,
            facilities: doc.facilities,
            devices: doc.devices ?? [],
          },
        ]
  const connectors = (doc.group?.connectors ?? []).filter(c => c.visible)
  const corridors: TerrainFlattenCorridor[] = []

  const hasIncomingConn = new Set(connectors.map(c => c.toTunnelId))
  const hasOutgoingConn = new Set(connectors.map(c => c.fromTunnelId))

  // 1. 提取每座隧道的洞外自由引道压平走廊
  for (const unit of ordered) {
    const align = buildCenterlineAlignment(
      unit.tunnel.startPoint,
      unit.tunnel.endPoint,
      unit.tunnel.controlPoints,
      2,
      { verticalProfileMode: unit.tunnel.verticalProfileMode },
    )
    const roadHalfWidth = computeTunnelRoadHalfWidth(unit.tunnel.bores) + 4.5

    // 起点侧自由引道（未接入上游可见连接段时）
    const startApproach = Math.max(GROUP_PORTAL_EXTENSION + 10, unit.tunnel.startApproachLength ?? 240)
    if (!hasIncomingConn.has(unit.id) && startApproach > GROUP_PORTAL_EXTENSION + 6) {
      // 外端超路面尽头多延 32m 并留 22m 淡出，确保整条引道路面（含最末端）100% 位于全压平带内；
      // 近洞门端距门面外 1.5m 起、5.5m 淡入至 100% 压平，既保护洞顶山峰，又与洞口开挖裁剪区无缝重叠
      const sOuter = -startApproach - 32
      const sNearPortal = -GROUP_PORTAL_EXTENSION - 1.5
      const step = 6
      const geoPoints: Array<{ longitude: number; latitude: number; elevation: number }> = []
      for (let s = sOuter; s < sNearPortal - 0.5; s += step) {
        geoPoints.push(ecefToGeo(align.pointEcefAt(s, 0, 0)))
      }
      geoPoints.push(ecefToGeo(align.pointEcefAt(sNearPortal, 0, 0)))

      const corridor = buildTerrainFlattenCorridor({
        id: `${unit.id}:start-approach`,
        geoPoints,
        halfWidth: roadHalfWidth,
        slopeWidth: 26,
        clearanceBelowRoad: 2.2,
        startFadeMeters: 22,
        endFadeMeters: 5.5,
      })
      if (corridor) corridors.push(corridor)
    }

    // 终点侧自由引道（未接出下游可见连接段时）
    const endApproach = Math.max(GROUP_PORTAL_EXTENSION + 10, unit.tunnel.endApproachLength ?? 240)
    if (!hasOutgoingConn.has(unit.id) && endApproach > GROUP_PORTAL_EXTENSION + 6) {
      const sNearPortal = align.horizontalLength + GROUP_PORTAL_EXTENSION + 1.5
      const sOuter = align.horizontalLength + endApproach + 32
      const step = 6
      const geoPoints: Array<{ longitude: number; latitude: number; elevation: number }> = []
      for (let s = sNearPortal; s < sOuter - 0.5; s += step) {
        geoPoints.push(ecefToGeo(align.pointEcefAt(s, 0, 0)))
      }
      geoPoints.push(ecefToGeo(align.pointEcefAt(sOuter, 0, 0)))

      const corridor = buildTerrainFlattenCorridor({
        id: `${unit.id}:end-approach`,
        geoPoints,
        halfWidth: roadHalfWidth,
        slopeWidth: 26,
        clearanceBelowRoad: 2.2,
        startFadeMeters: 5.5,
        endFadeMeters: 22,
      })
      if (corridor) corridors.push(corridor)
    }
  }

  // 2. 提取所有露天连接段（跨谷桥、明线公路、非 0m 棚洞，自动消除斜坡桥头与山嘴插穿路面）
  const unitMap = new Map(ordered.map(u => [u.id, u]))
  for (const conn of connectors) {
    const fromUnit = unitMap.get(conn.fromTunnelId)
    const toUnit = unitMap.get(conn.toTunnelId)
    if (!fromUnit || !toUnit) continue

    const geom = resolveConnectorGeometry(
      fromUnit.tunnel,
      toUnit.tunnel,
      conn.structureType,
      conn.controlPoints,
    )
    if (geom.isZeroGap || geom.actualGapMeters <= ZERO_GAP_THRESHOLD_METERS) continue

    const roadHalfWidth =
      Math.max(
        computeTunnelRoadHalfWidth(fromUnit.tunnel.bores),
        computeTunnelRoadHalfWidth(toUnit.tunnel.bores),
      ) + 4.5

    // 两端各留 1.5m 洞门端墙保护区并做 5.5m 淡入，与洞口裁剪多边形（-11.5m）重叠 >= 4.5m，彻底消除衔接盲区
    const trimEnd = Math.min(1.5, geom.actualGapMeters * 0.05)
    const startS = trimEnd
    const endS = geom.actualGapMeters - trimEnd
    if (endS - startS < 2) continue

    const geoPoints: Array<{ longitude: number; latitude: number; elevation: number }> = [
      ecefToGeo(geom.evaluateAtDistance(startS, 0, 0).ecef),
    ]
    for (const sample of geom.samples) {
      if (sample.s <= startS + 0.5 || sample.s >= endS - 0.5) continue
      geoPoints.push(ecefToGeo(sample.ecef))
    }
    geoPoints.push(ecefToGeo(geom.evaluateAtDistance(endS, 0, 0).ecef))

    const fade = Math.min(5.5, Math.max(2.0, (endS - startS) * 0.15))
    const corridor = buildTerrainFlattenCorridor({
      id: `conn:${conn.id}`,
      geoPoints,
      halfWidth: roadHalfWidth,
      slopeWidth: 28,
      clearanceBelowRoad: 2.2,
      startFadeMeters: fade,
      endFadeMeters: fade,
    })
    if (corridor) corridors.push(corridor)
  }

  return corridors
}

/**
 * 为走廊数组生成稳定的几何签名（仅当路线/引道/连接段坐标变化时才变化，避免无谓重载地形瓦片）
 */
export function buildCorridorsSignature(corridors: readonly TerrainFlattenCorridor[]): string {
  return corridors
    .map(c => {
      const p0 = c.points[0]
      const pN = c.points[c.points.length - 1]
      return [
        c.id,
        c.points.length,
        c.halfWidth.toFixed(1),
        c.originLonRad.toFixed(6),
        c.originLatRad.toFixed(6),
        p0 ? `${p0.e.toFixed(1)},${p0.n.toFixed(1)},${p0.z.toFixed(1)}` : '',
        pN ? `${pN.e.toFixed(1)},${pN.n.toFixed(1)},${pN.z.toFixed(1)}` : '',
      ].join('|')
    })
    .join(';')
}
