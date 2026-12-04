<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { loadRuntimeConfig } from '../../config/runtimeConfig'
import { useAppRouter } from '../../router'
import { useTunnelStudioStore } from '../store/useTunnelStudioStore'
import {
  STUDIO_ATMOSPHERE_PRESETS,
  StudioCesiumEngine,
  type LiveTrafficPerfStats,
  type RoamingScope,
  type RoamingStateSnapshot,
  type RoamingViewHeightMode,
  type StudioAtmosphereMode,
  type StudioCameraPreset,
  type StudioEnvironmentMode,
} from '../engine/StudioCesiumEngine'
import {
  applyRealtimeCommand,
  createCommandId,
  createInitialRuntimeState,
  resolveEffectiveSceneDocument,
  type RealtimeFocusTarget,
  type TunnelRuntimeState,
} from '../realtime/realtimeProtocol'
import {
  createTunnelRealtimeClient,
  readStoredRealtimePreference,
  type RealtimeConnectionInfo,
  type TunnelRealtimeClient,
} from '../realtime/realtimeClient'
import {
  buildDeviceLiveDetail,
  buildFacilityLiveDetail,
  createMockDeviceAlertsForDoc,
  createMockTrafficEventsForDoc,
  createMockVehiclesForDoc,
  type LiveEntityDetail,
  type LiveVehicleSnapshot,
  type MockDeviceAlert,
  type MockTrafficEvent,
  type TrafficDensity,
} from '../monitor/studioMockOperations'
import type { DeviceRuntimeParams } from '../devices/deviceSchema'
import { DEFAULT_CAMERA_STREAM_URL, hasDeviceRuntimeControls } from '../devices/deviceCatalog'
import type { TunnelFacilityItem } from '../schema/tunnelSchema'
import { formatChainage } from '../geometry/alignmentMath'
import DeviceControlPanel from '../components/DeviceControlPanel.vue'
import StudioIcon, { type StudioIconName } from '../components/StudioIcon.vue'
import StudioRoamingBar from '../components/StudioRoamingBar.vue'
import '../studio-theme.css'

const { navigateTo } = useAppRouter()
const store = useTunnelStudioStore()

const shellRef = ref<HTMLDivElement | null>(null)
const containerRef = ref<HTMLDivElement | null>(null)
const isLoading = ref(true)
const errorMessage = ref('')
const clippingNotice = ref('')
const activePreset = ref<StudioCameraPreset>('overview')
const environmentMode = ref<StudioEnvironmentMode>('terrain')
const wallsVisible = ref(store.doc.value.wall.visible)
const atmosphereMode = ref<StudioAtmosphereMode>('sunny')
const atmosphereMenuOpen = ref(false)
const atmosphereMenuRef = ref<HTMLDivElement | null>(null)
const isFullscreen = ref(false)
const roamingState = ref<RoamingStateSnapshot | null>(null)
const terrainExposureNotice = ref<{ worstExposure: number; summary: string } | null>(null)
const isCalibratingTerrain = ref(false)

// 实时联动运行态（WebSocket / 本地 BroadcastChannel，不污染编辑器基准配置）
const runtimeState = ref<TunnelRuntimeState>(createInitialRuntimeState())
const realtimeInfo = ref<RealtimeConnectionInfo>({
  mode: 'broadcast',
  status: 'disconnected',
  wsUrl: '',
  detail: '',
})
const realtimeToast = ref('')
const realtimeToastTarget = ref<RealtimeFocusTarget | null>(null)
let realtimeToastTimer: number | null = null
let realtimeClient: TunnelRealtimeClient | null = null

function buildPreviewSceneDoc(
  baseDoc = store.doc.value,
  state: TunnelRuntimeState = runtimeState.value,
) {
  const doc = resolveEffectiveSceneDocument(baseDoc, state)
  if (doc.wall.visible === wallsVisible.value) return doc
  return {
    ...doc,
    wall: {
      ...doc.wall,
      visible: wallsVisible.value,
    },
  }
}

const effectiveDoc = computed(() => buildPreviewSceneDoc(store.doc.value, runtimeState.value))

const activeAtmospherePreset = computed(
  () => STUDIO_ATMOSPHERE_PRESETS.find(p => p.value === atmosphereMode.value) ?? STUDIO_ATMOSPHERE_PRESETS[0]!,
)

// 实景运行监控业务状态
const monitorPanelOpen = ref(true)
const activeMonitorTab = ref<'events' | 'alerts' | 'vehicles'>('events')
const alertFilter = ref<'all' | 'alarm' | 'fault'>('all')
const trafficVisible = ref(false)
const trafficPaused = ref(false)
const trafficDensity = ref<TrafficDensity>('normal')
const trafficLodEnabled = ref(false)
const trafficPerf = ref<LiveTrafficPerfStats>({
  fps: 0,
  glbCount: 0,
  farCount: 0,
  totalActive: 0,
  lodEnabled: false,
})
const trafficDensityMenuOpen = ref(false)
const trafficDensityMenuRef = ref<HTMLDivElement | null>(null)

const trafficDensityOptions: readonly {
  key: TrafficDensity
  label: string
  badge: string
  hint: string
}[] = [
  { key: 'low', label: '低峰', badge: '~16车', hint: '低峰稀疏车流（约 16 辆，随机分布）' },
  { key: 'normal', label: '正常', badge: '~36车', hint: '日常自然车流（约 36 辆，随机均匀分布）' },
  { key: 'high', label: '高峰', badge: '~100车', hint: '高峰密集车流（约 100 辆）' },
  { key: 'peak', label: '超高峰', badge: '~240车', hint: '节假日超高峰（约 240 辆）' },
  { key: 'extreme', label: '500车', badge: '500车', hint: '500 车两级 LOD 极限压测' },
]

const activeTrafficDensityOption = computed(
  () => trafficDensityOptions.find(opt => opt.key === trafficDensity.value) ?? trafficDensityOptions[1]!,
)

const deviceAlerts = ref<MockDeviceAlert[]>([])
const trafficEvents = ref<MockTrafficEvent[]>([])
const liveVehicles = ref<LiveVehicleSnapshot[]>([])
/** 当前在 3D 视口中点击选中的设备/设施标识 */
const selectedEntity = ref<{ entityType: 'device' | 'facility'; id: string } | null>(null)

const selectedDevice = computed(() => {
  if (selectedEntity.value?.entityType !== 'device') return null
  return (effectiveDoc.value.devices ?? []).find(d => d.id === selectedEntity.value!.id) ?? null
})

const selectedFacility = computed(() => {
  if (selectedEntity.value?.entityType !== 'facility') return null
  return effectiveDoc.value.facilities.find(f => f.id === selectedEntity.value!.id) ?? null
})

const selectedDeviceHasControls = computed(() =>
  selectedDevice.value ? hasDeviceRuntimeControls(selectedDevice.value.kind) : false,
)

const selectedCameraStreamUrl = computed(() => {
  if (selectedDevice.value?.kind !== 'camera') return ''
  return selectedDevice.value.params?.streamUrl?.trim() || DEFAULT_CAMERA_STREAM_URL
})

const cameraVideoRef = ref<HTMLVideoElement | null>(null)
const cameraPlayerRef = ref<HTMLDivElement | null>(null)
const cameraStreamStatus = ref<'loading' | 'playing' | 'error'>('loading')
const cameraStreamError = ref('')
const cameraStreamMuted = ref(true)
let cameraStreamToken = 0

function destroyCameraStream(): void {
  const video = cameraVideoRef.value
  if (video) {
    video.onloadedmetadata = null
    video.onplaying = null
    video.onerror = null
    video.pause()
    video.removeAttribute('src')
    video.load()
  }
}

function initCameraStream(): void {
  const token = ++cameraStreamToken
  destroyCameraStream()
  const url = selectedCameraStreamUrl.value
  const video = cameraVideoRef.value
  if (!url || !video) return

  cameraStreamStatus.value = 'loading'
  cameraStreamError.value = ''
  video.muted = cameraStreamMuted.value

  if (video.canPlayType('application/vnd.apple.mpegurl')) {
    video.src = url
    video.onloadedmetadata = () => {
      if (token !== cameraStreamToken) return
      cameraStreamStatus.value = 'playing'
      void video.play().catch(() => {})
    }
    video.onplaying = () => {
      if (token !== cameraStreamToken) return
      cameraStreamStatus.value = 'playing'
    }
    video.onerror = () => {
      if (token !== cameraStreamToken) return
      cameraStreamStatus.value = 'error'
      cameraStreamError.value = 'HLS 直播流加载失败，请检查网络或流地址'
    }
    return
  }

  cameraStreamStatus.value = 'error'
  cameraStreamError.value = '当前浏览器不支持原生播放 .m3u8，需安装 hls.js（Safari 可直接播放）'
}

function toggleCameraStreamMute(): void {
  cameraStreamMuted.value = !cameraStreamMuted.value
  if (cameraVideoRef.value) {
    cameraVideoRef.value.muted = cameraStreamMuted.value
  }
}

async function openCameraStreamFullscreen(): Promise<void> {
  const target = cameraPlayerRef.value ?? cameraVideoRef.value
  if (!target) return
  try {
    if (document.fullscreenElement) {
      await document.exitFullscreen()
    } else {
      await target.requestFullscreen()
    }
  } catch {
    // 忽略浏览器全屏拒绝
  }
}

watch(
  [selectedCameraStreamUrl, cameraVideoRef],
  ([url, video]) => {
    if (!url || !video) {
      cameraStreamToken += 1
      destroyCameraStream()
      return
    }
    initCameraStream()
  },
  { flush: 'post' },
)

const selectedEntityHasOverride = computed(() => {
  if (!selectedEntity.value) return false
  if (selectedEntity.value.entityType === 'device') {
    const id = selectedEntity.value.id
    return Boolean(
      runtimeState.value.deviceOverrides[id] ||
        runtimeState.value.deviceVisibility[id] !== undefined,
    )
  }
  return Boolean(runtimeState.value.facilityOverrides[selectedEntity.value.id])
})

/** 当前在 3D 视口中点击选中的设备/设施实时详情（随运行态控制实时刷新） */
const selectedEntityDetail = computed<LiveEntityDetail | null>(() => {
  if (selectedDevice.value) {
    const bore = effectiveDoc.value.tunnel.bores.find(b => b.id === selectedDevice.value!.boreId)
    return buildDeviceLiveDetail(selectedDevice.value, bore, deviceAlerts.value)
  }
  if (selectedFacility.value) {
    return buildFacilityLiveDetail(selectedFacility.value, effectiveDoc.value.tunnel.bores)
  }
  return null
})

let engine: StudioCesiumEngine | null = null

const cameraPresets = computed<readonly { value: StudioCameraPreset; label: string; key: string }[]>(() => {
  const base: { value: StudioCameraPreset; label: string; key: string }[] = [
    { value: 'overview', label: '全景鸟瞰', key: '1' },
    { value: 'start_portal', label: '起点洞口', key: '2' },
    { value: 'end_portal', label: '终点洞口', key: '3' },
    { value: 'interior', label: '洞内视角', key: '4' },
  ]
  if (store.groupTunnels.value.length > 1) {
    base.unshift({ value: 'group_overview', label: '全群总览', key: '0' })
  }
  return base
})

function switchPreviewTunnel(tunnelId: string): void {
  if (!store.setActiveTunnel(tunnelId)) return
  closeEntityDetail()
  void engine?.syncScene(effectiveDoc.value).then(() => {
    initLiveOperations()
    engine?.focusPreset('overview', true)
  })
}

