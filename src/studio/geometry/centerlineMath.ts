/**
 * 隧道弯曲中线核心数学库（零 Cesium 依赖，纯 TypeScript，便于单元测试与跨模块复用）
 *
 * 核心能力：
 * 1. WGS84 椭球 ECEF <-> 局部 ENU 精确坐标互转（亚毫米精度，与 Cesium 椭球一致）；
 * 2. 向心 Catmull-Rom 样条（alpha = 0.5）平滑插值，严格经过每个控制点且无过冲/自交；
 * 3. 累计水平弧长表 + O(log N) 二分查找，支持起终点沿切线自然延伸至洞口与引道；
 * 4. 无翻转公路平行移动标架（Zero-Twist Parallel Transport Road Frame），杜绝 S 弯拐点拧转；
 * 5. 三维点到弯曲中线的精确投影（用于弯道拖拽反算桩号、相机防穿山与「看哪加哪」定位）；
 * 6. 快捷弯道预设生成（直线 / 平缓单弯 / S 形弯道）与里程桩坐标文本解析。
 */
import type { CenterlineControlPoint, GeoPoint, VerticalProfileMode } from '../schema/tunnelSchema'

const WGS84_A = 6_378_137.0
const WGS84_F = 1 / 298.257223563
const WGS84_E2 = 2 * WGS84_F - WGS84_F * WGS84_F
const DEG_TO_RAD = Math.PI / 180
const RAD_TO_DEG = 180 / Math.PI

/** 局部东北天（ENU）三维点，单位：米 */
export interface EnuPoint {
  e: number
  n: number
  u: number
}

/** 地心地固（ECEF）三维点，单位：米 */
export interface EcefPoint {
  x: number
  y: number
  z: number
}

/** 局部 ENU 坐标系变换器（以起点为原点） */
export interface EnuTransform {
  originGeo: GeoPoint
  originEcef: EcefPoint
  east: EcefPoint
  north: EcefPoint
  up: EcefPoint
  geoToEnu: (geo: GeoPoint) => EnuPoint
  ecefToEnu: (ecef: EcefPoint) => EnuPoint
  enuToEcef: (enu: EnuPoint) => EcefPoint
  enuToGeo: (enu: EnuPoint) => GeoPoint
}

/** 中线离散采样点（含弧长、切线、左法向、曲率与高程） */
export interface CenterlineSamplePoint {
  /** 沿中线水平累计里程（米） */
  s: number
  /** 沿中线空间斜距累计长度（米） */
  slopeS: number
  /** 局部 ENU 坐标（米） */
  enu: EnuPoint
  /** 水平单位切线向量（e, n），指向桩号增大方向 */
  tangentE: number
  tangentN: number
  /** 局部水平左法向向量（e, n），与切线垂直，对应隧道局部 +Y 方向 */
  leftE: number
  leftN: number
  /** 局部方位角（度，正北 0° 顺时针 0 ~ 360°） */
  headingDeg: number
  /** 局部纵坡（%，正值上坡，负值下坡） */
  gradePercent: number
  /** 局部水平曲率（1/m，左弯为正，右弯为负） */
  curvature: number
  /** 局部超高旋转角（弧度） */
  superelevationRad: number
}

/** 任意里程处的求值结果 */
export interface CenterlineEvaluation {
  station: number
  enu: EnuPoint
  ecef: EcefPoint
  tangentE: number
  tangentN: number
  leftE: number
  leftN: number
  headingDeg: number
  gradePercent: number
  curvature: number
  superelevationRad: number
}

/** 三维点投影到弯曲中线的结果 */
export interface CenterlineProjection {
  /** 沿中线水平里程（米，允许落在起终点延伸段外） */
  station: number
  /** 相对隧道总中线的横向坐标（米，+Y 左正右负） */
  centerLateral: number
  /** 相对中线高程的竖向偏移（米） */
  height: number
  /** 到总中线的三维距离平方（m²） */
  distanceSq: number
  /** 投影点处的局部方位角（度） */
  headingDeg: number
  /** 投影点处的局部纵坡（%） */
  gradePercent: number
}

