// @env browser
/**
 * 隧道群全精度同屏渲染与相邻连接段 / 0m 连拱分界门楼 3D 渲染模块
 *
 * 职责边界：
 * 1. 同屏以与主隧道同级的高保真管线渲染其余非活跃隧道：
 *    - 完整 PBR 混凝土拱形衬砌墙体、沥青路面、黄黑警示路缘石（addStudioTunnelInterior）；
 *    - 完整检修道、电缆托架、洞内实线车道线、应急停车带、横洞与弯道贴合波形梁护栏（addStudioTunnelDetails）；
 *    - 完整高保真 `portal-structures.glb` 拱形混凝土洞门与门头题字（addStudioPortalSite）；
 * 2. 渲染相邻两座隧道之间的连接段，并保证弯道分段严格按两点中点与真实切向对齐：
 *    - open_road（露天高速路基：双洞沥青路面 + 虚线车道线 + 路缘底座 + 镀锌双波金属护栏与反光标）
 *    - bridge（桥梁连接段：箱梁 + 盖梁 + 双柱桥墩 + 混凝土防撞护墙 + 金属扶手）
 *    - shed（明洞/棚洞：半圆弧形钢拱肋 + 弧面采光顶棚 + 洞内实线 + 混凝土防撞边墙）
 *    - 紧邻无缝衔接（净距 <= 3.5m 时隐藏相撞的独立洞门，逐洞筒平滑焊接路面、半圆拱衬砌与检修道）
 * 3. 为上下文隧道与连接段挂接统一拾取 ID，支持 3D 视口直接点击切换编辑目标。
 */
import {
  BoundingSphere,
  BoxGeometry,
  Cartesian2,
  Cartesian3,
  Color,
  ColorGeometryInstanceAttribute,
  ComponentDatatype,
  CornerType,
  Geometry,
  GeometryAttribute,
  GeometryAttributes,
  GeometryInstance,
  GeometryPipeline,
  HorizontalOrigin,
  LabelCollection,
  LabelStyle,
  Material,
  MaterialAppearance,
  Math as CesiumMath,
  Matrix3,
  Matrix4,
  NearFarScalar,
  PerInstanceColorAppearance,
  Primitive,
  PrimitiveType,
  Transforms,
  VerticalOrigin,
} from 'cesium'
import type { Entity, Viewer } from 'cesium'
import type { TunnelSurvey } from '../../types/tunnel'
import { boreLength, mouthName } from '../../engines/projectConfig'
import { boreIndices } from '../../engines/projectSurvey'
import { PORTAL_EXTENSION } from '../../engines/tunnelDetails'
import type {
  TunnelConnectorConfig,
  TunnelSceneDocument,
  TunnelUnitDocument,
} from '../schema/tunnelSchema'
import { buildCenterlineAlignment } from '../geometry/centerlineMath'
import {
  buildConnectorVirtualDocument,
  getConnectorOwnershipLabel,
  getConnectorStructureLabel,
  GROUP_PORTAL_EXTENSION,
  resolveConnectorBoreSamples,
  resolveConnectorGeometry,
} from '../geometry/tunnelGroupMath'
import { tunnelPoint } from '../../engines/tunnelDetails'
import { StudioDeviceRenderer } from '../devices/studioDeviceRenderer'
import { adaptStudioDocToSurvey } from './studioProjectAdapter'
import { addStudioTunnelInterior } from './studioTunnelInterior'
import { addStudioTunnelDetails } from './studioTunnelDetails'
import { addStudioPortalSite } from './studioPortalSite'
import type { PortalExcavationBox } from './studioPortalExcavation'
import { addStudioCanopies } from './studioCanopy'
import { addStudioPortalBoards } from './studioPortalBoards'
import { addStudioPortalTrafficSigns } from './studioPortalTrafficSigns'
import type { ClippingPolygon } from 'cesium'

export const GROUP_TUNNEL_PICK_PREFIX = 'studio-group-tunnel:'
export const GROUP_CONNECTOR_PICK_PREFIX = 'studio-group-connector:'
export const GROUP_CONNECTOR_DEVICE_PREFIX = 'studio-group-conn-dev:'
export const GROUP_CONNECTOR_FACILITY_PREFIX = 'studio-group-conn-fac:'

export interface StudioTunnelGroupHandle {
  /** 获取整条隧道群覆盖的包围球（供「全群总览」视角一键居中） */
  getGroupBoundingSphere: () => BoundingSphere | null
  /** 汇总所有上下文隧道洞口的局部地形裁剪多边形 */
  getExcavations: () => ClippingPolygon[]
  /** 汇总所有上下文隧道洞口的开挖路堑区域（供相机防穿山守卫在洞口开挖区内放行） */
  getExcavationBoxes: () => PortalExcavationBox[]
  /** 同步上下文隧道的地下/实景模式（网格或地下模式下隐藏山石补壁） */
  setUnderground: (enabled: boolean) => void
  /** 开关同屏上下文隧道与连接段显隐 */
  setContextVisible: (visible: boolean) => void
  /** 同步隧道群所有非活跃隧道的墙体显隐 */
  setWallsVisible: (visible: boolean) => void
  /** 同步隧道群所有非活跃隧道的墙体透明度 */
  setWallOpacity: (opacity: number) => void
  dispose: () => void
}

/** 判断某条连接段是否属于紧邻无缝衔接（隐藏会物理相撞的独立洞门，改由平滑过渡段无缝融合） */
export function isPortalDividerConnector(
  connector: TunnelConnectorConfig,
  fromUnit: TunnelUnitDocument,
  toUnit: TunnelUnitDocument,
): boolean {
  if (!connector.visible) return false
  const geom = resolveConnectorGeometry(
    fromUnit.tunnel,
    toUnit.tunnel,
    connector.structureType,
    connector.controlPoints,
  )
  return geom.isZeroGap
}

function makeEnuHeadingFrame(worldPoint: Cartesian3, headingDeg: number, gradePercent = 0): Matrix4 {
  const enu = Transforms.eastNorthUpToFixedFrame(worldPoint)
  const rotZ = Matrix3.fromRotationZ(CesiumMath.toRadians(90 - headingDeg))
  const rotY = Matrix3.fromRotationY(-Math.atan(gradePercent / 100))
  const rot = Matrix3.multiply(rotZ, rotY, new Matrix3())
  return Matrix4.multiply(enu, Matrix4.fromRotationTranslation(rot), new Matrix4())
}

/** 由两点真实世界坐标构造精确沿弦线方向对齐的局部坐标系（彻底消除弯道分段偏移与锯齿） */
function makeSegmentFrame(p0: Cartesian3, p1: Cartesian3): {
  frame: Matrix4
  mid: Cartesian3
  length: number
} {
  const mid = Cartesian3.midpoint(p0, p1, new Cartesian3())
  const enu = Transforms.eastNorthUpToFixedFrame(mid)
  const invEnu = Matrix4.inverseTransformation(enu, new Matrix4())
  const deltaWorld = Cartesian3.subtract(p1, p0, new Cartesian3())
  const localDir = Matrix4.multiplyByPointAsVector(invEnu, deltaWorld, new Cartesian3())
  const horizLen = Math.hypot(localDir.x, localDir.y)
  const length = Cartesian3.magnitude(deltaWorld)
  const yaw = horizLen > 1e-6 ? Math.atan2(localDir.y, localDir.x) : 0
  const pitch = horizLen > 1e-6 ? Math.atan2(localDir.z, horizLen) : 0
  const rotZ = Matrix3.fromRotationZ(yaw)
  const rotY = Matrix3.fromRotationY(-pitch)
  const rot = Matrix3.multiply(rotZ, rotY, new Matrix3())
  const frame = Matrix4.multiply(enu, Matrix4.fromRotationTranslation(rot), new Matrix4())
  return { frame, mid, length }
}

