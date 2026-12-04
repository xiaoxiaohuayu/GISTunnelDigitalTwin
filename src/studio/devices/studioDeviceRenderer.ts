// @env browser
/**
 * 隧道机电设备 3D 渲染管理器（独立、增量、零耦合）
 *
 * 职责边界：
 * - 按设备列表做增量 diff：新增/移动/改属性/删设备均只操作对应设备实例，绝不触发隧道或洞口重建；
 * - 统一复用 src/assets/modelAssets/equipment/*.glb 资产；
 * - 封装特殊设备交互表现：车道指示器双面 LED、情报板完整 LED 点阵/排版/尺寸/滚动动画、
 *   防火门/卷帘门开合、交通信号灯三色灯芯、洞口路灯开关与亮度、射流风机转速与正反转动画；
 * - 统一导出设备世界坐标与姿态计算函数，供 3D 拖拽 Gizmo 和相机聚焦直接复用。
 */
import {
  Axis,
  BoundingSphere,
  Cartesian2,
  Cartesian3,
  Color,
  ComponentDatatype,
  CustomShader,
  DistanceDisplayCondition,
  Geometry,
  GeometryAttribute,
  GeometryAttributes,
  GeometryInstance,
  GeometryPipeline,
  Material,
  MaterialAppearance,
  Matrix3,
  Matrix4,
  Model,
  Primitive,
  PrimitiveType,
  UniformType,
} from 'cesium'
import type { Viewer } from 'cesium'
import type { TunnelSurvey } from '../../types/tunnel'
import { modelAssetUrl } from '../../engines/modelAssets'
import { surveyFrameAt, surveyGradeAt } from '../../engines/projectSurvey'
import { tunnelPoint } from '../../engines/tunnelDetails'
import { ledPlane } from '../../engines/ledScreen'
import { equipmentShader, setEquipmentLighting } from '../../engines/tunnelSystems'
import { illuminationAt, initialSystems } from '../../engines/tunnelSystemsState'
import {
  createVmsText,
  defaultVmsDisplay,
  vmsOffset,
  vmsSize,
  type VmsDisplay,
} from '../../engines/vmsDisplay'
import { DEVICE_CATALOG } from './deviceCatalog'
import type { LaneIndicatorState, TrafficSignalState, TunnelDeviceItem } from './deviceSchema'
import { buildTunnelLightPrimitives } from './studioLightFixture'
import {
  createFireShutterHandle,
  resolveShutterOpenRatio,
  type FireShutterHandle,
} from './studioFireShutter'

/** 设备拾取 ID 前缀（点击 3D 视口中的设备时由引擎识别） */
export const STUDIO_DEVICE_PICK_PREFIX = 'studio-device:'

interface TrafficSignalLensHandle {
  primitives: Primitive[]
  setState: (state: TrafficSignalState) => void
}

interface StreetlightLampHandle {
  primitives: Primitive[]
  shader: CustomShader
  setState: (enabled: boolean, intensity: number) => void
}

interface VmsScreenHandle {
  screen: ReturnType<typeof ledPlane>
  applyDevice: (device: TunnelDeviceItem) => void
  step: (elapsedSeconds: number) => boolean
  dispose: () => void
}

interface MountedDeviceEntry {
  signature: string
  device: TunnelDeviceItem
  modelMatrix: Matrix4
  model: Model | null
  primitives: Primitive[]
  shutterHandle: FireShutterHandle | null
  signalHandle: TrafficSignalLensHandle | null
  streetlightHandle: StreetlightLampHandle | null
  vmsHandle: VmsScreenHandle | null
  shader: CustomShader
  screens: ReturnType<typeof ledPlane>[]
  disposed: boolean
}

/** 车道指示器贴图缓存（只有通行/禁行/左转三种静态图标，生成一次后全局复用） */
const laneScreenCache = new Map<LaneIndicatorState, string>()