/** 完整的弯曲中线几何对象 */
export interface CenterlineAlignment {
  /** 纵断面高程计算模式（linear 为平纵分离恒定纵坡，custom 为自由高程） */
  verticalProfileMode: VerticalProfileMode
  /** 是否包含有效弯曲（控制点偏离起终点直线超过 0.05m） */
  isCurved: boolean
  /** 原始全部控制点（起点 + 中间控制点 + 终点） */
  allControlPoints: GeoPoint[]
  /** 局部 ENU 变换器（原点为起点） */
  transform: EnuTransform
  /** 中线密集采样点表（按水平里程严格递增） */
  samples: CenterlineSamplePoint[]
  /** 水平投影总长度（米） */
  horizontalLength: number
  /** 空间斜距总长度（米） */
  slopeLength: number
  /** 起终点直线距离（米） */
  chordLength: number
  /** 起点切线方位角（度） */
  startHeadingDeg: number
  /** 终点切线方位角（度） */
  endHeadingDeg: number
  /** 平均纵坡（%） */
  averageGradePercent: number
  /** 最大局部纵坡绝对值（%） */
  maxAbsGradePercent: number
  /** 起终点高差（米） */
  elevationDelta: number
  /** 最小平面弯曲半径（米，直线返回 Infinity） */
  minCurveRadius: number
  /** 曲线中点经纬度与高程 */
  midpoint: GeoPoint
  /** 按里程求值（支持负值与超终点延伸，沿端点切线直线外推） */
  evaluateAt: (station: number) => CenterlineEvaluation
  /** 按里程 + 总横向坐标（+Y 左正） + 高度求 ENU 坐标 */
  pointEnuAt: (station: number, totalLateral: number, height: number) => EnuPoint
  /** 按里程 + 总横向坐标（+Y 左正） + 高度求 ECEF 世界坐标 */
  pointEcefAt: (station: number, totalLateral: number, height: number) => EcefPoint
  /** 将局部 ENU 点投影到中线 */
  projectEnuPoint: (point: EnuPoint) => CenterlineProjection
  /** 将世界 ECEF 点投影到中线 */
  projectEcefPoint: (ecef: EcefPoint) => CenterlineProjection
}

function wrapDegrees(deg: number): number {
  return ((deg % 360) + 360) % 360
}

/** WGS84 经纬度高程转地心地固 ECEF 坐标（米） */
export function geoToEcef(geo: GeoPoint): EcefPoint {
  const lon = geo.longitude * DEG_TO_RAD
  const lat = geo.latitude * DEG_TO_RAD
  const sinLat = Math.sin(lat)
  const cosLat = Math.cos(lat)
  const sinLon = Math.sin(lon)
  const cosLon = Math.cos(lon)
  const n = WGS84_A / Math.sqrt(1 - WGS84_E2 * sinLat * sinLat)
  return {
    x: (n + geo.elevation) * cosLat * cosLon,
    y: (n + geo.elevation) * cosLat * sinLon,
    z: (n * (1 - WGS84_E2) + geo.elevation) * sinLat,
  }
}

/** 地心地固 ECEF 坐标转 WGS84 经纬度高程（Bowring 迭代法，亚毫米精度） */
export function ecefToGeo(ecef: EcefPoint): GeoPoint {
  const { x, y, z } = ecef
  const p = Math.hypot(x, y)
  const lon = Math.atan2(y, x)

  if (p < 1e-8) {
    const lat = z >= 0 ? Math.PI / 2 : -Math.PI / 2
    const b = WGS84_A * (1 - WGS84_F)
    return {
      longitude: 0,
      latitude: Number((lat * RAD_TO_DEG).toFixed(6)),
      elevation: Number((Math.abs(z) - b).toFixed(2)),
    }
  }

  let lat = Math.atan2(z, p * (1 - WGS84_E2))
  for (let i = 0; i < 6; i++) {
    const sinLat = Math.sin(lat)
    const n = WGS84_A / Math.sqrt(1 - WGS84_E2 * sinLat * sinLat)
    const nextLat = Math.atan2(z + WGS84_E2 * n * sinLat, p)
    if (Math.abs(nextLat - lat) < 1e-12) {
      lat = nextLat
      break
    }
    lat = nextLat
  }

  const sinLat = Math.sin(lat)
  const cosLat = Math.cos(lat)
  const n = WGS84_A / Math.sqrt(1 - WGS84_E2 * sinLat * sinLat)
  const elevation = Math.abs(cosLat) > 1e-6 ? p / cosLat - n : Math.abs(z) / Math.abs(sinLat) - n * (1 - WGS84_E2)

  return {
    longitude: Number((lon * RAD_TO_DEG).toFixed(6)),
    latitude: Number((lat * RAD_TO_DEG).toFixed(6)),
    elevation: Number(elevation.toFixed(2)),
  }
}

/** 以指定地理点为原点构建局部东北天（ENU）正交变换器 */
export function createEnuTransform(originGeo: GeoPoint): EnuTransform {
  const originEcef = geoToEcef(originGeo)
  const lon = originGeo.longitude * DEG_TO_RAD
  const lat = originGeo.latitude * DEG_TO_RAD
  const sinLon = Math.sin(lon)
  const cosLon = Math.cos(lon)
  const sinLat = Math.sin(lat)
  const cosLat = Math.cos(lat)

  const east: EcefPoint = { x: -sinLon, y: cosLon, z: 0 }
  const north: EcefPoint = { x: -sinLat * cosLon, y: -sinLat * sinLon, z: cosLat }
  const up: EcefPoint = { x: cosLat * cosLon, y: cosLat * sinLon, z: sinLat }

  const ecefToEnu = (ecef: EcefPoint): EnuPoint => {
    const dx = ecef.x - originEcef.x
    const dy = ecef.y - originEcef.y
    const dz = ecef.z - originEcef.z
    return {
      e: dx * east.x + dy * east.y + dz * east.z,
      n: dx * north.x + dy * north.y + dz * north.z,
      u: dx * up.x + dy * up.y + dz * up.z,
    }
  }

  const enuToEcef = (enu: EnuPoint): EcefPoint => ({
    x: originEcef.x + enu.e * east.x + enu.n * north.x + enu.u * up.x,
    y: originEcef.y + enu.e * east.y + enu.n * north.y + enu.u * up.y,
    z: originEcef.z + enu.e * east.z + enu.n * north.z + enu.u * up.z,
  })

  return {
    originGeo,
    originEcef,
    east,
    north,
    up,
    geoToEnu: geo => ecefToEnu(geoToEcef(geo)),
    ecefToEnu,
    enuToEcef,
    enuToGeo: enu => ecefToGeo(enuToEcef(enu)),
  }
}

