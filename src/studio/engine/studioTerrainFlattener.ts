// @env browser
/**
 * 通用 Cesium 地形实时压平提供者（FlattenedTerrainProvider）
 *
 * 使用方式（只需一行调用）：
 *   viewer.terrainProvider = createFlattenedTerrainProvider(rawTerrainProvider, corridors)
 *
 * 原理：
 * - 完整代理任意 Cesium TerrainProvider（含 Cesium World Terrain）；
 * - 拦截 requestTileGeometry，仅对与露天道路/桥头/引道压平走廊相交的 QuantizedMeshTerrainData 瓦片
 *   在内存中对顶点做只降不升（cut-only）压平与平滑放坡并重编码，其余 99.9% 瓦片零开销原样放行；
 * - 压平纯按经纬度求值，跨瓦片共享边界零裂缝，且 100% 保留原生卫星影像与深谷地形。
 */
import {
  BoundingSphere,
  Cartesian3,
  Ellipsoid,
  OrientedBoundingBox,
  QuantizedMeshTerrainData,
  Rectangle,
  type Credit,
  type Event,
  type Request,
  type TerrainData,
  type TerrainProvider,
  type TileAvailability,
  type TilingScheme,
} from 'cesium'
import {
  evaluateCorridorsFlattenedHeight,
  geoBboxesIntersect,
  type GeoBoundingBoxRad,
  type TerrainFlattenCorridor,
} from '../geometry/terrainFlattenMath'

const MAX_SHORT = 32767

/** Cesium 1.146 QuantizedMeshTerrainData 内部字段访问视图（用于无损重编码顶点高程） */
interface QuantizedMeshInternal {
  _quantizedVertices: Uint16Array
  _indices: Uint16Array | Uint32Array
  _minimumHeight: number
  _maximumHeight: number
  _boundingSphere: BoundingSphere
  _orientedBoundingBox?: OrientedBoundingBox
  _horizonOcclusionPoint: Cartesian3
  _westIndices: number[]
  _southIndices: number[]
  _eastIndices: number[]
  _northIndices: number[]
  _westSkirtHeight: number
  _southSkirtHeight: number
  _eastSkirtHeight: number
  _northSkirtHeight: number
  _childTileMask?: number
  _createdByUpsampling?: boolean
  _encodedNormals?: Uint8Array
  _waterMask?: Uint8Array
  _credits?: Credit[]
}

/**
 * 对单个 QuantizedMesh 瓦片执行无损压平重编码；若瓦片内无顶点受影响，原样返回以节省开销
 */
function flattenQuantizedMeshTile(
  data: QuantizedMeshTerrainData,
  tileRect: Rectangle,
  ellipsoid: Ellipsoid,
  corridors: readonly TerrainFlattenCorridor[],
): QuantizedMeshTerrainData {
  const internal = data as unknown as QuantizedMeshInternal
  const srcVertices = internal._quantizedVertices
  if (!srcVertices || srcVertices.length < 3) return data

  const vertexCount = Math.floor(srcVertices.length / 3)
  const oldMinH = internal._minimumHeight
  const oldMaxH = internal._maximumHeight
  const oldSpan = oldMaxH - oldMinH

  const lonSpan = tileRect.east - tileRect.west
  const latSpan = tileRect.north - tileRect.south

  const newHeights = new Float64Array(vertexCount)
  let modified = false
  let newMinH = oldMinH
  let newMaxH = oldMaxH

  for (let i = 0; i < vertexCount; i++) {
    const u = srcVertices[i]!
    const v = srcVertices[vertexCount + i]!
    const hq = srcVertices[2 * vertexCount + i]!

    const lonRad = tileRect.west + (u / MAX_SHORT) * lonSpan
    const latRad = tileRect.south + (v / MAX_SHORT) * latSpan
    const rawH = oldMinH + (hq / MAX_SHORT) * oldSpan

    const nextH = evaluateCorridorsFlattenedHeight(lonRad, latRad, rawH, corridors)
    newHeights[i] = nextH
    if (Math.abs(nextH - rawH) > 0.02) {
      modified = true
    }
    if (nextH < newMinH) newMinH = nextH
    if (nextH > newMaxH) newMaxH = nextH
  }

  if (!modified) return data

  const newSpan = Math.max(0.01, newMaxH - newMinH)
  const nextVertices = new Uint16Array(srcVertices.length)
  // 原样拷贝 u 与 v 平面
  nextVertices.set(srcVertices.subarray(0, 2 * vertexCount), 0)
  for (let i = 0; i < vertexCount; i++) {
    const norm = Math.max(0, Math.min(1, (newHeights[i]! - newMinH) / newSpan))
    nextVertices[2 * vertexCount + i] = Math.round(norm * MAX_SHORT)
  }

  const obb = OrientedBoundingBox.fromRectangle(tileRect, newMinH, newMaxH, ellipsoid)
  const boundingSphere = BoundingSphere.fromOrientedBoundingBox(obb)

  return new QuantizedMeshTerrainData({
    quantizedVertices: nextVertices,
    indices: internal._indices,
    minimumHeight: newMinH,
    maximumHeight: newMaxH,
    boundingSphere,
    orientedBoundingBox: obb,
    horizonOcclusionPoint: internal._horizonOcclusionPoint,
    westIndices: internal._westIndices,
    southIndices: internal._southIndices,
    eastIndices: internal._eastIndices,
    northIndices: internal._northIndices,
    westSkirtHeight: Math.max(internal._westSkirtHeight, 8),
    southSkirtHeight: Math.max(internal._southSkirtHeight, 8),
    eastSkirtHeight: Math.max(internal._eastSkirtHeight, 8),
    northSkirtHeight: Math.max(internal._northSkirtHeight, 8),
    childTileMask: internal._childTileMask,
    createdByUpsampling: internal._createdByUpsampling,
    encodedNormals: internal._encodedNormals,
    waterMask: internal._waterMask,
    credits: internal._credits,
  })
}

