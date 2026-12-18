/**
 * QuantizedMesh 地形瓦片走廊自适应局部细分与压平纯数学库（零 Cesium 依赖）
 *
 * 解决的问题：
 * Cesium World Terrain 在山区最高级瓦片（通常 L13~L14）中，三角形边长可达 30m~120m，
 * 远宽于高速公路洞外引道与桥梁。仅修改原始顶点高程时，跨过路面的大三角形仍会整片高出路面造成穿模。
 *
 * 算法要点：
 * 1. 纯地理对称边中点细分（1-2-3 无 T-junction 细分）：
 *    仅对包围盒命中压平走廊且边长大于 targetEdgeMeters 的三角形边进行局部细分，
 *    其余 95%+ 山体区域保持原网格零开销；
 * 2. 跨瓦片零裂缝保证：
 *    边的细分判定、量化中点 (uMid, vMid) 与原始高程线性插值严格对端点顺序对称且只依赖地理坐标，
 *    相邻瓦片对共享边界边做出完全一致的细分决策，并重建 west/south/east/north 边界索引；
 * 3. 先在原始高程面上细分、最后统一按经纬度求值只降不升（cut-only）压平，
 *    既保留深谷与平滑放坡，又确保路面下方彻底净空。
 */
import {
  evaluateCorridorsFlattenedHeight,
  geoBboxesIntersect,
  type GeoBoundingBoxRad,
  type TerrainFlattenCorridor,
} from './terrainFlattenMath.ts'

const MAX_SHORT = 32767
const WGS84_A = 6378137.0

export interface QuantizedMeshInput {
  /** 长度为 3 * vertexCount：[u0..uN-1, v0..vN-1, h0..hN-1] */
  quantizedVertices: Uint16Array
  /** 三角形顶点索引（长度 3 * triCount） */
  indices: Uint16Array | Uint32Array
  /** 瓦片原始最小高程（米） */
  minimumHeight: number
  /** 瓦片原始最大高程（米） */
  maximumHeight: number
  /** 瓦片地理范围（弧度） */
  tileRect: GeoBoundingBoxRad
  /** 可选：八面体编码顶点法线（长度 2 * vertexCount） */
  encodedNormals?: Uint8Array
}

export interface SubdivideFlattenOptions {
  /** 走廊区域内允许的最大三角形边长（米，默认 8m） */
  targetEdgeMeters?: number
  /** 最大细分轮数（默认 5 轮，可将 256m 大边细化至 8m） */
  maxIterations?: number
  /** 单瓦片最大顶点数安全上限（默认 32768） */
  maxVertices?: number
}

export interface QuantizedMeshOutput {
  /** 是否有顶点被压平或细分修改 */
  modified: boolean
  quantizedVertices: Uint16Array
  indices: Uint16Array | Uint32Array
  minimumHeight: number
  maximumHeight: number
  westIndices: number[]
  southIndices: number[]
  eastIndices: number[]
  northIndices: number[]
  encodedNormals?: Uint8Array
  /** 统计信息，便于诊断与单元测试断言 */
  stats: {
    originalVertexCount: number
    finalVertexCount: number
    originalTriangleCount: number
    finalTriangleCount: number
    iterations: number
  }
}

/** 轻量八面体法线解码（与 Cesium AttributeCompression.octDecode 兼容） */
function octDecode(xByte: number, yByte: number): [number, number, number] {
  const x = (xByte / 255) * 2 - 1
  const y = (yByte / 255) * 2 - 1
  let z = 1 - (Math.abs(x) + Math.abs(y))
  let nx = x
  let ny = y
  if (z < 0) {
    const oldX = nx
    nx = (1 - Math.abs(ny)) * (oldX >= 0 ? 1 : -1)
    ny = (1 - Math.abs(oldX)) * (ny >= 0 ? 1 : -1)
  }
  const len = Math.hypot(nx, ny, z) || 1
  return [nx / len, ny / len, z / len]
}

/** 轻量八面体法线编码 */
function octEncode(nx: number, ny: number, nz: number): [number, number] {
  const sum = Math.abs(nx) + Math.abs(ny) + Math.abs(nz) || 1
  let x = nx / sum
  let y = ny / sum
  if (nz < 0) {
    const oldX = x
    x = (1 - Math.abs(y)) * (oldX >= 0 ? 1 : -1)
    y = (1 - Math.abs(oldX)) * (y >= 0 ? 1 : -1)
  }
  const bx = Math.max(0, Math.min(255, Math.round((x * 0.5 + 0.5) * 255)))
  const by = Math.max(0, Math.min(255, Math.round((y * 0.5 + 0.5) * 255)))
  return [bx, by]
}