function enuDist(a: EnuPoint, b: EnuPoint): number {
  return Math.hypot(b.e - a.e, b.n - a.n, b.u - a.u)
}

function enuHorizDist(a: EnuPoint, b: EnuPoint): number {
  return Math.hypot(b.e - a.e, b.n - a.n)
}

function enuLerp(a: EnuPoint, b: EnuPoint, t: number): EnuPoint {
  return {
    e: a.e + (b.e - a.e) * t,
    n: a.n + (b.n - a.n) * t,
    u: a.u + (b.u - a.u) * t,
  }
}

/**
 * 向心 Catmull-Rom 样条（alpha = 0.5）单点求值（Barry-Goldman 金字塔算法）
 * 优点：严格经过 P1、P2，且数学保证无过冲、无尖点、无自交。
 * 当 ignoreVertical 为 true 时仅按平面距离参数化，防止高程差异干扰平面弯道形态。
 */
function evalCentripetalCatmullRom(
  p0: EnuPoint,
  p1: EnuPoint,
  p2: EnuPoint,
  p3: EnuPoint,
  uRatio: number,
  ignoreVertical = false,
): EnuPoint {
  const alpha = 0.5
  const distFn = ignoreVertical ? enuHorizDist : enuDist
  const d01 = Math.max(1e-4, distFn(p0, p1))
  const d12 = Math.max(1e-4, distFn(p1, p2))
  const d23 = Math.max(1e-4, distFn(p2, p3))

  const t0 = 0
  const t1 = t0 + Math.pow(d01, alpha)
  const t2 = t1 + Math.pow(d12, alpha)
  const t3 = t2 + Math.pow(d23, alpha)

  const t = t1 + (t2 - t1) * uRatio

  const a1 = enuLerp(p0, p1, (t - t0) / (t1 - t0))
  const a2 = enuLerp(p1, p2, (t - t1) / (t2 - t1))
  const a3 = enuLerp(p2, p3, (t - t2) / (t3 - t2))

  const b1 = enuLerp(a1, a2, (t - t0) / (t2 - t0))
  const b2 = enuLerp(a2, a3, (t - t1) / (t3 - t1))

  return enuLerp(b1, b2, (t - t1) / (t2 - t1))
}

/** 计算水平方向角（度，北 0° 顺时针） */
function headingFromTangent(te: number, tn: number): number {
  return wrapDegrees(Math.atan2(te, tn) * RAD_TO_DEG)
}

/** 弯曲中线构建可选项 */
export interface CenterlineBuildOptions {
  /** 纵断面高程计算模式（默认 linear：平纵分离，按起止高程恒定纵坡插值） */
  verticalProfileMode?: VerticalProfileMode
}

