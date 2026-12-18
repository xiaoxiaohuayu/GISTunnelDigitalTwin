// @env browser
/**
 * 隧道场景编辑器 Cesium 引擎（基于原版高保真渲染管线 + 三级局部热更新 + 3D Gizmo 拖拽）
 *
 * 更新分级策略：
 * 1. 轻量级（< 5ms）：防雨棚、入口标牌、洞口交通标志、洞口题字、墙体显隐 —— 仅局部刷新对应实体；
 * 2. 内部结构级（~20ms）：紧急停车带、人行横洞、车行横洞 —— 仅重建隧道内壁与细部，不重载洞口 GLB；
 * 3. 全量结构级：起止经纬度、洞筒数量/车道、洞口外联络通道 —— 串行重建洞口 GLB 并保持相机视角。
 */
import {
  BoundingSphere,
  Cartesian2,
  Cartesian3,
  Cartographic,
  CesiumTerrainProvider,
  ClippingPolygonCollection,
  Color,
  createWorldImageryAsync,
  createWorldTerrainAsync,
  EllipsoidTerrainProvider,
  HeadingPitchRange,
  ImageryLayer,
  Ion,
  IonWorldImageryStyle,
  Matrix4,
  SceneTransforms,
  ScreenSpaceEventHandler,
  ScreenSpaceEventType,
  SingleTileImageryProvider,
  UrlTemplateImageryProvider,
  VerticalOrigin,
  Viewer,
  WebMapServiceImageryProvider,
  WebMapTileServiceImageryProvider,
  Math as CesiumMath,
} from 'cesium'
import type { Entity } from 'cesium'
import type { ImageryProvider, TerrainProvider } from 'cesium'
import { loadRuntimeConfig, type ImageryConfig, type TerrainConfig } from '../../config/runtimeConfig'
import type { TunnelSurvey } from '../../types/tunnel'
import { boreIndices, surveyFrameAt, surveyHeadingAt } from '../../engines/projectSurvey'
import { PORTAL_EXTENSION, tunnelPoint } from '../../engines/tunnelDetails'
import { addCameraGuard } from '../../engines/cameraGuard'
import { addTunnelOrbitController, type TunnelOrbitController } from '../../engines/tunnelOrbitController'
import { createStudioTransformGizmo, type StudioGizmoMode } from './studioTransformGizmo'
import {
  createStudioSelectionHighlight,
  type SelectionHighlightTone,
  type StudioSelectionHighlightHandle,
} from './studioSelectionHighlight'
import type { GeoPoint, TunnelFacilityItem, TunnelSceneDocument } from '../schema/tunnelSchema'
import type { TunnelDeviceItem } from '../devices/deviceSchema'
import { buildCenterlineAlignment, type CenterlineAlignment } from '../geometry/centerlineMath'
import {
  calibrateTunnelGroupToTerrain,
  inspectTunnelGroupTerrainProfile,
  type CalibratedGroupTerrainResult,
  type GroupTerrainInspectionResult,
} from './studioTerrainProfile'
import { createFlattenedTerrainProvider } from './studioTerrainFlattener'
import {
  createStudioPortalWindowController,
  type StudioPortalWindowController,
} from './studioPortalWindow'
import {
  buildCorridorsSignature,
  extractTunnelGroupFlattenCorridors,
} from '../geometry/terrainFlattenMath'
import {
  createStudioRoamingController,
  type RoamingScope,
  type RoamingStateSnapshot,
  type RoamingViewHeightMode,
  type StudioRoamingController,
} from './studioRoamingController'

export type { RoamingScope, RoamingStateSnapshot, RoamingViewHeightMode }
import {
  CENTERLINE_CP_PICK_PREFIX,
  CENTERLINE_INSERT_PICK_PREFIX,
  createStudioCenterlineEditor,
  type CenterlinePointKey,
  type StudioCenterlineEditorHandle,
} from './studioCenterlineEditor'
import {
  addStudioTunnelGroupContext,
  GROUP_CONNECTOR_DEVICE_PREFIX,
  GROUP_CONNECTOR_FACILITY_PREFIX,
  GROUP_CONNECTOR_PICK_PREFIX,
  GROUP_TUNNEL_PICK_PREFIX,
  isPortalDividerConnector,
  type StudioTunnelGroupHandle,
} from './studioTunnelGroupRenderer'
import {
  buildConnectorVirtualDocument,
  resolveConnectorGeometry,
} from '../geometry/tunnelGroupMath'
import {
  computeDeviceAnchorPoint,
  computeDeviceGizmoSize,
  STUDIO_DEVICE_PICK_PREFIX,
  StudioDeviceRenderer,
} from '../devices/studioDeviceRenderer'
import { studioBoreInnerSide, studioLayoutLayBys } from './studioFacilityLayout'
import { adaptStudioDocToSurvey } from './studioProjectAdapter'
import {
  buildStudioTunnelModel,
  type StudioEnvironmentMode,
  type StudioTunnelModelHandle,
  type StudioTunnelModelPortalOptions,
} from './studioTunnelModel'
import { addStudioPortalBoards, type StudioPortalBoardsHandle } from './studioPortalBoards'
import {
  addStudioPortalTrafficSigns,
  resolvePortalTrafficSignPlacement,
  type StudioPortalTrafficSignsHandle,
} from './studioPortalTrafficSigns'
import {
  addStudioChainageMarkers,
  type StudioChainageMarkersHandle,
} from './studioChainageMarkers'
import {
  addStudioGridChainageRuler,
  type StudioGridChainageRulerHandle,
} from './studioGridChainageRuler'
import {
  createStudioLiveOverlay,
  type LiveTrafficPerfStats,
  type StudioLiveOverlayHandle,
} from '../monitor/studioLiveOverlay'
import type {
  LiveVehicleSnapshot,
  MockDeviceAlert,
  MockTrafficEvent,
  MockVehicleConfig,
  TrafficDensity,
} from '../monitor/studioMockOperations'
import {
  createStudioAtmosphereController,
  getAtmospherePreset,
  STUDIO_ATMOSPHERE_PRESETS,
  type StudioAtmosphereController,
  type StudioAtmosphereMode,
} from './studioAtmosphere'

export { STUDIO_ATMOSPHERE_PRESETS }
export type { LiveTrafficPerfStats, StudioAtmosphereMode, StudioEnvironmentMode }
export type StudioCameraPreset = 'overview' | 'group_overview' | 'start_portal' | 'end_portal' | 'interior'

export interface StudioEngineOptions {
  /** 渲染模式：editor（CAD 编辑） | preview（含地图与地形的实景预览） */
  mode?: 'editor' | 'preview'
  /** 初始环境显示模式，editor 默认 grid，preview 默认 terrain */
  initialEnvironment?: StudioEnvironmentMode
  /** 初始相机视角，editor 默认 start_portal，preview 默认 overview */
  initialPreset?: StudioCameraPreset
}

export interface StudioEngineCallbacks {
  onReady?: () => void
  onRebuilding?: (rebuilding: boolean) => void
  onError?: (message: string) => void
  onSelectFacility?: (facilityId: string) => void
  onMoveFacility?: (facilityId: string, patch: Partial<TunnelFacilityItem>) => void
  onSelectDevice?: (deviceId: string) => void
  onMoveDevice?: (deviceId: string, patch: Partial<TunnelDeviceItem>) => void
  onSelectControlPoint?: (key: CenterlinePointKey | null) => void
  onMoveControlPoint?: (key: CenterlinePointKey, nextPoint: GeoPoint) => void
  onInsertControlPoint?: (segmentIndex: number) => void
  onSelectGroupTunnel?: (tunnelId: string) => void
  onSelectConnector?: (connectorId: string) => void
  onSelectConnectorDevice?: (connectorId: string, deviceId: string) => void
  onMoveConnectorDevice?: (connectorId: string, deviceId: string, patch: Partial<TunnelDeviceItem>) => void
  onSelectConnectorFacility?: (connectorId: string, facilityId: string) => void
  onMoveConnectorFacility?: (
    connectorId: string,
    facilityId: string,
    patch: Partial<TunnelFacilityItem>,
  ) => void
  onRoamingStateChange?: (state: RoamingStateSnapshot) => void
}

async function buildImageryProvider(config: ImageryConfig): Promise<ImageryProvider> {
  if (config.type === 'xyz') {
    return new UrlTemplateImageryProvider({ url: config.url, maximumLevel: config.maximumLevel })
  }
  if (config.type === 'wmts') {
    return new WebMapTileServiceImageryProvider({
      url: config.url,
      layer: config.layer,
      style: config.style,
      tileMatrixSetID: config.tileMatrixSetID,
      maximumLevel: config.maximumLevel,
    })
  }
  if (config.type === 'wms') {
    return new WebMapServiceImageryProvider({ url: config.url, layers: config.layer })
  }
  if (config.type === 'single-tile') {
    return SingleTileImageryProvider.fromUrl(config.url)
  }
  return createWorldImageryAsync({ style: IonWorldImageryStyle.AERIAL })
}

async function buildTerrainProvider(config: TerrainConfig): Promise<TerrainProvider> {
  if (config.type === 'ellipsoid') return new EllipsoidTerrainProvider()
  if (config.type === 'url') {
    return CesiumTerrainProvider.fromUrl(config.url, { requestVertexNormals: true })
  }
  return createWorldTerrainAsync({ requestVertexNormals: true })
}

/** 计算当前活跃隧道起终洞口与相邻隧道连接段的衔接选项（普通连接段隐藏联络通道；0m 分界端交由连拱分界门楼接管） */
function resolveActivePortalOptions(doc: TunnelSceneDocument): StudioTunnelModelPortalOptions {
  const group = doc.group
  if (!group || group.tunnels.length <= 1) return {}
  const activeId = group.activeTunnelId
  const unitMap = new Map(group.tunnels.map(t => [t.id, t]))
  const activeUnit = unitMap.get(activeId)
  if (!activeUnit) return {}

  const prevConn = group.connectors.find(c => c.toTunnelId === activeId && c.visible)
  const nextConn = group.connectors.find(c => c.fromTunnelId === activeId && c.visible)
  const prevFrom = prevConn ? unitMap.get(prevConn.fromTunnelId) : undefined
  const nextTo = nextConn ? unitMap.get(nextConn.toTunnelId) : undefined

  return {
    startHideCrossover: Boolean(prevConn),
    endHideCrossover: Boolean(nextConn),
    skipStartPortal: Boolean(prevConn && prevFrom && isPortalDividerConnector(prevConn, prevFrom, activeUnit)),
    skipEndPortal: Boolean(nextConn && nextTo && isPortalDividerConnector(nextConn, activeUnit, nextTo)),
  }
}

/** 决定是否需要重建洞口 GLB 的结构指纹（忽略洞口起止文字/贴图与起始桩号，避免修改时触发洞口重载） */
function portalStructureKey(doc: TunnelSceneDocument): string {
  return JSON.stringify({
    activeTunnelId: doc.group?.activeTunnelId ?? doc.id,
    portalOptions: resolveActivePortalOptions(doc),
    facadeTexture: doc.tunnel.portalArch.facadeTexture ?? 'default',
    startPoint: doc.tunnel.startPoint,
    endPoint: doc.tunnel.endPoint,
    controlPoints: doc.tunnel.controlPoints ?? [],
    verticalProfileMode: doc.tunnel.verticalProfileMode ?? 'linear',
    bores: doc.tunnel.bores.map(
      ({
        startPortalName: _s,
        endPortalName: _e,
        startPortalImageUrl: _si,
        endPortalImageUrl: _ei,
        startChainage: _c,
        ...rest
      }) => rest,
    ),
  })
}

/** 构造消除相邻隧道端多余引道的渲染文档（相邻端止于 ±60m 洞门，避免与连接段重叠穿插） */
function buildEffectiveRenderDoc(doc: TunnelSceneDocument): TunnelSceneDocument {
  const group = doc.group
  if (!group || group.tunnels.length <= 1) return doc
  const activeId = group.activeTunnelId
  const hasPrev = group.connectors.some(c => c.toTunnelId === activeId && c.visible)
  const hasNext = group.connectors.some(c => c.fromTunnelId === activeId && c.visible)
  if (!hasPrev && !hasNext) return doc
  return {
    ...doc,
    tunnel: {
      ...doc.tunnel,
      startApproachLength: hasPrev ? PORTAL_EXTENSION : doc.tunnel.startApproachLength,
      endApproachLength: hasNext ? PORTAL_EXTENSION : doc.tunnel.endApproachLength,
    },
  }
}

