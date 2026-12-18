/**
 * 隧道群串联与连接段几何数学库（零 Cesium 依赖，便于单元测试与跨模块复用）
 *
 * 核心能力：
 * 1. 从前一座隧道出口按指定净间隔（0m / 400m / 800m / 任意 N 米）沿切线续接生成下一座隧道的起止经纬度；
 * 2. 基于任意两座相邻隧道各自的起止坐标与弯曲中线，用三次 Hermite 曲线生成光滑连接段中线（匹配两端洞门位置与切线）；
 * 3. 提供连接段实测净间距、业务归属标签、结构形态标签与隧道群全局统计计算。
 */
import type {
  CenterlineControlPoint,
  ConnectorOwnership,
  ConnectorStructureType,
  GeoPoint,
  TunnelBodyConfig,
  TunnelConnectorConfig,
  TunnelSceneDocument,
  TunnelUnitDocument,
} from '../schema/tunnelSchema'
import { STUDIO_SCHEMA_VERSION } from '../schema/tunnelSchema.ts'
import {
  buildCenterlineAlignment,
  createEnuTransform,
  flattenControlPointElevations,
  generatePresetControlPoints,
  type CenterlineAlignment,
  type CenterlinePresetKind,
  type EcefPoint,
  type EnuPoint,
} from './centerlineMath.ts'

/** 与渲染管线一致的单端洞门延伸距离（米） */
export const GROUP_PORTAL_EXTENSION = 60

/** 视为两座隧道紧邻无缝对接的最大洞门净距（米，两洞门端墙合计外伸约 3.4m） */
export const ZERO_GAP_THRESHOLD_METERS = 3.5

export interface ConnectorCurveSample {
  /** 沿连接段累计水平距离（米） */
  s: number
  /** 世界 ECEF 坐标（米） */
  ecef: EcefPoint
  /** 相对连接段起点的局部 ENU 坐标（米） */
  enu: EnuPoint
  /** 水平单位切线（e, n） */
  tangentE: number
  tangentN: number
  /** 水平单位左法向（e, n），与主隧道局部 +Y 一致 */
  leftE: number
  leftN: number
  /** 局部方位角（度，北 0° 顺时针） */
  headingDeg: number
  /** 局部纵坡（%） */
  gradePercent: number
}

export interface ResolvedConnectorGeometry {
  /** 实际两洞门之间的曲线水平净距（米） */
  actualGapMeters: number
  /** 是否属于紧邻无缝衔接（实际净距 <= ZERO_GAP_THRESHOLD_METERS） */
  isZeroGap: boolean
  /** 起点洞门（前隧道出口）地理坐标 */
  startGeo: GeoPoint
  /** 终点洞门（后隧道进口）地理坐标 */
  endGeo: GeoPoint
  /** 起点洞门（前隧道出口）世界坐标 */
  startEcef: EcefPoint
  /** 终点洞门（后隧道进口）世界坐标 */
  endEcef: EcefPoint
  /** 连接段中点世界坐标（用于放置标签或 0m 分界门楼） */
  midEcef: EcefPoint
  /** 连接段中点方位角（度） */
  midHeadingDeg: number
  /** 连接段中点纵坡（%） */
  midGradePercent: number
  /** 前后隧道的中线模型（供逐洞筒零缝隙衔接放样使用） */
  fromAlign: CenterlineAlignment
  toAlign: CenterlineAlignment
  /** 连接段自身的中线模型（便于弯道编辑与设备定位复用） */
  alignment: CenterlineAlignment
  /** 沿连接段每隔 ~4m 的平滑采样点列 */
  samples: ConnectorCurveSample[]
  /** 按局部偏移求世界坐标（lateral: +Y 左正右负，height: 相对路面基准） */
  pointAtSample: (sampleIndex: number, totalLateral: number, height: number) => EcefPoint
  /** 按沿连接段弧长（米）连续插值求任意点的世界坐标、方位角与纵坡（供防雨棚/洞口标牌/交通标志贴合弯曲连接段） */
  evaluateAtDistance: (
    distanceMeters: number,
    totalLateral?: number,
    height?: number,
  ) => { ecef: EcefPoint; headingDeg: number; gradePercent: number }
}

