// @env browser
/**
 * 隧道洞口自适应局部地形裁剪、工程级格构护坡补壁与路基衔接模块
 *
 * 工程精细化设计要点：
 * 1. 自适应裁剪边界：基于高密度 sampleTerrainMostDetailed 真实地形剖面，仅对高于路面的贴山段执行
 *    ClippingPolygon 裁剪；洞外已低于路面的下坡草地 100% 保留原生卫星地形，彻底杜绝洞前大黑洞；
 * 2. 360° 零黑缝封底与路堤护坡：裁剪区前沿与侧边裙墙向下扎入真实地表下方 8m，洞外填方引道自动生成
 *    混凝土路肩与放坡路堤护坡扎进山坡，消除悬空感；
 * 3. 工程级边坡与挡墙细节：仰坡与侧坡精确贴合实测地表高程（并做外缘下压无痕收边），贴山区高速标准
 *    「混凝土菱形格构梁 + 深林植草护坡」材质；两侧配三维实体放坡挡土翼墙、压顶帽梁、泄水孔、
 *    中隔墙及门顶截水沟；广场采用细腻切缝拉毛混凝土铺装。
 */
import {
  BoundingSphere,
  Cartesian3,
  Cartographic,
  ClippingPolygon,
  ComponentDatatype,
  Geometry,
  GeometryAttribute,
  GeometryAttributes,
  GeometryInstance,
  GeometryPipeline,
  Material,
  MaterialAppearance,
  Matrix4,
  Primitive,
  PrimitiveType,
  sampleTerrainMostDetailed,
} from 'cesium'
import type { Viewer } from 'cesium'
import type { TunnelSurvey } from '../../types/tunnel'
import { studioPortalNameLateral } from './studioPortalGeometry'

export interface PortalExcavationBox {
  /** 洞口局部坐标系（+X 指向洞内，-X 指向洞外引道，Y 横向，Z 竖向） */
  frame: Matrix4
  /** 逆矩阵（世界坐标 -> 洞口局部坐标） */
  inverseFrame: Matrix4
  /** 局部裁剪范围（米） */
  xFront: number
  xBack: number
  yMin: number
  yMax: number
}

export interface StudioPortalExcavationHandle {
  /** 洞口局部地形裁剪多边形（无地形或洞口完全悬空/深埋时为空） */
  clippingPolygons: ClippingPolygon[]
  /** 洞口局部开挖区边界信息（供相机防穿山守卫在开挖路堑内放行） */
  excavationBox: PortalExcavationBox | null
  setVisible: (visible: boolean) => void
  dispose: () => void
}

interface BoreSpan {
  centerY: number
  halfWidth: number
  crownHeight: number
}

/**
 * 材质 1：山区高速标准「混凝土菱形格构梁 + 植草护坡 + 深林边缘融合」程序化材质
 * - st.s：沿坡面横向距离（米）
 * - st.t：沿坡面斜向距离（米，从坡脚 0 向上递增；大于 900 表示外缘自然融合裙边）
 */
function createLatticeSlopeMaterial(): Material {
  return new Material({
    fabric: {
      type: 'StudioPortalLatticeSlopeV2',
      source: `
        float hash21(vec2 p) {
          p = fract(p * vec2(123.34, 456.21));
          p += dot(p, p + 45.32);
          return fract(p.x * p.y);
        }
        float noise2(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          float a = hash21(i);
          float b = hash21(i + vec2(1.0, 0.0));
          float c = hash21(i + vec2(0.0, 1.0));
          float d = hash21(i + vec2(1.0, 1.0));
          return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
        }
        float fbm(vec2 p) {
          float v = 0.0;
          float a = 0.5;
          for (int i = 0; i < 4; i++) {
            v += a * noise2(p);
            p *= 2.04;
            a *= 0.5;
          }
          return v;
        }
        czm_material czm_getMaterial(czm_materialInput materialInput) {
          czm_material m = czm_getDefaultMaterial(materialInput);
          vec2 st = materialInput.st;
          // 编码约定：st.t >= 0 表示米制坡长；用 fract 外的权重控制外缘淡出格构梁
          float blendEdge = smoothstep(0.0, 1.0, clamp((st.t - 100.0) / 100.0, 0.0, 1.0));
          float slopeMeters = st.t >= 100.0 ? (st.t - 100.0) : st.t;
          vec2 worldP = vec2(st.s, slopeMeters);

          float nMacro = fbm(worldP * 0.16);
          float nMid = fbm(worldP * 0.55);
          float nFine = noise2(worldP * 2.8);

          // 色彩严格对齐都江堰卫星山地深墨绿—苔藓暗绿—岩土褐，彻底告别亮黄塑料感
          vec3 forestDeep = vec3(0.085, 0.145, 0.072);
          vec3 forestMid = vec3(0.135, 0.215, 0.102);
          vec3 soilDark = vec3(0.185, 0.175, 0.135);
          vec3 rockGrey = vec3(0.24, 0.245, 0.23);

          vec3 grass = mix(forestDeep, forestMid, nMacro * 0.72 + nFine * 0.28);
          vec3 naturalSlope = mix(soilDark, grass, smoothstep(0.18, 0.72, nMid + 0.18));
          naturalSlope = mix(naturalSlope, rockGrey, smoothstep(0.72, 0.92, nMacro) * 0.45);
          naturalSlope *= (0.84 + 0.30 * nFine);

          // 3.4m 间距菱形混凝土格构护坡梁（工程护坡核心精细感来源）
          vec2 diag = vec2(worldP.x + worldP.y * 1.15, worldP.x - worldP.y * 1.15) / 3.4;
          vec2 dCell = abs(fract(diag) - 0.5);
          float distToBeam = min(dCell.x, dCell.y);
          float beamMask = 1.0 - smoothstep(0.042, 0.068, distToBeam);
          float beamShadow = (1.0 - smoothstep(0.062, 0.115, distToBeam)) * (1.0 - beamMask);

          // 坡顶外缘逐渐隐藏格构梁，自然融进真实卫星林地山体
          float latticeZone = (1.0 - blendEdge) * smoothstep(0.0, 0.8, slopeMeters) * (1.0 - smoothstep(10.5, 14.5, slopeMeters));
          float activeBeam = beamMask * latticeZone;
          float activeShadow = beamShadow * latticeZone;

          // 混凝土格构肋梁颜色（带微颗粒与风化色差）
          vec3 beamColor = mix(vec3(0.37, 0.39, 0.39), vec3(0.45, 0.47, 0.46), nFine * 0.65 + nMid * 0.35);
          vec3 color = naturalSlope * (1.0 - 0.32 * activeShadow);
          color = mix(color, beamColor, activeBeam);

          // 坡脚轻微暗角增强立体接触感
          float footAo = mix(0.76, 1.0, smoothstep(0.0, 1.4, slopeMeters));
          m.diffuse = color * footAo;
          m.specular = mix(0.015, 0.04, activeBeam);
          m.shininess = 0.08;
          m.alpha = 1.0;
          return m;
        }
      `,
    },
    translucent: false,
  })
}

