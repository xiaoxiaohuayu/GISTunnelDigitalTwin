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
  flattenControlPointElevations,
  generatePresetControlPoints,
  geoToEcef,
  parseCenterlinePointsText,
} from '../src/studio/geometry/centerlineMath.ts'
import {
  computeContinuedTunnelGeometry,
  resolveConnectorGeometry,
  smoothTunnelGroupVerticalProfile,
} from '../src/studio/geometry/tunnelGroupMath.ts'
import type { TunnelConnectorConfig, TunnelUnitDocument } from '../src/studio/schema/tunnelSchema.ts'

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

  // B -> C 净间隔 0m（紧邻无缝平滑衔接）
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

  // 10m 短间隔应保持常规连接段平滑衔接，不再被强制归入零间距分支
  const tunnelD = computeContinuedTunnelGeometry(tunnelB, {
    gapMeters: 10,
    lengthMeters: 800,
    turnAngleDeg: 0,
    curvePreset: 'straight',
  })
  const connBD = resolveConnectorGeometry(tunnelB, tunnelD, 'open_road')
  assert.ok(
    Math.abs(connBD.actualGapMeters - 10) < 1.5,
    `10m 连接段实测净距偏差过大：${connBD.actualGapMeters}`,
  )
  assert.equal(connBD.isZeroGap, false)
})

test('平纵分离默认模式下中间控制点剧烈起伏不影响恒定纵坡，自由模式保留变坡能力', () => {
  const start = { longitude: 103.56, latitude: 30.91, elevation: 700 }
  const end = computeEndPointFromVector(start, 1000, 90, 2.0) // 终点约 720m
  const baseControls = generatePresetControlPoints(start, end, 's_curve')
  // 模拟贴地形采样产生的剧烈高程起伏（-90m 深谷 + +110m 山峰）
  const bumpyControls = baseControls.map((cp, idx) => ({
    ...cp,
    elevation: idx === 0 ? 610 : 830,
  }))

  // 默认 linear（平纵分离）：纵坡应处处恒定等于平均纵坡，且洞身无过山车起伏
  const linearAlign = buildCenterlineAlignment(start, end, bumpyControls, 2)
  assert.equal(linearAlign.verticalProfileMode, 'linear')
  assert.equal(linearAlign.isCurved, true)
  assert.ok(
    Math.abs(linearAlign.maxAbsGradePercent - Math.abs(linearAlign.averageGradePercent)) < 0.01,
    `平纵分离下最大纵坡(${linearAlign.maxAbsGradePercent}%)应等于平均纵坡(${linearAlign.averageGradePercent}%)`,
  )
  const startU = linearAlign.samples[0]!.enu.u
  const endU = linearAlign.samples[linearAlign.samples.length - 1]!.enu.u
  const minU = Math.min(startU, endU) - 0.01
  const maxU = Math.max(startU, endU) + 0.01
  for (const s of linearAlign.samples) {
    assert.ok(
      s.enu.u >= minU && s.enu.u <= maxU,
      `平纵分离下采样点高程越界：u=${s.enu.u}，范围 [${minU}, ${maxU}]`,
    )
  }

  // 平面曲线长度与平滑控制点应一致（高程脏数据不干扰平面 Catmull-Rom 参数化）
  const cleanLinearAlign = buildCenterlineAlignment(start, end, baseControls, 2)
  assert.ok(
    Math.abs(linearAlign.horizontalLength - cleanLinearAlign.horizontalLength) < 0.1,
    `脏高程不应扭曲平面弧长：${linearAlign.horizontalLength} vs ${cleanLinearAlign.horizontalLength}`,
  )

  // 显式 custom 模式：保留自由高程变坡能力
  const customAlign = buildCenterlineAlignment(start, end, bumpyControls, 2, {
    verticalProfileMode: 'custom',
  })
  assert.equal(customAlign.verticalProfileMode, 'custom')
  assert.ok(
    customAlign.maxAbsGradePercent > 10,
    `自由高程模式应反映控制点起伏纵坡，实际最大纵坡：${customAlign.maxAbsGradePercent}%`,
  )
})