/** 决定是否需要重建洞内 PBR 墙体/引道长度/多停车带/横洞/联络通道的指纹 */
function interiorStructureKey(doc: TunnelSceneDocument): string {
  const effective = buildEffectiveRenderDoc(doc)
  return JSON.stringify({
    wallTranslucent: effective.wall.opacity < 0.99,
    startApproachLength: effective.tunnel.startApproachLength ?? 240,
    endApproachLength: effective.tunnel.endApproachLength ?? 240,
    passages: effective.facilities.filter(
      f =>
        f.type === 'pedestrian_passage' ||
        f.type === 'vehicle_passage' ||
        f.type === 'connecting_passage',
    ),
    parkingBays: effective.facilities.filter(f => f.type === 'parking_bay'),
  })
}

/** 隧道群同屏上下文（非活跃隧道 + 相邻连接段）结构指纹 */
function groupContextKey(doc: TunnelSceneDocument): string {
  const group = doc.group
  if (!group || group.tunnels.length <= 1) return ''
  return JSON.stringify({
    activeTunnelId: group.activeTunnelId,
    connectors: group.connectors,
    tunnels: group.tunnels.map(t => ({
      id: t.id,
      name: t.tunnel.name,
      startPoint: t.tunnel.startPoint,
      endPoint: t.tunnel.endPoint,
      controlPoints: t.tunnel.controlPoints ?? [],
      verticalProfileMode: t.tunnel.verticalProfileMode ?? 'linear',
      bores: t.tunnel.bores,
      archColor: t.tunnel.portalArch.archColor,
      textColor: t.tunnel.portalArch.textColor,
      titleMode: t.tunnel.portalArch.titleMode ?? 'text',
      titleImageUrl: t.tunnel.portalArch.titleImageUrl ?? '',
      titleImageWidth: t.tunnel.portalArch.titleImageWidth ?? 5.4,
      titleImageHeight: t.tunnel.portalArch.titleImageHeight ?? 1.05,
      facadeTexture: t.tunnel.portalArch.facadeTexture ?? 'default',
      startApproachLength: t.tunnel.startApproachLength,
      endApproachLength: t.tunnel.endApproachLength,
      facilities: t.facilities,
    })),
  })
}

export class StudioCesiumEngine {
  private viewer: Viewer | null = null
  private rawTerrainProvider: TerrainProvider | null = null
  private flattenedTerrainProvider: TerrainProvider | null = null
  private terrainFlatteningApplied = false
  private lastFlattenCorridorsSig = ''
  private clickHandler: ScreenSpaceEventHandler | null = null
  private resizeObserver: ResizeObserver | null = null
  private cameraGuard: ReturnType<typeof addCameraGuard> | null = null
  private orbit: TunnelOrbitController | null = null
  private roaming: StudioRoamingController | null = null
  private tunnelModel: StudioTunnelModelHandle | null = null
  private portalBoards: StudioPortalBoardsHandle | null = null
  private trafficSigns: StudioPortalTrafficSignsHandle | null = null
  private chainageMarkers: StudioChainageMarkersHandle | null = null
  private gridChainageRuler: StudioGridChainageRulerHandle | null = null
  private liveOverlay: StudioLiveOverlayHandle | null = null
  private atmosphere: StudioAtmosphereController | null = null
  private chainageMarkersVisible = true
  private chainageSpacing = 100
  private deviceRenderer: StudioDeviceRenderer | null = null
  private activeGizmo: { targetId: string; gizmo: ReturnType<typeof createStudioTransformGizmo> } | null = null
  private previewHighlight: {
    targetType: 'device' | 'facility'
    targetId: string
    tone: SelectionHighlightTone
    handle: StudioSelectionHighlightHandle
  } | null = null
  private highlightEntities: Entity[] = []
  private highlightTimer: number | null = null
  private gizmoMode: StudioGizmoMode = 'all'
  private currentSurvey: TunnelSurvey | null = null
  private currentAlignment: CenterlineAlignment | null = null
  private currentDoc: TunnelSceneDocument | null = null
  private selectedFacilityId: string | null = null
  private selectedDeviceId: string | null = null
  private selectedConnectorDevice: { connectorId: string; id: string } | null = null
  private selectedConnectorFacility: { connectorId: string; id: string } | null = null
  private centerlineEditor: StudioCenterlineEditorHandle | null = null
  private centerlineEditVisible = false
  private selectedControlPointKey: CenterlinePointKey | null = null
  private editingConnectorId: string | null = null
  private groupContext: StudioTunnelGroupHandle | null = null
  private portalWindows: StudioPortalWindowController | null = null
  private groupContextVisible = true
  private groupEnvelopeCache: Array<{
    alignment: CenterlineAlignment
    minLat: number
    maxLat: number
    archCrownHeight: number
  }> = []
  private cameraInsideTunnel = false
  private stopInteriorTerrainBypass: (() => void) | null = null
  private lastGroupContextKey = ''
  private lastPortalKey = ''
  private lastInteriorKey = ''
  private isRebuilding = false
  private pendingDoc: TunnelSceneDocument | null = null
  private disposed = false
  private mode: 'editor' | 'preview' = 'editor'
  private environmentMode: StudioEnvironmentMode = 'grid'
  private atmosphereMode: StudioAtmosphereMode = 'sunny'
  private wallsVisible = true
  private callbacks: StudioEngineCallbacks = {}

  async mount(
    container: HTMLDivElement,
    initialDoc: TunnelSceneDocument,
    callbacks: StudioEngineCallbacks = {},
    options: StudioEngineOptions = {},
  ): Promise<void> {
    this.callbacks = callbacks
    this.mode = options.mode ?? 'editor'
    this.chainageMarkersVisible = this.mode === 'preview'
    this.environmentMode = options.initialEnvironment ?? (this.mode === 'preview' ? 'terrain' : 'grid')
    this.atmosphereMode = 'sunny'
    try {
      window.CESIUM_BASE_URL = new URL(`${import.meta.env.BASE_URL}cesium/`, document.baseURI).href
      const runtimeConfig = await loadRuntimeConfig(
        import.meta.env.BASE_URL,
        import.meta.env.VITE_CESIUM_ION_TOKEN ?? '',
      )
      if (runtimeConfig.cesium.ionToken) {
        Ion.defaultAccessToken = runtimeConfig.cesium.ionToken
      }

      const [imageryProvider, rawTerrainProvider] = await Promise.all([
        buildImageryProvider(runtimeConfig.cesium.imagery),
        buildTerrainProvider(runtimeConfig.cesium.terrain),
      ])

      if (this.disposed) return

      this.rawTerrainProvider = rawTerrainProvider
      const initialCorridors = extractTunnelGroupFlattenCorridors(initialDoc)
      this.lastFlattenCorridorsSig = buildCorridorsSignature(initialCorridors)
      this.flattenedTerrainProvider =
        initialCorridors.length > 0
          ? createFlattenedTerrainProvider(rawTerrainProvider, initialCorridors)
          : null
      const useFlattenedInitially =
        this.environmentMode !== 'translucent' && this.flattenedTerrainProvider !== null
      this.terrainFlatteningApplied = useFlattenedInitially
      const terrainProvider = useFlattenedInitially
        ? this.flattenedTerrainProvider!
        : rawTerrainProvider

      const viewer = new Viewer(container, {
        baseLayer: new ImageryLayer(imageryProvider),
        terrainProvider,
        baseLayerPicker: false,
        geocoder: false,
        homeButton: false,
        sceneModePicker: false,
        navigationHelpButton: false,
        animation: false,
        timeline: false,
        fullscreenButton: false,
        infoBox: false,
        selectionIndicator: false,
        shouldAnimate: false,
        requestRenderMode: true,
        maximumRenderTimeChange: Infinity,
        useBrowserRecommendedResolution: false,
      })

      viewer.scene.highDynamicRange = true
      viewer.scene.globe.translucency.frontFaceAlpha = 0.22
      viewer.scene.globe.translucency.backFaceAlpha = 0.22
      viewer.scene.globe.depthTestAgainstTerrain = false
      viewer.scene.screenSpaceCameraController.enableCollisionDetection = false
      viewer.scene.globe.maximumScreenSpaceError = 1.5
      viewer.scene.postProcessStages.fxaa.enabled = true

      this.viewer = viewer
      this.portalWindows = createStudioPortalWindowController(viewer)
      this.atmosphere = createStudioAtmosphereController(viewer)
      this.atmosphere.setEnvironmentMode(this.environmentMode)
      this.atmosphere.setMode(this.atmosphereMode)
      this.deviceRenderer = new StudioDeviceRenderer(viewer)
      if (this.mode === 'editor') {
        this.centerlineEditor = createStudioCenterlineEditor(viewer, {
          onSelectControlPoint: key => {
            this.selectedControlPointKey = key
            if (key) {
              this.selectedFacilityId = null
              this.selectedDeviceId = null
              this.detachGizmo()
            }
            this.callbacks.onSelectControlPoint?.(key)
          },
          onMoveControlPoint: (key, nextPoint) => {
            this.callbacks.onMoveControlPoint?.(key, nextPoint)
          },
          onInsertControlPoint: segmentIndex => {
            this.callbacks.onInsertControlPoint?.(segmentIndex)
          },
        })
      }
      this.bindPicking()
      this.resizeObserver = new ResizeObserver(() => {
        if (this.viewer && !this.viewer.isDestroyed()) {
          this.viewer.resize()
          this.viewer.scene.requestRender()
        }
      })
      this.resizeObserver.observe(container)

      await this.syncScene(initialDoc, true)
      if (this.disposed) return

      // 接入相机防穿山与洞内防穿墙守卫：
      // - 室外山体启用地表防穿透；
      // - 洞口开挖路堑、深埋洞口观察与隧道内部放行，确保相机能顺畅看洞口与进洞漫游
      this.cameraGuard = addCameraGuard({
        viewer,
        getSurvey: () => this.currentSurvey!,
        isIntroPlaying: () => false,
        isRoaming: () => this.roaming?.isPlaying() ?? false,
        isUnderground: () => this.environmentMode !== 'terrain' || this.cameraInsideTunnel,
        isWallsVisible: () => this.wallsVisible,
        isInsidePortalExcavation: pos => this.isCameraInPortalExcavation(pos),
        isInsideAnyTunnel: pos => this.isPositionInsideAnyTunnel(pos),
      })

      // 覆盖 Cesium 默认的“右键缩放”，统一为标准 3D 场景编辑器交互：左键平移、右键旋转、滚轮缩放
      this.orbit = addTunnelOrbitController({
        viewer,
        getSurvey: () => this.currentSurvey!,
        isIntroPlaying: () => false,
        isRoaming: () => this.roaming?.isPlaying() ?? false,
        isUnderground: () => this.environmentMode !== 'terrain',
      })

      this.roaming = createStudioRoamingController({
        viewer,
        initialDoc,
        onCameraMoved: lookTarget => {
          this.orbit?.setTarget(lookTarget)
          this.updateInteriorTerrainState()
        },
        onStateChange: state => {
          this.callbacks.onRoamingStateChange?.(state)
        },
      })

      // 严格按文档 2.2 D/E：实景山体下仅当相机真正进入洞内时隐藏地表，出洞立刻恢复 100% 实体山体
      this.stopInteriorTerrainBypass = viewer.scene.postUpdate.addEventListener(() => {
        this.updateInteriorTerrainState()
      })

      const initialPreset = options.initialPreset ?? (this.mode === 'preview' ? 'overview' : 'start_portal')
      this.focusPreset(initialPreset, false)
      this.updateInteriorTerrainState()
      callbacks.onReady?.()
    } catch (error) {
      callbacks.onError?.(error instanceof Error ? error.message : String(error))
    }
  }