function createColoredSurfacePrimitive(
  positions: number[],
  indices: number[],
  colorCss: string,
  pickId: string,
  alpha = 1,
  flat = false,
): Primitive | null {
  if (positions.length < 9 || indices.length < 3) return null
  const attrs = new GeometryAttributes()
  attrs.position = new GeometryAttribute({
    componentDatatype: ComponentDatatype.DOUBLE,
    componentsPerAttribute: 3,
    values: new Float64Array(positions),
  })
  const geometry = GeometryPipeline.computeNormal(
    new Geometry({
      attributes: attrs,
      indices: new Uint32Array(indices),
      primitiveType: PrimitiveType.TRIANGLES,
      boundingSphere: BoundingSphere.fromVertices(positions),
    }),
  )
  const color = Color.fromCssColorString(colorCss).withAlpha(alpha)
  return new Primitive({
    asynchronous: false,
    compressVertices: false,
    geometryInstances: new GeometryInstance({
      id: pickId,
      geometry,
      attributes: {
        color: ColorGeometryInstanceAttribute.fromColor(color),
      },
    }),
    appearance: new PerInstanceColorAppearance({
      flat,
      translucent: alpha < 0.99,
      faceForward: true,
      closed: false,
    }),
  })
}

function createAsphaltStripPrimitive(
  positions: number[],
  uvs: number[],
  indices: number[],
  pickId: string,
): Primitive | null {
  if (positions.length < 9 || indices.length < 3) return null
  const attrs = new GeometryAttributes()
  attrs.position = new GeometryAttribute({
    componentDatatype: ComponentDatatype.DOUBLE,
    componentsPerAttribute: 3,
    values: new Float64Array(positions),
  })
  attrs.st = new GeometryAttribute({
    componentDatatype: ComponentDatatype.FLOAT,
    componentsPerAttribute: 2,
    values: new Float32Array(uvs),
  })
  const geometry = GeometryPipeline.computeNormal(
    new Geometry({
      attributes: attrs,
      indices: new Uint32Array(indices),
      primitiveType: PrimitiveType.TRIANGLES,
      boundingSphere: BoundingSphere.fromVertices(positions),
    }),
  )
  const material = new Material({
    fabric: {
      type: 'StudioGroupAsphalt',
      uniforms: {
        u_image: `${import.meta.env.BASE_URL}textures/asphalt-diff.jpg`,
        u_arm: `${import.meta.env.BASE_URL}textures/asphalt-arm.jpg`,
      },
      source: `czm_material czm_getMaterial(czm_materialInput materialInput) {
        czm_material m = czm_getDefaultMaterial(materialInput);
        vec2 uv = fract(materialInput.st / 4.0);
        vec3 diff = texture(u_image, uv).rgb;
        vec3 arm = texture(u_arm, uv).rgb;
        m.diffuse = diff * mix(0.84, 1.0, arm.r) * 0.92;
        m.specular = (1.0 - arm.g) * 0.08;
        m.shininess = 18.0;
        m.alpha = 1.0;
        return m;
      }`,
    },
    translucent: false,
  })
  return new Primitive({
    asynchronous: false,
    compressVertices: false,
    geometryInstances: new GeometryInstance({ id: pickId, geometry }),
    appearance: new MaterialAppearance({
      material,
      materialSupport: MaterialAppearance.MaterialSupport.TEXTURED,
      faceForward: true,
      closed: false,
    }),
  })
}

/** 创建带将军沟预制盖板贴图的检修道路沿带 Primitive（用于 0m 紧邻焊接过渡段） */
function createWalkwayStripPrimitive(
  positions: number[],
  uvs: number[],
  indices: number[],
  pickId: string,
): Primitive | null {
  if (positions.length < 9 || indices.length < 3) return null
  const attrs = new GeometryAttributes()
  attrs.position = new GeometryAttribute({
    componentDatatype: ComponentDatatype.DOUBLE,
    componentsPerAttribute: 3,
    values: new Float64Array(positions),
  })
  attrs.st = new GeometryAttribute({
    componentDatatype: ComponentDatatype.FLOAT,
    componentsPerAttribute: 2,
    values: new Float32Array(uvs),
  })
  const geometry = GeometryPipeline.computeNormal(
    new Geometry({
      attributes: attrs,
      indices: new Uint32Array(indices),
      primitiveType: PrimitiveType.TRIANGLES,
      boundingSphere: BoundingSphere.fromVertices(positions),
    }),
  )
  const material = new Material({
    fabric: {
      type: 'StudioGroupWalkway',
      uniforms: {
        u_image: `${import.meta.env.BASE_URL}textures/jiangjungou/walkway-curb.jpg`,
      },
      source: `czm_material czm_getMaterial(czm_materialInput materialInput) {
        czm_material m = czm_getDefaultMaterial(materialInput);
        vec2 uv = vec2(clamp(materialInput.st.x, 0.002, 0.998), fract(materialInput.st.y / 0.85));
        m.diffuse = texture(u_image, uv).rgb * 0.78;
        m.specular = 0.05;
        m.shininess = 18.0;
        m.alpha = 1.0;
        return m;
      }`,
    },
    translucent: false,
  })
  return new Primitive({
    asynchronous: false,
    compressVertices: false,
    geometryInstances: new GeometryInstance({ id: pickId, geometry }),
    appearance: new MaterialAppearance({
      material,
      materialSupport: MaterialAppearance.MaterialSupport.TEXTURED,
      faceForward: true,
      closed: false,
    }),
  })
}

interface ContextTunnelHandle {
  getExcavations: () => ClippingPolygon[]
  getExcavationBoxes: () => PortalExcavationBox[]
  setUnderground: (enabled: boolean) => void
  setVisible: (visible: boolean) => void
  setWallsVisible: (visible: boolean) => void
  setWallOpacity: (opacity: number) => void
  dispose: () => void
}

/**
 * 以与主隧道同级的高保真管线渲染非活跃上下文隧道：
 * PBR 衬砌墙体 + 沥青路面 + 黄黑路缘 + 检修道 + 洞内实线 + 停车带 + 横洞 + 弯道波形梁护栏 + 真实拱形洞门 GLB
 */