/**
 * Fritsch-Carlson 单调三次 Hermite 竖向切线钳制：
 * 保证连接段高程在两端洞门之间单调平滑过渡，彻底杜绝因两端纵坡或高差过大导致的“凸包/深坑”过冲。
 */
function clampMonotoneHermiteVerticalSlopes(
  deltaU: number,
  rawM0U: number,
  rawM1U: number,
): [number, number] {
  if (Math.abs(deltaU) < 1e-4) {
    return [0, 0]
  }
  let m0 = rawM0U * deltaU > 0 ? rawM0U : 0
  let m1 = rawM1U * deltaU > 0 ? rawM1U : 0
  const alpha = m0 / deltaU
  const beta = m1 / deltaU
  const norm = Math.hypot(alpha, beta)
  if (norm > 3) {
    const scale = 3 / norm
    m0 *= scale
    m1 *= scale
  }
  return [m0, m1]
}

/**
 * 从前一座隧道的出口洞门按指定净间隔（gapMeters，0 表示两洞门紧邻贴合）续接推算下一座隧道的起止点与控制点
 */
export function computeContinuedTunnelGeometry(
  prevTunnel: Pick<TunnelBodyConfig, 'startPoint' | 'endPoint' | 'controlPoints' | 'verticalProfileMode'>,
  options: {
    /** 两座隧道洞门之间的净间隔（米，0 / 400 / 800 等） */
    gapMeters: number
    /** 新隧道水平长度（米，默认 1000） */
    lengthMeters: number
    /** 新隧道相对前隧道出口切线的偏转角（度，正右偏负左偏，默认 0） */
    turnAngleDeg?: number
    /** 新隧道纵坡（%，默认沿用前隧道出口坡度） */
    gradePercent?: number
    /** 新隧道默认弯道形态（默认 straight） */
    curvePreset?: CenterlinePresetKind
  },
): {
  startPoint: GeoPoint
  endPoint: GeoPoint
  controlPoints: ReturnType<typeof generatePresetControlPoints>
} {
  const prevAlign = buildCenterlineAlignment(
    prevTunnel.startPoint,
    prevTunnel.endPoint,
    prevTunnel.controlPoints,
    2,
    { verticalProfileMode: prevTunnel.verticalProfileMode ?? 'linear' },
  )
  const safeGap = Math.max(0, options.gapMeters)
  const safeLen = Math.max(120, options.lengthMeters)

  // 前隧道出口洞门位于 prevLen + 60；新隧道进口洞门位于 nextStart - 60；
  // 为保证两洞门净距 = safeGap，新隧道 startPoint 位于 prevLen + 60 + safeGap + 60
  const startStationOnPrev = prevAlign.horizontalLength + GROUP_PORTAL_EXTENSION * 2 + safeGap
  const startEval = prevAlign.evaluateAt(startStationOnPrev)
  const startPoint = prevAlign.transform.enuToGeo(startEval.enu)

  const exitHeading = startEval.headingDeg
  const nextHeadingDeg = (((exitHeading + (options.turnAngleDeg ?? 0)) % 360) + 360) % 360
  const nextGrade = options.gradePercent ?? startEval.gradePercent

  const headingRad = (nextHeadingDeg * Math.PI) / 180
  const localTransform = createEnuTransform(startPoint)
  const endEnu: EnuPoint = {
    e: safeLen * Math.sin(headingRad),
    n: safeLen * Math.cos(headingRad),
    u: (safeLen * nextGrade) / 100,
  }
  let endPoint = localTransform.enuToGeo(endEnu)
  let controlPoints = generatePresetControlPoints(
    startPoint,
    endPoint,
    options.curvePreset ?? 'straight',
  )

  // 精确对齐洞门：计算新隧道进口洞门(-60m)与目标进口洞门(prevLen + 60 + safeGap)的偏差并整体平移补偿，
  // 保证即使新隧道自带弯道与偏转角，0m 紧邻也能严丝合缝贴合、400m/800m 净距准确。
  const targetEntryStation = prevAlign.horizontalLength + GROUP_PORTAL_EXTENSION + safeGap
  const targetEntryEnu = prevAlign.evaluateAt(targetEntryStation).enu
  const tempAlign = buildCenterlineAlignment(startPoint, endPoint, controlPoints, 4)
  const actualEntryEnuOnPrev = prevAlign.transform.ecefToEnu(
    tempAlign.evaluateAt(-GROUP_PORTAL_EXTENSION).ecef,
  )
  const deltaE = targetEntryEnu.e - actualEntryEnuOnPrev.e
  const deltaN = targetEntryEnu.n - actualEntryEnuOnPrev.n
  const deltaU = targetEntryEnu.u - actualEntryEnuOnPrev.u

  if (Math.hypot(deltaE, deltaN, deltaU) > 0.05) {
    const shiftGeo = (pt: GeoPoint): GeoPoint => {
      const enu = prevAlign.transform.geoToEnu(pt)
      return prevAlign.transform.enuToGeo({
        e: enu.e + deltaE,
        n: enu.n + deltaN,
        u: enu.u + deltaU,
      })
    }
    const shiftedStart = shiftGeo(startPoint)
    endPoint = shiftGeo(endPoint)
    controlPoints = controlPoints.map(cp => ({
      ...cp,
      ...shiftGeo(cp),
    }))
    return { startPoint: shiftedStart, endPoint, controlPoints }
  }

  return { startPoint, endPoint, controlPoints }
}