/** 绘制 512x512 车道指示器 LED 图标（绿箭通行 / 红叉禁行 / 左转引导） */
function renderLaneIndicatorTexture(state: LaneIndicatorState): string {
  const cached = laneScreenCache.get(state)
  if (cached) return cached

  const canvas = document.createElement('canvas')
  canvas.width = 512
  canvas.height = 512
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = '#05090e'
  ctx.fillRect(0, 0, 512, 512)
  ctx.fillStyle = state === 'closed' ? '#ff260d' : '#20ff19'
  ctx.scale(4, 4)

  const drawPolygon = (points: number[][]) => {
    ctx.beginPath()
    points.forEach(([x, y], idx) => (idx === 0 ? ctx.moveTo(x!, y!) : ctx.lineTo(x!, y!)))
    ctx.closePath()
    ctx.fill()
  }

  if (state === 'closed') {
    drawPolygon([
      [28, 14], [64, 50], [100, 14], [114, 28],
      [78, 64], [114, 100], [100, 114], [64, 78],
      [28, 114], [14, 100], [50, 64], [14, 28],
    ])
  } else if (state === 'left') {
    drawPolygon([
      [13, 64], [57, 20], [57, 46], [111, 46],
      [111, 82], [57, 82], [57, 108],
    ])
  } else if (state === 'right') {
    drawPolygon([
      [115, 64], [71, 20], [71, 46], [17, 46],
      [17, 82], [71, 82], [71, 108],
    ])
  } else {
    drawPolygon([
      [46, 15], [82, 15], [82, 65], [109, 65],
      [64, 111], [19, 65], [46, 65],
    ])
  }

  const url = canvas.toDataURL('image/png')
  laneScreenCache.set(state, url)
  return url
}

/** 从设备参数解析完整的 VmsDisplay 配置（兼容历史仅配置 vmsText/vmsColor 的旧记录） */
export function resolveVmsDisplay(device: TunnelDeviceItem): VmsDisplay {
  const p = device.params ?? {}
  return {
    width: Math.max(2.0, Math.min(12.0, p.vmsWidth ?? defaultVmsDisplay.width)),
    height: Math.max(0.4, Math.min(2.4, p.vmsHeight ?? defaultVmsDisplay.height)),
    enabled: p.vmsEnabled !== false,
    color: p.vmsColor || defaultVmsDisplay.color,
    fontSize: Math.max(20, Math.min(96, p.vmsFontSize ?? defaultVmsDisplay.fontSize)),
    font: p.vmsFont ?? defaultVmsDisplay.font,
    align: p.vmsAlign ?? defaultVmsDisplay.align,
    vertical: p.vmsVertical ?? defaultVmsDisplay.vertical,
    scroll: p.vmsScroll ?? defaultVmsDisplay.scroll,
    speed: Math.max(10, Math.min(240, p.vmsSpeed ?? defaultVmsDisplay.speed)),
    dots: p.vmsDots ?? true,
  }
}

/** 创建支持 LED 点阵、尺寸缩放、排版与实时滚动的可变情报板屏面句柄 */
function createVmsScreenHandle(
  viewer: Viewer,
  modelMatrix: Matrix4,
  device: TunnelDeviceItem,
  pickId: string,
): VmsScreenHandle {
  const scale = device.scale || 1
  const baseWidth = 6.6 * scale
  const baseHeight = 0.88 * scale
  const screen = ledPlane(
    viewer,
    modelMatrix,
    -0.201 * scale,
    5.85 * scale,
    baseWidth,
    baseHeight,
    '',
    false,
    pickId,
    true,
  )

  let currentDisplay = resolveVmsDisplay(device)
  let contentWidth = 768
  let contentHeight = 102

  const applyDevice = (nextDevice: TunnelDeviceItem) => {
    currentDisplay = resolveVmsDisplay(nextDevice)
    const text = nextDevice.params?.vmsText ?? '隧道畅通 请开灯减速行驶'
    const canvas = createVmsText(text, currentDisplay)
    contentWidth = canvas.width
    contentHeight = canvas.height
    const size = vmsSize(currentDisplay)

    screen.material.uniforms.image = canvas.toDataURL('image/png')
    screen.material.uniforms.contentSize = new Cartesian2(contentWidth, contentHeight)
    screen.material.uniforms.screenSize = new Cartesian2(size.width, size.height)
    screen.material.uniforms.dots = currentDisplay.dots ? 1 : 0
    screen.material.uniforms.offset = new Cartesian2(0, 0)
    screen.resize(currentDisplay.width * scale, currentDisplay.height * scale)
  }

  const step = (elapsedSeconds: number): boolean => {
    if (!currentDisplay.enabled || currentDisplay.scroll === 'none') {
      return false
    }
    const off = vmsOffset(currentDisplay, contentWidth, contentHeight, elapsedSeconds)
    screen.material.uniforms.offset = new Cartesian2(off.x, off.y)
    return true
  }

  applyDevice(device)

  return {
    screen,
    applyDevice,
    step,
    dispose() {
      screen.dispose()
    },
  }
}

