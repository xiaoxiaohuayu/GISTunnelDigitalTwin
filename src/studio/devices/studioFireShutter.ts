// @env browser
/**
 * 高保真隧道防火卷帘门 / 人行防火门 3D 建模与平滑升降动画模块（独立模块）
 *
 * 相比旧版弯曲波纹管 GLB，采用标准工程级钢制防火卷帘门结构：
 * 1. 顶部工业卷轴箱（Hood）+ 侧面电机传动盒；
 * 2. 两侧加厚 U 型钢制导轨（含底板锚座）+ 侧壁防火红白控制按钮盒；
 * 3. GLSL 金属横向帘片（动态 u_slatRows 保证升降时帘片等距卷出不拉伸）+ 底部黄黑防撞警示底梁；
 * 4. 支持 0%（全关）~ 100%（全开）任意开合度的 60fps 平滑电动升降动画（无需逐帧重建几何）。
 */
import {
  BoundingSphere,
  BoxGeometry,
  Cartesian3,
  Color,
  ColorGeometryInstanceAttribute,
  ComponentDatatype,
  Geometry,
  GeometryAttribute,
  GeometryAttributes,
  GeometryInstance,
  GeometryPipeline,
  Material,
  MaterialAppearance,
  Matrix4,
  PerInstanceColorAppearance,
  Primitive,
  PrimitiveType,
} from 'cesium'
import type { TunnelDeviceItem } from './deviceSchema'

export const SHUTTER_OPEN_PRESETS = [
  { label: '全关 0%', value: 0 },
  { label: '30%', value: 30 },
  { label: '50%', value: 50 },
  { label: '全开 100%', value: 100 },
] as const

/** 防火卷帘门平滑升降动画控制器 */
export interface FireShutterHandle {
  primitives: Primitive[]
  /** 设置目标开合度（0 ~ 100），由动画循环平滑插值过去 */
  setTargetRatio: (nextRatio: number) => void
  /** 每帧推进动画，返回 true 表示本帧有位置变动需要重绘 */
  step: (deltaSeconds: number) => boolean
}

/** 解析当前防火门/卷帘门开合度（0=全关，100=全开），兼容旧版 shutterOpen 布尔字段 */
export function resolveShutterOpenRatio(device: TunnelDeviceItem): number {
  if (typeof device.params?.shutterOpenRatio === 'number' && Number.isFinite(device.params.shutterOpenRatio)) {
    return Math.max(0, Math.min(100, Math.round(device.params.shutterOpenRatio)))
  }
  if (device.params?.shutterOpen === false) return 0
  return 100
}

/**
 * 构建工业级防火卷帘门 3D Primitives 与 60fps 平滑升降控制器：
 * - framePrimitive（静态）：钢制门框、卷轴箱、电机箱、双侧 U 型导轨、消防控制盒
 * - bottomBarPrimitive（动态平移）：底部黄黑防撞警示底梁
 * - curtainPrimitive（动态缩放 + 动态 u_slatRows）：从顶部卷轴箱逐片卷出的钢制横向帘片
 */