/**
 * 计算地理点到单条走廊中心折线的最小水平距离（米）
 */
function distancePointToCorridorMeters(
  lonRad: number,
  latRad: number,
  c: TerrainFlattenCorridor,
): number {
  const pe = (lonRad - c.originLonRad) * c.metersPerRadLon
  const pn = (latRad - c.originLatRad) * c.metersPerRadLat
  let bestDistSq = Infinity
  const pts = c.points
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i]!
    const b = pts[i + 1]!
    const de = b.e - a.e
    const dn = b.n - a.n
    const lenSq = de * de + dn * dn
    let t = 0
    if (lenSq > 1e-6) {
      t = ((pe - a.e) * de + (pn - a.n) * dn) / lenSq
      if (t < 0) t = 0
      else if (t > 1) t = 1
    }
    const projE = a.e + de * t
    const projN = a.n + dn * t
    const distSq = (pe - projE) * (pe - projE) + (pn - projN) * (pn - projN)
    if (distSq < bestDistSq) bestDistSq = distSq
  }
  return Math.sqrt(bestDistSq)
}

/**
 * 判断一条边是否需要细分（严格对端点顺序对称）：
 * - 走廊核心带（路面 + 路肩 + 缓冲）：细化至 targetEdgeMeters（默认 6m），确保跨路三角形全部顶点落入净平区；
 * - 外侧放坡过渡带：细化至 targetEdgeMeters * 2.2，平滑过渡回原山体且控制总顶点数。
 */
function shouldSplitEdgeForCorridors(
  lonA: number,
  latA: number,
  lonB: number,
  latB: number,
  edgeLenMeters: number,
  targetEdgeMeters: number,
  corridors: readonly TerrainFlattenCorridor[],
): boolean {
  if (edgeLenMeters <= targetEdgeMeters) return false

  const eWest = lonA < lonB ? lonA : lonB
  const eEast = lonA > lonB ? lonA : lonB
  const eSouth = latA < latB ? latA : latB
  const eNorth = latA > latB ? latA : latB
  const edgeBox: GeoBoundingBoxRad = {
    west: eWest,
    south: eSouth,
    east: eEast,
    north: eNorth,
  }
  const midLon = (lonA + lonB) * 0.5
  const midLat = (latA + latB) * 0.5
  const slopeTargetEdge = targetEdgeMeters * 2.2

  for (let i = 0; i < corridors.length; i++) {
    const c = corridors[i]!
    if (!geoBboxesIntersect(edgeBox, c.bbox)) continue
    const midDist = distancePointToCorridorMeters(midLon, midLat, c)
    // 1. 核心路槽区（含半个边长缓冲，保证跨越核心区的任何长边必被细化至 targetEdgeMeters）
    if (midDist <= c.halfWidth + 8 + edgeLenMeters * 0.55) {
      return true
    }
    // 2. 外侧放坡过渡带（细化至 ~13m 即可平滑衔接山坡）
    if (edgeLenMeters > slopeTargetEdge && midDist <= c.halfWidth + c.slopeWidth + edgeLenMeters * 0.55) {
      return true
    }
  }
  return false
}

/**
 * 判断任意单个点（如三角形质心）是否处于走廊压平带内，并估算在细分网格内任意点上的压平高程
 */
