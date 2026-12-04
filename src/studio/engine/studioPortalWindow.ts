// @env browser
/**
 * 隧道洞口 GPU 硬件级传送门深度擦除模块（Portal Stencil Depth-Clear Window）
 *
 * 彻底根治 Cesium 室外实景模式下「平视/斜视洞口时，洞内深处出现地形穿模或低精度 LOD 地形三角面切穿路面」：
 * 1. 原理（全场仅 2 个 DrawCall，置于 Pass.OPAQUE 最底层，严格在 Pass.GLOBE 地球地形之后、所有隧道模型之前执行）：
 *    - Pass A（Stencil 标记）：在每个洞口黄黑拱圈内缘绘制不可见半圆形门洞蒙版（colorMask=false, depthTest=LEQUAL, depthMask=false），
 *      仅对当前相机可见、未被前景山体或桥墩遮挡的门洞像素写入 Stencil = 1；
 *    - Pass B（深度擦除）：使用同一门洞几何体配合齐次远平面 Vertex Shader（兼容 Cesium LOG_DEPTH 与标准深度缓冲），
 *      仅对 Stencil == 1 的像素执行 depthTest=ALWAYS, depthMask=true 将深度重置为当前视锥 99.9% 远平面，并顺手将 Stencil 清回 0；
 * 2. 效果：
 *    - 门洞之外 99.9% 的山体、天空、山背面深度完全不变，绝不透视穿帮；
 *    - 透过门洞望进隧道 0 ~ 500m 范围内，无论地形瓦片 LOD 多粗糙、山坡多斜、弯道多急，洞内 100% 绝无地形穿模。
 */
import {
  BoundingSphere,
  Color,
  ColorGeometryInstanceAttribute,
  ComponentDatatype,
  Geometry,
  GeometryAttribute,
  GeometryAttributes,
  GeometryInstance,
  Matrix4,
  PerInstanceColorAppearance,
  Primitive,
  PrimitiveCollection,
  PrimitiveType,
  type Viewer,
} from 'cesium'
import type { TunnelSceneDocument, TunnelUnitDocument } from '../schema/tunnelSchema'
import { adaptStudioDocToSurvey } from './studioProjectAdapter'
import { isPortalDividerConnector } from './studioTunnelGroupRenderer'
import { surveyFrameAt, surveyGradeAt } from '../../engines/projectSurvey'
import { PORTAL_EXTENSION, tunnelPoint } from '../../engines/tunnelDetails'
import { studioPortalNameLateral } from './studioPortalGeometry'
import { Matrix3 } from 'cesium'

// 标准 WebGL 枚举常量（避免依赖未导出的内部枚举）
const GL_ZERO = 0x0000
const GL_LEQUAL = 0x0203
const GL_EQUAL = 0x0202
const GL_ALWAYS = 0x0207
const GL_KEEP = 0x1e00
const GL_REPLACE = 0x1e01

/**
 * Pass B 齐次远平面 Vertex Shader：
 * 保持屏幕 NDC (x/w, y/w) 严格不变，将 clip.w 推进至当前视锥 99.9% 远平面，
 * 让 Cesium 自动注入的 czm_vertexLogDepth() / czm_writeLogDepth() 与标准深度缓冲统一写入近 1.0 远深度。
 */
const DEPTH_CLEAR_VS = `
in vec3 position3DHigh;
in vec3 position3DLow;
in vec4 color;
in float batchId;

out vec4 v_color;

void main()
{
    vec4 p = czm_computePosition();
    v_color = color;
    vec4 clip = czm_modelViewProjectionRelativeToEye * p;
    if (clip.w > 0.0) {
        float targetW = czm_currentFrustum.x + (czm_currentFrustum.y - czm_currentFrustum.x) * 0.999;
        float scale = targetW / clip.w;
        gl_Position = vec4(clip.x * scale, clip.y * scale, targetW * 0.9999, targetW);
    } else {
        gl_Position = clip;
    }
}
`

