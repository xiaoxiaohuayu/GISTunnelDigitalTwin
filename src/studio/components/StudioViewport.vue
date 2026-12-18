<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { GeoPoint, TunnelFacilityItem, TunnelSceneDocument } from '../schema/tunnelSchema'
import type { TunnelDeviceItem } from '../devices/deviceSchema'
import { StudioCesiumEngine, type StudioCameraPreset } from '../engine/StudioCesiumEngine'
import type { CenterlinePointKey } from '../engine/studioCenterlineEditor'
import type { StudioGizmoMode } from '../engine/studioTransformGizmo'
import { GRID_CHAINAGE_SPACING_OPTIONS } from '../engine/studioGridChainageRuler'

const props = defineProps<{
  doc: TunnelSceneDocument
  selectedFacilityId: string | null
  selectedDeviceId: string | null
  selectedConnectorFacility?: { connectorId: string; id: string } | null
  selectedConnectorDevice?: { connectorId: string; id: string } | null
  centerlineEditVisible?: boolean
  selectedControlPointKey?: CenterlinePointKey | null
  editingConnectorId?: string | null
}>()

const emit = defineEmits<{
  selectFacility: [facilityId: string]
  moveFacility: [facilityId: string, patch: Partial<TunnelFacilityItem>]
  selectDevice: [deviceId: string]
  moveDevice: [deviceId: string, patch: Partial<TunnelDeviceItem>]
  toggleCenterlineEdit: []
  selectControlPoint: [key: CenterlinePointKey | null]
  moveControlPoint: [key: CenterlinePointKey, nextPoint: GeoPoint]
  insertControlPoint: [segmentIndex: number]
  selectGroupTunnel: [tunnelId: string]
  selectConnector: [connectorId: string]
  selectConnectorDevice: [connectorId: string, deviceId: string]
  moveConnectorDevice: [connectorId: string, deviceId: string, patch: Partial<TunnelDeviceItem>]
  selectConnectorFacility: [connectorId: string, facilityId: string]
  moveConnectorFacility: [
    connectorId: string,
    facilityId: string,
    patch: Partial<TunnelFacilityItem>,
  ]
}>()

const containerRef = ref<HTMLDivElement | null>(null)
const isLoading = ref(true)
const isRebuilding = ref(false)
const errorMessage = ref('')
const gizmoMode = ref<StudioGizmoMode>('all')
const chainageMarkersVisible = ref(false)
const chainageSpacing = ref<number>(100)
const groupContextVisible = ref(true)
const hasTunnelGroup = computed(() => (props.doc.group?.tunnels.length ?? 0) > 1)

function toggleGroupContext(): void {
  groupContextVisible.value = !groupContextVisible.value
  engine?.setGroupContextVisible(groupContextVisible.value)
}

const gizmoModeOptions: readonly { value: StudioGizmoMode; label: string; key: string }[] = [
  { value: 'all', label: '平移+旋转', key: 'Q' },
  { value: 'translate', label: '仅平移', key: 'W' },
  { value: 'rotate', label: '仅旋转', key: 'E' },
  { value: 'scale', label: '缩放', key: 'R' },
]

let engine: StudioCesiumEngine | null = null
let syncTimer: number | null = null

function setGizmoMode(next: StudioGizmoMode): void {
  gizmoMode.value = next
  engine?.setGizmoMode(next)
}

function toggleChainageMarkers(): void {
  chainageMarkersVisible.value = !chainageMarkersVisible.value
  engine?.setChainageMarkersVisible(chainageMarkersVisible.value)
}

function setChainageSpacing(spacing: number): void {
  chainageSpacing.value = spacing
  engine?.setChainageSpacing(spacing)
}

function handleShortcutKey(event: KeyboardEvent): void {
  if (!props.selectedDeviceId && !props.selectedConnectorDevice) return
  const target = event.target as HTMLElement | null
  if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) {
    return
  }
  const key = event.key.toLowerCase()
  if (key === 'q') setGizmoMode('all')
  else if (key === 'w') setGizmoMode('translate')
  else if (key === 'e') setGizmoMode('rotate')
  else if (key === 'r') setGizmoMode('scale')
}