export function sampleQuantizedMeshHeightAt(
  mesh: Pick<QuantizedMeshOutput, 'quantizedVertices' | 'indices' | 'minimumHeight' | 'maximumHeight'>,
  tileRect: GeoBoundingBoxRad,
  lonRad: number,
  latRad: number,
): number | null {
  const verts = mesh.quantizedVertices
  const vCount = Math.floor(verts.length / 3)
  if (vCount < 3) return null
  const lonSpan = tileRect.east - tileRect.west
  const latSpan = tileRect.north - tileRect.south
  const hSpan = mesh.maximumHeight - mesh.minimumHeight
  const uTarget = ((lonRad - tileRect.west) / lonSpan) * MAX_SHORT
  const vTarget = ((latRad - tileRect.south) / latSpan) * MAX_SHORT

  const indices = mesh.indices
  for (let t = 0; t + 2 < indices.length; t += 3) {
    const i0 = indices[t]!
    const i1 = indices[t + 1]!
    const i2 = indices[t + 2]!
    const x0 = verts[i0]!
    const y0 = verts[vCount + i0]!
    const x1 = verts[i1]!
    const y1 = verts[vCount + i1]!
    const x2 = verts[i2]!
    const y2 = verts[vCount + i2]!

    const denom = (y1 - y2) * (x0 - x2) + (x2 - x1) * (y0 - y2)
    if (Math.abs(denom) < 1e-9) continue
    const w0 = ((y1 - y2) * (uTarget - x2) + (x2 - x1) * (vTarget - y2)) / denom
    const w1 = ((y2 - y0) * (uTarget - x2) + (x0 - x2) * (vTarget - y2)) / denom
    const w2 = 1 - w0 - w1
    if (w0 >= -1e-6 && w1 >= -1e-6 && w2 >= -1e-6) {
      const h0 = mesh.minimumHeight + (verts[2 * vCount + i0]! / MAX_SHORT) * hSpan
      const h1 = mesh.minimumHeight + (verts[2 * vCount + i1]! / MAX_SHORT) * hSpan
      const h2 = mesh.minimumHeight + (verts[2 * vCount + i2]! / MAX_SHORT) * hSpan
      return w0 * h0 + w1 * h1 + w2 * h2
    }
  }
  return null
}

/**
 * 对单个 QuantizedMesh 瓦片执行走廊自适应局部三角形细分与无损压平重编码
 */