const INVISIBLE_FS = `
in vec4 v_color;

void main()
{
    out_FragColor = vec4(0.0);
}
`

interface PortalArchWindowSpec {
  frame: Matrix4
  centerY: number
  halfWidth: number
  springLineHeight: number
  archCrownHeight: number
}

/**
 * 构建单个洞口半圆形拱门净空蒙版几何体（位于端墙平面 x = -1.42m，略内缩 12cm 严丝合缝贴合黄黑拱圈）
 */
function buildPortalArchGeometry(spec: PortalArchWindowSpec): Geometry {
  const xPlane = -1.42
  const r = Math.max(2.5, spec.halfWidth - 0.14)
  const springZ = Math.max(1.5, spec.springLineHeight)
  const archRise = Math.max(2.0, spec.archCrownHeight - springZ - 0.12)
  const bottomZ = -0.08
  const cy = spec.centerY

  // 扇形中心点位于门洞中央（y = cy, z = springZ * 0.65）
  const positions: number[] = [xPlane, cy, springZ * 0.65]
  const perimeter: Array<[number, number]> = []

  // 右下脚 -> 右起拱线 -> 24 段光滑半圆拱 -> 左起拱线 -> 左下脚
  perimeter.push([cy + r, bottomZ])
  perimeter.push([cy + r, springZ])
  const arcSegments = 24
  for (let i = 1; i < arcSegments; i++) {
    const theta = (i / arcSegments) * Math.PI
    perimeter.push([cy + r * Math.cos(theta), springZ + archRise * Math.sin(theta)])
  }
  perimeter.push([cy - r, springZ])
  perimeter.push([cy - r, bottomZ])

  for (const [y, z] of perimeter) {
    positions.push(xPlane, y, z)
  }

  const indices: number[] = []
  const ringCount = perimeter.length
  for (let i = 0; i < ringCount; i++) {
    const cur = 1 + i
    const next = 1 + ((i + 1) % ringCount)
    // 双向可穿行：面向洞外 (-X)
    indices.push(0, next, cur)
  }

  const attributes = new GeometryAttributes()
  attributes.position = new GeometryAttribute({
    componentDatatype: ComponentDatatype.DOUBLE,
    componentsPerAttribute: 3,
    values: new Float64Array(positions),
  })

  return new Geometry({
    attributes,
    indices: new Uint16Array(indices),
    primitiveType: PrimitiveType.TRIANGLES,
    boundingSphere: BoundingSphere.fromVertices(positions),
  })
}

/**
 * 从整组隧道群场景文档中提取所有实景暴露洞口（自动跳过 0m 分界明洞端）的拱门蒙版规格
 */
