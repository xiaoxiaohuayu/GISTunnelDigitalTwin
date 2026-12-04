// @env browser
/**
 * 隧道洞口局部地形裁剪、岩土补壁与洞门盖缝模块
 *
 * 严格按《Cesium 隧道数字孪生：弯曲隧道、洞口穿模与相机防穿山方案》第 2.2 节阶段一实现：
 * - A. 只在洞口局部裁剪地形（ClippingPolygon），山体中段保持 100% 实体完整；
 * - B. 沿裁剪边界调用 sampleTerrainMostDetailed 采样真实地表高程，生成左侧岩壁、右侧岩壁、
 *      洞顶仰坡曲面、洞后封口岩墙与开挖底板，贴程序化岩土/混凝土材质，彻底消除地球背面黑色空腔；
 * - C. 叠加加宽混凝土挡土翼墙与门额封边，把洞门结构与开挖山坡之间的接缝严实盖住。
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
  /** 洞口局部地形裁剪多边形（无地形或洞口完全悬空时为空） */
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

/** 创建程序化岩土边坡材质：多频岩石纹理 + 裂隙层理 + 顶缘深绿植被草坡融合 + 光照 */
function createRockSlopeMaterial(): Material {
  return new Material({
    fabric: {
      type: 'StudioPortalRockSlope',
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
            p *= 2.07;
            a *= 0.5;
          }
          return v;
        }
        czm_material czm_getMaterial(czm_materialInput materialInput) {
          czm_material m = czm_getDefaultMaterial(materialInput);
          vec2 uv = materialInput.st;
          float f1 = fbm(vec2(uv.s * 0.14, uv.t * 3.8));
          float f2 = fbm(vec2(uv.s * 0.52, uv.t * 11.0));
          float crack = smoothstep(0.42, 0.58, sin(uv.t * 18.0 + f1 * 6.0) * 0.5 + 0.5);

          vec3 granite = vec3(0.26, 0.27, 0.25);
          vec3 sandstone = vec3(0.38, 0.34, 0.27);
          vec3 mossDark = vec3(0.14, 0.22, 0.11);
          vec3 forestGreen = vec3(0.17, 0.27, 0.13);

          vec3 rock = mix(granite, sandstone, f1 * 0.65 + crack * 0.35);
          rock *= (0.78 + 0.36 * f2);

          // 中上部与坡顶自然过渡为山地灌木与草坡色，无缝融入卫星山体
          float vegMask = smoothstep(0.45, 0.92, uv.t + (f1 - 0.5) * 0.28);
          vec3 vegColor = mix(mossDark, forestGreen, f2);
          vec3 color = mix(rock, vegColor, vegMask);

          // 坡脚加深环境光遮蔽，增强岩体块面感
          float ao = mix(0.68, 1.0, smoothstep(0.0, 0.24, uv.t));
          m.diffuse = color * ao;
          m.specular = 0.03;
          m.shininess = 0.08;
          m.alpha = 1.0;
          return m;
        }
      `,
    },
    translucent: false,
  })
}

/** 创建开挖路基混凝土/碎石底板材质，盖住地球背面黑色空腔 */
function createExcavationFloorMaterial(): Material {
  return new Material({
    fabric: {
      type: 'StudioPortalExcavationFloor',
      source: `
        float hashF(vec2 p) {
          p = fract(p * vec2(127.1, 311.7));
          p += dot(p, p + 34.5);
          return fract(p.x * p.y);
        }
        czm_material czm_getMaterial(czm_materialInput materialInput) {
          czm_material m = czm_getDefaultMaterial(materialInput);
          vec2 st = materialInput.st;
          float g = hashF(floor(st * 2.5));
          vec3 base = mix(vec3(0.31, 0.32, 0.31), vec3(0.38, 0.37, 0.34), g);
          m.diffuse = base;
          m.specular = 0.02;
          m.alpha = 1.0;
          return m;
        }
      `,
    },
    translucent: false,
  })
}

/** 创建洞门加宽挡土翼墙混凝土材质（色温与 portal-structures.glb 混凝土门头一致） */
function createWingWallMaterial(): Material {
  return new Material({
    fabric: {
      type: 'StudioPortalWingWallConcrete',
      source: `
        czm_material czm_getMaterial(czm_materialInput materialInput) {
          czm_material m = czm_getDefaultMaterial(materialInput);
          vec2 st = materialInput.st;
          float seam = smoothstep(0.05, 0.0, abs(fract(st.s / 3.5) - 0.5));
          vec3 concrete = mix(vec3(0.36, 0.39, 0.41), vec3(0.29, 0.32, 0.34), seam * 0.42);
          float bottomAo = mix(0.78, 1.0, smoothstep(0.0, 0.28, st.t));
          m.diffuse = concrete * bottomAo;
          m.specular = 0.03;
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

  return {
    positions,
    uvs,
    indices,
    addQuad(p00, p10, p11, p01, uv00, uv10, uv11, uv01) {
      const a = addVertex(p00, uv00)
      const b = addVertex(p10, uv10)
      const c = addVertex(p11, uv11)
      const d = addVertex(p01, uv01)
      indices.push(a, b, c, a, c, d)
    },
  }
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
    if (Math.abs(y - b.centerY) <= b.halfWidth + 1.2) {
      return true
    }
  }
  return false
}

/**
 * 为单个隧道洞口构建局部地形裁剪多边形 + 岩土补壁（左右侧壁、洞顶仰坡、洞后封墙、开挖底板）+ 挡土翼墙盖缝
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
      ? Math.max(4.8, (bore.lanes.length * bore.laneWidth) * 0.5 + 1.5)
      : 5.5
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

  // A. 洞口局部裁剪范围：覆盖洞口前后路堑（含正视洞口相机空间），绝不整条隧道裁剪
  const yMin = minY - 6.0
  const yMax = maxY + 6.0
  const xFront = options.compactFront ? -40 : -46
  const xBack = 18
  const floorZ = -0.22
  const wallBottomZ = -2.4

  // 在网格点上批量采样 Cesium 真实地形高程（供判断是否需要开挖以及精确贴合地表上沿）
  const xCols = 14
  const yRows = 12
  const xs: number[] = []
  const ys: number[] = []
  for (let ix = 0; ix <= xCols; ix++) {
    xs.push(xFront + ((xBack - xFront) * ix) / xCols)
  }
  for (let iy = 0; iy <= yRows; iy++) {
    ys.push(yMin + ((yMax - yMin) * iy) / yRows)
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

  // 将采样到的真实地表高度转换到洞口局部坐标 Z（相对洞口路面）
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
      if (z > maxTerrainZ) maxTerrainZ = z
      if (xs[ix]! >= -4 && xs[ix]! <= 12 && z > portalMouthTerrainZ) {
        portalMouthTerrainZ = z
      }
    }
    terrainGrid.push(col)
  }

  // 若整个洞口区域地表都在路面以下（已处空旷低地/山谷），无需挖山，直接跳过裁剪
  if (maxTerrainZ < 0.8 && portalMouthTerrainZ < 0.8) {
    return {
      clippingPolygons: [],
      excavationBox: null,
      setVisible: () => {},
      dispose: () => {},
    }
  }

  // A. 生成洞口局部地形裁剪多边形（严格对齐补壁边界，内缩 0.35m 让岩壁完全咬入未裁剪地形）
  const clipMargin = 0.35
  const clippingPolygons = [
    new ClippingPolygon({
      positions: [
        world(xFront + clipMargin, yMin + clipMargin, 0),
        world(xBack - clipMargin, yMin + clipMargin, 0),
        world(xBack - clipMargin, yMax - clipMargin, 0),
        world(xFront + clipMargin, yMax - clipMargin, 0),
      ],
    }),
  ]

  // B. 构建补壁几何体（贴山石/土壤材质，彻底消灭裁剪后的地球背面黑色区域）
  const rockMesh = createMeshBuilder()
  const floorMesh = createMeshBuilder()
  const wingMesh = createMeshBuilder()

  const terrainAt = (ix: number, iy: number): number => {
    const raw = terrainGrid[ix]![iy]!
    // 略高于地表 0.85m 吃进真实山坡表皮，杜绝边缘露黑线
    return Math.max(0.4, raw + 0.85)
  }

  // B1. 左侧与右侧开挖岩土放坡侧壁（底部收在路堑边缘，顶部向外自然放坡并压住裁剪边，杜绝黑缝）
  const addSideWall = (iy: number, yPos: number, outwardSign: -1 | 1): void => {
    const yFoot = yPos - outwardSign * 2.2
    const yTopEdge = yPos + outwardSign * 1.1
    for (let ix = 0; ix < xCols; ix++) {
      const x0 = xs[ix]!
      const x1 = xs[ix + 1]!
      const top0 = terrainAt(ix, iy)
      const top1 = terrainAt(ix + 1, iy)
      const s0 = x0 - xFront
      const s1 = x1 - xFront
      rockMesh.addQuad(
        [x0, yFoot, wallBottomZ],
        [x1, yFoot, wallBottomZ],
        [x1, yTopEdge, top1],
        [x0, yTopEdge, top0],
        [s0, 0],
        [s1, 0],
        [s1, 1],
        [s0, 1],
      )
    }
  }
  addSideWall(0, yMin, -1)
  addSideWall(yRows, yMax, 1)

  // B2. 洞门后方仰坡封口岩墙（x = xBack，上沿严丝合缝贴合地表，下沿紧贴洞筒拱顶外轮廓）
  // 洞顶正上方（x = -1.2 -> xBack）再铺一张连续倾斜岩土仰坡面，把门头顶与山坡连成一体！
  const portalHeadX = -1.2
  const portalHeadZ = 9.8
  const portalHeadIdx = xs.findIndex(x => x >= portalHeadX)
  const capStartIx = portalHeadIdx >= 0 ? portalHeadIdx : Math.floor(xCols * 0.65)

  for (let iy = 0; iy < yRows; iy++) {
    const y0 = ys[iy]!
    const y1 = ys[iy + 1]!
    const s0 = y0 - yMin
    const s1 = y1 - yMin

    // 后端封口岩墙（x = xBack + 0.6 略压进未裁剪山体）
    const backX = xBack + 0.6
    const backTop0 = terrainAt(xCols, iy)
    const backTop1 = terrainAt(xCols, iy + 1)
    const clear0 = clearanceHeightAtY(y0, bores, wallBottomZ)
    const clear1 = clearanceHeightAtY(y1, bores, wallBottomZ)

    if (backTop0 > clear0 + 0.1 || backTop1 > clear1 + 0.1) {
      rockMesh.addQuad(
        [backX, y0, clear0],
        [backX, y1, clear1],
        [backX, y1, Math.max(clear1 + 0.2, backTop1)],
        [backX, y0, Math.max(clear0 + 0.2, backTop0)],
        [s0, 0],
        [s1, 0],
        [s1, 1],
        [s0, 1],
      )
    }

    // 洞顶仰坡曲面：从门头顶梁（x = -1.2, z = max(portalHeadZ, clear)）顺坡拉到未裁剪山体（x = xBack, z = backTop）
    const headBase0 = Math.max(portalHeadZ, clear0)
    const headBase1 = Math.max(portalHeadZ, clear1)
    const capCols = xCols - capStartIx
    for (let ix = capStartIx; ix < xCols; ix++) {
      const t0 = capCols > 0 ? (ix - capStartIx) / capCols : 0
      const t1 = capCols > 0 ? (ix + 1 - capStartIx) / capCols : 1
      const x0 = ix === capStartIx ? portalHeadX : xs[ix]!
      const x1 = ix + 1 === xCols ? backX : xs[ix + 1]!
      const z00 = headBase0 + (Math.max(headBase0, terrainAt(xCols, iy)) - headBase0) * t0
      const z01 = headBase1 + (Math.max(headBase1, terrainAt(xCols, iy + 1)) - headBase1) * t0
      const z10 = headBase0 + (Math.max(headBase0, terrainAt(xCols, iy)) - headBase0) * t1
      const z11 = headBase1 + (Math.max(headBase1, terrainAt(xCols, iy + 1)) - headBase1) * t1
      rockMesh.addQuad(
        [x0, y0, z00],
        [x0, y1, z01],
        [x1, y1, z11],
        [x1, y0, z10],
        [s0, t0],
        [s1, t0],
        [s1, t1],
        [s0, t1],
      )
    }
  }

  // B3. 洞外前端边界过渡封口（x = xFront）：道路走廊保持敞开通行，道路外侧自然封住侧边岩壁
  for (let iy = 0; iy < yRows; iy++) {
    const y0 = ys[iy]!
    const y1 = ys[iy + 1]!
    const midY = (y0 + y1) * 0.5
    if (isInsideRoadCorridor(midY, bores)) continue
    const frontX = xFront - 0.6
    const top0 = isInsideRoadCorridor(y0, bores) ? 0.2 : terrainAt(0, iy)
    const top1 = isInsideRoadCorridor(y1, bores) ? 0.2 : terrainAt(0, iy + 1)
    if (top0 <= 0.3 && top1 <= 0.3) continue
    rockMesh.addQuad(
      [frontX, y0, wallBottomZ],
      [frontX, y1, wallBottomZ],
      [frontX, y1, top1],
      [frontX, y0, top0],
      [y0 - yMin, 0],
      [y1 - yMin, 0],
      [y1 - yMin, 1],
      [y0 - yMin, 1],
    )
  }

  // B4. 开挖底面（铺满裁剪区，压在路面下方 22cm 盖死黑色空腔）
  floorMesh.addQuad(
    [xFront - 1.2, yMin - 1.2, floorZ],
    [xBack + 1.2, yMin - 1.2, floorZ],
    [xBack + 1.2, yMax + 1.2, floorZ],
    [xFront - 1.2, yMax + 1.2, floorZ],
    [0, 0],
    [xBack - xFront, 0],
    [xBack - xFront, yMax - yMin],
    [0, yMax - yMin],
  )

  // C. 洞门加宽混凝土挡土翼墙与门额封边（严格贴在洞门外侧，绝不侵入洞口行车净空）
  const leftOuterEdge = bores[0]!.centerY - bores[0]!.halfWidth - 0.2
  const rightOuterEdge = bores[bores.length - 1]!.centerY + bores[bores.length - 1]!.halfWidth + 0.2
  const wingFrontX = -1.35
  const wingBackX = 4.5
  const wingTopZ = portalHeadZ - 0.15

  // 左侧加宽挡土翼墙（从 yMin - 1.2 吃进左岩壁，止于最左洞门外缘）
  wingMesh.addQuad(
    [wingFrontX, yMin - 1.2, wallBottomZ],
    [wingFrontX, leftOuterEdge, wallBottomZ],
    [wingFrontX, leftOuterEdge, wingTopZ],
    [wingFrontX, yMin - 1.2, wingTopZ],
    [0, 0],
    [Math.max(1, leftOuterEdge - yMin), 0],
    [Math.max(1, leftOuterEdge - yMin), 1],
    [0, 1],
  )
  // 左侧翼墙顶面压顶板
  wingMesh.addQuad(
    [wingFrontX, yMin - 1.2, wingTopZ],
    [wingFrontX, leftOuterEdge, wingTopZ],
    [wingBackX, leftOuterEdge, wingTopZ],
    [wingBackX, yMin - 1.2, wingTopZ],
    [0, 0],
    [Math.max(1, leftOuterEdge - yMin), 0],
    [Math.max(1, leftOuterEdge - yMin), 1],
    [0, 1],
  )
  // 右侧加宽挡土翼墙（从最右洞门外缘向外伸到 yMax + 1.2 吃进右岩壁）
  wingMesh.addQuad(
    [wingFrontX, rightOuterEdge, wallBottomZ],
    [wingFrontX, yMax + 1.2, wallBottomZ],
    [wingFrontX, yMax + 1.2, wingTopZ],
    [wingFrontX, rightOuterEdge, wingTopZ],
    [0, 0],
    [Math.max(1, yMax - rightOuterEdge), 0],
    [Math.max(1, yMax - rightOuterEdge), 1],
    [0, 1],
  )
  // 右侧翼墙顶面压顶板
  wingMesh.addQuad(
    [wingFrontX, rightOuterEdge, wingTopZ],
    [wingFrontX, yMax + 1.2, wingTopZ],
    [wingBackX, yMax + 1.2, wingTopZ],
    [wingBackX, rightOuterEdge, wingTopZ],
    [0, 0],
    [Math.max(1, yMax - rightOuterEdge), 0],
    [Math.max(1, yMax - rightOuterEdge), 1],
    [0, 1],
  )

  // 双洞之间的中隔挡墙补缝（严格处于两洞外缘之间，避免双洞门头中间透出背后黑缝）
  for (let i = 0; i < bores.length - 1; i++) {
    const a = bores[i]!
    const b = bores[i + 1]!
    const midMinY = a.centerY + a.halfWidth + 0.2
    const midMaxY = b.centerY - b.halfWidth - 0.2
    if (midMaxY > midMinY + 0.4) {
      wingMesh.addQuad(
        [wingFrontX, midMinY, wallBottomZ],
        [wingFrontX, midMaxY, wallBottomZ],
        [wingFrontX, midMaxY, wingTopZ],
        [wingFrontX, midMinY, wingTopZ],
        [0, 0],
        [midMaxY - midMinY, 0],
        [midMaxY - midMinY, 1],
        [0, 1],
      )
    }
  }

  const primitives: Primitive[] = []
  const rockPrim = buildPrimitiveFromMesh(rockMesh, frame, createRockSlopeMaterial())
  const floorPrim = buildPrimitiveFromMesh(floorMesh, frame, createExcavationFloorMaterial())
  const wingPrim = buildPrimitiveFromMesh(wingMesh, frame, createWingWallMaterial())

  for (const p of [rockPrim, floorPrim, wingPrim]) {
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
