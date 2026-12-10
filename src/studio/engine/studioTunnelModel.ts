// @env browser
/**
 * 新路由隧道整体模型组装模块（基于原版 src/engines/tunnelModel.ts 独立复制并重构）
 *
 * 分层热更新能力：
 * - rebuildCanopies：仅重建防雨棚实体（毫秒级，不重载洞口 GLB）
 * - rebuildInterior：仅重建隧道内壁 PBR、多停车带加宽与横洞拱体（不重载洞口 GLB）
 * - applyPortalNames：仅刷新洞口拱形门头题字
 * - 隐藏山体环境时自动切换为与隧道底板绝对共面的 CAD 参考网格地面，彻底消除高程视差。
 */
import {
  BoundingSphere,
  Cartesian3,
  ClippingPolygon,
  ClippingPolygonCollection,
  Color,
  ComponentDatatype,
  Geometry,
  GeometryAttribute,
  GeometryAttributes,
  GeometryInstance,
  GeometryPipeline,
  Material,
  MaterialAppearance,
  Primitive,
  PrimitiveType,
} from 'cesium'
import type { Viewer } from 'cesium'
import type { TunnelSurvey } from '../../types/tunnel'
import { boreLength, mouthName, type TunnelProject } from '../../engines/projectConfig'
import { boreIndices } from '../../engines/projectSurvey'
import { sceneResources } from '../../engines/sceneResources'
import type { PortalArchConfig, TunnelBoreConfig, TunnelSceneDocument } from '../schema/tunnelSchema'
import type { TunnelDeviceItem } from '../devices/deviceSchema'
import { resolveApproachLengths } from '../geometry/alignmentMath'
import { buildCenterlineAlignment } from '../geometry/centerlineMath'
import { addStudioCanopies } from './studioCanopy'
import { addStudioPortalSite } from './studioPortalSite'
import type { PortalExcavationBox } from './studioPortalExcavation'
import { addStudioTunnelInterior } from './studioTunnelInterior'
import { addStudioTunnelDetails } from './studioTunnelDetails'

const CONTACT_OCCLUSION_STAGE_NAME = 'tunnel-contact-occlusion'

export type StudioEnvironmentMode = 'grid' | 'terrain' | 'translucent'

export interface StudioTunnelModelHandle {
  clippingSupported: boolean
  getExcavations: () => ClippingPolygon[]
  getExcavationBoxes: () => PortalExcavationBox[]
  setWallsVisible: (visible: boolean) => void
  setWallOpacity: (opacity: number) => void
  setStudioLights: (devices: readonly TunnelDeviceItem[]) => void
  setEnvironmentMode: (mode: StudioEnvironmentMode) => void
  setDaylight: (isDay: boolean) => void
  setAtmosphereLighting: (environment: 'day' | 'night' | 'fog', streetLightsOn: boolean) => void
  setUnderground: (enabled: boolean) => void
  applyPortalNames: (
    project: TunnelProject,
    textColor?: string,
    portalArch?: PortalArchConfig,
    bores?: readonly TunnelBoreConfig[],
  ) => void
  rebuildCanopies: (survey: TunnelSurvey, doc: TunnelSceneDocument) => void
  rebuildInterior: (survey: TunnelSurvey, doc: TunnelSceneDocument) => void
  dispose: () => void
}

function clearStaleContactOcclusionStage(viewer: Viewer): void {
  if (viewer.isDestroyed()) return
  const stages = viewer.scene.postProcessStages
  for (let i = stages.length - 1; i >= 0; i--) {
    const stage = stages.get(i)
    if (stage?.name === CONTACT_OCCLUSION_STAGE_NAME) {
      stages.remove(stage)
    }
  }
}

/**
 * 构建与隧道底板完全共面（z = -0.02 m，沿弯曲中线与纵坡贴合）的程序化 CAD 参考网格地面：
 * - 次网格 5 m、主网格 25 m，边缘径向柔和淡出；
 * - 弯曲隧道下沿中线分段扫掠铺设，网格主轴严格跟随中线弯曲，彻底消除视差与穿模。
 */
