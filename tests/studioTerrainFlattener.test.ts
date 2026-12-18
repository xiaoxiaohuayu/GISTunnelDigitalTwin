import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildCorridorsSignature,
  buildTerrainFlattenCorridor,
  evaluateCorridorsFlattenedHeight,
  extractTunnelGroupFlattenCorridors,
} from '../src/studio/geometry/terrainFlattenMath.ts'
import {
  sampleQuantizedMeshHeightAt,
  subdivideAndFlattenQuantizedMesh,
} from '../src/studio/geometry/terrainMeshSubdivide.ts'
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

test('走廊自适应细分：超稀疏大三角形瓦片（原顶点全在走廊外）细分压平后路面全程零穿模', () => {
  const MAX_SHORT = 32767
  // 构造 400m × 400m 极稀疏瓦片（仅 4 个角点、2 个大三角形，高程恒为 900m，高出路面 50m）
  const centerLon = 103.55 * DEG_TO_RAD
  const centerLat = 30.94 * DEG_TO_RAD
  const mPerRadLat = 6378137.0
  const mPerRadLon = 6378137.0 * Math.cos(centerLat)
  const halfLon = 200 / mPerRadLon
  const halfLat = 200 / mPerRadLat
  const tileRect = {
    west: centerLon - halfLon,
    east: centerLon + halfLon,
    south: centerLat - halfLat,
    north: centerLat + halfLat,
  }

  // SW(0), SE(1), NE(2), NW(3) -> 2 个 CCW 三角形
  const quantizedVertices = new Uint16Array([
    0, MAX_SHORT, MAX_SHORT, 0, // u
    0, 0, MAX_SHORT, MAX_SHORT, // v
    MAX_SHORT, MAX_SHORT, MAX_SHORT, MAX_SHORT, // h = 900m
  ])
  const indices = new Uint16Array([0, 1, 2, 0, 2, 3])
  const encodedNormals = new Uint8Array([128, 128, 128, 128, 128, 128, 128, 128])

  const corridor = buildTerrainFlattenCorridor({
    id: 'coarse-tile-road',
    geoPoints: [
      { longitude: (centerLon - 120 / mPerRadLon) / DEG_TO_RAD, latitude: 30.94, elevation: 850 },
      { longitude: (centerLon + 120 / mPerRadLon) / DEG_TO_RAD, latitude: 30.94, elevation: 850 },
    ],
    halfWidth: 18,
    slopeWidth: 24,
    clearanceBelowRoad: 2.2,
    startFadeMeters: 6,
    endFadeMeters: 6,
  })
  assert.ok(corridor)

  const out = subdivideAndFlattenQuantizedMesh(
    {
      quantizedVertices,
      indices,
      minimumHeight: 800,
      maximumHeight: 900,
      tileRect,
      encodedNormals,
    },
    [corridor],
    { targetEdgeMeters: 6, maxIterations: 9 },
  )

  assert.equal(out.modified, true, '大三角形跨越走廊必须触发局部细分与压平')
  assert.ok(out.stats.finalVertexCount > 50, `应生成足够细分顶点，实际 ${out.stats.finalVertexCount}`)
  assert.equal(
    out.encodedNormals?.length,
    out.stats.finalVertexCount * 2,
    '细分后法线数组长度必须与顶点数严格匹配',
  )

  // 验证所有三角形均为合法 CCW（面积 > 0）且索引无越界
  const vCount = out.stats.finalVertexCount
  for (let t = 0; t + 2 < out.indices.length; t += 3) {
    const i0 = out.indices[t]!
    const i1 = out.indices[t + 1]!
    const i2 = out.indices[t + 2]!
    assert.ok(i0 < vCount && i1 < vCount && i2 < vCount)
    const x0 = out.quantizedVertices[i0]!
    const y0 = out.quantizedVertices[vCount + i0]!
    const x1 = out.quantizedVertices[i1]!
    const y1 = out.quantizedVertices[vCount + i1]!
    const x2 = out.quantizedVertices[i2]!
    const y2 = out.quantizedVertices[vCount + i2]!
    const cross = (x1 - x0) * (y2 - y0) - (y1 - y0) * (x2 - x0)
    assert.ok(cross > 0, `三角形 #${t / 3} 必须保持 CCW 正面积，实际 cross=${cross}`)
  }

  // 沿道路中心线与左右路肩（±14m）密集采样：任何位置高度都必须严格低于路面（850m）
  for (let dx = -90; dx <= 90; dx += 15) {
    for (const dy of [-14, 0, 14]) {
      const h = sampleQuantizedMeshHeightAt(
        out,
        tileRect,
        centerLon + dx / mPerRadLon,
        centerLat + dy / mPerRadLat,
      )
      assert.ok(h !== null, `采样点 (${dx}, ${dy}) 应落在瓦片内`)
      assert.ok(
        h! <= 850 - 2.0,
        `路面 (${dx}m, ${dy}m) 处地形高程应 <= 848m 防止穿模，实际 ${h!.toFixed(2)}m`,
      )
    }
  }

  // 瓦片远离走廊的角落（距中心 180m）应保持原始山高 900m
  const cornerH = sampleQuantizedMeshHeightAt(
    out,
    tileRect,
    centerLon + 180 / mPerRadLon,
    centerLat + 180 / mPerRadLat,
  )
  assert.ok(cornerH !== null && Math.abs(cornerH! - 900) < 0.2, `远端山体应保持 900m，实际 ${cornerH}`)
})

