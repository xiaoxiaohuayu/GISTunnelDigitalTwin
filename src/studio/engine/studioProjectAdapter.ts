import { Cartesian3, Math as CesiumMath, Matrix3, Matrix4, Transforms } from 'cesium'
import type {
  AssetRecord,
  BoreConfig,
  MouthName,
  PassageRecord,
  PortalAccessConfig,
  TunnelProject,
} from '../../engines/projectConfig'
import { projectSurvey } from '../../engines/projectSurvey'
import { PROFILE_HALF, profileLateral } from '../../engines/sectionProfile'
import type { TunnelSurvey, TunnelWorldProjection } from '../../types/tunnel'
import type {
  ParkingBayFacility,
  PedestrianPassageFacility,
  TunnelBoreConfig,
  TunnelSceneDocument,
  VehiclePassageFacility,
} from '../schema/tunnelSchema'
import { buildCenterlineAlignment, type CenterlineAlignment } from '../geometry/centerlineMath'
import {
  GROUP_PORTAL_EXTENSION,
  resolveConnectorGeometry,
  type ResolvedConnectorGeometry,
} from '../geometry/tunnelGroupMath'

export interface AdaptedTunnelScene {
  project: TunnelProject
  survey: TunnelSurvey
  alignment: CenterlineAlignment
  length: number
}

function buildBoreLanes(bore: TunnelBoreConfig): BoreConfig['lanes'] {
  const count = Math.max(1, Math.min(6, Math.round(bore.laneCount)))
  return Array.from({ length: count }, (_, index) => {
    let direction: 1 | -1 = 1
    if (bore.direction === 'downbound') {
      direction = -1
    } else if (bore.direction === 'bidirectional') {
      direction = index < count / 2 ? -1 : 1
    }
    return {
      id: `${bore.id}-lane-${index + 1}`,
      direction,
    }
  })
}

interface AdjacentConnectorCurves {
  prevGeom?: ResolvedConnectorGeometry
  nextGeom?: ResolvedConnectorGeometry
}

function resolveAdjacentConnectorCurves(doc: TunnelSceneDocument): AdjacentConnectorCurves {
  const group = doc.group
  if (!group || group.tunnels.length <= 1) return {}
  const activeId = group.activeTunnelId
  const activeUnit = group.tunnels.find(t => t.id === activeId)
  if (!activeUnit) return {}

  const result: AdjacentConnectorCurves = {}
  const prevConn = group.connectors.find(c => c.toTunnelId === activeId && c.visible)
  if (prevConn) {
    const fromUnit = group.tunnels.find(t => t.id === prevConn.fromTunnelId)
    if (fromUnit) {
      const geom = resolveConnectorGeometry(
        fromUnit.tunnel,
        activeUnit.tunnel,
        prevConn.structureType,
        prevConn.controlPoints,
      )
      if (!geom.isZeroGap) result.prevGeom = geom
    }
  }

  const nextConn = group.connectors.find(c => c.fromTunnelId === activeId && c.visible)
  if (nextConn) {
    const toUnit = group.tunnels.find(t => t.id === nextConn.toTunnelId)
    if (toUnit) {
      const geom = resolveConnectorGeometry(
        activeUnit.tunnel,
        toUnit.tunnel,
        nextConn.structureType,
        nextConn.controlPoints,
      )
      if (!geom.isZeroGap) result.nextGeom = geom
    }
  }
  return result
}

/**
 * 基于弯曲中线构建完整的 TunnelSurvey：
 * - 所有洞筒沿同一套无翻转平行移动公路标架平行偏移，保证双洞等距、横洞对齐、断面无拧转；
 * - 若隧道起/终点接入了隧道群弯曲连接段，洞外延伸坐标（s < -60 或 s > length + 60）自动顺接连接段曲线，
 *   确保洞口防雨棚、入口标牌、交通标志与洞外设备全部严格跟随弯曲连接段道路走；
 * - 提供 frameAt / sampleAt / projectWorldPoint，使洞口、设备、车辆、标尺、Gizmo 与相机全部跟随弯曲中线。
 */