/**
 * 基于相邻两座隧道各自的弯曲中线与连接段可选控制点，精确求解两洞门之间的平滑连接段几何
 */
export function resolveConnectorGeometry(
  fromTunnel: Pick<TunnelBodyConfig, 'startPoint' | 'endPoint' | 'controlPoints' | 'verticalProfileMode'>,
  toTunnel: Pick<TunnelBodyConfig, 'startPoint' | 'endPoint' | 'controlPoints' | 'verticalProfileMode'>,
  _structureType?: ConnectorStructureType,
  controlPoints?: readonly CenterlineControlPoint[],
): ResolvedConnectorGeometry {
  const fromAlign = buildCenterlineAlignment(
    fromTunnel.startPoint,
    fromTunnel.endPoint,
    fromTunnel.controlPoints,
    2,
    { verticalProfileMode: fromTunnel.verticalProfileMode ?? 'linear' },
  )
  const toAlign = buildCenterlineAlignment(
    toTunnel.startPoint,
    toTunnel.endPoint,
    toTunnel.controlPoints,
    2,
    { verticalProfileMode: toTunnel.verticalProfileMode ?? 'linear' },
  )

  const exitEval = fromAlign.evaluateAt(fromAlign.horizontalLength + GROUP_PORTAL_EXTENSION)
  const entryEval = toAlign.evaluateAt(-GROUP_PORTAL_EXTENSION)

  const startGeo = fromAlign.transform.enuToGeo(exitEval.enu)
  const endGeo = toAlign.transform.enuToGeo(entryEval.enu)
  const localTransform = createEnuTransform(startGeo)

  const p0: EnuPoint = { e: 0, n: 0, u: 0 }
  const p1: EnuPoint = localTransform.ecefToEnu(entryEval.ecef)

  const chordHoriz = Math.hypot(p1.e - p0.e, p1.n - p0.n)
  const isZeroGap = chordHoriz <= ZERO_GAP_THRESHOLD_METERS

  const hasCustomCurve = Array.isArray(controlPoints) && controlPoints.length > 0 && !isZeroGap
  const alignment = buildCenterlineAlignment(
    startGeo,
    endGeo,
    hasCustomCurve ? controlPoints : undefined,
    2,
    { verticalProfileMode: 'linear' },
  )

  const exitRad = (exitEval.headingDeg * Math.PI) / 180
  const entryRad = (entryEval.headingDeg * Math.PI) / 180

  const samples: ConnectorCurveSample[] = []
  let accumS = 0

  if (hasCustomCurve) {
    const segCount = Math.max(12, Math.min(240, Math.ceil(alignment.horizontalLength / 4)))
    for (let i = 0; i <= segCount; i++) {
      const s = (alignment.horizontalLength * i) / segCount
      const ev = alignment.evaluateAt(s)
      const enuOnStart = localTransform.ecefToEnu(ev.ecef)
      const rad = (ev.headingDeg * Math.PI) / 180
      const te = Math.sin(rad)
      const tn = Math.cos(rad)
      samples.push({
        s,
        enu: enuOnStart,
        ecef: ev.ecef,
        tangentE: te,
        tangentN: tn,
        leftE: -tn,
        leftN: te,
        headingDeg: ev.headingDeg,
        gradePercent: ev.gradePercent,
      })
    }
    accumS = alignment.horizontalLength
  } else {
    // Hermite 端点切向量（水平 C1 顺滑衔接，竖向施加单调约束杜绝高程过冲）
    const mScale = Math.max(1, chordHoriz * 0.85)
    const [m0U, m1U] = clampMonotoneHermiteVerticalSlopes(
      p1.u - p0.u,
      (exitEval.gradePercent / 100) * mScale,
      (entryEval.gradePercent / 100) * mScale,
    )
    const m0: EnuPoint = {
      e: Math.sin(exitRad) * mScale,
      n: Math.cos(exitRad) * mScale,
      u: m0U,
    }
    const m1: EnuPoint = {
      e: Math.sin(entryRad) * mScale,
      n: Math.cos(entryRad) * mScale,
      u: m1U,
    }

    const segCount = chordHoriz <= 2 ? 2 : Math.max(8, Math.min(240, Math.ceil(chordHoriz / 4)))
    const rawPts: EnuPoint[] = []
    for (let i = 0; i <= segCount; i++) {
      const t = i / segCount
      const t2 = t * t
      const t3 = t2 * t
      const h00 = 2 * t3 - 3 * t2 + 1
      const h10 = t3 - 2 * t2 + t
      const h01 = -2 * t3 + 3 * t2
      const h11 = t3 - t2
      rawPts.push({
        e: h00 * p0.e + h10 * m0.e + h01 * p1.e + h11 * m1.e,
        n: h00 * p0.n + h10 * m0.n + h01 * p1.n + h11 * m1.n,
        u: h00 * p0.u + h10 * m0.u + h01 * p1.u + h11 * m1.u,
      })
    }

    for (let i = 0; i < rawPts.length; i++) {
      const cur = rawPts[i]!
      if (i > 0) {
        const prev = rawPts[i - 1]!
        accumS += Math.hypot(cur.e - prev.e, cur.n - prev.n)
      }

      let te: number
      let tn: number
      let gradePercent: number
      if (chordHoriz <= 2) {
        te = Math.sin(exitRad)
        tn = Math.cos(exitRad)
        gradePercent = exitEval.gradePercent
      } else {
        const a = rawPts[Math.max(0, i - 1)]!
        const b = rawPts[Math.min(rawPts.length - 1, i + 1)]!
        const de = b.e - a.e
        const dn = b.n - a.n
        const du = b.u - a.u
        const dh = Math.hypot(de, dn)
        if (dh > 1e-5) {
          te = de / dh
          tn = dn / dh
          gradePercent = (du / dh) * 100
        } else {
          te = Math.sin(exitRad)
          tn = Math.cos(exitRad)
          gradePercent = exitEval.gradePercent
        }
      }

      const headingDeg = (((Math.atan2(te, tn) * 180) / Math.PI) % 360 + 360) % 360
      samples.push({
        s: accumS,
        enu: cur,
        ecef: localTransform.enuToEcef(cur),
        tangentE: te,
        tangentN: tn,
        leftE: -tn,
        leftN: te,
        headingDeg,
        gradePercent,
      })
    }
  }

  const midSample = samples[Math.floor(samples.length / 2)]!
  const pointAtSample = (sampleIndex: number, totalLateral: number, height: number): EcefPoint => {
    const s = samples[Math.max(0, Math.min(samples.length - 1, sampleIndex))]!
    return localTransform.enuToEcef({
      e: s.enu.e + totalLateral * s.leftE,
      n: s.enu.n + totalLateral * s.leftN,
      u: s.enu.u + height,
    })
  }

  const evaluateAtDistance = (
    distanceMeters: number,
    totalLateral = 0,
    height = 0,
  ): { ecef: EcefPoint; headingDeg: number; gradePercent: number } => {
    const first = samples[0]!
    const last = samples[samples.length - 1]!
    if (samples.length < 2 || distanceMeters <= first.s) {
      const ext = distanceMeters - first.s
      const e = first.enu.e + ext * first.tangentE + totalLateral * first.leftE
      const n = first.enu.n + ext * first.tangentN + totalLateral * first.leftN
      const u = first.enu.u + ext * (first.gradePercent / 100) + height
      return {
        ecef: localTransform.enuToEcef({ e, n, u }),
        headingDeg: first.headingDeg,
        gradePercent: first.gradePercent,
      }
    }
    if (distanceMeters >= last.s) {
      const ext = distanceMeters - last.s
      const e = last.enu.e + ext * last.tangentE + totalLateral * last.leftE
      const n = last.enu.n + ext * last.tangentN + totalLateral * last.leftN
      const u = last.enu.u + ext * (last.gradePercent / 100) + height
      return {
        ecef: localTransform.enuToEcef({ e, n, u }),
        headingDeg: last.headingDeg,
        gradePercent: last.gradePercent,
      }
    }
    // 二分定位所在弧长区间并线性插值（切线归一化确保法向正交）
    let lo = 0
    let hi = samples.length - 1
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1
      if (samples[mid]!.s <= distanceMeters) lo = mid
      else hi = mid
    }
    const a = samples[lo]!
    const b = samples[hi]!
    const span = Math.max(1e-6, b.s - a.s)
    const t = Math.max(0, Math.min(1, (distanceMeters - a.s) / span))
    const rawTe = a.tangentE + (b.tangentE - a.tangentE) * t
    const rawTn = a.tangentN + (b.tangentN - a.tangentN) * t
    const tNorm = Math.hypot(rawTe, rawTn) || 1
    const te = rawTe / tNorm
    const tn = rawTn / tNorm
    const leftE = -tn
    const leftN = te
    const gradePercent = a.gradePercent + (b.gradePercent - a.gradePercent) * t
    const headingDeg = (((Math.atan2(te, tn) * 180) / Math.PI) % 360 + 360) % 360
    const e = a.enu.e + (b.enu.e - a.enu.e) * t + totalLateral * leftE
    const n = a.enu.n + (b.enu.n - a.enu.n) * t + totalLateral * leftN
    const u = a.enu.u + (b.enu.u - a.enu.u) * t + height
    return {
      ecef: localTransform.enuToEcef({ e, n, u }),
      headingDeg,
      gradePercent,
    }
  }

  return {
    actualGapMeters: Number(accumS.toFixed(1)),
    isZeroGap,
    startGeo,
    endGeo,
    startEcef: exitEval.ecef,
    endEcef: entryEval.ecef,
    midEcef: midSample.ecef,
    midHeadingDeg: Number(midSample.headingDeg.toFixed(2)),
    midGradePercent: Number(midSample.gradePercent.toFixed(3)),
    fromAlign,
    toAlign,
    alignment,
    samples,
    pointAtSample,
    evaluateAtDistance,
  }
}