/** 根据情报板自定义宽高同步调整 vms-body 箱体矩阵 */
function buildVmsBodyModelMatrix(baseMatrix: Matrix4, device: TunnelDeviceItem): Matrix4 {
  const display = resolveVmsDisplay(device)
  const sx = display.width / 6.6
  const sz = display.height / 0.88
  if (Math.abs(sx - 1) < 1e-3 && Math.abs(sz - 1) < 1e-3) {
    return Matrix4.clone(baseMatrix)
  }
  const scale = device.scale || 1
  const pivotZ = 5.85 * scale
  const toPivot = Matrix4.fromTranslation(new Cartesian3(0, 0, pivotZ))
  const scaleMat = Matrix4.fromScale(new Cartesian3(1, sx, sz))
  const fromPivot = Matrix4.fromTranslation(new Cartesian3(0, 0, -pivotZ))
  const localAdjust = Matrix4.multiply(
    Matrix4.multiply(toPivot, scaleMat, new Matrix4()),
    fromPivot,
    new Matrix4(),
  )
  return Matrix4.multiply(baseMatrix, localAdjust, new Matrix4())
}

/** 将设备所属的 boreId 解析为底层渲染管线使用的洞筒下标（未匹配时回退到 0 号洞筒） */
function resolveTubeIndex(survey: TunnelSurvey, boreId: string): number {
  const index = survey.project?.bores.findIndex(b => b.id === boreId) ?? -1
  return index >= 0 ? index : 0
}

/** 计算设备几何中心的世界坐标（按实测 gizmoOffset + 朝向角 + 缩放比例精确贴合 GLB 模型） */
export function computeDeviceAnchorPoint(survey: TunnelSurvey, device: TunnelDeviceItem): Cartesian3 {
  const spec = DEVICE_CATALOG[device.kind]
  const tube = resolveTubeIndex(survey, device.boreId)
  const basePoint = tunnelPoint(survey, tube, device.station, device.lateralOffset, device.heightOffset)
  const [ox, oy, oz] = spec.gizmoOffset ?? [0, 0, 0]
  if (ox === 0 && oy === 0 && oz === 0) return basePoint

  const scale = device.scale || 1
  const headingRad = (device.heading * Math.PI) / 180
  const baseFrame = surveyFrameAt(survey, device.station, basePoint)
  const localRot = Matrix3.multiply(
    Matrix4.getMatrix3(baseFrame, new Matrix3()),
    Matrix3.fromRotationZ(headingRad),
    new Matrix3(),
  )
  const worldOffset = Matrix3.multiplyByVector(
    localRot,
    new Cartesian3(ox * scale, oy * scale, oz * scale),
    new Cartesian3(),
  )
  return Cartesian3.add(basePoint, worldOffset, new Cartesian3())
}

/** 计算设备在当前缩放与朝向下的 Gizmo 包围盒尺寸 */
export function computeDeviceGizmoSize(device: TunnelDeviceItem): [number, number, number] {
  const [sx, sy, sz] = DEVICE_CATALOG[device.kind].gizmoSize
  const scale = device.scale || 1
  const rad = (device.heading * Math.PI) / 180
  const c = Math.abs(Math.cos(rad))
  const s = Math.abs(Math.sin(rad))
  const widthScale = device.kind === 'vms' ? (device.params?.vmsWidth ?? 6.6) / 6.6 : 1
  const heightScale = device.kind === 'vms' ? (device.params?.vmsHeight ?? 0.88) / 0.88 : 1
  const adjY = sy * widthScale
  return [
    (sx * c + adjY * s) * scale,
    (sx * s + adjY * c) * scale,
    sz * heightScale * scale,
  ]
}

