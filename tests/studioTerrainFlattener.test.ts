import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildCorridorsSignature,
  buildTerrainFlattenCorridor,
  evaluateCorridorsFlattenedHeight,
  extractTunnelGroupFlattenCorridors,
} from '../src/studio/geometry/terrainFlattenMath.ts'
import type { TunnelSceneDocument, TunnelUnitDocument } from '../src/studio/schema/tunnelSchema.ts'
import { computeEndPointFromVector } from '../src/studio/geometry/alignmentMath.ts'
import { computeContinuedTunnelGeometry } from '../src/studio/geometry/tunnelGroupMath.ts'

const DEG_TO_RAD = Math.PI / 180

test('通用地形压平函数：高出路面的斜坡精准压平、深谷原样保留、外侧平滑放坡', () => {
  const corridor = buildTerrainFlattenCorridor({
    id: 'test-open-road',
    geoPoints: [
      { longitude: 103.55, latitude: 30.94, elevation: 850 },
      { longitude: 103.551, latitude: 30.94, elevation: 850 },
    ],
    halfWidth: 16,
    slopeWidth: 24,
    clearanceBelowRoad: 2,
    startFadeMeters: 10,
    endFadeMeters: 10,
  })
  assert.ok(corridor, '走廊应成功构造')

  const midLon = 103.5505 * DEG_TO_RAD
  const midLat = 30.94 * DEG_TO_RAD

  // 1. 路基中心点高出路面 30m：应被精准压平至 850 - 2 = 848m
  const flattenedCenter = evaluateCorridorsFlattenedHeight(midLon, midLat, 880, [corridor])
  assert.ok(Math.abs(flattenedCenter - 848) < 1e-6, `中心压平高度应为 848m，实际 ${flattenedCenter}`)

  // 2. 深谷区域原本比路面低 25m：应严格只降不升，保持 825m 不变
  const valleyKept = evaluateCorridorsFlattenedHeight(midLon, midLat, 825, [corridor])
  assert.equal(valleyKept, 825, '低于路面的深谷地形不应被抬高')

  // 3. 外侧放坡带中点（距中心约 28m）：应平滑过渡在 848m 与 880m 之间
  const offsetLatRad = midLat + 28 / corridor.metersPerRadLat
  const slopeMid = evaluateCorridorsFlattenedHeight(midLon, offsetLatRad, 880, [corridor])
  assert.ok(slopeMid > 852 && slopeMid < 876, `放坡中点应平滑过渡，实际 ${slopeMid}`)

  // 4. 放坡带以外（距中心 50m）：应 100% 保持原山高 880m
  const farLatRad = midLat + 50 / corridor.metersPerRadLat
  const farHeight = evaluateCorridorsFlattenedHeight(midLon, farLatRad, 880, [corridor])
  assert.equal(farHeight, 880, '放坡带之外不应影响原山体')

  // 5. 洞门端淡入保护点（起点 s = 0）：应完全保留原山高 880m，不压塌洞门正上方山峰
  const startLon = 103.55 * DEG_TO_RAD
  const portalProtected = evaluateCorridorsFlattenedHeight(startLon, midLat, 880, [corridor])
  assert.equal(portalProtected, 880, '洞门保护端点不应被压塌')
})

test('extractTunnelGroupFlattenCorridors 自动从隧道群提取全部自由引道与跨谷大桥走廊', () => {
  const startA = { longitude: 103.544186, latitude: 30.940233, elevation: 863 }
  const endA = computeEndPointFromVector(startA, 1000, 60, -1.5)
  const makeUnit = (id: string, startPoint: typeof startA, endPoint: typeof startA): TunnelUnitDocument => ({
    id,
    tunnel: {
      name: id,
      code: id,
      startPoint,
      endPoint,
      controlPoints: [],
      startApproachLength: 200,
      endApproachLength: 200,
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
        { id: 'up', name: '上行', direction: 'upbound', laneCount: 2, laneWidth: 3.5, lateralOffset: -12, startChainage: 0, visible: true },
        { id: 'down', name: '下行', direction: 'downbound', laneCount: 2, laneWidth: 3.5, lateralOffset: 12, startChainage: 0, visible: true },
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

  const unitA = makeUnit('tunnel-a', startA, endA)
  const geomB = computeContinuedTunnelGeometry(unitA.tunnel, { gapMeters: 410, lengthMeters: 820, turnAngleDeg: 0, gradePercent: -1.5 })
  const unitB = makeUnit('tunnel-b', geomB.startPoint, geomB.endPoint)
  const geomC = computeContinuedTunnelGeometry(unitB.tunnel, { gapMeters: 0, lengthMeters: 660, turnAngleDeg: 0, gradePercent: -1.5 })
  const unitC = makeUnit('tunnel-c', geomC.startPoint, geomC.endPoint)

  const doc: TunnelSceneDocument = {
    schemaVersion: 1,
    id: 'test-group',
    updatedAt: '',
    tunnel: unitA.tunnel,
    wall: unitA.wall,
    facilities: [],
    devices: [],
    group: {
      name: '测试群',
      activeTunnelId: 'tunnel-a',
      tunnels: [unitA, unitB, unitC],
      connectors: [
        { id: 'conn-a-b', name: '跨谷桥', fromTunnelId: 'tunnel-a', toTunnelId: 'tunnel-b', gapMeters: 410, structureType: 'bridge', ownership: 'none', visible: true, controlPoints: [], facilities: [], devices: [] },
        { id: 'conn-b-c', name: '分界段', fromTunnelId: 'tunnel-b', toTunnelId: 'tunnel-c', gapMeters: 0, structureType: 'shed', ownership: 'prev_tunnel', visible: true, controlPoints: [], facilities: [], devices: [] },
      ],
    },
    extensions: {},
  }

  const corridors = extractTunnelGroupFlattenCorridors(doc)
  const ids = corridors.map(c => c.id)

  assert.ok(ids.includes('tunnel-a:start-approach'), '应自动提取 1 号西端自由引道')
  assert.ok(ids.includes('tunnel-c:end-approach'), '应自动提取 3 号东端自由引道')
  assert.ok(ids.includes('conn:conn-a-b'), '应自动提取 1-2 号跨谷大桥露天连接段')
  assert.ok(!ids.includes('conn:conn-b-c'), '0m 紧邻分界棚洞不应生成露天压平走廊')

  const sig1 = buildCorridorsSignature(corridors)
  const sig2 = buildCorridorsSignature(extractTunnelGroupFlattenCorridors(doc))
  assert.equal(sig1, sig2, '相同几何应产生稳定签名，避免无谓重载地形瓦片')
})