/**
 * 为连接段中的单个洞筒生成两端嵌入洞口 1.8m 的无缝衔接采样曲线：
 * - 首尾端点严格锚定在前后隧道该洞筒的真实洞口断面内 1.8m 处，
 * - 彻底消灭弯曲交界或斜交洞口外弯侧的楔形缝隙。
 */
export function resolveConnectorBoreSamples(
  geom: ResolvedConnectorGeometry,
  boreLateralOffset: number,
  overlapMeters = 1.8,
): {
  samples: ConnectorCurveSample[]
  pointAtSample: (sampleIndex: number, localLateral: number, height: number) => EcefPoint
} {
  const fromEndS = geom.fromAlign.horizontalLength + GROUP_PORTAL_EXTENSION - overlapMeters
  const toStartS = -GROUP_PORTAL_EXTENSION + overlapMeters

  const startEcef = geom.fromAlign.pointEcefAt(fromEndS, -boreLateralOffset, 0)
  const endEcef = geom.toAlign.pointEcefAt(toStartS, -boreLateralOffset, 0)
  const startEval = geom.fromAlign.evaluateAt(fromEndS)
  const endEval = geom.toAlign.evaluateAt(toStartS)

  const localTransform = createEnuTransform(geom.startGeo)
  const startEnu = localTransform.ecefToEnu(startEcef)
  const endEnu = localTransform.ecefToEnu(endEcef)

  const samples: ConnectorCurveSample[] = []
  const rawPts: EnuPoint[] = []

  if (geom.isZeroGap) {
    // 0m 紧邻衔接：先检测该洞筒实际沿切线的净距（外弯张开为正、内弯重叠为负），确保单调向前无折返
    const rawFrom = localTransform.ecefToEnu(
      geom.fromAlign.pointEcefAt(geom.fromAlign.horizontalLength + GROUP_PORTAL_EXTENSION, -boreLateralOffset, 0),
    )
    const rawTo = localTransform.ecefToEnu(
      geom.toAlign.pointEcefAt(-GROUP_PORTAL_EXTENSION, -boreLateralOffset, 0),
    )
    const exitRad = (startEval.headingDeg * Math.PI) / 180
    const entryRad = (endEval.headingDeg * Math.PI) / 180
    const signedGap =
      (rawTo.e - rawFrom.e) * Math.sin(exitRad) + (rawTo.n - rawFrom.n) * Math.cos(exitRad)
    // 若内弯已重叠，加大两侧嵌入量使起点仍严格位于终点之后，保证顺向单调无缝衔接
    const safeOverlap = signedGap < 0 ? Math.max(overlapMeters, Math.abs(signedGap) * 0.6 + 2.0) : overlapMeters
    const sA = geom.fromAlign.horizontalLength + GROUP_PORTAL_EXTENSION - safeOverlap
    const sB = -GROUP_PORTAL_EXTENSION + safeOverlap
    const aEnu = localTransform.ecefToEnu(geom.fromAlign.pointEcefAt(sA, -boreLateralOffset, 0))
    const bEnu = localTransform.ecefToEnu(geom.toAlign.pointEcefAt(sB, -boreLateralOffset, 0))
    const chord = Math.max(0.5, Math.hypot(bEnu.e - aEnu.e, bEnu.n - aEnu.n))
    const [m0U, m1U] = clampMonotoneHermiteVerticalSlopes(
      bEnu.u - aEnu.u,
      (startEval.gradePercent / 100) * chord,
      (endEval.gradePercent / 100) * chord,
    )
    const m0 = { e: Math.sin(exitRad) * chord, n: Math.cos(exitRad) * chord, u: m0U }
    const m1 = { e: Math.sin(entryRad) * chord, n: Math.cos(entryRad) * chord, u: m1U }
    const steps = 6
    for (let i = 0; i <= steps; i++) {
      const t = i / steps
      const t2 = t * t
      const t3 = t2 * t
      const h00 = 2 * t3 - 3 * t2 + 1
      const h10 = t3 - 2 * t2 + t
      const h01 = -2 * t3 + 3 * t2
      const h11 = t3 - t2
      rawPts.push({
        e: h00 * aEnu.e + h10 * m0.e + h01 * bEnu.e + h11 * m1.e,
        n: h00 * aEnu.n + h10 * m0.n + h01 * bEnu.n + h11 * m1.n,
        u: h00 * aEnu.u + h10 * m0.u + h01 * bEnu.u + h11 * m1.u,
      })
    }
  } else {
    // 有间隔连接段：首点锚定前洞口嵌入点，中间跟随连接段弯曲中线偏移，尾点锚定后洞口嵌入点
    rawPts.push(startEnu)
    const midCount = geom.samples.length
    for (let i = 0; i < midCount; i++) {
      const s = geom.samples[i]!
      const p: EnuPoint = {
        e: s.enu.e - boreLateralOffset * s.leftE,
        n: s.enu.n - boreLateralOffset * s.leftN,
        u: s.enu.u,
      }
      // 跳过与嵌入端点几乎重合的首尾采样点，避免短折返
      const prev = rawPts[rawPts.length - 1]!
      if (Math.hypot(p.e - prev.e, p.n - prev.n) < 0.6) continue
      if (i === midCount - 1 && Math.hypot(p.e - endEnu.e, p.n - endEnu.n) < 0.6) continue
      rawPts.push(p)
    }
    rawPts.push(endEnu)
  }

  let accumS = 0
  const fallbackRad = (startEval.headingDeg * Math.PI) / 180
  for (let i = 0; i < rawPts.length; i++) {
    const cur = rawPts[i]!
    if (i > 0) {
      const prev = rawPts[i - 1]!
      accumS += Math.hypot(cur.e - prev.e, cur.n - prev.n)
    }
    const a = rawPts[Math.max(0, i - 1)]!
    const b = rawPts[Math.min(rawPts.length - 1, i + 1)]!
    const de = b.e - a.e
    const dn = b.n - a.n
    const du = b.u - a.u
    const dh = Math.hypot(de, dn)
    const te = dh > 1e-5 ? de / dh : Math.sin(fallbackRad)
    const tn = dh > 1e-5 ? dn / dh : Math.cos(fallbackRad)
    const gradePercent = dh > 1e-5 ? (du / dh) * 100 : startEval.gradePercent
    const headingDeg = (((Math.atan2(te, tn) * 180) / Math.PI) % 360 + 360) % 360
    samples.push({
      s: accumS,
      enu: cur,
      ecef: localTransform.enuToEcef(cur),
      tangentE: te,
      tangentN: tn,
      leftE: -tn,
      leftN: te,
      headingDeg,
      gradePercent,
    })
  }

  const pointAtSample = (sampleIndex: number, localLateral: number, height: number): EcefPoint => {
    const s = samples[Math.max(0, Math.min(samples.length - 1, sampleIndex))]!
    return localTransform.enuToEcef({
      e: s.enu.e + localLateral * s.leftE,
      n: s.enu.n + localLateral * s.leftN,
      u: s.enu.u + height,
    })
  }

  return { samples, pointAtSample }
}