function collectGroupPortalWindowSpecs(doc: TunnelSceneDocument): PortalArchWindowSpec[] {
  const tunnels: TunnelUnitDocument[] =
    doc.group && doc.group.tunnels.length > 0
      ? doc.group.tunnels
      : [
          {
            id: doc.id || 'tunnel-1',
            tunnel: doc.tunnel,
            wall: doc.wall,
            facilities: doc.facilities,
            devices: doc.devices ?? [],
          },
        ]
  const connectors = doc.group?.connectors ?? []
  const tunnelMap = new Map(tunnels.map(u => [u.id, u]))
  const specs: PortalArchWindowSpec[] = []

  for (const unit of tunnels) {
    const incoming = connectors.find(c => c.visible && c.toTunnelId === unit.id)
    const outgoing = connectors.find(c => c.visible && c.fromTunnelId === unit.id)
    const hasPrevDivider = Boolean(
      incoming &&
        tunnelMap.has(incoming.fromTunnelId) &&
        isPortalDividerConnector(incoming, tunnelMap.get(incoming.fromTunnelId)!, unit),
    )
    const hasNextDivider = Boolean(
      outgoing &&
        tunnelMap.has(outgoing.toTunnelId) &&
        isPortalDividerConnector(outgoing, unit, tunnelMap.get(outgoing.toTunnelId)!),
    )

    const unitDoc: TunnelSceneDocument = {
      ...doc,
      id: unit.id,
      tunnel: unit.tunnel,
      wall: unit.wall,
      facilities: unit.facilities,
      devices: unit.devices ?? [],
      group: undefined,
    }
    const { survey } = adaptStudioDocToSurvey(unitDoc)
    const ends: Array<0 | 1> = []
    if (!hasPrevDivider) ends.push(0)
    if (!hasNextDivider) ends.push(1)

    for (const end of ends) {
      const portalStation = end === 0 ? -PORTAL_EXTENSION : survey.length + PORTAL_EXTENSION
      const origin = survey.actualPointAt
        ? survey.actualPointAt(0, portalStation, survey.project!.bores[0]!.offset, 0)
        : tunnelPoint(survey, 0, portalStation, 12)
      const localGrade = surveyGradeAt(survey, portalStation)
      const rotation = Matrix3.multiply(
        Matrix3.fromRotationY(-Math.atan(localGrade / 100)),
        Matrix3.fromRotationZ(end * Math.PI),
        new Matrix3(),
      )
      const frame = Matrix4.multiply(
        surveyFrameAt(survey, portalStation, origin),
        Matrix4.fromRotationTranslation(rotation),
        new Matrix4(),
      )

      const boreCount = survey.project?.bores.length ?? survey.tubes.length
      for (let tube = 0; tube < boreCount; tube++) {
        const bore = survey.project?.bores[tube]
        const centerY = studioPortalNameLateral(survey.project, end, tube)
        const halfWidth = bore
          ? Math.max(4.6, (bore.lanes.length * bore.laneWidth) * 0.5 + 1.2)
          : 5.5
        specs.push({
          frame,
          centerY,
          halfWidth,
          springLineHeight: unit.wall.springLineHeight ?? 2.5,
          archCrownHeight: unit.wall.archCrownHeight ?? 8.0,
        })
      }
    }
  }

  return specs
}

export interface StudioPortalWindowController {
  /** 按当前场景文档同步全场洞口拱门深度擦除传送门，并确保始终位于 Pass.OPAQUE 最底层 */
  sync: (doc: TunnelSceneDocument, enabled: boolean) => void
  /** 切换显隐（仅实景山体模式启用，地下透视/参考网格模式关闭） */
  setEnabled: (enabled: boolean) => void
  /** 将传送门集合强制沉底到 viewer.scene.primitives 索引 0，确保先于所有隧道内壁绘制 */
  ensureBottomOrder: () => void
  dispose: () => void
}

/**
 * 创建全场洞口 Stencil 深度擦除传送门控制器（挂在 viewer.scene.primitives 最底层）
 */