  /**
   * 同步场景文档到 3D 视口（按变更粒度自动走轻量/内部/全量路径）
   */
  async syncScene(doc: TunnelSceneDocument, isInitial = false): Promise<void> {
    const viewer = this.viewer
    if (!viewer || viewer.isDestroyed() || this.disposed) return

    if (this.isRebuilding) {
      this.pendingDoc = doc
      return
    }

    const renderDoc = buildEffectiveRenderDoc(doc)
    const adapted = adaptStudioDocToSurvey(renderDoc)
    const nextPortalKey = portalStructureKey(doc)
    const nextInteriorKey = interiorStructureKey(doc)
    const nextGroupKey = groupContextKey(doc)

    // 0. 同步通用地形实时压平走廊（路线/引道/连接段变更时自动重塑露天道路路槽，保持原生卫星山体）
    this.syncTerrainFlattening(doc)

    // 1. 洞口 GLB 未变：走秒级局部刷新（防雨棚/标牌/交通标志/停车带/横洞/洞口题字/墙体透明度均可即时生效）
    if (!isInitial && this.tunnelModel && nextPortalKey === this.lastPortalKey) {
      this.currentSurvey = adapted.survey
      this.currentAlignment = adapted.alignment
      this.currentDoc = doc
      this.wallsVisible = doc.wall.visible
      this.tunnelModel.applyPortalNames(
        adapted.project,
        doc.tunnel.portalArch.textColor,
        doc.tunnel.portalArch,
        doc.tunnel.bores,
      )
      this.tunnelModel.setWallsVisible(doc.wall.visible)
      this.tunnelModel.setWallOpacity(doc.wall.opacity)
      this.groupContext?.setWallsVisible(doc.wall.visible)
      this.groupContext?.setWallOpacity(doc.wall.opacity)

      if (nextInteriorKey !== this.lastInteriorKey) {
        this.tunnelModel.rebuildInterior(adapted.survey, renderDoc)
        this.lastInteriorKey = nextInteriorKey
      }

      if (nextGroupKey !== this.lastGroupContextKey) {
        this.groupContext?.dispose()
        this.groupContext = addStudioTunnelGroupContext(viewer, doc, {
          visible: this.groupContextVisible,
          underground: this.environmentMode !== 'terrain',
          onExcavationsReady: () => this.syncGroupClippingPolygons(),
        })
        this.lastGroupContextKey = nextGroupKey
      }

      this.tunnelModel.rebuildCanopies(adapted.survey, renderDoc)
      this.portalBoards?.dispose()
      this.portalBoards = addStudioPortalBoards(viewer, adapted.survey, renderDoc)
      this.trafficSigns?.dispose()
      this.trafficSigns = addStudioPortalTrafficSigns(viewer, adapted.survey, renderDoc)
      this.chainageMarkers?.dispose()
      this.chainageMarkers = addStudioChainageMarkers(viewer, adapted.survey, renderDoc, {
        visible: this.chainageMarkersVisible,
        isDay: getAtmospherePreset(this.atmosphereMode).markersDaylight,
        spacing: this.chainageSpacing,
      })
      this.gridChainageRuler?.dispose()
      this.gridChainageRuler = addStudioGridChainageRuler(viewer, adapted.survey, renderDoc, {
        visible: this.chainageMarkersVisible && this.environmentMode === 'grid',
        spacing: this.chainageSpacing,
      })
      this.deviceRenderer?.sync(adapted.survey, doc.devices ?? [])
      this.tunnelModel.setStudioLights(doc.devices ?? [])
      this.refreshActiveGizmo()
      this.refreshPreviewHighlight()
      this.refreshCenterlineEditor()
      this.rebuildGroupEnvelopeCache(doc)
      this.roaming?.setDocument(doc)
      this.portalWindows?.sync(doc, this.environmentMode === 'terrain')
      this.syncGroupClippingPolygons()
      this.updateInteriorTerrainState()
      viewer.scene.requestRender()
      return
    }

    // 2. 全量重建路径：串行化执行，保留相机视角
    this.isRebuilding = true
    const savedPos = !isInitial ? Cartesian3.clone(viewer.camera.positionWC) : null
    const savedDir = !isInitial ? Cartesian3.clone(viewer.camera.directionWC) : null
    const savedUp = !isInitial ? Cartesian3.clone(viewer.camera.upWC) : null

    if (!isInitial) this.callbacks.onRebuilding?.(true)
    try {
      this.detachGizmo()
      this.disposeSceneHandles()
      if (this.disposed || viewer.isDestroyed()) return

      this.atmosphere?.setSurvey(adapted.survey)

      const builtModel = await buildStudioTunnelModel(
        viewer,
        adapted.survey,
        renderDoc,
        this.environmentMode,
        resolveActivePortalOptions(doc),
      )
      if (this.disposed || viewer.isDestroyed()) {
        builtModel.dispose()
        return
      }

      const preset = getAtmospherePreset(this.atmosphereMode)
      this.wallsVisible = doc.wall.visible
      builtModel.applyPortalNames(
        adapted.project,
        doc.tunnel.portalArch.textColor,
        doc.tunnel.portalArch,
        doc.tunnel.bores,
      )
      builtModel.setWallsVisible(doc.wall.visible)
      builtModel.setWallOpacity(doc.wall.opacity)
      builtModel.setStudioLights(doc.devices ?? [])
      builtModel.setAtmosphereLighting(preset.portalEnvironment, preset.streetLightsOn)
      this.tunnelModel = builtModel
      this.groupContext = addStudioTunnelGroupContext(viewer, doc, {
        visible: this.groupContextVisible,
        underground: this.environmentMode !== 'terrain',
        onExcavationsReady: () => this.syncGroupClippingPolygons(),
      })
      this.lastGroupContextKey = nextGroupKey
      this.portalBoards = addStudioPortalBoards(viewer, adapted.survey, renderDoc)
      this.trafficSigns = addStudioPortalTrafficSigns(viewer, adapted.survey, renderDoc)
      this.chainageMarkers = addStudioChainageMarkers(viewer, adapted.survey, renderDoc, {
        visible: this.chainageMarkersVisible,
        isDay: preset.markersDaylight,
        spacing: this.chainageSpacing,
      })
      this.gridChainageRuler = addStudioGridChainageRuler(viewer, adapted.survey, renderDoc, {
        visible: this.chainageMarkersVisible && this.environmentMode === 'grid',
        spacing: this.chainageSpacing,
      })
      this.deviceRenderer?.clear()
      this.deviceRenderer?.sync(adapted.survey, doc.devices ?? [])
      this.currentSurvey = adapted.survey
      this.currentAlignment = adapted.alignment
      this.currentDoc = doc
      this.lastPortalKey = nextPortalKey
      this.lastInteriorKey = nextInteriorKey
      this.refreshActiveGizmo()
      this.refreshPreviewHighlight()
      this.refreshCenterlineEditor()
      this.rebuildGroupEnvelopeCache(doc)
      this.roaming?.setDocument(doc)
      this.portalWindows?.sync(doc, this.environmentMode === 'terrain')
      this.syncGroupClippingPolygons()
      this.updateInteriorTerrainState()

      if (savedPos && savedDir && savedUp) {
        const cameraDistance = Cartesian3.distance(savedPos, adapted.survey.center)
        const jumpThreshold = Math.max(8000, adapted.length * 6)
        if (cameraDistance > jumpThreshold) {
          this.focusPreset('start_portal')
        } else {
          viewer.camera.setView({
            destination: savedPos,
            orientation: { direction: savedDir, up: savedUp },
          })
        }
      }
      viewer.scene.requestRender()
    } catch (error) {
      this.callbacks.onError?.(error instanceof Error ? error.message : String(error))
    } finally {
      this.isRebuilding = false
      if (!isInitial) this.callbacks.onRebuilding?.(false)
      const queued = this.pendingDoc
      this.pendingDoc = null
      if (queued && !this.disposed && !viewer.isDestroyed()) {
        void this.syncScene(queued, false)
      }
    }
  }

  /** 开关 3D 视口弯曲中线可视化与控制点拖拽编辑图层（仅编辑模式生效） */
  setCenterlineEditVisible(visible: boolean): void {
    this.centerlineEditVisible = visible
    if (!visible) {
      this.selectedControlPointKey = null
    }
    this.refreshCenterlineEditor()
  }

  /** 选中某个中线控制点并在 3D 视口中挂载平移拖拽 Gizmo */
  setSelectedControlPoint(key: CenterlinePointKey | null): void {
    this.selectedControlPointKey = key
    if (key) {
      this.selectedFacilityId = null
      this.selectedDeviceId = null
      this.detachGizmo()
    }
    this.refreshCenterlineEditor()
  }

  /** 平滑定位相机到指定中线控制点 */
  focusControlPoint(point: GeoPoint): void {
    const viewer = this.viewer
    const survey = this.currentSurvey
    if (!viewer || viewer.isDestroyed() || !survey) return
    const target = Cartesian3.fromDegrees(point.longitude, point.latitude, point.elevation + 10.5)
    const proj = survey.projectWorldPoint?.(target)
    const heading = surveyHeadingAt(survey, proj?.station ?? 0)
    viewer.camera.flyToBoundingSphere(new BoundingSphere(target, 1), {
      duration: 0.75,
      offset: new HeadingPitchRange(
        CesiumMath.toRadians(heading - 35),
        CesiumMath.toRadians(-38),
        190,
      ),
    })
    this.orbit?.setTarget(target)
    viewer.scene.requestRender()
  }

  /** 指定当前 3D 弯道编辑器挂接的目标连接段（为 null 时编辑当前活跃隧道中线） */
  setEditingConnectorId(connectorId: string | null): void {
    this.editingConnectorId = connectorId
    this.refreshCenterlineEditor()
  }

  private refreshCenterlineEditor(): void {
    if (!this.centerlineEditor || !this.currentDoc || !this.currentSurvey || !this.currentAlignment) {
      return
    }
    const visible = this.mode === 'editor' && this.centerlineEditVisible
    if (visible && this.editingConnectorId && this.currentDoc.group) {
      const conn = this.currentDoc.group.connectors.find(c => c.id === this.editingConnectorId)
      const fromUnit = conn
        ? this.currentDoc.group.tunnels.find(t => t.id === conn.fromTunnelId)
        : undefined
      const toUnit = conn
        ? this.currentDoc.group.tunnels.find(t => t.id === conn.toTunnelId)
        : undefined
      if (conn && fromUnit && toUnit) {
        const virtualDoc = buildConnectorVirtualDocument(conn, fromUnit, toUnit)
        const adaptedConn = adaptStudioDocToSurvey(virtualDoc)
        this.centerlineEditor.update(virtualDoc, adaptedConn.survey, adaptedConn.alignment, {
          visible: true,
          selectedKey: this.selectedControlPointKey,
        })
        return
      }
    }
    this.centerlineEditor.update(this.currentDoc, this.currentSurvey, this.currentAlignment, {
      visible,
      selectedKey: this.selectedControlPointKey,
    })
  }

  /**
   * 选中设施并在 3D 视口中挂载三轴拖拽 Gizmo
   */
  setSelectedFacility(facilityId: string | null): void {
    this.selectedFacilityId = facilityId
    if (facilityId) {
      this.selectedDeviceId = null
      this.selectedConnectorDevice = null
      this.selectedConnectorFacility = null
      this.selectedControlPointKey = null
      this.refreshCenterlineEditor()
    }
    this.refreshActiveGizmo()
  }

  /**
   * 选中机电设备并在 3D 视口中挂载三轴拖拽 Gizmo
   */
  setSelectedDevice(deviceId: string | null): void {
    this.selectedDeviceId = deviceId
    if (deviceId) {
      this.selectedFacilityId = null
      this.selectedConnectorDevice = null
      this.selectedConnectorFacility = null
      this.selectedControlPointKey = null
      this.refreshCenterlineEditor()
    }
    this.refreshActiveGizmo()
  }

  /**
   * 选中隧道群连接段上的机电设备并在 3D 视口中挂载三轴拖拽 Gizmo
   */
  setSelectedConnectorDevice(target: { connectorId: string; id: string } | null): void {
    this.selectedConnectorDevice = target
    if (target) {
      this.selectedDeviceId = null
      this.selectedFacilityId = null
      this.selectedConnectorFacility = null
      this.selectedControlPointKey = null
      this.refreshCenterlineEditor()
    }
    this.refreshActiveGizmo()
  }

  /**
   * 选中隧道群连接段上的土建设施并在 3D 视口中挂载三轴拖拽 Gizmo
   */
  setSelectedConnectorFacility(target: { connectorId: string; id: string } | null): void {
    this.selectedConnectorFacility = target
    if (target) {
      this.selectedDeviceId = null
      this.selectedFacilityId = null
      this.selectedConnectorDevice = null
      this.selectedControlPointKey = null
      this.refreshCenterlineEditor()
    }
    this.refreshActiveGizmo()
  }