const environmentOptions: readonly {
  value: StudioEnvironmentMode
  label: string
  icon: StudioIconName
  title: string
}[] = [
  { value: 'terrain', label: '实景山体', icon: 'mountain', title: '显示卫星影像地图与三维地形山体' },
  { value: 'translucent', label: '地下透视', icon: 'globe', title: '地形半透明透视，查看地下隧道、横洞与设备布局' },
  { value: 'grid', label: '参考网格', icon: 'layers', title: '隐藏底图，仅查看纯模型与 CAD 参考网格' },
]

const statsSummary = computed(() => {
  const doc = store.doc.value
  const align = store.alignment.value
  return {
    length: Math.round(align.horizontalLength),
    heading: align.headingDeg.toFixed(1),
    grade: align.gradePercent.toFixed(2),
    bores: doc.tunnel.bores.length,
    facilities: doc.facilities.length,
    devices: (doc.devices ?? []).length,
  }
})

const activeAlertCount = computed(() => deviceAlerts.value.filter(a => !a.resolved).length)
const activeAlarmCount = computed(() => deviceAlerts.value.filter(a => !a.resolved && a.severity === 'alarm').length)
const activeFaultCount = computed(() => deviceAlerts.value.filter(a => !a.resolved && a.severity === 'fault').length)
const activeEventCount = computed(() => trafficEvents.value.filter(e => !e.resolved).length)

const avgSpeedKmh = computed(() => {
  if (liveVehicles.value.length === 0) return 0
  const sum = liveVehicles.value.reduce((acc, v) => acc + v.speedKmh, 0)
  return Math.round(sum / liveVehicles.value.length)
})

const deviceOnlineRate = computed(() => {
  const total = Math.max(12, statsSummary.value.devices)
  const offline = activeFaultCount.value
  return Math.max(0, ((total - offline) / total) * 100).toFixed(1)
})

const filteredAlerts = computed(() => {
  if (alertFilter.value === 'all') return deviceAlerts.value
  return deviceAlerts.value.filter(a => a.severity === alertFilter.value)
})

const MAX_LISTED_VEHICLES = 60
const displayedVehicles = computed(() => liveVehicles.value.slice(0, MAX_LISTED_VEHICLES))

function initLiveOperations(): void {
  const doc = store.doc.value
  const vehicles = createMockVehiclesForDoc(doc)
  const alerts = createMockDeviceAlertsForDoc(doc)
  const events = createMockTrafficEventsForDoc(doc)
  deviceAlerts.value = alerts
  trafficEvents.value = events
  engine?.mountLiveOperations(
    vehicles,
    alerts,
    events,
    snapshots => {
      liveVehicles.value = snapshots
    },
    perf => {
      trafficPerf.value = perf
    },
  )
  engine?.setLiveTrafficVisible(trafficVisible.value)
  engine?.setLiveTrafficPaused(trafficPaused.value)
  engine?.setLiveTrafficDensity(trafficDensity.value)
  engine?.setLiveTrafficLodEnabled(trafficLodEnabled.value)
}

function toggleRoaming(): void {
  if (!engine) return
  if (roamingState.value?.active) {
    engine.stopRoaming()
  } else {
    engine.startRoaming()
  }
}

function handleRoamingTogglePlay(): void {
  engine?.toggleRoamingPlay()
}

function handleRoamingStop(): void {
  engine?.stopRoaming()
}

function handleRoamingSpeed(speedKmh: number): void {
  engine?.setRoamingSpeed(speedKmh)
}

function handleRoamingProgress(ratio: number): void {
  engine?.setRoamingProgress(ratio)
}

function handleRoamingBore(boreId: string): void {
  engine?.setRoamingBore(boreId)
}

function handleRoamingScope(scope: RoamingScope): void {
  engine?.setRoamingScope(scope)
}

function handleRoamingReversed(reversed: boolean): void {
  engine?.setRoamingReversed(reversed)
}

function handleRoamingViewHeightMode(mode: RoamingViewHeightMode): void {
  engine?.setRoamingViewHeightMode(mode)
}

function handleRoamingLoop(loop: boolean): void {
  engine?.setRoamingLoop(loop)
}

async function runSilentTerrainCheck(): Promise<void> {
  if (!engine || environmentMode.value !== 'terrain') return
  const report = await engine.inspectTerrainProfile()
  if (!report || !report.terrainAvailable || !report.hasAnyExposure) {
    terrainExposureNotice.value = null
    return
  }
  const exposedNames = report.reports
    .filter(r => r.maxExposureMeters > 0.05)
    .map(r => `${r.tunnelName}(露头 ${r.maxExposureMeters}m)`)
  terrainExposureNotice.value = {
    worstExposure: report.worstExposureMeters,
    summary: exposedNames.join('、'),
  }
}

async function handlePreviewAutoBuryTerrain(): Promise<void> {
  if (!engine || isCalibratingTerrain.value) return
  isCalibratingTerrain.value = true
  try {
    const calibrated = await engine.calibrateTerrainElevations({
      minSafeCoverMeters: 6,
      maxGradePercent: 3.0,
    })
    if (calibrated) {
      store.applyCalibratedGroupVerticalProfile(calibrated.tunnels, calibrated.connectors)
      terrainExposureNotice.value = null
      showRealtimeToast(
        `已按实测地形埋入山体（统一纵坡 ${calibrated.gradePercent}%，最小覆土 ${calibrated.afterMinCover}m）`,
      )
    }
  } finally {
    isCalibratingTerrain.value = false
  }
}

function selectPreset(preset: StudioCameraPreset): void {
  activePreset.value = preset
  engine?.focusPreset(preset, true)
}

function selectEnvironment(mode: StudioEnvironmentMode): void {
  environmentMode.value = mode
  engine?.setEnvironmentMode(mode)
}

function toggleWalls(): void {
  wallsVisible.value = !wallsVisible.value
  engine?.setWallsVisible(wallsVisible.value)
}

function focusRealtimeTarget(target: RealtimeFocusTarget, openCard = true): void {
  if (target.targetType === 'preset' && target.preset) {
    selectPreset(target.preset)
    return
  }
  if (target.targetType === 'device' && target.targetId) {
    const dev = (effectiveDoc.value.devices ?? []).find(d => d.id === target.targetId)
    if (dev) {
      engine?.focusDevice(dev)
      engine?.highlightRealtimeTarget({
        targetType: 'device',
        targetId: dev.id,
        title: target.title,
        subtitle: target.subtitle,
      })
      if (openCard) openDeviceDetail(dev.id, true)
    }
    return
  }
  if (target.targetType === 'facility' && target.targetId) {
    const fac = effectiveDoc.value.facilities.find(f => f.id === target.targetId)
    if (fac) {
      engine?.focusFacility(fac)
      engine?.highlightRealtimeTarget({
        targetType: 'facility',
        targetId: fac.id,
        title: target.title,
        subtitle: target.subtitle,
      })
      if (openCard) openFacilityDetail(fac.id, true)
    }
  }
}

function showRealtimeToast(message: string, target?: RealtimeFocusTarget): void {
  realtimeToast.value = message
  realtimeToastTarget.value = target ?? null
  if (realtimeToastTimer !== null) window.clearTimeout(realtimeToastTimer)
  realtimeToastTimer = window.setTimeout(() => {
    realtimeToast.value = ''
    realtimeToastTarget.value = null
    realtimeToastTimer = null
  }, 5500)
}

function broadcastSnapshot(): void {
  if (!realtimeClient) return
  realtimeClient.send({
    type: 'state.snapshot',
    timestamp: Date.now(),
    source: realtimeClient.source,
    state: runtimeState.value,
  })
}

function openControlCenter(): void {
  if (typeof window !== 'undefined') {
    window.open('#/studio/control', '_blank', 'noopener')
  }
}

function selectAtmosphere(mode: StudioAtmosphereMode): void {
  atmosphereMode.value = mode
  runtimeState.value = { ...runtimeState.value, atmosphere: mode }
  atmosphereMenuOpen.value = false
  engine?.setAtmosphereMode(mode)
  broadcastSnapshot()
}

function handleDocumentPointerDown(event: PointerEvent): void {
  if (atmosphereMenuOpen.value) {
    const root = atmosphereMenuRef.value
    if (root && event.target instanceof Node && !root.contains(event.target)) {
      atmosphereMenuOpen.value = false
    }
  }
  if (trafficDensityMenuOpen.value) {
    const root = trafficDensityMenuRef.value
    if (root && event.target instanceof Node && !root.contains(event.target)) {
      trafficDensityMenuOpen.value = false
    }
  }
}

function toggleTrafficVisible(): void {
  trafficVisible.value = !trafficVisible.value
  engine?.setLiveTrafficVisible(trafficVisible.value)
}

function toggleTrafficPaused(): void {
  trafficPaused.value = !trafficPaused.value
  engine?.setLiveTrafficPaused(trafficPaused.value)
}

function setTrafficDensity(density: TrafficDensity): void {
  trafficDensity.value = density
  trafficDensityMenuOpen.value = false
  if (!trafficVisible.value) {
    trafficVisible.value = true
    engine?.setLiveTrafficVisible(true)
  }
  engine?.setLiveTrafficDensity(density)
}

function toggleTrafficLod(): void {
  trafficLodEnabled.value = !trafficLodEnabled.value
  engine?.setLiveTrafficLodEnabled(trafficLodEnabled.value)
}

const entityDialogRef = ref<HTMLElement | null>(null)
const dialogDockSide = ref<'left' | 'right'>('left')
const dialogOffset = ref({ x: 0, y: 0 })
const isDraggingDialog = ref(false)
let dialogDragStartX = 0
let dialogDragStartY = 0
let dialogOriginX = 0
let dialogOriginY = 0

function resolveDialogDockSide(
  entityType: 'device' | 'facility',
  id: string,
  preferLeftWhenCentered = false,
): 'left' | 'right' {
  if (typeof window === 'undefined' || preferLeftWhenCentered) return 'left'
  const pos = engine?.getEntityScreenPosition({ entityType, id })
  if (!pos) return 'left'
  const leftZoneLimit = Math.min(430, window.innerWidth * 0.42)
  const canDockRight = !monitorPanelOpen.value || window.innerWidth >= 1160
  return pos.x < leftZoneLimit && canDockRight ? 'right' : 'left'
}

function openDeviceDetail(deviceId: string, preferLeftWhenCentered = false): void {
  const exists = (effectiveDoc.value.devices ?? []).some(d => d.id === deviceId)
  if (!exists) return
  dialogOffset.value = { x: 0, y: 0 }
  dialogDockSide.value = resolveDialogDockSide('device', deviceId, preferLeftWhenCentered)
  selectedEntity.value = { entityType: 'device', id: deviceId }
}

function openFacilityDetail(facilityId: string, preferLeftWhenCentered = false): void {
  const exists = effectiveDoc.value.facilities.some(f => f.id === facilityId)
  if (!exists) return
  dialogOffset.value = { x: 0, y: 0 }
  dialogDockSide.value = resolveDialogDockSide('facility', facilityId, preferLeftWhenCentered)
  selectedEntity.value = { entityType: 'facility', id: facilityId }
}

