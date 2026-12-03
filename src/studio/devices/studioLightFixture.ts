// @env browser
/**
 * 高保真隧道 LED 照明灯具 3D 建模与光学表现模块（独立模块，供 studioDeviceRenderer 调用）
 *
 * 相比简单方块升级为真实工程级工业 LED 隧道灯具：
 * 1. 拱腰自适应倾角：左侧/右侧拱腰自动朝向车道倾斜 ±20°，拱顶居中时保持水平；
 * 2. 精细多部件壳体：压铸铝主壳体 + 5 道散热鳍片 + 双侧压铸端盖 + 防眩遮光檐 + 双不锈钢圆柱吊杆与法兰盘；
 * 3. LED 光学透镜面板：GLSL 着色器绘制灯珠微网格与中心柔光衰减，亮度与色温实时响应面板参数；
 * 4. 柔和向下光晕光锥：半透明径向渐隐光雾，随光照强度（lightIntensity）与照射范围（lightRange）实时缩放。
 */
import {
  BoundingSphere,
  BoxGeometry,
  Cartesian3,
  Color,
  ColorGeometryInstanceAttribute,
  ComponentDatatype,
  CylinderGeometry,
  Geometry,
  GeometryAttribute,
  GeometryAttributes,
  GeometryInstance,
  GeometryPipeline,
  Material,
  MaterialAppearance,
  Matrix3,
  Matrix4,
  PerInstanceColorAppearance,
  Primitive,
  PrimitiveType,
} from 'cesium'
import type { TunnelDeviceItem } from './deviceSchema'

export interface LightColorPreset {
  key: 'cool_white' | 'neutral_white' | 'warm_white' | 'emergency_amber'
  label: string
  color: string
}

export const LIGHT_COLOR_PRESETS: readonly LightColorPreset[] = [
  { key: 'cool_white', label: '冷白 6000K', color: '#e6f4ff' },
  { key: 'neutral_white', label: '中性白 4500K', color: '#f3f7ea' },
  { key: 'warm_white', label: '暖白 3000K', color: '#ffe6b3' },
  { key: 'emergency_amber', label: '应急暖黄 2200K', color: '#ffb84d' },
] as const

/** 解析灯具当前有效光学参数 */
export function resolveLightOpticalParams(device: TunnelDeviceItem): {
  isBasic: boolean
  enabled: boolean
  intensity: number
  range: number
  beamAngle: number
  colorCss: string
} {
  const isBasic = device.kind === 'basic_light'
  const enabled = device.params?.enabled !== false
  const rawIntensity = device.params?.lightIntensity ?? (isBasic ? 1.0 : 1.35)
  const intensity = enabled ? Math.max(0, Math.min(2, rawIntensity)) : 0
  const range = Math.max(4, Math.min(30, device.params?.lightRange ?? (isBasic ? 10 : 14)))
  const beamAngle = Math.max(45, Math.min(150, device.params?.lightBeamAngle ?? (isBasic ? 110 : 120)))
  const colorCss = device.params?.lightColor || (isBasic ? '#f0f7ec' : '#ffe8b8')
  return { isBasic, enabled, intensity, range, beamAngle, colorCss }
}

/**
 * 为隧道灯具生成完整的 3D Primitives 集合：
 * - [0] 带法线明暗的压铸铝灯体 + 散热鳍片 + 防眩遮光檐 + 双圆柱吊杆
 * - [1] GLSL 自发光 LED 透镜扩散面板
 * - [2] 柔和向下光晕光锥（仅开启且亮度 > 0 时生成）
 */