  /**
   * 实景预览模式下高亮选中的设备或设施（3D 投影边框，无编辑拖拽手柄）
   */
  setPreviewSelectionHighlight(
    target: { entityType: 'device' | 'facility'; id: string; tone?: SelectionHighlightTone } | null,
  ): void {
    if (!target) {
      this.clearPreviewSelectionHighlight()
      return
    }
    const tone = target.tone ?? 'normal'
    if (
      this.previewHighlight &&
      this.previewHighlight.targetType === target.entityType &&
      this.previewHighlight.targetId === target.id
    ) {
      this.previewHighlight.tone = tone
      this.previewHighlight.handle.setTone(tone)
      this.refreshPreviewHighlight()
      return
    }
    this.clearPreviewSelectionHighlight()
    const resolved = this.resolveSelectionFrame(target.entityType, target.id)
    if (!resolved || !this.viewer || this.viewer.isDestroyed()) return
    const handle = createStudioSelectionHighlight(
      this.viewer,
      resolved.frame,
      resolved.boxSize,
      { tone },
    )
    this.previewHighlight = {
      targetType: target.entityType,
      targetId: target.id,
      tone,
      handle,
    }
  }

  /** 获取设备/设施中心点在画布中的屏幕坐标（用于智能避让弹窗位置） */
  getEntityScreenPosition(target: { entityType: 'device' | 'facility'; id: string }): { x: number; y: number } | null {
    const viewer = this.viewer
    const survey = this.currentSurvey
    const doc = this.currentDoc
    if (!viewer || viewer.isDestroyed() || !survey || !doc) return null

    let point: Cartesian3 | null = null
    if (target.entityType === 'device') {
      const dev = (doc.devices ?? []).find(d => d.id === target.id)
      if (dev) point = computeDeviceAnchorPoint(survey, dev)
    } else {
      const fac = doc.facilities.find(f => f.id === target.id)
      if (fac) point = this.computeFacilityAnchor(fac)?.point ?? null
    }
    if (!point) return null
    const win = SceneTransforms.worldToWindowCoordinates(viewer.scene, point)
    if (!win || !Number.isFinite(win.x) || !Number.isFinite(win.y)) return null
    return { x: win.x, y: win.y }
  }

  private resolveSelectionFrame(
    entityType: 'device' | 'facility',
    id: string,
  ): { frame: Matrix4; boxSize: [number, number, number] } | null {
    const survey = this.currentSurvey
    const doc = this.currentDoc
    if (!survey || !doc) return null
    if (entityType === 'device') {
      const dev = (doc.devices ?? []).find(d => d.id === id && d.visible)
      if (!dev) return null
      const anchor = computeDeviceAnchorPoint(survey, dev)
      const boxSize = computeDeviceGizmoSize(dev)
      return { frame: surveyFrameAt(survey, dev.station, anchor), boxSize }
    }
    const fac = doc.facilities.find(f => f.id === id && f.visible)
    if (!fac) return null
    const anchor = this.computeFacilityAnchor(fac)
    if (!anchor) return null
    return { frame: surveyFrameAt(survey, anchor.station, anchor.point), boxSize: anchor.boxSize }
  }

  private refreshPreviewHighlight(): void {
    if (!this.previewHighlight) return
    const resolved = this.resolveSelectionFrame(
      this.previewHighlight.targetType,
      this.previewHighlight.targetId,
    )
    if (!resolved) {
      this.clearPreviewSelectionHighlight()
      return
    }
    this.previewHighlight.handle.update(resolved.frame, resolved.boxSize)
  }

  private clearPreviewSelectionHighlight(): void {
    if (this.previewHighlight) {
      this.previewHighlight.handle.dispose()
      this.previewHighlight = null
    }
  }

  /** 切换 3D 变换控制器显示模式（一体化平移+旋转 / 仅平移 / 仅旋转 / 缩放） */
  setGizmoMode(mode: StudioGizmoMode): void {
    this.gizmoMode = mode
    this.activeGizmo?.gizmo.setMode(mode)
  }

  /** 切换环境显示模式（实景地图地形 / 地下透视 / CAD 参考网格） */
  setEnvironmentMode(mode: StudioEnvironmentMode): void {
    this.environmentMode = mode
    this.cameraInsideTunnel = false
    this.tunnelModel?.setEnvironmentMode(mode)
    this.groupContext?.setUnderground(mode !== 'terrain')
    this.portalWindows?.setEnabled(mode === 'terrain')
    this.atmosphere?.setEnvironmentMode(mode)
    this.gridChainageRuler?.setVisible(this.chainageMarkersVisible && mode === 'grid')
    this.applyActiveTerrainProvider()
    this.syncGroupClippingPolygons()
    if (this.viewer && !this.viewer.isDestroyed()) {
      // 由 cameraGuard 精细执行“室外防穿山 + 洞口开挖路堑放行 + 洞内防穿墙”，避免原生碰撞把洞口开挖区内的相机顶回山顶
      this.viewer.scene.screenSpaceCameraController.enableCollisionDetection = false
    }
    this.updateInteriorTerrainState()
    this.viewer?.scene.requestRender()
  }

  /** 将当前隧道与隧道群全部上下文隧道的洞口局部裁剪多边形汇总到 Globe（文档 2.2 A） */
  private syncGroupClippingPolygons(): void {
    const viewer = this.viewer
    if (!viewer || viewer.isDestroyed()) return
    const clippingSupported = this.tunnelModel?.clippingSupported ?? ClippingPolygonCollection.isSupported(viewer.scene)
    if (!clippingSupported) return
    if (this.environmentMode !== 'terrain') {
      viewer.scene.globe.clippingPolygons = new ClippingPolygonCollection()
      return
    }
    const polygons = [
      ...(this.tunnelModel?.getExcavations() ?? []),
      ...(this.groupContext?.getExcavations() ?? []),
    ]
    viewer.scene.globe.clippingPolygons = new ClippingPolygonCollection({ polygons })
    this.portalWindows?.ensureBottomOrder()
    viewer.scene.requestRender()
  }

  /** 判断相机是否位于任意洞口的局部开挖路堑范围内（且高于路堑底面） */
  private isCameraInPortalExcavation(pos: Cartesian3): boolean {
    const boxes = [
      ...(this.tunnelModel?.getExcavationBoxes() ?? []),
      ...(this.groupContext?.getExcavationBoxes() ?? []),
    ]
    for (const box of boxes) {
      const local = Matrix4.multiplyByPoint(box.inverseFrame, pos, new Cartesian3())
      if (
        local.x >= box.xFront - 8 &&
        local.x <= box.xBack + 4 &&
        local.y >= box.yMin - 3 &&
        local.y <= box.yMax + 3 &&
        local.z >= 0.85
      ) {
        return true
      }
    }
    return false
  }

  /** 刷新隧道群洞身三维包络缓存（供相机进洞隐藏地表与防穿山守卫使用） */
  private rebuildGroupEnvelopeCache(doc: TunnelSceneDocument): void {
    const units =
      doc.group?.tunnels && doc.group.tunnels.length > 0
        ? doc.group.tunnels
        : [{ id: doc.id, tunnel: doc.tunnel, wall: doc.wall, facilities: doc.facilities, devices: doc.devices ?? [] }]

    this.groupEnvelopeCache = units.map(unit => {
      const alignment = buildCenterlineAlignment(
        unit.tunnel.startPoint,
        unit.tunnel.endPoint,
        unit.tunnel.controlPoints,
        4,
        { verticalProfileMode: unit.tunnel.verticalProfileMode ?? 'linear' },
      )
      let minLat = Infinity
      let maxLat = -Infinity
      for (const bore of unit.tunnel.bores) {
        const halfW = (bore.laneCount * bore.laneWidth) * 0.5 + 2.2
        const centerY = -bore.lateralOffset
        minLat = Math.min(minLat, centerY - halfW)
        maxLat = Math.max(maxLat, centerY + halfW)
      }
      if (!Number.isFinite(minLat) || !Number.isFinite(maxLat)) {
        minLat = -20
        maxLat = 20
      }
      return {
        alignment,
        minLat,
        maxLat,
        archCrownHeight: unit.wall.archCrownHeight || 8.0,
      }
    })
  }

  /** 判断指定世界坐标是否真正进入隧道洞身内部，或位于未开挖的深埋洞口观察区（山体地表以下） */
  private isPositionInsideAnyTunnel(pos: Cartesian3): boolean {
    if (this.groupEnvelopeCache.length === 0) return false
    const ecef = { x: pos.x, y: pos.y, z: pos.z }
    for (const item of this.groupEnvelopeCache) {
      const proj = item.alignment.projectEcefPoint(ecef)
      // 1. 严格位于洞身内部
      if (
        proj.station >= -PORTAL_EXTENSION + 0.5 &&
        proj.station <= item.alignment.horizontalLength + PORTAL_EXTENSION - 0.5 &&
        proj.centerLateral >= item.minLat &&
        proj.centerLateral <= item.maxLat &&
        proj.height >= -0.5 &&
        proj.height <= item.archCrownHeight + 0.8
      ) {
        return true
      }
      // 2. 若相机位于深埋山腹的洞口近景（未挖穿山顶且相机高度已低于地表），隐藏地表避免山皮糊脸
      const nearPortal =
        ((proj.station >= -PORTAL_EXTENSION - 60 && proj.station < -PORTAL_EXTENSION + 1) ||
          (proj.station > item.alignment.horizontalLength + PORTAL_EXTENSION - 1 &&
            proj.station <= item.alignment.horizontalLength + PORTAL_EXTENSION + 60)) &&
        proj.centerLateral >= item.minLat - 18 &&
        proj.centerLateral <= item.maxLat + 18 &&
        proj.height >= -2 &&
        proj.height <= item.archCrownHeight + 24
      if (nearPortal && !this.isCameraInPortalExcavation(pos) && this.viewer && !this.viewer.isDestroyed()) {
        const camCarto = Cartographic.fromCartesian(pos)
        if (camCarto) {
          const groundH = this.viewer.scene.globe.getHeight(camCarto)
          if (groundH !== undefined && Number.isFinite(groundH) && camCarto.height < groundH - 3.0) {
            return true
          }
        }
      }
    }
    return false
  }

  /**
   * 严格按文档 2.2 D/E 与 3.2 A/C 管理进出洞地表与碰撞状态：
   * - 室外（含洞口外看洞口、山体外鸟瞰）：保持 100% 不透明实体山体 + depthTestAgainstTerrain = true + 防穿山碰撞；
   * - 真正进入隧道洞身内部：隐藏地表（globe.show = false）并关闭地表碰撞，让洞内漫游无山体遮挡；
   * - 退出洞口回到室外：瞬间恢复实体山体与防穿山碰撞。
   */
  private updateInteriorTerrainState(): void {
    const viewer = this.viewer
    if (!viewer || viewer.isDestroyed()) return
    if (this.environmentMode !== 'terrain') {
      this.cameraInsideTunnel = false
      return
    }
    const inside = this.isPositionInsideAnyTunnel(viewer.camera.positionWC)
    if (inside !== this.cameraInsideTunnel) {
      this.cameraInsideTunnel = inside
      viewer.scene.globe.show = !inside
      viewer.scene.globe.translucency.enabled = false
      viewer.scene.globe.depthTestAgainstTerrain = !inside
      viewer.scene.requestRender()
    }
  }

  /** 根据当前环境模式切换原生/压平地形：地下透视模式显示原生未压平山体轮廓，避免深埋压平深井拉伸 */
  private applyActiveTerrainProvider(): void {
    const viewer = this.viewer
    const raw = this.rawTerrainProvider
    if (!viewer || viewer.isDestroyed() || !raw) return
    const wantFlattened =
      this.environmentMode !== 'translucent' && this.flattenedTerrainProvider !== null
    if (wantFlattened === this.terrainFlatteningApplied) return
    viewer.terrainProvider = wantFlattened ? this.flattenedTerrainProvider! : raw
    this.terrainFlatteningApplied = wantFlattened
    viewer.scene.requestRender()
  }

