import {
  STUDIO_SCHEMA_VERSION,
  type TunnelConnectorConfig,
  type TunnelSceneDocument,
  type TunnelUnitDocument,
  type WallMaterialPreset,
} from './tunnelSchema'
import { computeEndPointFromVector, computeTunnelAlignmentMetrics } from '../geometry/alignmentMath'
import { generatePresetControlPoints } from '../geometry/centerlineMath'
import { computeContinuedTunnelGeometry } from '../geometry/tunnelGroupMath'
import { FACILITY_REGISTRY } from '../registry/facilityRegistry'

export const WALL_MATERIAL_PRESETS: Record<
  WallMaterialPreset,
  { label: string; wallColor: string; archColor: string; wainscotColor: string }
> = {
  concrete: {
    label: '标准混凝土衬砌',
    wallColor: '#8d969f',
    archColor: '#5c646c',
    wainscotColor: '#cfd6dc',
  },
  fireproof_paint: {
    label: '浅灰防火涂料',
    wallColor: '#adb7c2',
    archColor: '#76818c',
    wainscotColor: '#e2e8ee',
  },
  ceramic_tile: {
    label: '搪瓷/瓷砖装饰板',
    wallColor: '#c7d2dc',
    archColor: '#66717c',
    wainscotColor: '#eef4f8',
  },
  dark_antiglare: {
    label: '深色防眩衬砌',
    wallColor: '#4c5661',
    archColor: '#303842',
    wainscotColor: '#8b97a4',
  },
}

/**
 * 创建默认隧道场景配置：
 * 基于都江堰紫坪铺真实山脉高程剖面选址（103.544186, 30.940233, 方位 60°, 纵坡 -1.5%）：
 * - 青山 1 号隧道穿过第一座高山（覆土最高 124m），起止洞口均自然贴合山坡脚；
 * - 1号–2号连接段（330m 跨谷高架桥）实景凌空跨越两山之间 26m 深的天然山谷；
 * - 青山 2 号与 3 号隧道穿过第二座主峰（覆土最高 343m），终点洞口从东侧山脚自然穿出。
 */