function createTunnelFloorReferenceGrid(viewer: Viewer, survey: TunnelSurvey, doc: TunnelSceneDocument): Primitive {
  const { start: startApproach, end: endApproach } = resolveApproachLengths(doc.tunnel)
  const minS = -(startApproach + 60)
  const maxS = survey.length + endApproach + 60
  const maxOffset = survey.project
    ? survey.project.bores.reduce((acc, b) => Math.max(acc, Math.abs(b.offset)), 12)
    : 12
  // 弯道下控制参考网格半宽不超过曲率半径的 65%，避免内弯自交折叠
  const maxSafeHalfW =
    survey.isCurved && Number.isFinite(survey.minCurveRadius)
      ? Math.max(60, (survey.minCurveRadius ?? 400) * 0.62)
      : 280
  const halfW = Math.min(maxSafeHalfW, Math.max(140, maxOffset + 180))
  const z = -0.02

  // 始终沿本座隧道自身中线与端点切线延展铺设参考网格，避免洞门外被相邻连接段的弯道或纵坡折弯
  const selfAlignment = buildCenterlineAlignment(
    doc.tunnel.startPoint,
    doc.tunnel.endPoint,
    doc.tunnel.controlPoints,
    4,
  )
  const centerPoint = (s: number, lateral: number): Cartesian3 => {
    const ecef = selfAlignment.pointEcefAt(s, lateral, z)
    return new Cartesian3(ecef.x, ecef.y, ecef.z)
  }

  const stripStep = survey.isCurved ? 16 : Math.max(80, maxS - minS)
  const sValues: number[] = []
  for (let s = minS; s < maxS; s += stripStep) {
    sValues.push(s)
  }
  sValues.push(maxS)

  const positions: number[] = []
  const uvs: number[] = []
  const indices: number[] = []

  sValues.forEach((s, row) => {
    const leftPt = centerPoint(s, -halfW)
    const rightPt = centerPoint(s, halfW)
    positions.push(leftPt.x, leftPt.y, leftPt.z, rightPt.x, rightPt.y, rightPt.z)
    uvs.push(s, -halfW, s, halfW)
    if (row > 0) {
      const a = (row - 1) * 2
      const b = row * 2
      indices.push(a, b, a + 1, a + 1, b, b + 1)
    }
  })

  const attributes = new GeometryAttributes()
  attributes.position = new GeometryAttribute({
    componentDatatype: ComponentDatatype.DOUBLE,
    componentsPerAttribute: 3,
    values: new Float64Array(positions),
  })
  attributes.st = new GeometryAttribute({
    componentDatatype: ComponentDatatype.FLOAT,
    componentsPerAttribute: 2,
    values: new Float32Array(uvs),
  })

  const geometry = GeometryPipeline.computeNormal(
    new Geometry({
      attributes,
      indices: new Uint32Array(indices),
      primitiveType: PrimitiveType.TRIANGLES,
      boundingSphere: BoundingSphere.fromVertices(positions),
    }),
  )

  const material = new Material({
    fabric: {
      type: 'StudioFloorReferenceGrid',
      uniforms: {
        u_midS: (minS + maxS) * 0.5,
        u_halfS: (maxS - minS) * 0.5,
        u_halfW: halfW,
      },
      source: `
        float gridLine(vec2 coord, float spacing, float thickness) {
          vec2 p = coord / spacing;
          vec2 grid = abs(fract(p - 0.5) - 0.5) / max(fwidth(p), vec2(0.0005));
          float d = min(grid.x, grid.y);
          return 1.0 - smoothstep(thickness, thickness + 1.1, d);
        }
        czm_material czm_getMaterial(czm_materialInput materialInput) {
          czm_material m = czm_getDefaultMaterial(materialInput);
          vec2 st = materialInput.st;
          float minor = gridLine(st, 5.0, 0.55);
          float major = gridLine(st, 25.0, 0.85);
          float axisY = 1.0 - smoothstep(0.35, 1.35, abs(st.t) / max(fwidth(st.t), 0.01));
          float axisX = 1.0 - smoothstep(0.35, 1.35, abs(st.s) / max(fwidth(st.s), 0.01));

          vec3 baseColor = vec3(0.055, 0.082, 0.135);
          vec3 minorColor = vec3(0.14, 0.22, 0.34);
          vec3 majorColor = vec3(0.24, 0.39, 0.58);
          vec3 color = mix(baseColor, minorColor, minor * 0.65);
          color = mix(color, majorColor, major * 0.9);
          color = mix(color, vec3(0.35, 0.68, 0.98), axisY * 0.75);
          color = mix(color, vec3(0.92, 0.45, 0.38), axisX * 0.75);

          float edgeS = smoothstep(1.0, 0.78, abs(st.s - u_midS) / u_halfS);
          float edgeW = smoothstep(1.0, 0.75, abs(st.t) / u_halfW);
          float fade = edgeS * edgeW;

          m.diffuse = vec3(0.0);
          m.emission = color;
          m.alpha = clamp(fade * 0.96, 0.0, 1.0);
          return m;
        }
      `,
    },
    translucent: true,
  })

  const primitive = viewer.scene.primitives.add(
    new Primitive({
      asynchronous: false,
      compressVertices: false,
      geometryInstances: new GeometryInstance({ geometry }),
      appearance: new MaterialAppearance({
        material,
        materialSupport: MaterialAppearance.MaterialSupport.TEXTURED,
        translucent: true,
        faceForward: true,
        closed: false,
      }),
    }),
  )
  return primitive
}