  /** 同步整组隧道群露天引道与连接段的实时地形压平包装器（签名不变时零重载） */
  private syncTerrainFlattening(doc: TunnelSceneDocument): void {
    const viewer = this.viewer
    const raw = this.rawTerrainProvider
    if (!viewer || viewer.isDestroyed() || !raw) return
    const corridors = extractTunnelGroupFlattenCorridors(doc)
    const sig = buildCorridorsSignature(corridors)
    if (sig === this.lastFlattenCorridorsSig) {
      this.applyActiveTerrainProvider()
      return
    }
    this.lastFlattenCorridorsSig = sig
    this.flattenedTerrainProvider =
      corridors.length > 0 ? createFlattenedTerrainProvider(raw, corridors) : null
    if (this.environmentMode === 'translucent') {
      if (this.terrainFlatteningApplied) {
        viewer.terrainProvider = raw
        this.terrainFlatteningApplied = false
        viewer.scene.requestRender()
      }
      return
    }
    const wantFlattened = this.flattenedTerrainProvider !== null
    viewer.terrainProvider = wantFlattened ? this.flattenedTerrainProvider! : raw
    this.terrainFlatteningApplied = wantFlattened
    viewer.scene.requestRender()
  }

  /** 沿整组隧道群批量采样 Cesium 真实地形并输出埋深体检报告 */
  async inspectTerrainProfile(): Promise<GroupTerrainInspectionResult | null> {
    if (!this.viewer || this.viewer.isDestroyed() || !this.currentDoc) return null
    return inspectTunnelGroupTerrainProfile(this.viewer, this.currentDoc)
  }

  /** 按实测地形剖面一键标定整组隧道群的安全埋深高程（平纵分离、纵坡 ≤ ±3%、洞身零破土穿模） */
  async calibrateTerrainElevations(options?: {
    minSafeCoverMeters?: number
    maxGradePercent?: number
  }): Promise<CalibratedGroupTerrainResult | null> {
    if (!this.viewer || this.viewer.isDestroyed() || !this.currentDoc) return null
    return calibrateTunnelGroupToTerrain(this.viewer, this.currentDoc, options)
  }

  // ── 预览页漫游控制接口 ──────────────────────────────────────────────────

  getRoamingState(): RoamingStateSnapshot | null {
    return this.roaming?.getState() ?? null
  }

  startRoaming(options?: Parameters<StudioRoamingController['start']>[0]): void {
    this.roaming?.start(options)
  }

  pauseRoaming(): void {
    this.roaming?.pause()
  }

  resumeRoaming(): void {
    this.roaming?.resume()
  }

  toggleRoamingPlay(): void {
    this.roaming?.togglePlay()
  }

  stopRoaming(): void {
    this.roaming?.stop()
  }

  setRoamingSpeed(speedKmh: number): void {
    this.roaming?.setSpeed(speedKmh)
  }

  setRoamingProgress(ratio: number): void {
    this.roaming?.setProgress(ratio)
  }

  setRoamingBore(boreId: string): void {
    this.roaming?.setBore(boreId)
  }

  setRoamingScope(scope: RoamingScope): void {
    this.roaming?.setScope(scope)
  }

  setRoamingReversed(reversed: boolean): void {
    this.roaming?.setReversed(reversed)
  }

  setRoamingViewHeightMode(mode: RoamingViewHeightMode): void {
    this.roaming?.setViewHeightMode(mode)
  }

  setRoamingLoop(loop: boolean): void {
    this.roaming?.setLoop(loop)
  }

  /** 直接控制隧道墙体显隐（供只读预览页临时剖切观察，不修改编辑配置） */
  setWallsVisible(visible: boolean): void {
    this.wallsVisible = visible
    this.tunnelModel?.setWallsVisible(visible)
  }

  /** 开关洞内墙面桩号牌与编辑模式网格桩号标尺显示 */
  setChainageMarkersVisible(visible: boolean): void {
    this.chainageMarkersVisible = visible
    this.chainageMarkers?.setVisible(visible)
    this.gridChainageRuler?.setVisible(visible && this.environmentMode === 'grid')
    this.viewer?.scene.requestRender()
  }

  /** 动态设置桩号标注间距（如 50m / 100m / 200m / 500m）并即时刷新 */
  setChainageSpacing(spacing: number): void {
    const next = Math.max(10, Math.round(spacing))
    if (next === this.chainageSpacing) return
    this.chainageSpacing = next
    const viewer = this.viewer
    if (!viewer || viewer.isDestroyed() || !this.currentSurvey || !this.currentDoc) return
    this.chainageMarkers?.dispose()
    this.chainageMarkers = addStudioChainageMarkers(viewer, this.currentSurvey, this.currentDoc, {
      visible: this.chainageMarkersVisible,
      isDay: getAtmospherePreset(this.atmosphereMode).markersDaylight,
      spacing: this.chainageSpacing,
    })
    this.gridChainageRuler?.dispose()
    this.gridChainageRuler = addStudioGridChainageRuler(viewer, this.currentSurvey, this.currentDoc, {
      visible: this.chainageMarkersVisible && this.environmentMode === 'grid',
      spacing: this.chainageSpacing,
    })
    viewer.scene.requestRender()
  }

  /** 切换独立四态环境氛围与天气（晴天 / 黄昏 / 夜间 / 大雾） */
  setAtmosphereMode(mode: StudioAtmosphereMode): void {
    this.atmosphereMode = mode
    const viewer = this.viewer
    if (!viewer || viewer.isDestroyed()) return
    const preset = getAtmospherePreset(mode)
    this.atmosphere?.setMode(mode)
    this.tunnelModel?.setAtmosphereLighting(preset.portalEnvironment, preset.streetLightsOn)
    this.chainageMarkers?.setDaylight(preset.markersDaylight)
    viewer.scene.requestRender()
  }

  /** 兼容旧版白天 / 夜间切换接口 */
  setTimeOfDay(mode: 'day' | 'night'): void {
    this.setAtmosphereMode(mode === 'day' ? 'sunny' : 'night')
  }

  /** 当前浏览器/GPU 是否支持洞口地形裁切 */
  getClippingSupported(): boolean {
    return this.tunnelModel?.clippingSupported ?? true
  }

  private detachGizmo(): void {
    if (this.activeGizmo) {
      this.activeGizmo.gizmo.dispose()
      this.activeGizmo = null
    }
  }

  private resolveConnectorScene(connectorId: string): {
    connector: NonNullable<TunnelSceneDocument['group']>['connectors'][number]
    virtualDoc: TunnelSceneDocument
    survey: TunnelSurvey
  } | null {
    const doc = this.currentDoc
    if (!doc?.group) return null
    const connector = doc.group.connectors.find(c => c.id === connectorId)
    if (!connector) return null
    const fromUnit = doc.group.tunnels.find(t => t.id === connector.fromTunnelId)
    const toUnit = doc.group.tunnels.find(t => t.id === connector.toTunnelId)
    if (!fromUnit || !toUnit) return null
    const virtualDoc = buildConnectorVirtualDocument(connector, fromUnit, toUnit)
    const adapted = adaptStudioDocToSurvey(virtualDoc)
    return { connector, virtualDoc, survey: adapted.survey }
  }

  private computeFacilityAnchorOnSurvey(
    survey: TunnelSurvey,
    doc: TunnelSceneDocument | null,
    facility: TunnelFacilityItem,
    inConnectorMode = false,
  ): {
    point: Cartesian3
    station: number
    boxSize: [number, number, number]
    outwardSign: 1 | -1
    mode: 'station' | 'offsetFromPortal'
  } | null {
    const lateralOffset = facility.lateralOffset ?? 0
    const heightOffset = facility.heightOffset ?? 0

    let tube = 0
    if ('boreId' in facility && survey.project) {
      const idx = survey.project.bores.findIndex(b => b.id === facility.boreId)
      if (idx >= 0) tube = idx
    }

    switch (facility.type) {
      case 'rain_canopy': {
        const isStart = facility.portalEnd === 'start'
        const outward: 1 | -1 = inConnectorMode ? (isStart ? 1 : -1) : isStart ? -1 : 1
        const edge = inConnectorMode
          ? isStart
            ? 0
            : survey.length
          : isStart
            ? -PORTAL_EXTENSION
            : survey.length + PORTAL_EXTENSION
        const midStation = edge + outward * (facility.offsetFromPortal + facility.length / 2)
        return {
          point: tunnelPoint(survey, tube, midStation, lateralOffset, 4.2 + heightOffset),
          station: midStation,
          boxSize: [facility.length, 11.2, 8.2],
          outwardSign: outward,
          mode: 'offsetFromPortal',
        }
      }
      case 'portal_sign': {
        const isStart = facility.portalEnd === 'start'
        const outward: 1 | -1 = inConnectorMode ? (isStart ? 1 : -1) : isStart ? -1 : 1
        const station = inConnectorMode
          ? isStart
            ? Math.max(4, Math.min(survey.length - 4, facility.offsetFromPortal))
            : Math.max(4, Math.min(survey.length - 4, survey.length - facility.offsetFromPortal))
          : isStart
            ? -PORTAL_EXTENSION - facility.offsetFromPortal
            : survey.length + PORTAL_EXTENSION + facility.offsetFromPortal
        return {
          point: tunnelPoint(survey, tube, station, (isStart ? -4.8 : 4.8) + lateralOffset, 4.65 + heightOffset),
          station,
          boxSize: [1.2, 4.6, 9.3],
          outwardSign: outward,
          mode: 'offsetFromPortal',
        }
      }
      case 'portal_traffic_sign': {
        const isStart = facility.portalEnd === 'start'
        const outward: 1 | -1 = inConnectorMode ? (isStart ? 1 : -1) : isStart ? -1 : 1
        const placement = resolvePortalTrafficSignPlacement(survey, facility, inConnectorMode)
        return {
          point: placement.gizmoCenterWorld,
          station: placement.station,
          boxSize: [1.2, placement.beamSpan + 1.4, 7.6],
          outwardSign: outward,
          mode: 'offsetFromPortal',
        }
      }
      case 'parking_bay': {
        if (inConnectorMode) {
          const st = Math.max(10, Math.min(survey.length - 10, facility.station))
          const sideSign = facility.side === 'left' ? 1 : -1
          return {
            point: tunnelPoint(survey, tube, st, sideSign * (5.5 + facility.extraWidth * 0.5) + lateralOffset, 1.8 + heightOffset),
            station: st,
            boxSize: [facility.length, Math.max(2.5, facility.extraWidth), 3.2],
            outwardSign: 1,
            mode: 'station',
          }
        }
        const outer: -1 | 1 = studioBoreInnerSide(survey, tube) === 1 ? -1 : 1
        const matchedBay = doc ? studioLayoutLayBys(doc, survey, tube).find(b => b.id === facility.id) : undefined
        const baySide: -1 | 1 = matchedBay ? (matchedBay.sideSign === 1 ? outer : (outer === 1 ? -1 : 1)) : outer
        const bayCenter = matchedBay?.center ?? facility.station
        const bayWidth = matchedBay?.width ?? facility.extraWidth
        return {
          point: tunnelPoint(survey, tube, bayCenter, baySide * (4.5 + bayWidth * 0.5) + lateralOffset, 2.2 + heightOffset),
          station: bayCenter,
          boxSize: [facility.length + facility.taperLength, bayWidth + 1.2, 4.4],
          outwardSign: 1,
          mode: 'station',
        }
      }
      case 'pedestrian_passage':
      case 'vehicle_passage': {
        const st = inConnectorMode ? Math.max(6, Math.min(survey.length - 6, facility.station)) : facility.station
        const c0 = tunnelPoint(survey, 0, st, lateralOffset, 0.2 + facility.height / 2 + heightOffset)
        const c1 = survey.tubes.length >= 2
          ? tunnelPoint(survey, 1, st, lateralOffset, 0.2 + facility.height / 2 + heightOffset)
          : null
        const actualLength = facility.length ?? (c1 ? Math.max(2, Cartesian3.distance(c0, c1) - 11.2) : 13)
        const mid = c1 ? Cartesian3.midpoint(c0, c1, new Cartesian3()) : tunnelPoint(survey, 0, st, 12 + lateralOffset, 0.2 + facility.height / 2 + heightOffset)
        return {
          point: mid,
          station: st,
          boxSize: [facility.width + 0.6, actualLength, facility.height + 0.4],
          outwardSign: 1,
          mode: 'station',
        }
      }
      case 'connecting_passage': {
        const isOutside = !inConnectorMode && facility.placement === 'portal_outside'
        const isStart = facility.portalEnd === 'start'
        const outward: 1 | -1 = isOutside ? (isStart ? -1 : 1) : 1
        const station = isOutside
          ? isStart
            ? -PORTAL_EXTENSION - facility.station
            : survey.length + PORTAL_EXTENSION + facility.station
          : inConnectorMode
            ? Math.max(4, Math.min(survey.length - 4, facility.station))
            : facility.station
        const h = isOutside || inConnectorMode ? 0.45 : 0.2 + facility.height / 2
        const mid =
          survey.tubes.length >= 2
            ? Cartesian3.midpoint(
                tunnelPoint(survey, 0, station, lateralOffset, h + heightOffset),
                tunnelPoint(survey, 1, station, lateralOffset, h + heightOffset),
                new Cartesian3(),
              )
            : tunnelPoint(survey, 0, station, 12 + lateralOffset, h + heightOffset)
        return {
          point: mid,
          station,
          boxSize: [facility.length, facility.width, isOutside || inConnectorMode ? 0.6 : facility.height + 0.4],
          outwardSign: outward,
          mode: 'station',
        }
      }
    }
  }