/**
 * 将任意隧道群连接段封装为标准虚拟场景文档（用于无缝复用弯道编辑、设备渲染、设施编辑与 Gizmo 拖拽）
 */
export function buildConnectorVirtualDocument(
  connector: TunnelConnectorConfig,
  fromUnit: TunnelUnitDocument,
  toUnit: TunnelUnitDocument,
): TunnelSceneDocument {
  const geom = resolveConnectorGeometry(
    fromUnit.tunnel,
    toUnit.tunnel,
    connector.structureType,
    connector.controlPoints,
  )
  return {
    schemaVersion: STUDIO_SCHEMA_VERSION,
    id: connector.id,
    updatedAt: new Date().toISOString(),
    tunnel: {
      name: connector.name,
      code: connector.id.toUpperCase(),
      startPoint: geom.startGeo,
      endPoint: geom.endGeo,
      controlPoints: connector.controlPoints ?? [],
      verticalProfileMode: 'linear',
      startApproachLength: 0,
      endApproachLength: 0,
      portalArch: { ...fromUnit.tunnel.portalArch },
      bores: fromUnit.tunnel.bores.map(b => ({ ...b })),
    },
    wall: { ...fromUnit.wall, visible: false },
    facilities: connector.facilities ?? [],
    devices: connector.devices ?? [],
    extensions: {},
  }
}