function buildFullFidelityContextTunnel(
  viewer: Viewer,
  doc: TunnelSceneDocument,
  unit: TunnelUnitDocument,
  tunnelIndex: number,
  options: {
    hasPrev: boolean
    hasNext: boolean
    hasPrevDivider: boolean
    hasNextDivider: boolean
    initialVisible: boolean
    initialUnderground: boolean
    onExcavationsReady?: () => void
  },
  labels: LabelCollection,
  allWorldPoints: Cartesian3[],
): ContextTunnelHandle {
  const pickId = `${GROUP_TUNNEL_PICK_PREFIX}${unit.id}`

  // 构造该上下文隧道的独立场景文档（相邻接连接段端收束到 60m 洞门端面）
  const unitDoc: TunnelSceneDocument = {
    ...doc,
    id: unit.id,
    tunnel: {
      ...unit.tunnel,
      startApproachLength: options.hasPrev ? PORTAL_EXTENSION : unit.tunnel.startApproachLength,
      endApproachLength: options.hasNext ? PORTAL_EXTENSION : unit.tunnel.endApproachLength,
    },
    wall: {
      ...unit.wall,
      visible: doc.wall.visible,
      opacity: doc.wall.opacity,
    },
    facilities: unit.facilities,
    devices: unit.devices,
    group: undefined,
  }

  const adapted = adaptStudioDocToSurvey(unitDoc)
  const { survey, project, alignment } = adapted

  const makeBoreSurvey = (tubeIndex: number): TunnelSurvey => ({
    ...survey,
    length: survey.project ? boreLength(survey.project.bores[tubeIndex]!) : survey.length,
    tubeIndices: [tubeIndex],
  })

  // 1. 高保真洞内墙体/路面/路缘石 + 洞内细部/横洞/弯道波形梁护栏
  const interiors = boreIndices(survey).map(i =>
    addStudioTunnelInterior(viewer, makeBoreSurvey(i), unitDoc, {
      enableContactOcclusion: false,
      pickId,
    }),
  )
  const details = boreIndices(survey).map(i =>
    addStudioTunnelDetails(viewer, makeBoreSurvey(i), unitDoc, {
      idPrefix: `ctx-${unit.id}-${i}:`,
      skipFacilityLabels: true,
    }),
  )

  // 2. 异步加载高保真拱形混凝土洞门 GLB（0m 分界端由双洞连拱分界门楼接管，跳过独立洞门）
  const portalSites: Array<Awaited<ReturnType<typeof addStudioPortalSite>>> = []
  let disposed = false
  let currentVisible = options.initialVisible
  let currentUnderground = options.initialUnderground

  const portalEnds: Array<{ end: 0 | 1; hideCrossover: boolean }> = []
  if (!options.hasPrevDivider) {
    portalEnds.push({ end: 0, hideCrossover: options.hasPrev })
  }
  if (!options.hasNextDivider) {
    portalEnds.push({ end: 1, hideCrossover: options.hasNext })
  }

  void Promise.all(
    portalEnds.map(async ({ end, hideCrossover }) => {
      const site = await addStudioPortalSite(viewer, survey, end, {
        pickId,
        hideCrossover,
        skipLandscape: true,
        facadeTexture: unit.tunnel.portalArch.facadeTexture,
      })
      if (disposed || viewer.isDestroyed()) {
        site.dispose()
        return
      }
      const boreImageUrls = project.bores.map(bore => {
        const matched = unit.tunnel.bores.find(item => item.id === bore.id)
        return end === 0 ? matched?.startPortalImageUrl : matched?.endPortalImageUrl
      })
      site.setNames(
        project.bores.map(bore => mouthName(project, bore.id, end)),
        {
          textColor: unit.tunnel.portalArch.textColor,
          portalArch: unit.tunnel.portalArch,
          boreImageUrls,
        },
      )
      site.setUnderground(currentUnderground)
      site.setVisible(currentVisible)
      portalSites.push(site)
      options.onExcavationsReady?.()
      viewer.scene.requestRender()
    }),
  )

  // 3. 记录首中尾点用于全线包围球计算
  for (const s of [-GROUP_PORTAL_EXTENSION, alignment.horizontalLength * 0.5, alignment.horizontalLength + GROUP_PORTAL_EXTENSION]) {
    const ecef = alignment.pointEcefAt(s, 0, 4)
    allWorldPoints.push(new Cartesian3(ecef.x, ecef.y, ecef.z))
  }

  // 4. 顶部悬浮可点击隧道名称标牌
  const midEcef = alignment.pointEcefAt(alignment.horizontalLength * 0.5, 0, 14.8)
  labels.add({
    id: pickId,
    position: new Cartesian3(midEcef.x, midEcef.y, midEcef.z),
    text: `${tunnelIndex + 1} · ${unit.tunnel.name} (${Math.round(alignment.horizontalLength)}m)`,
    font: '700 13px "PingFang SC", "Microsoft YaHei", sans-serif',
    style: LabelStyle.FILL_AND_OUTLINE,
    fillColor: Color.fromCssColorString('#e8f4ff'),
    outlineColor: Color.fromCssColorString('#061121'),
    outlineWidth: 3,
    showBackground: true,
    backgroundColor: Color.fromCssColorString('#0d2444').withAlpha(0.88),
    backgroundPadding: new Cartesian2(10, 5),
    horizontalOrigin: HorizontalOrigin.CENTER,
    verticalOrigin: VerticalOrigin.BOTTOM,
    scaleByDistance: new NearFarScalar(150, 1.0, 4500, 0.62),
    disableDepthTestDistance: Number.POSITIVE_INFINITY,
  })

  const applyVisible = (visible: boolean) => {
    currentVisible = visible
    for (const h of interiors) h.setVisible(visible)
    for (const d of details) d.setVisible(visible)
    for (const s of portalSites) s.setVisible(visible)
  }
  applyVisible(options.initialVisible)

  return {
    getExcavations: () => (currentVisible ? portalSites.flatMap(s => s.excavations) : []),
    getExcavationBoxes: () =>
      currentVisible
        ? portalSites
            .map(s => s.excavationBox)
            .filter((box): box is PortalExcavationBox => box !== null)
        : [],
    setUnderground(enabled: boolean) {
      currentUnderground = enabled
      for (const s of portalSites) s.setUnderground(enabled)
    },
    setVisible: applyVisible,
    setWallsVisible(visible: boolean) {
      for (const h of interiors) h.setWallsVisible(visible)
    },
    setWallOpacity(opacity: number) {
      for (const h of interiors) h.setWallOpacity(opacity)
    },
    dispose() {
      disposed = true
      for (const h of interiors) h.dispose()
      for (const d of details) d.dispose()
      for (const s of portalSites) s.dispose()
      portalSites.length = 0
    },
  }
}

/**
 * 渲染相邻两座隧道之间的连接段（紧邻平滑无缝过渡 / 露天路基 / 桥梁 / 拱形明洞）
 */
