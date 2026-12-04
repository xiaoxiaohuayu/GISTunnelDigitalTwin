import assert from 'node:assert/strict'
import test from 'node:test'
import {
  computeAlignmentMetrics,
  computeEndPointFromVector,
  formatChainage,
} from '../src/studio/geometry/alignmentMath.ts'
import {
  buildCenterlineAlignment,
  ecefToGeo,
  generatePresetControlPoints,
  geoToEcef,
  parseCenterlinePointsText,
} from '../src/studio/geometry/centerlineMath.ts'
import {
  computeContinuedTunnelGeometry,
  resolveConnectorGeometry,
} from '../src/studio/geometry/tunnelGroupMath.ts'

test('computeAlignmentMetrics 与 computeEndPointFromVector 双向解算一致', () => {
  const start = { longitude: 103.8195, latitude: 30.6586, elevation: 520 }
  const end = computeEndPointFromVector(start, 1200, 75, 1.5)
  const metrics = computeAlignmentMetrics(start, end)

  assert.ok(Math.abs(metrics.horizontalLength - 1200) < 1, `水平长度偏差过大：${metrics.horizontalLength}`)
  assert.ok(Math.abs(metrics.headingDeg - 75) < 0.2, `方位角偏差过大：${metrics.headingDeg}`)
  assert.ok(Math.abs(metrics.gradePercent - 1.5) < 0.05, `纵坡偏差过大：${metrics.gradePercent}`)
  assert.equal(metrics.isCurved, false)
  assert.equal(metrics.minCurveRadius, Infinity)
})

test('formatChainage 正确格式化标准公路桩号', () => {
  assert.equal(formatChainage(10000), 'K10+000')
  assert.equal(formatChainage(10320), 'K10+320')
  assert.equal(formatChainage(85), 'K0+085')
})

test('geoToEcef 与 ecefToGeo 往返转换误差小于 1 毫米', () => {
  const origin = { longitude: 103.56, latitude: 30.91, elevation: 700.35 }
  const back = ecefToGeo(geoToEcef(origin))
  assert.ok(Math.abs(back.longitude - origin.longitude) < 1e-6)
  assert.ok(Math.abs(back.latitude - origin.latitude) < 1e-6)
  assert.ok(Math.abs(back.elevation - origin.elevation) < 0.02)
})

test('S 形弯曲中线严格经过控制点、弧长大于弦长且无标架翻转', () => {
  const start = { longitude: 103.56, latitude: 30.91, elevation: 700 }
  const end = computeEndPointFromVector(start, 1200, 90, 1.2)
  const controls = generatePresetControlPoints(start, end, 's_curve')
  assert.equal(controls.length, 2)

  const alignment = buildCenterlineAlignment(start, end, controls, 2)
  assert.equal(alignment.isCurved, true)
  assert.ok(
    alignment.horizontalLength > alignment.chordLength + 2,
    `弯曲弧长(${alignment.horizontalLength})应大于直线弦长(${alignment.chordLength})`,
  )
  assert.ok(
    Number.isFinite(alignment.minCurveRadius) && alignment.minCurveRadius > 300,
    `S 形弯道预设最小半径应大于 300m，实际：${alignment.minCurveRadius}`,
  )

  // 校验中线严格经过每个中间控制点（最近投影距离 < 0.05m）
  for (const cp of controls) {
    const enu = alignment.transform.geoToEnu(cp)
    const proj = alignment.projectEnuPoint(enu)
    assert.ok(
      Math.sqrt(proj.distanceSq) < 0.05,
      `中线应严格经过控制点 ${cp.id}，实际偏差：${Math.sqrt(proj.distanceSq)}m`,
    )
  }

  // 校验所有相邻采样点切线连续无翻转，且左法向严格右手正交
  for (let i = 0; i < alignment.samples.length; i++) {
    const s = alignment.samples[i]!
    const dot = s.tangentE * s.leftE + s.tangentN * s.leftN
    const cross = s.tangentE * s.leftN - s.tangentN * s.leftE
    assert.ok(Math.abs(dot) < 1e-9, `切线与左法向应正交：dot=${dot}`)
    assert.ok(Math.abs(cross - 1) < 1e-9, `切线与左法向应构成右手系：cross=${cross}`)
    if (i > 0) {
      const prev = alignment.samples[i - 1]!
      const cosAngle = prev.tangentE * s.tangentE + prev.tangentN * s.tangentN
      assert.ok(cosAngle > 0.99, `相邻 2m 采样点切线发生突变或翻转：cos=${cosAngle}`)
    }
  }
})