/**
 * 材质 2：精细拉毛水泥混凝土洞口广场与路肩铺装（含 4.5m 切缝与细腻颗粒，彻底告别大像素方砖）
 */
function createApronConcreteMaterial(): Material {
  return new Material({
    fabric: {
      type: 'StudioPortalApronConcreteV2',
      source: `
        float hashA(vec2 p) {
          p = fract(p * vec2(127.1, 311.7));
          p += dot(p, p + 34.5);
          return fract(p.x * p.y);
        }
        float noiseA(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(hashA(i), hashA(i + vec2(1.0, 0.0)), f.x),
            mix(hashA(i + vec2(0.0, 1.0)), hashA(i + vec2(1.0, 1.0)), f.x),
            f.y
          );
        }
        czm_material czm_getMaterial(czm_materialInput materialInput) {
          czm_material m = czm_getDefaultMaterial(materialInput);
          vec2 p = materialInput.st;

          // 细腻水泥颗粒 + 轻微大尺度湿渍色差
          float grain = noiseA(p * 6.5) * 0.55 + noiseA(p * 19.0) * 0.45;
          float blotch = noiseA(p * 0.35);

          // 4.5m x 4.5m 标准水泥混凝土伸缩切缝
          vec2 slab = abs(fract(p / 4.5) - 0.5);
          float joint = 1.0 - smoothstep(0.008, 0.018, min(slab.x, slab.y));
          float slabShade = hashA(floor(p / 4.5)) * 0.035;

          vec3 base = vec3(0.36, 0.375, 0.385) + slabShade;
          base *= (0.90 + 0.14 * grain) * (0.94 + 0.08 * blotch);
          base = mix(base, vec3(0.20, 0.21, 0.22), joint * 0.55);

          m.diffuse = base;
          m.specular = 0.035;
          m.shininess = 0.12;
          m.alpha = 1.0;
          return m;
        }
      `,
    },
    translucent: false,
  })
}

/**
 * 材质 3：工程清水混凝土挡土翼墙、中隔墙与压顶帽梁材质
 * 包含：钢模板分缝、对拉螺栓点位、泄水孔阵列与底部雨水环境光遮蔽
 */
function createConcreteWallMaterial(): Material {
  return new Material({
    fabric: {
      type: 'StudioPortalConcreteWallV2',
      source: `
        float hashW(vec2 p) {
          p = fract(p * vec2(127.1, 311.7));
          p += dot(p, p + 41.3);
          return fract(p.x * p.y);
        }
        float noiseW(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(hashW(i), hashW(i + vec2(1.0, 0.0)), f.x),
            mix(hashW(i + vec2(0.0, 1.0)), hashW(i + vec2(1.0, 1.0)), f.x),
            f.y
          );
        }
        czm_material czm_getMaterial(czm_materialInput materialInput) {
          czm_material m = czm_getDefaultMaterial(materialInput);
          // st.s = 水平距离（米），st.t = 墙面高度（米）
          vec2 p = materialInput.st;
          float fine = noiseW(p * 4.5);
          float weather = noiseW(vec2(p.x * 0.9, p.y * 0.22));

          // 模板竖缝（2.4m）与横缝（1.5m）
          float vSeam = 1.0 - smoothstep(0.014, 0.032, abs(fract(p.x / 2.4) - 0.5));
          float hSeam = 1.0 - smoothstep(0.012, 0.028, abs(fract(p.y / 1.5) - 0.5));
          float seam = max(vSeam * 0.7, hSeam * 0.45);

          // 泄水孔（距墙脚 1.3m 与 3.6m，横向每 2.4m 一个）
          vec2 drainCell = vec2(fract(p.x / 2.4) - 0.5, p.y);
          float d1 = length(vec2(drainCell.x * 2.4, drainCell.y - 1.3));
          float d2 = length(vec2(drainCell.x * 2.4, drainCell.y - 3.6));
          float drainHole = 1.0 - smoothstep(0.055, 0.085, min(d1, d2));

          // 与 portal-structures.glb 混凝土门头协调一致的冷灰混凝土基准色
          vec3 concrete = vec3(0.47, 0.49, 0.505);
          concrete *= (0.91 + 0.12 * fine) * (0.92 + 0.12 * weather);
          concrete = mix(concrete, vec3(0.32, 0.34, 0.36), seam * 0.5);
          concrete = mix(concrete, vec3(0.12, 0.13, 0.14), drainHole * 0.85);

          // 墙脚潮湿浸润 AO + 顶部压顶阴影
          float footAo = mix(0.76, 1.0, smoothstep(0.0, 1.2, p.y));
          m.diffuse = concrete * footAo;
          m.specular = 0.04;
          m.shininess = 0.14;
          m.alpha = 1.0;
          return m;
        }
      `,
    },
    translucent: false,
  })
}