  private computeFacilityAnchor(facility: TunnelFacilityItem): {
    point: Cartesian3
    station: number
    boxSize: [number, number, number]
    outwardSign: 1 | -1
    mode: 'station' | 'offsetFromPortal'
  } | null {
    const survey = this.currentSurvey
    if (!survey) return null
    return this.computeFacilityAnchorOnSurvey(survey, this.currentDoc, facility, false)
  }

  private mountDeviceGizmoOnSurvey(
    viewer: Viewer,
    survey: TunnelSurvey,
    device: TunnelDeviceItem,
    onCommitPatch: (patch: Partial<TunnelDeviceItem>) => void,
  ): void {
    const anchorPoint = computeDeviceAnchorPoint(survey, device)
    const gizmoSize = computeDeviceGizmoSize(device)
    const deviceFrame = surveyFrameAt(survey, device.station, anchorPoint)
    const deviceTubeIdx = Math.max(
      0,
      survey.project?.bores.findIndex(b => b.id === device.boreId) ?? 0,
    )

    const gizmo = createStudioTransformGizmo(viewer, deviceFrame, gizmoSize, {
      mode: this.gizmoMode,
      allowRotate: true,
      allowScale: true,
      initialScale: device.scale || 1,
      onCommit: state => {
        const round2 = (v: number) => Math.round(v * 100) / 100
        const round1 = (v: number) => Math.round(v * 10) / 10
        const patch: Partial<TunnelDeviceItem> = {}
        if (
          Math.abs(state.offset.x) >= 0.02 ||
          Math.abs(state.offset.y) >= 0.02 ||
          Math.abs(state.offset.z) >= 0.02
        ) {
          if (survey.isCurved && survey.projectWorldPoint) {
            const localDelta = new Cartesian3(state.offset.x, -state.offset.y, state.offset.z)
            const deltaWorld = Matrix4.multiplyByPointAsVector(deviceFrame, localDelta, new Cartesian3())
            const basePoint = tunnelPoint(
              survey,
              deviceTubeIdx,
              device.station,
              device.lateralOffset,
              device.heightOffset,
            )
            const movedWorld = Cartesian3.add(basePoint, deltaWorld, new Cartesian3())
            const proj = survey.projectWorldPoint(movedWorld, deviceTubeIdx)
            if (proj) {
              patch.station = round2(proj.station)
              patch.lateralOffset = round2(proj.lateral)
              patch.heightOffset = round2(proj.height)
            } else {
              patch.station = round2(device.station + state.offset.x)
              patch.lateralOffset = round2(device.lateralOffset - state.offset.y)
              patch.heightOffset = round2(device.heightOffset + state.offset.z)
            }
          } else {
            patch.station = round2(device.station + state.offset.x)
            patch.lateralOffset = round2(device.lateralOffset - state.offset.y)
            patch.heightOffset = round2(device.heightOffset + state.offset.z)
          }
        }
        if (Math.abs(state.yawDelta) >= 0.5) {
          let nextYaw = round1((device.heading ?? 0) + state.yawDelta)
          if (nextYaw > 360) nextYaw -= 360
          if (nextYaw < -180) nextYaw += 360
          patch.heading = nextYaw
        }
        if (Math.abs(state.pitchDelta) >= 0.5) {
          patch.pitch = round1((device.pitch ?? 0) + state.pitchDelta)
        }
        if (Math.abs(state.rollDelta) >= 0.5) {
          patch.roll = round1((device.roll ?? 0) + state.rollDelta)
        }
        if (Math.abs(state.scale - (device.scale || 1)) >= 0.02) {
          patch.scale = round1(state.scale)
        }
        if (Object.keys(patch).length > 0) {
          onCommitPatch(patch)
        }
      },
    })
    this.activeGizmo = { targetId: device.id, gizmo }
  }

  private mountFacilityGizmoOnSurvey(
    viewer: Viewer,
    survey: TunnelSurvey,
    doc: TunnelSceneDocument | null,
    facility: TunnelFacilityItem,
    inConnectorMode: boolean,
    onCommitPatch: (patch: Partial<TunnelFacilityItem>) => void,
  ): void {
    const anchor = this.computeFacilityAnchorOnSurvey(survey, doc, facility, inConnectorMode)
    if (!anchor) return

    const baseX =
      anchor.mode === 'offsetFromPortal'
        ? (facility as { offsetFromPortal: number }).offsetFromPortal
        : (facility as { station: number }).station
    const baseY = facility.lateralOffset ?? 0
    const baseZ = facility.heightOffset ?? 0

    const isRotatableFacility =
      facility.type === 'portal_sign' || facility.type === 'portal_traffic_sign'

    const facilityFrame = surveyFrameAt(survey, anchor.station, anchor.point)
    const gizmo = createStudioTransformGizmo(viewer, facilityFrame, anchor.boxSize, {
      mode: isRotatableFacility ? this.gizmoMode : 'translate',
      allowRotate: isRotatableFacility,
      allowScale: false,
      onCommit: state => {
        const round1 = (v: number) => Math.round(v * 10) / 10
        const patch: Partial<TunnelFacilityItem> = {}
        if (
          Math.abs(state.offset.x) >= 0.05 ||
          Math.abs(state.offset.y) >= 0.05 ||
          Math.abs(state.offset.z) >= 0.05
        ) {
          const nextX = round1(baseX + state.offset.x * anchor.outwardSign)
          const nextY = round1(baseY - state.offset.y)
          const nextZ = round1(baseZ + state.offset.z)
          patch.lateralOffset = nextY
          patch.heightOffset = nextZ
          if (anchor.mode === 'offsetFromPortal') {
            const minOff = inConnectorMode ? 4 : -60
            const maxOff = inConnectorMode ? Math.max(20, survey.length - 8) : 200
            ;(patch as Partial<{ offsetFromPortal: number }>).offsetFromPortal = Math.max(
              minOff,
              Math.min(maxOff, nextX),
            )
          } else {
            const minSt = inConnectorMode ? 4 : 10
            const maxSt = Math.max(minSt + 2, survey.length - (inConnectorMode ? 4 : 10))
            ;(patch as Partial<{ station: number }>).station = Math.max(minSt, Math.min(maxSt, nextX))
          }
        }
        if (isRotatableFacility && Math.abs(state.yawDelta) >= 0.5) {
          let nextHeading = round1((facility.heading ?? 0) + state.yawDelta)
          if (nextHeading > 360) nextHeading -= 360
          if (nextHeading < -180) nextHeading += 360
          patch.heading = nextHeading
        }
        if (Object.keys(patch).length > 0) {
          onCommitPatch(patch)
        }
      },
    })

    this.activeGizmo = { targetId: facility.id, gizmo }
  }

  private refreshActiveGizmo(): void {
    this.detachGizmo()
    const viewer = this.viewer
    const survey = this.currentSurvey
    const doc = this.currentDoc
    if (!viewer || viewer.isDestroyed() || !survey || !doc) return

    // 1. 主隧道机电设备 Gizmo
    if (this.selectedDeviceId) {
      const device = (doc.devices ?? []).find(d => d.id === this.selectedDeviceId && d.visible)
      if (!device) return
      this.mountDeviceGizmoOnSurvey(viewer, survey, device, patch => {
        this.callbacks.onMoveDevice?.(device.id, patch)
      })
      return
    }

    // 2. 主隧道土建设施 Gizmo
    if (this.selectedFacilityId) {
      const facility = doc.facilities.find(f => f.id === this.selectedFacilityId && f.visible)
      if (!facility) return
      this.mountFacilityGizmoOnSurvey(viewer, survey, doc, facility, false, patch => {
        this.callbacks.onMoveFacility?.(facility.id, patch)
      })
      return
    }

    // 3. 隧道群连接段机电设备 Gizmo（平移 + 旋转 + 缩放，支持弯曲连接段）
    if (this.selectedConnectorDevice) {
      const { connectorId, id } = this.selectedConnectorDevice
      const resolved = this.resolveConnectorScene(connectorId)
      const device = resolved?.connector.devices?.find(d => d.id === id && d.visible)
      if (!resolved || !device) return
      this.mountDeviceGizmoOnSurvey(viewer, resolved.survey, device, patch => {
        this.callbacks.onMoveConnectorDevice?.(connectorId, device.id, patch)
      })
      return
    }

    // 4. 隧道群连接段土建设施 Gizmo（平移 + 可选旋转）
    if (this.selectedConnectorFacility) {
      const { connectorId, id } = this.selectedConnectorFacility
      const resolved = this.resolveConnectorScene(connectorId)
      const facility = resolved?.connector.facilities?.find(f => f.id === id && f.visible)
      if (!resolved || !facility) return
      this.mountFacilityGizmoOnSurvey(viewer, resolved.survey, resolved.virtualDoc, facility, true, patch => {
        this.callbacks.onMoveConnectorFacility?.(connectorId, facility.id, patch)
      })
    }
  }

  /** 开关同屏隧道群上下文（相邻隧道与连接段）显隐 */
  setGroupContextVisible(visible: boolean): void {
    this.groupContextVisible = visible
    this.groupContext?.setContextVisible(visible)
    this.viewer?.scene.requestRender()
  }

  /** 平滑飞镜聚焦到指定相邻隧道连接段 */
  focusConnector(connectorId: string): void {
    const viewer = this.viewer
    const doc = this.currentDoc
    if (!viewer || viewer.isDestroyed() || !doc?.group) return
    const conn = doc.group.connectors.find(c => c.id === connectorId)
    if (!conn) return
    const fromUnit = doc.group.tunnels.find(t => t.id === conn.fromTunnelId)
    const toUnit = doc.group.tunnels.find(t => t.id === conn.toTunnelId)
    if (!fromUnit || !toUnit) return
    const geom = resolveConnectorGeometry(
      fromUnit.tunnel,
      toUnit.tunnel,
      conn.structureType,
      conn.controlPoints,
    )
    const target = new Cartesian3(geom.midEcef.x, geom.midEcef.y, geom.midEcef.z + 5)
    const range = Math.max(95, Math.min(620, geom.actualGapMeters * 1.15 + 90))
    viewer.camera.flyToBoundingSphere(new BoundingSphere(target, 1), {
      duration: 0.85,
      offset: new HeadingPitchRange(
        CesiumMath.toRadians(geom.midHeadingDeg - 38),
        CesiumMath.toRadians(-32),
        range,
      ),
    })
    this.orbit?.setTarget(target)
    viewer.scene.requestRender()
  }

  /** 平滑飞镜聚焦到连接段上的指定机电设备 */
  focusConnectorDevice(connectorId: string, deviceId: string): void {
    const viewer = this.viewer
    if (!viewer || viewer.isDestroyed()) return
    const resolved = this.resolveConnectorScene(connectorId)
    const dev = resolved?.connector.devices?.find(d => d.id === deviceId)
    if (!resolved || !dev) return
    const point = computeDeviceAnchorPoint(resolved.survey, dev)
    const heading = surveyHeadingAt(resolved.survey, dev.station)
    viewer.camera.flyToBoundingSphere(new BoundingSphere(point, 1), {
      duration: 0.8,
      offset: new HeadingPitchRange(
        CesiumMath.toRadians(heading - 24),
        CesiumMath.toRadians(-16),
        28,
      ),
    })
    this.orbit?.setTarget(point)
    viewer.scene.requestRender()
  }