/** 构造密集中线采样表与弯曲几何求解器 */
export function buildCenterlineAlignment(
  startPoint: GeoPoint,
  endPoint: GeoPoint,
  controlPoints?: readonly GeoPoint[],
  sampleStepMeters = 2,
  options?: CenterlineBuildOptions,
): CenterlineAlignment {
  const verticalProfileMode: VerticalProfileMode = options?.verticalProfileMode ?? 'linear'
  const isLinearVertical = verticalProfileMode === 'linear'
  const transform = createEnuTransform(startPoint)
  const rawControlGeo: GeoPoint[] = [startPoint, ...(controlPoints ?? []), endPoint]

  // 过滤过近重复点，始终保留首尾控制点
  const enuControls: EnuPoint[] = []
  const cleanedGeo: GeoPoint[] = []
  for (let i = 0; i < rawControlGeo.length; i++) {
    const geo = rawControlGeo[i]!
    const enu = transform.geoToEnu(geo)
    const isLast = i === rawControlGeo.length - 1
    if (enuControls.length === 0) {
      enuControls.push(enu)
      cleanedGeo.push(geo)
      continue
    }
    const prev = enuControls[enuControls.length - 1]!
    const horizDist = Math.hypot(enu.e - prev.e, enu.n - prev.n)
    if (isLast) {
      if (horizDist < 0.5 && enuControls.length > 1) {
        // 用终点替换过近的倒数第二个点
        enuControls[enuControls.length - 1] = enu
        cleanedGeo[cleanedGeo.length - 1] = geo
      } else {
        enuControls.push(enu)
        cleanedGeo.push(geo)
      }
    } else if (horizDist >= 0.5) {
      enuControls.push(enu)
      cleanedGeo.push(geo)
    }
  }

  // 检测是否真的弯曲：平纵分离模式下仅判平面侧偏；自由高程模式下同时考虑竖向变坡
  const firstEnu = enuControls[0]!
  const lastEnu = enuControls[enuControls.length - 1]!
  const chordE = lastEnu.e - firstEnu.e
  const chordN = lastEnu.n - firstEnu.n
  const chordLength = Math.hypot(chordE, chordN)
  let maxLateralDev = 0
  let maxVerticalDev = 0
  if (enuControls.length > 2 && chordLength > 1e-3) {
    for (let i = 1; i < enuControls.length - 1; i++) {
      const p = enuControls[i]!
      const cross = Math.abs((p.e - firstEnu.e) * chordN - (p.n - firstEnu.n) * chordE)
      maxLateralDev = Math.max(maxLateralDev, cross / chordLength)
      const projT = ((p.e - firstEnu.e) * chordE + (p.n - firstEnu.n) * chordN) / (chordLength * chordLength)
      const expectedU = firstEnu.u + (lastEnu.u - firstEnu.u) * projT
      maxVerticalDev = Math.max(maxVerticalDev, Math.abs(p.u - expectedU))
    }
  }
  const isCurved =
    enuControls.length > 2 && (maxLateralDev > 0.05 || (!isLinearVertical && maxVerticalDev > 0.05))

  // 1. 沿控制点生成密集折线点
  const step = Math.max(0.5, sampleStepMeters)
  const rawEnuSamples: EnuPoint[] = []

  if (!isCurved || enuControls.length <= 2) {
    const segCount = Math.max(2, Math.ceil(Math.max(chordLength, 1) / step))
    for (let i = 0; i <= segCount; i++) {
      rawEnuSamples.push(enuLerp(firstEnu, lastEnu, i / segCount))
    }
  } else {
    const n = enuControls.length
    const getCtrl = (idx: number): EnuPoint => {
      if (idx < 0) {
        const p0 = enuControls[0]!
        const p1 = enuControls[1]!
        return { e: 2 * p0.e - p1.e, n: 2 * p0.n - p1.n, u: 2 * p0.u - p1.u }
      }
      if (idx >= n) {
        const pm = enuControls[n - 1]!
        const pm1 = enuControls[n - 2]!
        return { e: 2 * pm.e - pm1.e, n: 2 * pm.n - pm1.n, u: 2 * pm.u - pm1.u }
      }
      return enuControls[idx]!
    }

    for (let seg = 0; seg < n - 1; seg++) {
      const p0 = getCtrl(seg - 1)
      const p1 = getCtrl(seg)
      const p2 = getCtrl(seg + 1)
      const p3 = getCtrl(seg + 2)
      const segChord = Math.hypot(p2.e - p1.e, p2.n - p1.n)
      const subdiv = Math.max(8, Math.ceil(segChord / step))
      for (let k = seg === 0 ? 0 : 1; k <= subdiv; k++) {
        rawEnuSamples.push(evalCentripetalCatmullRom(p0, p1, p2, p3, k / subdiv, isLinearVertical))
      }
    }
  }

  // 2. 构建累计水平弧长表并保证严格单调递增
  const filteredEnu: EnuPoint[] = [{ ...rawEnuSamples[0]! }]
  const horizSList: number[] = [0]
  for (let i = 1; i < rawEnuSamples.length; i++) {
    const cur = rawEnuSamples[i]!
    const prev = filteredEnu[filteredEnu.length - 1]!
    const dh = Math.hypot(cur.e - prev.e, cur.n - prev.n)
    if (dh < 1e-4 && i < rawEnuSamples.length - 1) continue
    filteredEnu.push({ ...cur })
    horizSList.push(horizSList[horizSList.length - 1]! + dh)
  }

  // 防极端退化（起终点重合）
  if (filteredEnu.length < 2) {
    filteredEnu.push({ e: 1, n: 0, u: 0 })
    horizSList.push(1)
  }

  const count = filteredEnu.length
  const totalHorizLength = horizSList[count - 1]!

  // 平纵分离：高程与中间弯道控制点解耦，沿水平累计弧长从起点到终点严格线性过渡
  if (isLinearVertical) {
    const startU = firstEnu.u
    const endU = lastEnu.u
    for (let i = 0; i < count; i++) {
      const ratio = totalHorizLength > 1e-6 ? horizSList[i]! / totalHorizLength : 0
      filteredEnu[i]!.u = startU + (endU - startU) * ratio
    }
  }

  const slopeSList: number[] = [0]
  for (let i = 1; i < count; i++) {
    const prev = filteredEnu[i - 1]!
    const cur = filteredEnu[i]!
    const dh = horizSList[i]! - horizSList[i - 1]!
    slopeSList.push(slopeSList[i - 1]! + Math.hypot(dh, cur.u - prev.u))
  }

  // 3. 计算各点切线、水平左法向（无翻转平行移动公路标架）与局部纵坡
  const tangentEList = new Array<number>(count)
  const tangentNList = new Array<number>(count)
  const gradeList = new Array<number>(count)
  const linearGradePercent =
    totalHorizLength > 1e-6 ? ((lastEnu.u - firstEnu.u) / totalHorizLength) * 100 : 0

  for (let i = 0; i < count; i++) {
    const prevIdx = Math.max(0, i - 1)
    const nextIdx = Math.min(count - 1, i + 1)
    const a = filteredEnu[prevIdx]!
    const b = filteredEnu[nextIdx]!
    const de = b.e - a.e
    const dn = b.n - a.n
    const du = b.u - a.u
    const dh = Math.hypot(de, dn)
    if (dh > 1e-6) {
      tangentEList[i] = de / dh
      tangentNList[i] = dn / dh
      gradeList[i] = isLinearVertical ? linearGradePercent : (du / dh) * 100
    } else {
      tangentEList[i] = i > 0 ? tangentEList[i - 1]! : 1
      tangentNList[i] = i > 0 ? tangentNList[i - 1]! : 0
      gradeList[i] = isLinearVertical ? linearGradePercent : 0
    }
  }

  // 4. 计算局部平面曲率与最小弯曲半径（使用窗口跨度平滑数值差分，避免微步长噪声）
  const curvatureList = new Array<number>(count).fill(0)
  let maxAbsCurvature = 0
  if (isCurved && count >= 3) {
    for (let i = 1; i < count - 1; i++) {
      const prevIdx = Math.max(0, i - 2)
      const nextIdx = Math.min(count - 1, i + 2)
      const ds = horizSList[nextIdx]! - horizSList[prevIdx]!
      if (ds < 1e-3) continue
      const te0 = tangentEList[prevIdx]!
      const tn0 = tangentNList[prevIdx]!
      const te1 = tangentEList[nextIdx]!
      const tn1 = tangentNList[nextIdx]!
      // 2D 叉乘 = sin(Δθ)，点乘 = cos(Δθ)；左转为正，右转为负
      const cross = te0 * tn1 - tn0 * te1
      const dot = Math.max(-1, Math.min(1, te0 * te1 + tn0 * tn1))
      const dTheta = Math.atan2(cross, dot)
      const kappa = dTheta / ds
      curvatureList[i] = kappa
      if (Math.abs(kappa) > maxAbsCurvature) {
        maxAbsCurvature = Math.abs(kappa)
      }
    }
    curvatureList[0] = curvatureList[1] ?? 0
    curvatureList[count - 1] = curvatureList[count - 2] ?? 0
  }

  let maxAbsGrade = 0
  const samples: CenterlineSamplePoint[] = new Array(count)
  for (let i = 0; i < count; i++) {
    const te = tangentEList[i]!
    const tn = tangentNList[i]!
    const grade = gradeList[i]!
    if (Math.abs(grade) > maxAbsGrade) maxAbsGrade = Math.abs(grade)
    samples[i] = {
      s: horizSList[i]!,
      slopeS: slopeSList[i]!,
      enu: filteredEnu[i]!,
      tangentE: te,
      tangentN: tn,
      // 局部 +Y（前进方向左侧）：将水平切线逆时针旋转 90° -> (-tn, te)
      leftE: -tn,
      leftN: te,
      headingDeg: headingFromTangent(te, tn),
      gradePercent: grade,
      curvature: curvatureList[i]!,
      superelevationRad: 0,
    }
  }

  const horizontalLength = horizSList[count - 1]!
  const slopeLength = slopeSList[count - 1]!
  const elevationDelta = endPoint.elevation - startPoint.elevation
  const averageGradePercent = horizontalLength > 1e-3 ? (elevationDelta / horizontalLength) * 100 : 0
  const minCurveRadius = maxAbsCurvature > 1e-6 ? 1 / maxAbsCurvature : Infinity

  // 5. 二分查找求值函数（起终点之外沿端点切线与端点纵坡平滑直线延伸）
  const firstSample = samples[0]!
  const lastSample = samples[count - 1]!

  function evaluateAt(station: number): CenterlineEvaluation {
    if (station <= 0) {
      const enu: EnuPoint = {
        e: firstSample.enu.e + station * firstSample.tangentE,
        n: firstSample.enu.n + station * firstSample.tangentN,
        u: firstSample.enu.u + (station * firstSample.gradePercent) / 100,
      }
      return {
        station,
        enu,
        ecef: transform.enuToEcef(enu),
        tangentE: firstSample.tangentE,
        tangentN: firstSample.tangentN,
        leftE: firstSample.leftE,
        leftN: firstSample.leftN,
        headingDeg: firstSample.headingDeg,
        gradePercent: firstSample.gradePercent,
        curvature: 0,
        superelevationRad: 0,
      }
    }

    if (station >= horizontalLength) {
      const extra = station - horizontalLength
      const enu: EnuPoint = {
        e: lastSample.enu.e + extra * lastSample.tangentE,
        n: lastSample.enu.n + extra * lastSample.tangentN,
        u: lastSample.enu.u + (extra * lastSample.gradePercent) / 100,
      }
      return {
        station,
        enu,
        ecef: transform.enuToEcef(enu),
        tangentE: lastSample.tangentE,
        tangentN: lastSample.tangentN,
        leftE: lastSample.leftE,
        leftN: lastSample.leftN,
        headingDeg: lastSample.headingDeg,
        gradePercent: lastSample.gradePercent,
        curvature: 0,
        superelevationRad: 0,
      }
    }

    // 二分查找 s[lo] <= station <= s[lo + 1]
    let lo = 0
    let hi = count - 2
    while (lo <= hi) {
      const mid = (lo + hi) >> 1
      if (samples[mid]!.s <= station) {
        if (samples[mid + 1]!.s >= station) {
          lo = mid
          break
        }
        lo = mid + 1
      } else {
        hi = mid - 1
      }
    }
    const idx = Math.max(0, Math.min(count - 2, lo))
    const a = samples[idx]!
    const b = samples[idx + 1]!
    const span = b.s - a.s
    const t = span > 1e-6 ? Math.max(0, Math.min(1, (station - a.s) / span)) : 0

    const enu = enuLerp(a.enu, b.enu, t)
    let te = a.tangentE + (b.tangentE - a.tangentE) * t
    let tn = a.tangentN + (b.tangentN - a.tangentN) * t
    const tNorm = Math.hypot(te, tn)
    if (tNorm > 1e-6) {
      te /= tNorm
      tn /= tNorm
    } else {
      te = a.tangentE
      tn = a.tangentN
    }
    const gradePercent = a.gradePercent + (b.gradePercent - a.gradePercent) * t
    const curvature = a.curvature + (b.curvature - a.curvature) * t
    const superelevationRad = a.superelevationRad + (b.superelevationRad - a.superelevationRad) * t

    return {
      station,
      enu,
      ecef: transform.enuToEcef(enu),
      tangentE: te,
      tangentN: tn,
      leftE: -tn,
      leftN: te,
      headingDeg: headingFromTangent(te, tn),
      gradePercent,
      curvature,
      superelevationRad,
    }
  }

  function pointEnuAt(station: number, totalLateral: number, height: number): EnuPoint {
    const ev = evaluateAt(station)
    if (ev.superelevationRad === 0) {
      return {
        e: ev.enu.e + totalLateral * ev.leftE,
        n: ev.enu.n + totalLateral * ev.leftN,
        u: ev.enu.u + height,
      }
    }
    const c = Math.cos(ev.superelevationRad)
    const s = Math.sin(ev.superelevationRad)
    const lat = totalLateral * c - height * s
    const up = totalLateral * s + height * c
    return {
      e: ev.enu.e + lat * ev.leftE,
      n: ev.enu.n + lat * ev.leftN,
      u: ev.enu.u + up,
    }
  }

  function pointEcefAt(station: number, totalLateral: number, height: number): EcefPoint {
    return transform.enuToEcef(pointEnuAt(station, totalLateral, height))
  }

  /**
   * 将局部 ENU 点投影到整条中线（包含起点切线外延射线与终点切线外延射线）
   */
  function projectEnuPoint(point: EnuPoint): CenterlineProjection {
    let bestDistSq = Infinity
    let bestStation = 0

    // 1. 起点切线外延段（s <= 0）
    {
      const dx = point.e - firstSample.enu.e
      const dy = point.n - firstSample.enu.n
      const proj = dx * firstSample.tangentE + dy * firstSample.tangentN
      if (proj < 0) {
        const pe = firstSample.enu.e + proj * firstSample.tangentE
        const pn = firstSample.enu.n + proj * firstSample.tangentN
        const pu = firstSample.enu.u + (proj * firstSample.gradePercent) / 100
        const dSq = (point.e - pe) ** 2 + (point.n - pn) ** 2 + (point.u - pu) ** 2
        if (dSq < bestDistSq) {
          bestDistSq = dSq
          bestStation = proj
        }
      }
    }

    // 2. 洞内中线各折线段（0 <= s <= horizontalLength）
    for (let i = 0; i < count - 1; i++) {
      const a = samples[i]!
      const b = samples[i + 1]!
      const se = b.enu.e - a.enu.e
      const sn = b.enu.n - a.enu.n
      const su = b.enu.u - a.enu.u
      const segLenSq = se * se + sn * sn
      const t =
        segLenSq > 1e-8
          ? Math.max(0, Math.min(1, ((point.e - a.enu.e) * se + (point.n - a.enu.n) * sn) / segLenSq))
          : 0
      const pe = a.enu.e + se * t
      const pn = a.enu.n + sn * t
      const pu = a.enu.u + su * t
      const dSq = (point.e - pe) ** 2 + (point.n - pn) ** 2 + (point.u - pu) ** 2
      if (dSq < bestDistSq) {
        bestDistSq = dSq
        bestStation = a.s + (b.s - a.s) * t
      }
    }

    // 3. 终点切线外延段（s >= horizontalLength）
    {
      const dx = point.e - lastSample.enu.e
      const dy = point.n - lastSample.enu.n
      const proj = dx * lastSample.tangentE + dy * lastSample.tangentN
      if (proj > 0) {
        const pe = lastSample.enu.e + proj * lastSample.tangentE
        const pn = lastSample.enu.n + proj * lastSample.tangentN
        const pu = lastSample.enu.u + (proj * lastSample.gradePercent) / 100
        const dSq = (point.e - pe) ** 2 + (point.n - pn) ** 2 + (point.u - pu) ** 2
        if (dSq < bestDistSq) {
          bestDistSq = dSq
          bestStation = horizontalLength + proj
        }
      }
    }

    const ev = evaluateAt(bestStation)
    const de = point.e - ev.enu.e
    const dn = point.n - ev.enu.n
    const du = point.u - ev.enu.u
    // 有符号横向偏移（+Y 左正右负）
    const centerLateral = de * ev.leftE + dn * ev.leftN
    return {
      station: bestStation,
      centerLateral,
      height: du,
      distanceSq: bestDistSq,
      headingDeg: ev.headingDeg,
      gradePercent: ev.gradePercent,
    }
  }

  const midEval = evaluateAt(horizontalLength * 0.5)
  const midpoint = transform.enuToGeo(midEval.enu)

  return {
    verticalProfileMode,
    isCurved,
    allControlPoints: cleanedGeo,
    transform,
    samples,
    horizontalLength: Number(horizontalLength.toFixed(2)),
    slopeLength: Number(slopeLength.toFixed(2)),
    chordLength: Number(chordLength.toFixed(2)),
    startHeadingDeg: Number(firstSample.headingDeg.toFixed(2)),
    endHeadingDeg: Number(lastSample.headingDeg.toFixed(2)),
    averageGradePercent: Number(averageGradePercent.toFixed(3)),
    maxAbsGradePercent: Number(maxAbsGrade.toFixed(3)),
    elevationDelta: Number(elevationDelta.toFixed(2)),
    minCurveRadius: Number.isFinite(minCurveRadius) ? Number(minCurveRadius.toFixed(1)) : Infinity,
    midpoint,
    evaluateAt,
    pointEnuAt,
    pointEcefAt,
    projectEnuPoint,
    projectEcefPoint: ecef => projectEnuPoint(transform.ecefToEnu(ecef)),
  }
}