/** 构建设备在隧道局部坐标系下的完整 4x4 变换矩阵（含纵坡贴合 + 水平/俯仰/横滚三轴旋转） */
function buildDeviceModelMatrix(survey: TunnelSurvey, device: TunnelDeviceItem): Matrix4 {
  const spec = DEVICE_CATALOG[device.kind]
  const tube = resolveTubeIndex(survey, device.boreId)
  const point = tunnelPoint(survey, tube, device.station, device.lateralOffset, device.heightOffset)
  const headingRad = ((device.heading ?? 0) * Math.PI) / 180
  const pitchRad = ((device.pitch ?? 0) * Math.PI) / 180
  const rollRad = ((device.roll ?? 0) * Math.PI) / 180

  const localGrade = surveyGradeAt(survey, device.station)
  let rotation = Matrix3.multiply(
    Matrix3.fromRotationY(-Math.atan(localGrade / 100)),
    Matrix3.fromRotationZ(headingRad),
    new Matrix3(),
  )
  if (pitchRad !== 0) {
    rotation = Matrix3.multiply(rotation, Matrix3.fromRotationY(pitchRad), new Matrix3())
  }
  if (rollRad !== 0) {
    rotation = Matrix3.multiply(rotation, Matrix3.fromRotationX(rollRad), new Matrix3())
  }
  const matrix = Matrix4.multiply(
    surveyFrameAt(survey, device.station, point),
    Matrix4.fromRotationTranslation(rotation),
    new Matrix4(),
  )
  // 射流风机模型吊脚默认朝下，绕 X 轴翻转 180° 并补偿轴心高度 0.94 m 使其正确吊装在拱顶
  if (spec.flipCeiling) {
    Matrix4.multiply(
      matrix,
      Matrix4.fromRotationTranslation(Matrix3.fromRotationX(Math.PI), new Cartesian3(0, 0, 0.94)),
      matrix,
    )
  }
  return matrix
}

/** 解析设备对应的 GLB 模型文件名（程序化自研设备如照明、卷帘门返回 null） */
function resolveModelAssetName(device: TunnelDeviceItem): string | null {
  if (device.kind === 'escape_sign') {
    const dir = device.params?.escapeDirection
    if (dir === 'left') return 'escape-sign-left'
    if (dir === 'right') return 'escape-sign-right'
    return 'escape-sign'
  }
  return DEVICE_CATALOG[device.kind].modelAsset
}

/** 为交通信号灯构建红/黄/绿三色 LED 发光灯芯并支持实时切换状态 */
function createTrafficSignalLensHandle(
  modelMatrix: Matrix4,
  device: TunnelDeviceItem,
  pickId: string,
): TrafficSignalLensHandle {
  const scale = device.scale || 1
  const radius = 0.152 * scale
  const faceY = -0.358 * scale
  const lensOffsetsZ = [0.5, 0, -0.5]
  const lensColors = ['#ff2b2b', '#ffb800', '#1ce64c'] as const

  const materials: Material[] = []
  const primitives: Primitive[] = []

  lensOffsetsZ.forEach((dz, idx) => {
    const cz = (4.65 + dz) * scale
    const pts = [
      new Cartesian3(-radius, faceY, cz - radius),
      new Cartesian3(radius, faceY, cz - radius),
      new Cartesian3(radius, faceY, cz + radius),
      new Cartesian3(-radius, faceY, cz + radius),
    ].map(p => Matrix4.multiplyByPoint(modelMatrix, p, new Cartesian3()))
    const posArr = pts.flatMap(p => [p.x, p.y, p.z])

    const attrs = new GeometryAttributes()
    attrs.position = new GeometryAttribute({
      componentDatatype: ComponentDatatype.DOUBLE,
      componentsPerAttribute: 3,
      values: new Float64Array(posArr),
    })
    attrs.st = new GeometryAttribute({
      componentDatatype: ComponentDatatype.FLOAT,
      componentsPerAttribute: 2,
      values: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]),
    })
    const geometry = GeometryPipeline.computeNormal(
      new Geometry({
        attributes: attrs,
        indices: new Uint16Array([0, 1, 2, 0, 2, 3]),
        primitiveType: PrimitiveType.TRIANGLES,
        boundingSphere: BoundingSphere.fromVertices(posArr),
      }),
    )

    const material = new Material({
      fabric: {
        type: 'StudioTrafficSignalLens',
        uniforms: {
          u_color: Color.fromCssColorString(lensColors[idx]!),
          u_lit: 0.0,
        },
        source: `czm_material czm_getMaterial(czm_materialInput materialInput) {
          float d = distance(materialInput.st, vec2(0.5)) * 2.0;
          if (d > 1.0) discard;
          czm_material m = czm_getDefaultMaterial(materialInput);
          float core = 1.0 - smoothstep(0.25, 0.98, d);
          vec3 offCol = vec3(0.06, 0.08, 0.10);
          vec3 onCol = u_color.rgb * (0.78 + 0.72 * core);
          m.diffuse = mix(offCol, onCol * 0.4, u_lit);
          m.emission = onCol * u_lit * 2.2;
          m.alpha = 1.0;
          return m;
        }`,
      },
      translucent: false,
    })

    const prim = new Primitive({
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
    materials.push(material)
    primitives.push(prim)
  })

  const setState = (state: TrafficSignalState) => {
    const litFlags = [
      state === 'red' || state === 'all_on' ? 1 : 0,
      state === 'yellow' || state === 'all_on' ? 1 : 0,
      state === 'green' || state === 'all_on' ? 1 : 0,
    ]
    materials.forEach((mat, i) => {
      mat.uniforms.u_lit = litFlags[i]!
    })
  }

  setState(device.params?.signalState ?? 'green')
  return { primitives, setState }
}

