<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { loadRuntimeConfig } from '../../config/runtimeConfig'
import { useAppRouter } from '../../router'
import { useTunnelStudioStore } from '../store/useTunnelStudioStore'
import {
  STUDIO_ATMOSPHERE_PRESETS,
  StudioCesiumEngine,
  type StudioAtmosphereMode,
  type StudioCameraPreset,
  type StudioEnvironmentMode,
} from '../engine/StudioCesiumEngine'
import {
  applyRealtimeCommand,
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
import { formatChainage } from '../geometry/alignmentMath'
import StudioIcon, { type StudioIconName } from '../components/StudioIcon.vue'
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

const effectiveDoc = computed(() => resolveEffectiveSceneDocument(store.doc.value, runtimeState.value))

const activeAtmospherePreset = computed(
  () => STUDIO_ATMOSPHERE_PRESETS.find(p => p.value === atmosphereMode.value) ?? STUDIO_ATMOSPHERE_PRESETS[0]!,
)

// 实景运行监控业务状态
const monitorPanelOpen = ref(true)
const activeMonitorTab = ref<'events' | 'alerts' | 'vehicles'>('events')
const alertFilter = ref<'all' | 'alarm' | 'fault'>('all')
const trafficVisible = ref(true)
const trafficPaused = ref(false)
const trafficDensity = ref<TrafficDensity>('peak')

const deviceAlerts = ref<MockDeviceAlert[]>([])
const trafficEvents = ref<MockTrafficEvent[]>([])
const liveVehicles = ref<LiveVehicleSnapshot[]>([])
/** 当前在 3D 视口中点击选中的设备/设施详情弹窗数据 */
const selectedEntityDetail = ref<LiveEntityDetail | null>(null)

let engine: StudioCesiumEngine | null = null

const cameraPresets: readonly { value: StudioCameraPreset; label: string; key: string }[] = [
  { value: 'overview', label: '全景鸟瞰', key: '1' },
  { value: 'start_portal', label: '起点洞口', key: '2' },
  { value: 'end_portal', label: '终点洞口', key: '3' },
  { value: 'interior', label: '洞内视角', key: '4' },
]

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

function initLiveOperations(): void {
  const doc = store.doc.value
  const vehicles = createMockVehiclesForDoc(doc)
  const alerts = createMockDeviceAlertsForDoc(doc)
  const events = createMockTrafficEventsForDoc(doc)
  deviceAlerts.value = alerts
  trafficEvents.value = events
  engine?.mountLiveOperations(vehicles, alerts, events, snapshots => {
    liveVehicles.value = snapshots
  })
  engine?.setLiveTrafficVisible(trafficVisible.value)
  engine?.setLiveTrafficPaused(trafficPaused.value)
  engine?.setLiveTrafficDensity(trafficDensity.value)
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
      if (openCard) openDeviceDetail(dev.id)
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
      if (openCard) openFacilityDetail(fac.id)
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
    window.open('/studio/control', '_blank', 'noopener')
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
  if (!atmosphereMenuOpen.value) return
  const root = atmosphereMenuRef.value
  if (root && event.target instanceof Node && !root.contains(event.target)) {
    atmosphereMenuOpen.value = false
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
  engine?.setLiveTrafficDensity(density)
}

function openDeviceDetail(deviceId: string): void {
  const device = (store.doc.value.devices ?? []).find(d => d.id === deviceId)
  if (!device) return
  const bore = store.doc.value.tunnel.bores.find(b => b.id === device.boreId)
  selectedEntityDetail.value = buildDeviceLiveDetail(device, bore, deviceAlerts.value)
}

function openFacilityDetail(facilityId: string): void {
  const facility = store.doc.value.facilities.find(f => f.id === facilityId)
  if (!facility) return
  selectedEntityDetail.value = buildFacilityLiveDetail(facility, store.doc.value.tunnel.bores)
}

function focusAlert(alert: MockDeviceAlert): void {
  engine?.flyToTunnelPoint(alert.boreId, alert.station, alert.lateralOffset, alert.heightOffset, 22)
  if (alert.deviceId) {
    openDeviceDetail(alert.deviceId)
  }
}

function toggleAlertResolved(alertId: string): void {
  deviceAlerts.value = deviceAlerts.value.map(a =>
    a.id === alertId ? { ...a, resolved: !a.resolved } : a,
  )
  engine?.updateLiveAlerts(deviceAlerts.value)
  if (selectedEntityDetail.value?.entityType === 'device') {
    openDeviceDetail(selectedEntityDetail.value.id)
  }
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
    description: `${bore.name} ${laneIndex} 车道模拟触发异常停车，后方同车道车辆自动减速排队`,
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

function handleKeydown(event: KeyboardEvent): void {
  const target = event.target as HTMLElement | null
  if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) {
    return
  }
  if (event.key === 'Escape' && atmosphereMenuOpen.value) {
    atmosphereMenuOpen.value = false
    return
  }
  if (event.key === '1') selectPreset('overview')
  else if (event.key === '2') selectPreset('start_portal')
  else if (event.key === '3') selectPreset('end_portal')
  else if (event.key === '4') selectPreset('interior')
}

onMounted(async () => {
  document.addEventListener('fullscreenchange', handleFullscreenChange)
  document.addEventListener('pointerdown', handleDocumentPointerDown)
  window.addEventListener('keydown', handleKeydown)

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
        void engine?.syncScene(resolveEffectiveSceneDocument(store.doc.value, result.nextState))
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
        initLiveOperations()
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
    },
    {
      mode: 'preview',
      initialEnvironment: 'terrain',
      initialPreset: 'overview',
    },
  )
})