function buildConnectorPrimitives(
  connector: TunnelConnectorConfig,
  fromUnit: TunnelUnitDocument,
  toUnit: TunnelUnitDocument,
  labels: LabelCollection,
  allWorldPoints: Cartesian3[],
): { primitives: Primitive[]; wallPrimitives: Primitive[]; entities: Entity[] } {
  if (!connector.visible) return { primitives: [], wallPrimitives: [], entities: [] }
  const created: Primitive[] = []
  const wallPrimitives: Primitive[] = []
  const createdEntities: Entity[] = []
  const pickId = `${GROUP_CONNECTOR_PICK_PREFIX}${connector.id}`

  const geom = resolveConnectorGeometry(
    fromUnit.tunnel,
    toUnit.tunnel,
    connector.structureType,
    connector.controlPoints,
  )
  allWorldPoints.push(
    new Cartesian3(geom.startEcef.x, geom.startEcef.y, geom.startEcef.z),
    new Cartesian3(geom.midEcef.x, geom.midEcef.y, geom.midEcef.z),
    new Cartesian3(geom.endEcef.x, geom.endEcef.y, geom.endEcef.z),
  )

  const bores = fromUnit.tunnel.bores.filter(b => b.visible)
  const activeBores = bores.length > 0 ? bores : fromUnit.tunnel.bores
  const boxInstances: GeometryInstance[] = []

  const concreteColor = ColorGeometryInstanceAttribute.fromColor(Color.fromCssColorString('#bfc7ce'))
  const barrierColor = ColorGeometryInstanceAttribute.fromColor(Color.fromCssColorString('#94a0ad'))
  const pierColor = ColorGeometryInstanceAttribute.fromColor(Color.fromCssColorString('#7a8592'))
  const steelColor = ColorGeometryInstanceAttribute.fromColor(Color.fromCssColorString('#506273'))
  const guardTopColor = ColorGeometryInstanceAttribute.fromColor(Color.fromCssColorString('#c3ccd4'))
  const guardMidColor = ColorGeometryInstanceAttribute.fromColor(Color.fromCssColorString('#8b959e'))
  const guardPostColor = ColorGeometryInstanceAttribute.fromColor(Color.fromCssColorString('#7d8893'))
  const hazardYellow = ColorGeometryInstanceAttribute.fromColor(Color.fromCssColorString('#f4b41a'))
  const hazardBlack = ColorGeometryInstanceAttribute.fromColor(Color.fromCssColorString('#1c2430'))
  const whiteAttr = ColorGeometryInstanceAttribute.fromColor(Color.WHITE)

  // ── 情况 A：紧邻无缝衔接（净距 <= 3.5m），逐洞筒平滑焊接路面、衬砌墙体、检修道与标线，不生成突兀门楼或棚洞 ──
  if (geom.isZeroGap) {
    const walkwayBodyColor = ColorGeometryInstanceAttribute.fromColor(Color.fromCssColorString('#9a9c96'))
    for (const bore of activeBores) {
      const roadHalf = Math.max(4.5, (bore.laneCount * bore.laneWidth) / 2)
      // 与 studioTunnelInterior.ts 主隧道标准断面（半径 5.5m）严格对齐，避免 0m 衔接处外鼓
      const wallHalf = 5.5 + Math.max(0, roadHalf - 4.5)
      const boreCurve = resolveConnectorBoreSamples(geom, bore.lateralOffset, 2.2)

      // 1. 无缝过渡沥青路面
      const pList: number[] = []
      const uList: number[] = []
      const iList: number[] = []
      boreCurve.samples.forEach((sample, row) => {
        for (const side of [-1, 1] as const) {
          const lat = side * (wallHalf + 0.05)
          const pt = boreCurve.pointAtSample(row, lat, 0.206)
          pList.push(pt.x, pt.y, pt.z)
          uList.push(sample.s, lat)
        }
        if (row > 0) {
          const a = (row - 1) * 2
          iList.push(a, a + 2, a + 1, a + 1, a + 2, a + 3)
        }
      })
      const roadPrim = createAsphaltStripPrimitive(pList, uList, iList, pickId)
      if (roadPrim) created.push(roadPrim)

      // 2. 无缝过渡半圆拱混凝土内壁衬砌（随隧道墙体显隐联动，完全封死两洞弯道交界墙缝）
      const archProfile: Array<[number, number]> = [
        [wallHalf, 0],
        [wallHalf, 2.5],
      ]
      for (let k = 1; k <= 20; k++) {
        const ang = (k / 20) * Math.PI
        archProfile.push([wallHalf * Math.cos(ang), 2.5 + wallHalf * Math.sin(ang)])
      }
      archProfile.push([-wallHalf, 0])

      const wallPos: number[] = []
      const wallIdx: number[] = []
      boreCurve.samples.forEach((_, row) => {
        archProfile.forEach(([ly, lz], col) => {
          const pt = boreCurve.pointAtSample(row, ly!, lz!)
          wallPos.push(pt.x, pt.y, pt.z)
          if (row > 0 && col > 0) {
            const stride = archProfile.length
            const a = (row - 1) * stride + col - 1
            const b = row * stride + col - 1
            wallIdx.push(a, b, a + 1, a + 1, b, b + 1)
          }
        })
      })
      const jointWallPrim = createColoredSurfacePrimitive(wallPos, wallIdx, '#747a78', pickId, 1, false)
      if (jointWallPrim) {
        created.push(jointWallPrim)
        wallPrimitives.push(jointWallPrim)
      }

      // 3. 过渡段两侧检修道预制盖板贴图顶面（与洞内路沿贴图无缝衔接）
      for (const side of [-1, 1] as const) {
        const wPos: number[] = []
        const wUv: number[] = []
        const wIdx: number[] = []
        boreCurve.samples.forEach((sample, row) => {
          const pIn = boreCurve.pointAtSample(row, side * 4.49, 0.526)
          const pOut = boreCurve.pointAtSample(row, side * 5.49, 0.526)
          wPos.push(pIn.x, pIn.y, pIn.z, pOut.x, pOut.y, pOut.z)
          wUv.push(0.0, sample.s, 1.0, sample.s)
          if (row > 0) {
            const a = (row - 1) * 2
            wIdx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3)
          }
        })
        const wPrim = createWalkwayStripPrimitive(wPos, wUv, wIdx, pickId)
        if (wPrim) created.push(wPrim)
      }

      // 4. 两侧过渡检修道基体 + 黑黄警示路缘石 + 洞内连续白色实线车道线与边线
      for (let idx = 0; idx < boreCurve.samples.length - 1; idx++) {
        const c0Raw = boreCurve.pointAtSample(idx, 0, 0.21)
        const c1Raw = boreCurve.pointAtSample(idx + 1, 0, 0.21)
        const { frame: segFrame, length: segLen } = makeSegmentFrame(
          new Cartesian3(c0Raw.x, c0Raw.y, c0Raw.z),
          new Cartesian3(c1Raw.x, c1Raw.y, c1Raw.z),
        )
        if (segLen < 0.08) continue
        const pushJointBox = (
          ly: number,
          lz: number,
          dy: number,
          dz: number,
          colorAttr: ColorGeometryInstanceAttribute,
        ) => {
          boxInstances.push(
            new GeometryInstance({
              id: pickId,
              geometry: BoxGeometry.fromDimensions({
                dimensions: new Cartesian3(segLen + 0.08, dy, dz),
                vertexFormat: PerInstanceColorAppearance.VERTEX_FORMAT,
              }),
              modelMatrix: Matrix4.multiply(
                segFrame,
                Matrix4.fromTranslation(new Cartesian3(0, ly, lz)),
                new Matrix4(),
              ),
              attributes: { color: colorAttr },
            }),
          )
        }

        for (const side of [-1, 1] as const) {
          pushJointBox(side * 5.01, 0.15, 0.94, 0.30, walkwayBodyColor)
          pushJointBox(side * 4.52, 0.14, 0.08, 0.27, idx % 2 === 0 ? hazardYellow : hazardBlack)
          pushJointBox(side * 4.35, 0.04, 0.14, 0.025, whiteAttr)
        }
        for (let i = 1; i < bore.laneCount; i++) {
          const laneY = -4.3 + (i * 8.6) / bore.laneCount
          pushJointBox(laneY, 0.04, 0.15, 0.025, whiteAttr)
        }
      }
    }
  } else {
    // ── 情况 B：有间隔距离的连接段（露天路基 / 桥梁 / 拱形明洞，逐洞筒嵌入两端洞口 1.8m 零缝隙咬合） ──
    for (const bore of activeBores) {
      const roadHalf = Math.max(4.5, (bore.laneCount * bore.laneWidth) / 2)
      const deckHalf = Math.max(5.5, roadHalf + 1.15)
      const edgeLineLat = roadHalf + 0.15
      const boreCurve = resolveConnectorBoreSamples(geom, bore.lateralOffset, 1.8)
      const boreTotalS = boreCurve.samples[boreCurve.samples.length - 1]?.s ?? geom.actualGapMeters

      // 1. 连续沥青路面（两端各嵌入前后隧道洞门内 1.8m，绝不留缝）
      const roadPos: number[] = []
      const roadUv: number[] = []
      const roadIdx: number[] = []
      boreCurve.samples.forEach((sample, row) => {
        for (const side of [-1, 1] as const) {
          const lat = side * deckHalf
          const pt = boreCurve.pointAtSample(row, lat, 0.205)
          roadPos.push(pt.x, pt.y, pt.z)
          roadUv.push(sample.s, lat)
        }
        if (row > 0) {
          const a = (row - 1) * 2
          roadIdx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3)
        }
      })
      const roadPrim = createAsphaltStripPrimitive(roadPos, roadUv, roadIdx, pickId)
      if (roadPrim) created.push(roadPrim)

      // 2. 沿真实两采样点弦线中点与切线生成护栏、标线、箱梁桥墩或拱形明洞（彻底消除弯道偏移）
      for (let idx = 0; idx < boreCurve.samples.length - 1; idx++) {
        const s0 = boreCurve.samples[idx]!
        const s1 = boreCurve.samples[idx + 1]!
        const segMidS = (s0.s + s1.s) * 0.5
        const isOutsidePortals = segMidS >= 1.5 && segMidS <= boreTotalS - 1.5
        const c0Raw = boreCurve.pointAtSample(idx, 0, 0.205)
        const c1Raw = boreCurve.pointAtSample(idx + 1, 0, 0.205)
        const c0 = new Cartesian3(c0Raw.x, c0Raw.y, c0Raw.z)
        const c1 = new Cartesian3(c1Raw.x, c1Raw.y, c1Raw.z)
        const { frame: segFrame, length: segLen } = makeSegmentFrame(c0, c1)
        if (segLen < 0.2) continue

        const pushSegBox = (
          lx: number,
          ly: number,
          lz: number,
          dx: number,
          dy: number,
          dz: number,
          colorAttr: ColorGeometryInstanceAttribute,
          rollRad = 0,
        ) => {
          const local =
            rollRad === 0
              ? Matrix4.fromTranslation(new Cartesian3(lx, ly, lz))
              : Matrix4.fromRotationTranslation(Matrix3.fromRotationX(rollRad), new Cartesian3(lx, ly, lz))
          boxInstances.push(
            new GeometryInstance({
              id: pickId,
              geometry: BoxGeometry.fromDimensions({
                dimensions: new Cartesian3(dx, dy, dz),
                vertexFormat: PerInstanceColorAppearance.VERTEX_FORMAT,
              }),
              modelMatrix: Matrix4.multiply(segFrame, local, new Matrix4()),
              attributes: { color: colorAttr },
            }),
          )
        }

        // 2.1 两侧护栏（仅在洞门外露区铺设，避免伸入隧道洞内）与白色边实线
        for (const side of [-1, 1] as const) {
          if (isOutsidePortals) {
            if (connector.structureType === 'open_road') {
              // 露天路基：混凝土路缘底座 + 镀锌双波金属护栏板 + 间隔立柱 + 顶帽反光标
              const guardY = side * (deckHalf - 0.12)
              const postY = side * (deckHalf + 0.02)
              pushSegBox(0, side * (deckHalf + 0.08), 0.14, segLen + 0.08, 0.36, 0.28, barrierColor)
              pushSegBox(0, guardY, 0.68, segLen + 0.06, 0.08, 0.11, guardTopColor)
              pushSegBox(0, guardY + side * 0.02, 0.57, segLen + 0.06, 0.06, 0.09, guardMidColor)
              pushSegBox(0, guardY, 0.46, segLen + 0.06, 0.08, 0.11, guardTopColor)
              pushSegBox(0, postY, 0.36, 0.12, 0.14, 0.72, guardPostColor)
              if (idx % 2 === 0) {
                pushSegBox(0, postY, 0.78, 0.09, 0.09, 0.1, side > 0 ? hazardYellow : whiteAttr)
              }
            } else {
              // 桥梁 / 明洞：新泽西防撞混凝土护墙 + 顶部镀锌金属扶手
              pushSegBox(0, side * (deckHalf + 0.16), 0.48, segLen + 0.1, 0.42, 0.95, barrierColor)
              pushSegBox(0, side * (deckHalf + 0.16), 1.12, segLen + 0.1, 0.11, 0.11, guardTopColor)
              if (idx % 2 === 0) {
                pushSegBox(0, side * (deckHalf + 0.16), 1.0, 0.1, 0.1, 0.24, guardPostColor)
              }
            }
          }

          // 两侧白色边实线
          pushSegBox(0, side * edgeLineLat, 0.04, segLen + 0.06, 0.14, 0.025, whiteAttr)
        }

        // 2.2 车道分界线（露天/桥梁绘 4m 虚线；明洞棚洞按洞内规范绘连续实线）
        const isSolid = connector.structureType === 'shed' || !isOutsidePortals
        const mod12 = ((s0.s % 12) + 12) % 12
        if (isSolid || mod12 < 4.5) {
          for (let i = 1; i < bore.laneCount; i++) {
            const laneY = -roadHalf + (i * roadHalf * 2) / bore.laneCount
            pushSegBox(0, laneY, 0.04, segLen + 0.05, 0.15, 0.025, whiteAttr)
          }
        }

        // 2.3 桥梁连接段：双幅混凝土箱梁 + 盖梁 + 双柱桥墩（短桥仅铺箱梁，避免桥墩紧贴洞门）
        if (connector.structureType === 'bridge' && isOutsidePortals) {
          pushSegBox(0, 0, -0.82, segLen + 0.14, deckHalf * 2 + 0.7, 1.5, concreteColor)
          if (geom.actualGapMeters >= 18 && idx > 1 && idx % 6 === 0) {
            pushSegBox(0, 0, -2.05, 2.6, deckHalf * 1.65, 1.1, pierColor)
            for (const pSide of [-1, 1] as const) {
              const pierWorld = boreCurve.pointAtSample(idx, pSide * (deckHalf * 0.55), -26.0)
              boxInstances.push(
                new GeometryInstance({
                  id: pickId,
                  geometry: BoxGeometry.fromDimensions({
                    dimensions: new Cartesian3(2.2, 1.9, 48),
                    vertexFormat: PerInstanceColorAppearance.VERTEX_FORMAT,
                  }),
                  modelMatrix: makeEnuHeadingFrame(
                    new Cartesian3(pierWorld.x, pierWorld.y, pierWorld.z),
                    s0.headingDeg,
                    0,
                  ),
                  attributes: { color: pierColor },
                }),
              )
            }
          }
        }

        // 2.4 明洞 / 棚洞：沿线隔 8m 贴合半圆拱的弧形钢拱肋
        if (connector.structureType === 'shed' && isOutsidePortals && idx % 2 === 0) {
          const shedR = deckHalf + 0.2
          const ribSegs = 10
          for (const side of [-1, 1] as const) {
            pushSegBox(0, side * shedR, 1.25, 0.36, 0.36, 2.3, steelColor)
          }
          for (let k = 0; k < ribSegs; k++) {
            const a0 = (k / ribSegs) * Math.PI
            const a1 = ((k + 1) / ribSegs) * Math.PI
            const am = (a0 + a1) * 0.5
            const chord = 2 * shedR * Math.sin((a1 - a0) * 0.5)
            const ry = shedR * Math.cos(am)
            const rz = 2.3 + shedR * Math.sin(am)
            pushSegBox(0, ry, rz, 0.36, chord + 0.06, 0.36, steelColor, am - Math.PI * 0.5)
          }
        }
      }

      // 明洞半圆弧面采光顶棚
      if (connector.structureType === 'shed') {
        const shedR = deckHalf + 0.36
        const arcSteps = 10
        const roofPos: number[] = []
        const roofIdx: number[] = []
        const shedSamples = boreCurve.samples.filter(s => s.s >= 1.2 && s.s <= boreTotalS - 1.2)
        shedSamples.forEach((sample, row) => {
          const origIdx = boreCurve.samples.indexOf(sample)
          for (let col = 0; col <= arcSteps; col++) {
            const ang = (0.1 + (col / arcSteps) * 0.8) * Math.PI
            const lat = shedR * Math.cos(ang)
            const z = 2.5 + shedR * Math.sin(ang)
            const pt = boreCurve.pointAtSample(origIdx, lat, z)
            roofPos.push(pt.x, pt.y, pt.z)
            if (row > 0 && col > 0) {
              const stride = arcSteps + 1
              const a = (row - 1) * stride + col - 1
              const b = row * stride + col - 1
              roofIdx.push(a, b, a + 1, a + 1, b, b + 1)
            }
          }
        })
        const roofPrim = createColoredSurfacePrimitive(roofPos, roofIdx, '#7cc2e8', pickId, 0.44, false)
        if (roofPrim) created.push(roofPrim)
      }
    }
  }

  if (boxInstances.length > 0) {
    created.push(
      new Primitive({
        asynchronous: false,
        geometryInstances: boxInstances,
        appearance: new PerInstanceColorAppearance({ flat: true, translucent: false, closed: true }),
      }),
    )
  }

  // 顶部连接段 / 分界段悬浮标签（清晰标注形态、间隔与业务归属，点击即可选中配置）
  const structLabel = getConnectorStructureLabel(connector.structureType)
  const ownerLabel = getConnectorOwnershipLabel(
    connector.ownership,
    fromUnit.tunnel.name,
    toUnit.tunnel.name,
  )
  const isDivider = geom.isZeroGap
  const devCount = connector.devices?.length ?? 0
  const facCount = connector.facilities?.length ?? 0
  const assetSuffix = devCount + facCount > 0 ? ` · ${facCount}设施/${devCount}设备` : ''
  const labelText = isDivider
    ? `◀ ${fromUnit.tunnel.name} | ${toUnit.tunnel.name} ▶ · 无缝衔接（${ownerLabel}）${assetSuffix}`
    : `${connector.name} · ${Math.round(geom.actualGapMeters)}m · ${structLabel}（${ownerLabel}）${assetSuffix}`

  const labelPos = isDivider
    ? Matrix4.multiplyByPoint(
        makeEnuHeadingFrame(
          new Cartesian3(geom.midEcef.x, geom.midEcef.y, geom.midEcef.z),
          geom.midHeadingDeg,
          geom.midGradePercent,
        ),
        new Cartesian3(0, 0, 9.5),
        new Cartesian3(),
      )
    : new Cartesian3(geom.midEcef.x, geom.midEcef.y, geom.midEcef.z)

  labels.add({
    id: pickId,
    position: labelPos,
    text: labelText,
    font: '600 12px "PingFang SC", "Microsoft YaHei", sans-serif',
    style: LabelStyle.FILL_AND_OUTLINE,
    fillColor: Color.fromCssColorString(connector.ownership === 'none' ? '#dce8f7' : '#fef3c7'),
    outlineColor: Color.fromCssColorString('#071121'),
    outlineWidth: 3,
    showBackground: true,
    backgroundColor: Color.fromCssColorString(
      connector.ownership === 'none' ? '#182438' : '#2d230c',
    ).withAlpha(0.9),
    backgroundPadding: new Cartesian2(9, 4.5),
    horizontalOrigin: HorizontalOrigin.CENTER,
    verticalOrigin: VerticalOrigin.BOTTOM,
    pixelOffset: new Cartesian2(0, -14),
    scaleByDistance: new NearFarScalar(120, 1.0, 4200, 0.6),
    disableDepthTestDistance: Number.POSITIVE_INFINITY,
  })

  return { primitives: created, wallPrimitives, entities: createdEntities }
}