onMounted(async () => {
  window.addEventListener('keydown', handleShortcutKey)
  if (!containerRef.value) return
  engine = new StudioCesiumEngine()
  await engine.mount(containerRef.value, props.doc, {
    onReady: () => {
      isLoading.value = false
      engine?.setGizmoMode(gizmoMode.value)
      engine?.setChainageSpacing(chainageSpacing.value)
      engine?.setChainageMarkersVisible(chainageMarkersVisible.value)
      engine?.setSelectedFacility(props.selectedFacilityId)
      engine?.setSelectedDevice(props.selectedDeviceId)
      engine?.setSelectedConnectorFacility(props.selectedConnectorFacility ?? null)
      engine?.setSelectedConnectorDevice(props.selectedConnectorDevice ?? null)
      engine?.setCenterlineEditVisible(Boolean(props.centerlineEditVisible))
      engine?.setEditingConnectorId(props.editingConnectorId ?? null)
      engine?.setSelectedControlPoint(props.selectedControlPointKey ?? null)
      engine?.setGroupContextVisible(groupContextVisible.value)
    },
    onRebuilding: rebuilding => {
      isRebuilding.value = rebuilding
    },
    onError: message => {
      isLoading.value = false
      isRebuilding.value = false
      errorMessage.value = message
    },
    onSelectFacility: facilityId => {
      emit('selectFacility', facilityId)
    },
    onMoveFacility: (facilityId, patch) => {
      emit('moveFacility', facilityId, patch)
    },
    onSelectDevice: deviceId => {
      emit('selectDevice', deviceId)
    },
    onMoveDevice: (deviceId, patch) => {
      emit('moveDevice', deviceId, patch)
    },
    onSelectControlPoint: key => {
      emit('selectControlPoint', key)
    },
    onMoveControlPoint: (key, nextPoint) => {
      emit('moveControlPoint', key, nextPoint)
    },
    onInsertControlPoint: segmentIndex => {
      emit('insertControlPoint', segmentIndex)
    },
    onSelectGroupTunnel: tunnelId => {
      emit('selectGroupTunnel', tunnelId)
    },
    onSelectConnector: connectorId => {
      emit('selectConnector', connectorId)
    },
    onSelectConnectorDevice: (connectorId, deviceId) => {
      emit('selectConnectorDevice', connectorId, deviceId)
    },
    onMoveConnectorDevice: (connectorId, deviceId, patch) => {
      emit('moveConnectorDevice', connectorId, deviceId, patch)
    },
    onSelectConnectorFacility: (connectorId, facilityId) => {
      emit('selectConnectorFacility', connectorId, facilityId)
    },
    onMoveConnectorFacility: (connectorId, facilityId, patch) => {
      emit('moveConnectorFacility', connectorId, facilityId, patch)
    },
  })
})

watch(
  () => props.doc,
  nextDoc => {
    if (!engine) return
    if (syncTimer !== null) window.clearTimeout(syncTimer)
    syncTimer = window.setTimeout(() => {
      void engine?.syncScene(nextDoc)
      syncTimer = null
    }, 120)
  },
  { deep: true },
)

watch(
  () => props.selectedFacilityId,
  nextId => {
    engine?.setSelectedFacility(nextId)
  },
)

watch(
  () => props.selectedDeviceId,
  nextId => {
    engine?.setSelectedDevice(nextId)
  },
)

watch(
  () => props.selectedConnectorFacility,
  nextTarget => {
    engine?.setSelectedConnectorFacility(nextTarget ?? null)
  },
  { deep: true },
)

watch(
  () => props.selectedConnectorDevice,
  nextTarget => {
    engine?.setSelectedConnectorDevice(nextTarget ?? null)
  },
  { deep: true },
)

watch(
  () => props.centerlineEditVisible,
  visible => {
    engine?.setCenterlineEditVisible(Boolean(visible))
  },
)

watch(
  () => props.selectedControlPointKey,
  nextKey => {
    engine?.setSelectedControlPoint(nextKey ?? null)
  },
)

watch(
  () => props.editingConnectorId,
  nextId => {
    engine?.setEditingConnectorId(nextId ?? null)
  },
)

onBeforeUnmount(() => {
  window.removeEventListener('keydown', handleShortcutKey)
  if (syncTimer !== null) window.clearTimeout(syncTimer)
  engine?.dispose()
  engine = null
})

function focusPreset(preset: StudioCameraPreset): void {
  engine?.focusPreset(preset, true)
}

function focusFacility(facility: TunnelFacilityItem): void {
  engine?.focusFacility(facility)
}

function focusDevice(device: TunnelDeviceItem): void {
  engine?.focusDevice(device)
}

function getCameraPlacementHint(): { boreId: string; station: number } | null {
  return engine?.getCameraPlacementHint() ?? null
}