watch(
  () => store.doc.value,
  async nextDoc => {
    if (!engine) return
    wallsVisible.value = nextDoc.wall.visible
    await engine.syncScene(resolveEffectiveSceneDocument(nextDoc, runtimeState.value))
    initLiveOperations()
  },
  { deep: true },
)

onBeforeUnmount(() => {
  document.removeEventListener('fullscreenchange', handleFullscreenChange)
  document.removeEventListener('pointerdown', handleDocumentPointerDown)
  window.removeEventListener('keydown', handleKeydown)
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
            <span
              class="px-1.5 py-0.5 rounded bg-[#34c98e]/16 border border-solid border-[#34c98e]/40 text-[#7ee8bd] text-[10.5px] font-600 shrink-0"
            >
              实景运行监控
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

    <!-- 左侧悬浮：点击 3D 设备/设施后弹出的实时遥测与状态详情卡片 -->
    <section
      v-if="selectedEntityDetail && !isLoading && !errorMessage"
      aria-label="设备与设施实时详情"
      class="absolute top-[74px] left-3 z-20 w-[328px] max-w-[calc(100vw-24px)] rounded-[12px] bg-[#0e1420]/92 backdrop-blur-md border border-solid shadow-2xl overflow-hidden"
      :class="
        selectedEntityDetail.status === 'alarm'
          ? 'border-[#f06e64]/65'
          : selectedEntityDetail.status === 'fault'
            ? 'border-[#f0b15b]/65'
            : 'border-[#4ea8ff]/50'
      "
    >
      <div class="px-3.5 py-2.5 bg-white/4 border-0 border-b border-solid border-white/10 flex items-start justify-between gap-2">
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
          @click="selectedEntityDetail = null"
        >
          <StudioIcon name="x" :size="14" />
        </button>
      </div>

      <div class="p-3 space-y-2.5">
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

        <p v-if="selectedEntityDetail.description" class="m-0 text-[11px] text-[var(--ide-text-muted)] leading-relaxed">
          {{ selectedEntityDetail.description }}
        </p>

        <div class="flex items-center gap-1.5 pt-0.5">
          <button
            type="button"
            class="flex-1 py-1.5 rounded-[7px] bg-[#2b74ff]/24 hover:bg-[#2b74ff]/38 border border-solid border-[#4ea8ff]/50 text-[#9bc5ff] text-[11.5px] font-500 cursor-pointer flex items-center justify-center gap-1"
            @click="engine?.flyToTunnelPoint(selectedEntityDetail.boreId, selectedEntityDetail.station, selectedEntityDetail.lateralOffset, selectedEntityDetail.heightOffset, 18)"
          >
            <StudioIcon name="crosshair" :size="12" />
            <span>近景定位</span>
          </button>
          <button
            type="button"
            class="px-3 py-1.5 rounded-[7px] bg-white/6 hover:bg-white/12 border border-solid border-white/12 text-[var(--ide-text-secondary)] text-[11.5px] cursor-pointer"
            @click="selectedEntityDetail = null"
          >
            关闭
          </button>
        </div>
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
          <div class="flex items-center gap-1" role="group" aria-label="车流密度">
            <button
              v-for="opt in [
                { key: 'low', label: '低峰' },
                { key: 'normal', label: '正常' },
                { key: 'high', label: '高峰' },
                { key: 'peak', label: '百车' },
              ] as const"
              :key="opt.key"
              type="button"
              class="px-2 py-0.5 rounded text-[10.5px] border-0 cursor-pointer"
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
            {{ trafficPaused ? '继续车流' : '暂停车流' }}
          </button>
        </div>

        <div class="flex-1 overflow-y-auto studio-scroll p-2 space-y-1.5">
          <button
            v-for="veh in liveVehicles"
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

    <!-- 底部居中悬浮控制条：视角预设 + 地形/透视切换 + 车流/墙体/昼夜 -->
    <div
      v-if="!isLoading && !errorMessage"
      class="pointer-events-none absolute bottom-4 inset-x-3 z-20 flex flex-col items-center gap-2"
    >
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
            :class="{ 'studio-tool-btn--active': activePreset === preset.value }"
            :title="`${preset.label} (快捷键 ${preset.key})`"
            @click="selectPreset(preset.value)"
          >
            <span>{{ preset.label }}</span>
          </button>
        </div>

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

        <!-- 车流显隐 + 墙体显隐 -->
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
        左键平移 · 右键旋转 · 滚轮缩放 · 快捷键 1–4 切换视角 · 点击右侧事件/告警/车辆即可飞镜定位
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