export function getConnectorStructureLabel(type: ConnectorStructureType): string {
  switch (type) {
    case 'open_road':
      return '露天路基'
    case 'bridge':
      return '桥梁连接段'
    case 'shed':
      return '明洞 / 棚洞'
  }
}

export function getConnectorOwnershipLabel(
  ownership: ConnectorOwnership,
  fromName?: string,
  toName?: string,
): string {
  switch (ownership) {
    case 'none':
      return '不属于隧道'
    case 'prev_tunnel':
      return fromName ? `属「${fromName}」` : '归属前隧道'
    case 'next_tunnel':
      return toName ? `属「${toName}」` : '归属后隧道'
    case 'group':
      return '隧道群公共段'
  }
}

/** 汇总隧道群整体里程指标 */
export function computeTunnelGroupSummary(
  tunnels: readonly TunnelUnitDocument[],
  connectors: readonly TunnelConnectorConfig[],
): {
  tunnelCount: number
  totalTunnelLength: number
  totalConnectorLength: number
  totalCorridorLength: number
  totalDeviceCount: number
  totalFacilityCount: number
} {
  let totalTunnelLength = 0
  let totalDeviceCount = 0
  let totalFacilityCount = 0
  for (const unit of tunnels) {
    const align = buildCenterlineAlignment(
      unit.tunnel.startPoint,
      unit.tunnel.endPoint,
      unit.tunnel.controlPoints,
      4,
      { verticalProfileMode: unit.tunnel.verticalProfileMode ?? 'linear' },
    )
    totalTunnelLength += align.horizontalLength
    totalDeviceCount += unit.devices?.length ?? 0
    totalFacilityCount += unit.facilities.length
  }

  let totalConnectorLength = 0
  for (const conn of connectors) {
    const from = tunnels.find(t => t.id === conn.fromTunnelId)
    const to = tunnels.find(t => t.id === conn.toTunnelId)
    if (from && to) {
      totalConnectorLength += resolveConnectorGeometry(
        from.tunnel,
        to.tunnel,
        conn.structureType,
        conn.controlPoints,
      ).actualGapMeters
    } else {
      totalConnectorLength += Math.max(0, conn.gapMeters)
    }
    totalDeviceCount += conn.devices?.length ?? 0
    totalFacilityCount += conn.facilities?.length ?? 0
  }

  return {
    tunnelCount: tunnels.length,
    totalTunnelLength: Math.round(totalTunnelLength),
    totalConnectorLength: Math.round(totalConnectorLength),
    totalCorridorLength: Math.round(totalTunnelLength + totalConnectorLength),
    totalDeviceCount,
    totalFacilityCount,
  }
}

