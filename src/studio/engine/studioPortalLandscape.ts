// @env browser
/**
 * 洞口周边真实树木与岩石景观模块（独立模块，直接复用项目自有 GLB 真实冷杉树与岩石资产）
 *
 * 实现原理：
 * - 从 `portal-terrain-editable.glb` 中剥离旧版人工假山与草坪，仅保留高保真冷杉树（`fir-*`）
 *   与岩石（`Portal landscape instances.*`）的 GPU 实例化网格；
 * - 动态计算当前隧道所有洞筒的道路与防雨棚禁区，仅将树木与岩石重排至道路外侧安全带，
 *   其余多余实例通过 SCALE=0 隐藏，彻底杜绝树木上路、卡通几何体与多余开销。
 */
import {
  Axis,
  Cartesian3,
  Cartographic,
  Matrix4,
  Model,
  sampleTerrainMostDetailed,
} from 'cesium'
import type { Viewer } from 'cesium'
import type { TunnelSurvey } from '../../types/tunnel'
import { modelAssetUrl } from '../../engines/modelAssets'

export interface StudioPortalLandscapeHandle {
  setVisible: (visible: boolean) => void
  dispose: () => void
}

function createSeededRandom(seed: number): () => number {
  let s = seed >>> 0
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0
    return s / 0xffffffff
  }
}

interface PlacedSlot {
  x: number
  y: number
  z: number
  scale: number
}

/**
 * 异步加载项目真实冷杉树与岩石 GLB，并按当前隧道道路安全边界重排实例坐标
 */