/**
 * 构建整座隧道群的全精度同屏上下文隧道与相邻连接段 3D 图层
 */
export function addStudioTunnelGroupContext(
  viewer: Viewer,
  doc: TunnelSceneDocument,
  options: {
    visible?: boolean
    underground?: boolean
    onExcavationsReady?: () => void
  } = {},
): StudioTunnelGroupHandle {
  const group = doc.group
  if (!group || group.tunnels.length <= 1) {
    return {
      getGroupBoundingSphere: () => null,
      getExcavations: () => [],
      getExcavationBoxes: () => [],
      setUnderground: () => {},
      setContextVisible: () => {},
      setWallsVisible: () => {},
      setWallOpacity: () => {},
      dispose: () => {},
    }
  }

  const initialVisible = options.visible !== false
  const initialUnderground = options.underground ?? false
  const contextTunnelHandles: ContextTunnelHandle[] = []
  const connectorPrimitives: Primitive[] = []
  const connectorWallPrimitives = new Set<Primitive>()
  const connectorEntities: Entity[] = []
  let contextVisibleState = initialVisible
  let wallsVisibleState = doc.wall.visible
  const connectorAssetDisposers: Array<() => void> = []
  const labels = viewer.scene.primitives.add(new LabelCollection())
  const allWorldPoints: Cartesian3[] = []

  // 将当前活跃隧道的采样点也纳入全线包围球，保证总览视角居中覆盖 A -> D 全线
  const activeUnit = group.tunnels.find(t => t.id === group.activeTunnelId) ?? group.tunnels[0]!
  {
    const activeAlign = buildCenterlineAlignment(
      activeUnit.tunnel.startPoint,
      activeUnit.tunnel.endPoint,
      activeUnit.tunnel.controlPoints,
      8,
      { verticalProfileMode: activeUnit.tunnel.verticalProfileMode ?? 'linear' },
    )
    for (const s of [-GROUP_PORTAL_EXTENSION, activeAlign.horizontalLength * 0.5, activeAlign.horizontalLength + GROUP_PORTAL_EXTENSION]) {
      const ecef = activeAlign.pointEcefAt(s, 0, 4)
      allWorldPoints.push(new Cartesian3(ecef.x, ecef.y, ecef.z))
    }
  }

  const unitMap = new Map(group.tunnels.map(t => [t.id, t]))

  // 1. 全精度渲染除当前激活隧道外的其余隧道
  group.tunnels.forEach((unit, idx) => {
    if (unit.id === group.activeTunnelId) return
    const prevConn = group.connectors.find(c => c.toTunnelId === unit.id && c.visible)
    const nextConn = group.connectors.find(c => c.fromTunnelId === unit.id && c.visible)
    const prevFrom = prevConn ? unitMap.get(prevConn.fromTunnelId) : undefined
    const nextTo = nextConn ? unitMap.get(nextConn.toTunnelId) : undefined
    const hasPrevDivider = Boolean(prevConn && prevFrom && isPortalDividerConnector(prevConn, prevFrom, unit))
    const hasNextDivider = Boolean(nextConn && nextTo && isPortalDividerConnector(nextConn, unit, nextTo))

    const handle = buildFullFidelityContextTunnel(
      viewer,
      doc,
      unit,
      idx,
      {
        hasPrev: Boolean(prevConn),
        hasNext: Boolean(nextConn),
        hasPrevDivider,
        hasNextDivider,
        initialVisible,
        initialUnderground,
        onExcavationsReady: options.onExcavationsReady,
      },
      labels,
      allWorldPoints,
    )
    contextTunnelHandles.push(handle)
  })

  // 2. 渲染相邻隧道连接段（紧邻平滑衔接 / 露天路基 / 桥梁 / 拱形明洞）及其自带的设备与设施
  for (const conn of group.connectors) {
    const fromUnit = unitMap.get(conn.fromTunnelId)
    const toUnit = unitMap.get(conn.toTunnelId)
    if (!fromUnit || !toUnit) continue
    const { primitives, wallPrimitives, entities } = buildConnectorPrimitives(
      conn,
      fromUnit,
      toUnit,
      labels,
      allWorldPoints,
    )
    for (const wp of wallPrimitives) {
      connectorWallPrimitives.add(wp)
    }
    for (const p of primitives) {
      viewer.scene.primitives.add(p)
      connectorPrimitives.push(p)
    }
    connectorEntities.push(...entities)

    // 2.1 若连接段上配置了机电设备或土建设施，通过虚拟场景文档复用标准高保真渲染管线
    const connDevices = conn.devices ?? []
    const connFacilities = conn.facilities ?? []
    if (conn.visible && (connDevices.length > 0 || connFacilities.length > 0)) {
      const virtualDoc = buildConnectorVirtualDocument(conn, fromUnit, toUnit)
      const adaptedConn = adaptStudioDocToSurvey(virtualDoc)

      if (connDevices.length > 0) {
        const devRenderer = new StudioDeviceRenderer(
          viewer,
          `${GROUP_CONNECTOR_DEVICE_PREFIX}${conn.id}:`,
        )
        devRenderer.sync(adaptedConn.survey, connDevices)
        connectorAssetDisposers.push(() => devRenderer.dispose())
      }

      if (connFacilities.length > 0) {
        const facIdPrefix = `${GROUP_CONNECTOR_FACILITY_PREFIX}${conn.id}:`
        const canopyHandle = addStudioCanopies(viewer, adaptedConn.survey, virtualDoc, {
          inConnectorMode: true,
          idPrefix: facIdPrefix,
        })
        const boardHandle = addStudioPortalBoards(viewer, adaptedConn.survey, virtualDoc, {
          inConnectorMode: true,
          idPrefix: facIdPrefix,
        })
        const signHandle = addStudioPortalTrafficSigns(viewer, adaptedConn.survey, virtualDoc, {
          inConnectorMode: true,
          idPrefix: facIdPrefix,
        })
        connectorAssetDisposers.push(() => {
          canopyHandle.dispose()
          boardHandle.dispose()
          signHandle.dispose()
        })

        // 联络通道、紧急停车带、人行/车行横洞按连接段实测弯曲中线绘制（均支持 3D 点击选中与拖拽）
        for (const fac of connFacilities) {
          if (!fac.visible) continue
          const facPickId = `${facIdPrefix}${fac.id}`
          if (fac.type === 'connecting_passage' && adaptedConn.survey.tubes.length >= 2) {
            const st = Math.max(4, Math.min(adaptedConn.survey.length - 4, fac.station))
            const latOff = fac.lateralOffset ?? 0
            const hOff = fac.heightOffset ?? 0
            const p0 = tunnelPoint(adaptedConn.survey, 0, st, latOff, 0.25 + hOff)
            const p1 = tunnelPoint(adaptedConn.survey, 1, st, latOff, 0.25 + hOff)
            const span = Cartesian3.distance(p0, p1)
            const { frame: crossFrame } = makeSegmentFrame(p0, p1)
            const cpPrim = viewer.scene.primitives.add(
              new Primitive({
                asynchronous: false,
                geometryInstances: new GeometryInstance({
                  id: facPickId,
                  geometry: BoxGeometry.fromDimensions({
                    dimensions: new Cartesian3(Math.max(4, span - 8), Math.max(4, fac.length), 0.1),
                    vertexFormat: PerInstanceColorAppearance.VERTEX_FORMAT,
                  }),
                  modelMatrix: crossFrame,
                  attributes: {
                    color: ColorGeometryInstanceAttribute.fromColor(Color.fromCssColorString('#4a535e')),
                  },
                }),
                appearance: new PerInstanceColorAppearance({ flat: true, translucent: false, closed: true }),
              }),
            )
            connectorPrimitives.push(cpPrim)
            if (fac.showMarkings) {
              for (const side of [-1, 1] as const) {
                const lineSt = st + side * (fac.length * 0.5 - 0.5)
                const lp0 = tunnelPoint(adaptedConn.survey, 0, lineSt, latOff + 4.2, 0.34 + hOff)
                const lp1 = tunnelPoint(adaptedConn.survey, 1, lineSt, latOff - 4.2, 0.34 + hOff)
                connectorEntities.push(
                  viewer.entities.add({
                    id: `${facPickId}:line:${side}`,
                    polyline: {
                      positions: [lp0, lp1],
                      width: 3,
                      material: Color.fromCssColorString('#ffd147'),
                    },
                  }),
                )
              }
            }
            connectorEntities.push(
              viewer.entities.add({
                id: `${facPickId}:label`,
                position: Cartesian3.midpoint(
                  tunnelPoint(adaptedConn.survey, 0, st, latOff, 3.2 + hOff),
                  tunnelPoint(adaptedConn.survey, 1, st, latOff, 3.2 + hOff),
                  new Cartesian3(),
                ),
                label: {
                  text: fac.name,
                  font: '600 12px "PingFang SC", sans-serif',
                  fillColor: Color.WHITE,
                  showBackground: true,
                  backgroundColor: Color.fromCssColorString('#1f5f9e').withAlpha(0.92),
                  backgroundPadding: new Cartesian2(7, 4),
                  verticalOrigin: VerticalOrigin.BOTTOM,
                  pixelOffset: new Cartesian2(0, -10),
                  disableDepthTestDistance: Number.POSITIVE_INFINITY,
                },
              }),
            )
          } else if (fac.type === 'parking_bay') {
            const boreIdx = Math.max(
              0,
              virtualDoc.tunnel.bores.findIndex(b => b.id === fac.boreId),
            )
            const st = Math.max(10, Math.min(adaptedConn.survey.length - 10, fac.station))
            const sideSign = fac.side === 'left' ? 1 : -1
            const latOff = fac.lateralOffset ?? 0
            const hOff = fac.heightOffset ?? 0
            const bayLat = sideSign * (5.5 + fac.extraWidth * 0.5) + latOff
            const pStart = tunnelPoint(
              adaptedConn.survey,
              boreIdx,
              Math.max(0, st - fac.length * 0.5),
              bayLat,
              0.24 + hOff,
            )
            const pEnd = tunnelPoint(
              adaptedConn.survey,
              boreIdx,
              Math.min(adaptedConn.survey.length, st + fac.length * 0.5),
              bayLat,
              0.24 + hOff,
            )
            const { frame: bayFrame, mid: bayMid, length: bayLen } = makeSegmentFrame(pStart, pEnd)
            const bayPrim = viewer.scene.primitives.add(
              new Primitive({
                asynchronous: false,
                geometryInstances: new GeometryInstance({
                  id: facPickId,
                  geometry: BoxGeometry.fromDimensions({
                    dimensions: new Cartesian3(Math.max(6, bayLen), Math.max(2.5, fac.extraWidth), 0.12),
                    vertexFormat: PerInstanceColorAppearance.VERTEX_FORMAT,
                  }),
                  modelMatrix: bayFrame,
                  attributes: {
                    color: ColorGeometryInstanceAttribute.fromColor(Color.fromCssColorString('#4e5864')),
                  },
                }),
                appearance: new PerInstanceColorAppearance({ flat: true, translucent: false, closed: true }),
              }),
            )
            connectorPrimitives.push(bayPrim)
            if (fac.showSignage) {
              const outerEdgeLat = sideSign * (5.5 + fac.extraWidth - 0.15) + latOff
              const e0 = tunnelPoint(adaptedConn.survey, boreIdx, Math.max(0, st - fac.length * 0.5), outerEdgeLat, 0.34 + hOff)
              const e1 = tunnelPoint(adaptedConn.survey, boreIdx, Math.min(adaptedConn.survey.length, st + fac.length * 0.5), outerEdgeLat, 0.34 + hOff)
              connectorEntities.push(
                viewer.entities.add({
                  id: `${facPickId}:edge`,
                  polyline: {
                    positions: [e0, e1],
                    width: 2.5,
                    material: Color.WHITE,
                  },
                }),
              )
            }
            connectorEntities.push(
              viewer.entities.add({
                id: `${facPickId}:label`,
                position: tunnelPoint(adaptedConn.survey, boreIdx, st, bayLat, 3.2 + hOff),
                label: {
                  text: `P ${fac.name}`,
                  font: '600 12px "PingFang SC", sans-serif',
                  fillColor: Color.WHITE,
                  showBackground: true,
                  backgroundColor: Color.fromCssColorString('#0d63c4').withAlpha(0.92),
                  backgroundPadding: new Cartesian2(7, 4),
                  verticalOrigin: VerticalOrigin.BOTTOM,
                  pixelOffset: new Cartesian2(0, -10),
                  disableDepthTestDistance: Number.POSITIVE_INFINITY,
                },
              }),
            )
            void bayMid
          } else if (
            (fac.type === 'pedestrian_passage' || fac.type === 'vehicle_passage') &&
            adaptedConn.survey.tubes.length >= 2
          ) {
            const st = Math.max(6, Math.min(adaptedConn.survey.length - 6, fac.station))
            const latOff = fac.lateralOffset ?? 0
            const hOff = fac.heightOffset ?? 0
            const isVehicle = fac.type === 'vehicle_passage'
            const w = Math.max(0.9, fac.width * 0.5)
            const archRise = isVehicle ? Math.min(1.6, w * 0.65) : Math.min(0.8, w * 0.55)
            const straightH = Math.max(1.8, fac.height - archRise)
            const c0 = tunnelPoint(adaptedConn.survey, 0, st, latOff, 0.22 + hOff)
            const c1 = tunnelPoint(adaptedConn.survey, 1, st, latOff, 0.22 + hOff)
            const boreDist = Cartesian3.distance(c0, c1)
            const actualLen = Math.max(2, fac.length ?? Math.max(2, boreDist - 11.2))
            const mid = Cartesian3.midpoint(c0, c1, new Cartesian3())
            const axis = Cartesian3.normalize(Cartesian3.subtract(c1, c0, new Cartesian3()), new Cartesian3())
            const halfVec = Cartesian3.multiplyByScalar(axis, actualLen * 0.5, new Cartesian3())
            const a = Cartesian3.subtract(mid, halfVec, new Cartesian3())
            const b = Cartesian3.add(mid, halfVec, new Cartesian3())

            const shape = [new Cartesian2(-w - 0.3, 0.2), new Cartesian2(-w - 0.3, straightH)]
            for (let i = 0; i <= 24; i++) {
              const angle = Math.PI - (i * Math.PI) / 24
              shape.push(new Cartesian2((w + 0.3) * Math.cos(angle), straightH + (archRise + 0.3) * Math.sin(angle)))
            }
            shape.push(new Cartesian2(w + 0.3, 0.2), new Cartesian2(w, 0.2), new Cartesian2(w, straightH))
            for (let i = 0; i <= 24; i++) {
              const angle = (i * Math.PI) / 24
              shape.push(new Cartesian2(w * Math.cos(angle), straightH + archRise * Math.sin(angle)))
            }
            shape.push(new Cartesian2(-w, 0.2))

            connectorEntities.push(
              viewer.entities.add({
                id: `${facPickId}:body`,
                name: fac.name,
                polylineVolume: {
                  positions: [a, b],
                  cornerType: CornerType.MITERED,
                  shape,
                  material: Color.fromCssColorString(fac.wallColor || '#6c7a89'),
                },
              }),
              viewer.entities.add({
                id: `${facPickId}:label`,
                position: Cartesian3.midpoint(
                  tunnelPoint(adaptedConn.survey, 0, st, latOff, fac.height + 1.2 + hOff),
                  tunnelPoint(adaptedConn.survey, 1, st, latOff, fac.height + 1.2 + hOff),
                  new Cartesian3(),
                ),
                label: {
                  text: `${fac.name} · ${isVehicle ? '车行' : '人行'}`,
                  font: '600 12px "PingFang SC", sans-serif',
                  fillColor: Color.WHITE,
                  showBackground: true,
                  backgroundColor: Color.fromCssColorString(isVehicle ? '#b86d10' : '#08764f').withAlpha(0.92),
                  backgroundPadding: new Cartesian2(7, 4),
                  verticalOrigin: VerticalOrigin.BOTTOM,
                  pixelOffset: new Cartesian2(0, -10),
                  disableDepthTestDistance: Number.POSITIVE_INFINITY,
                },
              }),
            )
          }
        }
      }
    }
  }

  const boundingSphere =
    allWorldPoints.length >= 2 ? BoundingSphere.fromPoints(allWorldPoints) : null

  const applyVisible = (visible: boolean) => {
    contextVisibleState = visible
    for (const h of contextTunnelHandles) h.setVisible(visible)
    for (const p of connectorPrimitives) {
      p.show = connectorWallPrimitives.has(p) ? visible && wallsVisibleState : visible
    }
    for (const e of connectorEntities) e.show = visible
    labels.show = visible
    if (!viewer.isDestroyed()) viewer.scene.requestRender()
  }
  applyVisible(initialVisible)

  return {
    getGroupBoundingSphere: () => (boundingSphere ? BoundingSphere.clone(boundingSphere) : null),
    getExcavations: () => contextTunnelHandles.flatMap(h => h.getExcavations()),
    getExcavationBoxes: () => contextTunnelHandles.flatMap(h => h.getExcavationBoxes()),
    setUnderground(enabled: boolean) {
      for (const h of contextTunnelHandles) h.setUnderground(enabled)
      if (!viewer.isDestroyed()) viewer.scene.requestRender()
    },
    setContextVisible: applyVisible,
    setWallsVisible(visible: boolean) {
      wallsVisibleState = visible
      for (const h of contextTunnelHandles) h.setWallsVisible(visible)
      for (const wp of connectorWallPrimitives) {
        wp.show = contextVisibleState && visible
      }
      if (!viewer.isDestroyed()) viewer.scene.requestRender()
    },
    setWallOpacity(opacity: number) {
      for (const h of contextTunnelHandles) h.setWallOpacity(opacity)
    },
    dispose() {
      for (const h of contextTunnelHandles) h.dispose()
      contextTunnelHandles.length = 0
      for (const fn of connectorAssetDisposers) fn()
      connectorAssetDisposers.length = 0
      if (viewer.isDestroyed()) return
      for (const p of connectorPrimitives) {
        if (viewer.scene.primitives.contains(p)) {
          viewer.scene.primitives.remove(p)
        }
      }
      for (const e of connectorEntities) {
        viewer.entities.remove(e)
      }
      if (viewer.scene.primitives.contains(labels)) {
        viewer.scene.primitives.remove(labels)
      }
    },
  }
}
