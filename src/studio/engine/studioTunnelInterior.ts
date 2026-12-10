// @env browser
/**
 * 新路由隧道墙体与路面 PBR 渲染模块（基于原版 src/engines/tunnelInterior.ts 独立复制并扩展）
 *
 * 完整保留原版 PBR 混凝土衬砌、沥青路面、黄黑警示路缘石着色器与横洞拱形开孔，
 * 并升级为调用 `studioFacilityLayout.ts`，支持同洞筒内【任意多个】紧急停车带独立加宽与实时移动。
 */
import {
  BoundingSphere,
  Cartesian3,
  Cartesian4,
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
} from 'cesium'
import type { Viewer } from 'cesium'
import type { TunnelSurvey } from '../../types/tunnel'
import { boreIndices, surveyFrameAt } from '../../engines/projectSurvey'
import { basicSpacing } from '../../engines/sectionProfile'
import { tunnelPoint } from '../../engines/tunnelDetails'
import { addTunnelContactOcclusion } from '../../engines/tunnelContactOcclusion'
import {
  lightSampleRange,
  SAMPLE_LIGHT_LIMIT,
  sampleLightingShader,
  sampleLights,
  sampleUniforms,
} from '../../engines/tunnelLightSample'
import { illuminationAt, initialSystems, type SceneDevice, type SystemsState } from '../../engines/tunnelSystemsState'
import type { TunnelSceneDocument } from '../schema/tunnelSchema'
import type { TunnelDeviceItem } from '../devices/deviceSchema'
import { resolveApproachLengths } from '../geometry/alignmentMath'
import { resolveLightOpticalParams } from '../devices/studioLightFixture'
import {
  studioBoreInnerSide,
  studioLayByWidthAt,
  studioLayoutPassages,
  studioProjectStations,
} from './studioFacilityLayout'

const lightingShader = `
float tunnelLight(float s) {
  float inside = step(-60.0,s) * step(s,u_length+60.0);
  float period = mix(16.0,8.0,step(1.5,u_basic));
  float distanceToLamp = abs(mod(s+50.0+period*0.5,period)-period*0.5);
  float pool = exp(-distanceToLamp*distanceToLamp/32.0);
  float basic = step(0.5,u_basic) * (0.30+0.36*pool);
  float zone = max(step(-60.0,s)*step(s,-10.0),step(u_length+10.0,s)*step(s,u_length+60.0));
  float enhanced = u_enhanced*zone*0.36;
  float depth = max(0.0,min(s+60.0,u_length+60.0-s));
  float spill = exp(-depth/19.0)*mix(0.06,0.7,u_day);
  float exterior = mix(0.025,0.82,u_day) + u_street*0.3;
  float adjustment=(texture(u_deviceLight,vec2(clamp((s+240.0)/(u_length+480.0),0.0,1.0),0.5)).r-128.0/255.0)*255.0/127.0;
  return clamp(mix(exterior,min(1.0,0.012+basic+enhanced+spill),inside)+adjustment,0.012,1.0);
}
`

const surfaceLightingShader = `
mat3 tunnelFrame(czm_materialInput inputValue) {
  vec3 n = normalize(inputValue.normalEC);
  vec3 px = dFdx(-inputValue.positionToEyeEC), py = dFdy(-inputValue.positionToEyeEC);
  vec2 tx = dFdx(inputValue.st), ty = dFdy(inputValue.st);
  vec3 t = cross(py,n)*tx.x + cross(n,px)*ty.x;
  vec3 b = cross(py,n)*tx.y + cross(n,px)*ty.y;
  t *= inversesqrt(max(dot(t,t),0.00000001));
  b *= inversesqrt(max(dot(b,b),0.00000001));
  return mat3(t,b,n);
}
vec3 shadeTunnel(czm_materialInput inputValue, czm_material material) {
  vec2 st = inputValue.st;
  float period = mix(16.0,8.0,step(1.5,u_basic));
  float along = period*0.5-mod(st.s+50.0+period*0.5,period);
#ifdef TUNNEL_WALL
  vec3 localLight = vec3(along,4.65-st.t,1.2);
#else
  vec3 localLight = vec3(along,sign(st.t)*4.2-st.t,4.45);
#endif
  mat3 frame = tunnelFrame(inputValue);
  vec3 light = normalize(frame*normalize(localLight));
  float inside = step(-60.0,st.s)*step(st.s,u_length+60.0);
  light = normalize(mix(czm_lightDirectionEC,light,inside));
  vec3 n = normalize(material.normal);
  float diffuse = max(dot(n,light),0.0);
  vec3 eye = normalize(inputValue.positionToEyeEC);
  vec3 halfVector = normalize(light+eye);
  float highlight = pow(max(dot(n,halfVector),0.0),material.shininess)*diffuse;
  float illumination = tunnelLight(st.s);
  return (material.diffuse*(0.52+0.58*diffuse) + material.specular*highlight)*illumination;
}
`

