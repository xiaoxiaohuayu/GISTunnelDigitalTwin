<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { loadRuntimeConfig } from '../../config/runtimeConfig'
import { useAppRouter } from '../../router'
import { useTunnelStudioStore } from '../store/useTunnelStudioStore'
import { STUDIO_ATMOSPHERE_PRESETS, type StudioAtmosphereMode } from '../engine/studioAtmosphere'
import { DEVICE_CATALOG, DEVICE_CATEGORIES } from '../devices/deviceCatalog'
import type {
  DeviceCategory,
  DeviceKind,
  DeviceRuntimeParams,
  JetFanDirection,
  LaneIndicatorState,
  TrafficSignalState,
  VmsScrollMode,
} from '../devices/deviceSchema'
import { resolveShutterOpenRatio } from '../devices/studioFireShutter'
import { formatChainage } from '../geometry/alignmentMath'
import {
  applyRealtimeCommand,
  createCommandId,
  createInitialRuntimeState,
  resolveEffectiveSceneDocument,
  TUNNEL_SCENARIOS,
  type RealtimeCameraPreset,
  type TunnelControlCommand,
  type TunnelRuntimeState,
  type TunnelScenarioId,
} from '../realtime/realtimeProtocol'
import {
  createTunnelRealtimeClient,
  readStoredRealtimePreference,
  saveRealtimePreference,
  type RealtimeConnectionInfo,
  type RealtimeTransportMode,
  type TunnelRealtimeClient,
} from '../realtime/realtimeClient'
import StudioIcon from '../components/StudioIcon.vue'
import { deviceIconName } from '../components/studioIcons'
import '../studio-theme.css'

interface CommandLogEntry {
  id: string
  time: string
  summary: string
  status: 'sent' | 'acked' | 'failed'
  transport: RealtimeTransportMode
}

const { navigateTo } = useAppRouter()
const store = useTunnelStudioStore()

const runtimeState = ref<TunnelRuntimeState>(createInitialRuntimeState())
const connectionInfo = ref<RealtimeConnectionInfo>({
  mode: 'broadcast',
  status: 'disconnected',
  wsUrl: '',
  detail: '初始化中…',
})
const transportMode = ref<RealtimeTransportMode>('broadcast')
const wsUrlInput = ref('')
const autoFollow3d = ref(
  typeof window !== 'undefined' ? window.localStorage.getItem('codex-aigis:studio:control:autoFollow') !== '0' : true,
)
const activeTab = ref<'devices' | 'facilities'>('devices')
const selectedBoreId = ref<string>('all')
const selectedCategory = ref<DeviceCategory | 'all'>('all')
const searchText = ref('')
const commandLogs = ref<CommandLogEntry[]>([])

let client: TunnelRealtimeClient | null = null

const effectiveDoc = computed(() => resolveEffectiveSceneDocument(store.doc.value, runtimeState.value))
const bores = computed(() => effectiveDoc.value.tunnel.bores)
const boreMap = computed(() => new Map(bores.value.map(b => [b.id, b])))

const controllableKinds = new Set<DeviceKind>([
  'vms',
  'lane_indicator',
  'traffic_signal',
  'jet_fan',
  'basic_light',
  'enhanced_light',
  'streetlight',
  'pedestrian_shutter',
  'vehicle_shutter',
])

const filteredDevices = computed(() => {
  const q = searchText.value.trim().toLowerCase()
  return (effectiveDoc.value.devices ?? []).filter(dev => {
    if (!controllableKinds.has(dev.kind)) return false
    if (selectedBoreId.value !== 'all' && dev.boreId !== selectedBoreId.value) return false
    const spec = DEVICE_CATALOG[dev.kind]
    if (selectedCategory.value !== 'all' && spec?.category !== selectedCategory.value) return false
    if (!q) return true
    return (
      dev.name.toLowerCase().includes(q) ||
      dev.code.toLowerCase().includes(q) ||
      (spec?.label.toLowerCase().includes(q) ?? false)
    )
  })
})

const filteredFacilities = computed(() => {
  const q = searchText.value.trim().toLowerCase()
  return effectiveDoc.value.facilities.filter(f => {
    if (!q) return true
    return f.name.toLowerCase().includes(q) || f.type.toLowerCase().includes(q)
  })
})

const overrideCount = computed(
  () =>
    Object.keys(runtimeState.value.deviceOverrides).length +
    Object.keys(runtimeState.value.facilityOverrides).length,
)