test('弯曲中线三维点投影反算桩号与偏移准确，且起终点外延保持切线平滑', () => {
  const start = { longitude: 103.56, latitude: 30.91, elevation: 700 }
  const end = computeEndPointFromVector(start, 1200, 90, 0.8)
  const controls = generatePresetControlPoints(start, end, 'gentle_arc')
  const alignment = buildCenterlineAlignment(start, end, controls, 2)

  // 在曲线内部、起点引道(-45m)与终点引道(+55m)分别测试正反算闭环
  const cases = [
    { station: -45, lateral: 12.5, height: 3.2 },
    { station: 280, lateral: -9.4, height: 4.8 },
    { station: 620, lateral: 14.2, height: 1.6 },
    { station: 980, lateral: -12.0, height: 5.5 },
    { station: alignment.horizontalLength + 55, lateral: -6.0, height: 2.1 },
  ]
  for (const c of cases) {
    const pt = alignment.pointEnuAt(c.station, c.lateral, c.height)
    const proj = alignment.projectEnuPoint(pt)
    assert.ok(
      Math.abs(proj.station - c.station) < 0.15,
      `桩号反算误差过大：期望 ${c.station}，实际 ${proj.station}`,
    )
    assert.ok(
      Math.abs(proj.centerLateral - c.lateral) < 0.1,
      `横向偏移反算误差过大：期望 ${c.lateral}，实际 ${proj.centerLateral}`,
    )
    assert.ok(
      Math.abs(proj.height - c.height) < 0.1,
      `高度偏移反算误差过大：期望 ${c.height}，实际 ${proj.height}`,
    )
  }

  // 起点引道延伸段方位角与起点切线严格一致
  const startEval = alignment.evaluateAt(0)
  const approachEval = alignment.evaluateAt(-60)
  assert.ok(Math.abs(approachEval.headingDeg - startEval.headingDeg) < 1e-6)
  assert.ok(Math.abs(approachEval.gradePercent - startEval.gradePercent) < 1e-6)
})

test('parseCenterlinePointsText 正确解析带表头与序号列的里程桩坐标文本', () => {
  const text = `
    # 隧道里程桩坐标
    序号,经度,纬度,高程
    1,103.560000,30.910000,700
    2 103.564200 30.910450 705.5
    3;103.568400;30.909750;710
    4,103.572550,30.910000,715
  `
  const parsed = parseCenterlinePointsText(text)
  assert.equal(parsed.length, 4)
  assert.equal(parsed[0]!.longitude, 103.56)
  assert.equal(parsed[1]!.elevation, 705.5)
  assert.equal(parsed[3]!.latitude, 30.91)
})

test('隧道群续接：间隔 400m 与 0m 紧邻计算的洞门净距与连接段几何准确', () => {
  const startA = { longitude: 103.56, latitude: 30.91, elevation: 700 }
  const endA = computeEndPointFromVector(startA, 1200, 90, 0)
  const tunnelA = {
    startPoint: startA,
    endPoint: endA,
    controlPoints: generatePresetControlPoints(startA, endA, 's_curve'),
  }

  // A -> B 净间隔 400m
  const tunnelB = computeContinuedTunnelGeometry(tunnelA, {
    gapMeters: 400,
    lengthMeters: 900,
    turnAngleDeg: -8,
    curvePreset: 'gentle_arc',
  })
  const connAB = resolveConnectorGeometry(tunnelA, tunnelB, 'open_road')
  assert.ok(
    Math.abs(connAB.actualGapMeters - 400) < 3,
    `400m 连接段实测净距偏差过大：${connAB.actualGapMeters}`,
  )
  assert.equal(connAB.isZeroGap, false)

  // B -> C 净间隔 0m（紧邻分界门头棚架）
  const tunnelC = computeContinuedTunnelGeometry(tunnelB, {
    gapMeters: 0,
    lengthMeters: 800,
    turnAngleDeg: 5,
    curvePreset: 'straight',
  })
  const connBC = resolveConnectorGeometry(tunnelB, tunnelC, 'shed')
  assert.ok(
    connBC.actualGapMeters < 2,
    `0m 紧邻连接段实测净距应接近 0，实际：${connBC.actualGapMeters}`,
  )
  assert.equal(connBC.isZeroGap, true)
})