/** 为洞口路灯构建支持独立开关与亮度调节的 GLB 发光着色器及灯头光晕面 */
function createStreetlightLampHandle(
  modelMatrix: Matrix4,
  device: TunnelDeviceItem,
  pickId: string,
): StreetlightLampHandle {
  const scale = device.scale || 1
  const shader = new CustomShader({
    uniforms: {
      u_lampPower: { type: UniformType.FLOAT, value: 1.0 },
    },
    fragmentShaderText: `void fragmentMain(FragmentInput fsInput, inout czm_modelMaterial material) {
      vec3 pos = fsInput.attributes.positionMC;
      // 精准命中 streetlight.glb 中悬臂灯头发光面（prim 1: y≈7.76, z∈[0.85, 1.42]），避免灯杆顶球误发光
      bool isLampLens = pos.y > 7.55 && pos.z > 0.70;
      if (isLampLens && (length(material.emissive) > 0.03 || dot(material.diffuse, vec3(0.299, 0.587, 0.114)) > 0.45)) {
        vec3 warm = vec3(1.0, 0.88, 0.62);
        material.diffuse = mix(vec3(0.18, 0.2, 0.22), warm, clamp(u_lampPower, 0.0, 1.0));
        material.emissive = warm * u_lampPower * 4.5;
      }
    }`,
  })

  // 按 Cesium upAxis=Y / forwardAxis=X 映射（Y_local = -z_gltf, Z_local = y_gltf），
  // 将柔和发光灯盘精准置于悬臂灯头正下方（x≈-0.01, y≈-1.14, z≈7.70）
  const haloHalfX = 0.54 * scale
  const haloHalfY = 0.74 * scale
  const haloX = -0.01 * scale
  const haloY = -1.14 * scale
  const haloZ = 7.70 * scale
  const pts = [
    new Cartesian3(haloX - haloHalfX, haloY - haloHalfY, haloZ),
    new Cartesian3(haloX + haloHalfX, haloY - haloHalfY, haloZ),
    new Cartesian3(haloX + haloHalfX, haloY + haloHalfY, haloZ),
    new Cartesian3(haloX - haloHalfX, haloY + haloHalfY, haloZ),
  ].map(p => Matrix4.multiplyByPoint(modelMatrix, p, new Cartesian3()))
  const posArr = pts.flatMap(p => [p.x, p.y, p.z])

  const attrs = new GeometryAttributes()
  attrs.position = new GeometryAttribute({
    componentDatatype: ComponentDatatype.DOUBLE,
    componentsPerAttribute: 3,
    values: new Float64Array(posArr),
  })
  attrs.st = new GeometryAttribute({
    componentDatatype: ComponentDatatype.FLOAT,
    componentsPerAttribute: 2,
    values: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]),
  })
  const geometry = GeometryPipeline.computeNormal(
    new Geometry({
      attributes: attrs,
      indices: new Uint16Array([0, 1, 2, 0, 2, 3]),
      primitiveType: PrimitiveType.TRIANGLES,
      boundingSphere: BoundingSphere.fromVertices(posArr),
    }),
  )

  const haloMat = new Material({
    fabric: {
      type: 'StudioStreetlightHalo',
      uniforms: {
        u_power: 1.0,
      },
      source: `czm_material czm_getMaterial(czm_materialInput materialInput) {
        czm_material m = czm_getDefaultMaterial(materialInput);
        float d = distance(materialInput.st, vec2(0.5)) * 2.0;
        float glow = pow(clamp(1.0 - d, 0.0, 1.0), 1.8) * clamp(u_power, 0.0, 2.0);
        m.diffuse = vec3(0.0);
        m.emission = vec3(1.0, 0.88, 0.60) * glow * 2.6;
        m.alpha = clamp(glow * 0.85, 0.0, 0.92);
        return m;
      }`,
    },
    translucent: true,
  })

  const haloPrim = new Primitive({
    asynchronous: false,
    compressVertices: false,
    allowPicking: false,
    geometryInstances: new GeometryInstance({ id: pickId, geometry }),
    appearance: new MaterialAppearance({
      material: haloMat,
      materialSupport: MaterialAppearance.MaterialSupport.TEXTURED,
      translucent: true,
      faceForward: true,
      closed: false,
    }),
  })

  const setState = (enabled: boolean, intensity: number) => {
    const power = enabled ? Math.max(0, Math.min(2, intensity)) : 0
    shader.setUniform('u_lampPower', power)
    haloMat.uniforms.u_power = power
    haloPrim.show = power > 0.01
  }

  setState(device.params?.enabled !== false, device.params?.lightIntensity ?? 1.0)
  return { primitives: [haloPrim], shader, setState }
}