interface MeshBuilder {
  positions: number[]
  uvs: number[]
  indices: number[]
  addQuad: (
    p00: [number, number, number],
    p10: [number, number, number],
    p11: [number, number, number],
    p01: [number, number, number],
    uv00: [number, number],
    uv10: [number, number],
    uv11: [number, number],
    uv01: [number, number],
  ) => void
  addBox: (
    x0: number,
    x1: number,
    y0: number,
    y1: number,
    z0: number,
    z1: number,
  ) => void
}

function createMeshBuilder(): MeshBuilder {
  const positions: number[] = []
  const uvs: number[] = []
  const indices: number[] = []

  const addVertex = (p: [number, number, number], uv: [number, number]): number => {
    const idx = positions.length / 3
    positions.push(p[0], p[1], p[2])
    uvs.push(uv[0], uv[1])
    return idx
  }

  const addQuad: MeshBuilder['addQuad'] = (p00, p10, p11, p01, uv00, uv10, uv11, uv01) => {
    const a = addVertex(p00, uv00)
    const b = addVertex(p10, uv10)
    const c = addVertex(p11, uv11)
    const d = addVertex(p01, uv01)
    indices.push(a, b, c, a, c, d)
  }

  const addBox: MeshBuilder['addBox'] = (x0, x1, y0, y1, z0, z1) => {
    const dx = Math.abs(x1 - x0)
    const dy = Math.abs(y1 - y0)
    const dz = Math.abs(z1 - z0)
    // 前面 (-X)
    addQuad([x0, y0, z0], [x0, y1, z0], [x0, y1, z1], [x0, y0, z1], [0, 0], [dy, 0], [dy, dz], [0, dz])
    // 后面 (+X)
    addQuad([x1, y1, z0], [x1, y0, z0], [x1, y0, z1], [x1, y1, z1], [0, 0], [dy, 0], [dy, dz], [0, dz])
    // 顶面 (+Z)
    addQuad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], [0, 0], [dx, 0], [dx, dy], [0, dy])
    // 左侧 (-Y)
    addQuad([x1, y0, z0], [x0, y0, z0], [x0, y0, z1], [x1, y0, z1], [0, 0], [dx, 0], [dx, dz], [0, dz])
    // 右侧 (+Y)
    addQuad([x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1], [0, 0], [dx, 0], [dx, dz], [0, dz])
  }

  return { positions, uvs, indices, addQuad, addBox }
}

function buildPrimitiveFromMesh(
  mesh: MeshBuilder,
  modelMatrix: Matrix4,
  material: Material,
): Primitive | null {
  if (mesh.indices.length === 0) return null
  const attributes = new GeometryAttributes()
  attributes.position = new GeometryAttribute({
    componentDatatype: ComponentDatatype.DOUBLE,
    componentsPerAttribute: 3,
    values: new Float64Array(mesh.positions),
  })
  attributes.st = new GeometryAttribute({
    componentDatatype: ComponentDatatype.FLOAT,
    componentsPerAttribute: 2,
    values: new Float32Array(mesh.uvs),
  })
  const geometry = GeometryPipeline.computeNormal(
    new Geometry({
      attributes,
      indices: new Uint32Array(mesh.indices),
      primitiveType: PrimitiveType.TRIANGLES,
      boundingSphere: BoundingSphere.fromVertices(mesh.positions),
    }),
  )
  return new Primitive({
    asynchronous: false,
    compressVertices: false,
    geometryInstances: new GeometryInstance({ geometry, modelMatrix }),
    appearance: new MaterialAppearance({
      material,
      materialSupport: MaterialAppearance.MaterialSupport.TEXTURED,
      translucent: false,
      faceForward: true,
      closed: false,
    }),
  })
}

/** 计算某个横向坐标 y 处，隧道拱顶/洞门需要避让的最小仰坡底高 */
function clearanceHeightAtY(y: number, bores: readonly BoreSpan[], floorZ: number): number {
  let maxZ = floorZ
  for (const b of bores) {
    const dy = Math.abs(y - b.centerY)
    const outerHalf = b.halfWidth + 0.8
    if (dy <= outerHalf) {
      const ratio = Math.min(1, dy / outerHalf)
      const archZ = 2.6 + (b.crownHeight - 2.0) * Math.sqrt(Math.max(0, 1 - ratio * ratio))
      maxZ = Math.max(maxZ, archZ)
    }
  }
  return maxZ
}

/** 判断某横向坐标 y 是否落在引道行车净宽范围内 */
function isInsideRoadCorridor(y: number, bores: readonly BoreSpan[]): boolean {
  for (const b of bores) {
    if (Math.abs(y - b.centerY) <= b.halfWidth + 1.1) {
      return true
    }
  }
  return false
}