function clampDialogOffset(x: number, y: number): { x: number; y: number } {
  if (typeof window === 'undefined') return { x, y }
  const el = entityDialogRef.value
  const w = el?.offsetWidth ?? 380
  const h = el?.offsetHeight ?? 480
  const baseTop = 68
  const minY = 12 - baseTop
  const maxY = Math.max(minY, window.innerHeight - h - baseTop - 12)
  if (dialogDockSide.value === 'left') {
    const baseLeft = 12
    const minX = 12 - baseLeft
    const maxX = Math.max(minX, window.innerWidth - w - baseLeft - 12)
    return {
      x: Math.max(minX, Math.min(maxX, x)),
      y: Math.max(minY, Math.min(maxY, y)),
    }
  }
  const baseRight = monitorPanelOpen.value ? 360 : 12
  const minX = -(window.innerWidth - w - baseRight - 12)
  const maxX = Math.max(0, baseRight - 12)
  return {
    x: Math.max(minX, Math.min(maxX, x)),
    y: Math.max(minY, Math.min(maxY, y)),
  }
}

function onDialogDragMove(event: PointerEvent): void {
  if (!isDraggingDialog.value) return
  const nextX = dialogOriginX + (event.clientX - dialogDragStartX)
  const nextY = dialogOriginY + (event.clientY - dialogDragStartY)
  dialogOffset.value = clampDialogOffset(nextX, nextY)
}

function stopDialogDrag(): void {
  if (!isDraggingDialog.value) return
  isDraggingDialog.value = false
  window.removeEventListener('pointermove', onDialogDragMove)
  window.removeEventListener('pointerup', stopDialogDrag)
  window.removeEventListener('pointercancel', stopDialogDrag)
}

function startDialogDrag(event: PointerEvent): void {
  if (event.button !== 0) return
  const target = event.target as HTMLElement | null
  if (target?.closest('button, input, textarea, select, a')) return
  event.preventDefault()
  isDraggingDialog.value = true
  dialogDragStartX = event.clientX
  dialogDragStartY = event.clientY
  dialogOriginX = dialogOffset.value.x
  dialogOriginY = dialogOffset.value.y
  window.addEventListener('pointermove', onDialogDragMove)
  window.addEventListener('pointerup', stopDialogDrag)
  window.addEventListener('pointercancel', stopDialogDrag)
}

function resetDialogPosition(): void {
  dialogOffset.value = { x: 0, y: 0 }
}

function closeEntityDetail(): void {
  stopDialogDrag()
  resetDialogPosition()
  selectedEntity.value = null
}

function updateSelectedDeviceParams(patch: Partial<DeviceRuntimeParams>): void {
  const dev = selectedDevice.value
  if (!dev) return
  const result = applyRealtimeCommand(store.doc.value, runtimeState.value, {
    type: 'device.patch',
    commandId: createCommandId('preview-dev'),
    timestamp: Date.now(),
    source: realtimeClient?.source ?? { clientId: 'preview-local', role: 'preview' },
    deviceId: dev.id,
    patch,
  })
  if (!result.ok) return
  runtimeState.value = result.nextState
  void engine?.syncScene(buildPreviewSceneDoc(store.doc.value, result.nextState))
  broadcastSnapshot()
}

function updateSelectedDeviceVisibility(visible: boolean): void {
  const dev = selectedDevice.value
  if (!dev) return
  const result = applyRealtimeCommand(store.doc.value, runtimeState.value, {
    type: 'device.patch',
    commandId: createCommandId('preview-vis'),
    timestamp: Date.now(),
    source: realtimeClient?.source ?? { clientId: 'preview-local', role: 'preview' },
    deviceId: dev.id,
    patch: {},
    visible,
  })
  if (!result.ok) return
  runtimeState.value = result.nextState
  void engine?.syncScene(buildPreviewSceneDoc(store.doc.value, result.nextState))
  broadcastSnapshot()
}

function updateSelectedFacility(patch: Partial<TunnelFacilityItem>): void {
  const fac = selectedFacility.value
  if (!fac) return
  const result = applyRealtimeCommand(store.doc.value, runtimeState.value, {
    type: 'facility.patch',
    commandId: createCommandId('preview-fac'),
    timestamp: Date.now(),
    source: realtimeClient?.source ?? { clientId: 'preview-local', role: 'preview' },
    facilityId: fac.id,
    patch,
  })
  if (!result.ok) return
  runtimeState.value = result.nextState
  void engine?.syncScene(buildPreviewSceneDoc(store.doc.value, result.nextState))
  broadcastSnapshot()
}

function resetSelectedEntityRuntime(): void {
  if (!selectedEntity.value) return
  const { entityType, id } = selectedEntity.value
  if (entityType === 'device') {
    const nextDeviceOverrides = { ...runtimeState.value.deviceOverrides }
    const nextDeviceVisibility = { ...runtimeState.value.deviceVisibility }
    delete nextDeviceOverrides[id]
    delete nextDeviceVisibility[id]
    runtimeState.value = {
      ...runtimeState.value,
      deviceOverrides: nextDeviceOverrides,
      deviceVisibility: nextDeviceVisibility,
    }
  } else {
    const nextFacilityOverrides = { ...runtimeState.value.facilityOverrides }
    delete nextFacilityOverrides[id]
    runtimeState.value = {
      ...runtimeState.value,
      facilityOverrides: nextFacilityOverrides,
    }
  }
  void engine?.syncScene(buildPreviewSceneDoc(store.doc.value, runtimeState.value))
  broadcastSnapshot()
}

function focusAlert(alert: MockDeviceAlert): void {
  engine?.flyToTunnelPoint(alert.boreId, alert.station, alert.lateralOffset, alert.heightOffset, 22)
  if (alert.deviceId) {
    openDeviceDetail(alert.deviceId, true)
  }
}

function toggleAlertResolved(alertId: string): void {
  deviceAlerts.value = deviceAlerts.value.map(a =>
    a.id === alertId ? { ...a, resolved: !a.resolved } : a,
  )
  engine?.updateLiveAlerts(deviceAlerts.value)
}

function simulateNewAlert(): void {
  const doc = store.doc.value
  const bores = doc.tunnel.bores
  const bore = bores[Math.floor(Math.random() * bores.length)] ?? bores[0]
  if (!bore) return
  const len = Math.max(120, Math.round(store.alignment.value.horizontalLength))
  const station = Math.round(60 + Math.random() * Math.max(60, len - 120))
  const isAlarm = Math.random() > 0.45
  const now = new Date()
  const ts = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}`
  const next: MockDeviceAlert = {
    id: `mock-alert-sim-${Date.now().toString(36)}`,
    deviceId: null,
    deviceName: isAlarm ? `环境监测站 #${deviceAlerts.value.length + 1}` : `洞内机电终端 #${deviceAlerts.value.length + 1}`,
    deviceCode: isAlarm ? `ENV-${100 + deviceAlerts.value.length}` : `DEV-${200 + deviceAlerts.value.length}`,
    deviceCategory: isAlarm ? '环境监测' : '机电控制',
    severity: isAlarm ? 'alarm' : 'fault',
    title: isAlarm ? '能见度 VI 突降告警' : 'PLC 通讯丢包故障',
    detail: isAlarm
      ? '模拟检测到洞内局部烟雾浓度升高（VI 0.0092 m⁻¹），建议开启加强通风'
      : '模拟检测到区域控制箱 Modbus 链路连续超时，请现场排查',
    boreId: bore.id,
    boreName: bore.name,
    station,
    lateralOffset: bore.lateralOffset <= 0 ? 4.8 : -4.8,
    heightOffset: 2.8,
    chainageLabel: formatChainage(bore.startChainage + station),
    reportedAt: ts,
    resolved: false,
  }
  deviceAlerts.value = [next, ...deviceAlerts.value]
  engine?.updateLiveAlerts(deviceAlerts.value)
  focusAlert(next)
}

function focusTrafficEvent(ev: MockTrafficEvent): void {
  engine?.flyToTunnelPoint(ev.boreId, ev.station, ev.lateralOffset, 1.8, 28)
}

function toggleEventResolved(eventId: string): void {
  trafficEvents.value = trafficEvents.value.map(ev =>
    ev.id === eventId ? { ...ev, resolved: !ev.resolved } : ev,
  )
  engine?.updateLiveEvents(trafficEvents.value)
}