export function createStudioPortalWindowController(viewer: Viewer): StudioPortalWindowController {
  const collection = new PrimitiveCollection()
  viewer.scene.primitives.add(collection)
  viewer.scene.primitives.lowerToBottom(collection)

  let currentEnabled = true
  let lastDoc: TunnelSceneDocument | null = null
  let stencilWritePrim: Primitive | null = null
  let depthClearPrim: Primitive | null = null

  const clearPrimitives = () => {
    if (!viewer.isDestroyed()) {
      collection.removeAll()
    }
    stencilWritePrim = null
    depthClearPrim = null
  }

  const ensureBottomOrder = () => {
    if (viewer.isDestroyed()) return
    if (viewer.scene.primitives.contains(collection)) {
      viewer.scene.primitives.lowerToBottom(collection)
    }
  }

  const rebuild = (doc: TunnelSceneDocument) => {
    clearPrimitives()
    if (viewer.isDestroyed()) return

    const specs = collectGroupPortalWindowSpecs(doc)
    if (specs.length === 0) return

    const writeInstances: GeometryInstance[] = []
    const clearInstances: GeometryInstance[] = []
    const colorAttr = ColorGeometryInstanceAttribute.fromColor(Color.WHITE)

    for (const spec of specs) {
      const geomA = buildPortalArchGeometry(spec)
      const geomB = buildPortalArchGeometry(spec)
      writeInstances.push(
        new GeometryInstance({
          geometry: geomA,
          modelMatrix: spec.frame,
          attributes: { color: colorAttr },
        }),
      )
      clearInstances.push(
        new GeometryInstance({
          geometry: geomB,
          modelMatrix: spec.frame,
          attributes: { color: colorAttr },
        }),
      )
    }

    // Pass A：仅对不被前景地形/桥墩遮挡的可见洞口门洞像素写 Stencil = 1
    stencilWritePrim = new Primitive({
      asynchronous: false,
      compressVertices: false,
      allowPicking: false,
      releaseGeometryInstances: true,
      geometryInstances: writeInstances,
      appearance: new PerInstanceColorAppearance({
        flat: true,
        translucent: false,
        closed: false,
        fragmentShaderSource: INVISIBLE_FS,
        renderState: {
          cull: { enabled: false },
          colorMask: { red: false, green: false, blue: false, alpha: false },
          depthTest: { enabled: true, func: GL_LEQUAL },
          depthMask: false,
          stencilTest: {
            enabled: true,
            frontFunction: GL_ALWAYS,
            backFunction: GL_ALWAYS,
            reference: 1,
            mask: 0xff,
            frontOperation: { fail: GL_KEEP, zFail: GL_KEEP, zPass: GL_REPLACE },
            backOperation: { fail: GL_KEEP, zFail: GL_KEEP, zPass: GL_REPLACE },
          },
        },
      }),
    })

    // Pass B：仅对 Stencil == 1 的可见门洞像素将深度重置为当前视锥 99.9% 远平面，并顺手将 Stencil 清零
    depthClearPrim = new Primitive({
      asynchronous: false,
      compressVertices: false,
      allowPicking: false,
      releaseGeometryInstances: true,
      geometryInstances: clearInstances,
      appearance: new PerInstanceColorAppearance({
        flat: true,
        translucent: false,
        closed: false,
        vertexShaderSource: DEPTH_CLEAR_VS,
        fragmentShaderSource: INVISIBLE_FS,
        renderState: {
          cull: { enabled: false },
          colorMask: { red: false, green: false, blue: false, alpha: false },
          depthTest: { enabled: true, func: GL_ALWAYS },
          depthMask: true,
          depthRange: { near: 0.9999, far: 1.0 },
          stencilTest: {
            enabled: true,
            frontFunction: GL_EQUAL,
            backFunction: GL_EQUAL,
            reference: 1,
            mask: 0xff,
            frontOperation: { fail: GL_KEEP, zFail: GL_KEEP, zPass: GL_ZERO },
            backOperation: { fail: GL_KEEP, zFail: GL_KEEP, zPass: GL_ZERO },
          },
        },
      }),
    })

    collection.add(stencilWritePrim)
    collection.add(depthClearPrim)
    collection.show = currentEnabled
    ensureBottomOrder()
    viewer.scene.requestRender()
  }

  return {
    sync(doc: TunnelSceneDocument, enabled: boolean) {
      currentEnabled = enabled
      lastDoc = doc
      rebuild(doc)
    },
    setEnabled(enabled: boolean) {
      currentEnabled = enabled
      collection.show = enabled
      if (enabled && !stencilWritePrim && lastDoc) {
        rebuild(lastDoc)
      }
      if (!viewer.isDestroyed()) {
        viewer.scene.requestRender()
      }
    },
    ensureBottomOrder,
    dispose() {
      clearPrimitives()
      if (!viewer.isDestroyed() && viewer.scene.primitives.contains(collection)) {
        viewer.scene.primitives.remove(collection)
      }
    },
  }
}