function createSingleBoreModel(viewer: Viewer, survey: TunnelSurvey, doc: TunnelSceneDocument) {
  const scope = sceneResources(viewer)
  const interior = addStudioTunnelInterior(viewer, survey, doc)
  const details = addStudioTunnelDetails(viewer, survey, doc)
  scope.capture()

  return {
    setWallsVisible(visible: boolean) {
      interior.setWallsVisible(visible)
      details.setWallsVisible(visible)
    },
    setWallOpacity(opacity: number) {
      interior.setWallOpacity(opacity)
    },
    setStudioLights(devices: readonly TunnelDeviceItem[]) {
      interior.setStudioLights(devices)
    },
    dispose() {
      interior.dispose()
      details.dispose()
      scope.dispose()
    },
  }
}

export interface StudioTunnelModelPortalOptions {
  /** 起点端接隧道群连接段时隐藏烘焙的洞外联络通道 */
  startHideCrossover?: boolean
  /** 终点端接隧道群连接段时隐藏烘焙的洞外联络通道 */
  endHideCrossover?: boolean
  /** 起点端接 0m 分界门楼时跳过独立拱门，由连拱分界门楼统一衔接 */
  skipStartPortal?: boolean
  /** 终点端接 0m 分界门楼时跳过独立拱门，由连拱分界门楼统一衔接 */
  skipEndPortal?: boolean
}