function nowTimeStr(): string {
  const d = new Date()
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`
}

function appendLog(entry: CommandLogEntry): void {
  commandLogs.value = [entry, ...commandLogs.value].slice(0, 60)
}

function dispatchCommand(command: TunnelControlCommand, fallbackSummary?: string): void {
  const applied = applyRealtimeCommand(store.doc.value, runtimeState.value, command)
  runtimeState.value = applied.nextState

  const delivered = client?.send(command) ?? false
  appendLog({
    id: command.commandId,
    time: nowTimeStr(),
    summary: fallbackSummary || applied.summary,
    status: delivered ? 'sent' : 'failed',
    transport: connectionInfo.value.mode,
  })
}

function toggleAutoFollow(next: boolean): void {
  autoFollow3d.value = next
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem('codex-aigis:studio:control:autoFollow', next ? '1' : '0')
    } catch {
      // ignore
    }
  }
}

function describePatchStatus(patch: Partial<DeviceRuntimeParams>): string {
  if (patch.vmsText !== undefined) return `情报板：${patch.vmsText.slice(0, 14) || '已清空'}`
  if (patch.vmsScroll !== undefined) return `滚动方式：${patch.vmsScroll}`
  if (patch.vmsDots !== undefined) return patch.vmsDots ? '开启 LED 点阵' : '关闭 LED 点阵'
  if (patch.vmsEnabled !== undefined) return patch.vmsEnabled ? 'LED 亮屏' : 'LED 熄屏'
  if (patch.vmsColor !== undefined) return `字色 ${patch.vmsColor}`
  if (patch.fanDirection !== undefined) return patch.fanDirection === 'reverse' ? '反转（送风）' : '正转（排风）'
  if (patch.fanSpeed !== undefined) return `转速 ${patch.fanSpeed} rpm`
  if (patch.lightIntensity !== undefined) return `亮度 ${Math.round(patch.lightIntensity * 100)}%`
  if (patch.laneState !== undefined) return patch.laneState === 'open' ? '绿箭通行' : patch.laneState === 'closed' ? '红叉禁行' : patch.laneState === 'right' ? '右转引导' : '左转引导'
  if (patch.signalState !== undefined) return `信号灯：${patch.signalState}`
  if (patch.shutterOpenRatio !== undefined) return `卷帘门开合度 ${patch.shutterOpenRatio}%`
  if (patch.enabled !== undefined) return patch.enabled ? '已开启运行' : '已关闭停止'
  return '实时状态已更新'
}

function sendFocusTarget(
  targetType: 'device' | 'facility' | 'preset',
  options: { targetId?: string; preset?: RealtimeCameraPreset; label?: string; statusText?: string },
): void {
  if (!client) return
  dispatchCommand(
    {
      type: 'camera.focus',
      commandId: createCommandId('cam'),
      timestamp: Date.now(),
      source: client.source,
      targetType,
      targetId: options.targetId,
      preset: options.preset,
      statusText: options.statusText,
    },
    options.label ? `3D 定位 → ${options.label}` : undefined,
  )
}

function sendDevicePatch(
  deviceId: string,
  patch: Partial<DeviceRuntimeParams>,
  summary?: string,
  visible?: boolean,
): void {
  if (!client) return
  dispatchCommand(
    {
      type: 'device.patch',
      commandId: createCommandId('dev'),
      timestamp: Date.now(),
      source: client.source,
      deviceId,
      patch,
      autoFocus: autoFollow3d.value,
      statusText: describePatchStatus(patch),
      ...(visible !== undefined ? { visible } : {}),
    },
    summary,
  )
}

function sendBatchCommand(
  kind: DeviceKind,
  patch: Partial<DeviceRuntimeParams>,
  label: string,
): void {
  if (!client) return
  const boreId = selectedBoreId.value === 'all' ? undefined : selectedBoreId.value
  dispatchCommand(
    {
      type: 'device.batch',
      commandId: createCommandId('batch'),
      timestamp: Date.now(),
      source: client.source,
      boreId,
      kind,
      patch,
      autoFocus: autoFollow3d.value,
    },
    label,
  )
}

function sendAtmosphere(mode: StudioAtmosphereMode): void {
  if (!client) return
  const preset = STUDIO_ATMOSPHERE_PRESETS.find(p => p.value === mode)
  dispatchCommand(
    {
      type: 'atmosphere.set',
      commandId: createCommandId('atmo'),
      timestamp: Date.now(),
      source: client.source,
      mode,
      autoFocus: autoFollow3d.value,
    },
    `切换环境天气 → ${preset?.label ?? mode}`,
  )
}

function sendScenario(scenario: TunnelScenarioId): void {
  if (!client) return
  const boreId = selectedBoreId.value === 'all' ? undefined : selectedBoreId.value
  dispatchCommand({
    type: 'scenario.trigger',
    commandId: createCommandId('scn'),
    timestamp: Date.now(),
    source: client.source,
    scenario,
    boreId,
    autoFocus: autoFollow3d.value,
  })
}

function sendFacilityVisible(facilityId: string, name: string, visible: boolean): void {
  if (!client) return
  dispatchCommand(
    {
      type: 'facility.patch',
      commandId: createCommandId('fac'),
      timestamp: Date.now(),
      source: client.source,
      facilityId,
      patch: { visible },
      autoFocus: autoFollow3d.value,
    },
    `${visible ? '显示' : '隐藏'}设施「${name}」`,
  )
}

function sendResetRuntime(): void {
  if (!client) return
  dispatchCommand({
    type: 'runtime.reset',
    commandId: createCommandId('rst'),
    timestamp: Date.now(),
    source: client.source,
  })
}

function applyTransportConnect(): void {
  if (!client) return
  saveRealtimePreference(transportMode.value, wsUrlInput.value)
  client.connect(transportMode.value, wsUrlInput.value)
  window.setTimeout(() => {
    if (!client) return
    client.send({
      type: 'state.request',
      timestamp: Date.now(),
      source: client.source,
    })
  }, 250)
}

function openPreviewScreen(): void {
  if (typeof window !== 'undefined') {
    window.open('#/studio/preview', '_blank', 'noopener')
  }
}

function formatDeviceChainage(boreId: string, station: number): string {
  const start = boreMap.value.get(boreId)?.startChainage ?? 10000
  return formatChainage(start + station)
}

onMounted(async () => {
  let defaultWsUrl = ''
  try {
    const cfg = await loadRuntimeConfig(import.meta.env.BASE_URL, import.meta.env.VITE_CESIUM_ION_TOKEN ?? '')
    defaultWsUrl = cfg.wsUrl
  } catch {
    defaultWsUrl = ''
  }

  const pref = readStoredRealtimePreference(defaultWsUrl)
  transportMode.value = pref.mode
  wsUrlInput.value = pref.wsUrl

  client = createTunnelRealtimeClient({
    role: 'control',
    initialMode: pref.mode,
    wsUrl: pref.wsUrl,
  })

  client.onStatusChange(info => {
    connectionInfo.value = info
  })

  client.onMessage(msg => {
    if (msg.type === 'state.snapshot') {
      runtimeState.value = msg.state
      return
    }
    if (msg.type === 'command.ack') {
      commandLogs.value = commandLogs.value.map(item =>
        item.id === msg.commandId
          ? { ...item, status: msg.ok ? 'acked' : 'failed', summary: msg.summary || item.summary }
          : item,
      )
      return
    }
    if (
      msg.type === 'device.patch' ||
      msg.type === 'device.batch' ||
      msg.type === 'facility.patch' ||
      msg.type === 'atmosphere.set' ||
      msg.type === 'scenario.trigger' ||
      msg.type === 'runtime.reset'
    ) {
      const applied = applyRealtimeCommand(store.doc.value, runtimeState.value, msg)
      runtimeState.value = applied.nextState
    }
  })

  client.connect(pref.mode, pref.wsUrl)
  window.setTimeout(() => {
    if (!client) return
    client.send({
      type: 'state.request',
      timestamp: Date.now(),
      source: client.source,
    })
  }, 250)
})

onBeforeUnmount(() => {
  client?.dispose()
  client = null
})
</script>

<template>
  <div class="studio-shell w-full h-screen flex flex-col overflow-hidden bg-atlas-shell text-[var(--ide-text)]">
    <!-- 顶部集控台导航栏 -->
    <header
      class="h-[52px] px-4 bg-atlas-shell border-0 border-b border-solid border-atlas-line flex items-center justify-between gap-3 shrink-0"
    >
      <div class="flex items-center gap-3 min-w-0">
        <span class="studio-brand-mark" aria-hidden="true">
          <StudioIcon name="sliders" :size="14" />
        </span>
        <div class="min-w-0">
          <div class="flex items-center gap-2">
            <h1 class="m-0 text-[15px] font-600 text-white truncate">
              {{ effectiveDoc.tunnel.name || '未命名隧道' }} · 机电集控中心
            </h1>
            <span
              class="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-500 border border-solid shrink-0"
              :class="
                connectionInfo.status === 'connected'
                  ? 'bg-atlas-ok/14 border-atlas-ok/45 text-atlas-ok'
                  : connectionInfo.status === 'connecting'
                    ? 'bg-atlas-warn/16 border-atlas-warn/45 text-atlas-warn'
                    : 'bg-atlas-danger/18 border-atlas-danger/50 text-atlas-danger'
              "
            >
              <span
                class="w-1.5 h-1.5 rounded-full"
                :class="
                  connectionInfo.status === 'connected'
                    ? 'bg-atlas-ok'
                    : connectionInfo.status === 'connecting'
                      ? 'bg-atlas-warn'
                      : 'bg-atlas-danger'
                "
              />
              <span>{{ connectionInfo.mode === 'ws' ? 'WebSocket' : '本地联动' }} · {{ connectionInfo.status === 'connected' ? '已连接' : connectionInfo.status === 'connecting' ? '连接中' : '未连接' }}</span>
            </span>
          </div>
          <div class="text-[11px] text-[var(--ide-text-muted)] truncate">
            {{ connectionInfo.detail }}
          </div>
        </div>
      </div>

      <!-- 通信通道切换（BroadcastChannel / WebSocket）+ 路由跳转 -->
      <div class="flex items-center gap-2 shrink-0 flex-wrap justify-end">
        <div class="flex items-center gap-1.5 px-2 py-1 rounded-[6px] bg-white/4 border border-solid border-white/10">
          <div class="studio-segmented" role="group" aria-label="联动通信协议">
            <button
              type="button"
              class="studio-tool-btn"
              :class="{ 'studio-tool-btn--active': transportMode === 'broadcast' }"
              @click="transportMode = 'broadcast'; applyTransportConnect()"
            >
              本地双屏
            </button>
            <button
              type="button"
              class="studio-tool-btn"
              :class="{ 'studio-tool-btn--active': transportMode === 'ws' }"
              @click="transportMode = 'ws'"
            >
              WebSocket
            </button>
          </div>
          <template v-if="transportMode === 'ws'">
            <el-input
              v-model="wsUrlInput"
              size="small"
              class="!w-[200px]"
              placeholder="ws://127.0.0.1:8765"
              @keyup.enter="applyTransportConnect"
            />
            <button
              type="button"
              class="studio-tool-btn studio-tool-btn--primary"
              @click="applyTransportConnect"
            >
              连接
            </button>
          </template>
        </div>

        <label
          class="flex items-center gap-1.5 px-2.5 py-1 rounded-[6px] bg-white/4 border border-solid border-white/10 text-[12px] text-[var(--ide-text)] cursor-pointer"
          title="开启后，操控单设备、天气或预案时 3D 大屏自动平滑飞镜聚焦到对应目标"
        >
          <StudioIcon name="crosshair" :size="12" class="text-[#38d9a9]" />
          <span>3D 自动跟随</span>
          <el-switch
            size="small"
            :model-value="autoFollow3d"
            @update:model-value="(v: unknown) => toggleAutoFollow(Boolean(v))"
          />
        </label>

        <button
          type="button"
          class="studio-tool-btn studio-tool-btn--outlined"
          title="清除全部运行态覆盖，恢复编辑器基准配置"
          :disabled="overrideCount === 0 && runtimeState.atmosphere === 'sunny'"
          @click="sendResetRuntime"
        >
          <StudioIcon name="reset" :size="13" />
          <span>重置运行态</span>
        </button>

        <button
          type="button"
          class="studio-tool-btn studio-tool-btn--preview"
          title="在新标签页打开 3D 实景大屏进行双屏实时联动"
          @click="openPreviewScreen"
        >
          <StudioIcon name="globe" :size="13" />
          <span>打开 3D 大屏</span>
        </button>

        <button
          type="button"
          class="studio-tool-btn studio-tool-btn--outlined"
          @click="navigateTo('studio')"
        >
          <StudioIcon name="cube" :size="13" />
          <span>场景编辑器</span>
        </button>
      </div>
    </header>

    <!-- 主体：左侧主控区 + 右侧实时指令回执流 -->
    <main class="flex-1 min-h-0 flex overflow-hidden">
      <div class="flex-1 min-w-0 overflow-y-auto studio-scroll p-4 flex flex-col gap-4">
        <!-- 1. 一键应急预案与六态天气联动 -->
        <div class="grid grid-cols-1 xl:grid-cols-12 gap-3">
          <section class="xl:col-span-7 p-3.5 rounded-[10px] bg-atlas-raised border border-solid border-atlas-line space-y-2.5">
            <div class="flex items-center justify-between gap-2">
              <div class="flex items-center gap-2">
                <StudioIcon name="zap" :size="14" class="text-atlas-warn" />
                <h2 class="m-0 text-[13px] font-600 text-white">一键应急预案联动</h2>
              </div>
              <span class="text-[11px] text-[var(--ide-text-muted)]">
                作用域：{{ selectedBoreId === 'all' ? '全部洞筒' : (boreMap.get(selectedBoreId)?.name ?? '当前洞筒') }}
              </span>
            </div>
            <div class="grid grid-cols-2 lg:grid-cols-4 gap-2">
              <button
                v-for="scn in TUNNEL_SCENARIOS"
                :key="scn.id"
                type="button"
                class="p-2.5 rounded-[10px] border border-solid text-left cursor-pointer transition-colors space-y-1"
                :class="
                  runtimeState.activeScenario === scn.id
                    ? scn.tone === 'danger'
                      ? 'bg-[#38161c] border-atlas-danger text-white'
                      : scn.tone === 'warn'
                        ? 'bg-[#332310] border-atlas-warn text-white'
                        : 'bg-[#173056] border-atlas-accent text-white'
                    : 'bg-white/4 border-white/10 text-[var(--ide-text-secondary)] hover:bg-white/8 hover:text-white'
                "
                @click="sendScenario(scn.id)"
              >
                <div class="text-[13px] font-600">{{ scn.label }}</div>
                <div class="text-[11px] opacity-75 leading-snug">{{ scn.description }}</div>
              </button>
            </div>
          </section>

          <section class="xl:col-span-5 p-3.5 rounded-[10px] bg-atlas-raised border border-solid border-atlas-line space-y-2.5">
            <div class="flex items-center gap-2">
              <StudioIcon name="sun" :size="14" class="text-atlas-accent" />
              <h2 class="m-0 text-[13px] font-600 text-white">实景天气与时段联动</h2>
            </div>
            <div class="grid grid-cols-3 gap-1.5">
              <button
                v-for="preset in STUDIO_ATMOSPHERE_PRESETS"
                :key="preset.value"
                type="button"
                class="px-2.5 py-2 rounded-[6px] border border-solid text-[12px] cursor-pointer transition-colors flex items-center justify-center gap-1.5"
                :class="
                  runtimeState.atmosphere === preset.value
                    ? 'bg-atlas-accent/28 border-atlas-accent text-white font-600'
                    : 'bg-white/4 border-white/10 text-[var(--ide-text-secondary)] hover:bg-white/10 hover:text-white'
                "
                :title="preset.title"
                @click="sendAtmosphere(preset.value)"
              >
                <StudioIcon :name="preset.icon" :size="14" />
                <span>{{ preset.label }}</span>
              </button>
            </div>
          </section>
        </div>

        <!-- 2. 洞筒筛选 + 按专业群控快捷指令 -->
        <section class="flex-1 min-h-[260px] p-3.5 rounded-[10px] bg-atlas-raised border border-solid border-atlas-line flex flex-col gap-3">
          <div class="flex items-center justify-between gap-2 flex-wrap">
            <div class="flex items-center gap-2">
              <StudioIcon name="layers" :size="14" class="text-atlas-ok" />
              <h2 class="m-0 text-[13px] font-600 text-white">分洞群控快捷操作</h2>
            </div>
            <div class="studio-segmented" role="group" aria-label="筛选洞筒">
              <button
                type="button"
                class="studio-tool-btn"
                :class="{ 'studio-tool-btn--active': selectedBoreId === 'all' }"
                @click="selectedBoreId = 'all'"
              >
                全部洞筒
              </button>
              <button
                v-for="b in bores"
                :key="b.id"
                type="button"
                class="studio-tool-btn"
                :class="{ 'studio-tool-btn--active': selectedBoreId === b.id }"
                @click="selectedBoreId = b.id"
              >
                {{ b.name }}
              </button>
            </div>
          </div>

          <div class="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-2 text-[12px]">
            <div class="p-2 rounded-[6px] bg-white/4 border border-solid border-white/8 space-y-1.5">
              <div class="text-[11px] text-[var(--ide-text-muted)]">基本照明</div>
              <div class="flex gap-1">
                <button type="button" class="flex-1 py-1 rounded bg-atlas-ok/18 border border-solid border-atlas-ok/45 text-atlas-ok cursor-pointer" @click="sendBatchCommand('basic_light', { enabled: true, lightIntensity: 1.4 }, '群控：基本照明高亮 140%')">高亮</button>
                <button type="button" class="flex-1 py-1 rounded bg-white/6 border border-solid border-white/12 text-white cursor-pointer" @click="sendBatchCommand('basic_light', { enabled: true, lightIntensity: 0.65 }, '群控：基本照明节能 65%')">节能</button>
                <button type="button" class="flex-1 py-1 rounded bg-white/6 border border-solid border-white/12 text-[var(--ide-text-muted)] cursor-pointer" @click="sendBatchCommand('basic_light', { enabled: false }, '群控：关闭基本照明')">关</button>
              </div>
            </div>

            <div class="p-2 rounded-[6px] bg-white/4 border border-solid border-white/8 space-y-1.5">
              <div class="text-[11px] text-[var(--ide-text-muted)]">洞口路灯</div>
              <div class="flex gap-1">
                <button type="button" class="flex-1 py-1 rounded bg-atlas-warn/20 border border-solid border-atlas-warn/45 text-atlas-warn cursor-pointer" @click="sendBatchCommand('streetlight', { enabled: true, lightIntensity: 1.6 }, '群控：洞口路灯全亮 160%')">全亮</button>
                <button type="button" class="flex-1 py-1 rounded bg-white/6 border border-solid border-white/12 text-[var(--ide-text-muted)] cursor-pointer" @click="sendBatchCommand('streetlight', { enabled: false }, '群控：关闭洞口路灯')">关闭</button>
              </div>
            </div>

            <div class="p-2 rounded-[6px] bg-white/4 border border-solid border-white/8 space-y-1.5">
              <div class="text-[11px] text-[var(--ide-text-muted)]">射流风机</div>
              <div class="flex gap-1">
                <button type="button" class="flex-1 py-1 rounded bg-atlas-accent/24 border border-solid border-atlas-accent/55 text-atlas-accent cursor-pointer" @click="sendBatchCommand('jet_fan', { enabled: true, fanDirection: 'forward', fanSpeed: 1500 }, '群控：风机高速正转 1500rpm')">正转</button>
                <button type="button" class="flex-1 py-1 rounded bg-atlas-warn/18 border border-solid border-atlas-warn/45 text-atlas-warn cursor-pointer" @click="sendBatchCommand('jet_fan', { enabled: true, fanDirection: 'reverse', fanSpeed: 1200 }, '群控：风机反转送风 1200rpm')">反转</button>
                <button type="button" class="flex-1 py-1 rounded bg-white/6 border border-solid border-white/12 text-[var(--ide-text-muted)] cursor-pointer" @click="sendBatchCommand('jet_fan', { enabled: false }, '群控：停止全部射流风机')">停</button>
              </div>
            </div>

            <div class="p-2 rounded-[6px] bg-white/4 border border-solid border-white/8 space-y-1.5">
              <div class="text-[11px] text-[var(--ide-text-muted)]">车道指示器</div>
              <div class="flex gap-1">
                <button type="button" class="flex-1 py-1 rounded bg-atlas-ok/18 border border-solid border-atlas-ok/45 text-atlas-ok cursor-pointer" @click="sendBatchCommand('lane_indicator', { laneState: 'open' }, '群控：车道指示器全部绿箭')">绿箭</button>
                <button type="button" class="flex-1 py-1 rounded bg-atlas-danger/22 border border-solid border-atlas-danger/50 text-atlas-danger cursor-pointer" @click="sendBatchCommand('lane_indicator', { laneState: 'closed' }, '群控：车道指示器全部红叉')">红叉</button>
              </div>
            </div>

            <div class="p-2 rounded-[6px] bg-white/4 border border-solid border-white/8 space-y-1.5">
              <div class="text-[11px] text-[var(--ide-text-muted)]">交通信号灯</div>
              <div class="flex gap-1">
                <button type="button" class="flex-1 py-1 rounded bg-atlas-ok/18 border border-solid border-atlas-ok/45 text-atlas-ok cursor-pointer" @click="sendBatchCommand('traffic_signal', { signalState: 'green' }, '群控：信号灯全绿')">绿灯</button>
                <button type="button" class="flex-1 py-1 rounded bg-atlas-warn/20 border border-solid border-atlas-warn/45 text-atlas-warn cursor-pointer" @click="sendBatchCommand('traffic_signal', { signalState: 'yellow' }, '群控：信号灯全黄')">黄灯</button>
                <button type="button" class="flex-1 py-1 rounded bg-atlas-danger/22 border border-solid border-atlas-danger/50 text-atlas-danger cursor-pointer" @click="sendBatchCommand('traffic_signal', { signalState: 'red' }, '群控：信号灯全红')">红灯</button>
              </div>
            </div>

            <div class="p-2 rounded-[6px] bg-white/4 border border-solid border-white/8 space-y-1.5">
              <div class="text-[11px] text-[var(--ide-text-muted)]">防火卷帘门</div>
              <div class="flex gap-1">
                <button type="button" class="flex-1 py-1 rounded bg-atlas-ok/18 border border-solid border-atlas-ok/45 text-atlas-ok cursor-pointer" @click="sendBatchCommand('vehicle_shutter', { shutterOpenRatio: 100, shutterOpen: true }, '群控：车行卷帘门全开')">全开</button>
                <button type="button" class="flex-1 py-1 rounded bg-atlas-danger/22 border border-solid border-atlas-danger/50 text-atlas-danger cursor-pointer" @click="sendBatchCommand('vehicle_shutter', { shutterOpenRatio: 0, shutterOpen: false }, '群控：车行卷帘门全关')">全关</button>
              </div>
            </div>
          </div>
        </section>

        <!-- 3. 单设备与设施精细控制列表 -->
        <section class="p-3.5 rounded-[10px] bg-atlas-raised border border-solid border-atlas-line space-y-3">
          <div class="flex items-center justify-between gap-2 flex-wrap">
            <div class="flex items-center gap-2">
              <div class="studio-segmented" role="tablist">
                <button
                  type="button"
                  role="tab"
                  class="studio-tool-btn"
                  :class="{ 'studio-tool-btn--active': activeTab === 'devices' }"
                  @click="activeTab = 'devices'"
                >
                  可控机电设备 ({{ filteredDevices.length }})
                </button>
                <button
                  type="button"
                  role="tab"
                  class="studio-tool-btn"
                  :class="{ 'studio-tool-btn--active': activeTab === 'facilities' }"
                  @click="activeTab = 'facilities'"
                >
                  隧道土建设施 ({{ filteredFacilities.length }})
                </button>
              </div>

              <div v-if="activeTab === 'devices'" class="hidden md:flex items-center gap-1">
                <button
                  type="button"
                  class="px-2 py-1 rounded text-[11px] border-0 cursor-pointer"
                  :class="selectedCategory === 'all' ? 'bg-atlas-accent/28 text-white font-600' : 'bg-white/5 text-[var(--ide-text-muted)] hover:text-white'"
                  @click="selectedCategory = 'all'"
                >
                  全部专业
                </button>
                <button
                  v-for="cat in DEVICE_CATEGORIES"
                  :key="cat.key"
                  type="button"
                  class="px-2 py-1 rounded text-[11px] border-0 cursor-pointer"
                  :class="selectedCategory === cat.key ? 'bg-atlas-accent/28 text-white font-600' : 'bg-white/5 text-[var(--ide-text-muted)] hover:text-white'"
                  @click="selectedCategory = cat.key"
                >
                  {{ cat.label }}
                </button>
              </div>
            </div>

            <el-input
              v-model="searchText"
              size="small"
              clearable
              class="!w-[220px]"
              placeholder="搜索设备名称 / 编号…"
            />
          </div>

          <!-- 机电设备控制卡片网格 -->
          <div v-if="activeTab === 'devices'" class="grid grid-cols-1 md:grid-cols-2 2xl:grid-cols-3 gap-2.5">
            <div
              v-if="filteredDevices.length === 0"
              class="col-span-full twin-empty rounded-[10px] border border-solid border-[var(--atlas-line)] bg-[var(--atlas-raised)]"
            >
              <strong>当前场景没有可控机电设备</strong>
              <span>设备清单来自场景文档。先到「场景编辑器」添加设备，或切换到「隧道土建设施」查看既有设施。</span>
              <button type="button" class="twin-action-btn mt-1" @click="navigateTo('studio')">
                打开场景编辑器
              </button>
            </div>
            <div
              v-for="dev in filteredDevices"
              :key="dev.id"
              class="p-3 rounded-[10px] bg-white/4 border border-solid border-white/10 space-y-2.5"
            >
              <div class="flex items-start justify-between gap-2">
                <div class="min-w-0">
                  <div class="flex items-center gap-1.5">
                    <StudioIcon :name="deviceIconName(dev.kind)" :size="14" class="text-atlas-accent shrink-0" />
                    <span class="text-[13px] font-600 text-white truncate">{{ dev.name }}</span>
                    <span class="text-[11px] text-[var(--ide-text-muted)] tabular shrink-0">{{ dev.code }}</span>
                  </div>
                  <div class="mt-0.5 text-[11px] text-[var(--ide-text-secondary)] tabular">
                    {{ boreMap.get(dev.boreId)?.name ?? '洞筒' }} · {{ formatDeviceChainage(dev.boreId, dev.station) }}
                  </div>
                </div>
                <div class="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    class="px-2 py-0.5 rounded-[6px] bg-atlas-accent/20 hover:bg-atlas-accent/38 border border-solid border-atlas-accent/45 text-atlas-accent text-[11px] cursor-pointer flex items-center gap-1 transition-colors"
                    title="立即在 3D 大屏中飞镜定位并高亮该设备"
                    @click="sendFocusTarget('device', { targetId: dev.id, label: `${dev.name} (${dev.code})` })"
                  >
                    <StudioIcon name="crosshair" :size="11" />
                    <span>定位 3D</span>
                  </button>
                </div>
              </div>

              <!-- 情报板单控 -->
              <div v-if="dev.kind === 'vms'" class="space-y-2">
                <div class="flex items-center justify-between gap-2 text-[11px]">
                  <label class="flex items-center gap-1.5 text-[var(--ide-text-muted)]">
                    <span>亮屏</span>
                    <el-switch
                      size="small"
                      :model-value="dev.params?.vmsEnabled !== false"
                      @update:model-value="(v: unknown) => sendDevicePatch(dev.id, { vmsEnabled: Boolean(v) })"
                    />
                  </label>
                  <label class="flex items-center gap-1.5 text-[var(--ide-text-muted)]">
                    <span>LED 点阵</span>
                    <el-switch
                      size="small"
                      :model-value="dev.params?.vmsDots !== false"
                      @update:model-value="(v: unknown) => sendDevicePatch(dev.id, { vmsDots: Boolean(v) })"
                    />
                  </label>
                  <el-color-picker
                    size="small"
                    :model-value="dev.params?.vmsColor ?? '#ffb000'"
                    @update:model-value="(v: unknown) => v && sendDevicePatch(dev.id, { vmsColor: String(v) })"
                  />
                </div>
                <el-input
                  size="small"
                  :model-value="dev.params?.vmsText ?? ''"
                  placeholder="输入情报板文字后回车下发"
                  @update:model-value="(v: unknown) => sendDevicePatch(dev.id, { vmsText: String(v ?? '') })"
                />
                <div class="grid grid-cols-5 gap-1">
                  <button
                    v-for="sc in [
                      { v: 'none', l: '静止' },
                      { v: 'left', l: '左滚' },
                      { v: 'right', l: '右滚' },
                      { v: 'up', l: '上滚' },
                      { v: 'down', l: '下滚' },
                    ] as const"
                    :key="sc.v"
                    type="button"
                    class="py-1 rounded text-[11px] border border-solid cursor-pointer"
                    :class="
                      (dev.params?.vmsScroll ?? 'none') === sc.v
                        ? 'bg-atlas-accent/28 border-atlas-accent text-white font-600'
                        : 'bg-white/4 border-white/10 text-[var(--ide-text-muted)]'
                    "
                    @click="sendDevicePatch(dev.id, { vmsScroll: sc.v as VmsScrollMode })"
                  >
                    {{ sc.l }}
                  </button>
                </div>
              </div>

              <!-- 射流风机单控 -->
              <div v-else-if="dev.kind === 'jet_fan'" class="space-y-2">
                <div class="flex items-center justify-between gap-2">
                  <el-switch
                    size="small"
                    :model-value="dev.params?.enabled !== false"
                    active-text="运行"
                    inactive-text="停止"
                    @update:model-value="(v: unknown) => sendDevicePatch(dev.id, { enabled: Boolean(v) })"
                  />
                  <el-radio-group
                    size="small"
                    :disabled="dev.params?.enabled === false"
                    :model-value="dev.params?.fanDirection ?? 'forward'"
                    @update:model-value="(v: unknown) => sendDevicePatch(dev.id, { fanDirection: v as JetFanDirection })"
                  >
                    <el-radio-button value="forward">正转</el-radio-button>
                    <el-radio-button value="reverse">反转</el-radio-button>
                  </el-radio-group>
                </div>
                <div class="space-y-0.5">
                  <div class="flex justify-between text-[11px] text-[var(--ide-text-muted)]">
                    <span>转速</span>
                    <span class="tabular text-white">{{ dev.params?.fanSpeed ?? 1000 }} rpm</span>
                  </div>
                  <el-slider
                    size="small"
                    :min="300"
                    :max="1800"
                    :step="50"
                    :disabled="dev.params?.enabled === false"
                    :model-value="dev.params?.fanSpeed ?? 1000"
                    @update:model-value="(v: unknown) => sendDevicePatch(dev.id, { fanSpeed: Number(v) })"
                  />
                </div>
              </div>

              <!-- 照明 / 洞口路灯单控 -->
              <div
                v-else-if="dev.kind === 'basic_light' || dev.kind === 'enhanced_light' || dev.kind === 'streetlight'"
                class="space-y-1.5"
              >
                <div class="flex items-center justify-between">
                  <el-switch
                    size="small"
                    :model-value="dev.params?.enabled !== false"
                    active-text="开启"
                    inactive-text="关闭"
                    @update:model-value="(v: unknown) => sendDevicePatch(dev.id, { enabled: Boolean(v) })"
                  />
                  <span class="text-[12px] text-white tabular">
                    亮度 {{ Math.round((dev.params?.lightIntensity ?? 1) * 100) }}%
                  </span>
                </div>
                <el-slider
                  size="small"
                  :min="0"
                  :max="2"
                  :step="0.05"
                  :disabled="dev.params?.enabled === false"
                  :model-value="dev.params?.lightIntensity ?? 1"
                  @update:model-value="(v: unknown) => sendDevicePatch(dev.id, { lightIntensity: Number(v) })"
                />
              </div>

              <!-- 车道指示器单控 -->
              <div v-else-if="dev.kind === 'lane_indicator'">
                <el-radio-group
                  size="small"
                  :model-value="dev.params?.laneState ?? 'open'"
                  @update:model-value="(v: unknown) => sendDevicePatch(dev.id, { laneState: v as LaneIndicatorState })"
                >
                  <el-radio-button value="open">绿箭通行</el-radio-button>
                  <el-radio-button value="closed">红叉禁行</el-radio-button>
                  <el-radio-button value="left">左转引导</el-radio-button>
                  <el-radio-button value="right">右转引导</el-radio-button>
                </el-radio-group>
              </div>

              <!-- 交通信号灯单控 -->
              <div v-else-if="dev.kind === 'traffic_signal'" class="grid grid-cols-5 gap-1">
                <button
                  v-for="sig in [
                    { v: 'red', l: '红' },
                    { v: 'yellow', l: '黄' },
                    { v: 'green', l: '绿' },
                    { v: 'all_on', l: '全开' },
                    { v: 'all_off', l: '全灭' },
                  ] as const"
                  :key="sig.v"
                  type="button"
                  class="py-1 rounded text-[11px] border border-solid cursor-pointer"
                  :class="
                    (dev.params?.signalState ?? 'green') === sig.v
                      ? 'bg-atlas-accent/28 border-atlas-accent text-white font-600'
                      : 'bg-white/4 border-white/10 text-[var(--ide-text-muted)]'
                  "
                  @click="sendDevicePatch(dev.id, { signalState: sig.v as TrafficSignalState })"
                >
                  {{ sig.l }}
                </button>
              </div>

              <!-- 防火卷帘门单控 -->
              <div v-else-if="dev.kind === 'pedestrian_shutter' || dev.kind === 'vehicle_shutter'" class="space-y-1">
                <div class="flex justify-between text-[11px] text-[var(--ide-text-muted)]">
                  <span>卷帘门开合度</span>
                  <span class="tabular text-white">{{ resolveShutterOpenRatio(dev) }}%</span>
                </div>
                <el-slider
                  size="small"
                  :min="0"
                  :max="100"
                  :step="5"
                  :model-value="resolveShutterOpenRatio(dev)"
                  @update:model-value="(v: unknown) => sendDevicePatch(dev.id, { shutterOpenRatio: Number(v), shutterOpen: Number(v) > 0 })"
                />
              </div>
            </div>
          </div>

          <!-- 土建设施显隐与状态控制 -->
          <div v-else class="grid grid-cols-1 md:grid-cols-2 2xl:grid-cols-3 gap-2.5">
            <div
              v-for="fac in filteredFacilities"
              :key="fac.id"
              class="p-3 rounded-[10px] bg-white/4 border border-solid border-white/10 flex items-center justify-between gap-2"
            >
              <div class="min-w-0">
                <div class="text-[13px] font-600 text-white truncate">{{ fac.name }}</div>
                <div class="text-[11px] text-[var(--ide-text-muted)]">{{ fac.type }}</div>
              </div>
              <div class="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  class="px-2 py-0.5 rounded-[6px] bg-atlas-accent/20 hover:bg-atlas-accent/38 border border-solid border-atlas-accent/45 text-atlas-accent text-[11px] cursor-pointer flex items-center gap-1 transition-colors"
                  title="立即在 3D 大屏中飞镜定位并高亮该设施"
                  @click="sendFocusTarget('facility', { targetId: fac.id, label: fac.name })"
                >
                  <StudioIcon name="crosshair" :size="11" />
                  <span>定位 3D</span>
                </button>
                <el-switch
                  size="small"
                  :model-value="fac.visible"
                  active-text="显示"
                  inactive-text="隐藏"
                  @update:model-value="(v: unknown) => sendFacilityVisible(fac.id, fac.name, Boolean(v))"
                />
              </div>
            </div>
          </div>
        </section>
      </div>

      <!-- 右侧：实时指令下发与 3D 端执行回执日志 -->
      <aside class="hidden lg:flex w-[300px] shrink-0 flex-col bg-atlas-shell border-0 border-l border-solid border-atlas-line">
        <div class="px-3.5 py-2.5 border-0 border-b border-solid border-white/8 flex items-center justify-between">
          <div class="flex items-center gap-1.5">
            <StudioIcon name="activity" :size="13" class="text-atlas-accent" />
            <h2 class="m-0 text-[13px] font-600 text-white">实时指令回执日志</h2>
          </div>
          <button
            v-if="commandLogs.length > 0"
            type="button"
            class="text-[11px] text-[var(--ide-text-muted)] hover:text-white bg-transparent border-0 cursor-pointer"
            @click="commandLogs = []"
          >
            清空
          </button>
        </div>

        <div class="flex-1 overflow-y-auto studio-scroll p-2.5 space-y-2">
          <div
            v-if="commandLogs.length === 0"
            class="p-4 text-center text-[12px] text-[var(--ide-text-muted)] leading-relaxed"
          >
            点击左侧任意设备、天气或应急预案后，将通过
            <strong class="text-white">{{ connectionInfo.mode === 'ws' ? 'WebSocket' : 'BroadcastChannel' }}</strong>
            实时联动 3D 大屏并在此显示回执。
          </div>

          <div
            v-for="log in commandLogs"
            :key="log.id"
            class="p-2.5 rounded-[6px] bg-white/4 border border-solid border-white/8 space-y-1 text-[11px]"
          >
            <div class="flex items-center justify-between gap-2">
              <span
                class="px-1.5 py-0.2 rounded text-[11px] font-600"
                :class="
                  log.status === 'acked'
                    ? 'bg-atlas-ok/20 text-atlas-ok'
                    : log.status === 'sent'
                      ? 'bg-atlas-accent/22 text-atlas-accent'
                      : 'bg-atlas-danger/25 text-atlas-danger'
                "
              >
                {{ log.status === 'acked' ? '3D 已生效' : log.status === 'sent' ? '已下发' : '未送达' }}
              </span>
              <span class="text-[11px] text-[var(--ide-text-muted)] tabular">{{ log.time }}</span>
            </div>
            <div class="text-[var(--ide-text)] leading-snug">{{ log.summary }}</div>
          </div>
        </div>
      </aside>
    </main>
  </div>
</template>