test('flattenControlPointElevations 按水平弧长拉平中间控制点高程并保持平面坐标不变', () => {
  const start = { longitude: 103.56, latitude: 30.91, elevation: 700 }
  const end = computeEndPointFromVector(start, 1000, 90, 2.0)
  const baseControls = generatePresetControlPoints(start, end, 'gentle_arc')
  const bumpy = baseControls.map((cp, idx) => ({
    ...cp,
    elevation: idx === 0 ? 520 : 940,
  }))

  const flattened = flattenControlPointElevations(start, end, bumpy)
  assert.equal(flattened.length, bumpy.length)
  for (let i = 0; i < flattened.length; i++) {
    assert.equal(flattened[i]!.longitude, bumpy[i]!.longitude)
    assert.equal(flattened[i]!.latitude, bumpy[i]!.latitude)
    assert.ok(
      flattened[i]!.elevation >= 700 && flattened[i]!.elevation <= end.elevation + 0.1,
      `拉平后控制点高程应在起止高程区间内，实际：${flattened[i]!.elevation}`,
    )
  }
  assert.ok(
    flattened[0]!.elevation < flattened[1]!.elevation,
    `上坡隧道控制点高程应沿里程递增：${flattened[0]!.elevation} -> ${flattened[1]!.elevation}`,
  )
})

test('连接段单调 Hermite 竖向约束：前后隧道存在高差和相反坡度时绝不过冲', () => {
  const startA = { longitude: 103.56, latitude: 30.91, elevation: 700 }
  const endA = computeEndPointFromVector(startA, 800, 90, 4.0) // 出口陡上坡
  const tunnelA = { startPoint: startA, endPoint: endA, controlPoints: [] }

  // 制造后隧道起点比前隧道低、且呈下坡的极端衔接场景
  const geomB = computeContinuedTunnelGeometry(tunnelA, {
    gapMeters: 300,
    lengthMeters: 800,
    gradePercent: -4.0,
  })
  const tunnelB = {
    startPoint: { ...geomB.startPoint, elevation: endA.elevation - 15 },
    endPoint: { ...geomB.endPoint, elevation: endA.elevation - 47 },
    controlPoints: [],
  }

  const conn = resolveConnectorGeometry(tunnelA, tunnelB, 'open_road')
  const uStart = conn.samples[0]!.enu.u
  const uEnd = conn.samples[conn.samples.length - 1]!.enu.u
  const lo = Math.min(uStart, uEnd) - 0.05
  const hi = Math.max(uStart, uEnd) + 0.05

  for (const s of conn.samples) {
    assert.ok(
      s.enu.u >= lo && s.enu.u <= hi,
      `连接段存在高程过冲：u=${s.enu.u}，应在 [${lo}, ${hi}] 内`,
    )
  }
})