export function createDefaultSceneDocument(): TunnelSceneDocument {
  const corridorHeading = 60
  const corridorGrade = -1.5
  const anchorOrigin = {
    longitude: 103.544186,
    latitude: 30.940233,
    elevation: 863,
  }
  // 起点沿走廊前推 90m，使 -60m 起点洞门正好落在山坡脚（覆土约 10~15m）；
  // 洞身长 1000m，使东端双洞洞门左右两侧均稳稳嵌进第一座山东坡正面，门后零露管，门外无缝接跨谷高架桥
  const startPoint = computeEndPointFromVector(anchorOrigin, 90, corridorHeading, corridorGrade)
  const endPoint = computeEndPointFromVector(startPoint, 1000, corridorHeading, corridorGrade)
  // 默认配置符合山区高速线形规范的平缓 S 形弯道控制点，开箱即呈现自然弯曲隧道
  const controlPoints = generatePresetControlPoints(startPoint, endPoint, 's_curve')

  const unitA: TunnelUnitDocument = {
    id: 'tunnel-a',
    tunnel: {
      name: '青山1号隧道',
      code: 'G42-QS-01',
      startPoint,
      endPoint,
      controlPoints,
      startApproachLength: 240,
      endApproachLength: 240,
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
        {
          id: 'bore-down',
          name: '下行洞',
          direction: 'downbound',
          laneCount: 2,
          laneWidth: 3.5,
          lateralOffset: 12,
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
    facilities: [
      {
        id: 'canopy-start-up',
        type: 'rain_canopy',
        name: '西洞口防雨棚（上行洞）',
        visible: true,
        boreId: 'bore-up',
        portalEnd: 'start',
        offsetFromPortal: 1,
        length: 21,
        ribSpacing: 7,
        roofColor: '#b8cedb',
        roofOpacity: 0.45,
        frameColor: '#7c929f',
      },
      {
        id: 'canopy-start-down',
        type: 'rain_canopy',
        name: '西洞口防雨棚（下行洞）',
        visible: true,
        boreId: 'bore-down',
        portalEnd: 'start',
        offsetFromPortal: 1,
        length: 21,
        ribSpacing: 7,
        roofColor: '#b8cedb',
        roofOpacity: 0.45,
        frameColor: '#7c929f',
      },
      {
        id: 'canopy-end-up',
        type: 'rain_canopy',
        name: '东洞口防雨棚（上行洞）',
        visible: true,
        boreId: 'bore-up',
        portalEnd: 'end',
        offsetFromPortal: 1,
        length: 21,
        ribSpacing: 7,
        roofColor: '#b8cedb',
        roofOpacity: 0.45,
        frameColor: '#7c929f',
      },
      {
        id: 'canopy-end-down',
        type: 'rain_canopy',
        name: '东洞口防雨棚（下行洞）',
        visible: true,
        boreId: 'bore-down',
        portalEnd: 'end',
        offsetFromPortal: 1,
        length: 21,
        ribSpacing: 7,
        roofColor: '#b8cedb',
        roofOpacity: 0.45,
        frameColor: '#7c929f',
      },
      {
        id: 'ped-passage-1',
        type: 'pedestrian_passage',
        name: '人行横洞 #1',
        visible: true,
        station: 320,
        width: 2.2,
        height: 2.8,
        hasFireDoor: true,
        wallColor: '#d5dde5',
      },
      {
        id: 'veh-passage-1',
        type: 'vehicle_passage',
        name: '车行横洞 #1',
        visible: true,
        station: 620,
        width: 4.5,
        height: 5.0,
        skewAngle: 60,
        hasRollerDoor: true,
        wallColor: '#cfd8e3',
      },
      {
        id: 'conn-portal-start',
        type: 'connecting_passage',
        name: '洞口联络通道',
        visible: true,
        placement: 'portal_outside',
        portalEnd: 'start',
        station: 80,
        length: 24,
        width: 15,
        height: 3.4,
        showMarkings: true,
      },
      {
        id: 'parking-bay-up-1',
        type: 'parking_bay',
        name: '上行紧急停车带 #1',
        visible: true,
        boreId: 'bore-up',
        station: 420,
        length: 40,
        taperLength: 12,
        extraWidth: 3.0,
        side: 'right',
        showSignage: true,
      },
      {
        id: 'portal-sign-start',
        type: 'portal_sign',
        name: '西洞口入口标牌',
        visible: true,
        boreId: 'bore-up',
        portalEnd: 'start',
        offsetFromPortal: 35,
        mountType: 'cantilever',
        title: '',
        subtitle: 'Qingshan Tunnel No.1',
        lengthText: '',
        notice: '请开灯行驶',
        backgroundColor: '#007d65',
      },
      {
        id: 'traffic-sign-start',
        type: 'portal_traffic_sign',
        name: '西洞口交通标志',
        visible: true,
        boreId: 'bore-up',
        portalEnd: 'start',
        offsetFromPortal: 36,
        mountType: 'cantilever',
        signs: [
          { id: 'ts-1', preset: 'no_lane_change', value: '', label: '禁止变道' },
          { id: 'ts-2', preset: 'speed_limit', value: '80', label: '限速 80' },
          { id: 'ts-3', preset: 'height_limit', value: '4.5m', label: '限高 4.5m' },
        ],
      },
    ],
    devices: [],
  }

  // B 隧道：距离 A 隧道出口 475m（跨谷双幅高架桥连接段，跨过深谷后精准落于第二座山西山坡脚）
  const geomB = computeContinuedTunnelGeometry(unitA.tunnel, {
    gapMeters: 475,
    lengthMeters: 755,
    turnAngleDeg: 0,
    gradePercent: corridorGrade,
    curvePreset: 'gentle_arc',
  })
  const unitB: TunnelUnitDocument = {
    id: 'tunnel-b',
    tunnel: {
      name: '青山2号隧道',
      code: 'G42-QS-02',
      startPoint: geomB.startPoint,
      endPoint: geomB.endPoint,
      controlPoints: geomB.controlPoints,
      startApproachLength: 120,
      endApproachLength: 120,
      portalArch: { ...unitA.tunnel.portalArch },
      bores: unitA.tunnel.bores.map(b => ({ ...b, startChainage: 1750 })),
    },
    wall: { ...unitA.wall },
    facilities: [
      {
        id: 'b-ped-1',
        type: 'pedestrian_passage',
        name: '2号隧道人行横洞 #1',
        visible: true,
        station: 320,
        width: 2.2,
        height: 2.8,
        hasFireDoor: true,
        wallColor: '#d5dde5',
      },
      {
        id: 'b-veh-1',
        type: 'vehicle_passage',
        name: '2号隧道车行横洞 #1',
        visible: true,
        station: 580,
        width: 4.5,
        height: 5.0,
        skewAngle: 60,
        hasRollerDoor: true,
        wallColor: '#cfd8e3',
      },
    ],
    devices: [],
  }

  // C 隧道：紧邻 B 隧道出口 0m（保留分界门头/明洞棚架，终点洞口刚好从东侧山脚自然穿出）
  const geomC = computeContinuedTunnelGeometry(unitB.tunnel, {
    gapMeters: 0,
    lengthMeters: 660,
    turnAngleDeg: 0,
    gradePercent: corridorGrade,
    curvePreset: 'gentle_arc',
  })
  const unitC: TunnelUnitDocument = {
    id: 'tunnel-c',
    tunnel: {
      name: '青山3号隧道',
      code: 'G42-QS-03',
      startPoint: geomC.startPoint,
      endPoint: geomC.endPoint,
      controlPoints: geomC.controlPoints,
      startApproachLength: 120,
      endApproachLength: 140,
      portalArch: { ...unitA.tunnel.portalArch },
      bores: unitA.tunnel.bores.map(b => ({ ...b, startChainage: 2680 })),
    },
    wall: { ...unitA.wall },
    facilities: [
      {
        id: 'c-ped-1',
        type: 'pedestrian_passage',
        name: '3号隧道人行横洞 #1',
        visible: true,
        station: 420,
        width: 2.2,
        height: 2.8,
        hasFireDoor: true,
        wallColor: '#d5dde5',
      },
    ],
    devices: [],
  }

  const connectors: TunnelConnectorConfig[] = [
    {
      id: 'conn-a-b',
      name: '1号–2号跨谷大桥连接段',
      fromTunnelId: unitA.id,
      toTunnelId: unitB.id,
      gapMeters: 475,
      structureType: 'bridge',
      ownership: 'none',
      visible: true,
      controlPoints: [],
      facilities: [],
      devices: [],
    },
    {
      id: 'conn-b-c',
      name: '2号–3号隧道分界段',
      fromTunnelId: unitB.id,
      toTunnelId: unitC.id,
      gapMeters: 0,
      structureType: 'shed',
      ownership: 'prev_tunnel',
      visible: true,
      controlPoints: [],
      facilities: [],
      devices: [],
    },
  ]

  return {
    schemaVersion: STUDIO_SCHEMA_VERSION,
    id: 'studio-tunnel-group-01',
    updatedAt: new Date().toISOString(),
    tunnel: JSON.parse(JSON.stringify(unitA.tunnel)),
    wall: JSON.parse(JSON.stringify(unitA.wall)),
    facilities: JSON.parse(JSON.stringify(unitA.facilities)),
    devices: [],
    group: {
      name: '青山隧道群',
      activeTunnelId: unitA.id,
      tunnels: [unitA, unitB, unitC],
      connectors,
    },
    extensions: {},
  }
}

/**
 * 确保任意场景文档（含旧版单隧道存档）都具备完整的 group 容器，且顶层字段与当前激活隧道保持同步
 */
export function ensureTunnelGroup(doc: TunnelSceneDocument): TunnelSceneDocument {
  if (!doc.group || !Array.isArray(doc.group.tunnels) || doc.group.tunnels.length === 0) {
    const unitId = doc.id || 'tunnel-1'
    const unit: TunnelUnitDocument = {
      id: unitId,
      tunnel: JSON.parse(JSON.stringify(doc.tunnel)),
      wall: JSON.parse(JSON.stringify(doc.wall)),
      facilities: JSON.parse(JSON.stringify(doc.facilities)),
      devices: JSON.parse(JSON.stringify(doc.devices ?? [])),
    }
    return {
      ...doc,
      group: {
        name: `${doc.tunnel.name || '未命名隧道'}群`,
        activeTunnelId: unitId,
        tunnels: [unit],
        connectors: [],
      },
    }
  }
  const active =
    doc.group.tunnels.find(t => t.id === doc.group!.activeTunnelId) ?? doc.group.tunnels[0]!
  doc.group.activeTunnelId = active.id
  // 向后兼容旧存档：将已移除的 portal_divider 形态归一化为 shed，并补齐连接段弯曲/设施/设备字段
  for (const conn of doc.group.connectors) {
    if ((conn.structureType as string) === 'portal_divider') {
      conn.structureType = 'shed'
    }
    if (!Array.isArray(conn.controlPoints)) conn.controlPoints = []
    if (!Array.isArray(conn.facilities)) conn.facilities = []
    if (!Array.isArray(conn.devices)) conn.devices = []
  }
  return doc
}

/**
 * 校验整份隧道场景文档，返回人类可读的错误提示列表
 */
export function validateSceneDocument(doc: TunnelSceneDocument): string[] {
  const errors: string[] = []
  const { tunnel, wall, facilities } = doc

  if (!tunnel.name.trim()) {
    errors.push('请填写隧道名称')
  }

  const metrics = computeTunnelAlignmentMetrics(tunnel)
  if (!Number.isFinite(metrics.horizontalLength) || metrics.horizontalLength < 50 || metrics.horizontalLength > 20000) {
    errors.push(`隧道中线计算的水平长度为 ${metrics.horizontalLength} m，须在 50 ~ 20000 m 之间`)
  }
  if (Math.abs(metrics.gradePercent) > 12 || metrics.maxAbsGradePercent > 15) {
    errors.push(`隧道局部最大纵坡达 ${metrics.maxAbsGradePercent}%（平均 ${metrics.gradePercent}%），建议控制在 ±12% 以内`)
  }
  const maxBoreOffset = tunnel.bores.reduce((acc, b) => Math.max(acc, Math.abs(b.lateralOffset)), 12)
  const minSafeRadius = Math.max(80, maxBoreOffset * 3.5)
  if (Number.isFinite(metrics.minCurveRadius) && metrics.minCurveRadius < minSafeRadius) {
    errors.push(`隧道中线最小弯曲半径为 ${metrics.minCurveRadius} m，过急弯道可能导致内侧洞筒重叠，建议调整控制点使半径大于 ${Math.round(minSafeRadius)} m`)
  }

  if (tunnel.bores.length === 0) {
    errors.push('至少需要配置 1 个隧道洞筒')
  }

  for (const bore of tunnel.bores) {
    if (!bore.name.trim()) errors.push(`洞筒 ${bore.id} 名称不能为空`)
    if (bore.laneCount < 1 || bore.laneCount > 6) errors.push(`${bore.name}：车道数须在 1 ~ 6 条之间`)
    if (bore.laneWidth < 2.5 || bore.laneWidth > 4.5) errors.push(`${bore.name}：车道宽须在 2.5 ~ 4.5 m 之间`)
  }

  if (wall.archCrownHeight <= wall.springLineHeight + 1) {
    errors.push('墙体拱顶净高必须大于起拱线高度至少 1 m')
  }

  for (const facility of facilities) {
    const descriptor = FACILITY_REGISTRY[facility.type]
    if (descriptor) {
      errors.push(...descriptor.validate(facility, tunnel, metrics.horizontalLength))
    }
  }

  return errors
}
