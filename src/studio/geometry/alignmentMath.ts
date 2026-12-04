import type { GeoPoint, TunnelBodyConfig, TunnelBoreConfig, VerticalProfileMode } from '../schema/tunnelSchema'
import { buildCenterlineAlignment } from './centerlineMath.ts'

const EARTH_RADIUS_METERS = 6_378_137
const DEG_TO_RAD = Math.PI / 180
const RAD_TO_DEG = 180 / Math.PI

/** 由起止经纬度高程（及可选中线控制点）解算出的隧道轴线几何指标 */
export interface TunnelAlignmentMetrics {
  /** 水平投影总长度（米，弯曲时为真实曲线弧长） */
  horizontalLength: number
  /** 空间斜距全长（米） */
  slopeLength: number
  /** 起点/主方位角（度，正北为 0°，顺时针 0 ~ 360°） */
  headingDeg: number
  /** 终点切线方位角（度，直线时与 headingDeg 相同） */
  endHeadingDeg: number
  /** 平均纵坡坡度（%，正值上坡，负值下坡） */
  gradePercent: number
  /** 最大局部纵坡绝对值（%） */
  maxAbsGradePercent: number
  /** 起止点高差（米） */
  elevationDelta: number
  /** 隧道曲线中点经纬度与高程 */
  midpoint: GeoPoint
  /** 是否为弯曲中线 */
  isCurved: boolean
  /** 最小平面弯曲半径（米，直线为 Infinity） */
  minCurveRadius: number
  /** 中间控制点数量 */
  controlPointCount: number
}

/**
 * 基于起止经纬度高程（及可选中间控制点），解算隧道轴线几何指标。
 * - 无控制点时为标准直线解算，保持旧版兼容；
 * - 含控制点时按向心 Catmull-Rom 样条弧长精确计算曲线长度、起止切线方位角与最小弯曲半径。
 */
export function computeAlignmentMetrics(
  start: GeoPoint,
  end: GeoPoint,
  controlPoints?: readonly GeoPoint[],
  verticalProfileMode: VerticalProfileMode = 'linear',
): TunnelAlignmentMetrics {
  if (controlPoints && controlPoints.length > 0) {
    const alignment = buildCenterlineAlignment(start, end, controlPoints, 2, {
      verticalProfileMode,
    })
    return {
      horizontalLength: alignment.horizontalLength,
      slopeLength: alignment.slopeLength,
      headingDeg: alignment.startHeadingDeg,
      endHeadingDeg: alignment.endHeadingDeg,
      gradePercent: alignment.averageGradePercent,
      maxAbsGradePercent: alignment.maxAbsGradePercent,
      elevationDelta: alignment.elevationDelta,
      midpoint: alignment.midpoint,
      isCurved: alignment.isCurved,
      minCurveRadius: alignment.minCurveRadius,
      controlPointCount: controlPoints.length,
    }
  }

  const meanLatRad = ((start.latitude + end.latitude) * 0.5) * DEG_TO_RAD
  const deltaLatRad = (end.latitude - start.latitude) * DEG_TO_RAD
  const deltaLonRad = (end.longitude - start.longitude) * DEG_TO_RAD

  const east = deltaLonRad * Math.cos(meanLatRad) * EARTH_RADIUS_METERS
  const north = deltaLatRad * EARTH_RADIUS_METERS
  const horizontalLength = Math.hypot(east, north)
  const elevationDelta = end.elevation - start.elevation
  const slopeLength = Math.hypot(horizontalLength, elevationDelta)

  // 方位角：北为 0°，东为 90°
  const rawHeading = Math.atan2(east, north) * RAD_TO_DEG
  const headingDeg = ((rawHeading % 360) + 360) % 360
  const gradePercent = horizontalLength > 1e-3 ? (elevationDelta / horizontalLength) * 100 : 0

  return {
    horizontalLength: Number(horizontalLength.toFixed(2)),
    slopeLength: Number(slopeLength.toFixed(2)),
    headingDeg: Number(headingDeg.toFixed(2)),
    endHeadingDeg: Number(headingDeg.toFixed(2)),
    gradePercent: Number(gradePercent.toFixed(3)),
    maxAbsGradePercent: Number(Math.abs(gradePercent).toFixed(3)),
    elevationDelta: Number(elevationDelta.toFixed(2)),
    midpoint: {
      longitude: Number(((start.longitude + end.longitude) * 0.5).toFixed(6)),
      latitude: Number(((start.latitude + end.latitude) * 0.5).toFixed(6)),
      elevation: Number(((start.elevation + end.elevation) * 0.5).toFixed(2)),
    },
    isCurved: false,
    minCurveRadius: Infinity,
    controlPointCount: 0,
  }
}