/** 双线性插值查询实测地形网格局部高程 */
function sampleGridZ(
  grid: number[][],
  xs: number[],
  ys: number[],
  x: number,
  y: number,
): number {
  const xMin = xs[0]!
  const xMax = xs[xs.length - 1]!
  const yMin = ys[0]!
  const yMax = ys[ys.length - 1]!
  const fx = Math.max(0, Math.min(xs.length - 1, ((x - xMin) / Math.max(1e-6, xMax - xMin)) * (xs.length - 1)))
  const fy = Math.max(0, Math.min(ys.length - 1, ((y - yMin) / Math.max(1e-6, yMax - yMin)) * (ys.length - 1)))
  const ix0 = Math.min(xs.length - 2, Math.floor(fx))
  const iy0 = Math.min(ys.length - 2, Math.floor(fy))
  const tx = fx - ix0
  const ty = fy - iy0
  const z00 = grid[ix0]![iy0]!
  const z10 = grid[ix0 + 1]![iy0]!
  const z01 = grid[ix0]![iy0 + 1]!
  const z11 = grid[ix0 + 1]![iy0 + 1]!
  const z0 = z00 + (z10 - z00) * tx
  const z1 = z01 + (z11 - z01) * tx
  return z0 + (z1 - z0) * ty
}

/**
 * 为单个隧道洞口构建紧凑自适应门前地形裁剪 + 工程级格构护坡补壁 + 清水混凝土挡土翼墙 + 洞外引桥
 * （洞内深处视野现由 studioPortalWindow.ts 的 GPU Stencil 深度擦除传送门 100% 保障，无需向洞内深裁）
 */