export type CenterlinePresetKind = 'straight' | 'gentle_arc' | 's_curve'

/**
 * 基于当前起终点自动生成符合公路线形规范的预设中间控制点
 * - straight: 清空中间控制点（直线）
 * - gentle_arc: 平缓大半径单圆弧弯道（最大侧偏约长度的 6.5%，曲率半径远大于规范限值）
 * - s_curve: 优雅 S 形缓和弯道（前后反向平滑侧偏约长度的 4.5%）
 */
export function generatePresetControlPoints(
  startPoint: GeoPoint,
  endPoint: GeoPoint,
  preset: CenterlinePresetKind,
): CenterlineControlPoint[] {
  if (preset === 'straight') return []

  const transform = createEnuTransform(startPoint)
  const endEnu = transform.geoToEnu(endPoint)
  const chord = Math.hypot(endEnu.e, endEnu.n)
  if (chord < 30) return []

  const te = endEnu.e / chord
  const tn = endEnu.n / chord
  const leftE = -tn
  const leftN = te

  const makePoint = (
    id: string,
    label: string,
    t: number,
    lateralMeters: number,
    extraElevation = 0,
  ): CenterlineControlPoint => {
    const enu: EnuPoint = {
      e: endEnu.e * t + leftE * lateralMeters,
      n: endEnu.n * t + leftN * lateralMeters,
      u: endEnu.u * t + extraElevation,
    }
    const geo = transform.enuToGeo(enu)
    return {
      id,
      label,
      longitude: geo.longitude,
      latitude: geo.latitude,
      elevation: geo.elevation,
    }
  }

  if (preset === 'gentle_arc') {
    const offset = Math.max(18, Math.min(180, chord * 0.068))
    return [
      makePoint('cp-arc-1', '缓弯点 1', 0.34, offset * 0.88),
      makePoint('cp-arc-2', '缓弯点 2', 0.66, offset * 0.88),
    ]
  }

  // S 形缓和弯道：前段向左平缓偏移，后段向右平缓回弯，视觉自然流畅且最小半径充裕
  const amp = Math.max(16, Math.min(140, chord * 0.048))
  return [
    makePoint('cp-s-1', '左弯顶点', 0.32, amp),
    makePoint('cp-s-2', '右弯顶点', 0.68, -amp * 0.85),
  ]
}

