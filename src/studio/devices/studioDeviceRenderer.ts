// @env browser
/**
 * 隧道机电设备 3D 渲染管理器（独立、增量、零耦合）
 *
 * 职责边界：
 * - 按设备列表做增量 diff：新增/移动/改属性/删设备均只操作对应设备实例，绝不触发隧道或洞口重建；
 * - 统一复用 src/assets/modelAssets/equipment/*.glb 资产；
 * - 封装特殊设备交互表现：车道指示器双面 LED、情报板文字屏、防火门/卷帘门开合、射流风机叶轮旋转；
 * - 统一导出设备世界坐标与姿态计算函数，供 3D 拖拽 Gizmo 和相机聚焦直接复用。
 */
import {
  Axis,
  BoundingSphere,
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
} from 'cesium'
import type { Viewer } from 'cesium'
import type { TunnelSurvey } from '../../types/tunnel'
import { modelAssetUrl } from '../../engines/modelAssets'
import { surveyFrame } from '../../engines/projectSurvey'
import { tunnelPoint } from '../../engines/tunnelDetails'
import { ledPlane } from '../../engines/ledScreen'
import { equipmentShader, setEquipmentLighting } from '../../engines/tunnelSystems'
import { illuminationAt, initialSystems } from '../../engines/tunnelSystemsState'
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