function simulateNewEvent(): void {
  const doc = store.doc.value
  const bores = doc.tunnel.bores
  const boreIdx = Math.floor(Math.random() * bores.length)
  const bore = bores[boreIdx] ?? bores[0]
  if (!bore) return
  const len = Math.max(120, Math.round(store.alignment.value.horizontalLength))
  const station = Math.round(80 + Math.random() * Math.max(60, len - 160))
  const laneIndex = 1 + Math.floor(Math.random() * Math.max(1, bore.laneCount))
  const lateralOffset = (laneIndex - 1 - (bore.laneCount - 1) / 2) * bore.laneWidth
  const now = new Date()
  const ts = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}`
  const next: MockTrafficEvent = {
    id: `mock-ev-sim-${Date.now().toString(36)}`,
    type: 'stopped_vehicle',
    level: 'high',
    title: '突发异常停车占道',
    description: `${bore.name} ${laneIndex} 车道模拟触发异常停车，车后 100m 自动放置警示三脚架，后方车辆从旁边车道绕行`,
    boreId: bore.id,
    boreName: bore.name,
    tubeIndex: boreIdx,
    laneIndex,
    station,
    lateralOffset: Math.round(lateralOffset * 100) / 100,
    chainageLabel: formatChainage(bore.startChainage + station),
    reportedAt: ts,
    blocksLane: true,
    resolved: false,
  }
  trafficEvents.value = [next, ...trafficEvents.value]
  engine?.updateLiveEvents(trafficEvents.value)
  focusTrafficEvent(next)
}

function focusVehicle(v: LiveVehicleSnapshot): void {
  const bore = store.doc.value.tunnel.bores.find(b => b.id === v.boreId)
  const lateral = bore ? (v.laneIndex - 1 - (bore.laneCount - 1) / 2) * bore.laneWidth : 0
  engine?.flyToTunnelPoint(v.boreId, v.station, lateral, 1.5, 22)
}

async function toggleFullscreen(): Promise<void> {
  if (typeof document === 'undefined') return
  try {
    if (!document.fullscreenElement) {
      await (shellRef.value ?? document.documentElement).requestFullscreen()
    } else {
      await document.exitFullscreen()
    }
  } catch {
    // 浏览器拒绝全屏时静默忽略
  }
}

function handleFullscreenChange(): void {
  isFullscreen.value = Boolean(document.fullscreenElement)
}

const pressedMoveKeys = new Set<string>()
let moveShiftHeld = false
let moveRafId: number | null = null
let moveLastTime = 0

function stopWasdLoop(): void {
  if (moveRafId !== null) {
    cancelAnimationFrame(moveRafId)
    moveRafId = null
  }
  pressedMoveKeys.clear()
}

function stepWasdLoop(now: number): void {
  if (pressedMoveKeys.size === 0 || !engine) {
    moveRafId = null
    return
  }
  const dt = Math.min((now - moveLastTime) / 1000, 0.08)
  moveLastTime = now
  const forward = (pressedMoveKeys.has('w') ? 1 : 0) - (pressedMoveKeys.has('s') ? 1 : 0)
  const right = (pressedMoveKeys.has('d') ? 1 : 0) - (pressedMoveKeys.has('a') ? 1 : 0)
  if (forward !== 0 || right !== 0) {
    engine.moveCameraByWASD(right, forward, dt, moveShiftHeld)
  }
  moveRafId = requestAnimationFrame(stepWasdLoop)
}

function handleKeydown(event: KeyboardEvent): void {
  const target = event.target as HTMLElement | null
  if (
    target &&
    (target.tagName === 'INPUT' ||
      target.tagName === 'TEXTAREA' ||
      target.tagName === 'SELECT' ||
      target.isContentEditable)
  ) {
    return
  }
  if (event.key === 'Escape') {
    if (atmosphereMenuOpen.value || trafficDensityMenuOpen.value) {
      atmosphereMenuOpen.value = false
      trafficDensityMenuOpen.value = false
      return
    }
    if (roamingState.value?.active) {
      engine?.stopRoaming()
      return
    }
    if (selectedEntity.value) {
      closeEntityDetail()
      return
    }
  }
  if (event.ctrlKey || event.metaKey || event.altKey) return
  if (event.code === 'Space' && roamingState.value?.active) {
    event.preventDefault()
    engine?.toggleRoamingPlay()
    return
  }
  const lower = event.key.toLowerCase()
  if (lower === 'r') {
    event.preventDefault()
    toggleRoaming()
    return
  }
  if (lower === 'w' || lower === 'a' || lower === 's' || lower === 'd') {
    event.preventDefault()
    moveShiftHeld = event.shiftKey
    pressedMoveKeys.add(lower)
    if (moveRafId === null) {
      moveLastTime = performance.now()
      moveRafId = requestAnimationFrame(stepWasdLoop)
    }
    return
  }
  if (event.key === '1') selectPreset('overview')
  else if (event.key === '2') selectPreset('start_portal')
  else if (event.key === '3') selectPreset('end_portal')
  else if (event.key === '4') selectPreset('interior')
}

function handleKeyup(event: KeyboardEvent): void {
  moveShiftHeld = event.shiftKey
  const lower = event.key.toLowerCase()
  if (pressedMoveKeys.has(lower)) {
    pressedMoveKeys.delete(lower)
    if (pressedMoveKeys.size === 0 && moveRafId !== null) {
      cancelAnimationFrame(moveRafId)
      moveRafId = null
    }
  }
}

onMounted(async () => {
  document.addEventListener('fullscreenchange', handleFullscreenChange)
  document.addEventListener('pointerdown', handleDocumentPointerDown)
  window.addEventListener('keydown', handleKeydown)
  window.addEventListener('keyup', handleKeyup)
  window.addEventListener('blur', stopWasdLoop)

  // 启动实时联动通道（优先读取 config.json / 本地偏好，默认 BroadcastChannel 双屏联动）
  let defaultWsUrl = ''
  try {
    const cfg = await loadRuntimeConfig(import.meta.env.BASE_URL, import.meta.env.VITE_CESIUM_ION_TOKEN ?? '')
    defaultWsUrl = cfg.wsUrl
  } catch {
    defaultWsUrl = ''
  }
  const pref = readStoredRealtimePreference(defaultWsUrl)
  realtimeClient = createTunnelRealtimeClient({
    role: 'preview',
    initialMode: pref.mode,
    wsUrl: pref.wsUrl,
  })
  realtimeClient.onStatusChange(info => {
    realtimeInfo.value = info
  })
  realtimeClient.onMessage(msg => {
    if (msg.type === 'state.request') {
      broadcastSnapshot()
      return
    }
    if (
      msg.type === 'device.patch' ||
      msg.type === 'device.batch' ||
      msg.type === 'facility.patch' ||
      msg.type === 'atmosphere.set' ||
      msg.type === 'scenario.trigger' ||
      msg.type === 'camera.focus' ||
      msg.type === 'runtime.reset'
    ) {
      const result = applyRealtimeCommand(store.doc.value, runtimeState.value, msg)
      runtimeState.value = result.nextState
      if (atmosphereMode.value !== result.nextState.atmosphere) {
        atmosphereMode.value = result.nextState.atmosphere
        engine?.setAtmosphereMode(result.nextState.atmosphere)
      }
      if (msg.type !== 'camera.focus') {
        void engine?.syncScene(buildPreviewSceneDoc(store.doc.value, result.nextState))
      }
      if (result.focusTarget) {
        const shouldFly = msg.type === 'camera.focus' || ('autoFocus' in msg && Boolean(msg.autoFocus))
        if (shouldFly) {
          focusRealtimeTarget(result.focusTarget, msg.type === 'camera.focus' || msg.type === 'device.patch')
        } else if (result.focusTarget.targetType !== 'preset' && result.focusTarget.targetId) {
          engine?.highlightRealtimeTarget({
            targetType: result.focusTarget.targetType,
            targetId: result.focusTarget.targetId,
            title: result.focusTarget.title,
            subtitle: result.focusTarget.subtitle,
          })
        }
      }
      showRealtimeToast(result.summary, result.focusTarget)
      realtimeClient?.send({
        type: 'command.ack',
        commandId: msg.commandId,
        timestamp: Date.now(),
        source: realtimeClient.source,
        ok: result.ok,
        summary: result.summary,
      })
      broadcastSnapshot()
    }
  })
  realtimeClient.connect(pref.mode, pref.wsUrl)

  if (!containerRef.value) return
  engine = new StudioCesiumEngine()
  await engine.mount(
    containerRef.value,
    effectiveDoc.value,
    {
      onReady: () => {
        isLoading.value = false
        if (engine && !engine.getClippingSupported()) {
          environmentMode.value = 'translucent'
          clippingNotice.value = '当前浏览器或显卡不支持洞口地形裁切，已自动切换为地下透视模式'
        }
        roamingState.value = engine?.getRoamingState() ?? null
        initLiveOperations()
        void runSilentTerrainCheck()
      },
      onError: message => {
        isLoading.value = false
        errorMessage.value = message
      },
      onSelectDevice: deviceId => {
        openDeviceDetail(deviceId)
      },
      onSelectFacility: facilityId => {
        openFacilityDetail(facilityId)
      },
      onSelectGroupTunnel: tunnelId => {
        switchPreviewTunnel(tunnelId)
      },
      onSelectConnector: connectorId => {
        engine?.focusConnector(connectorId)
      },
      onRoamingStateChange: nextState => {
        roamingState.value = nextState
      },
    },
    {
      mode: 'preview',
      initialEnvironment: 'terrain',
      initialPreset: store.groupTunnels.value.length > 1 ? 'group_overview' : 'overview',
    },
  )
})

watch(
  selectedEntityDetail,
  detail => {
    if (!engine) return
    if (!detail) {
      engine.setPreviewSelectionHighlight(null)
      return
    }
    engine.setPreviewSelectionHighlight({
      entityType: detail.entityType,
      id: detail.id,
      tone: detail.status,
    })
  },
  { immediate: true },
)

watch(
  () => store.doc.value,
  async nextDoc => {
    if (!engine) return
    wallsVisible.value = nextDoc.wall.visible
    await engine.syncScene(buildPreviewSceneDoc(nextDoc, runtimeState.value))
    initLiveOperations()
  },
  { deep: true },
)

onBeforeUnmount(() => {
  cameraStreamToken += 1
  destroyCameraStream()
  stopDialogDrag()
  document.removeEventListener('fullscreenchange', handleFullscreenChange)
  document.removeEventListener('pointerdown', handleDocumentPointerDown)
  stopWasdLoop()
  window.removeEventListener('keydown', handleKeydown)
  window.removeEventListener('keyup', handleKeyup)
  window.removeEventListener('blur', stopWasdLoop)
  if (realtimeToastTimer !== null) window.clearTimeout(realtimeToastTimer)
  realtimeClient?.dispose()
  realtimeClient = null
  engine?.dispose()
  engine = null
})
</script>

<template>
  <div ref="shellRef" class="studio-shell relative w-full h-screen overflow-hidden select-none bg-[#0b1220]">
    <!-- 全屏 3D 实景视口（含卫星地图、三维地形与实时运行图层） -->
    <div ref="containerRef" class="w-full h-full" />

    <!-- 顶部浮层栏：左侧隧道信息与实时 KPI，右侧返回编辑与全屏 -->
    <header
      class="pointer-events-none absolute top-3 inset-x-3 z-20 flex items-start justify-between gap-3 flex-wrap"
    >
      <div
        class="pointer-events-auto flex items-center gap-3 px-3.5 py-2 rounded-[10px] bg-[#0e1420]/86 backdrop-blur-md border border-solid border-[#2b3952]/85 shadow-xl max-w-[calc(100vw-24px)]"
      >
        <span class="studio-brand-mark" aria-hidden="true">
          <StudioIcon name="globe" :size="14" />
        </span>
        <div class="min-w-0">
          <div class="flex items-center gap-2 min-w-0">
            <h1 class="m-0 text-[13.5px] font-600 text-[var(--ide-text)] truncate max-w-[200px]">
              {{ store.doc.value.tunnel.name || '未命名隧道' }}
            </h1>
            <el-select
              v-if="store.groupTunnels.value.length > 1"
              size="small"
              class="w-[136px]"
              :model-value="store.activeTunnelId.value"
              @update:model-value="(id: unknown) => typeof id === 'string' && switchPreviewTunnel(id)"
            >
              <el-option
                v-for="(unit, idx) in store.groupTunnels.value"
                :key="unit.id"
                :value="unit.id"
                :label="`${idx + 1}. ${unit.tunnel.name}`"
              />
            </el-select>
            <span
              class="px-1.5 py-0.5 rounded bg-[#34c98e]/16 border border-solid border-[#34c98e]/40 text-[#7ee8bd] text-[10.5px] font-600 shrink-0"
            >
              {{ store.groupTunnels.value.length > 1 ? `${store.groupTunnels.value.length}座隧道群` : '实景运行监控' }}
            </span>
          </div>
          <div class="mt-0.5 flex items-center gap-1.5 text-[11px] text-[var(--ide-text-secondary)] tabular flex-wrap">
            <span>全长 {{ statsSummary.length }} m</span>
            <span class="text-[var(--ide-text-muted)]">·</span>
            <span>{{ statsSummary.bores }} 洞</span>
            <span class="text-[var(--ide-text-muted)]">·</span>
            <span>{{ statsSummary.devices }} 设备</span>
            <span class="hidden sm:inline text-[var(--ide-text-muted)]">·</span>
            <span class="hidden sm:inline text-[#7eb0ff]">在途 {{ liveVehicles.length }} 车 · 均速 {{ avgSpeedKmh }} km/h</span>
            <span class="text-[var(--ide-text-muted)]">·</span>
            <span
              class="font-600 tabular"
              :class="
                trafficPerf.fps >= 45
                  ? 'text-[#34c98e]'
                  : trafficPerf.fps >= 25
                    ? 'text-[#f0b15b]'
                    : 'text-[#ff7b72]'
              "
              :title="`实时帧率：${trafficPerf.fps} FPS（GLB 3D 车模 ${trafficPerf.glbCount} 台 / 远景合批 ${trafficPerf.farCount} 台）`"
            >
              {{ trafficPerf.fps || '--' }} FPS
              <span class="font-400 text-[var(--ide-text-muted)]">
                (GLB {{ trafficPerf.glbCount }}<template v-if="trafficPerf.farCount > 0"> + 远景 {{ trafficPerf.farCount }}</template>)
              </span>
            </span>
            <span class="hidden md:inline text-[var(--ide-text-muted)]">·</span>
            <span class="hidden md:inline text-[#34c98e]">在线率 {{ deviceOnlineRate }}%</span>
          </div>
        </div>
      </div>

      <div
        class="pointer-events-auto flex items-center gap-1.5 p-1.5 rounded-[10px] bg-[#0e1420]/86 backdrop-blur-md border border-solid border-[#2b3952]/85 shadow-xl"
      >
        <button
          type="button"
          class="studio-tool-btn studio-tool-btn--outlined"
          :class="{ 'studio-tool-btn--active': monitorPanelOpen }"
          title="展开或收起右侧实时运行监控面板"
          @click="monitorPanelOpen = !monitorPanelOpen"
        >
          <StudioIcon name="panel-right" :size="13" />
          <span>监控台</span>
          <span
            v-if="activeEventCount + activeAlertCount > 0"
            class="px-1.5 py-0 rounded-full bg-[#e5484d] text-white text-[10px] font-700 tabular"
          >
            {{ activeEventCount + activeAlertCount }}
          </span>
        </button>

        <button
          type="button"
          class="studio-tool-btn studio-tool-btn--outlined"
          aria-label="打开独立机电集控台"
          :title="`新标签页打开独立集控台（${realtimeInfo.detail || '实时联动'}）`"
          @click="openControlCenter"
        >
          <span
            class="w-1.5 h-1.5 rounded-full shrink-0"
            :class="realtimeInfo.status === 'connected' ? 'bg-[#34c98e]' : 'bg-[#f0b15b]'"
          />
          <StudioIcon name="sliders" :size="13" />
          <span>集控台</span>
        </button>

        <button
          type="button"
          class="studio-tool-btn studio-tool-btn--outlined"
          aria-label="进入隧道场景编辑器"
          title="进入场景编辑器调整隧道与设备配置"
          @click="navigateTo('studio')"
        >
          <StudioIcon name="cube" :size="13" />
          <span>场景编辑</span>
        </button>

        <button
          type="button"
          class="studio-tool-btn px-2"
          :aria-label="isFullscreen ? '退出全屏' : '全屏预览'"
          :title="isFullscreen ? '退出全屏' : '全屏预览'"
          @click="toggleFullscreen"
        >
          <StudioIcon :name="isFullscreen ? 'minimize' : 'maximize'" :size="14" />
        </button>
      </div>
    </header>

    <!-- 侧边智能避让可拖动弹窗：点击 3D 设备/设施后弹出的实时遥测详情与共用控制面板（优先停靠左侧或右侧，避免遮挡目标） -->
    <section
      v-if="selectedEntityDetail && !isLoading && !errorMessage"
      ref="entityDialogRef"
      role="dialog"
      aria-label="设备与设施实时详情与控制"
      class="absolute top-[68px] z-30 w-[380px] max-w-[calc(100vw-24px)] max-h-[calc(100vh-160px)] flex flex-col rounded-[12px] bg-[#0e1420]/94 backdrop-blur-md border border-solid shadow-2xl overflow-hidden"
      :style="{
        transform: `translate(${dialogOffset.x}px, ${dialogOffset.y}px)`,
      }"
      :class="[
        dialogDockSide === 'left'
          ? 'left-3'
          : monitorPanelOpen
            ? 'right-[360px]'
            : 'right-3',
        selectedEntityDetail.status === 'alarm'
          ? 'border-[#f06e64]/65'
          : selectedEntityDetail.status === 'fault'
            ? 'border-[#f0b15b]/65'
            : 'border-[#4ea8ff]/50',
      ]"
    >
      <div
        class="px-3.5 py-2.5 bg-white/4 border-0 border-b border-solid border-white/10 flex items-start justify-between gap-2 shrink-0"
        :class="isDraggingDialog ? 'cursor-grabbing' : 'cursor-grab'"
        title="按住标题栏可拖动弹窗位置，双击恢复默认停靠"
        @pointerdown="startDialogDrag"
        @dblclick="resetDialogPosition"
      >
        <div class="min-w-0">
          <div class="flex items-center gap-1.5 flex-wrap">
            <span
              class="px-1.5 py-0.2 rounded text-[10px] font-600 shrink-0"
              :class="
                selectedEntityDetail.status === 'alarm'
                  ? 'bg-[#e5484d]/30 text-[#ff9994]'
                  : selectedEntityDetail.status === 'fault'
                    ? 'bg-[#f0b15b]/25 text-[#ffd28f]'
                    : 'bg-[#34c98e]/20 text-[#7ee8bd]'
              "
            >
              {{ selectedEntityDetail.statusLabel }}
            </span>
            <span class="px-1.5 py-0.2 rounded bg-[#2b74ff]/20 text-[#8bb8ff] text-[10px] font-500 shrink-0">
              {{ selectedEntityDetail.categoryLabel }}
            </span>
            <span class="text-[10.5px] text-[var(--ide-text-muted)] tabular">
              {{ selectedEntityDetail.code }}
            </span>
          </div>
          <h2 class="m-0 mt-1 text-[13.5px] font-600 text-white truncate">
            {{ selectedEntityDetail.name }}
          </h2>
          <div class="mt-0.5 text-[11px] text-[var(--ide-text-secondary)] tabular">
            {{ selectedEntityDetail.boreName }} · {{ selectedEntityDetail.chainageLabel }} · 更新 {{ selectedEntityDetail.updatedAt }}
          </div>
        </div>
        <button
          type="button"
          class="studio-icon-btn shrink-0"
          aria-label="关闭详情弹窗"
          @click="closeEntityDetail"
        >
          <StudioIcon name="x" :size="14" />
        </button>
      </div>

      <div class="flex-1 min-h-0 overflow-y-auto studio-scroll p-3 space-y-3">
        <!-- 若当前设备存在活跃告警/故障，醒目展示并支持一键处置 -->
        <div
          v-if="selectedEntityDetail.activeAlert"
          class="p-2.5 rounded-[8px] border border-solid space-y-1.5"
          :class="
            selectedEntityDetail.activeAlert.severity === 'alarm'
              ? 'bg-[#2e1317]/85 border-[#f06e64]/50'
              : 'bg-[#2a1f10]/85 border-[#f0b15b]/50'
          "
        >
          <div class="flex items-center justify-between gap-2">
            <span class="text-[11.5px] font-600 text-white">
              {{ selectedEntityDetail.activeAlert.title }}
            </span>
            <button
              type="button"
              class="px-2 py-0.5 rounded bg-[#34c98e]/22 hover:bg-[#34c98e]/35 border border-solid border-[#34c98e]/50 text-[#7ee8bd] text-[10.5px] cursor-pointer shrink-0"
              @click="toggleAlertResolved(selectedEntityDetail.activeAlert.id)"
            >
              确认处置
            </button>
          </div>
          <p class="m-0 text-[11px] text-white/80 leading-relaxed">
            {{ selectedEntityDetail.activeAlert.detail }}
          </p>
        </div>

        <!-- 监控摄像机实时 HLS 直播流画面 -->
        <div
          v-if="selectedDevice?.kind === 'camera' && selectedCameraStreamUrl"
          class="rounded-[9px] overflow-hidden border border-solid border-white/12 bg-[#070b13]"
        >
          <div
            class="px-2.5 py-1.5 bg-white/4 border-0 border-b border-solid border-white/8 flex items-center justify-between gap-2"
          >
            <div class="flex items-center gap-1.5 min-w-0">
              <span
                class="w-2 h-2 rounded-full shrink-0"
                :class="
                  cameraStreamStatus === 'playing'
                    ? 'bg-[#34c98e] animate-pulse'
                    : cameraStreamStatus === 'error'
                      ? 'bg-[#ff7b72]'
                      : 'bg-[#f0b15b] animate-pulse'
                "
              />
              <span class="text-[11px] font-600 text-white/95 truncate">实时视频流</span>
              <span class="px-1.5 py-0 rounded bg-[#2b74ff]/20 text-[#8bb8ff] text-[10px] font-500 shrink-0">HLS</span>
            </div>
            <div class="flex items-center gap-1 shrink-0">
              <button
                type="button"
                class="px-1.5 py-0.5 rounded bg-white/6 hover:bg-white/14 border border-solid border-white/10 text-[10px] text-[var(--ide-text-secondary)] cursor-pointer"
                :title="cameraStreamMuted ? '开启声音' : '静音'"
                @click="toggleCameraStreamMute"
              >
                {{ cameraStreamMuted ? '静音' : '有声' }}
              </button>
              <button
                type="button"
                class="p-1 rounded bg-white/6 hover:bg-white/14 border border-solid border-white/10 text-[var(--ide-text-secondary)] cursor-pointer flex items-center justify-center"
                title="重新连接直播流"
                aria-label="重新连接直播流"
                @click="initCameraStream()"
              >
                <StudioIcon name="reset" :size="11" />
              </button>
              <button
                type="button"
                class="p-1 rounded bg-white/6 hover:bg-white/14 border border-solid border-white/10 text-[var(--ide-text-secondary)] cursor-pointer flex items-center justify-center"
                title="全屏查看监控画面"
                aria-label="全屏查看监控画面"
                @click="openCameraStreamFullscreen"
              >
                <StudioIcon name="maximize" :size="11" />
              </button>
            </div>
          </div>

          <div ref="cameraPlayerRef" class="relative w-full aspect-video bg-black flex items-center justify-center">
            <video
              ref="cameraVideoRef"
              class="w-full h-full object-contain"
              playsinline
              autoplay
              controls
              :muted="cameraStreamMuted"
            />
            <div
              v-if="cameraStreamStatus === 'loading'"
              class="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2 bg-[#070b13]/78 text-[11.5px] text-[var(--ide-text-secondary)]"
            >
              <span class="studio-spinner" aria-hidden="true" />
              <span>正在连接 HLS 直播流…</span>
            </div>
            <div
              v-else-if="cameraStreamStatus === 'error'"
              class="absolute inset-0 flex flex-col items-center justify-center gap-2 px-4 text-center bg-[#0b101b]/92"
            >
              <StudioIcon name="alert" :size="18" class="text-[#f0b15b]" />
              <div class="text-[11.5px] text-[#ffd28f] leading-relaxed">
                {{ cameraStreamError }}
              </div>
              <button
                type="button"
                class="px-2.5 py-1 rounded-[6px] bg-[#2b74ff]/28 hover:bg-[#2b74ff]/42 border border-solid border-[#4ea8ff]/55 text-[#b8d7ff] text-[11px] cursor-pointer"
                @click="initCameraStream()"
              >
                重新连接
              </button>
            </div>
          </div>
        </div>

        <!-- 实时遥测数值网格 -->
        <div class="grid grid-cols-2 gap-1.5">
          <div
            v-for="(m, idx) in selectedEntityDetail.metrics"
            :key="idx"
            class="px-2.5 py-2 rounded-[8px] bg-white/4 border border-solid border-white/8"
          >
            <div class="text-[10.5px] text-[var(--ide-text-muted)]">{{ m.label }}</div>
            <div
              class="mt-0.5 text-[13px] font-600 tabular truncate"
              :title="`${m.value}${m.unit ? ' ' + m.unit : ''}`"
              :class="
                m.tone === 'danger'
                  ? 'text-[#ff7b72]'
                  : m.tone === 'warn'
                    ? 'text-[#ffb84d]'
                    : m.tone === 'accent'
                      ? 'text-[#7ee8bd]'
                      : 'text-white'
              "
            >
              {{ m.value }}
              <span v-if="m.unit" class="text-[10.5px] font-400 text-[var(--ide-text-secondary)] ml-0.5">
                {{ m.unit }}
              </span>
            </div>
          </div>
        </div>

        <!-- 设备实时控制（复用场景编辑器同款控制组件，仅作用于预览运行态） -->
        <div
          v-if="selectedDevice"
          class="p-2.5 rounded-[9px] bg-white/4 border border-solid border-white/10 space-y-2.5"
        >
          <div class="flex items-center justify-between gap-2">
            <div class="studio-section-head studio-section-head--inline">
              <StudioIcon name="settings" :size="13" />
              <h3 class="twin-section-title m-0">设备实时控制</h3>
            </div>
            <el-switch
              size="small"
              :model-value="selectedDevice.visible"
              active-text="显示"
              @update:model-value="(v: unknown) => updateSelectedDeviceVisibility(Boolean(v))"
            />
          </div>

          <DeviceControlPanel
            v-if="selectedDeviceHasControls"
            :device="selectedDevice"
            mode="preview"
            @update-params="updateSelectedDeviceParams"
          />
          <p v-else class="m-0 text-[11px] text-[var(--ide-text-muted)]">
            该设备为监测或被动类终端，支持控制显示状态与查看实时遥测。
          </p>
        </div>

        <!-- 设施实时控制（仅作用于预览运行态） -->
        <div
          v-else-if="selectedFacility"
          class="p-2.5 rounded-[9px] bg-white/4 border border-solid border-white/10 space-y-2.5"
        >
          <div class="flex items-center justify-between gap-2">
            <div class="studio-section-head studio-section-head--inline">
              <StudioIcon name="settings" :size="13" />
              <h3 class="twin-section-title m-0">设施实时控制</h3>
            </div>
            <el-switch
              size="small"
              :model-value="selectedFacility.visible"
              active-text="显示"
              @update:model-value="(v: unknown) => updateSelectedFacility({ visible: Boolean(v) })"
            />
          </div>

          <div
            v-if="selectedFacility.type === 'connecting_passage'"
            class="flex items-center justify-between"
          >
            <span class="text-[11.5px] text-twin-muted">显示导流标线</span>
            <el-switch
              size="small"
              :model-value="selectedFacility.showMarkings"
              @update:model-value="(v: unknown) => updateSelectedFacility({ showMarkings: Boolean(v) })"
            />
          </div>

          <div
            v-else-if="selectedFacility.type === 'parking_bay'"
            class="flex items-center justify-between"
          >
            <span class="text-[11.5px] text-twin-muted">显示停车带标线与 P 标志</span>
            <el-switch
              size="small"
              :model-value="selectedFacility.showSignage"
              @update:model-value="(v: unknown) => updateSelectedFacility({ showSignage: Boolean(v) })"
            />
          </div>

          <div v-else-if="selectedFacility.type === 'rain_canopy'" class="space-y-1">
            <div class="flex justify-between text-[11.5px] text-twin-muted">
              <span>顶棚透明度</span>
              <span class="tabular">{{ Math.round(selectedFacility.roofOpacity * 100) }}%</span>
            </div>
            <el-slider
              size="small"
              :min="0.2"
              :max="0.95"
              :step="0.05"
              :model-value="selectedFacility.roofOpacity"
              @update:model-value="(v: unknown) => Number.isFinite(Number(v)) && updateSelectedFacility({ roofOpacity: Number(v) })"
            />
          </div>
        </div>

        <p v-if="selectedEntityDetail.description" class="m-0 text-[11px] text-[var(--ide-text-muted)] leading-relaxed">
          {{ selectedEntityDetail.description }}
        </p>
      </div>

      <div class="px-3 py-2.5 bg-white/3 border-0 border-t border-solid border-white/10 flex items-center gap-1.5 shrink-0">
        <button
          type="button"
          class="flex-1 py-1.5 rounded-[7px] bg-[#2b74ff]/24 hover:bg-[#2b74ff]/38 border border-solid border-[#4ea8ff]/50 text-[#9bc5ff] text-[11.5px] font-500 cursor-pointer flex items-center justify-center gap-1"
          @click="engine?.flyToTunnelPoint(selectedEntityDetail.boreId, selectedEntityDetail.station, selectedEntityDetail.lateralOffset, selectedEntityDetail.heightOffset, 18)"
        >
          <StudioIcon name="crosshair" :size="12" />
          <span>近景定位</span>
        </button>
        <button
          v-if="selectedEntityHasOverride"
          type="button"
          class="px-3 py-1.5 rounded-[7px] bg-white/6 hover:bg-white/12 border border-solid border-white/12 text-[#fbd49d] text-[11.5px] cursor-pointer"
          title="清除当前设备/设施的预览运行态修改，恢复场景默认状态"
          @click="resetSelectedEntityRuntime"
        >
          恢复默认
        </button>
        <button
          type="button"
          class="px-3 py-1.5 rounded-[7px] bg-white/6 hover:bg-white/12 border border-solid border-white/12 text-[var(--ide-text-secondary)] text-[11.5px] cursor-pointer"
          @click="closeEntityDetail"
        >
          关闭
        </button>
      </div>
    </section>

    <!-- 右侧实时运行监控抽屉（交通事件 / 设备告警与故障 / 实时车辆） -->
    <aside
      v-if="monitorPanelOpen && !isLoading && !errorMessage"
      aria-label="实景运行监控台"
      class="absolute top-[68px] right-3 bottom-[84px] z-20 w-[336px] max-w-[calc(100vw-24px)] flex flex-col rounded-[12px] bg-[#0e1420]/88 backdrop-blur-md border border-solid border-[#2b3952]/85 shadow-2xl overflow-hidden"
    >
      <!-- 顶部 3 项业务 KPI -->
      <div class="grid grid-cols-3 gap-1.5 p-2.5 border-0 border-b border-solid border-white/10 shrink-0">
        <div class="px-2 py-1.5 rounded-[8px] bg-[#2a1317]/80 border border-solid border-[#f06e64]/35">
          <div class="text-[10px] text-[#ffb8b2]">活跃事件</div>
          <div class="text-[16px] font-700 text-[#ff7b72] tabular leading-tight mt-0.5">
            {{ activeEventCount }}
          </div>
        </div>
        <div class="px-2 py-1.5 rounded-[8px] bg-[#291d0f]/80 border border-solid border-[#f0b15b]/35">
          <div class="text-[10px] text-[#fbd49d]">告警 / 故障</div>
          <div class="text-[16px] font-700 text-[#ffb84d] tabular leading-tight mt-0.5">
            {{ activeAlarmCount }}<span class="text-[11px] font-400 text-white/45 mx-0.5">/</span>{{ activeFaultCount }}
          </div>
        </div>
        <div class="px-2 py-1.5 rounded-[8px] bg-[#102238]/80 border border-solid border-[#4ea8ff]/35">
          <div class="text-[10px] text-[#9cc9ff]">洞内车流</div>
          <div class="text-[16px] font-700 text-[#6cbaff] tabular leading-tight mt-0.5">
            {{ liveVehicles.length }}<span class="text-[10.5px] font-400 text-white/55 ml-0.5">辆</span>
          </div>
        </div>
      </div>

      <!-- 业务标签切换 -->
      <div class="grid grid-cols-3 gap-1 p-2 border-0 border-b border-solid border-white/10 shrink-0">
        <button
          type="button"
          class="py-1.5 rounded-[7px] border border-solid text-[11.5px] cursor-pointer transition"
          :class="
            activeMonitorTab === 'events'
              ? 'bg-[#2b74ff]/26 border-[#4ea8ff]/65 text-white font-600'
              : 'bg-white/4 border-transparent text-[var(--ide-text-muted)] hover:text-white'
          "
          @click="activeMonitorTab = 'events'"
        >
          交通事件 ({{ activeEventCount }})
        </button>
        <button
          type="button"
          class="py-1.5 rounded-[7px] border border-solid text-[11.5px] cursor-pointer transition"
          :class="
            activeMonitorTab === 'alerts'
              ? 'bg-[#2b74ff]/26 border-[#4ea8ff]/65 text-white font-600'
              : 'bg-white/4 border-transparent text-[var(--ide-text-muted)] hover:text-white'
          "
          @click="activeMonitorTab = 'alerts'"
        >
          告警故障 ({{ activeAlertCount }})
        </button>
        <button
          type="button"
          class="py-1.5 rounded-[7px] border border-solid text-[11.5px] cursor-pointer transition"
          :class="
            activeMonitorTab === 'vehicles'
              ? 'bg-[#2b74ff]/26 border-[#4ea8ff]/65 text-white font-600'
              : 'bg-white/4 border-transparent text-[var(--ide-text-muted)] hover:text-white'
          "
          @click="activeMonitorTab = 'vehicles'"
        >
          实时车辆
        </button>
      </div>

      <!-- Tab 1: 交通事件列表 -->
      <div v-if="activeMonitorTab === 'events'" class="flex-1 min-h-0 flex flex-col">
        <div class="px-2.5 py-1.5 flex items-center justify-between border-0 border-b border-solid border-white/6 shrink-0">
          <span class="text-[11px] text-[var(--ide-text-muted)]">点击事件卡片可飞镜至 3D 现场</span>
          <button
            type="button"
            class="px-2 py-0.5 rounded bg-[#2b74ff]/22 hover:bg-[#2b74ff]/38 border border-solid border-[#4ea8ff]/45 text-[#9bc5ff] text-[10.5px] cursor-pointer"
            @click="simulateNewEvent"
          >
            + 模拟新事件
          </button>
        </div>

        <div class="flex-1 overflow-y-auto studio-scroll p-2.5 space-y-2">
          <div
            v-for="ev in trafficEvents"
            :key="ev.id"
            class="p-2.5 rounded-[9px] border border-solid transition cursor-pointer space-y-1.5"
            :class="
              ev.resolved
                ? 'bg-white/3 border-white/8 opacity-55'
                : ev.level === 'high'
                  ? 'bg-[#2a1216]/75 border-[#f06e64]/45 hover:border-[#f06e64]'
                  : 'bg-[#261c0f]/75 border-[#f0b15b]/45 hover:border-[#f0b15b]'
            "
            @click="focusTrafficEvent(ev)"
          >
            <div class="flex items-center justify-between gap-2">
              <div class="flex items-center gap-1.5 min-w-0">
                <span
                  class="px-1.5 py-0.2 rounded text-[10px] font-600 shrink-0"
                  :class="
                    ev.resolved
                      ? 'bg-white/10 text-white/60'
                      : ev.level === 'high'
                        ? 'bg-[#e5484d]/30 text-[#ff9994]'
                        : 'bg-[#f0b15b]/25 text-[#ffd28f]'
                  "
                >
                  {{ ev.resolved ? '已解除' : ev.level === 'high' ? '紧急' : '预警' }}
                </span>
                <span class="text-[12px] font-600 text-[var(--ide-text)] truncate">{{ ev.title }}</span>
              </div>
              <span class="text-[10.5px] text-[var(--ide-text-muted)] tabular shrink-0">{{ ev.reportedAt }}</span>
            </div>

            <p class="m-0 text-[11px] text-[var(--ide-text-secondary)] leading-relaxed">
              {{ ev.description }}
            </p>

            <div class="flex items-center justify-between gap-2 pt-0.5 text-[10.5px]">
              <span class="text-[#8bb8ff] tabular">
                {{ ev.boreName }} · {{ ev.laneIndex }} 车道 · {{ ev.chainageLabel }}
              </span>
              <button
                type="button"
                class="px-2 py-0.5 rounded border border-solid text-[10.5px] cursor-pointer transition"
                :class="
                  ev.resolved
                    ? 'bg-white/6 border-white/12 text-[var(--ide-text-muted)] hover:text-white'
                    : 'bg-[#34c98e]/18 border-[#34c98e]/45 text-[#7ee8bd] hover:bg-[#34c98e]/30'
                "
                @click.stop="toggleEventResolved(ev.id)"
              >
                {{ ev.resolved ? '重新触发' : '解除事件' }}
              </button>
            </div>
          </div>
        </div>
      </div>

      <!-- Tab 2: 设备告警与故障列表 -->
      <div v-else-if="activeMonitorTab === 'alerts'" class="flex-1 min-h-0 flex flex-col">
        <div class="px-2.5 py-1.5 flex items-center justify-between gap-1 border-0 border-b border-solid border-white/6 shrink-0">
          <div class="flex items-center gap-1">
            <button
              v-for="opt in [
                { key: 'all', label: '全部' },
                { key: 'alarm', label: '告警' },
                { key: 'fault', label: '故障' },
              ] as const"
              :key="opt.key"
              type="button"
              class="px-2 py-0.5 rounded text-[10.5px] border-0 cursor-pointer"
              :class="
                alertFilter === opt.key
                  ? 'bg-[#2b74ff]/28 text-white font-600'
                  : 'bg-white/5 text-[var(--ide-text-muted)] hover:text-white'
              "
              @click="alertFilter = opt.key"
            >
              {{ opt.label }}
            </button>
          </div>
          <button
            type="button"
            class="px-2 py-0.5 rounded bg-[#2b74ff]/22 hover:bg-[#2b74ff]/38 border border-solid border-[#4ea8ff]/45 text-[#9bc5ff] text-[10.5px] cursor-pointer"
            @click="simulateNewAlert"
          >
            + 模拟告警
          </button>
        </div>

        <div class="flex-1 overflow-y-auto studio-scroll p-2.5 space-y-2">
          <div
            v-for="alert in filteredAlerts"
            :key="alert.id"
            class="p-2.5 rounded-[9px] border border-solid transition cursor-pointer space-y-1.5"
            :class="
              alert.resolved
                ? 'bg-white/3 border-white/8 opacity-55'
                : alert.severity === 'alarm'
                  ? 'bg-[#2a1216]/75 border-[#f06e64]/45 hover:border-[#f06e64]'
                  : 'bg-[#261c0f]/75 border-[#f0b15b]/45 hover:border-[#f0b15b]'
            "
            @click="focusAlert(alert)"
          >
            <div class="flex items-center justify-between gap-2">
              <div class="flex items-center gap-1.5 min-w-0">
                <span
                  class="px-1.5 py-0.2 rounded text-[10px] font-600 shrink-0"
                  :class="
                    alert.resolved
                      ? 'bg-white/10 text-white/60'
                      : alert.severity === 'alarm'
                        ? 'bg-[#e5484d]/30 text-[#ff9994]'
                        : 'bg-[#f0b15b]/25 text-[#ffd28f]'
                  "
                >
                  {{ alert.resolved ? '已处置' : alert.severity === 'alarm' ? '告警' : '故障' }}
                </span>
                <span class="text-[12px] font-600 text-[var(--ide-text)] truncate">
                  {{ alert.deviceName }}
                </span>
              </div>
              <span class="text-[10px] text-[var(--ide-text-muted)] tabular shrink-0">{{ alert.reportedAt }}</span>
            </div>

            <div class="text-[11.5px] font-500 text-white/90">{{ alert.title }}</div>
            <p class="m-0 text-[10.5px] text-[var(--ide-text-secondary)] leading-relaxed">
              {{ alert.detail }}
            </p>

            <div class="flex items-center justify-between gap-2 pt-0.5 text-[10.5px]">
              <span class="text-[#8bb8ff] tabular truncate">
                {{ alert.boreName }} · {{ alert.chainageLabel }} · {{ alert.deviceCode }}
              </span>
              <button
                type="button"
                class="px-2 py-0.5 rounded border border-solid text-[10.5px] cursor-pointer shrink-0 transition"
                :class="
                  alert.resolved
                    ? 'bg-white/6 border-white/12 text-[var(--ide-text-muted)] hover:text-white'
                    : 'bg-[#34c98e]/18 border-[#34c98e]/45 text-[#7ee8bd] hover:bg-[#34c98e]/30'
                "
                @click.stop="toggleAlertResolved(alert.id)"
              >
                {{ alert.resolved ? '复现' : '确认处置' }}
              </button>
            </div>
          </div>
        </div>
      </div>

      <!-- Tab 3: 实时车辆清单 -->
      <div v-else class="flex-1 min-h-0 flex flex-col">
        <div class="px-2.5 py-1.5 flex items-center justify-between gap-1.5 border-0 border-b border-solid border-white/6 shrink-0">
          <div class="flex items-center gap-1 flex-wrap" role="group" aria-label="车流密度">
            <button
              v-for="opt in trafficDensityOptions"
              :key="opt.key"
              type="button"
              :title="opt.hint"
              class="px-1.5 py-0.5 rounded text-[10.5px] border-0 cursor-pointer"
              :class="
                trafficDensity === opt.key
                  ? 'bg-[#2b74ff]/28 text-white font-600'
                  : 'bg-white/5 text-[var(--ide-text-muted)] hover:text-white'
              "
              @click="setTrafficDensity(opt.key)"
            >
              {{ opt.label }}
            </button>
          </div>
          <button
            type="button"
            class="px-2 py-0.5 rounded bg-white/6 hover:bg-white/14 border border-solid border-white/12 text-[10.5px] text-[var(--ide-text)] cursor-pointer shrink-0"
            @click="toggleTrafficPaused"
          >
            {{ trafficPaused ? '继续' : '暂停' }}
          </button>
        </div>

        <div
          v-if="liveVehicles.length > MAX_LISTED_VEHICLES"
          class="px-2.5 py-1 bg-white/3 border-0 border-b border-solid border-white/6 text-[10.5px] text-[var(--ide-text-muted)] flex items-center justify-between tabular shrink-0"
        >
          <span>展示前 {{ MAX_LISTED_VEHICLES }} / 共 {{ liveVehicles.length }} 辆</span>
          <span class="text-[#7eb0ff]">近景GLB + 远景合批</span>
        </div>

        <div class="flex-1 overflow-y-auto studio-scroll p-2 space-y-1.5">
          <button
            v-for="veh in displayedVehicles"
            :key="veh.id"
            type="button"
            class="w-full px-2.5 py-2 rounded-[8px] bg-white/4 hover:bg-white/9 border border-solid border-white/8 text-left cursor-pointer transition flex items-center justify-between gap-2"
            @click="focusVehicle(veh)"
          >
            <div class="min-w-0">
              <div class="flex items-center gap-1.5 flex-wrap">
                <span
                  class="px-1.5 py-0.2 rounded text-[11px] font-700 tabular border border-solid"
                  :class="
                    veh.plateColor === 'green'
                      ? 'bg-[#28b86a]/25 border-[#4ee694]/65 text-[#9af7c4]'
                      : veh.plateColor === 'yellow'
                        ? 'bg-[#f5bd1f]/25 border-[#ffd24c]/65 text-[#ffe184]'
                        : 'bg-[#1a62db]/35 border-[#5ca0ff]/65 text-[#dcebff]'
                  "
                >
                  {{ veh.plate }}
                </span>
                <span class="px-1.5 py-0 rounded bg-white/8 text-[10px] text-[var(--ide-text-secondary)]">
                  {{ veh.vehicleType }}
                </span>
                <span class="text-[10px] text-[var(--ide-text-muted)]">
                  {{ veh.plateColorLabel }}
                </span>
              </div>
              <div class="mt-0.5 text-[10.5px] text-[var(--ide-text-muted)] tabular">
                {{ veh.boreName }} · {{ veh.laneIndex }} 车道 · {{ veh.chainageLabel }}
              </div>
            </div>
            <div class="text-right shrink-0">
              <div
                class="text-[12.5px] font-700 tabular"
                :class="
                  veh.status === 'stopped'
                    ? 'text-[#ff7b72]'
                    : veh.status === 'slow'
                      ? 'text-[#ffb84d]'
                      : 'text-[#34c98e]'
                "
              >
                {{ veh.speedKmh }} <span class="text-[10px] font-400">km/h</span>
              </div>
              <div class="text-[10px] text-[var(--ide-text-muted)]">
                {{ veh.status === 'stopped' ? '排队停车' : veh.status === 'slow' ? '缓行' : '正常' }}
              </div>
            </div>
          </button>
        </div>
      </div>
    </aside>

    <!-- 底部居中悬浮控制条：漫游面板 + 视角预设 + 地形/透视切换 + 车流/墙体/昼夜 -->
    <div
      v-if="!isLoading && !errorMessage"
      class="pointer-events-none absolute bottom-4 inset-x-3 z-20 flex flex-col items-center gap-2"
    >
      <StudioRoamingBar
        v-if="roamingState?.active"
        class="pointer-events-auto"
        :state="roamingState"
        @toggle-play="handleRoamingTogglePlay"
        @stop="handleRoamingStop"
        @set-speed="handleRoamingSpeed"
        @set-progress="handleRoamingProgress"
        @set-bore="handleRoamingBore"
        @set-scope="handleRoamingScope"
        @set-reversed="handleRoamingReversed"
        @set-view-height-mode="handleRoamingViewHeightMode"
        @set-loop="handleRoamingLoop"
      />

      <div
        class="pointer-events-auto flex items-center gap-2 flex-wrap justify-center px-2.5 py-1.5 rounded-[12px] bg-[#0e1420]/86 backdrop-blur-md border border-solid border-[#2b3952]/85 shadow-2xl max-w-full"
      >
        <!-- 相机视角预设 -->
        <div class="studio-segmented" role="group" aria-label="快捷视角切换">
          <button
            v-for="preset in cameraPresets"
            :key="preset.value"
            type="button"
            class="studio-tool-btn"
            :class="{ 'studio-tool-btn--active': !roamingState?.active && activePreset === preset.value }"
            :title="`${preset.label} (快捷键 ${preset.key})`"
            @click="selectPreset(preset.value)"
          >
            <span>{{ preset.label }}</span>
          </button>
        </div>

        <!-- 隧道自动漫游入口 -->
        <button
          type="button"
          class="studio-tool-btn studio-tool-btn--outlined"
          :class="{
            '!border-[#38e8c6]/70 !bg-[#0f3a2c] !text-[#8ef7e0] font-600': roamingState?.active,
          }"
          title="沿弯曲中线第一人称自动漫游（快捷键 R 开启/退出，Space 暂停）"
          @click="toggleRoaming"
        >
          <StudioIcon name="navigation" :size="13" />
          <span>{{ roamingState?.active ? '漫游中' : '隧道漫游' }}</span>
        </button>

        <span class="hidden md:inline-block w-[1px] h-5 bg-[var(--ide-border)]" aria-hidden="true" />

        <!-- 地图与地形模式 -->
        <div class="studio-segmented" role="group" aria-label="地图与地形显示模式">
          <button
            v-for="opt in environmentOptions"
            :key="opt.value"
            type="button"
            class="studio-tool-btn"
            :class="{ 'studio-tool-btn--active': environmentMode === opt.value }"
            :title="opt.title"
            @click="selectEnvironment(opt.value)"
          >
            <StudioIcon :name="opt.icon" :size="13" />
            <span>{{ opt.label }}</span>
          </button>
        </div>

        <span class="hidden md:inline-block w-[1px] h-5 bg-[var(--ide-border)]" aria-hidden="true" />

        <!-- 紧凑悬浮弹层：独立六态天气与时段环境（晴天 / 黄昏 / 夜间 / 大雾 / 下雨 / 下雪） -->
        <div ref="atmosphereMenuRef" class="relative">
          <button
            type="button"
            class="studio-tool-btn studio-tool-btn--outlined"
            :class="{ 'studio-tool-btn--active': atmosphereMenuOpen || atmosphereMode !== 'sunny' }"
            aria-haspopup="menu"
            :aria-expanded="atmosphereMenuOpen"
            :title="`当前环境：${activeAtmospherePreset.label}，点击切换天气与时段`"
            @click="atmosphereMenuOpen = !atmosphereMenuOpen"
          >
            <StudioIcon :name="activeAtmospherePreset.icon" :size="13" />
            <span>{{ activeAtmospherePreset.label }}</span>
            <StudioIcon
              name="chevron-down"
              :size="12"
              class="transition-transform duration-150 opacity-75"
              :class="{ 'rotate-180': atmosphereMenuOpen }"
            />
          </button>

          <div
            v-if="atmosphereMenuOpen"
            role="menu"
            aria-label="选择环境天气与时段"
            class="absolute bottom-[calc(100%+10px)] left-1/2 -translate-x-1/2 z-30 w-[232px] p-2 rounded-[11px] bg-[#0e1420]/96 backdrop-blur-md border border-solid border-[#2b3952]/90 shadow-2xl"
          >
            <div class="px-1.5 pb-1.5 mb-1.5 flex items-center justify-between border-0 border-b border-solid border-white/8 text-[11px] text-[var(--ide-text-muted)]">
              <span>天气与时段</span>
              <span v-if="environmentMode !== 'terrain'" class="text-[10px] text-[#f0b15b]">实景山体下全效</span>
            </div>
            <div class="grid grid-cols-3 gap-1">
              <button
                v-for="preset in STUDIO_ATMOSPHERE_PRESETS"
                :key="preset.value"
                type="button"
                role="menuitemradio"
                :aria-checked="atmosphereMode === preset.value"
                :title="preset.title"
                class="px-2 py-2 rounded-[8px] border border-solid text-[11.5px] cursor-pointer transition flex flex-col items-center justify-center gap-1"
                :class="
                  atmosphereMode === preset.value
                    ? 'bg-[#2b74ff]/28 border-[#4ea8ff]/75 text-white font-600'
                    : 'bg-white/4 border-white/8 text-[var(--ide-text-secondary)] hover:bg-white/10 hover:text-white'
                "
                @click="selectAtmosphere(preset.value)"
              >
                <StudioIcon :name="preset.icon" :size="15" />
                <span>{{ preset.label }}</span>
              </button>
            </div>
          </div>
        </div>

        <span class="hidden md:inline-block w-[1px] h-5 bg-[var(--ide-border)]" aria-hidden="true" />

        <!-- 车流显隐 + 车流密度快捷切换 + 墙体显隐 -->
        <div class="flex items-center gap-1">
          <button
            type="button"
            class="studio-tool-btn studio-tool-btn--outlined"
            :class="{ 'studio-tool-btn--active': trafficVisible }"
            title="显示或隐藏隧道实时模拟车流"
            @click="toggleTrafficVisible"
          >
            <StudioIcon name="vehicle-passage" :size="13" />
            <span>车流 {{ trafficVisible ? '开' : '关' }}</span>
          </button>

          <div ref="trafficDensityMenuRef" class="relative">
            <button
              type="button"
              class="studio-tool-btn studio-tool-btn--outlined"
              :class="{ 'studio-tool-btn--active': trafficDensityMenuOpen || trafficDensity === 'extreme' }"
              aria-haspopup="menu"
              :aria-expanded="trafficDensityMenuOpen"
              :title="`当前车流档位：${activeTrafficDensityOption.hint}，点击切换车流密度`"
              @click="trafficDensityMenuOpen = !trafficDensityMenuOpen"
            >
              <span class="tabular">{{ activeTrafficDensityOption.label }}</span>
              <StudioIcon
                name="chevron-down"
                :size="12"
                class="transition-transform duration-150 opacity-75"
                :class="{ 'rotate-180': trafficDensityMenuOpen }"
              />
            </button>

            <div
              v-if="trafficDensityMenuOpen"
              role="menu"
              aria-label="选择车流密度档位"
              class="absolute bottom-[calc(100%+10px)] left-1/2 -translate-x-1/2 z-30 w-[212px] p-2 rounded-[11px] bg-[#0e1420]/96 backdrop-blur-md border border-solid border-[#2b3952]/90 shadow-2xl"
            >
              <div class="px-1.5 pb-1.5 mb-1.5 flex items-center justify-between border-0 border-b border-solid border-white/8 text-[11px] text-[var(--ide-text-muted)]">
                <span>车流密度</span>
                <span class="text-[10.5px] text-[#7eb0ff] tabular">在途 {{ liveVehicles.length }} 辆</span>
              </div>
              <div class="space-y-1">
                <button
                  v-for="opt in trafficDensityOptions"
                  :key="opt.key"
                  type="button"
                  role="menuitemradio"
                  :aria-checked="trafficDensity === opt.key"
                  :title="opt.hint"
                  class="w-full px-2.5 py-1.5 rounded-[7px] border border-solid text-[11.5px] cursor-pointer transition flex items-center justify-between"
                  :class="
                    trafficDensity === opt.key
                      ? 'bg-[#2b74ff]/28 border-[#4ea8ff]/75 text-white font-600'
                      : 'bg-white/4 border-white/8 text-[var(--ide-text-secondary)] hover:bg-white/10 hover:text-white'
                  "
                  @click="setTrafficDensity(opt.key)"
                >
                  <span>{{ opt.label }}</span>
                  <span class="text-[10.5px] opacity-80 tabular">{{ opt.badge }}</span>
                </button>
              </div>
            </div>
          </div>

          <button
            type="button"
            class="studio-tool-btn studio-tool-btn--outlined"
            :class="{
              'studio-tool-btn--active': trafficLodEnabled,
              '!border-[#f06e64]/70 !bg-[#e5484d]/22 !text-[#ffb8b2]': !trafficLodEnabled,
            }"
            :title="
              trafficLodEnabled
                ? '当前已开启两级 LOD（近景 56 台 GLB + 远景单 DrawCall 合批），点击关闭以测试全量 500 台 GLB 帧率'
                : '当前已关闭 LOD（全量 500 台独立 GLB 压测中），点击重新开启两级 LOD 加速'
            "
            @click="toggleTrafficLod"
          >
            <span>{{ trafficLodEnabled ? 'LOD 开' : 'LOD 关·全GLB' }}</span>
          </button>

          <button
            type="button"
            class="studio-tool-btn studio-tool-btn--outlined"
            :class="{ 'studio-tool-btn--active': !wallsVisible }"
            :title="wallsVisible ? '隐藏隧道墙体以观察内部设备与车流' : '显示隧道墙体'"
            @click="toggleWalls"
          >
            <StudioIcon :name="wallsVisible ? 'wall' : 'eye-off'" :size="13" />
            <span>{{ wallsVisible ? '隐藏墙体' : '显示墙体' }}</span>
          </button>
        </div>
      </div>

      <div
        class="px-3 py-1 rounded-full bg-[#09101d]/75 border border-solid border-[#25324a]/70 text-[11px] text-[var(--ide-text-muted)]"
      >
        左键平移 · 右键旋转 · 滚轮缩放 · WASD 移动（Shift 加速）· 快捷键 1–4 视角 · R 漫游 / Space 暂停
      </div>
    </div>

    <!-- 实时联动指令到达提示（附带一键飞镜定位按钮） -->
    <div
      v-if="realtimeToast && !isLoading"
      role="status"
      class="absolute top-[74px] left-1/2 -translate-x-1/2 z-20 px-3.5 py-1.5 rounded-full bg-[#0e1a2e]/92 border border-solid border-[#4ea8ff]/55 text-[12px] text-[#dcebff] flex items-center gap-2 shadow-xl max-w-[calc(100vw-24px)]"
    >
      <span class="w-2 h-2 rounded-full bg-[#34c98e] shrink-0" />
      <span class="truncate">联动已生效：{{ realtimeToast }}</span>
      <button
        v-if="realtimeToastTarget"
        type="button"
        class="px-2 py-0.5 rounded-full bg-[#2b74ff]/28 hover:bg-[#2b74ff]/45 border border-solid border-[#4ea8ff]/60 text-[#b8d7ff] text-[11px] font-600 cursor-pointer shrink-0 flex items-center gap-1"
        @click="focusRealtimeTarget(realtimeToastTarget, true)"
      >
        <StudioIcon name="crosshair" :size="11" />
        <span>立即定位</span>
      </button>
    </div>

    <!-- 实景地形检测到隧道破土穿模时的一键防穿模提示条 -->
    <div
      v-if="terrainExposureNotice && environmentMode === 'terrain' && !isLoading"
      role="status"
      class="absolute top-[74px] left-1/2 -translate-x-1/2 z-20 px-3.5 py-2 rounded-[10px] bg-[#2e1a12]/94 backdrop-blur-md border border-solid border-[#f59e0b]/60 text-[12px] text-[#fde68a] flex items-center gap-2.5 shadow-2xl max-w-[calc(100vw-24px)]"
    >
      <StudioIcon name="alert" :size="14" class="text-[#f59e0b] shrink-0" />
      <span class="truncate">
        检测到隧道穿出地形：{{ terrainExposureNotice.summary }}
      </span>
      <button
        type="button"
        class="px-2.5 py-1 rounded-[6px] bg-[#f59e0b]/25 hover:bg-[#f59e0b]/40 border border-solid border-[#f59e0b]/70 text-[#fffbeb] text-[11px] font-600 cursor-pointer shrink-0 transition disabled:opacity-50"
        :disabled="isCalibratingTerrain"
        @click="handlePreviewAutoBuryTerrain"
      >
        {{ isCalibratingTerrain ? '标定中…' : '一键埋入山体防穿模' }}
      </button>
      <button
        type="button"
        class="studio-icon-btn"
        aria-label="关闭穿模提示"
        @click="terrainExposureNotice = null"
      >
        <StudioIcon name="x" :size="13" />
      </button>
    </div>

    <!-- GPU 不支持地形裁切时的温和提示 -->
    <div
      v-if="clippingNotice && !isLoading"
      role="status"
      class="absolute top-[74px] left-1/2 -translate-x-1/2 z-20 px-3.5 py-2 rounded-[8px] bg-[#2a2112]/90 border border-solid border-[#f0b15b]/45 text-[12px] text-[#fbd49d] flex items-center gap-2 shadow-xl max-w-[calc(100vw-24px)]"
    >
      <StudioIcon name="alert" :size="14" class="text-[#f0b15b] shrink-0" />
      <span>{{ clippingNotice }}</span>
      <button
        type="button"
        class="studio-icon-btn ml-1"
        aria-label="关闭提示"
        @click="clippingNotice = ''"
      >
        <StudioIcon name="x" :size="13" />
      </button>
    </div>

    <!-- 加载遮罩 -->
    <div
      v-if="isLoading"
      class="absolute inset-0 z-30 flex items-center justify-center bg-[#0b1220]/88 backdrop-blur-sm"
    >
      <div
        class="px-5 py-3.5 rounded-[12px] bg-[#141b28] border border-solid border-[#2b3952] text-[13px] text-[var(--ide-text)] flex items-center gap-3 shadow-2xl"
      >
        <span class="studio-spinner" aria-hidden="true" />
        <span>正在加载卫星影像地图、三维地形与隧道实景运行数据…</span>
      </div>
    </div>

    <!-- 错误提示 -->
    <div
      v-if="errorMessage"
      role="alert"
      class="absolute top-[78px] left-1/2 -translate-x-1/2 z-30 px-4 py-3 rounded-[10px] bg-[#2e1419]/95 border border-solid border-[#f06e64]/50 text-[12.5px] text-[#ffc4be] max-w-[560px] shadow-2xl flex items-start gap-2.5"
    >
      <StudioIcon name="alert" :size="16" class="text-[#f06e64] shrink-0 mt-0.5" />
      <div class="space-y-1">
        <div class="font-600">实景预览加载异常</div>
        <div class="opacity-90">{{ errorMessage }}</div>
      </div>
    </div>
  </div>
</template>