/** 结构指纹：卷帘门开合度、信号灯、情报板显示/排版/滚动、路灯开关亮度、风机转速正反转均走轻量热更新 */
function deviceSignature(device: TunnelDeviceItem): string {
  if (device.kind === 'pedestrian_shutter' || device.kind === 'vehicle_shutter') {
    const { params, ...rest } = device
    const { shutterOpen: _o, shutterOpenRatio: _r, ...otherParams } = params ?? {}
    return JSON.stringify({ ...rest, params: otherParams })
  }
  if (device.kind === 'traffic_signal') {
    const { params, ...rest } = device
    const { signalState: _s, ...otherParams } = params ?? {}
    return JSON.stringify({ ...rest, params: otherParams })
  }
  if (device.kind === 'jet_fan') {
    const { params, ...rest } = device
    const { enabled: _e, fanDirection: _d, fanSpeed: _sp, ...otherParams } = params ?? {}
    return JSON.stringify({ ...rest, params: otherParams })
  }
  if (device.kind === 'streetlight') {
    const { params, ...rest } = device
    const { enabled: _e, lightIntensity: _li, ...otherParams } = params ?? {}
    return JSON.stringify({ ...rest, params: otherParams })
  }
  if (device.kind === 'vms') {
    const { params, ...rest } = device
    const {
      vmsText: _t,
      vmsColor: _c,
      vmsEnabled: _en,
      vmsDots: _do,
      vmsWidth: _w,
      vmsHeight: _h,
      vmsFontSize: _fs,
      vmsFont: _f,
      vmsAlign: _al,
      vmsVertical: _v,
      vmsScroll: _sc,
      vmsSpeed: _sp,
      ...otherParams
    } = params ?? {}
    return JSON.stringify({ ...rest, params: otherParams })
  }
  return JSON.stringify(device)
}

export class StudioDeviceRenderer {
  private readonly viewer: Viewer
  private readonly pickPrefix: string
  private readonly entries = new Map<string, MountedDeviceEntry>()
  private readonly fanAngles = new Map<string, number>()
  private stopAnimation: (() => void) | null = null
  private lastTick = performance.now()
  private elapsedSeconds = 0
  private disposed = false

  constructor(viewer: Viewer, pickPrefix = STUDIO_DEVICE_PICK_PREFIX) {
    this.viewer = viewer
    this.pickPrefix = pickPrefix
    this.startAnimationLoop()
  }