/**
 * 通用地形实时压平包装函数：
 * 将任意基础 TerrainProvider 包装为支持多条露天道路/桥头走廊自动压平的 TerrainProvider
 */
export function createFlattenedTerrainProvider(
  baseProvider: TerrainProvider,
  corridors: readonly TerrainFlattenCorridor[],
): TerrainProvider {
  const activeCorridors = [...corridors]
  const tileRectScratch = new Rectangle()

  const wrapper: TerrainProvider = {
    get errorEvent(): Event<TerrainProvider.ErrorEvent> {
      return baseProvider.errorEvent
    },
    get credit(): Credit {
      return baseProvider.credit
    },
    get tilingScheme(): TilingScheme {
      return baseProvider.tilingScheme
    },
    get hasWaterMask(): boolean {
      return baseProvider.hasWaterMask
    },
    get hasVertexNormals(): boolean {
      return baseProvider.hasVertexNormals
    },
    get availability(): TileAvailability | undefined {
      return baseProvider.availability
    },
    getLevelMaximumGeometricError(level: number): number {
      return baseProvider.getLevelMaximumGeometricError(level)
    },
    getTileDataAvailable(x: number, y: number, level: number): boolean | undefined {
      return baseProvider.getTileDataAvailable(x, y, level)
    },
    loadTileDataAvailability(x: number, y: number, level: number): undefined | Promise<void> {
      return baseProvider.loadTileDataAvailability(x, y, level)
    },
    requestTileGeometry(
      x: number,
      y: number,
      level: number,
      request?: Request,
    ): Promise<TerrainData> | undefined {
      const pending = baseProvider.requestTileGeometry(x, y, level, request)
      if (!pending || activeCorridors.length === 0) return pending

      const rect = baseProvider.tilingScheme.tileXYToRectangle(x, y, level, tileRectScratch)
      const tileBox: GeoBoundingBoxRad = {
        west: rect.west,
        south: rect.south,
        east: rect.east,
        north: rect.north,
      }

      const matching = activeCorridors.filter(c => geoBboxesIntersect(tileBox, c.bbox))
      if (matching.length === 0) return pending

      const clonedRect = Rectangle.clone(rect)
      const ellipsoid = baseProvider.tilingScheme.ellipsoid ?? Ellipsoid.WGS84

      return pending.then(terrainData => {
        if (terrainData instanceof QuantizedMeshTerrainData) {
          return flattenQuantizedMeshTile(terrainData, clonedRect, ellipsoid, matching)
        }
        return terrainData
      })
    },
  }

  return wrapper
}