const surfaceFragmentShader = `
in vec3 v_positionEC;
in vec3 v_normalEC;
in vec2 v_st;
void main() {
  czm_materialInput inputValue;
  inputValue.normalEC = normalize(v_normalEC);
#ifdef FACE_FORWARD
  inputValue.normalEC = faceforward(inputValue.normalEC,normalize(v_positionEC),inputValue.normalEC);
#endif
  inputValue.positionToEyeEC = -v_positionEC;
  inputValue.st = v_st;
  czm_material material = czm_getMaterial(inputValue);
  out_FragColor = vec4(shadeLightSample(inputValue,material,shadeTunnel(inputValue,material)),material.alpha);
}
`

const textureShader = `
vec3 surfaceTexture(sampler2D image, vec2 uv) {
  return textureGrad(image,fract(uv),dFdx(uv),dFdy(uv)).rgb;
}
float surfaceJoint(float coordinate, float period, float width) {
  float distanceToJoint = abs(mod(coordinate+period*0.5,period)-period*0.5);
  float aa = max(fwidth(coordinate),0.001);
  return 1.0-smoothstep(width,width+aa,distanceToJoint);
}
`

const concreteShader = `
czm_material czm_getMaterial(czm_materialInput materialInput) {
  czm_material material = czm_getDefaultMaterial(materialInput);
  float sampleWeight = lightSampleWeight((u_eyeToSample*vec4(-materialInput.positionToEyeEC,1.0)).xyz);
  vec2 st = materialInput.st, uv = st/mix(4.2,3.2,sampleWeight);
  float joint = surfaceJoint(st.s,6.0,0.018);
  float panel = 1.0-smoothstep(2.40,2.44,st.t);
  float tiles = max(surfaceJoint(st.s,1.2,0.005),surfaceJoint(st.t,0.6,0.004));
  vec3 aggregate = surfaceTexture(u_image,uv);
  aggregate = mix(aggregate,mix(vec3(0.48,0.50,0.49),aggregate,0.28),sampleWeight);
  vec3 arm = surfaceTexture(u_arm,uv);
  vec3 normal = surfaceTexture(u_normal,uv)*2.0-1.0;
  normal.xy *= mix(mix(0.35,0.18,panel),mix(0.16,0.10,panel),sampleWeight);
  material.normal = normalize(tunnelFrame(materialInput)*normalize(normal));
  vec3 roof = mix(vec3(0.31,0.33,0.32),aggregate,mix(0.22,0.10,sampleWeight));
  vec3 color = mix(roof,aggregate-tiles*0.035,panel)-joint*0.065;
  float contact = mix(0.72,1.0,smoothstep(0.2,0.9,st.t));
  material.diffuse = color*mix(0.8,1.0,arm.r)*contact;
  material.specular = mix(0.025,0.12,panel)*(1.0-arm.g);
  material.shininess = mix(12.0,48.0,1.0-arm.g);
  material.alpha = clamp(u_opacity, 0.1, 1.0);
  return material;
}`