export async function addStudioPortalLandscape(
  viewer: Viewer,
  frame: Matrix4,
  survey: TunnelSurvey,
  end: 0 | 1,
): Promise<StudioPortalLandscapeHandle> {
  const rand = createSeededRandom(end === 0 ? 20261201 : 20261299)
  const inverse = Matrix4.inverse(frame, new Matrix4())
  const world = (p: Cartesian3) => Matrix4.multiplyByPoint(frame, p, new Cartesian3())

  // 计算当前所有洞筒的横向道路禁区（含检修道、护栏、路灯与安全余量）
  const boreZones = (survey.project?.bores ?? []).map(b => {
    const centerY = end === 0 ? -b.offset : b.offset
    const roadHalf = Math.max(4.5, (b.lanes.length * b.laneWidth) / 2)
    return {
      minY: centerY - roadHalf - 5.2,
      maxY: centerY + roadHalf + 5.2,
    }
  })
  if (boreZones.length === 0) {
    boreZones.push({ minY: -19, maxY: 19 })
  }
  const outerMinY = Math.min(...boreZones.map(z => z.minY))
  const outerMaxY = Math.max(...boreZones.map(z => z.maxY))

  const isInsideForbidden = (x: number, y: number): boolean => {
    if (x > -160 && x < 18 && y > outerMinY && y < outerMaxY) return true
    return boreZones.some(z => y >= z.minY && y <= z.maxY)
  }

  // 生成道路左右外侧安全带内的真实树木点位与山石点位
  const treeSlots: PlacedSlot[] = []
  const rockSlots: PlacedSlot[] = []

  for (const side of [-1, 1] as const) {
    const baseY = side === -1 ? outerMinY - 4.0 : outerMaxY + 4.0

    let attempts = 0
    let count = 0
    while (count < 18 && attempts < 140) {
      attempts += 1
      const x = -150 + rand() * 142
      const y = baseY + side * (rand() * 38)
      if (isInsideForbidden(x, y)) continue
      if (treeSlots.some(p => Math.hypot(p.x - x, p.y - y) < 6.5)) continue
      treeSlots.push({ x, y, z: -0.1, scale: 0.85 + rand() * 0.45 })
      count += 1
    }

    for (let i = 0; i < 10; i++) {
      const x = -140 + rand() * 132
      const y = baseY + side * (1.2 + rand() * 24)
      if (isInsideForbidden(x, y)) continue
      rockSlots.push({ x, y, z: -0.05, scale: 0.7 + rand() * 0.65 })
    }
  }

  // 采样 Cesium 真实地形高程，让每棵树与每块石头贴地生长（采样失败时温和回退到洞口路基高程）
  const allSlots = [...treeSlots, ...rockSlots]
  try {
    const cartos = allSlots.map(p => Cartographic.fromCartesian(world(new Cartesian3(p.x, p.y, 0))))
    await sampleTerrainMostDetailed(viewer.terrainProvider, cartos, true)
    cartos.forEach((c, idx) => {
      if (!Number.isFinite(c.height)) return
      const local = Matrix4.multiplyByPoint(
        inverse,
        Cartesian3.fromRadians(c.longitude, c.latitude, c.height),
        new Cartesian3(),
      )
      // 防止极端异常高差，将高程控制在合理范围
      if (Number.isFinite(local.z) && Math.abs(local.z) < 40) {
        allSlots[idx]!.z = local.z - 0.15
      }
    })
  } catch {
    // 离线或无地形服务时保持默认路基高程
  }

  // 从 portal-terrain-editable.glb 中提取真实树木与岩石实例，剔除人工山体、假草坪与碎草
  const sourceUrl = modelAssetUrl('portal-terrain-editable')
  const bytes = await (await fetch(sourceUrl)).arrayBuffer()
  const view = new DataView(bytes)
  const jsonLength = view.getUint32(12, true)
  const gltf = JSON.parse(new TextDecoder().decode(new Uint8Array(bytes, 20, jsonLength)))
  const binaryOffset = 28 + jsonLength

  const keptNodes = new Set<number>()
  let treeCursor = 0
  let rockCursor = 0

  if (Array.isArray(gltf.nodes)) {
    gltf.nodes.forEach((node: { name?: string; mesh?: number; children?: number[]; extensions?: Record<string, unknown> }, idx: number) => {
      const name = node.name ?? ''
      const isTree = name.startsWith('fir-') && (name.includes('lod0') || name.includes('lod2'))
      const isRock = name.startsWith('Portal landscape instances.')
      const inst = node.extensions?.EXT_mesh_gpu_instancing as
        | { attributes?: { TRANSLATION?: number; SCALE?: number } }
        | undefined

      if (!inst?.attributes || (!isTree && !isRock)) {
        delete node.mesh
        return
      }

      keptNodes.add(idx)
      const tAcc = gltf.accessors[inst.attributes.TRANSLATION!]
      const sAcc = inst.attributes.SCALE !== undefined ? gltf.accessors[inst.attributes.SCALE] : undefined
      if (!tAcc) return

      const tBv = gltf.bufferViews[tAcc.bufferView]
      const tStart = binaryOffset + (tBv.byteOffset ?? 0) + (tAcc.byteOffset ?? 0)
      const tStride = tBv.byteStride ?? 12

      const sBv = sAcc ? gltf.bufferViews[sAcc.bufferView] : undefined
      const sStart = sAcc && sBv ? binaryOffset + (sBv.byteOffset ?? 0) + (sAcc.byteOffset ?? 0) : 0
      const sStride = sBv?.byteStride ?? 12

      const pool = isTree ? treeSlots : rockSlots

      for (let i = 0; i < tAcc.count; i++) {
        const cursor = isTree ? treeCursor : rockCursor
        if (cursor < pool.length) {
          const slot = pool[cursor]!
          if (isTree) treeCursor += 1
          else rockCursor += 1

          // glTF Y-up 坐标映射：(x, height_y, -lateral_z)
          const tOff = tStart + i * tStride
          view.setFloat32(tOff, slot.x, true)
          view.setFloat32(tOff + 4, slot.z, true)
          view.setFloat32(tOff + 8, -slot.y, true)

          if (sAcc) {
            const sOff = sStart + i * sStride
            view.setFloat32(sOff, slot.scale, true)
            view.setFloat32(sOff + 4, slot.scale, true)
            view.setFloat32(sOff + 8, slot.scale, true)
          }
        } else {
          // 多余实例通过缩放到 0 彻底隐藏
          if (sAcc) {
            const sOff = sStart + i * sStride
            view.setFloat32(sOff, 0, true)
            view.setFloat32(sOff + 4, 0, true)
            view.setFloat32(sOff + 8, 0, true)
          } else {
            const tOff = tStart + i * tStride
            view.setFloat32(tOff + 4, -500, true)
          }
        }
      }
    })

    // 仅保留树木与岩石节点在根场景中（彻底移除人工山体与草坪节点）
    if (Array.isArray(gltf.scenes)) {
      for (const scene of gltf.scenes) {
        scene.nodes = Array.from(keptNodes)
      }
    }
    for (const node of gltf.nodes) {
      if (Array.isArray(node.children)) {
        node.children = node.children.filter((c: number) => keptNodes.has(c))
      }
    }
  }

  const encoded = new TextEncoder().encode(JSON.stringify(gltf))
  const padded = Math.ceil(encoded.length / 4) * 4
  const binLength = bytes.byteLength - binaryOffset
  const result = new ArrayBuffer(28 + padded + binLength)
  const out = new DataView(result)
  out.setUint32(0, 0x46546c67, true)
  out.setUint32(4, 2, true)
  out.setUint32(8, result.byteLength, true)
  out.setUint32(12, padded, true)
  out.setUint32(16, 0x4e4f534a, true)
  new Uint8Array(result, 20, padded).fill(32)
  new Uint8Array(result, 20, encoded.length).set(encoded)
  out.setUint32(20 + padded, binLength, true)
  out.setUint32(24 + padded, 0x004e4942, true)
  new Uint8Array(result, 28 + padded).set(new Uint8Array(bytes, binaryOffset))

  const blobUrl = URL.createObjectURL(new Blob([result], { type: 'model/gltf-binary' }))
  let model: Model | null = null

  try {
    model = await Model.fromGltfAsync({
      url: blobUrl,
      modelMatrix: frame,
      upAxis: Axis.Y,
      forwardAxis: Axis.X,
      enableVerticalExaggeration: false,
      allowPicking: false,
    })
    if (!viewer.isDestroyed()) {
      viewer.scene.primitives.add(model)
      viewer.scene.requestRender()
    }
  } catch {
    URL.revokeObjectURL(blobUrl)
  }

  return {
    setVisible(visible: boolean) {
      if (model) {
        model.show = visible
      }
    },
    dispose() {
      if (model && !viewer.isDestroyed() && viewer.scene.primitives.contains(model)) {
        viewer.scene.primitives.remove(model)
      }
      URL.revokeObjectURL(blobUrl)
    },
  }
}