interface MountedDeviceEntry {
  signature: string
  device: TunnelDeviceItem
  model: Model | null
  primitives: Primitive[]
  shutterHandle: FireShutterHandle | null
  signalHandle: TrafficSignalLensHandle | null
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

/** 动态绘制 1024x160 可变情报板 LED 文字贴图（字号随字符长度自动缩放防溢出） */
function renderVmsCanvasTexture(text: string, color: string): string {
  const canvas = document.createElement('canvas')
  canvas.width = 1024
  canvas.height = 160
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = '#070b10'
  ctx.fillRect(0, 0, canvas.width, canvas.height)

  const content = text.trim() || '隧道畅通 谨慎驾驶'
  ctx.fillStyle = color || '#ffb703'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'

  let size = 76
  while (size > 24) {
    ctx.font = `700 ${size}px "PingFang SC", "Microsoft YaHei", sans-serif`
    if (ctx.measureText(content).width <= 960) break
    size -= 4
  }
  ctx.fillText(content, canvas.width / 2, canvas.height / 2)
  return canvas.toDataURL('image/png')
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
  const baseFrame = surveyFrame(survey, basePoint)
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
  return [
    (sx * c + sy * s) * scale,
    (sx * s + sy * c) * scale,
    sz * scale,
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

  let rotation = Matrix3.multiply(
    Matrix3.fromRotationY(-Math.atan(survey.grade / 100)),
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
    surveyFrame(survey, point),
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
  // 信号灯箱体灯孔底板实测位于 y = -0.345 m，灯芯置于 -0.358 m 确保贴合外露且位于遮阳罩内
  const faceY = -0.358 * scale
  const lensOffsetsZ = [0.5, 0, -0.5] // 上红、中黄、下绿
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

/** 结构指纹：卷帘门开合度与信号灯亮灯状态均走轻量热更新，不销毁重建实例 */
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
  return JSON.stringify(device)
}

export class StudioDeviceRenderer {
  private readonly viewer: Viewer
  private readonly entries = new Map<string, MountedDeviceEntry>()
  private readonly fanAngles = new Map<string, number>()
  private stopAnimation: (() => void) | null = null
  private lastTick = performance.now()
  private disposed = false

  constructor(viewer: Viewer) {
    this.viewer = viewer
    this.startAnimationLoop()
  }

  /**
   * 增量同步设备列表到 3D 场景（只更新发生变化的设备，卷帘门开合度走平滑动画）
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
        // 仅更新卷帘门目标开合度，驱动平滑电动升降动画
        if (existing.shutterHandle) {
          existing.device = device
          existing.shutterHandle.setTargetRatio(resolveShutterOpenRatio(device))
        }
        // 仅更新交通信号灯亮灯状态，无需重载 GLB
        if (existing.signalHandle) {
          existing.device = device
          existing.signalHandle.setState(device.params?.signalState ?? 'green')
        }
        continue
      }

      if (existing) {
        this.unmountEntry(device.id)
      }
      this.mountDevice(survey, device, sig)
    }

    // 清理已删除或隐藏的设备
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

  /** 挂载单台设备：同时装配辅助 LED 屏、程序化几何体（灯具/卷帘门/信号灯芯）与异步 GLB 模型 */
  private mountDevice(survey: TunnelSurvey, device: TunnelDeviceItem, signature: string): void {
    const spec = DEVICE_CATALOG[device.kind]
    const pickId = `${STUDIO_DEVICE_PICK_PREFIX}${device.id}`
    const modelMatrix = buildDeviceModelMatrix(survey, device)
    const shader = equipmentShader()
    const screens: ReturnType<typeof ledPlane>[] = []

    // 车道指示器：双面 LED 指示灯牌
    if (device.kind === 'lane_indicator') {
      const state: LaneIndicatorState = device.params?.laneState ?? 'open'
      const frontImage = renderLaneIndicatorTexture(state)
      const backImage = renderLaneIndicatorTexture(state === 'open' ? 'closed' : 'open')
      screens.push(ledPlane(this.viewer, modelMatrix, -0.17, 5.85, 0.8, 0.84, frontImage, false, pickId))
      screens.push(ledPlane(this.viewer, modelMatrix, 0.17, 5.85, 0.8, 0.84, backImage, true, pickId))
    }

    // 情报板：正面动态 LED 文字屏
    if (device.kind === 'vms') {
      const text = device.params?.vmsText ?? '隧道畅通 请开灯减速行驶'
      const color = device.params?.vmsColor ?? '#ffb703'
      const image = renderVmsCanvasTexture(text, color)
      screens.push(ledPlane(this.viewer, modelMatrix, -0.201, 5.85, 6.6, 0.88, image, false, pickId, true))
    }

    const primitives: Primitive[] = []
    let shutterHandle: FireShutterHandle | null = null
    let signalHandle: TrafficSignalLensHandle | null = null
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
    }

    const entry: MountedDeviceEntry = {
      signature,
      device,
      model: null,
      primitives,
      shutterHandle,
      signalHandle,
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

    void Model.fromGltfAsync({
      url,
      modelMatrix,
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

  /** 兼容旧版 GLB 卷帘门节点缩放（当前新卷帘门已改由 studioFireShutter.ts 独立驱动动画） */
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

  /** 卸载并销毁指定设备的所有 3D 资源（GLB 模型、程序化 Primitive 与 LED 贴图平面） */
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
    }
  }

  /** 启动 Cesium 帧更新循环：驱动防火卷帘门平滑升降与射流风机叶轮旋转动画 */
  private startAnimationLoop(): void {
    this.stopAnimation = this.viewer.scene.preUpdate.addEventListener(() => {
      if (this.disposed || this.viewer.isDestroyed()) return
      const now = performance.now()
      const delta = Math.min((now - this.lastTick) / 1000, 0.1)
      this.lastTick = now

      let needsRender = false
      for (const [id, entry] of this.entries) {
        // 防火卷帘门平滑电动升降动画
        if (entry.shutterHandle && entry.shutterHandle.step(delta)) {
          needsRender = true
        }

        const { device, model } = entry
        if (!model || !model.ready) continue

        // 射流风机叶轮旋转动画
        if (device.kind === 'jet_fan' && device.params?.enabled !== false) {
          const rotor = model.getNode('fan_01_obj_00')
          if (rotor) {
            const angle = (this.fanAngles.get(id) ?? 0) + delta * 10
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