  /**
   * 增量同步设备列表到 3D 场景（只更新发生变化的设备，专属运行状态走热更新避免闪屏）
   */
  sync(survey: TunnelSurvey, devices: readonly TunnelDeviceItem[]): void {
    if (this.disposed || this.viewer.isDestroyed()) return

    const activeIds = new Set<string>()
    for (const device of devices) {
      if (!device.visible) continue
      activeIds.add(device.id)

      const sig = deviceSignature(device)
      const existing = this.entries.get(device.id)
      if (existing && existing.signature === sig) {
        existing.device = device
        if (existing.shutterHandle) {
          existing.shutterHandle.setTargetRatio(resolveShutterOpenRatio(device))
        }
        if (existing.signalHandle) {
          existing.signalHandle.setState(device.params?.signalState ?? 'green')
        }
        if (existing.streetlightHandle) {
          existing.streetlightHandle.setState(
            device.params?.enabled !== false,
            device.params?.lightIntensity ?? 1.0,
          )
        }
        if (existing.vmsHandle) {
          existing.vmsHandle.applyDevice(device)
          if (existing.model && existing.model.ready) {
            existing.model.modelMatrix = buildVmsBodyModelMatrix(existing.modelMatrix, device)
          }
        }
        continue
      }

      if (existing) {
        this.unmountEntry(device.id)
      }
      this.mountDevice(survey, device, sig)
    }

    for (const id of [...this.entries.keys()]) {
      if (!activeIds.has(id)) {
        this.unmountEntry(id)
      }
    }

    this.viewer.scene.requestRender()
  }

  /** 隧道整体重建（如经纬度变更）时清空缓存并重新挂接 */
  clear(): void {
    for (const id of [...this.entries.keys()]) {
      this.unmountEntry(id)
    }
    this.fanAngles.clear()
  }

  dispose(): void {
    this.disposed = true
    this.stopAnimation?.()
    this.stopAnimation = null
    this.clear()
  }

  /** 挂载单台设备：同时装配辅助 LED 屏、程序化几何体（灯具/卷帘门/信号灯芯/路灯光晕）与异步 GLB 模型 */
  private mountDevice(survey: TunnelSurvey, device: TunnelDeviceItem, signature: string): void {
    const spec = DEVICE_CATALOG[device.kind]
    const pickId = `${this.pickPrefix}${device.id}`
    const modelMatrix = buildDeviceModelMatrix(survey, device)
    let shader = equipmentShader()
    const screens: ReturnType<typeof ledPlane>[] = []
    let vmsHandle: VmsScreenHandle | null = null

    if (device.kind === 'lane_indicator') {
      const state: LaneIndicatorState = device.params?.laneState ?? 'open'
      const frontImage = renderLaneIndicatorTexture(state)
      const backImage = renderLaneIndicatorTexture('closed')
      screens.push(ledPlane(this.viewer, modelMatrix, -0.17, 5.85, 0.8, 0.84, frontImage, false, pickId))
      screens.push(ledPlane(this.viewer, modelMatrix, 0.17, 5.85, 0.8, 0.84, backImage, true, pickId))
    }

    if (device.kind === 'vms') {
      vmsHandle = createVmsScreenHandle(this.viewer, modelMatrix, device, pickId)
    }

    const primitives: Primitive[] = []
    let shutterHandle: FireShutterHandle | null = null
    let signalHandle: TrafficSignalLensHandle | null = null
    let streetlightHandle: StreetlightLampHandle | null = null

    if (device.kind === 'basic_light' || device.kind === 'enhanced_light') {
      const lightPrims = buildTunnelLightPrimitives(modelMatrix, device, pickId)
      for (const prim of lightPrims) {
        this.viewer.scene.primitives.add(prim)
        primitives.push(prim)
      }
    } else if (device.kind === 'pedestrian_shutter' || device.kind === 'vehicle_shutter') {
      shutterHandle = createFireShutterHandle(modelMatrix, device, pickId)
      for (const prim of shutterHandle.primitives) {
        this.viewer.scene.primitives.add(prim)
        primitives.push(prim)
      }
    } else if (device.kind === 'traffic_signal') {
      signalHandle = createTrafficSignalLensHandle(modelMatrix, device, pickId)
      for (const prim of signalHandle.primitives) {
        this.viewer.scene.primitives.add(prim)
        primitives.push(prim)
      }
    } else if (device.kind === 'streetlight') {
      streetlightHandle = createStreetlightLampHandle(modelMatrix, device, pickId)
      shader = streetlightHandle.shader
      for (const prim of streetlightHandle.primitives) {
        this.viewer.scene.primitives.add(prim)
        primitives.push(prim)
      }
    }

    const entry: MountedDeviceEntry = {
      signature,
      device,
      modelMatrix,
      model: null,
      primitives,
      shutterHandle,
      signalHandle,
      streetlightHandle,
      vmsHandle,
      shader,
      screens,
      disposed: false,
    }
    this.entries.set(device.id, entry)

    const assetName = resolveModelAssetName(device)
    if (!assetName) return

    const url = modelAssetUrl(assetName)
    const finalScale = spec.baseScale * (device.scale || 1)
    const tube = resolveTubeIndex(survey, device.boreId)
    const initialModelMatrix =
      device.kind === 'vms' ? buildVmsBodyModelMatrix(modelMatrix, device) : modelMatrix

    void Model.fromGltfAsync({
      url,
      modelMatrix: initialModelMatrix,
      scale: finalScale,
      upAxis: Axis.Y,
      forwardAxis: Axis.X,
      customShader: shader,
      distanceDisplayCondition: new DistanceDisplayCondition(0, 600),
    })
      .then(model => {
        if (this.disposed || entry.disposed || this.viewer.isDestroyed()) return
        model.id = pickId
        const lightLevel = Math.max(0.45, illuminationAt(device.station, survey.length, initialSystems, tube))
        setEquipmentLighting(model, lightLevel)
        this.viewer.scene.primitives.add(model)
        entry.model = model
        this.applyShutterNodeState(entry)
        this.viewer.scene.requestRender()
      })
      .catch(() => {
        // 单个设备模型加载失败时不阻塞其他设备
      })
  }