test('smoothTunnelGroupVerticalProfile 一键顺平错层起伏隧道群，消除高程跳变并控制坡度上限', () => {
  const startA = { longitude: 103.56, latitude: 30.91, elevation: 700 }
  const endA = computeEndPointFromVector(startA, 900, 90, 0)
  const ctrlA = generatePresetControlPoints(startA, endA, 's_curve')
  const geomB = computeContinuedTunnelGeometry(
    { startPoint: startA, endPoint: endA, controlPoints: ctrlA },
    { gapMeters: 400, lengthMeters: 900, curvePreset: 'gentle_arc' },
  )
  const geomC = computeContinuedTunnelGeometry(geomB, {
    gapMeters: 0,
    lengthMeters: 800,
    curvePreset: 'gentle_arc',
  })

  const makeUnit = (
    id: string,
    name: string,
    startPoint: { longitude: number; latitude: number; elevation: number },
    endPoint: { longitude: number; latitude: number; elevation: number },
    controlPoints: ReturnType<typeof generatePresetControlPoints>,
  ): TunnelUnitDocument => ({
    id,
    tunnel: {
      name,
      code: id,
      startPoint,
      endPoint,
      controlPoints,
      verticalProfileMode: 'custom',
      portalArch: {
        style: 'bamboo_cut',
        archColor: '#b7c0c7',
        textColor: '#e8eddf',
        depth: 6,
        headwallHeight: 2.6,
        startPortalTitle: '',
        endPortalTitle: '',
      },
      bores: [
        {
          id: 'bore-up',
          name: '上行洞',
          direction: 'upbound',
          laneCount: 2,
          laneWidth: 3.5,
          lateralOffset: -12,
          startChainage: 0,
          visible: true,
        },
      ],
    },
    wall: {
      visible: true,
      opacity: 1,
      materialPreset: 'concrete',
      wallColor: '#8d969f',
      archColor: '#5c646c',
      wainscotHeight: 2.4,
      wainscotColor: '#cfd6dc',
      springLineHeight: 2.5,
      archCrownHeight: 8.0,
      sidewalkWidth: 0.9,
      sidewalkHeight: 0.36,
      jointSpacing: 6,
    },
    facilities: [],
    devices: [],
  })

  // 复现用户截图的典型错层场景：1号低(700m)，2号整体飙高且中间深凹(840 -> 720 -> 860)，3号骤降(710m)
  const unitA = makeUnit('t-a', '青山1号隧道', startA, endA, ctrlA)
  const unitB = makeUnit(
    't-b',
    '青山2号隧道',
    { ...geomB.startPoint, elevation: 840 },
    { ...geomB.endPoint, elevation: 860 },
    geomB.controlPoints.map((cp, i) => ({ ...cp, elevation: i === 0 ? 720 : 750 })),
  )
  const unitC = makeUnit(
    't-c',
    '青山3号隧道',
    { ...geomC.startPoint, elevation: 710 },
    { ...geomC.endPoint, elevation: 730 },
    geomC.controlPoints.map(cp => ({ ...cp, elevation: 680 })),
  )

  const connectors: TunnelConnectorConfig[] = [
    {
      id: 'c-ab',
      name: '1-2连接段',
      fromTunnelId: 't-a',
      toTunnelId: 't-b',
      gapMeters: 400,
      structureType: 'open_road',
      ownership: 'none',
      visible: true,
      controlPoints: [],
      facilities: [],
      devices: [],
    },
    {
      id: 'c-bc',
      name: '2-3分界段',
      fromTunnelId: 't-b',
      toTunnelId: 't-c',
      gapMeters: 0,
      structureType: 'shed',
      ownership: 'prev_tunnel',
      visible: true,
      controlPoints: [],
      facilities: [],
      devices: [],
    },
  ]

  const smoothed = smoothTunnelGroupVerticalProfile([unitA, unitB, unitC], connectors, {
    mode: 'uniform_grade',
    maxGradePercent: 3.0,
  })

  assert.ok(Math.abs(smoothed.gradePercent) <= 3.0)
  for (const unit of smoothed.tunnels) {
    assert.equal(unit.tunnel.verticalProfileMode, 'linear')
    const align = buildCenterlineAlignment(
      unit.tunnel.startPoint,
      unit.tunnel.endPoint,
      unit.tunnel.controlPoints,
      2,
      { verticalProfileMode: unit.tunnel.verticalProfileMode },
    )
    assert.ok(
      Math.abs(align.maxAbsGradePercent - Math.abs(smoothed.gradePercent)) < 0.08,
      `顺平后每座隧道最大纵坡(${align.maxAbsGradePercent}%)应贴合全群纵坡(${smoothed.gradePercent}%)`,
    )
  }

  // 检查 1-2 连接段与 2-3 分界段高程连续无跳变
  const connAB = resolveConnectorGeometry(smoothed.tunnels[0]!.tunnel, smoothed.tunnels[1]!.tunnel)
  const connBC = resolveConnectorGeometry(smoothed.tunnels[1]!.tunnel, smoothed.tunnels[2]!.tunnel)
  assert.ok(Math.abs(connAB.midGradePercent - smoothed.gradePercent) < 0.2)
  assert.ok(Math.abs(connBC.startGeo.elevation - connBC.endGeo.elevation) < 0.5)

  // level 模式：整组隧道群水平拉平至首座隧道起点高程 700m
  const leveled = smoothTunnelGroupVerticalProfile([unitA, unitB, unitC], connectors, {
    mode: 'level',
  })
  assert.equal(leveled.gradePercent, 0)
  for (const unit of leveled.tunnels) {
    assert.equal(unit.tunnel.startPoint.elevation, 700)
    assert.equal(unit.tunnel.endPoint.elevation, 700)
  }
})