function buildCurvedSurvey(
  project: TunnelProject,
  alignment: CenterlineAlignment,
  adjacent: AdjacentConnectorCurves = {},
): TunnelSurvey {
  const origin = project.origin
  const originEnuFrame = Transforms.eastNorthUpToFixedFrame(
    Cartesian3.fromDegrees(origin.longitude, origin.latitude, origin.elevation),
  )
  const invOriginEnuFrame = Matrix4.inverse(originEnuFrame, new Matrix4())
  const length = alignment.horizontalLength
  const startPortalS = -GROUP_PORTAL_EXTENSION
  const endPortalS = length + GROUP_PORTAL_EXTENSION

  const evalExternal = (
    s: number,
    totalLateral: number,
    z: number,
  ): { ecef: { x: number; y: number; z: number }; headingDeg: number; gradePercent: number } | null => {
    if (adjacent.nextGeom && s > endPortalS) {
      return adjacent.nextGeom.evaluateAtDistance(s - endPortalS, totalLateral, z)
    }
    if (adjacent.prevGeom && s < startPortalS) {
      const distFromStart = adjacent.prevGeom.actualGapMeters - (startPortalS - s)
      return adjacent.prevGeom.evaluateAtDistance(distFromStart, totalLateral, z)
    }
    return null
  }

  const actualPointAt = (tube: number, s: number, y = 0, z = 0): Cartesian3 => {
    const bore = project.bores[tube] ?? project.bores[0]!
    const ext = evalExternal(s, -bore.offset + y, z)
    if (ext) {
      return new Cartesian3(ext.ecef.x, ext.ecef.y, ext.ecef.z)
    }
    const enu = alignment.pointEnuAt(s, -bore.offset + y, z)
    return Matrix4.multiplyByPoint(originEnuFrame, new Cartesian3(enu.e, enu.n, enu.u), new Cartesian3())
  }

  const profileY = (tube: number, y: number): number => {
    const bore = project.bores[tube] ?? project.bores[0]!
    const half = (bore.lanes.length * bore.laneWidth) / 2
    return profileLateral(y, half, project.section?.templateHalf ?? PROFILE_HALF)
  }

  const pointAt = (tube: number, s: number, y = 0, z = 0): Cartesian3 =>
    actualPointAt(tube, s, profileY(tube, y), z)

  const frameAt = (station: number, point: Cartesian3): Matrix4 => {
    const ext = evalExternal(station, 0, 0)
    const headingDeg = ext ? ext.headingDeg : alignment.evaluateAt(station).headingDeg
    return Matrix4.multiply(
      Transforms.eastNorthUpToFixedFrame(point),
      Matrix4.fromRotationTranslation(Matrix3.fromRotationZ(CesiumMath.toRadians(90 - headingDeg))),
      new Matrix4(),
    )
  }

  const sampleAt = (station: number) => {
    const ext = evalExternal(station, 0, 0)
    if (ext) {
      return {
        station,
        headingDeg: ext.headingDeg,
        gradePercent: ext.gradePercent,
        curvature: 0,
        superelevationRad: 0,
      }
    }
    const ev = alignment.evaluateAt(station)
    return {
      station: ev.station,
      headingDeg: ev.headingDeg,
      gradePercent: ev.gradePercent,
      curvature: ev.curvature,
      superelevationRad: ev.superelevationRad,
    }
  }

  const projectWorldPoint = (worldPoint: Cartesian3, tubeHint?: number): TunnelWorldProjection | null => {
    const localEnu = Matrix4.multiplyByPoint(invOriginEnuFrame, worldPoint, new Cartesian3())
    const proj = alignment.projectEnuPoint({ e: localEnu.x, n: localEnu.y, u: localEnu.z })
    if (project.bores.length === 0) return null

    if (tubeHint !== undefined && tubeHint >= 0 && tubeHint < project.bores.length) {
      const bore = project.bores[tubeHint]!
      const lateral = proj.centerLateral + bore.offset
      return {
        tube: tubeHint,
        station: proj.station,
        lateral,
        height: proj.height,
        distanceSq: lateral * lateral + proj.height * proj.height,
        headingDeg: proj.headingDeg,
        gradePercent: proj.gradePercent,
      }
    }

    let bestTube = 0
    let bestLateral = 0
    let bestDistSq = Infinity
    for (let i = 0; i < project.bores.length; i++) {
      const bore = project.bores[i]!
      const lateral = proj.centerLateral + bore.offset
      const distSq = lateral * lateral + proj.height * proj.height
      if (distSq < bestDistSq) {
        bestDistSq = distSq
        bestTube = i
        bestLateral = lateral
      }
    }
    return {
      tube: bestTube,
      station: proj.station,
      lateral: bestLateral,
      height: proj.height,
      distanceSq: bestDistSq,
      headingDeg: proj.headingDeg,
      gradePercent: proj.gradePercent,
    }
  }

  // 为每条洞筒生成沿曲线均匀分布的中心线点列
  const sampleCount = Math.max(2, Math.min(240, Math.ceil(length / 10)))
  const tubes = project.bores.map((_, tubeIdx) => {
    const pts: Cartesian3[] = []
    for (let i = 0; i <= sampleCount; i++) {
      pts.push(actualPointAt(tubeIdx, (length * i) / sampleCount, 0, 0))
    }
    return pts
  })

  // 隧道整体中心取全部洞筒中点均值，确保总览相机居中对准弯曲双洞
  const centerEnu = alignment.evaluateAt(length * 0.5).enu
  const center = Matrix4.multiplyByPoint(
    originEnuFrame,
    new Cartesian3(centerEnu.e, centerEnu.n, centerEnu.u),
    new Cartesian3(),
  )

  return {
    project,
    heading: alignment.startHeadingDeg,
    length,
    grade: alignment.averageGradePercent,
    minCover: 0,
    boreNames: project.bores.map(b => b.name),
    tubes,
    center,
    actualPointAt,
    profileY,
    pointAt,
    isCurved: alignment.isCurved,
    minCurveRadius: alignment.minCurveRadius,
    frameAt,
    sampleAt,
    projectWorldPoint,
  }
}