export function subdivideAndFlattenQuantizedMesh(
  input: QuantizedMeshInput,
  corridors: readonly TerrainFlattenCorridor[],
  options: SubdivideFlattenOptions = {},
): QuantizedMeshOutput {
  const srcVertices = input.quantizedVertices
  const origVertexCount = Math.floor(srcVertices.length / 3)
  const origTriCount = Math.floor(input.indices.length / 3)

  const unchanged = (): QuantizedMeshOutput => {
    const westIndices: number[] = []
    const southIndices: number[] = []
    const eastIndices: number[] = []
    const northIndices: number[] = []
    for (let i = 0; i < origVertexCount; i++) {
      const u = srcVertices[i]!
      const v = srcVertices[origVertexCount + i]!
      if (u === 0) westIndices.push(i)
      if (u === MAX_SHORT) eastIndices.push(i)
      if (v === 0) southIndices.push(i)
      if (v === MAX_SHORT) northIndices.push(i)
    }
    return {
      modified: false,
      quantizedVertices: srcVertices,
      indices: input.indices,
      minimumHeight: input.minimumHeight,
      maximumHeight: input.maximumHeight,
      westIndices,
      southIndices,
      eastIndices,
      northIndices,
      encodedNormals: input.encodedNormals,
      stats: {
        originalVertexCount: origVertexCount,
        finalVertexCount: origVertexCount,
        originalTriangleCount: origTriCount,
        finalTriangleCount: origTriCount,
        iterations: 0,
      },
    }
  }

  if (origVertexCount < 3 || origTriCount === 0 || corridors.length === 0) {
    return unchanged()
  }

  const targetEdgeMeters = Math.max(2, options.targetEdgeMeters ?? 6)
  const maxIterations = Math.max(0, Math.min(10, options.maxIterations ?? 9))
  const maxVertices = Math.max(origVertexCount, options.maxVertices ?? 32768)

  const { tileRect, minimumHeight: oldMinH, maximumHeight: oldMaxH } = input
  const oldSpan = oldMaxH - oldMinH
  const lonSpan = tileRect.east - tileRect.west
  const latSpan = tileRect.north - tileRect.south
  const midLatRad = (tileRect.south + tileRect.north) * 0.5
  const metersPerRadLat = WGS84_A
  const metersPerRadLon = Math.max(1e-3, WGS84_A * Math.cos(midLatRad))

  // 动态顶点数组（保存量化 u/v、地理经纬度与原始高程 rawH）
  const us: number[] = new Array(origVertexCount)
  const vs: number[] = new Array(origVertexCount)
  const lons: number[] = new Array(origVertexCount)
  const lats: number[] = new Array(origVertexCount)
  const rawHs: number[] = new Array(origVertexCount)

  const hasNormals =
    Boolean(input.encodedNormals) && input.encodedNormals!.length >= origVertexCount * 2
  const normals: number[] = hasNormals ? Array.from(input.encodedNormals!.subarray(0, origVertexCount * 2)) : []

  for (let i = 0; i < origVertexCount; i++) {
    const u = srcVertices[i]!
    const v = srcVertices[origVertexCount + i]!
    const hq = srcVertices[2 * origVertexCount + i]!
    us[i] = u
    vs[i] = v
    lons[i] = tileRect.west + (u / MAX_SHORT) * lonSpan
    lats[i] = tileRect.south + (v / MAX_SHORT) * latSpan
    rawHs[i] = oldMinH + (hq / MAX_SHORT) * oldSpan
  }

  let curIndices: number[] = Array.from(input.indices)
  let iterationsDone = 0

  // 多轮无 T-junction 局部边细分（仅细分跨越或邻接走廊的长边）
  for (let iter = 0; iter < maxIterations; iter++) {
    if (us.length >= maxVertices) break

    const edgeMidMap = new Map<number, number>()
    let anySplit = false
    const vCountAtStart = us.length
    // 使用安全整数编码无向边键（支持顶点数高达 6700 万而不溢出 53-bit 安全整数）
    const keyStride = Math.max(65536, vCountAtStart + 1)

    const getOrSplitEdge = (a: number, b: number): number => {
      const lo = a < b ? a : b
      const hi = a < b ? b : a
      const key = lo * keyStride + hi
      const existing = edgeMidMap.get(key)
      if (existing !== undefined) return existing

      const uA = us[lo]!
      const vA = vs[lo]!
      const uB = us[hi]!
      const vB = vs[hi]!
      const uMid = Math.round((uA + uB) * 0.5)
      const vMid = Math.round((vA + vB) * 0.5)
      if ((uMid === uA && vMid === vA) || (uMid === uB && vMid === vB)) {
        edgeMidMap.set(key, -1)
        return -1
      }

      const lonA = lons[lo]!
      const latA = lats[lo]!
      const lonB = lons[hi]!
      const latB = lats[hi]!
      const edgeLen = Math.hypot((lonB - lonA) * metersPerRadLon, (latB - latA) * metersPerRadLat)

      if (
        !shouldSplitEdgeForCorridors(lonA, latA, lonB, latB, edgeLen, targetEdgeMeters, corridors)
      ) {
        edgeMidMap.set(key, -1)
        return -1
      }

      if (us.length >= maxVertices) {
        edgeMidMap.set(key, -1)
        return -1
      }

      const midIdx = us.length
      us.push(uMid)
      vs.push(vMid)
      lons.push(tileRect.west + (uMid / MAX_SHORT) * lonSpan)
      lats.push(tileRect.south + (vMid / MAX_SHORT) * latSpan)
      rawHs.push((rawHs[lo]! + rawHs[hi]!) * 0.5)

      if (hasNormals) {
        const nA = octDecode(normals[lo * 2]!, normals[lo * 2 + 1]!)
        const nB = octDecode(normals[hi * 2]!, normals[hi * 2 + 1]!)
        const sx = nA[0] + nB[0]
        const sy = nA[1] + nB[1]
        const sz = nA[2] + nB[2]
        const slen = Math.hypot(sx, sy, sz)
        const [bx, by] =
          slen > 1e-5 ? octEncode(sx / slen, sy / slen, sz / slen) : [normals[lo * 2]!, normals[lo * 2 + 1]!]
        normals.push(bx, by)
      }

      edgeMidMap.set(key, midIdx)
      anySplit = true
      return midIdx
    }

    const nextIndices: number[] = []
    const triCount = Math.floor(curIndices.length / 3)

    const distSqMeters = (i: number, j: number): number => {
      const de = (lons[j]! - lons[i]!) * metersPerRadLon
      const dn = (lats[j]! - lats[i]!) * metersPerRadLat
      return de * de + dn * dn
    }

    for (let t = 0; t < triCount; t++) {
      const a = curIndices[t * 3]!
      const b = curIndices[t * 3 + 1]!
      const c = curIndices[t * 3 + 2]!

      const mAB = getOrSplitEdge(a, b)
      const mBC = getOrSplitEdge(b, c)
      const mCA = getOrSplitEdge(c, a)

      const splitCount = (mAB >= 0 ? 1 : 0) + (mBC >= 0 ? 1 : 0) + (mCA >= 0 ? 1 : 0)
      if (splitCount === 0) {
        nextIndices.push(a, b, c)
      } else if (splitCount === 3) {
        nextIndices.push(a, mAB, mCA)
        nextIndices.push(mAB, b, mBC)
        nextIndices.push(mCA, mBC, c)
        nextIndices.push(mAB, mBC, mCA)
      } else if (splitCount === 1) {
        if (mAB >= 0) {
          nextIndices.push(a, mAB, c, mAB, b, c)
        } else if (mBC >= 0) {
          nextIndices.push(b, mBC, a, mBC, c, a)
        } else {
          nextIndices.push(c, mCA, b, mCA, a, b)
        }
      } else {
        // 2 条边细分：旋转使未细分边位于 (v2, v0)，已细分边为 (v0, v1) -> m01 与 (v1, v2) -> m12
        let v0: number
        let v1: number
        let v2: number
        let m01: number
        let m12: number
        if (mCA < 0) {
          v0 = a
          v1 = b
          v2 = c
          m01 = mAB
          m12 = mBC
        } else if (mAB < 0) {
          v0 = b
          v1 = c
          v2 = a
          m01 = mBC
          m12 = mCA
        } else {
          v0 = c
          v1 = a
          v2 = b
          m01 = mCA
          m12 = mAB
        }
        nextIndices.push(m01, v1, m12)
        // 四边形 (v0, m01, m12, v2) 选较短对角线切分，保持高质量三角形与一致 CCW 绕序
        if (distSqMeters(v0, m12) <= distSqMeters(v2, m01)) {
          nextIndices.push(v0, m01, m12, v0, m12, v2)
        } else {
          nextIndices.push(v0, m01, v2, m01, m12, v2)
        }
      }
    }

    if (!anySplit) break
    curIndices = nextIndices
    iterationsDone++
  }

  // 对所有（原始 + 细分新增）顶点统一执行纯经纬度 cut-only 压平
  const finalVertexCount = us.length
  const finalHeights = new Float64Array(finalVertexCount)
  let heightModified = false
  let newMinH = Infinity
  let newMaxH = -Infinity

  for (let i = 0; i < finalVertexCount; i++) {
    const rawH = rawHs[i]!
    const nextH = evaluateCorridorsFlattenedHeight(lons[i]!, lats[i]!, rawH, corridors)
    finalHeights[i] = nextH
    if (Math.abs(nextH - rawH) > 0.02) {
      heightModified = true
    }
    if (nextH < newMinH) newMinH = nextH
    if (nextH > newMaxH) newMaxH = nextH
  }

  // 若细分后发现整个走廊范围内所有地形原本都已低于路面（无任何高度变化），直接原样返回节省内存
  if (!heightModified) {
    return unchanged()
  }

  const newSpan = Math.max(0.01, newMaxH - newMinH)
  const nextVertices = new Uint16Array(finalVertexCount * 3)
  const westIndices: number[] = []
  const southIndices: number[] = []
  const eastIndices: number[] = []
  const northIndices: number[] = []

  for (let i = 0; i < finalVertexCount; i++) {
    const u = us[i]!
    const v = vs[i]!
    nextVertices[i] = u
    nextVertices[finalVertexCount + i] = v
    const norm = Math.max(0, Math.min(1, (finalHeights[i]! - newMinH) / newSpan))
    nextVertices[2 * finalVertexCount + i] = Math.round(norm * MAX_SHORT)

    if (u === 0) westIndices.push(i)
    if (u === MAX_SHORT) eastIndices.push(i)
    if (v === 0) southIndices.push(i)
    if (v === MAX_SHORT) northIndices.push(i)
  }

  // 含裙边顶点的总顶点数若超 65535 自动升为 Uint32Array
  const totalWithSkirts =
    finalVertexCount + westIndices.length + southIndices.length + eastIndices.length + northIndices.length
  const nextIndices =
    totalWithSkirts > 65535 ? new Uint32Array(curIndices) : new Uint16Array(curIndices)

  return {
    modified: true,
    quantizedVertices: nextVertices,
    indices: nextIndices,
    minimumHeight: newMinH,
    maximumHeight: newMaxH,
    westIndices,
    southIndices,
    eastIndices,
    northIndices,
    encodedNormals: hasNormals ? new Uint8Array(normals) : undefined,
    stats: {
      originalVertexCount: origVertexCount,
      finalVertexCount,
      originalTriangleCount: origTriCount,
      finalTriangleCount: Math.floor(curIndices.length / 3),
      iterations: iterationsDone,
    },
  }
}