export function buildTunnelLightPrimitives(
  baseModelMatrix: Matrix4,
  device: TunnelDeviceItem,
  pickId: string,
): Primitive[] {
  const { isBasic, intensity, range, beamAngle, colorCss } = resolveLightOpticalParams(device)
  const scale = device.scale || 1

  // 拱腰自适应倾角：左侧拱腰（y < -1.5）向右下方倾斜，右侧拱腰（y > 1.5）向左下方倾斜
  const tiltDeg = device.lateralOffset < -1.5 ? -20 : device.lateralOffset > 1.5 ? 20 : 0
  const tiltMatrix = Matrix4.fromRotationTranslation(Matrix3.fromRotationX((tiltDeg * Math.PI) / 180))
  const lampMatrix = Matrix4.multiply(baseModelMatrix, tiltMatrix, new Matrix4())

  const len = (isBasic ? 1.55 : 1.75) * scale
  const width = (isBasic ? 0.36 : 0.44) * scale
  const bodyH = (isBasic ? 0.11 : 0.13) * scale

  // ── 1. 精细压铸铝灯壳、散热鳍片、端盖、防眩檐与双圆柱吊杆 ──────────────────
  const metalInstances: GeometryInstance[] = []

  const addBoxPart = (
    matrix: Matrix4,
    tx: number,
    ty: number,
    tz: number,
    dx: number,
    dy: number,
    dz: number,
    cssColor: string,
  ) => {
    const m = Matrix4.multiply(matrix, Matrix4.fromTranslation(new Cartesian3(tx, ty, tz)), new Matrix4())
    metalInstances.push(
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

  const addCylinderPart = (
    matrix: Matrix4,
    tx: number,
    ty: number,
    tz: number,
    length: number,
    radius: number,
    cssColor: string,
  ) => {
    const m = Matrix4.multiply(matrix, Matrix4.fromTranslation(new Cartesian3(tx, ty, tz)), new Matrix4())
    metalInstances.push(
      new GeometryInstance({
        id: pickId,
        geometry: new CylinderGeometry({
          length,
          topRadius: radius,
          bottomRadius: radius,
          slices: 12,
          vertexFormat: PerInstanceColorAppearance.VERTEX_FORMAT,
        }),
        modelMatrix: m,
        attributes: {
          color: ColorGeometryInstanceAttribute.fromColor(Color.fromCssColorString(cssColor)),
        },
      }),
    )
  }

  // 主灯体压铸铝壳（深枪灰）
  addBoxPart(lampMatrix, 0, 0, bodyH * 0.55, len * 0.94, width * 0.92, bodyH, '#36414a')
  // 顶部背板加强筋
  addBoxPart(lampMatrix, 0, 0, bodyH * 1.12, len * 0.88, width * 0.68, 0.03 * scale, '#47545f')

  // 顶部 5 道压铸散热鳍片
  for (let i = -2; i <= 2; i++) {
    addBoxPart(
      lampMatrix,
      0,
      i * (width * 0.14),
      bodyH * 1.24,
      len * 0.84,
      0.016 * scale,
      0.045 * scale,
      '#586773',
    )
  }

  // 两端压铸端盖（略宽于主壳形成工业卡扣层次）
  for (const sx of [-1, 1]) {
    addBoxPart(lampMatrix, sx * (len * 0.485), 0, bodyH * 0.46, 0.065 * scale, width, bodyH * 1.15, '#2b343c')
  }

  // 两侧防眩遮光檐（向下延伸保护驾驶员视线）
  for (const sy of [-1, 1]) {
    addBoxPart(lampMatrix, 0, sy * (width * 0.48), -0.015 * scale, len * 0.96, 0.025 * scale, 0.075 * scale, '#2b343c')
  }

  // 两端对称不锈钢圆柱吊杆 + 顶部安装法兰盘（沿未倾斜的竖直方向向上连接拱壁）
  const rodLen = (isBasic ? 0.34 : 0.28) * scale
  for (const sx of [-1, 1]) {
    const rx = sx * (len * 0.34)
    addCylinderPart(baseModelMatrix, rx, 0, bodyH + rodLen * 0.5, rodLen, 0.022 * scale, '#8e9ba6')
    addCylinderPart(baseModelMatrix, rx, 0, bodyH + rodLen, 0.028 * scale, 0.068 * scale, '#6f7c86')
  }

  const bodyPrimitive = new Primitive({
    geometryInstances: metalInstances,
    appearance: new PerInstanceColorAppearance({ flat: false, translucent: false, closed: true }),
    asynchronous: false,
  })

  // ── 2. GLSL 自发光 LED 光学扩散面 ────────────────────────────────────────────
  const ledHalfX = len * 0.45
  const ledHalfY = width * 0.42
  const ledZ = -0.008 * scale
  const ledCorners = [
    new Cartesian3(-ledHalfX, -ledHalfY, ledZ),
    new Cartesian3(ledHalfX, -ledHalfY, ledZ),
    new Cartesian3(ledHalfX, ledHalfY, ledZ),
    new Cartesian3(-ledHalfX, ledHalfY, ledZ),
  ].map(p => Matrix4.multiplyByPoint(lampMatrix, p, new Cartesian3()))

  const ledAttrs = new GeometryAttributes()
  ledAttrs.position = new GeometryAttribute({
    componentDatatype: ComponentDatatype.DOUBLE,
    componentsPerAttribute: 3,
    values: new Float64Array(ledCorners.flatMap(p => [p.x, p.y, p.z])),
  })
  ledAttrs.st = new GeometryAttribute({
    componentDatatype: ComponentDatatype.FLOAT,
    componentsPerAttribute: 2,
    values: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]),
  })
  const ledGeometry = GeometryPipeline.computeNormal(
    new Geometry({
      attributes: ledAttrs,
      indices: new Uint16Array([0, 2, 1, 0, 3, 2]),
      primitiveType: PrimitiveType.TRIANGLES,
      boundingSphere: BoundingSphere.fromVertices(ledCorners.flatMap(p => [p.x, p.y, p.z])),
    }),
  )

  const ledColor = Color.fromCssColorString(colorCss)
  const ledMaterial = new Material({
    fabric: {
      type: 'StudioLedDiffuser',
      uniforms: {
        u_color: ledColor,
        u_intensity: intensity,
      },
      source: `czm_material czm_getMaterial(czm_materialInput materialInput) {
        czm_material m = czm_getDefaultMaterial(materialInput);
        vec2 st = materialInput.st;
        // 细腻的 LED 透镜灯珠矩阵纹理
        vec2 cell = abs(fract(vec2(st.s * 14.0, st.t * 4.0)) - 0.5);
        float diode = 1.0 - smoothstep(0.18, 0.36, length(cell));
        // 边缘边框柔和衰减
        float edgeX = smoothstep(0.0, 0.08, st.s) * smoothstep(1.0, 0.92, st.s);
        float edgeY = smoothstep(0.0, 0.14, st.t) * smoothstep(1.0, 0.86, st.t);
        float panelMask = edgeX * edgeY;
        float glow = u_intensity * (0.72 + 0.35 * diode) * panelMask;
        vec3 offColor = vec3(0.16, 0.20, 0.23);
        m.diffuse = mix(offColor, u_color.rgb * 0.45, clamp(u_intensity, 0.0, 1.0));
        m.emission = u_color.rgb * glow * 1.45;
        m.alpha = 1.0;
        return m;
      }`,
    },
    translucent: false,
  })

  const ledPrimitive = new Primitive({
    asynchronous: false,
    compressVertices: false,
    geometryInstances: new GeometryInstance({ id: pickId, geometry: ledGeometry }),
    appearance: new MaterialAppearance({
      material: ledMaterial,
      materialSupport: MaterialAppearance.MaterialSupport.TEXTURED,
      faceForward: true,
      closed: false,
    }),
  })

  const primitives: Primitive[] = [bodyPrimitive, ledPrimitive]

  // ── 3. 宽角立体柔光光锥（24 边椭圆截锥体 + 菲涅尔边缘羽化，消除十字切片硬边与窄角感） ──
  if (intensity > 0.04) {
    const coneDepth = Math.min(4.6, Math.max(1.8, range * 0.28)) * scale
    const halfAngleRad = ((beamAngle * 0.5) * Math.PI) / 180
    const spread = Math.tan(halfAngleRad)
    const topHalfX = ledHalfX * 0.92
    const topHalfY = ledHalfY * 0.95
    const botHalfX = topHalfX + coneDepth * spread * 0.92
    const botHalfY = topHalfY + coneDepth * spread

    const segments = 24
    const posArr: number[] = []
    const uvArr: number[] = []
    const idxArr: number[] = []

    for (let i = 0; i <= segments; i++) {
      const u = i / segments
      const theta = u * Math.PI * 2
      const cosT = Math.cos(theta)
      const sinT = Math.sin(theta)
      const topPt = Matrix4.multiplyByPoint(
        lampMatrix,
        new Cartesian3(topHalfX * cosT, topHalfY * sinT, ledZ - 0.015),
        new Cartesian3(),
      )
      const botPt = Matrix4.multiplyByPoint(
        lampMatrix,
        new Cartesian3(botHalfX * cosT, botHalfY * sinT, ledZ - coneDepth),
        new Cartesian3(),
      )
      posArr.push(topPt.x, topPt.y, topPt.z, botPt.x, botPt.y, botPt.z)
      uvArr.push(u, 0, u, 1)

      if (i < segments) {
        const a = i * 2
        idxArr.push(a, a + 1, a + 2, a + 2, a + 1, a + 3)
      }
    }

    const coneAttrs = new GeometryAttributes()
    coneAttrs.position = new GeometryAttribute({
      componentDatatype: ComponentDatatype.DOUBLE,
      componentsPerAttribute: 3,
      values: new Float64Array(posArr),
    })
    coneAttrs.st = new GeometryAttribute({
      componentDatatype: ComponentDatatype.FLOAT,
      componentsPerAttribute: 2,
      values: new Float32Array(uvArr),
    })
    const coneGeometry = GeometryPipeline.computeNormal(
      new Geometry({
        attributes: coneAttrs,
        indices: new Uint16Array(idxArr),
        primitiveType: PrimitiveType.TRIANGLES,
        boundingSphere: BoundingSphere.fromVertices(posArr),
      }),
    )

    const coneMaterial = new Material({
      fabric: {
        type: 'StudioWideLightCone',
        uniforms: {
          u_color: ledColor,
          u_intensity: intensity,
        },
        source: `czm_material czm_getMaterial(czm_materialInput materialInput) {
          czm_material m = czm_getDefaultMaterial(materialInput);
          float t = materialInput.st.t;
          // 沿光束向下平滑衰减
          float verticalFade = pow(max(0.0, 1.0 - t), 1.9);
          // 按视线与光锥法线夹角做柔和菲涅尔羽化，边缘自然消散无硬轮廓
          vec3 n = normalize(materialInput.normalEC);
          vec3 v = normalize(materialInput.positionToEyeEC);
          float edgeSoft = pow(abs(dot(n, v)), 1.35);
          float alpha = clamp(verticalFade * edgeSoft * 0.24 * u_intensity, 0.0, 0.36);
          m.diffuse = vec3(0.0);
          m.emission = u_color.rgb * (0.9 + 0.35 * u_intensity);
          m.alpha = alpha;
          return m;
        }`,
      },
      translucent: true,
    })

    primitives.push(
      new Primitive({
        asynchronous: false,
        compressVertices: false,
        allowPicking: false,
        geometryInstances: new GeometryInstance({ geometry: coneGeometry }),
        appearance: new MaterialAppearance({
          material: coneMaterial,
          materialSupport: MaterialAppearance.MaterialSupport.TEXTURED,
          translucent: true,
          faceForward: true,
          closed: false,
        }),
      }),
    )
  }

  return primitives
}