function focusControlPoint(point: GeoPoint): void {
  engine?.focusControlPoint(point)
}

function focusConnector(connectorId: string): void {
  engine?.focusConnector(connectorId)
}

function focusConnectorDevice(connectorId: string, deviceId: string): void {
  engine?.focusConnectorDevice(connectorId, deviceId)
}

function focusConnectorFacility(connectorId: string, facilityId: string): void {
  engine?.focusConnectorFacility(connectorId, facilityId)
}

function inspectTerrainProfile() {
  return engine?.inspectTerrainProfile() ?? Promise.resolve(null)
}

function calibrateTerrainElevations(options?: { minSafeCoverMeters?: number; maxGradePercent?: number }) {
  return engine?.calibrateTerrainElevations(options) ?? Promise.resolve(null)
}

defineExpose({
  focusPreset,
  focusFacility,
  focusDevice,
  focusControlPoint,
  focusConnector,
  focusConnectorDevice,
  focusConnectorFacility,
  getCameraPlacementHint,
  inspectTerrainProfile,
  calibrateTerrainElevations,
})
</script>

<template>
  <section class="relative flex-1 min-w-0 min-h-0 rounded-[10px] overflow-hidden border border-solid border-[var(--twin-border)] bg-atlas-shell">
    <div ref="containerRef" class="w-full h-full" />

    <!-- 选中机电设备或设施（含隧道群连接段上的设备/设施）时的浮动变换模式工具条 -->
    <div
      v-if="(selectedDeviceId || selectedFacilityId || selectedConnectorDevice || selectedConnectorFacility) && !isLoading"
      class="absolute top-3 left-3 z-20 flex items-center gap-1 p-1 rounded-[10px] bg-atlas-shell/86 backdrop-blur-md border border-solid border-atlas-accent/30 shadow-twin"
    >
      <button
        v-for="opt in gizmoModeOptions"
        :key="opt.value"
        v-show="selectedDeviceId || selectedConnectorDevice || opt.value !== 'scale'"
        type="button"
        class="px-2.5 py-1 text-[12px] rounded-[6px] border-0 cursor-pointer transition-colors flex items-center gap-1"
        :class="
          gizmoMode === opt.value
            ? 'bg-atlas-accent/32 text-twin-ink font-600'
            : 'bg-transparent text-twin-muted hover:bg-white/8 hover:text-twin-text'
        "
        @click="setGizmoMode(opt.value)"
      >
        <span>{{ opt.label }}</span>
        <span class="text-[11px] opacity-65">{{ opt.key }}</span>
      </button>
    </div>

    <div
      v-if="isLoading"
      class="absolute inset-0 flex items-center justify-center bg-atlas-shell/85 backdrop-blur-sm z-10"
    >
      <div class="px-5 py-3 rounded-[10px] twin-card text-[13px] text-twin-ink">
        正在加载原版高保真洞口与隧道 3D 场景…
      </div>
    </div>

    <!-- 右上角独立功能开关：桩号标尺显隐 + 间距选择 -->
    <div
      v-if="!isLoading"
      class="absolute top-3 right-3 z-20 flex items-center gap-1.5"
    >
      <div
        v-if="isRebuilding"
        class="px-3 py-1.5 rounded-[6px] bg-[#0d1c38]/88 border border-solid border-atlas-accent/45 text-[12px] text-twin-ink"
      >
        正在同步更新 3D 隧道结构…
      </div>
      <div
        v-if="hasTunnelGroup"
        class="flex items-center gap-1 p-1 rounded-[10px] bg-atlas-shell/86 backdrop-blur-md border border-solid border-atlas-accent/28 shadow-twin"
      >
        <button
          type="button"
          class="px-2 py-1 rounded-[6px] border-0 bg-transparent hover:bg-white/10 text-atlas-accent hover:text-white text-[12px] font-500 cursor-pointer transition-colors"
          title="拉远视角查看整条隧道群与连接段全貌"
          @click="focusPreset('group_overview')"
        >
          全群总览
        </button>
        <span class="w-[1px] h-3.5 bg-white/15" aria-hidden="true" />
        <button
          type="button"
          class="px-2 py-1 rounded-[6px] border-0 text-[12px] cursor-pointer transition-colors flex items-center gap-1.5"
          :class="
            groupContextVisible
              ? 'bg-[#162d4f] text-[#a7d2ff] font-600'
              : 'bg-transparent text-twin-muted hover:text-twin-text'
          "
          :aria-pressed="groupContextVisible"
          title="显示或隐藏相邻隧道与连接段同屏上下文"
          @click="toggleGroupContext"
        >
          <span
            class="w-1.5 h-1.5 rounded-full shrink-0"
            :class="groupContextVisible ? 'bg-atlas-accent' : 'bg-white/30'"
            aria-hidden="true"
          />
          <span>全群 {{ groupContextVisible ? '开' : '关' }}</span>
        </button>
      </div>
      <div
        class="flex items-center gap-1 p-1 rounded-[10px] bg-atlas-shell/86 backdrop-blur-md border border-solid border-atlas-accent/28 shadow-twin"
      >
        <button
          type="button"
          class="px-2 py-1 rounded-[6px] border-0 text-[12px] cursor-pointer transition-colors flex items-center gap-1.5"
          :class="
            props.centerlineEditVisible
              ? 'bg-[#103846] text-atlas-ok font-600'
              : 'bg-transparent text-twin-muted hover:text-twin-text'
          "
          :aria-pressed="Boolean(props.centerlineEditVisible)"
          title="在 3D 视口中显示弯曲中线与控制点，可直接拖拽控制点掰弯隧道或点击 + 号加点"
          @click="emit('toggleCenterlineEdit')"
        >
          <span
            class="w-1.5 h-1.5 rounded-full shrink-0"
            :class="props.centerlineEditVisible ? 'bg-atlas-ok' : 'bg-white/30'"
            aria-hidden="true"
          />
          <span>弯道编辑 {{ props.centerlineEditVisible ? '开' : '关' }}</span>
        </button>
      </div>
      <div
        class="flex items-center gap-1 p-1 rounded-[10px] bg-atlas-shell/86 backdrop-blur-md border border-solid border-atlas-accent/28 shadow-twin"
      >
        <button
          type="button"
          class="px-2 py-1 rounded-[6px] border-0 text-[12px] cursor-pointer transition-colors flex items-center gap-1.5"
          :class="
            chainageMarkersVisible
              ? 'bg-atlas-ok/12 text-[#c8f7e4] font-600'
              : 'bg-transparent text-twin-muted hover:text-twin-text'
          "
          :aria-pressed="chainageMarkersVisible"
          title="切换显示或隐藏网格桩号标尺与洞内墙面桩号牌"
          @click="toggleChainageMarkers"
        >
          <span
            class="w-1.5 h-1.5 rounded-full shrink-0"
            :class="chainageMarkersVisible ? 'bg-atlas-ok' : 'bg-white/30'"
            aria-hidden="true"
          />
          <span>桩号 {{ chainageMarkersVisible ? '开' : '关' }}</span>
        </button>
        <template v-if="chainageMarkersVisible">
          <span class="w-[1px] h-3.5 bg-white/15" aria-hidden="true" />
          <button
            v-for="step in GRID_CHAINAGE_SPACING_OPTIONS"
            :key="step"
            type="button"
            class="px-1.5 py-1 rounded-[4px] border-0 text-[11px] tabular cursor-pointer transition-colors"
            :class="
              chainageSpacing === step
                ? 'bg-atlas-accent/32 text-white font-600'
                : 'bg-transparent text-twin-muted hover:bg-white/8 hover:text-twin-text'
            "
            :title="`按每 ${step} 米标注桩号`"
            @click="setChainageSpacing(step)"
          >
            {{ step }}m
          </button>
        </template>
      </div>
    </div>

    <div
      v-if="errorMessage"
      class="absolute top-3 left-3 right-3 px-3.5 py-2.5 rounded-[10px] bg-atlas-danger/12/90 border border-solid border-[#ff6b57]/45 text-[12px] text-[#ffb4a9] z-20"
    >
      视口渲染提示：{{ errorMessage }}
    </div>

    <div class="absolute bottom-3 left-3 px-3 py-1.5 rounded-[6px] bg-atlas-shell/78 backdrop-blur-md border border-solid border-atlas-accent/25 text-[11px] text-twin-muted pointer-events-none">
      <template v-if="props.centerlineEditVisible">
        弯道编辑已开启 · 按住中线上的控制点直接拖拽掰弯（按住 Shift 调高程，Esc 取消）· 点击「+ 加弯点」插入控制点
      </template>
      <template v-else>
        左键平移 · 右键旋转 · 滚轮缩放 · 选中设备后可直接拖箭头移动、拖圆环三轴旋转（按住 Shift 15° 吸附）
      </template>
    </div>
  </section>
</template>