  /** 平滑飞镜聚焦到连接段上的指定土建设施 */
  focusConnectorFacility(connectorId: string, facilityId: string): void {
    const viewer = this.viewer
    if (!viewer || viewer.isDestroyed()) return
    const resolved = this.resolveConnectorScene(connectorId)
    const facility = resolved?.connector.facilities?.find(f => f.id === facilityId)
    if (!resolved || !facility) return
    const anchor = this.computeFacilityAnchorOnSurvey(resolved.survey, resolved.virtualDoc, facility, true)
    if (!anchor) return
    const heading = surveyHeadingAt(resolved.survey, anchor.station)
    const range = facility.type === 'parking_bay' ? 62 : 48
    viewer.camera.flyToBoundingSphere(new BoundingSphere(anchor.point, 1), {
      duration: 0.8,
      offset: new HeadingPitchRange(
        CesiumMath.toRadians(heading - 24),
        CesiumMath.toRadians(-20),
        range,
      ),
    })
    this.orbit?.setTarget(anchor.point)
    viewer.scene.requestRender()
  }

  /** 切换常用相机视角预设 */
  focusPreset(preset: StudioCameraPreset, animate = true): void {
    this.roaming?.stop()
    const viewer = this.viewer
    const survey = this.currentSurvey
    if (!viewer || viewer.isDestroyed() || !survey) return

    const midHeading = surveyHeadingAt(survey, survey.length * 0.5)
    let target: Cartesian3
    let camHeading = midHeading
    let pitch = -18
    let range = 122

    switch (preset) {
      case 'group_overview': {
        const sphere = this.groupContext?.getGroupBoundingSphere()
        if (sphere) {
          target = sphere.center
          camHeading = midHeading - 58
          pitch = -42
          range = Math.max(480, sphere.radius * 2.15)
        } else {
          target = survey.center
          camHeading = midHeading - 70
          pitch = -38
          range = Math.max(300, survey.length * 1.35)
        }
        break
      }
      case 'overview':
        target = survey.center
        camHeading = midHeading - 70
        pitch = -38
        range = Math.max(300, survey.length * 1.35)
        break
      case 'start_portal': {
        const midLat = survey.project?.bores.length
          ? survey.project.bores.reduce((sum, b) => sum + b.offset, 0) / survey.project.bores.length
          : 0
        target = survey.actualPointAt
          ? survey.actualPointAt(0, -PORTAL_EXTENSION + 2, (survey.project?.bores[0]?.offset ?? 12) - midLat, 4.8)
          : tunnelPoint(survey, 0, -PORTAL_EXTENSION + 2, 12, 4.8)
        camHeading = surveyHeadingAt(survey, -PORTAL_EXTENSION) - 3
        pitch = -9
        range = 40
        break
      }
      case 'end_portal': {
        const midLat = survey.project?.bores.length
          ? survey.project.bores.reduce((sum, b) => sum + b.offset, 0) / survey.project.bores.length
          : 0
        target = survey.actualPointAt
          ? survey.actualPointAt(0, survey.length + PORTAL_EXTENSION - 2, (survey.project?.bores[0]?.offset ?? 12) - midLat, 4.8)
          : tunnelPoint(survey, 0, survey.length + PORTAL_EXTENSION - 2, 12, 4.8)
        camHeading = surveyHeadingAt(survey, survey.length + PORTAL_EXTENSION) + 177
        pitch = -9
        range = 40
        break
      }
      case 'interior': {
        const station = Math.min(survey.length * 0.25, 220)
        target = tunnelPoint(survey, 0, station, 0, 2.2)
        camHeading = surveyHeadingAt(survey, station)
        pitch = -6
        range = 32
        break
      }
    }

    const offset = new HeadingPitchRange(
      CesiumMath.toRadians(camHeading),
      CesiumMath.toRadians(pitch),
      range,
    )

    if (animate) {
      viewer.camera.flyToBoundingSphere(new BoundingSphere(target, 1), { duration: 0.9, offset })
    } else {
      viewer.camera.lookAt(target, offset)
      viewer.camera.lookAtTransform(Matrix4.IDENTITY)
    }
    this.orbit?.setTarget(target)
    viewer.scene.requestRender()
  }

  /** 平滑定位相机到指定隧道设施 */
  focusFacility(facility: TunnelFacilityItem): void {
    this.roaming?.stop()
    const viewer = this.viewer
    const survey = this.currentSurvey
    if (!viewer || viewer.isDestroyed() || !survey) return

    const anchor = this.computeFacilityAnchor(facility)
    if (!anchor) return

    const heading = surveyHeadingAt(survey, anchor.station)
    const range = facility.type === 'parking_bay' ? 68 : 58
    viewer.camera.flyToBoundingSphere(new BoundingSphere(anchor.point, 1), {
      duration: 0.85,
      offset: new HeadingPitchRange(
        CesiumMath.toRadians(heading - 20),
        CesiumMath.toRadians(-18),
        range,
      ),
    })
    this.orbit?.setTarget(anchor.point)
    viewer.scene.requestRender()
  }

  /**
   * 读取当前 3D 相机观察中心点对应的所属洞筒与桩号（用于“看哪加哪”默认落位）
   */
  getCameraPlacementHint(): { boreId: string; station: number } | null {
    const survey = this.currentSurvey
    const target = this.orbit?.getTarget()
    if (!survey || !target || !survey.project?.bores.length) return null

    if (survey.projectWorldPoint) {
      const proj = survey.projectWorldPoint(target)
      if (!proj || Math.abs(proj.lateral) > 80 || proj.station < -200 || proj.station > survey.length + 200) {
        return null
      }
      const boreId = survey.project.bores[proj.tube]?.id ?? survey.project.bores[0]!.id
      return { boreId, station: Math.round(proj.station * 10) / 10 }
    }

    let bestTube = 0
    let bestLateralDist = Infinity
    let bestStation = 40

    for (const tube of boreIndices(survey)) {
      const origin = tunnelPoint(survey, tube, 0, 0, 0)
      const inv = Matrix4.inverse(surveyFrameAt(survey, 0, origin), new Matrix4())
      const local = Matrix4.multiplyByPoint(inv, target, new Cartesian3())
      const lateralDist = Math.abs(local.y)
      if (lateralDist < bestLateralDist) {
        bestLateralDist = lateralDist
        bestTube = tube
        bestStation = local.x
      }
    }

    if (bestLateralDist > 80 || bestStation < -200 || bestStation > survey.length + 200) {
      return null
    }

    const boreId = survey.project.bores[bestTube]?.id ?? survey.project.bores[0]!.id
    return { boreId, station: Math.round(bestStation * 10) / 10 }
  }

  /** 平滑定位相机到指定机电设备（按设备类型自动挑选最佳正视角度，避免隔墙遮挡） */
  focusDevice(device: TunnelDeviceItem): void {
    this.roaming?.stop()
    const viewer = this.viewer
    const survey = this.currentSurvey
    if (!viewer || viewer.isDestroyed() || !survey) return

    const point = computeDeviceAnchorPoint(survey, device)
    const heading = surveyHeadingAt(survey, device.station)
    let camHeading = heading - 18
    let pitch = -14
    let range = 18

    if (device.kind === 'vms') {
      camHeading = heading
      pitch = -4
      range = 17
    } else if (device.kind === 'jet_fan') {
      camHeading = heading - 8
      pitch = 6
      range = 12
    } else if (device.kind === 'lane_indicator') {
      camHeading = heading
      pitch = -3
      range = 13
    } else if (device.kind === 'basic_light' || device.kind === 'enhanced_light') {
      camHeading = heading - 12
      pitch = 4
      range = 13
    } else if (device.kind === 'pedestrian_shutter' || device.kind === 'vehicle_shutter') {
      camHeading = heading - 26
      pitch = -8
      range = 13
    } else if (device.kind === 'streetlight' || device.kind === 'traffic_signal') {
      camHeading = heading - 24
      pitch = -12
      range = 22
    }

    viewer.camera.flyToBoundingSphere(new BoundingSphere(point, 1), {
      duration: 0.8,
      offset: new HeadingPitchRange(
        CesiumMath.toRadians(camHeading),
        CesiumMath.toRadians(pitch),
        range,
      ),
    })
    this.orbit?.setTarget(point)
    viewer.scene.requestRender()
  }

  /** 清除临时 3D 联动高亮信标 */
  clearHighlightBeacon(): void {
    if (this.highlightTimer !== null) {
      window.clearTimeout(this.highlightTimer)
      this.highlightTimer = null
    }
    const viewer = this.viewer
    if (viewer && !viewer.isDestroyed()) {
      for (const entity of this.highlightEntities) {
        viewer.entities.remove(entity)
      }
      viewer.scene.requestRender()
    }
    this.highlightEntities = []
  }

  /** 在 3D 场景中为刚被联动操控的设备/设施渲染 6.5 秒隔墙穿透高亮信标与状态浮标 */
  highlightRealtimeTarget(options: {
    targetType: 'device' | 'facility'
    targetId: string
    title: string
    subtitle?: string
    durationMs?: number
  }): void {
    this.clearHighlightBeacon()
    const viewer = this.viewer
    const survey = this.currentSurvey
    const doc = this.currentDoc
    if (!viewer || viewer.isDestroyed() || !survey || !doc) return

    let anchorPoint: Cartesian3 | null = null
    let pickId = ''
    if (options.targetType === 'device') {
      const dev = (doc.devices ?? []).find(d => d.id === options.targetId)
      if (!dev) return
      anchorPoint = computeDeviceAnchorPoint(survey, dev)
      pickId = `${STUDIO_DEVICE_PICK_PREFIX}${dev.id}`
    } else {
      const fac = doc.facilities.find(f => f.id === options.targetId)
      if (!fac) return
      anchorPoint = this.computeFacilityAnchor(fac)?.point ?? null
      pickId = `studio-facility:${fac.id}:beacon`
    }
    if (!anchorPoint) return

    const canvas = document.createElement('canvas')
    canvas.width = 460
    canvas.height = 112
    const ctx = canvas.getContext('2d')!
    ctx.clearRect(0, 0, canvas.width, canvas.height)

    ctx.beginPath()
    ctx.roundRect(6, 6, canvas.width - 12, canvas.height - 24, 18)
    ctx.fillStyle = 'rgba(11, 22, 40, 0.92)'
    ctx.fill()
    ctx.lineWidth = 3
    ctx.strokeStyle = '#38d9a9'
    ctx.stroke()

    ctx.beginPath()
    ctx.moveTo(canvas.width / 2 - 10, canvas.height - 18)
    ctx.lineTo(canvas.width / 2 + 10, canvas.height - 18)
    ctx.lineTo(canvas.width / 2, canvas.height - 4)
    ctx.closePath()
    ctx.fillStyle = '#38d9a9'
    ctx.fill()

    ctx.beginPath()
    ctx.arc(32, 34, 7, 0, Math.PI * 2)
    ctx.fillStyle = '#38d9a9'
    ctx.fill()

    ctx.fillStyle = '#ffffff'
    ctx.font = '700 24px "PingFang SC", "Microsoft YaHei", sans-serif'
    ctx.textBaseline = 'middle'
    ctx.fillText(options.title.slice(0, 22), 50, 34)

    ctx.fillStyle = '#9be8d0'
    ctx.font = '500 19px "PingFang SC", "Microsoft YaHei", sans-serif'
    ctx.fillText((options.subtitle ?? '实时联动已生效').slice(0, 26), 50, 66)

    const beaconPoint = viewer.entities.add({
      id: pickId,
      position: anchorPoint,
      point: {
        pixelSize: 16,
        color: Color.fromCssColorString('#38d9a9'),
        outlineColor: Color.WHITE,
        outlineWidth: 3,
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
      },
      billboard: {
        image: canvas.toDataURL('image/png'),
        scale: 0.56,
        verticalOrigin: VerticalOrigin.BOTTOM,
        pixelOffset: new Cartesian2(0, -16),
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
      },
    })
    this.highlightEntities.push(beaconPoint)
    viewer.scene.requestRender()

    this.highlightTimer = window.setTimeout(() => {
      this.clearHighlightBeacon()
    }, options.durationMs ?? 6500)
  }

  /** 挂载实景运行监控 3D 实时图层（车流、设备告警标牌与交通事件现场） */
  mountLiveOperations(
    vehicles: readonly MockVehicleConfig[],
    alerts: readonly MockDeviceAlert[],
    events: readonly MockTrafficEvent[],
    onSnapshots?: (snapshots: LiveVehicleSnapshot[]) => void,
    onPerfStats?: (stats: LiveTrafficPerfStats) => void,
  ): void {
    this.liveOverlay?.dispose()
    this.liveOverlay = null
    const viewer = this.viewer
    const survey = this.currentSurvey
    const doc = this.currentDoc
    if (!viewer || viewer.isDestroyed() || !survey || !doc) return
    this.liveOverlay = createStudioLiveOverlay(
      viewer,
      survey,
      doc,
      vehicles,
      alerts,
      events,
      onSnapshots,
      onPerfStats,
    )
  }