/**
 * 将新版可扩展场景文档（TunnelSceneDocument）适配为高保真渲染管线所需的 TunnelProject 与 TunnelSurvey。
 *
 * 优势：
 * - 完整保留 GLB 拱形洞门、PBR 混凝土衬砌、横洞拱形开孔、平滑停车带加宽与洞口联络通道；
 * - 当存在中线控制点时，自动切换为弯曲中线扫掠与局部标架定位，直线时与原版行为完全一致。
 */
export function adaptStudioDocToSurvey(doc: TunnelSceneDocument): AdaptedTunnelScene {
  const { tunnel, facilities } = doc
  const alignment = buildCenterlineAlignment(tunnel.startPoint, tunnel.endPoint, tunnel.controlPoints, 2, {
    verticalProfileMode: tunnel.verticalProfileMode ?? 'linear',
  })
  const horizontalLength = Math.max(80, Math.round(alignment.horizontalLength))

  // 保留全部可见洞筒（支持单洞、双洞及三洞及以上多洞扩展）
  const visibleBores = tunnel.bores.filter(bore => bore.visible)
  const activeBores = visibleBores.length > 0 ? visibleBores : tunnel.bores

  const bores: BoreConfig[] = activeBores.map(bore => ({
    id: bore.id,
    name: bore.name,
    start: bore.startChainage,
    end: bore.startChainage + horizontalLength,
    offset: bore.lateralOffset,
    laneWidth: Math.max(2.5, Math.min(4.5, bore.laneWidth)),
    lanes: buildBoreLanes(bore),
  }))

  // 1. 每个洞筒的起止洞口独立门头题字（优先取洞筒独立配置，其次回退隧道主名称）
  const mouths: MouthName[] = []
  for (const bore of activeBores) {
    const startTitle =
      bore.startPortalName?.trim() || tunnel.portalArch.startPortalTitle.trim() || tunnel.name.trim()
    const endTitle =
      bore.endPortalName?.trim() || tunnel.portalArch.endPortalTitle.trim() || tunnel.name.trim()
    if (startTitle) mouths.push({ boreId: bore.id, end: 0, name: startTitle.slice(0, 16) })
    if (endTitle) mouths.push({ boreId: bore.id, end: 1, name: endTitle.slice(0, 16) })
  }

  // 2. 人行横洞与车行横洞 -> passages（驱动衬砌拱形开孔与双洞横洞渲染）
  const passages: PassageRecord[] = facilities
    .filter(
      (f): f is PedestrianPassageFacility | VehiclePassageFacility =>
        f.visible && (f.type === 'pedestrian_passage' || f.type === 'vehicle_passage'),
    )
    .slice(0, 12)
    .map(f => ({
      station: Math.max(10, Math.min(horizontalLength - 10, f.station)),
      vehicle: f.type === 'vehicle_passage',
    }))

  // 3. 紧急停车带 -> layby 资产记录（驱动平滑三次样条加宽与停车带标线）
  const assets: AssetRecord[] = []
  const parkingBays = facilities.filter(
    (f): f is ParkingBayFacility => f.visible && f.type === 'parking_bay',
  )
  for (const bay of parkingBays) {
    const bore = bores.find(b => b.id === bay.boreId) ?? bores[0]
    if (!bore) continue
    assets.push({
      id: bay.id,
      code: bay.id,
      name: bay.name,
      kind: 'layby',
      boreId: bore.id,
      chainage: bore.start + Math.max(45, Math.min(horizontalLength - 45, bay.station)),
      lateral: 0,
      height: 0,
      heading: 0,
    })
  }

  // 4. 关闭 GLB 写死的洞口联络通道，统一由 studioTunnelDetails 渲染可自由三轴移动的联络通道
  const portalAccess: PortalAccessConfig = {
    enabled: false,
    start: -92,
    end: -68,
    halfWidth: 7.5,
  }

  const project: TunnelProject = {
    version: 2,
    id: doc.id,
    name: tunnel.name.trim() || '未命名隧道',
    origin: {
      longitude: tunnel.startPoint.longitude,
      latitude: tunnel.startPoint.latitude,
      elevation: tunnel.startPoint.elevation,
      heading: alignment.startHeadingDeg,
      grade: alignment.averageGradePercent,
    },
    bores,
    assets,
    passages,
    portalAccess,
    mouths,
  }

  const adjacent = resolveAdjacentConnectorCurves(doc)
  const hasAdjacentCurve = Boolean(adjacent.prevGeom || adjacent.nextGeom)

  // 弯曲或接有相邻连接段时统一使用 buildCurvedSurvey（确保洞外防雨棚/标牌/交通标志严格跟随连接段弯曲道路）
  const survey =
    alignment.isCurved || hasAdjacentCurve
      ? buildCurvedSurvey(project, alignment, adjacent)
      : {
          ...projectSurvey(project),
          ...(() => {
            const curved = buildCurvedSurvey(project, alignment, adjacent)
            return {
              isCurved: false,
              minCurveRadius: Infinity,
              frameAt: curved.frameAt,
              sampleAt: curved.sampleAt,
              projectWorldPoint: curved.projectWorldPoint,
            }
          })(),
        }

  return { project, survey, alignment, length: horizontalLength }
}