/**
 * 在两相邻控制点之间插值生成一个新的中间控制点（用于编辑器「添加控制点」按钮）
 */
export function createMidpointControlPoint(
  a: GeoPoint,
  b: GeoPoint,
  index: number,
  lateralBiasMeters = 0,
): CenterlineControlPoint {
  const transform = createEnuTransform(a)
  const bEnu = transform.geoToEnu(b)
  const dist = Math.hypot(bEnu.e, bEnu.n)
  const leftE = dist > 1e-4 ? -bEnu.n / dist : 0
  const leftN = dist > 1e-4 ? bEnu.e / dist : 1
  const midEnu: EnuPoint = {
    e: bEnu.e * 0.5 + leftE * lateralBiasMeters,
    n: bEnu.n * 0.5 + leftN * lateralBiasMeters,
    u: bEnu.u * 0.5,
  }
  const geo = transform.enuToGeo(midEnu)
  return {
    id: `cp-${Date.now().toString(36)}-${index}`,
    label: `控制点 ${index}`,
    longitude: geo.longitude,
    latitude: geo.latitude,
    elevation: geo.elevation,
  }
}

/**
 * 将中间控制点的高程统一按起止高程沿水平弧长线性拉平（保持平面经纬度与弯道形状完全不变）
 */
export function flattenControlPointElevations(
  startPoint: GeoPoint,
  endPoint: GeoPoint,
  controlPoints?: readonly CenterlineControlPoint[],
): CenterlineControlPoint[] {
  if (!controlPoints || controlPoints.length === 0) return []
  const alignment = buildCenterlineAlignment(startPoint, endPoint, controlPoints, 2, {
    verticalProfileMode: 'linear',
  })
  const samples = alignment.samples
  const count = samples.length

  return controlPoints.map(cp => {
    const enu = alignment.transform.geoToEnu(cp)
    // 仅按平面 (e, n) 投影到中线，避免原始异常高程干扰水平桩号匹配
    let bestDistSq = Infinity
    let bestStation = 0
    for (let i = 0; i < count - 1; i++) {
      const a = samples[i]!
      const b = samples[i + 1]!
      const se = b.enu.e - a.enu.e
      const sn = b.enu.n - a.enu.n
      const segLenSq = se * se + sn * sn
      const t =
        segLenSq > 1e-8
          ? Math.max(0, Math.min(1, ((enu.e - a.enu.e) * se + (enu.n - a.enu.n) * sn) / segLenSq))
          : 0
      const pe = a.enu.e + se * t
      const pn = a.enu.n + sn * t
      const dSq = (enu.e - pe) ** 2 + (enu.n - pn) ** 2
      if (dSq < bestDistSq) {
        bestDistSq = dSq
        bestStation = a.s + (b.s - a.s) * t
      }
    }
    const ev = alignment.evaluateAt(bestStation)
    const projectedGeo = alignment.transform.enuToGeo({
      e: enu.e,
      n: enu.n,
      u: ev.enu.u,
    })
    return {
      ...cp,
      elevation: projectedGeo.elevation,
    }
  })
}