  /** 切换实景运行车流显隐 */
  setLiveTrafficVisible(visible: boolean): void {
    this.liveOverlay?.setTrafficVisible(visible)
  }

  /** 暂停或恢复实景运行车流仿真 */
  setLiveTrafficPaused(paused: boolean): void {
    this.liveOverlay?.setTrafficPaused(paused)
  }

  /** 动态调节实景运行车流密度（低峰 / 正常 / 高峰 / 超高峰 / 500车） */
  setLiveTrafficDensity(density: TrafficDensity): void {
    this.liveOverlay?.setTrafficDensity(density)
  }

  /** 开关 500 车两级 LOD 渲染（关闭后全部车辆直接加载独立 GLB 压测对比帧率） */
  setLiveTrafficLodEnabled(enabled: boolean): void {
    this.liveOverlay?.setTrafficLodEnabled(enabled)
  }

  /** 刷新 3D 场景中的设备告警/故障标牌 */
  updateLiveAlerts(alerts: readonly MockDeviceAlert[]): void {
    this.liveOverlay?.updateAlerts(alerts)
  }

  /** 刷新 3D 场景中的交通事件现场与阻断排队状态 */
  updateLiveEvents(events: readonly MockTrafficEvent[]): void {
    this.liveOverlay?.updateEvents(events)
  }

  /** 通过 WASD 键盘方向输入在水平面平滑移动相机 */
  moveCameraByWASD(rightAxis: number, forwardAxis: number, dtSeconds: number, fast = false): void {
    if (!this.orbit || dtSeconds <= 0) return
    this.roaming?.stop()
    const len = Math.hypot(rightAxis, forwardAxis)
    if (len < 1e-4) return
    const range = Math.max(8, this.orbit.getRange())
    const baseSpeed = Math.min(260, Math.max(16, range * 0.6))
    const speed = baseSpeed * (fast ? 2.2 : 1)
    const dist = speed * dtSeconds
    this.orbit.panByMeters((rightAxis / len) * dist, (forwardAxis / len) * dist)
  }

  /** 平滑飞镜定位到隧道内任意洞筒、桩号与横向位置（用于告警/事件/车辆追踪） */
  flyToTunnelPoint(
    boreId: string,
    station: number,
    lateralOffset = 0,
    heightOffset = 2.0,
    range = 26,
  ): void {
    this.roaming?.stop()
    const viewer = this.viewer
    const survey = this.currentSurvey
    if (!viewer || viewer.isDestroyed() || !survey) return

    const tubeIdx = survey.project?.bores.findIndex(b => b.id === boreId) ?? -1
    const tube = tubeIdx >= 0 ? tubeIdx : 0
    const point = tunnelPoint(survey, tube, station, lateralOffset, heightOffset)
    const heading = surveyHeadingAt(survey, station)
    viewer.camera.flyToBoundingSphere(new BoundingSphere(point, 1), {
      duration: 0.85,
      offset: new HeadingPitchRange(
        CesiumMath.toRadians(heading - 20),
        CesiumMath.toRadians(-16),
        range,
      ),
    })
    this.orbit?.setTarget(point)
    viewer.scene.requestRender()
  }

  private pickDeviceByRay(position: Cartesian2): string | null {
    const viewer = this.viewer
    const survey = this.currentSurvey
    const doc = this.currentDoc
    if (!viewer || viewer.isDestroyed() || !survey || !doc) return null

    const ray = viewer.camera.getPickRay(position)
    if (!ray) return null

    const inv = new Matrix4()
    const localOrigin = new Cartesian3()
    const localDir = new Cartesian3()
    let bestId: string | null = null
    let bestDist = 450

    for (const dev of doc.devices ?? []) {
      if (!dev.visible) continue
      const anchor = computeDeviceAnchorPoint(survey, dev)
      const boxSize = computeDeviceGizmoSize(dev)
      const frame = surveyFrameAt(survey, dev.station, anchor)
      Matrix4.inverse(frame, inv)
      Matrix4.multiplyByPoint(inv, ray.origin, localOrigin)
      Matrix4.multiplyByPointAsVector(inv, ray.direction, localDir)

      const hx = boxSize[0] * 0.5 + 0.08
      const hy = boxSize[1] * 0.5 + 0.08
      const hz = boxSize[2] * 0.5 + 0.08

      let tMin = 0
      let tMax = bestDist
      const axes: readonly [number, number, number][] = [
        [localOrigin.x, localDir.x, hx],
        [localOrigin.y, localDir.y, hy],
        [localOrigin.z, localDir.z, hz],
      ]
      let missed = false
      for (const [o, d, h] of axes) {
        if (Math.abs(d) < 1e-8) {
          if (o < -h || o > h) {
            missed = true
            break
          }
        } else {
          let t1 = (-h - o) / d
          let t2 = (h - o) / d
          if (t1 > t2) {
            const tmp = t1
            t1 = t2
            t2 = tmp
          }
          if (t1 > tMin) tMin = t1
          if (t2 < tMax) tMax = t2
          if (tMin > tMax) {
            missed = true
            break
          }
        }
      }
      if (!missed && tMax >= Math.max(0, tMin)) {
        const hitDist = tMin >= 0 ? tMin : tMax
        if (hitDist < bestDist) {
          bestDist = hitDist
          bestId = dev.id
        }
      }
    }
    return bestId
  }

  private bindPicking(): void {
    const viewer = this.viewer
    if (!viewer) return

    this.clickHandler = new ScreenSpaceEventHandler(viewer.scene.canvas)
    this.clickHandler.setInputAction((movement: { position: import('cesium').Cartesian2 }) => {
      // 1. 优先使用 drillPick 穿透前方的半透明光锥/光晕等纯视觉图元
      const picks = viewer.scene.drillPick(movement.position, 16)
      let pickedDeviceId: string | null = null
      let pickedFacilityId: string | null = null
      let pickedControlKey: CenterlinePointKey | null = null
      let pickedInsertSegment: number | null = null
      let pickedGroupTunnelId: string | null = null
      let pickedConnectorId: string | null = null
      let pickedConnDevice: { connectorId: string; deviceId: string } | null = null
      let pickedConnFacility: { connectorId: string; facilityId: string } | null = null

      for (const picked of picks) {
        const rawId: unknown =
          typeof picked?.id === 'string'
            ? picked.id
            : typeof picked?.id?.id === 'string'
              ? picked.id.id
              : typeof picked?.primitive?.id === 'string'
                ? picked.primitive.id
                : undefined
        if (typeof rawId !== 'string') continue

        if (this.centerlineEditVisible && rawId.startsWith(CENTERLINE_CP_PICK_PREFIX)) {
          pickedControlKey = rawId.slice(CENTERLINE_CP_PICK_PREFIX.length) || null
          break
        }
        if (this.centerlineEditVisible && rawId.startsWith(CENTERLINE_INSERT_PICK_PREFIX)) {
          const parsedIdx = Number(rawId.slice(CENTERLINE_INSERT_PICK_PREFIX.length))
          if (Number.isInteger(parsedIdx) && parsedIdx >= 0) {
            pickedInsertSegment = parsedIdx
            break
          }
        }
        if (!pickedDeviceId && rawId.startsWith(STUDIO_DEVICE_PICK_PREFIX)) {
          pickedDeviceId = rawId.slice(STUDIO_DEVICE_PICK_PREFIX.length) || null
          break
        }
        if (!pickedFacilityId && rawId.startsWith('studio-facility:')) {
          pickedFacilityId = rawId.split(':')[1] || null
        }
        if (!pickedConnDevice && rawId.startsWith(GROUP_CONNECTOR_DEVICE_PREFIX)) {
          const rest = rawId.slice(GROUP_CONNECTOR_DEVICE_PREFIX.length)
          const parts = rest.split(':')
          if (parts[0] && parts[1]) {
            pickedConnDevice = {
              connectorId: parts[0],
              deviceId: parts[1],
            }
            break
          }
        }
        if (!pickedConnFacility && rawId.startsWith(GROUP_CONNECTOR_FACILITY_PREFIX)) {
          const rest = rawId.slice(GROUP_CONNECTOR_FACILITY_PREFIX.length)
          const parts = rest.split(':')
          if (parts[0] && parts[1]) {
            pickedConnFacility = {
              connectorId: parts[0],
              facilityId: parts[1],
            }
          }
        }
        if (!pickedConnectorId && rawId.startsWith(GROUP_CONNECTOR_PICK_PREFIX)) {
          pickedConnectorId = rawId.slice(GROUP_CONNECTOR_PICK_PREFIX.length).split(':')[0] || null
        }
        if (!pickedGroupTunnelId && rawId.startsWith(GROUP_TUNNEL_PICK_PREFIX)) {
          pickedGroupTunnelId = rawId.slice(GROUP_TUNNEL_PICK_PREFIX.length).split(':')[0] || null
        }
      }

      if (pickedControlKey) {
        this.setSelectedControlPoint(pickedControlKey)
        this.callbacks.onSelectControlPoint?.(pickedControlKey)
        return
      }

      if (pickedInsertSegment !== null) {
        this.callbacks.onInsertControlPoint?.(pickedInsertSegment)
        return
      }

      if (pickedDeviceId) {
        this.callbacks.onSelectDevice?.(pickedDeviceId)
        return
      }

      if (pickedConnDevice) {
        this.callbacks.onSelectConnectorDevice?.(pickedConnDevice.connectorId, pickedConnDevice.deviceId)
        return
      }

      // 2. 兜底：若被半透明地形/光束或细小模型边缘遮挡导致 drillPick 未命中设备，用 3D 射线-包围盒精确拾取最近设备
      const rayDeviceId = this.pickDeviceByRay(movement.position)
      if (rayDeviceId) {
        this.callbacks.onSelectDevice?.(rayDeviceId)
        return
      }

      if (pickedConnFacility) {
        this.callbacks.onSelectConnectorFacility?.(
          pickedConnFacility.connectorId,
          pickedConnFacility.facilityId,
        )
        return
      }

      if (pickedFacilityId) {
        this.callbacks.onSelectFacility?.(pickedFacilityId)
        return
      }

      if (pickedConnectorId) {
        this.callbacks.onSelectConnector?.(pickedConnectorId)
        return
      }

      if (pickedGroupTunnelId) {
        this.callbacks.onSelectGroupTunnel?.(pickedGroupTunnelId)
      }
    }, ScreenSpaceEventType.LEFT_CLICK)
  }

  private disposeSceneHandles(): void {
    this.portalBoards?.dispose()
    this.portalBoards = null
    this.trafficSigns?.dispose()
    this.trafficSigns = null
    this.chainageMarkers?.dispose()
    this.chainageMarkers = null
    this.gridChainageRuler?.dispose()
    this.gridChainageRuler = null
    this.groupContext?.dispose()
    this.groupContext = null
    this.lastGroupContextKey = ''
    this.tunnelModel?.dispose()
    this.tunnelModel = null
  }

  dispose(): void {
    this.disposed = true
    this.pendingDoc = null
    this.clearHighlightBeacon()
    this.clearPreviewSelectionHighlight()
    this.detachGizmo()
    this.centerlineEditor?.dispose()
    this.centerlineEditor = null
    this.atmosphere?.dispose()
    this.atmosphere = null
    this.liveOverlay?.dispose()
    this.liveOverlay = null
    this.deviceRenderer?.dispose()
    this.deviceRenderer = null
    this.cameraGuard?.dispose()
    this.cameraGuard = null
    this.roaming?.dispose()
    this.roaming = null
    this.orbit?.dispose()
    this.orbit = null
    this.stopInteriorTerrainBypass?.()
    this.stopInteriorTerrainBypass = null
    this.clickHandler?.destroy()
    this.clickHandler = null
    this.resizeObserver?.disconnect()
    this.resizeObserver = null
    this.disposeSceneHandles()
    this.portalWindows?.dispose()
    this.portalWindows = null
    this.rawTerrainProvider = null
    this.flattenedTerrainProvider = null
    this.terrainFlatteningApplied = false
    if (this.viewer && !this.viewer.isDestroyed()) {
      this.viewer.destroy()
    }
    this.viewer = null
  }
}