/** 快捷计算整条隧道配置（含中间控制点与纵断面模式）的轴线几何指标 */
export function computeTunnelAlignmentMetrics(
  tunnel: Pick<TunnelBodyConfig, 'startPoint' | 'endPoint' | 'controlPoints' | 'verticalProfileMode'>,
): TunnelAlignmentMetrics {
  return computeAlignmentMetrics(
    tunnel.startPoint,
    tunnel.endPoint,
    tunnel.controlPoints,
    tunnel.verticalProfileMode ?? 'linear',
  )
}

/**
 * 根据起点坐标、水平长度、方位角与纵坡反算终点经纬度高程。
 * 用于在编辑器中快捷调整隧道长度或方位角。
 */
export function computeEndPointFromVector(
  start: GeoPoint,
  horizontalLength: number,
  headingDeg: number,
  gradePercent: number,
): GeoPoint {
  const headingRad = headingDeg * DEG_TO_RAD
  const east = horizontalLength * Math.sin(headingRad)
  const north = horizontalLength * Math.cos(headingRad)

  const startLatRad = start.latitude * DEG_TO_RAD
  const deltaLatDeg = (north / EARTH_RADIUS_METERS) * RAD_TO_DEG
  const deltaLonDeg = (east / (EARTH_RADIUS_METERS * Math.max(Math.cos(startLatRad), 1e-5))) * RAD_TO_DEG

  return {
    longitude: Number((start.longitude + deltaLonDeg).toFixed(6)),
    latitude: Number((start.latitude + deltaLatDeg).toFixed(6)),
    elevation: Number((start.elevation + (horizontalLength * gradePercent) / 100).toFixed(2)),
  }
}

/** 计算单个洞筒的净路面总宽（米） */
export function getBoreRoadWidth(bore: TunnelBoreConfig): number {
  return Number((bore.laneCount * bore.laneWidth).toFixed(2))
}

/** 计算单个洞筒的内部净宽（路面宽 + 两侧检修道） */
export function getBoreClearWidth(bore: TunnelBoreConfig, sidewalkWidth: number): number {
  return Number((getBoreRoadWidth(bore) + sidewalkWidth * 2).toFixed(2))
}

/** 将米制桩号格式化为标准公路桩号（例如 10320 -> K10+320，支持小数米） */
export function formatChainage(meters: number): string {
  const safe = Number.isFinite(meters) ? Math.round(meters * 10) / 10 : 0
  if (safe < 0) return `K0${safe}`
  const km = Math.floor(safe / 1000)
  const remainder = Math.round((safe - km * 1000) * 10) / 10
  const intPart = Math.floor(remainder)
  const fracPart = Math.round((remainder - intPart) * 10)
  const base = `K${km}+${String(intPart).padStart(3, '0')}`
  return fracPart > 0 ? `${base}.${fracPart}` : base
}

/**
 * 解析公路桩号字符串为米制数值：
 * - 支持 `K10+120`、`k10+120.5`、`ZK10+050`、`YK10+050`、`10+120`
 * - 也支持直接输入纯米数（如 `10120`）
 */
export function parseChainage(input: string): number | null {
  const trimmed = input.trim().toUpperCase()
  if (!trimmed) return null

  const kmMatch = trimmed.match(/^(?:[A-Z]{0,2})?(\d+)\s*\+\s*(\d+(?:\.\d+)?)$/)
  if (kmMatch) {
    const km = Number(kmMatch[1])
    const m = Number(kmMatch[2])
    if (Number.isFinite(km) && Number.isFinite(m)) {
      return km * 1000 + m
    }
  }

  const numeric = Number(trimmed.replace(/^[A-Z]+/, ''))
  return Number.isFinite(numeric) ? numeric : null
}

/** 解析隧道起点与终点引道长度（米，向后兼容旧存档，默认各 240m，范围 60 ~ 1000m） */
export function resolveApproachLengths(
  tunnel?: { startApproachLength?: number; endApproachLength?: number } | null,
): { start: number; end: number } {
  const clamp = (v: number | undefined) => {
    const num = typeof v === 'number' && Number.isFinite(v) ? v : 240
    return Math.max(60, Math.min(1000, Math.round(num)))
  }
  return {
    start: clamp(tunnel?.startApproachLength),
    end: clamp(tunnel?.endApproachLength),
  }
}

/** 获取洞筒行车方向的中文标签 */
export function getBoreDirectionLabel(direction: TunnelBoreConfig['direction']): string {
  switch (direction) {
    case 'upbound':
      return '上行'
    case 'downbound':
      return '下行'
    case 'bidirectional':
      return '双向'
  }
}