const asphaltShader = `
czm_material czm_getMaterial(czm_materialInput materialInput) {
  czm_material material = czm_getDefaultMaterial(materialInput);
  vec2 st = materialInput.st, uv = st/4.0;
  vec3 arm = surfaceTexture(u_arm,uv);
  vec3 normal = surfaceTexture(u_normal,uv)*2.0-1.0;
  normal.xy *= 0.38;
  material.normal = normalize(tunnelFrame(materialInput)*normalize(normal));
  material.diffuse = surfaceTexture(u_image,uv)*mix(0.82,1.0,arm.r);
  material.specular = (1.0-arm.g)*0.09;
  material.shininess = mix(8.0,32.0,1.0-arm.g);
  material.alpha = 1.0;
  return material;
}`

const curbShader = `
czm_material czm_getMaterial(czm_materialInput materialInput) {
  czm_material material = czm_getDefaultMaterial(materialInput);
  float stripe = step(0.5,fract(materialInput.st.s*1.35 + materialInput.st.t*2.1));
  vec3 color = mix(vec3(0.035,0.04,0.035),vec3(0.84,0.59,0.08),stripe);
  material.diffuse = color;
  material.alpha = 1.0;
  return material;
}`

const walkwayShader = `
czm_material czm_getMaterial(czm_materialInput materialInput) {
  czm_material material = czm_getDefaultMaterial(materialInput);
  vec2 st = materialInput.st;
  float isSide = step(1.5, st.t);
  vec2 uvTop = vec2(clamp(st.t, 0.002, 0.998), st.s / 0.85);
  vec2 uvSide = vec2(mix(0.22, 0.78, clamp(st.t - 2.0, 0.0, 1.0)), st.s / 0.85);
  vec3 topColor = textureGrad(u_image, vec2(uvTop.x, fract(uvTop.y)), dFdx(uvTop), dFdy(uvTop)).rgb;
  vec3 sideColor = textureGrad(u_image, vec2(uvSide.x, fract(uvSide.y)), dFdx(uvSide), dFdy(uvSide)).rgb * 0.9;
  material.diffuse = mix(topColor, sideColor, isSide) * 0.86;
  material.specular = 0.05;
  material.shininess = 18.0;
  material.alpha = 1.0;
  return material;
}`

function neutralLightImage(): string {
  const canvas = document.createElement('canvas')
  canvas.width = 1
  canvas.height = 1
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = 'rgb(128 128 128)'
  ctx.fillRect(0, 0, 1, 1)
  return canvas.toDataURL()
}

function createSurface(
  viewer: Viewer,
  positions: number[],
  uv: number[],
  indices: number[],
  shader: string,
  type: string,
  length: number,
  tube: number,
  opacity = 1,
  pickId?: string,
) {
  const attributes = new GeometryAttributes()
  attributes.position = new GeometryAttribute({
    componentDatatype: ComponentDatatype.DOUBLE,
    componentsPerAttribute: 3,
    values: new Float64Array(positions),
  })
  attributes.st = new GeometryAttribute({
    componentDatatype: ComponentDatatype.FLOAT,
    componentsPerAttribute: 2,
    values: new Float32Array(uv),
  })
  const geometry = GeometryPipeline.computeNormal(
    new Geometry({
      attributes,
      indices: new Uint32Array(indices),
      primitiveType: PrimitiveType.TRIANGLES,
      boundingSphere: BoundingSphere.fromVertices(positions),
    }),
  )
  const isLining = type === 'StudioConcreteLining'
  const isWalkway = type === 'StudioWalkway'
  const isTranslucent = isLining && opacity < 0.99
  const textureName = isLining ? 'wall' : type === 'StudioAsphalt' ? 'asphalt' : null
  const textureUniforms = textureName
    ? {
        u_image: `${import.meta.env.BASE_URL}textures/${textureName}-diff.jpg`,
        u_arm: `${import.meta.env.BASE_URL}textures/${textureName}-arm.jpg`,
        u_normal: `${import.meta.env.BASE_URL}textures/${textureName}-normal.jpg`,
      }
    : isWalkway
      ? {
          u_image: `${import.meta.env.BASE_URL}textures/jiangjungou/walkway-curb.jpg`,
        }
      : {}
  const shading =
    (textureName !== 'asphalt' && !isWalkway ? '#define TUNNEL_WALL\n' : '') +
    surfaceLightingShader +
    sampleLightingShader +
    (textureName ? textureShader : '')
  const material = new Material({
    fabric: {
      type,
      source: lightingShader + shading + shader,
      uniforms: {
        ...textureUniforms,
        ...sampleUniforms(),
        ...(isLining ? { u_opacity: Math.max(0.1, Math.min(1, opacity)) } : {}),
        u_deviceLight: neutralLightImage(),
        u_length: length,
        u_basic: 1,
        u_enhanced: 1,
        u_day: 1,
        u_street: 0,
      },
    },
    translucent: isTranslucent,
  })
  const primitive = viewer.scene.primitives.add(
    new Primitive({
      asynchronous: false,
      compressVertices: false,
      geometryInstances: new GeometryInstance({ id: pickId, geometry }),
      appearance: new MaterialAppearance({
        material,
        fragmentShaderSource: surfaceFragmentShader,
        materialSupport: MaterialAppearance.MaterialSupport.TEXTURED,
        translucent: isTranslucent,
        faceForward: true,
        closed: false,
      }),
    }),
  )
  return { material, primitive, tube, isLining }
}

