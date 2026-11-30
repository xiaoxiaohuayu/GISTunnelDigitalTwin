<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { TunnelFacilityItem, TunnelSceneDocument } from '../schema/tunnelSchema'
import type { TunnelDeviceItem } from '../devices/deviceSchema'
import { StudioCesiumEngine, type StudioCameraPreset } from '../engine/StudioCesiumEngine'
import StudioIcon from './StudioIcon.vue'

const props = defineProps<{
  doc: TunnelSceneDocument
  selectedFacilityId: string | null
  selectedDeviceId: string | null
  wallVisible: boolean
}>()

const emit = defineEmits<{
  selectFacility: [facilityId: string]
  moveFacility: [facilityId: string, patch: Partial<TunnelFacilityItem>]
  selectDevice: [deviceId: string]
  moveDevice: [deviceId: string, patch: Partial<TunnelDeviceItem>]
  toggleWallVisible: []
}>()

const containerRef = ref<HTMLDivElement | null>(null)
const isLoading = ref(true)
const isRebuilding = ref(false)
const errorMessage = ref('')
const activePreset = ref<StudioCameraPreset>('start_portal')

let engine: StudioCesiumEngine | null = null
let syncTimer: number | null = null

const CAMERA_PRESETS: Array<{ id: StudioCameraPreset; label: string }> = [
  { id: 'overview', label: '全景' },
  { id: 'start_portal', label: '起点洞口' },
  { id: 'end_portal', label: '终点洞口' },
  { id: 'interior', label: '洞内视角' },
]

async function mountEngine(): Promise<void> {
  if (!containerRef.value) return
  if (engine) {
    engine.dispose()
    engine = null
  }
  isLoading.value = true
  errorMessage.value = ''
  engine = new StudioCesiumEngine()
  await engine.mount(containerRef.value, props.doc, {
    onReady: () => {
      isLoading.value = false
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
}

onMounted(() => {
  void mountEngine()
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
  if (syncTimer !== null) window.clearTimeout(syncTimer)
  engine?.dispose()
  engine = null
})

function focusPreset(preset: StudioCameraPreset): void {
  activePreset.value = preset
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
  <section
    aria-label="3D 隧道实时编辑视口"
    class="flex-1 min-w-0 min-h-0 flex flex-col bg-[#0a0d14] overflow-hidden"
  >
    <!-- 顶部 36px 画布副工具栏（对标乐吾乐次级工具条：视角切换 + 墙体透视 + 同步状态） -->
    <nav
      aria-label="3D 视角与显示工具栏"
      class="h-[36px] px-2.5 bg-[var(--ide-subbar)] border-0 border-b border-solid border-[var(--ide-border)] flex items-center justify-between gap-2 shrink-0 overflow-x-auto studio-scroll"
    >
      <div class="flex items-center gap-1 shrink-0" role="group" aria-label="预设视角">
        <span class="hidden sm:inline-flex items-center gap-1 pr-1.5 text-[11px] text-[var(--ide-text-muted)]">
          <StudioIcon name="camera" :size="12" />
          <span>视角</span>
        </span>
        <button
          v-for="preset in CAMERA_PRESETS"
          :key="preset.id"
          type="button"
          class="studio-tool-btn !h-[24px] !px-2 !text-[11.5px] whitespace-nowrap"
          :class="{ 'studio-tool-btn--active': activePreset === preset.id }"
          :aria-pressed="activePreset === preset.id"
          @click="focusPreset(preset.id)"
        >
          {{ preset.label }}
        </button>

        <span class="w-[1px] h-3.5 bg-[var(--ide-border)] mx-1 shrink-0" aria-hidden="true" />

        <button
          type="button"
          class="studio-tool-btn !h-[24px] !px-2 !text-[11.5px] whitespace-nowrap"
          :class="{ 'studio-tool-btn--active': !wallVisible }"
          :aria-pressed="!wallVisible"
          :aria-label="wallVisible ? '切换为透视墙体模式' : '恢复显示完整墙体'"
          @click="emit('toggleWallVisible')"
        >
          <StudioIcon :name="wallVisible ? 'eye-off' : 'eye'" :size="12" />
          <span>{{ wallVisible ? '透视墙体' : '显示墙体' }}</span>
        </button>
      </div>

      <!-- 右侧：实时重建状态或操作提示 -->
      <div class="flex items-center gap-2 shrink-0">
        <span
          v-if="isRebuilding && !isLoading"
          role="status"
          aria-live="polite"
          class="inline-flex items-center gap-1.5 text-[11px] text-[#7eb0ff]"
        >
          <span class="studio-spinner !w-3 !h-3" aria-hidden="true" />
          <span>同步 3D 结构…</span>
        </span>
        <span
          v-else
          class="hidden xl:inline text-[11px] text-[var(--ide-text-muted)] whitespace-nowrap"
        >
          左键平移 · 右键旋转 · 滚轮缩放 · 选中对象可拖动三轴移动
        </span>
      </div>
    </nav>

    <!-- 全出血 3D Cesium 画布区 -->
    <div class="relative flex-1 min-h-0 w-full">
      <div ref="containerRef" class="w-full h-full" />

      <!-- 加载态 -->
      <div
        v-if="isLoading"
        role="status"
        aria-live="polite"
        aria-busy="true"
        class="absolute inset-0 flex items-center justify-center bg-[#0e1219]/88 backdrop-blur-sm z-20"
      >
        <div
          class="px-5 py-3.5 rounded-[10px] bg-[#161c27] border border-solid border-[var(--ide-border)] flex items-center gap-3 text-[13px] text-[var(--ide-text)] shadow-xl"
        >
          <span class="studio-spinner" aria-hidden="true" />
          <div class="space-y-0.5">
            <div class="font-500">正在加载 3D 隧道场景</div>
            <div class="text-[11px] text-[var(--ide-text-muted)]">初始化洞口地形、衬砌结构与机电模型…</div>
          </div>
        </div>
      </div>

      <!-- 错误态与重试 -->
      <div
        v-if="errorMessage"
        role="alert"
        class="absolute top-3 left-3 right-3 px-3.5 py-2.5 rounded-[8px] bg-[#2d1419]/95 border border-solid border-[#f06e64]/55 text-[12px] text-[#ffc4be] z-20 flex items-center justify-between gap-3 flex-wrap shadow-lg"
      >
        <div class="flex items-center gap-2 min-w-0">
          <StudioIcon name="alert" :size="15" class="text-[#f06e64]" />
          <span class="break-words">3D 视口渲染异常：{{ errorMessage }}</span>
        </div>
        <button
          type="button"
          class="studio-tool-btn studio-tool-btn--danger shrink-0"
          @click="mountEngine"
        >
          <StudioIcon name="reset" :size="12" />
          <span>重新加载</span>
        </button>
      </div>
    </div>
  </section>
</template>