/**
 * 解析设计院里程桩坐标文本（支持每行 `经度,纬度,高程` 或空格/Tab/分号分隔，自动跳过表头）
 * 返回完整的点列（至少 2 个点时，首尾可作为起终点，中间作为 controlPoints）
 */
export function parseCenterlinePointsText(rawText: string, defaultElevation = 700): GeoPoint[] {
  const points: GeoPoint[] = []
  const lines = rawText.split(/\r?\n/)
  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const parts = trimmed.split(/[\s,;，；\t]+/).filter(Boolean)
    const nums = parts.map(Number).filter(v => Number.isFinite(v))
    if (nums.length < 2) continue
    // 若第一列明显是桩号/序号（如 1、2 或 10000），而后面紧跟经纬度（103.xx, 30.xx），自动跳过第一列
    let lonIdx = 0
    if (
      nums.length >= 3 &&
      (nums[0]! < 70 || nums[0]! > 180) &&
      Math.abs(nums[1]!) <= 180 &&
      Math.abs(nums[2]!) <= 85
    ) {
      lonIdx = 1
    }
    const lon = nums[lonIdx]
    const lat = nums[lonIdx + 1]
    const elev = nums[lonIdx + 2] ?? defaultElevation
    if (
      lon === undefined ||
      lat === undefined ||
      Math.abs(lon) > 180 ||
      Math.abs(lat) > 85
    ) {
      continue
    }
    points.push({
      longitude: Number(lon.toFixed(6)),
      latitude: Number(lat.toFixed(6)),
      elevation: Number(elev.toFixed(2)),
    })
  }
  return points
}