export async function addStudioPortalExcavation(
  viewer: Viewer,
  survey: TunnelSurvey,
  end: 0 | 1,
  frame: Matrix4,
  options: { compactFront?: boolean } = {},
): Promise<StudioPortalExcavationHandle> {
  const inverseFrame = Matrix4.inverse(frame, new Matrix4())
  const world = (x: number, y: number, z: number) =>
    Matrix4.multiplyByPoint(frame, new Cartesian3(x, y, z), new Cartesian3())

  const boreCount = survey.project?.bores.length ?? survey.tubes.length
  const bores: BoreSpan[] = []
  let minY = Infinity
  let maxY = -Infinity

  for (let tube = 0; tube < boreCount; tube++) {
    const centerY = studioPortalNameLateral(survey.project, end, tube)
    const bore = survey.project?.bores[tube]
    const halfWidth = bore
      ? Math.max(4.8, (bore.lanes.length * bore.laneWidth) * 0.5 + 1.4)
      : 5.4
    bores.push({ centerY, halfWidth, crownHeight: 8.8 })
    minY = Math.min(minY, centerY - halfWidth)
    maxY = Math.max(maxY, centerY + halfWidth)
  }

  if (bores.length === 0 || !Number.isFinite(minY) || !Number.isFinite(maxY)) {
    return {
      clippingPolygons: [],
      excavationBox: null,
      setVisible: () => {},
      dispose: () => {},
    }
  }

  // 必须按横向坐标 centerY 从小到大排序，避免翼墙与中隔挡墙误封洞口净空
  bores.sort((a, b) => a.centerY - b.centerY)

  // 1. 高密度网格批量采样洞口前后真实地形剖面（紧凑聚焦门前路堑，洞内深处由 Portal Stencil 深度擦除接管）
  const sampleXFront = -58
  const sampleXBack = 16
  const yPad = 3.8
  const yMin = minY - yPad
  const yMax = maxY + yPad
  const sampleYMin = yMin - 4.0
  const sampleYMax = yMax + 4.0

  const xCols = 26
  const yRows = 18
  const xs: number[] = []
  const ys: number[] = []
  for (let ix = 0; ix <= xCols; ix++) {
    xs.push(sampleXFront + ((sampleXBack - sampleXFront) * ix) / xCols)
  }
  for (let iy = 0; iy <= yRows; iy++) {
    ys.push(sampleYMin + ((sampleYMax - sampleYMin) * iy) / yRows)
  }

  const cartos: Cartographic[] = []
  for (let ix = 0; ix <= xCols; ix++) {
    for (let iy = 0; iy <= yRows; iy++) {
      const c = Cartographic.fromCartesian(world(xs[ix]!, ys[iy]!, 0))
      cartos.push(c ?? new Cartographic(0, 0, 0))
    }
  }

  let terrainReady = false
  try {
    await sampleTerrainMostDetailed(viewer.terrainProvider, cartos, true)
    terrainReady = cartos.some(c => Number.isFinite(c.height) && Math.abs(c.height) > 1e-3)
  } catch {
    terrainReady = false
  }

  if (!terrainReady || viewer.isDestroyed()) {
    return {
      clippingPolygons: [],
      excavationBox: null,
      setVisible: () => {},
      dispose: () => {},
    }
  }

  const terrainGrid: number[][] = []
  let maxTerrainZ = -Infinity
  let portalMouthTerrainZ = -Infinity
  let ptr = 0
  for (let ix = 0; ix <= xCols; ix++) {
    const col: number[] = []
    for (let iy = 0; iy <= yRows; iy++) {
      const c = cartos[ptr++]!
      const wPt = Cartesian3.fromRadians(c.longitude, c.latitude, c.height)
      const localPt = Matrix4.multiplyByPoint(inverseFrame, wPt, new Cartesian3())
      const z = Number.isFinite(localPt.z) ? localPt.z : 0
      col.push(z)
      if (ys[iy]! >= yMin && ys[iy]! <= yMax) {
        if (z > maxTerrainZ) maxTerrainZ = z
        if (xs[ix]! >= -4 && xs[ix]! <= 12 && z > portalMouthTerrainZ) {
          portalMouthTerrainZ = z
        }
      }
    }
    terrainGrid.push(col)
  }

  // 若洞口处于空旷低地（无需挖洞口路堑），跳过地形裁剪，仅依靠 Portal Stencil 保证洞内通透
  if (maxTerrainZ < 0.8 && portalMouthTerrainZ < 0.8) {
    return {
      clippingPolygons: [],
      excavationBox: null,
      setVisible: () => {},
      dispose: () => {},
    }
  }
  if (portalMouthTerrainZ > 55) {
    return {
      clippingPolygons: [],
      excavationBox: null,
      setVisible: () => {},
      dispose: () => {},
    }
  }

  // 2. 紧凑自适应洞口前沿斜线（仅裁挡住门洞正脸的门前山坡；后端固定紧凑 10.5m，洞内由 Portal Stencil 深度擦除接管）
  const maxFrontReach = -54
  const xBack = 10.5
  const floorZ = -0.22
  const wallBottomZ = -2.6

  const cRows = 16
  const cys: number[] = []
  for (let iy = 0; iy <= cRows; iy++) {
    cys.push(yMin + ((yMax - yMin) * iy) / cRows)
  }

  const zAt = (x: number, y: number): number => sampleGridZ(terrainGrid, xs, ys, x, y)
  const slopeTopZ = (x: number, y: number): number => Math.max(floorZ + 0.35, zAt(x, y) + 0.16)

  const rowFrontRaw: number[] = []
  for (let iy = 0; iy <= cRows; iy++) {
    const y = cys[iy]!
    let firstX = -6.5
    for (let x = maxFrontReach; x <= -4.0; x += 2.0) {
      // 在相邻 ±1.5m 横宽内取最大高程，避免单点漏检凸起山棱
      const localMax = Math.max(zAt(x, y - 1.5), zAt(x, y), zAt(x, y + 1.5))
      if (localMax > -0.45) {
        firstX = Math.max(maxFrontReach, Math.min(-6.5, x - 3.0))
        break
      }
    }
    // 若洞口近端存在高于路面的山坡，裁剪前沿至少覆盖至 -11.5m，
    // 与外部压平走廊（距洞门 7m 起达 100% 压平）重叠 >= 4.5m，彻底消除衔接盲区绿坎
    const nearPortalHigh = Math.max(
      zAt(-8, y),
      zAt(-5, y),
      zAt(-2, y),
      zAt(2, y),
    )
    if (nearPortalHigh > -0.45) {
      firstX = Math.min(firstX, -11.5)
    }
    rowFrontRaw.push(firstX)
  }

  // 两轮轻微邻域平滑，让斜切前沿线顺滑贴合山坡等高线且无锯齿突变
  let rowFrontX = [...rowFrontRaw]
  for (let pass = 0; pass < 2; pass++) {
    const next = [...rowFrontX]
    for (let iy = 1; iy < cRows; iy++) {
      next[iy] = Math.min(rowFrontX[iy]!, (rowFrontX[iy - 1]! + rowFrontX[iy]! * 2 + rowFrontX[iy + 1]!) * 0.25)
    }
    rowFrontX = next
  }
  const xFront = Math.min(...rowFrontX)

  // A. 逐行自适应斜多边形地形裁剪（内缩 0.85m，前端严格沿山坡真实出山斜线贴合，不再用死板矩形）
  const clipMargin = 0.85
  const clipPositions: Cartesian3[] = [
    world(xBack - clipMargin, yMin + clipMargin, 0),
    world(xBack - clipMargin, yMax - clipMargin, 0),
  ]
  for (let iy = cRows; iy >= 0; iy--) {
    const yClip =
      iy === cRows
        ? yMax - clipMargin
        : iy === 0
          ? yMin + clipMargin
          : cys[iy]!
    const xClip = Math.min(xBack - clipMargin - 1.0, rowFrontX[iy]! + clipMargin)
    clipPositions.push(world(xClip, yClip, 0))
  }
  const clippingPolygons = [
    new ClippingPolygon({
      positions: clipPositions,
    }),
  ]

  const slopeMesh = createMeshBuilder()
  const apronMesh = createMeshBuilder()
  const wallMesh = createMeshBuilder()

  // B1. 左右路堑放坡护坡（仅在真实山坡高于路面处绘制贴地护坡，彻底告别拧巴悬空竖纸片）
  const portalHeadX = -0.75
  const portalHeadZ = 9.75

  const addSideSlope = (yEdge: number, outwardSign: -1 | 1, sideFrontX: number): void => {
    const yFoot = yEdge - outwardSign * 1.4
    const yCrest = yEdge + outwardSign * 0.65
    const yBlend = yEdge + outwardSign * 2.6
    const sideCols = Math.max(10, Math.ceil((xBack - sideFrontX) / 3.0))

    for (let ix = 0; ix < sideCols; ix++) {
      const x0 = sideFrontX + ((xBack - sideFrontX) * ix) / sideCols
      const x1 = sideFrontX + ((xBack - sideFrontX) * (ix + 1)) / sideCols
      const s0 = x0 - sideFrontX
      const s1 = x1 - sideFrontX

      const top0 = slopeTopZ(x0, yCrest)
      const top1 = slopeTopZ(x1, yCrest)
      const footZ0 = Math.min(wallBottomZ, zAt(x0, yFoot) - 4.5)
      const footZ1 = Math.min(wallBottomZ, zAt(x1, yFoot) - 4.5)

      if (top0 > floorZ + 0.65 || top1 > floorZ + 0.65) {
        const len0 = Math.hypot(yCrest - yFoot, top0 - floorZ)
        const len1 = Math.hypot(yCrest - yFoot, top1 - floorZ)
        slopeMesh.addQuad(
          [x0, yFoot, floorZ - 0.15],
          [x1, yFoot, floorZ - 0.15],
          [x1, yCrest, top1],
          [x0, yCrest, top0],
          [s0, 0],
          [s1, 0],
          [s1, len1],
          [s0, len0],
        )
        const blendZ0 = Math.max(floorZ - 1.2, zAt(x0, yBlend) - 0.7)
        const blendZ1 = Math.max(floorZ - 1.2, zAt(x1, yBlend) - 0.7)
        slopeMesh.addQuad(
          [x0, yCrest, top0],
          [x1, yCrest, top1],
          [x1, yBlend, blendZ1],
          [x0, yBlend, blendZ0],
          [s0, 120 + len0],
          [s1, 120 + len1],
          [s1, 180 + len1],
          [s0, 180 + len0],
        )
      }

      wallMesh.addQuad(
        [x0, yCrest, footZ0],
        [x1, yCrest, footZ1],
        [x1, yCrest, Math.min(top1, floorZ + 0.1)],
        [x0, yCrest, Math.min(top0, floorZ + 0.1)],
        [s0, 0],
        [s1, 0],
        [s1, Math.max(0.5, floorZ - footZ1)],
        [s0, Math.max(0.5, floorZ - footZ0)],
      )
    }
  }
  addSideSlope(yMin, -1, rowFrontX[0]!)
  addSideSlope(yMax, 1, rowFrontX[cRows]!)

  // B2. 洞门后方精细格构梁仰坡 / 明洞回填覆土曲面 + 后端融合压坡裙边 + 洞后封口岩墙
  const headCols = Math.max(6, Math.ceil((xBack - portalHeadX) / 2.6))
  const backMergeX = xBack + 3.2

  for (let iy = 0; iy < cRows; iy++) {
    const y0 = cys[iy]!
    const y1 = cys[iy + 1]!
    const s0 = y0 - yMin
    const s1 = y1 - yMin
    const clear0 = clearanceHeightAtY(y0, bores, wallBottomZ)
    const clear1 = clearanceHeightAtY(y1, bores, wallBottomZ)

    // 后端封口岩墙（位于 xBack + 0.2，在洞群横跨区间内下沿严格保持在拱顶之上 >= 9.35m，
    // 彻底杜绝弯曲隧道在深处偏移时被后端封口岩墙插穿洞内！）
    const backTop0 = slopeTopZ(xBack, y0)
    const backTop1 = slopeTopZ(xBack, y1)
    const inTunnelSpan0 = y0 >= minY - 2.5 && y0 <= maxY + 2.5
    const inTunnelSpan1 = y1 >= minY - 2.5 && y1 <= maxY + 2.5
    const backBottom0 = inTunnelSpan0 ? Math.max(portalHeadZ - 0.35, clear0) : clear0 - 0.4
    const backBottom1 = inTunnelSpan1 ? Math.max(portalHeadZ - 0.35, clear1) : clear1 - 0.4
    if (backTop0 > backBottom0 + 0.1 || backTop1 > backBottom1 + 0.1) {
      slopeMesh.addQuad(
        [xBack + 0.2, y0, backBottom0],
        [xBack + 0.2, y1, backBottom1],
        [xBack + 0.2, y1, Math.max(backBottom1 + 0.2, backTop1)],
        [xBack + 0.2, y0, Math.max(backBottom0 + 0.2, backTop0)],
        [s0, 140],
        [s1, 140],
        [s1, 180],
        [s0, 180],
      )
    }

    // 仰坡主曲面：从门顶截水沟沿（x = portalHeadX）随真实山坡起伏平滑上坡至 xBack
    const baseZ0 = Math.max(portalHeadZ, clear0)
    const baseZ1 = Math.max(portalHeadZ, clear1)
    let accLen0 = 0
    let accLen1 = 0
    for (let k = 0; k < headCols; k++) {
      const t0 = k / headCols
      const t1 = (k + 1) / headCols
      const x0 = portalHeadX + (xBack - portalHeadX) * t0
      const x1 = portalHeadX + (xBack - portalHeadX) * t1

      // 前 30% 平滑过渡离门头，后 70% 紧贴真实山坡微起伏
      const w0 = t0 * t0 * (3 - 2 * t0)
      const w1 = t1 * t1 * (3 - 2 * t1)
      const z00 = Math.max(baseZ0, baseZ0 * (1 - w0) + slopeTopZ(x0, y0) * w0)
      const z01 = Math.max(baseZ1, baseZ1 * (1 - w0) + slopeTopZ(x0, y1) * w0)
      const z10 = Math.max(baseZ0, baseZ0 * (1 - w1) + slopeTopZ(x1, y0) * w1)
      const z11 = Math.max(baseZ1, baseZ1 * (1 - w1) + slopeTopZ(x1, y1) * w1)

      const d0 = Math.hypot(x1 - x0, z10 - z00)
      const d1 = Math.hypot(x1 - x0, z11 - z01)

      slopeMesh.addQuad(
        [x0, y0, z00],
        [x0, y1, z01],
        [x1, y1, z11],
        [x1, y0, z10],
        [s0, accLen0],
        [s1, accLen1],
        [s1, accLen1 + d1],
        [s0, accLen0 + d0],
      )
      accLen0 += d0
      accLen1 += d1
    }

    // 仰坡后缘无痕融合裙边（从 xBack 压进未裁剪山体至 backMergeX；在洞群净宽上方严格保持 >= 9.55m，绝不下垂遮挡洞内）
    const endZ0 = Math.max(baseZ0, slopeTopZ(xBack, y0))
    const endZ1 = Math.max(baseZ1, slopeTopZ(xBack, y1))
    const mergeZ0 = Math.max(inTunnelSpan0 ? portalHeadZ - 0.2 : wallBottomZ, zAt(backMergeX, y0) - 0.95)
    const mergeZ1 = Math.max(inTunnelSpan1 ? portalHeadZ - 0.2 : wallBottomZ, zAt(backMergeX, y1) - 0.95)
    slopeMesh.addQuad(
      [xBack, y0, endZ0],
      [xBack, y1, endZ1],
      [backMergeX, y1, mergeZ1],
      [backMergeX, y0, mergeZ0],
      [s0, 140],
      [s1, 140],
      [s1, 200],
      [s0, 200],
    )
  }

  // B3 & B4. 沿斜边出山前沿 360° 封底挡墙 + 逐行自适应精细拉毛水泥混凝土洞口广场底板
  for (let iy = 0; iy < cRows; iy++) {
    const y0 = iy === 0 ? yMin - 0.68 : cys[iy]!
    const y1 = iy === cRows - 1 ? yMax + 0.68 : cys[iy + 1]!
    const fx0 = rowFrontX[iy]! - 0.55
    const fx1 = rowFrontX[iy + 1]! - 0.55
    const midY = (y0 + y1) * 0.5
    const s0 = y0 - yMin
    const s1 = y1 - yMin

    // 下方混凝土桥台挡土基础（紧贴斜边出山线向下封死至 -8.5m，任何斜视角零黑缝）
    const deep0 = Math.min(wallBottomZ - 2.0, zAt(fx0, y0) - 8.5)
    const deep1 = Math.min(wallBottomZ - 2.0, zAt(fx1, y1) - 8.5)
    const h0 = Math.max(0.5, floorZ - deep0)
    const h1 = Math.max(0.5, floorZ - deep1)
    wallMesh.addQuad(
      [fx0, y0, deep0],
      [fx1, y1, deep1],
      [fx1, y1, floorZ + 0.02],
      [fx0, y0, floorZ + 0.02],
      [s0, 0],
      [s1, 0],
      [s1, h1],
      [s0, h0],
    )

    // 道路走廊外侧如果前端山体高于路面，也顺接封闭
    if (!isInsideRoadCorridor(midY, bores)) {
      const top0 = isInsideRoadCorridor(y0, bores) ? floorZ + 0.1 : slopeTopZ(fx0, y0)
      const top1 = isInsideRoadCorridor(y1, bores) ? floorZ + 0.1 : slopeTopZ(fx1, y1)
      if (top0 > floorZ + 0.4 || top1 > floorZ + 0.4) {
        slopeMesh.addQuad(
          [fx0, y0, floorZ - 0.1],
          [fx1, y1, floorZ - 0.1],
          [fx1, y1, top1],
          [fx0, y0, top0],
          [s0, 125],
          [s1, 125],
          [s1, 165],
          [s0, 165],
        )
      }
    }

    // 逐行自适应铺装底板（后端止于洞内 4m 处，绝不深入长明洞与洞内弯道路面穿插）
    const bx = Math.min(xBack + 0.6, 4.0)
    apronMesh.addQuad(
      [fx0, y0, floorZ],
      [bx, y0, floorZ],
      [bx, y1, floorZ],
      [fx1, y1, floorZ],
      [fx0 - xFront, y0 - yMin],
      [bx - xFront, y0 - yMin],
      [bx - xFront, y1 - yMin],
      [fx1 - xFront, y1 - yMin],
    )
  }

  // B5. 洞外未裁剪下坡段的桥隧引桥结构（箱梁腹板 + 盖梁 + 双柱混凝土桥墩稳稳扎进真实山坡）
  const approachEndX = options.compactFront ? -26 : -56
  for (const bore of bores) {
    const boreRowIdx = Math.max(
      0,
      Math.min(cRows, Math.round(((bore.centerY - yMin) / Math.max(1e-6, yMax - yMin)) * cRows)),
    )
    const boreFrontX = rowFrontX[boreRowIdx]! - 0.55
    if (boreFrontX <= approachEndX + 4) continue

    const girderHalfW = Math.max(3.6, bore.halfWidth - 0.55)
    const girderTopZ = -0.22
    const girderBotZ = -1.22

    const sampleMidGround = zAt((approachEndX + boreFrontX) * 0.5, bore.centerY)
    const sampleEndGround = zAt(approachEndX + 2, bore.centerY)
    if (Math.min(sampleMidGround, sampleEndGround) < -1.1) {
      wallMesh.addBox(
        approachEndX,
        boreFrontX + 0.4,
        bore.centerY - girderHalfW,
        bore.centerY + girderHalfW,
        girderBotZ,
        girderTopZ,
      )
      for (let px = boreFrontX - 14; px >= approachEndX + 4; px -= 20) {
        const groundZ = zAt(px, bore.centerY)
        if (groundZ > -1.3) continue
        const pierBotZ = groundZ - 8.0
        wallMesh.addBox(
          px - 1.05,
          px + 1.05,
          bore.centerY - girderHalfW + 0.25,
          bore.centerY + girderHalfW - 0.25,
          girderBotZ - 0.95,
          girderBotZ + 0.05,
        )
        const colOffset = Math.max(2.0, girderHalfW * 0.52)
        wallMesh.addBox(px - 0.72, px + 0.72, bore.centerY - colOffset - 0.72, bore.centerY - colOffset + 0.72, pierBotZ, girderBotZ - 0.9)
        wallMesh.addBox(px - 0.72, px + 0.72, bore.centerY + colOffset - 0.72, bore.centerY + colOffset + 0.72, pierBotZ, girderBotZ - 0.9)
      }
    }
  }

  // C. 精细三维实体混凝土挡土翼墙、中隔墙、压顶帽梁与门顶后沿截水沟（退台收进门头正面之后，绝不切穿题字）
  const leftOuterEdge = bores[0]!.centerY - bores[0]!.halfWidth - 0.15
  const rightOuterEdge = bores[bores.length - 1]!.centerY + bores[bores.length - 1]!.halfWidth + 0.15
  const wallFrontX = -1.26
  const wallBackX = -0.25
  const wallTopZ = 9.55

  // C1. 门顶后沿连续混凝土截水沟檐梁（严格位于门头背后 x ∈ [0.05, 1.35]，锁死门头与格构仰坡接缝，不遮挡门头正面）
  wallMesh.addBox(0.05, 1.35, yMin - 0.2, yMax + 0.2, wallTopZ + 0.15, wallTopZ + 0.45)

  // C2. 左侧三维放坡阶梯挡土翼墙（紧贴左洞门退台收边，向外沿山坡自然降阶吃进左护坡）
  const leftMidY = (leftOuterEdge + yMin) * 0.5
  const leftOuterTopZ = Math.max(3.6, Math.min(wallTopZ - 1.4, slopeTopZ(wallFrontX, yMin) + 0.25))
  wallMesh.addBox(wallFrontX, wallBackX, leftMidY, leftOuterEdge, wallBottomZ, wallTopZ)
  wallMesh.addBox(wallFrontX - 0.08, wallBackX + 0.14, leftMidY - 0.08, leftOuterEdge, wallTopZ - 0.04, wallTopZ + 0.24)
  wallMesh.addBox(wallFrontX, wallBackX, yMin - 0.9, leftMidY, wallBottomZ, leftOuterTopZ)
  wallMesh.addBox(wallFrontX - 0.08, wallBackX + 0.14, yMin - 0.98, leftMidY + 0.06, leftOuterTopZ - 0.04, leftOuterTopZ + 0.22)

  // C3. 右侧三维放坡阶梯挡土翼墙
  const rightMidY = (rightOuterEdge + yMax) * 0.5
  const rightOuterTopZ = Math.max(3.6, Math.min(wallTopZ - 1.4, slopeTopZ(wallFrontX, yMax) + 0.25))
  wallMesh.addBox(wallFrontX, wallBackX, rightOuterEdge, rightMidY, wallBottomZ, wallTopZ)
  wallMesh.addBox(wallFrontX - 0.08, wallBackX + 0.14, rightOuterEdge, rightMidY + 0.08, wallTopZ - 0.04, wallTopZ + 0.24)
  wallMesh.addBox(wallFrontX, wallBackX, rightMidY, yMax + 0.9, wallBottomZ, rightOuterTopZ)
  wallMesh.addBox(wallFrontX - 0.08, wallBackX + 0.14, rightMidY - 0.06, yMax + 0.98, rightOuterTopZ - 0.04, rightOuterTopZ + 0.22)

  // C4. 双洞之间的三维实体中隔挡土墙 + 压顶帽梁 + 底部防撞基座
  for (let i = 0; i < bores.length - 1; i++) {
    const a = bores[i]!
    const b = bores[i + 1]!
    const midMinY = a.centerY + a.halfWidth + 0.15
    const midMaxY = b.centerY - b.halfWidth - 0.15
    if (midMaxY > midMinY + 0.4) {
      wallMesh.addBox(wallFrontX + 0.06, wallBackX + 0.35, midMinY, midMaxY, wallBottomZ, wallTopZ - 0.08)
      wallMesh.addBox(wallFrontX - 0.04, wallBackX + 0.38, midMinY - 0.05, midMaxY + 0.05, wallTopZ - 0.12, wallTopZ + 0.22)
      wallMesh.addBox(wallFrontX - 0.22, wallFrontX + 0.12, midMinY, midMaxY, floorZ - 0.2, 0.85)
    }
  }

  const primitives: Primitive[] = []
  const slopePrim = buildPrimitiveFromMesh(slopeMesh, frame, createLatticeSlopeMaterial())
  const apronPrim = buildPrimitiveFromMesh(apronMesh, frame, createApronConcreteMaterial())
  const wallPrim = buildPrimitiveFromMesh(wallMesh, frame, createConcreteWallMaterial())

  for (const p of [slopePrim, apronPrim, wallPrim]) {
    if (p) {
      viewer.scene.primitives.add(p)
      primitives.push(p)
    }
  }

  return {
    clippingPolygons,
    excavationBox: {
      frame,
      inverseFrame,
      xFront,
      xBack,
      yMin,
      yMax,
    },
    setVisible(visible: boolean) {
      for (const p of primitives) p.show = visible
    },
    dispose() {
      if (!viewer.isDestroyed()) {
        for (const p of primitives) {
          if (viewer.scene.primitives.contains(p)) {
            viewer.scene.primitives.remove(p)
          }
        }
      }
    },
  }
}