export interface StudioTunnelInteriorOptions {
  /** 是否创建接触遮挡后处理（非活跃上下文隧道设为 false，避免与主隧道重复叠加） */
  enableContactOcclusion?: boolean
  /** 统一点击拾取 ID（供上下文隧道点击墙体/路面直接切换） */
  pickId?: string
}

export function addStudioTunnelInterior(
  viewer: Viewer,
  survey: TunnelSurvey,
  doc: TunnelSceneDocument,
  options: StudioTunnelInteriorOptions = {},
) {
  const materials: { material: Material; primitive: Primitive; tube: number; isLining: boolean }[] = []
  const walls: Primitive[] = []
  const allPrimitives: Primitive[] = []
  let groupVisible = true
  let wallsVisibleState = doc.wall.visible
  const passages = studioLayoutPassages(doc, survey)

  for (const tube of boreIndices(survey)) {
    const innerSide = studioBoreInnerSide(survey, tube)
    const stations = studioProjectStations(doc, survey, tube)
    const positions: number[] = []
    const uv: number[] = []
    const indices: number[] = []
    const cutPositions: number[] = []
    const cutUv: number[] = []

    const section = [
      [5.5, 0],
      [5.5, 2.5],
    ]
    for (let i = 1; i <= 40; i++) {
      const a = (i / 40) * Math.PI
      section.push([5.5 * Math.cos(a), 2.5 + 5.5 * Math.sin(a)])
    }
    section.push([-5.5, 0])

    const baseCount = stations.length * section.length
    stations.forEach((station, row) => {
      const negWidth = studioLayByWidthAt(station, doc, survey, tube, -1)
      const posWidth = studioLayByWidthAt(station, doc, survey, tube, 1)

      section.forEach(([y, z], column) => {
        // 左右两侧均可独立响应多个停车带的平滑加宽
        const lateral =
          y! - negWidth * ((1 - y! / 5.5) / 2) + posWidth * ((1 + y! / 5.5) / 2)
        const point = tunnelPoint(survey, tube, station, lateral, z!)
        positions.push(point.x, point.y, point.z)
        uv.push(station, z!)
        if (row === 0 || column === 0) return

        const mid = (station + stations[row - 1]!) / 2
        const vertical = column === 1 || column === section.length - 1
        const side = column === 1 ? 1 : -1
        const inner = side === innerSide
        const innerArch = (section[column]![0]! + section[column - 1]![0]!) * innerSide > 7
        const a = (row - 1) * section.length + column - 1
        const b = row * section.length + column - 1
        const passage =
          (vertical && inner) || innerArch
            ? passages.find(p => Math.abs(mid - p.station) < p.halfWidth)
            : undefined

        if (!passage) {
          indices.push(a, b, a + 1, a + 1, b, b + 1)
          return
        }

        const archHeight = (s: number) =>
          passage.height +
          passage.archRise * Math.sqrt(Math.max(0, 1 - ((s - passage.station) / passage.halfWidth) ** 2))
        const polygon = [a, b, b + 1, a + 1].map(index => ({
          index,
          distance: uv[index * 2 + 1]! - archHeight(uv[index * 2]!),
        }))
        const clipped: number[] = []
        for (let i = 0; i < polygon.length; i++) {
          const current = polygon[i]!
          const next = polygon[(i + 1) % polygon.length]!
          if (current.distance >= 0) clipped.push(current.index)
          if ((current.distance >= 0) !== (next.distance >= 0)) {
            const t = current.distance / (current.distance - next.distance)
            const index = baseCount + cutPositions.length / 3
            for (let axis = 0; axis < 3; axis++) {
              cutPositions.push(positions[current.index * 3 + axis]! * (1 - t) + positions[next.index * 3 + axis]! * t)
            }
            for (let axis = 0; axis < 2; axis++) {
              cutUv.push(uv[current.index * 2 + axis]! * (1 - t) + uv[next.index * 2 + axis]! * t)
            }
            clipped.push(index)
          }
        }
        for (let i = 1; i + 1 < clipped.length; i++) {
          indices.push(clipped[0]!, clipped[i]!, clipped[i + 1]!)
        }
      })
    })

    positions.push(...cutPositions)
    uv.push(...cutUv)
    const lining = createSurface(
      viewer,
      positions,
      uv,
      indices,
      concreteShader,
      'StudioConcreteLining',
      survey.length,
      tube,
      doc.wall.opacity,
      options.pickId,
    )
    materials.push(lining)
    walls.push(lining.primitive)
    allPrimitives.push(lining.primitive)

    // 沥青路面（支持起终点独立引道长度与多停车带平滑加宽）
    const { start: startApproach, end: endApproach } = resolveApproachLengths(doc.tunnel)
    const roadPositions: number[] = []
    const roadUv: number[] = []
    const roadIndices: number[] = []
    const roadStations = [-startApproach, ...stations, survey.length + endApproach]
    roadStations.forEach((station, row) => {
      for (const side of [-1, 1] as const) {
        const width = studioLayByWidthAt(station, doc, survey, tube, side)
        const lateral = side * (5.5 + width)
        const point = tunnelPoint(survey, tube, station, lateral, 0.2)
        roadPositions.push(point.x, point.y, point.z)
        roadUv.push(station, lateral)
      }
      if (row) {
        const a = (row - 1) * 2
        roadIndices.push(a, a + 2, a + 1, a + 1, a + 2, a + 3)
      }
    })
    const roadSurf = createSurface(
      viewer,
      roadPositions,
      roadUv,
      roadIndices,
      asphaltShader,
      'StudioAsphalt',
      survey.length,
      tube,
      1,
      options.pickId,
    )
    materials.push(roadSurf)
    allPrimitives.push(roadSurf.primitive)

    // 两侧黄黑警示路缘石
    for (const side of [-1, 1] as const) {
      const curbPositions: number[] = []
      const curbUv: number[] = []
      const curbIndices: number[] = []
      stations.forEach((station, row) => {
        const width = studioLayByWidthAt(station, doc, survey, tube, side)
        for (const z of [0.22, 0.49]) {
          const point = tunnelPoint(survey, tube, station, side * (4.5 + width), z)
          curbPositions.push(point.x, point.y, point.z)
          curbUv.push(station, z)
        }
        if (!row) return
        const mid = (station + stations[row - 1]!) / 2
        if (side === innerSide && passages.some(p => Math.abs(mid - p.station) < p.halfWidth + 0.1)) return
        const a = (row - 1) * 2
        curbIndices.push(a, a + 2, a + 1, a + 1, a + 2, a + 3)
      })
      const curbSurf = createSurface(
        viewer,
        curbPositions,
        curbUv,
        curbIndices,
        curbShader,
        'StudioHazardCurb',
        survey.length,
        tube,
        1,
        options.pickId,
      )
      materials.push(curbSurf)
      allPrimitives.push(curbSurf.primitive)

      // 两侧检修道路沿（使用将军沟隧道预制混凝土盖板贴图，顶面完整铺贴左右压边与横缝，立面与端面匹配混凝土纹理）
      const walkwayRuns: number[][] = []
      let currentRun: number[] = []
      for (let i = 1; i < stations.length; i++) {
        const s0 = stations[i - 1]!
        const s1 = stations[i]!
        const mid = (s0 + s1) / 2
        const opening = side === innerSide && passages.some(p => Math.abs(mid - p.station) < p.halfWidth)
        if (!opening) {
          if (currentRun.length === 0) currentRun.push(s0)
          currentRun.push(s1)
        } else if (currentRun.length > 0) {
          walkwayRuns.push(currentRun)
          currentRun = []
        }
      }
      if (currentRun.length > 0) walkwayRuns.push(currentRun)

      if (walkwayRuns.length > 0) {
        const walkwayPositions: number[] = []
        const walkwayUv: number[] = []
        const walkwayIndices: number[] = []
        const yTopInner = 4.49
        const yTopOuter = 5.49
        const yLowerInner = 4.515
        const zBottom = 0.2
        const zLip = 0.485
        const zTop = 0.525

        const pushStrip = (
          run: number[],
          latA: number,
          zA: number,
          tA: number,
          latB: number,
          zB: number,
          tB: number,
        ) => {
          const base = walkwayPositions.length / 3
          run.forEach((station, row) => {
            const width = studioLayByWidthAt(station, doc, survey, tube, side)
            const ptA = tunnelPoint(survey, tube, station, side * (latA + width), zA)
            const ptB = tunnelPoint(survey, tube, station, side * (latB + width), zB)
            walkwayPositions.push(ptA.x, ptA.y, ptA.z, ptB.x, ptB.y, ptB.z)
            walkwayUv.push(station, tA, station, tB)
            if (row > 0) {
              const a = base + (row - 1) * 2
              walkwayIndices.push(a, a + 2, a + 1, a + 1, a + 2, a + 3)
            }
          })
        }

        const pushEndCap = (station: number) => {
          const width = studioLayByWidthAt(station, doc, survey, tube, side)
          const base = walkwayPositions.length / 3
          const p0 = tunnelPoint(survey, tube, station, side * (4.5 + width), zBottom)
          const p1 = tunnelPoint(survey, tube, station, side * (yTopOuter + width), zBottom)
          const p2 = tunnelPoint(survey, tube, station, side * (yTopOuter + width), zTop)
          const p3 = tunnelPoint(survey, tube, station, side * (4.5 + width), zTop)
          walkwayPositions.push(p0.x, p0.y, p0.z, p1.x, p1.y, p1.z, p2.x, p2.y, p2.z, p3.x, p3.y, p3.z)
          // 横向附加轻微桩号渐变以保证端面切空间非退化，同时采样中心混凝土纹理
          walkwayUv.push(station, 2.0, station + 0.6, 2.0, station + 0.6, 2.85, station, 2.85)
          walkwayIndices.push(base, base + 1, base + 2, base, base + 2, base + 3)
        }

        for (const run of walkwayRuns) {
          // 1. 路沿顶面：u = 0..1 映射整幅将军沟预制盖板（含左右压边条）
          pushStrip(run, yTopInner, zTop, 0.0, yTopOuter, zTop, 1.0)
          // 2. 内侧顶帽檐口立面（压在黄黑路缘石上方，形成立体厚度）
          pushStrip(run, yTopInner, zLip, 2.0, yTopInner, zTop, 2.18)
          // 3. 内侧下部背板（略微退后于黄黑条纹，避免重叠闪烁）
          pushStrip(run, yLowerInner, zBottom, 2.0, yLowerInner, zLip, 2.85)
          // 4. 首尾端头封口立面（洞口与横洞开口断面）
          pushEndCap(run[0]!)
          pushEndCap(run[run.length - 1]!)
        }

        const walkwaySurf = createSurface(
          viewer,
          walkwayPositions,
          walkwayUv,
          walkwayIndices,
          walkwayShader,
          'StudioWalkway',
          survey.length,
          tube,
          1,
          options.pickId,
        )
        materials.push(walkwaySurf)
        allPrimitives.push(walkwaySurf.primitive)
      }
    }
  }

  const sample = lightSampleRange(survey.length)
  const sampleInverse = Matrix4.inverse(
    surveyFrameAt(survey, sample.start, tunnelPoint(survey, 0, sample.start)),
    new Matrix4(),
  )
  const eyeToSample = new Matrix4()
  const ownsOcclusion = options.enableContactOcclusion !== false && materials.some(item => item.tube === 0)
  const occlusion = ownsOcclusion ? addTunnelContactOcclusion(viewer) : undefined

  const removeSampleFrame = viewer.scene.preRender.addEventListener(() => {
    Matrix4.multiply(sampleInverse, viewer.camera.inverseViewMatrix, eyeToSample)
    for (const { material, tube } of materials) {
      if (tube === 0) material.uniforms.u_eyeToSample = eyeToSample
    }
    if (occlusion) {
      const projected = survey.projectWorldPoint?.(viewer.camera.positionWC, 0)
      if (projected) {
        const along = projected.station - sample.start
        const edge = Math.max(0, Math.min(1, along / 8, (sample.length - along) / 8))
        occlusion.enabled =
          edge > 0 && Math.abs(projected.lateral) < 12 && projected.height > 0 && projected.height < 12 && walls.some(wall => wall.show)
        occlusion.uniforms.intensity = 1.2 * edge * edge * (3 - 2 * edge)
      } else {
        const camera = Matrix4.getTranslation(eyeToSample, new Cartesian3())
        const edge = Math.max(0, Math.min(1, camera.x / 8, (sample.length - camera.x) / 8))
        const height = camera.z - (camera.x * survey.grade) / 100
        occlusion.enabled = edge > 0 && Math.abs(camera.y) < 12 && height > 0 && height < 12 && walls.some(wall => wall.show)
        occlusion.uniforms.intensity = 1.2 * edge * edge * (3 - 2 * edge)
      }
    }
  })

  function update(state: SystemsState, devices: SceneDevice[] = []): void {
    const lights = sampleLights(
      devices,
      state,
      0,
      sample.length,
      device =>
        Matrix4.multiplyByPoint(
          sampleInverse,
          device.position ?? tunnelPoint(survey, device.tube, device.station, device.lateral, device.height),
          new Cartesian3(),
        ),
      basicSpacing(survey.project?.section),
    )
    for (const { material, tube } of materials) {
      if (tube === 0) {
        material.uniforms.u_sampleEnabled = Number(devices.length > 0)
        material.uniforms.u_sampleLength = sample.length
        material.uniforms.u_sampleStart = sample.start
        for (let i = 0; i < SAMPLE_LIGHT_LIMIT; i++) {
          const light = lights[i]
          material.uniforms[`u_sampleLamp${i}`] = light ? new Cartesian4(light.x, light.y, light.z, light.power) : new Cartesian4()
        }
      }
    }

    const baseline = { ...state, devices: {} }
    const adjustments = survey.tubes.map((_, tube) => {
      const canvas = document.createElement('canvas')
      canvas.width = Math.ceil((survey.length + 480) / 2)
      canvas.height = 1
      const ctx = canvas.getContext('2d')!
      const pixels = ctx.createImageData(canvas.width, 1)
      for (let x = 0; x < canvas.width; x++) {
        const s = (x / canvas.width) * (survey.length + 480) - 240
        const delta = illuminationAt(s, survey.length, state, tube) - illuminationAt(s, survey.length, baseline, tube)
        const value = Math.round(128 + 127 * delta)
        pixels.data.set([value, value, value, 255], x * 4)
      }
      ctx.putImageData(pixels, 0, 0)
      return canvas.toDataURL()
    })
    for (const { material, tube } of materials) {
      material.uniforms.u_deviceLight = adjustments[tube] ?? adjustments[0]
      Object.assign(material.uniforms, {
        u_basic: state.basic === 'off' ? 0 : state.basic === 'all' ? 2 : 1,
        u_enhanced: Number(state.enhanced),
        u_day: Number(state.environment === 'day'),
        u_street: Number(state.street),
      })
    }
    viewer.scene.requestRender()
  }

  update(initialSystems)

  /** 根据场景中布设的基本照明 / 加强应急照明设备，实时计算沿洞壁与路面的局部照度增益 */
  function setStudioLights(studioDevices: readonly TunnelDeviceItem[]): void {
    const activeLamps = studioDevices.filter(
      d => d.visible && (d.kind === 'basic_light' || d.kind === 'enhanced_light'),
    )
    const width = Math.max(16, Math.ceil((survey.length + 480) / 2))
    const boreTextures = new Map<number, string>()

    for (const tube of boreIndices(survey)) {
      const boreId = survey.project?.bores[tube]?.id
      const tubeLamps = activeLamps
        .filter(d => !boreId || d.boreId === boreId)
        .map(d => ({ station: d.station, ...resolveLightOpticalParams(d) }))
        .filter(l => l.intensity > 0.01)

      if (tubeLamps.length === 0) {
        boreTextures.set(tube, neutralLightImage())
        continue
      }

      const canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = 1
      const ctx = canvas.getContext('2d')!
      const pixels = ctx.createImageData(width, 1)
      for (let x = 0; x < width; x++) {
        const s = (x / width) * (survey.length + 480) - 240
        let boost = 0
        for (const lamp of tubeLamps) {
          const sigma = Math.max(2.5, lamp.range * 0.55)
          const dist = s - lamp.station
          if (Math.abs(dist) > sigma * 3.5) continue
          boost += lamp.intensity * 0.42 * Math.exp(-(dist * dist) / (2 * sigma * sigma))
        }
        const delta = Math.min(0.95, boost)
        const value = Math.round(128 + 127 * delta)
        pixels.data.set([value, value, value, 255], x * 4)
      }
      ctx.putImageData(pixels, 0, 0)
      boreTextures.set(tube, canvas.toDataURL())
    }

    for (const { material, tube } of materials) {
      material.uniforms.u_deviceLight = boreTextures.get(tube) ?? neutralLightImage()
    }
    viewer.scene.requestRender()
  }

  setStudioLights(doc.devices ?? [])

  return {
    setLighting: update,
    setStudioLights,
    dispose() {
      removeSampleFrame()
      if (!viewer.isDestroyed()) {
        for (const prim of allPrimitives) {
          if (viewer.scene.primitives.contains(prim)) {
            viewer.scene.primitives.remove(prim)
          }
        }
        if (occlusion) {
          viewer.scene.postProcessStages.remove(occlusion)
        }
      }
    },
    setVisible(visible: boolean) {
      groupVisible = visible
      for (const prim of allPrimitives) {
        const isWall = walls.includes(prim)
        prim.show = visible && (!isWall || wallsVisibleState)
      }
      viewer.scene.requestRender()
    },
    setWallsVisible(visible: boolean) {
      wallsVisibleState = visible
      for (const wall of walls) wall.show = groupVisible && visible
      viewer.scene.requestRender()
    },
    setWallOpacity(opacity: number) {
      const clamped = Math.max(0.1, Math.min(1, opacity))
      for (const item of materials) {
        if (item.isLining) {
          item.material.uniforms.u_opacity = clamped
        }
      }
      viewer.scene.requestRender()
    },
  }
}