export async function buildStudioTunnelModel(
  viewer: Viewer,
  survey: TunnelSurvey,
  doc: TunnelSceneDocument,
  initialEnvironment: StudioEnvironmentMode = 'grid',
  portalOptions: StudioTunnelModelPortalOptions = {},
): Promise<StudioTunnelModelHandle> {
  clearStaleContactOcclusionStage(viewer)

  const makeBoreSurvey = (s: TunnelSurvey, tubeIndex: number): TunnelSurvey => ({
    ...s,
    length: s.project ? boreLength(s.project.bores[tubeIndex]!) : s.length,
    tubeIndices: [tubeIndex],
  })

  let wallsVisible = doc.wall.visible
  let wallOpacity = doc.wall.opacity
  let currentEnvMode: StudioEnvironmentMode = initialEnvironment
  let boreHandles = boreIndices(survey).map(i => createSingleBoreModel(viewer, makeBoreSurvey(survey, i), doc))
  let canopies = addStudioCanopies(viewer, survey, doc)
  let referenceGrid = createTunnelFloorReferenceGrid(viewer, survey, doc)

  const siteScope = sceneResources(viewer)
  const portalEnds: Array<0 | 1> = []
  if (!portalOptions.skipStartPortal) portalEnds.push(0)
  if (!portalOptions.skipEndPortal) portalEnds.push(1)
  let sites: Array<{ end: 0 | 1; site: Awaited<ReturnType<typeof addStudioPortalSite>> }>
  try {
    sites = await Promise.all(
      portalEnds.map(async end => ({
        end,
        site: await addStudioPortalSite(viewer, survey, end, {
          hideCrossover: end === 0 ? portalOptions.startHideCrossover : portalOptions.endHideCrossover,
          facadeTexture: doc.tunnel.portalArch.facadeTexture,
        }),
      })),
    )
    siteScope.capture()
  } catch (error) {
    viewer.scene.primitives.remove(referenceGrid)
    canopies.dispose()
    boreHandles.forEach(handle => handle.dispose())
    siteScope.dispose()
    clearStaleContactOcclusionStage(viewer)
    throw error
  }

  const clippingSupported = ClippingPolygonCollection.isSupported(viewer.scene)

  function applyEnvironmentMode(mode: StudioEnvironmentMode): void {
    currentEnvMode = mode
    const showGlobe = mode !== 'grid'
    const showMountain = mode === 'terrain' && clippingSupported
    sites.forEach(({ site }) => site.setUnderground(!showMountain))
    referenceGrid.show = !showGlobe
    viewer.scene.globe.show = showGlobe
    if (viewer.scene.skyAtmosphere) viewer.scene.skyAtmosphere.show = showGlobe
    if (viewer.scene.skyBox) viewer.scene.skyBox.show = showGlobe
    viewer.scene.backgroundColor = Color.fromCssColorString('#0b1220')

    if (mode === 'terrain' && clippingSupported) {
      viewer.scene.globe.depthTestAgainstTerrain = true
      viewer.scene.globe.translucency.enabled = false
      viewer.scene.globe.clippingPolygons = new ClippingPolygonCollection({
        polygons: sites.flatMap(({ site }) => site.excavations),
      })
    } else if (mode === 'translucent' || (mode === 'terrain' && !clippingSupported)) {
      viewer.scene.globe.depthTestAgainstTerrain = false
      viewer.scene.globe.translucency.enabled = true
      viewer.scene.globe.translucency.frontFaceAlpha = 0.25
      viewer.scene.globe.translucency.backFaceAlpha = 0.25
      if (clippingSupported) {
        viewer.scene.globe.clippingPolygons = new ClippingPolygonCollection()
      }
    } else {
      viewer.scene.globe.depthTestAgainstTerrain = false
      viewer.scene.globe.translucency.enabled = false
      if (clippingSupported) {
        viewer.scene.globe.clippingPolygons = new ClippingPolygonCollection()
      }
    }
    viewer.scene.requestRender()
  }

  applyEnvironmentMode(initialEnvironment)

  return {
    clippingSupported,
    getExcavations: () => sites.flatMap(({ site }) => site.excavations),
    getExcavationBoxes: () =>
      sites
        .map(({ site }) => site.excavationBox)
        .filter((box): box is PortalExcavationBox => box !== null),
    setWallsVisible(visible: boolean) {
      wallsVisible = visible
      boreHandles.forEach(handle => handle.setWallsVisible(visible))
      viewer.scene.requestRender()
    },
    setWallOpacity(opacity: number) {
      wallOpacity = opacity
      boreHandles.forEach(handle => handle.setWallOpacity(opacity))
      viewer.scene.requestRender()
    },
    setStudioLights(devices: readonly TunnelDeviceItem[]) {
      boreHandles.forEach(handle => handle.setStudioLights(devices))
      viewer.scene.requestRender()
    },
    setEnvironmentMode(mode: StudioEnvironmentMode) {
      applyEnvironmentMode(mode)
    },
    setAtmosphereLighting(environment: 'day' | 'night' | 'fog', streetLightsOn: boolean) {
      sites.forEach(({ site }) =>
        site.setLighting({
          environment,
          street: streetLightsOn,
          basic: true,
          enhanced: true,
          fans: false,
          fire: false,
          incident: 'none',
          incidentTube: 0,
          devices: {},
        } as unknown as Parameters<typeof site.setLighting>[0]),
      )
      viewer.scene.requestRender()
    },
    setDaylight(isDay: boolean) {
      sites.forEach(({ site }) =>
        site.setLighting({
          environment: isDay ? 'day' : 'night',
          street: !isDay,
          basic: true,
          enhanced: true,
          fans: false,
          fire: false,
          incident: 'none',
          incidentTube: 0,
          devices: {},
        } as unknown as Parameters<typeof site.setLighting>[0]),
      )
      viewer.scene.requestRender()
    },
    setUnderground(enabled: boolean) {
      applyEnvironmentMode(enabled ? 'grid' : 'terrain')
    },
    applyPortalNames(
      project: TunnelProject,
      textColor?: string,
      portalArch?: PortalArchConfig,
      bores?: readonly TunnelBoreConfig[],
    ) {
      sites.forEach(({ end, site }) => {
        const boreImageUrls = project.bores.map(bore => {
          const matched = bores?.find(item => item.id === bore.id)
          return end === 0 ? matched?.startPortalImageUrl : matched?.endPortalImageUrl
        })
        site.setNames(
          project.bores.map(bore => mouthName(project, bore.id, end)),
          {
            textColor,
            portalArch,
            boreImageUrls,
          },
        )
      })
    },
    rebuildCanopies(nextSurvey: TunnelSurvey, nextDoc: TunnelSceneDocument) {
      canopies.dispose()
      canopies = addStudioCanopies(viewer, nextSurvey, nextDoc)
      viewer.scene.requestRender()
    },
    rebuildInterior(nextSurvey: TunnelSurvey, nextDoc: TunnelSceneDocument) {
      boreHandles.forEach(handle => handle.dispose())
      clearStaleContactOcclusionStage(viewer)
      boreHandles = boreIndices(nextSurvey).map(i =>
        createSingleBoreModel(viewer, makeBoreSurvey(nextSurvey, i), nextDoc),
      )
      boreHandles.forEach(handle => {
        handle.setWallsVisible(wallsVisible)
        handle.setWallOpacity(wallOpacity)
        handle.setStudioLights(nextDoc.devices ?? [])
      })
      if (!viewer.isDestroyed()) {
        if (viewer.scene.primitives.contains(referenceGrid)) {
          viewer.scene.primitives.remove(referenceGrid)
        }
        referenceGrid = createTunnelFloorReferenceGrid(viewer, nextSurvey, nextDoc)
        referenceGrid.show = currentEnvMode === 'grid'
      }
      viewer.scene.requestRender()
    },
    dispose() {
      if (!viewer.isDestroyed()) {
        viewer.scene.primitives.remove(referenceGrid)
        viewer.scene.globe.show = true
      }
      canopies.dispose()
      boreHandles.forEach(handle => handle.dispose())
      sites.forEach(({ site }) => site.dispose())
      siteScope.dispose()
      clearStaleContactOcclusionStage(viewer)
      if (!viewer.isDestroyed() && clippingSupported) {
        viewer.scene.globe.clippingPolygons = new ClippingPolygonCollection()
      }
    },
  }
}
