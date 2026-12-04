// @env browser
/**
 * 隧道实景地形埋深体检与防穿模高程标定模块
 *
 * 核心能力：
 * 1. 沿单座隧道或整组隧道群批量采样 Cesium 真实地形高程（sampleTerrainMostDetailed）；
 * 2. 量化每个桩号的覆土埋深（terrainHeight - roadHeight - archCrownHeight），精准定位破土露头穿模段；
 * 3. 在满足公路隧道纵坡规范（平纵分离、纵坡 ≤ ±3%）的前提下，计算使洞身稳稳埋入山体之下且尽量贴近洞口的标定高程。
 */
import { Cartographic, sampleTerrainMostDetailed } from 'cesium'
import type { Viewer } from 'cesium'
import type {
  TunnelConnectorConfig,
  TunnelSceneDocument,
  TunnelUnitDocument,
} from '../schema/tunnelSchema'
import {
  buildCenterlineAlignment,
  flattenControlPointElevations,
} from '../geometry/centerlineMath'
import {
  GROUP_PORTAL_EXTENSION,
  resolveConnectorGeometry,
} from '../geometry/tunnelGroupMath'

export interface TunnelTerrainSample {
  /** 相对隧道起点的水平桩号（米） */
  station: number
  /** 路面高程（米） */
  roadElevation: number
  /** 洞顶外缘高程（路面 + 拱顶净高 + 衬砌预留，米） */
  crownElevation: number
  /** Cesium 真实地形海拔（米） */
  terrainElevation: number
  /** 覆土埋深（米，负值表示破土露头穿模） */
  coverMeters: number
}

export interface TunnelTerrainReport {
  tunnelId: string
  tunnelName: string
  horizontalLength: number
  startPortalTerrain: number
  endPortalTerrain: number
  minTerrainElevation: number
  maxTerrainElevation: number
  /** 洞身中段最小覆土埋深（米，负值表示存在破土穿模） */
  minBodyCoverMeters: number
  /** 最大破土露头高度（米，0 表示无穿模） */
  maxExposureMeters: number
  /** 破土露头采样点数 */
  exposedSampleCount: number
  totalSampleCount: number
  samples: TunnelTerrainSample[]
}

export interface GroupTerrainInspectionResult {
  reports: TunnelTerrainReport[]
  hasAnyExposure: boolean
  worstExposureMeters: number
  minBodyCoverMeters: number
  terrainAvailable: boolean
}

export interface CalibratedGroupTerrainResult {
  tunnels: TunnelUnitDocument[]
  connectors: TunnelConnectorConfig[]
  gradePercent: number
  startElevation: number
  endElevation: number
  minSafeCoverMeters: number
  beforeWorstExposure: number
  afterMinCover: number
}

/** 隧道结构外廓附加厚度（衬砌 + 防护层，米） */
const LINING_OUTER_MARGIN = 1.2

/**
 * 批量采样整组隧道群（或单座隧道）沿线真实地形高程并输出埋深体检报告
 */
