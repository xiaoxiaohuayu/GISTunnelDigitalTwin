<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { TunnelFacilityItem, TunnelSceneDocument } from '../schema/tunnelSchema'
import type { TunnelDeviceItem } from '../devices/deviceSchema'
import { StudioCesiumEngine, type StudioCameraPreset } from '../engine/StudioCesiumEngine'
import type { StudioGizmoMode } from '../engine/studioTransformGizmo'

const props = defineProps<{
  doc: TunnelSceneDocument
  selectedFacilityId: string | null
  selectedDeviceId: string | null
}>()

const emit = defineEmits<{
  selectFacility: [facilityId: string]
  moveFacility: [facilityId: string, patch: Partial<TunnelFacilityItem>]
  selectDevice: [deviceId: string]
  moveDevice: [deviceId: string, patch: Partial<TunnelDeviceItem>]
}>()

const containerRef = ref<HTMLDivElement | null>(null)
const isLoading = ref(true)
const isRebuilding = ref(false)
const errorMessage = ref('')
const gizmoMode = ref<StudioGizmoMode>('all')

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

function handleShortcutKey(event: KeyboardEvent): void {
  if (!props.selectedDeviceId) return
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
      engine?.setSelectedFacility(props.selectedFacilityId)
      engine?.setSelectedDevice(props.selectedDeviceId)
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

defineExpose({
  focusPreset,
  focusFacility,
  focusDevice,
})
</script>

<template>
  <section class="relative flex-1 min-w-0 min-h-0 rounded-[14px] overflow-hidden border border-solid border-[var(--twin-border)] bg-[#0b1322]">
    <div ref="containerRef" class="w-full h-full" />

    <!-- 选中机电设备或设施时的浮动变换模式工具条 -->
    <div
      v-if="(selectedDeviceId || selectedFacilityId) && !isLoading"
      class="absolute top-3 left-3 z-20 flex items-center gap-1 p-1 rounded-[10px] bg-[#091326]/86 backdrop-blur-md border border-solid border-[#78b6fc]/30 shadow-twin"
    >
      <button
        v-for="opt in gizmoModeOptions"
        :key="opt.value"
        v-show="selectedDeviceId || opt.value !== 'scale'"
        type="button"
        class="px-2.5 py-1 text-[11.5px] rounded-[7px] border-0 cursor-pointer transition flex items-center gap-1"
        :class="
          gizmoMode === opt.value
            ? 'bg-[#4ea8ff]/32 text-twin-ink font-600'
            : 'bg-transparent text-twin-muted hover:bg-white/8 hover:text-twin-text'
        "
        @click="setGizmoMode(opt.value)"
      >
        <span>{{ opt.label }}</span>
        <span class="text-[10px] opacity-65">{{ opt.key }}</span>
      </button>
    </div>

    <div
      v-if="isLoading"
      class="absolute inset-0 flex items-center justify-center bg-[#0b1322]/85 backdrop-blur-sm z-10"
    >
      <div class="px-5 py-3 rounded-[10px] twin-card text-[13px] text-twin-ink">
        正在加载原版高保真洞口与隧道 3D 场景…
      </div>
    </div>

    <div
      v-if="isRebuilding && !isLoading"
      class="absolute top-3 right-3 px-3 py-1.5 rounded-[8px] bg-[#0d1c38]/88 border border-solid border-[#6cbaff]/45 text-[12px] text-twin-ink z-20"
    >
      正在同步更新 3D 隧道结构…
    </div>

    <div
      v-if="errorMessage"
      class="absolute top-3 left-3 right-3 px-3.5 py-2.5 rounded-[10px] bg-[#3b151a]/90 border border-solid border-[#ff6b57]/45 text-[12px] text-[#ffb4a9] z-20"
    >
      视口渲染提示：{{ errorMessage }}
    </div>

    <div class="absolute bottom-3 left-3 px-3 py-1.5 rounded-[8px] bg-[#091326]/78 backdrop-blur-md border border-solid border-[#78b6fc]/25 text-[11px] text-twin-muted pointer-events-none">
      左键平移 · 右键旋转 · 滚轮缩放 · 选中设备后可直接拖箭头移动、拖圆环三轴旋转（按住 Shift 15° 吸附）
    </div>
  </section>
</template>