test('跨瓦片共享边界细分对称一致性：相邻两瓦片独立细分后共享边界零裂缝', () => {
  const MAX_SHORT = 32767
  const splitLon = 103.55 * DEG_TO_RAD
  const centerLat = 30.94 * DEG_TO_RAD
  const mPerRadLat = 6378137.0
  const mPerRadLon = 6378137.0 * Math.cos(centerLat)
  const tileW = 300 / mPerRadLon
  const tileHalfH = 150 / mPerRadLat

  const leftRect = {
    west: splitLon - tileW,
    east: splitLon,
    south: centerLat - tileHalfH,
    north: centerLat + tileHalfH,
  }
  const rightRect = {
    west: splitLon,
    east: splitLon + tileW,
    south: centerLat - tileHalfH,
    north: centerLat + tileHalfH,
  }

  const baseVerts = new Uint16Array([
    0, MAX_SHORT, MAX_SHORT, 0,
    0, 0, MAX_SHORT, MAX_SHORT,
    MAX_SHORT, MAX_SHORT, MAX_SHORT, MAX_SHORT,
  ])
  const baseIdx = new Uint16Array([0, 1, 2, 0, 2, 3])

  // 走廊斜穿两瓦片共享经线 splitLon
  const corridor = buildTerrainFlattenCorridor({
    id: 'cross-seam-road',
    geoPoints: [
      { longitude: (splitLon - 140 / mPerRadLon) / DEG_TO_RAD, latitude: (centerLat - 40 / mPerRadLat) / DEG_TO_RAD, elevation: 850 },
      { longitude: (splitLon + 140 / mPerRadLon) / DEG_TO_RAD, latitude: (centerLat + 40 / mPerRadLat) / DEG_TO_RAD, elevation: 850 },
    ],
    halfWidth: 18,
    slopeWidth: 24,
    clearanceBelowRoad: 2.2,
    startFadeMeters: 6,
    endFadeMeters: 6,
  })
  assert.ok(corridor)

  const leftOut = subdivideAndFlattenQuantizedMesh(
    { quantizedVertices: baseVerts, indices: baseIdx, minimumHeight: 800, maximumHeight: 900, tileRect: leftRect },
    [corridor],
    { targetEdgeMeters: 8, maxIterations: 5 },
  )
  const rightOut = subdivideAndFlattenQuantizedMesh(
    { quantizedVertices: baseVerts, indices: baseIdx, minimumHeight: 800, maximumHeight: 900, tileRect: rightRect },
    [corridor],
    { targetEdgeMeters: 8, maxIterations: 5 },
  )

  const extractEdgeProfile = (
    out: typeof leftOut,
    edgeIndices: number[],
  ): Array<{ v: number; h: number }> => {
    const n = out.stats.finalVertexCount
    const span = out.maximumHeight - out.minimumHeight
    return edgeIndices
      .map(idx => ({
        v: out.quantizedVertices[n + idx]!,
        h: out.minimumHeight + (out.quantizedVertices[2 * n + idx]! / MAX_SHORT) * span,
      }))
      .sort((a, b) => a.v - b.v)
  }

  const leftEast = extractEdgeProfile(leftOut, leftOut.eastIndices)
  const rightWest = extractEdgeProfile(rightOut, rightOut.westIndices)

  assert.equal(leftEast.length, rightWest.length, '共享边界细分后的顶点数量必须完全一致')
  assert.ok(leftEast.length > 6, '共享边界穿过走廊处应产生细分顶点')
  for (let i = 0; i < leftEast.length; i++) {
    assert.equal(leftEast[i]!.v, rightWest[i]!.v, `边界第 ${i} 个顶点的量化纬度 v 必须严格一致`)
    assert.ok(
      Math.abs(leftEast[i]!.h - rightWest[i]!.h) < 0.05,
      `边界第 ${i} 个顶点的压平高程必须一致，左=${leftEast[i]!.h} 右=${rightWest[i]!.h}`,
    )
  }
})