export async function inspectTunnelGroupTerrainProfile(
  viewer: Viewer,
  doc: TunnelSceneDocument,
  options: { sampleStepMeters?: number } = {},
): Promise<GroupTerrainInspectionResult> {
  const step = Math.max(15, options.sampleStepMeters ?? 25)
  const units: TunnelUnitDocument[] =
    doc.group?.tunnels && doc.group.tunnels.length > 0
      ? doc.group.tunnels
      : [
          {
            id: doc.id,
            tunnel: doc.tunnel,
            wall: doc.wall,
            facilities: doc.facilities,
            devices: doc.devices ?? [],
          },
        ]

  interface QueryMeta {
    unitIdx: number
    station: number
    roadElevation: number
    crownElevation: number
    isStartPortal: boolean
    isEndPortal: boolean
  }

  const cartos: Cartographic[] = []
  const metas: QueryMeta[] = []
  const unitLengths: number[] = []

  units.forEach((unit, unitIdx) => {
    const align = buildCenterlineAlignment(
      unit.tunnel.startPoint,
      unit.tunnel.endPoint,
      unit.tunnel.controlPoints,
      4,
      { verticalProfileMode: unit.tunnel.verticalProfileMode ?? 'linear' },
    )
    const length = align.horizontalLength
    unitLengths.push(length)
    const crownClearance = (unit.wall.archCrownHeight || 8.0) + LINING_OUTER_MARGIN

    const stations: number[] = [-GROUP_PORTAL_EXTENSION]
    const segCount = Math.max(8, Math.ceil(length / step))
    for (let i = 0; i <= segCount; i++) {
      stations.push((length * i) / segCount)
    }
    stations.push(length + GROUP_PORTAL_EXTENSION)

    stations.forEach((station, idx) => {
      const ev = align.evaluateAt(station)
      const geo = align.transform.enuToGeo(ev.enu)
      cartos.push(Cartographic.fromDegrees(geo.longitude, geo.latitude))
      metas.push({
        unitIdx,
        station: Number(station.toFixed(1)),
        roadElevation: geo.elevation,
        crownElevation: Number((geo.elevation + crownClearance).toFixed(2)),
        isStartPortal: idx === 0,
        isEndPortal: idx === stations.length - 1,
      })
    })
  })

  let terrainAvailable = false
  try {
    await sampleTerrainMostDetailed(viewer.terrainProvider, cartos, true)
    terrainAvailable = cartos.some(c => Number.isFinite(c.height) && Math.abs(c.height) > 1e-3)
  } catch {
    terrainAvailable = false
  }

  const perUnitSamples: TunnelTerrainSample[][] = units.map(() => [])
  const startPortals = units.map(u => u.tunnel.startPoint.elevation)
  const endPortals = units.map(u => u.tunnel.endPoint.elevation)

  metas.forEach((meta, idx) => {
    const sampledHeight = cartos[idx]?.height
    const terrainElevation =
      typeof sampledHeight === 'number' && Number.isFinite(sampledHeight)
        ? Number(sampledHeight.toFixed(2))
        : meta.roadElevation

    if (meta.isStartPortal) {
      startPortals[meta.unitIdx] = terrainElevation
      return
    }
    if (meta.isEndPortal) {
      endPortals[meta.unitIdx] = terrainElevation
      return
    }

    const coverMeters = Number((terrainElevation - meta.crownElevation).toFixed(2))
    perUnitSamples[meta.unitIdx]!.push({
      station: meta.station,
      roadElevation: meta.roadElevation,
      crownElevation: meta.crownElevation,
      terrainElevation,
      coverMeters,
    })
  })

  let worstExposureMeters = 0
  let globalMinBodyCover = Infinity

  const reports: TunnelTerrainReport[] = units.map((unit, idx) => {
    const samples = perUnitSamples[idx]!
    const length = unitLengths[idx]!
    let minTerrain = Infinity
    let maxTerrain = -Infinity
    let minBodyCover = Infinity
    let maxExposure = 0
    let exposedCount = 0

    for (const s of samples) {
      if (s.terrainElevation < minTerrain) minTerrain = s.terrainElevation
      if (s.terrainElevation > maxTerrain) maxTerrain = s.terrainElevation
      const ratio = length > 1e-3 ? s.station / length : 0.5
      // 洞口两端 10% 为山坡过渡段，洞身中段（10% ~ 90%）严禁露头穿模
      if (ratio >= 0.1 && ratio <= 0.9) {
        if (s.coverMeters < minBodyCover) minBodyCover = s.coverMeters
        if (s.coverMeters < 0) {
          exposedCount += 1
          maxExposure = Math.max(maxExposure, -s.coverMeters)
        }
      }
    }

    if (!Number.isFinite(minTerrain)) minTerrain = unit.tunnel.startPoint.elevation
    if (!Number.isFinite(maxTerrain)) maxTerrain = unit.tunnel.startPoint.elevation
    if (!Number.isFinite(minBodyCover)) minBodyCover = 0

    worstExposureMeters = Math.max(worstExposureMeters, maxExposure)
    globalMinBodyCover = Math.min(globalMinBodyCover, minBodyCover)

    return {
      tunnelId: unit.id,
      tunnelName: unit.tunnel.name,
      horizontalLength: Math.round(length),
      startPortalTerrain: Number(startPortals[idx]!.toFixed(2)),
      endPortalTerrain: Number(endPortals[idx]!.toFixed(2)),
      minTerrainElevation: Number(minTerrain.toFixed(2)),
      maxTerrainElevation: Number(maxTerrain.toFixed(2)),
      minBodyCoverMeters: Number(minBodyCover.toFixed(2)),
      maxExposureMeters: Number(maxExposure.toFixed(2)),
      exposedSampleCount: exposedCount,
      totalSampleCount: samples.length,
      samples,
    }
  })

  return {
    reports,
    hasAnyExposure: worstExposureMeters > 0.05,
    worstExposureMeters: Number(worstExposureMeters.toFixed(2)),
    minBodyCoverMeters: Number((Number.isFinite(globalMinBodyCover) ? globalMinBodyCover : 0).toFixed(2)),
    terrainAvailable,
  }
}

