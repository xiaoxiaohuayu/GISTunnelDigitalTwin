<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useAppRouter } from '../../router'
import { useTunnelStudioStore } from '../store/useTunnelStudioStore'
import {
  StudioCesiumEngine,
  type StudioCameraPreset,
  type StudioEnvironmentMode,
} from '../engine/StudioCesiumEngine'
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
const timeOfDay = ref<'day' | 'night'>('day')
const isFullscreen = ref(false)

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

function toggleTimeOfDay(): void {
  timeOfDay.value = timeOfDay.value === 'day' ? 'night' : 'day'
  engine?.setTimeOfDay(timeOfDay.value)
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
  if (event.key === '1') selectPreset('overview')
  else if (event.key === '2') selectPreset('start_portal')
  else if (event.key === '3') selectPreset('end_portal')
  else if (event.key === '4') selectPreset('interior')
}

onMounted(async () => {
  document.addEventListener('fullscreenchange', handleFullscreenChange)
  window.addEventListener('keydown', handleKeydown)

  if (!containerRef.value) return
  engine = new StudioCesiumEngine()
  await engine.mount(
    containerRef.value,
    store.doc.value,
    {
      onReady: () => {
        isLoading.value = false
        if (engine && !engine.getClippingSupported()) {
          environmentMode.value = 'translucent'
          clippingNotice.value = '当前浏览器或显卡不支持洞口地形裁切，已自动切换为地下透视模式'
        }
      },
      onError: message => {
        isLoading.value = false
        errorMessage.value = message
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
  nextDoc => {
    if (!engine) return
    wallsVisible.value = nextDoc.wall.visible
    void engine.syncScene(nextDoc)
  },
  { deep: true },
)

onBeforeUnmount(() => {
  document.removeEventListener('fullscreenchange', handleFullscreenChange)
  window.removeEventListener('keydown', handleKeydown)
  engine?.dispose()
  engine = null
})
</script>

<template>
  <div ref="shellRef" class="studio-shell relative w-full h-screen overflow-hidden select-none bg-[#0b1220]">
    <!-- 全屏 3D 实景视口（含卫星地图与三维地形） -->
    <div ref="containerRef" class="w-full h-full" />

    <!-- 顶部浮层栏：左侧隧道信息，右侧返回编辑与全屏 -->
    <header
      class="pointer-events-none absolute top-3 inset-x-3 z-20 flex items-start justify-between gap-3 flex-wrap"
    >
      <div
        class="pointer-events-auto flex items-center gap-2.5 px-3.5 py-2 rounded-[10px] bg-[#0e1420]/84 backdrop-blur-md border border-solid border-[#2b3952]/85 shadow-xl max-w-[calc(100vw-24px)]"
      >
        <span class="studio-brand-mark" aria-hidden="true">
          <StudioIcon name="globe" :size="14" />
        </span>
        <div class="min-w-0">
          <div class="flex items-center gap-2 min-w-0">
            <h1 class="m-0 text-[13.5px] font-600 text-[var(--ide-text)] truncate max-w-[220px]">
              {{ store.doc.value.tunnel.name || '未命名隧道' }}
            </h1>
            <span
              class="px-1.5 py-0.5 rounded bg-[#34c98e]/16 border border-solid border-[#34c98e]/40 text-[#7ee8bd] text-[10.5px] font-600 shrink-0"
            >
              实景预览
            </span>
          </div>
          <div class="mt-0.5 flex items-center gap-1.5 text-[11px] text-[var(--ide-text-secondary)] tabular flex-wrap">
            <span>全长 {{ statsSummary.length }} m</span>
            <span class="text-[var(--ide-text-muted)]">·</span>
            <span>方位 {{ statsSummary.heading }}°</span>
            <span class="text-[var(--ide-text-muted)]">·</span>
            <span>纵坡 {{ statsSummary.grade }}%</span>
            <span class="hidden sm:inline text-[var(--ide-text-muted)]">·</span>
            <span class="hidden sm:inline">{{ statsSummary.bores }} 洞</span>
            <span class="hidden sm:inline text-[var(--ide-text-muted)]">·</span>
            <span class="hidden sm:inline">{{ statsSummary.facilities }} 设施</span>
            <span class="hidden sm:inline text-[var(--ide-text-muted)]">·</span>
            <span class="hidden sm:inline">{{ statsSummary.devices }} 设备</span>
          </div>
        </div>
      </div>

      <div
        class="pointer-events-auto flex items-center gap-1.5 p-1.5 rounded-[10px] bg-[#0e1420]/84 backdrop-blur-md border border-solid border-[#2b3952]/85 shadow-xl"
      >
        <button
          type="button"
          class="studio-tool-btn studio-tool-btn--outlined"
          aria-label="返回隧道场景编辑器"
          title="返回场景编辑器继续调整配置"
          @click="navigateTo('studio')"
        >
          <StudioIcon name="back" :size="13" />
          <span>返回编辑</span>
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

    <!-- 底部居中悬浮控制条：视角预设 + 地形/透视切换 + 墙体/昼夜 -->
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

        <!-- 墙体显隐 & 昼夜光照 -->
        <div class="flex items-center gap-1">
          <button
            type="button"
            class="studio-tool-btn studio-tool-btn--outlined"
            :class="{ 'studio-tool-btn--active': !wallsVisible }"
            :title="wallsVisible ? '隐藏隧道墙体以观察内部设备' : '显示隧道墙体'"
            @click="toggleWalls"
          >
            <StudioIcon :name="wallsVisible ? 'wall' : 'eye-off'" :size="13" />
            <span>{{ wallsVisible ? '隐藏墙体' : '显示墙体' }}</span>
          </button>

          <button
            type="button"
            class="studio-tool-btn studio-tool-btn--outlined"
            :class="{ 'studio-tool-btn--active': timeOfDay === 'night' }"
            :title="timeOfDay === 'day' ? '切换为夜间光照预览灯具效果' : '切换为白天光照'"
            @click="toggleTimeOfDay"
          >
            <StudioIcon :name="timeOfDay === 'day' ? 'sun' : 'moon'" :size="13" />
            <span>{{ timeOfDay === 'day' ? '白天' : '夜间' }}</span>
          </button>
        </div>
      </div>

      <div
        class="px-3 py-1 rounded-full bg-[#09101d]/75 border border-solid border-[#25324a]/70 text-[11px] text-[var(--ide-text-muted)]"
      >
        左键平移 · 右键旋转 · 滚轮缩放 · 快捷键 1–4 切换视角
      </div>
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
        <span>正在加载卫星影像地图、三维地形与隧道实景配置…</span>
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