  private applyShutterNodeState(entry: MountedDeviceEntry): void {
    const { device, model } = entry
    if (!model || !model.ready) return
    if (device.kind !== 'pedestrian_shutter' && device.kind !== 'vehicle_shutter') return
    const curtain = model.getNode('Curtain')
    if (!curtain) return
    const scaleY = device.params?.shutterOpen === false ? 1 : 0.04
    curtain.matrix = Matrix4.multiplyByScale(
      curtain.originalMatrix,
      new Cartesian3(1, scaleY, 1),
      new Matrix4(),
    )
  }

  private unmountEntry(deviceId: string): void {
    const entry = this.entries.get(deviceId)
    if (!entry) return
    entry.disposed = true
    this.entries.delete(deviceId)
    this.fanAngles.delete(deviceId)

    if (!this.viewer.isDestroyed()) {
      if (entry.model && this.viewer.scene.primitives.contains(entry.model)) {
        this.viewer.scene.primitives.remove(entry.model)
      }
      for (const prim of entry.primitives) {
        if (this.viewer.scene.primitives.contains(prim)) {
          this.viewer.scene.primitives.remove(prim)
        }
      }
      for (const screen of entry.screens) {
        screen.dispose()
      }
      entry.vmsHandle?.dispose()
    }
  }

  /** 启动 Cesium 帧更新循环：驱动防火卷帘门升降、射流风机转速与正反转、情报板文字滚动 */
  private startAnimationLoop(): void {
    this.stopAnimation = this.viewer.scene.preUpdate.addEventListener(() => {
      if (this.disposed || this.viewer.isDestroyed()) return
      const now = performance.now()
      const delta = Math.min((now - this.lastTick) / 1000, 0.1)
      this.lastTick = now
      this.elapsedSeconds += delta

      let needsRender = false
      for (const [id, entry] of this.entries) {
        if (entry.shutterHandle && entry.shutterHandle.step(delta)) {
          needsRender = true
        }
        if (entry.vmsHandle && entry.vmsHandle.step(this.elapsedSeconds)) {
          needsRender = true
        }

        const { device, model } = entry
        if (!model || !model.ready) continue

        if (device.kind === 'jet_fan' && device.params?.enabled !== false) {
          const rotor = model.getNode('fan_01_obj_00')
          if (rotor) {
            const rpm = Math.max(100, Math.min(2400, device.params?.fanSpeed ?? 1000))
            const dirSign = device.params?.fanDirection === 'reverse' ? -1 : 1
            const angularSpeed = (rpm / 100) * dirSign
            const angle = (this.fanAngles.get(id) ?? 0) + delta * angularSpeed
            this.fanAngles.set(id, angle)
            rotor.matrix = Matrix4.multiply(
              rotor.originalMatrix,
              Matrix4.fromRotationTranslation(Matrix3.fromRotationX(angle)),
              new Matrix4(),
            )
            needsRender = true
          }
        }
      }

      if (needsRender) {
        this.viewer.scene.requestRender()
      }
    })
  }
}