export function createFireShutterHandle(
  modelMatrix: Matrix4,
  device: TunnelDeviceItem,
  pickId: string,
): FireShutterHandle {
  const isVehicle = device.kind === 'vehicle_shutter'
  const scale = device.scale || 1
  let currentRatio = resolveShutterOpenRatio(device)
  let targetRatio = currentRatio

  // 门洞净尺寸（X 沿隧道纵向为门宽，Y 为门厚方向，Z 为门高）
  const clearWidth = (isVehicle ? 4.6 : 2.2) * scale
  const clearHeight = (isVehicle ? 4.8 : 2.6) * scale
  const railW = (isVehicle ? 0.18 : 0.14) * scale
  const railD = (isVehicle ? 0.24 : 0.18) * scale
  const hoodH = (isVehicle ? 0.56 : 0.42) * scale
  const hoodD = (isVehicle ? 0.46 : 0.34) * scale
  const baseZ = 0.2 * scale
  const bottomBarH = (isVehicle ? 0.14 : 0.11) * scale
  const minDrop = bottomBarH
  const slatTop = baseZ + clearHeight

  // ── 1. 静态门框、导轨、卷轴箱、电机箱与消防控制盒 ──────────────────────────
  const frameInstances: GeometryInstance[] = []
  const addFrameBox = (
    tx: number,
    ty: number,
    tz: number,
    dx: number,
    dy: number,
    dz: number,
    cssColor: string,
  ) => {
    const m = Matrix4.multiply(modelMatrix, Matrix4.fromTranslation(new Cartesian3(tx, ty, tz)), new Matrix4())
    frameInstances.push(
      new GeometryInstance({
        id: pickId,
        geometry: BoxGeometry.fromDimensions({
          dimensions: new Cartesian3(dx, dy, dz),
          vertexFormat: PerInstanceColorAppearance.VERTEX_FORMAT,
        }),
        modelMatrix: m,
        attributes: {
          color: ColorGeometryInstanceAttribute.fromColor(Color.fromCssColorString(cssColor)),
        },
      }),
    )
  }

  const railCenterX = clearWidth * 0.5 + railW * 0.5
  for (const sx of [-1, 1]) {
    addFrameBox(sx * railCenterX, 0, baseZ + clearHeight * 0.5, railW, railD, clearHeight, '#4b5762')
    for (const sy of [-1, 1]) {
      addFrameBox(
        sx * (clearWidth * 0.5 + railW * 0.15),
        sy * (railD * 0.38),
        baseZ + clearHeight * 0.5,
        railW * 0.45,
        railD * 0.24,
        clearHeight,
        '#64727f',
      )
    }
    addFrameBox(sx * railCenterX, 0, baseZ + 0.03 * scale, railW * 1.45, railD * 1.35, 0.06 * scale, '#323c44')
  }

  const hoodW = clearWidth + railW * 2.2
  const hoodCenterZ = baseZ + clearHeight + hoodH * 0.5
  addFrameBox(0, 0, hoodCenterZ, hoodW, hoodD, hoodH, '#5b6874')
  addFrameBox(0, 0, baseZ + clearHeight + hoodH + 0.025 * scale, hoodW + 0.08 * scale, hoodD + 0.06 * scale, 0.05 * scale, '#73828f')
  addFrameBox(0, 0, baseZ + clearHeight + 0.03 * scale, hoodW, hoodD * 1.04, 0.06 * scale, '#3b4650')

  const motorW = (isVehicle ? 0.34 : 0.24) * scale
  addFrameBox(hoodW * 0.5 + motorW * 0.5, 0, hoodCenterZ, motorW, hoodD * 0.78, hoodH * 0.78, '#3c4854')

  const ctrlX = railCenterX + railW * 0.75
  const ctrlZ = baseZ + Math.min(1.45 * scale, clearHeight * 0.55)
  addFrameBox(ctrlX, 0, ctrlZ, 0.14 * scale, 0.18 * scale, 0.28 * scale, '#d93829')
  addFrameBox(ctrlX + 0.02 * scale, 0, ctrlZ + 0.04 * scale, 0.12 * scale, 0.14 * scale, 0.09 * scale, '#f0f4f8')

  const framePrimitive = new Primitive({
    geometryInstances: frameInstances,
    appearance: new PerInstanceColorAppearance({ flat: false, translucent: false, closed: true }),
    asynchronous: false,
  })

  // ── 2. 可动态平移的底部黄黑警示底梁（局部坐标以底梁底面 z=0 为基准） ─────────
  const barInstances: GeometryInstance[] = []
  const stripeCount = isVehicle ? 10 : 6
  const segW = clearWidth / stripeCount
  for (let i = 0; i < stripeCount; i++) {
    const sx = -clearWidth * 0.5 + segW * (i + 0.5)
    barInstances.push(
      new GeometryInstance({
        id: pickId,
        geometry: BoxGeometry.fromDimensions({
          dimensions: new Cartesian3(segW + 0.004, railD * 0.65, bottomBarH),
          vertexFormat: PerInstanceColorAppearance.VERTEX_FORMAT,
        }),
        modelMatrix: Matrix4.fromTranslation(new Cartesian3(sx, 0, bottomBarH * 0.5)),
        attributes: {
          color: ColorGeometryInstanceAttribute.fromColor(
            Color.fromCssColorString(i % 2 === 0 ? '#eab308' : '#1e262e'),
          ),
        },
      }),
    )
  }

  const bottomBarPrimitive = new Primitive({
    geometryInstances: barInstances,
    appearance: new PerInstanceColorAppearance({ flat: false, translucent: false, closed: true }),
    asynchronous: false,
  })

  // ── 3. 可动态卷出的钢制横向帘片（局部 z ∈ [-1, 0]，原点挂在卷轴箱出口） ───────
  const halfW = clearWidth * 0.5
  const halfThick = 0.032 * scale
  const localVerts = [
    // 正面
    new Cartesian3(-halfW, -halfThick, -1),
    new Cartesian3(halfW, -halfThick, -1),
    new Cartesian3(halfW, -halfThick, 0),
    new Cartesian3(-halfW, -halfThick, 0),
    // 背面
    new Cartesian3(halfW, halfThick, -1),
    new Cartesian3(-halfW, halfThick, -1),
    new Cartesian3(-halfW, halfThick, 0),
    new Cartesian3(halfW, halfThick, 0),
  ]
  const posArr = localVerts.flatMap(p => [p.x, p.y, p.z])
  const uvArr = [
    0, 0, 1, 0, 1, 1, 0, 1,
    0, 0, 1, 0, 1, 1, 0, 1,
  ]
  const idxArr = [0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7]

  const attrs = new GeometryAttributes()
  attrs.position = new GeometryAttribute({
    componentDatatype: ComponentDatatype.DOUBLE,
    componentsPerAttribute: 3,
    values: new Float64Array(posArr),
  })
  attrs.st = new GeometryAttribute({
    componentDatatype: ComponentDatatype.FLOAT,
    componentsPerAttribute: 2,
    values: new Float32Array(uvArr),
  })
  const curtainGeometry = GeometryPipeline.computeNormal(
    new Geometry({
      attributes: attrs,
      indices: new Uint16Array(idxArr),
      primitiveType: PrimitiveType.TRIANGLES,
      boundingSphere: BoundingSphere.fromVertices(posArr),
    }),
  )

  const curtainMaterial = new Material({
    fabric: {
      type: 'StudioAnimatedFireShutterCurtain',
      uniforms: {
        u_baseColor: Color.fromCssColorString('#94a3b2'),
        u_slatRows: 12.0,
      },
      source: `czm_material czm_getMaterial(czm_materialInput materialInput) {
        czm_material m = czm_getDefaultMaterial(materialInput);
        // st.t 从 0(底) 到 1(顶)，乘以动态 u_slatRows 使帘片随升降等距卷出而不被拉伸
        float f = fract(materialInput.st.t * u_slatRows);
        float groove = smoothstep(0.0, 0.14, f) * smoothstep(1.0, 0.86, f);
        float bevel = 0.82 + 0.24 * sin(f * 3.14159265);
        vec3 col = u_baseColor.rgb * bevel * mix(0.42, 1.0, groove);
        m.diffuse = col;
        m.specular = 0.28 * groove;
        m.shininess = 32.0;
        m.alpha = 1.0;
        return m;
      }`,
    },
    translucent: false,
  })

  const curtainPrimitive = new Primitive({
    asynchronous: false,
    compressVertices: false,
    geometryInstances: new GeometryInstance({ id: pickId, geometry: curtainGeometry }),
    appearance: new MaterialAppearance({
      material: curtainMaterial,
      materialSupport: MaterialAppearance.MaterialSupport.TEXTURED,
      faceForward: true,
      closed: false,
    }),
  })

  /** 将当前开合度同步到底梁位置与帘片卷出长度 */
  const applyRatio = (ratio: number) => {
    const clamped = Math.max(0, Math.min(100, ratio))
    const drop = minDrop + (clearHeight - minDrop) * (1 - clamped / 100)
    const bottomZ = slatTop - drop

    bottomBarPrimitive.modelMatrix = Matrix4.multiply(
      modelMatrix,
      Matrix4.fromTranslation(new Cartesian3(0, 0, bottomZ)),
      new Matrix4(),
    )

    const slatAreaH = Math.max(0, drop - bottomBarH)
    curtainPrimitive.show = slatAreaH > 0.015 * scale
    if (curtainPrimitive.show) {
      const topTransform = Matrix4.multiply(
        modelMatrix,
        Matrix4.fromTranslation(new Cartesian3(0, 0, slatTop)),
        new Matrix4(),
      )
      curtainPrimitive.modelMatrix = Matrix4.multiplyByScale(
        topTransform,
        new Cartesian3(1, 1, slatAreaH),
        new Matrix4(),
      )
      curtainMaterial.uniforms.u_slatRows = Math.max(0.5, slatAreaH / (0.11 * scale))
    }
  }

  applyRatio(currentRatio)

  // 电动防火卷帘门标准升降速率：约 45% / 秒（全开到全关约 2.2 秒，清晰平稳）
  const SPEED_PERCENT_PER_SEC = 45

  return {
    primitives: [framePrimitive, bottomBarPrimitive, curtainPrimitive],
    setTargetRatio(nextRatio: number) {
      targetRatio = Math.max(0, Math.min(100, nextRatio))
    },
    step(deltaSeconds: number): boolean {
      const diff = targetRatio - currentRatio
      if (Math.abs(diff) < 0.08) {
        if (currentRatio !== targetRatio) {
          currentRatio = targetRatio
          applyRatio(currentRatio)
          return true
        }
        return false
      }
      const stepAmount = Math.sign(diff) * Math.min(Math.abs(diff), deltaSeconds * SPEED_PERCENT_PER_SEC)
      currentRatio += stepAmount
      applyRatio(currentRatio)
      return true
    },
  }
}