/**
 * 基于真实地形剖面一键标定整组隧道群的安全埋深高程：
 * - 强制开启平纵分离（linear）且限制全线纵坡在 ±maxGradePercent（默认 3%）内；
 * - 保证每一座隧道的洞身中段最小覆土埋深 >= minSafeCoverMeters（默认 6m），彻底消除破土穿模；
 * - 在不破土的前提下尽量贴近首末洞口地形高度，并同步拉平所有连接段控制点。
 */
export async function calibrateTunnelGroupToTerrain(
  viewer: Viewer,
  doc: TunnelSceneDocument,
  options: {
    minSafeCoverMeters?: number
    maxGradePercent?: number
  } = {},
): Promise<CalibratedGroupTerrainResult | null> {
  const minSafeCover = Math.max(2, options.minSafeCoverMeters ?? 6)
  const maxGrade = Math.max(0.5, Math.min(5, options.maxGradePercent ?? 3.0))

  const inspection = await inspectTunnelGroupTerrainProfile(viewer, doc, { sampleStepMeters: 20 })
  if (!inspection.terrainAvailable || inspection.reports.length === 0) {
    return null
  }

  const sourceTunnels =
    doc.group?.tunnels && doc.group.tunnels.length > 0
      ? doc.group.tunnels
      : [
          {
            id: doc.id,
            tunnel: doc.tunnel,
            wall: doc.wall,
            facilities: doc.facilities,
            devices: doc.devices ?? [],
          },
        ]
  const sourceConnectors = doc.group?.connectors ?? []

  const nextTunnels = sourceTunnels.map(
    u => JSON.parse(JSON.stringify(u)) as TunnelUnitDocument,
  )
  const nextConnectors = sourceConnectors.map(
    c => JSON.parse(JSON.stringify(c)) as TunnelConnectorConfig,
  )

  // 1. 计算各座隧道沿整条走廊的累计水平起止里程
  const startStations: number[] = []
  const endStations: number[] = []
  let cursorS = 0
  for (let i = 0; i < nextTunnels.length; i++) {
    const unit = nextTunnels[i]!
    const align = buildCenterlineAlignment(
      unit.tunnel.startPoint,
      unit.tunnel.endPoint,
      unit.tunnel.controlPoints,
      4,
      { verticalProfileMode: 'linear' },
    )
    startStations.push(cursorS)
    endStations.push(cursorS + align.horizontalLength)
    if (i < nextTunnels.length - 1) {
      const nextUnit = nextTunnels[i + 1]!
      const conn = nextConnectors.find(
        c => c.fromTunnelId === unit.id && c.toTunnelId === nextUnit.id,
      )
      const geom = resolveConnectorGeometry(
        unit.tunnel,
        nextUnit.tunnel,
        conn?.structureType,
        conn?.controlPoints,
      )
      cursorS = endStations[i]! + GROUP_PORTAL_EXTENSION * 2 + geom.actualGapMeters
    }
  }

  const totalSpan = Math.max(1, endStations[endStations.length - 1]! - startStations[0]!)
  const firstReport = inspection.reports[0]!
  const lastReport = inspection.reports[inspection.reports.length - 1]!

  // 2. 用首末洞口地形估算理想主线纵坡，并严格钳制在公路隧道规范纵坡内
  const rawGradePercent =
    ((lastReport.endPortalTerrain - firstReport.startPortalTerrain) / totalSpan) * 100
  const clampedGradePercent = Math.max(-maxGrade, Math.min(maxGrade, rawGradePercent))
  const slope = clampedGradePercent / 100

  // 3. 在该纵坡下，求满足所有洞身中段（10% ~ 90%）零破土穿模的最大允许起点高程
  let maxAllowedStartElev = firstReport.startPortalTerrain
  inspection.reports.forEach((report, idx) => {
    const unit = nextTunnels[idx]!
    const baseS = startStations[idx]!
    const crownClearance = (unit.wall.archCrownHeight || 8.0) + LINING_OUTER_MARGIN
    for (const s of report.samples) {
      const ratio = report.horizontalLength > 1e-3 ? s.station / report.horizontalLength : 0.5
      if (ratio < 0.1 || ratio > 0.9) continue
      const globalS = baseS + s.station
      const requiredStartElev = s.terrainElevation - crownClearance - minSafeCover - globalS * slope
      if (requiredStartElev < maxAllowedStartElev) {
        maxAllowedStartElev = requiredStartElev
      }
    }
  })

  const startElevation = Number(maxAllowedStartElev.toFixed(2))
  const elevAt = (globalS: number): number =>
    Number((startElevation + globalS * slope).toFixed(2))

  // 4. 回写所有隧道起止高程与中间控制点高程，并强制开启平纵分离
  for (let i = 0; i < nextTunnels.length; i++) {
    const unit = nextTunnels[i]!
    unit.tunnel.verticalProfileMode = 'linear'
    unit.tunnel.startPoint = {
      ...unit.tunnel.startPoint,
      elevation: elevAt(startStations[i]!),
    }
    unit.tunnel.endPoint = {
      ...unit.tunnel.endPoint,
      elevation: elevAt(endStations[i]!),
    }
    if (unit.tunnel.controlPoints && unit.tunnel.controlPoints.length > 0) {
      unit.tunnel.controlPoints = flattenControlPointElevations(
        unit.tunnel.startPoint,
        unit.tunnel.endPoint,
        unit.tunnel.controlPoints,
      )
    }
  }

  // 5. 同步拉平所有连接段的中间控制点高程
  const unitMap = new Map(nextTunnels.map(u => [u.id, u]))
  for (const conn of nextConnectors) {
    if (!conn.controlPoints || conn.controlPoints.length === 0) continue
    const fromUnit = unitMap.get(conn.fromTunnelId)
    const toUnit = unitMap.get(conn.toTunnelId)
    if (!fromUnit || !toUnit) continue
    const geom = resolveConnectorGeometry(fromUnit.tunnel, toUnit.tunnel, conn.structureType)
    conn.controlPoints = flattenControlPointElevations(
      geom.startGeo,
      geom.endGeo,
      conn.controlPoints,
    )
  }

  // 计算标定后的最小理论埋深
  let afterMinCover = Infinity
  inspection.reports.forEach((report, idx) => {
    const unit = nextTunnels[idx]!
    const baseS = startStations[idx]!
    const crownClearance = (unit.wall.archCrownHeight || 8.0) + LINING_OUTER_MARGIN
    for (const s of report.samples) {
      const ratio = report.horizontalLength > 1e-3 ? s.station / report.horizontalLength : 0.5
      if (ratio < 0.1 || ratio > 0.9) continue
      const newRoad = elevAt(baseS + s.station)
      const cover = s.terrainElevation - (newRoad + crownClearance)
      if (cover < afterMinCover) afterMinCover = cover
    }
  })

  return {
    tunnels: nextTunnels,
    connectors: nextConnectors,
    gradePercent: Number(clampedGradePercent.toFixed(3)),
    startElevation,
    endElevation: elevAt(endStations[endStations.length - 1]!),
    minSafeCoverMeters: minSafeCover,
    beforeWorstExposure: inspection.worstExposureMeters,
    afterMinCover: Number((Number.isFinite(afterMinCover) ? afterMinCover : minSafeCover).toFixed(2)),
  }
}