export type GroupVerticalSmoothMode = 'uniform_grade' | 'level'

export interface SmoothGroupVerticalProfileResult {
  tunnels: TunnelUnitDocument[]
  connectors: TunnelConnectorConfig[]
  gradePercent: number
  startElevation: number
  endElevation: number
}

/**
 * 一键顺平隧道群纵断面（消除相邻隧道间的高程跳变与洞身波浪起伏）：
 * - 沿全线累计水平里程（含洞身弧长、洞门延伸与连接段净距）重新分配每座隧道的起止高程；
 * - 所有隧道切换为平纵分离（linear）模式，并拉平隧道与连接段的全部中间控制点高程；
 * - uniform_grade 模式以首末隧道起止高程连坡，并将全线纵坡限制在合理上限（默认 ±3%）内；
 * - level 模式以首座隧道起点高程为基准将整组隧道群拉平为 0% 纵坡。
 */
export function smoothTunnelGroupVerticalProfile(
  tunnels: readonly TunnelUnitDocument[],
  connectors: readonly TunnelConnectorConfig[],
  options: {
    mode?: GroupVerticalSmoothMode
    maxGradePercent?: number
  } = {},
): SmoothGroupVerticalProfileResult {
  const mode: GroupVerticalSmoothMode = options.mode ?? 'uniform_grade'
  const maxGrade = Math.max(0.5, Math.min(8, options.maxGradePercent ?? 3.0))

  const nextTunnels = tunnels.map(
    unit => JSON.parse(JSON.stringify(unit)) as TunnelUnitDocument,
  )
  const nextConnectors = connectors.map(
    conn => JSON.parse(JSON.stringify(conn)) as TunnelConnectorConfig,
  )

  if (nextTunnels.length === 0) {
    return {
      tunnels: nextTunnels,
      connectors: nextConnectors,
      gradePercent: 0,
      startElevation: 0,
      endElevation: 0,
    }
  }

  // 1. 计算各座隧道沿整条走廊的起止水平里程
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
    const startS = cursorS
    const endS = startS + align.horizontalLength
    startStations.push(startS)
    endStations.push(endS)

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
      cursorS = endS + GROUP_PORTAL_EXTENSION * 2 + geom.actualGapMeters
    }
  }

  const totalSpan = Math.max(1, endStations[endStations.length - 1]! - startStations[0]!)
  const startElevation = Number(nextTunnels[0]!.tunnel.startPoint.elevation.toFixed(2))
  const rawEndElevation = nextTunnels[nextTunnels.length - 1]!.tunnel.endPoint.elevation

  let gradePercent = 0
  if (mode === 'uniform_grade') {
    const rawGrade = ((rawEndElevation - startElevation) / totalSpan) * 100
    gradePercent = Math.max(-maxGrade, Math.min(maxGrade, rawGrade))
  }
  const slope = gradePercent / 100
  const elevAt = (s: number): number =>
    Number((startElevation + (s - startStations[0]!) * slope).toFixed(2))

  // 2. 重写每座隧道起止高程与中间控制点高程，并强制开启平纵分离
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

  // 3. 同步拉平所有连接段的自定义中间控制点高程，确保洞门之间零跳变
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

  return {
    tunnels: nextTunnels,
    connectors: nextConnectors,
    gradePercent: Number(gradePercent.toFixed(3)),
    startElevation,
    endElevation: elevAt(endStations[endStations.length - 1]!),
  }
}
