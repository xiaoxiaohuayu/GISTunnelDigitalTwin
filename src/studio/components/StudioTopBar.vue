<script setup lang="ts">
import { ref } from 'vue'
import type { TunnelAlignmentMetrics } from '../geometry/alignmentMath'
import { STUDIO_SCENE_PRESETS, type StudioScenePresetId } from '../schema/defaultScene'
import StudioIcon from './StudioIcon.vue'

defineProps<{
  tunnelName: string
  activePresetId: StudioScenePresetId | 'custom'
  alignment: TunnelAlignmentMetrics
  canUndo: boolean
  canRedo: boolean
  validationCount: number
  rightOpen: boolean
}>()

const emit = defineEmits<{
  undo: []
  redo: []
  preview: []
  exportJson: []
  importJson: [raw: string]
  selectPreset: [presetId: StudioScenePresetId]
  autoPopulate: []
  resetDefault: []
  openControl: []
  toggleRight: []
}>()

function onPresetChange(event: Event): void {
  const value = (event.target as HTMLSelectElement).value
  if (value === 'qingshan_group' || value === 'jiangjungou') {
    emit('selectPreset', value)
  }
}

const fileInputRef = ref<HTMLInputElement | null>(null)

function triggerImport(): void {
  if (fileInputRef.value) {
    fileInputRef.value.value = ''
    fileInputRef.value.click()
  }
}

function onFileChange(event: Event): void {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file) return
  const reader = new FileReader()
  reader.onload = () => {
    if (typeof reader.result === 'string') {
      emit('importJson', reader.result)
    }
    input.value = ''
  }
  reader.onerror = () => {
    input.value = ''
  }
  reader.readAsText(file, 'utf-8')
}
</script>

<template>
  <header
    class="studio-topbar h-[44px] px-3 border-0 border-b border-solid border-[var(--ide-border)] flex items-center justify-between gap-2 shrink-0 min-w-0 z-30"
  >
    <input
      ref="fileInputRef"
      type="file"
      accept=".json,application/json,text/json"
      class="sr-only"
      aria-label="导入场景 JSON 文件"
      @change="onFileChange"
    />

    <!-- 左侧：品牌标识 + 文件操作（对标乐吾乐/Realibox 顶栏） -->
    <div class="flex items-center gap-2 min-w-0">
      <div class="flex items-center gap-2 shrink-0">
        <span class="studio-brand-mark" aria-hidden="true">
          <StudioIcon name="cube" :size="14" />
        </span>
        <h1 class="m-0 text-[13px] font-600 text-[var(--ide-text)] tracking-[0.02em] whitespace-nowrap">
          隧道 3D 编辑器
        </h1>
      </div>

      <span class="hidden sm:inline-block w-[1px] h-4 bg-[var(--ide-border)] mx-0.5 shrink-0" aria-hidden="true" />

      <div class="flex items-center gap-1 shrink-0" role="group" aria-label="隧道场景切换">
        <select
          class="h-[28px] px-2 rounded-[6px] border border-solid border-[var(--ide-border)] bg-[var(--ide-subbar)] text-[12px] text-[var(--ide-text)] font-500 outline-none cursor-pointer hover:border-atlas-accent/55 focus:border-atlas-accent"
          aria-label="选择内置隧道场景"
          title="切换内置隧道场景（青山隧道群 / 将军沟隧道）"
          :value="activePresetId"
          @change="onPresetChange"
        >
          <option
            v-for="preset in STUDIO_SCENE_PRESETS"
            :key="preset.id"
            :value="preset.id"
          >
            {{ preset.label }} · {{ preset.region }}
          </option>
          <option v-if="activePresetId === 'custom'" value="custom" disabled>
            自定义导入场景
          </option>
        </select>
      </div>

      <div class="hidden sm:flex items-center gap-0.5 shrink-0" role="group" aria-label="快捷操作">
        <button
          type="button"
          class="studio-tool-btn"
          aria-label="按当前隧道一键智能布设全套设施与设备"
          title="按当前隧道实际长度、洞筒与车道自动布设全套设施与机电设备"
          @click="emit('autoPopulate')"
        >
          <StudioIcon name="cpu" :size="13" />
          <span class="hidden md:inline">一键布设</span>
        </button>
        <button
          type="button"
          class="studio-tool-btn studio-tool-btn--danger"
          aria-label="重置为默认隧道场景"
          title="重置默认场景"
          @click="emit('resetDefault')"
        >
          <StudioIcon name="reset" :size="13" />
          <span class="hidden lg:inline">重置</span>
        </button>
      </div>
    </div>

    <!-- 中间：当前工程名与实时轴线指标 -->
    <div class="hidden lg:flex items-center gap-2 text-[12px] text-[var(--ide-text-secondary)] tabular min-w-0">
      <span
        class="font-600 text-[var(--ide-text)] truncate max-w-[180px]"
        :title="tunnelName || '未命名隧道'"
      >
        {{ tunnelName || '未命名隧道' }}
      </span>
      <span class="text-[var(--ide-border)]" aria-hidden="true">|</span>
      <span class="whitespace-nowrap">全长 {{ Math.round(alignment.horizontalLength) }} m</span>
      <span class="text-[var(--ide-text-muted)]" aria-hidden="true">·</span>
      <span class="whitespace-nowrap">方位 {{ alignment.headingDeg.toFixed(1) }}°</span>
      <span class="text-[var(--ide-text-muted)]" aria-hidden="true">·</span>
      <span class="whitespace-nowrap">纵坡 {{ alignment.gradePercent.toFixed(2) }}%</span>
      <span
        v-if="alignment.isCurved"
        class="inline-flex items-center px-1.5 py-0.5 rounded bg-atlas-ok/12 text-atlas-ok border border-solid border-atlas-ok/35 text-[11px] font-600 shrink-0 whitespace-nowrap"
        :title="`弯曲中线（${alignment.controlPointCount} 个中间控制点，方位 ${alignment.headingDeg}° → ${alignment.endHeadingDeg}°）`"
      >
        弯道 R{{ Number.isFinite(alignment.minCurveRadius) ? Math.round(alignment.minCurveRadius) : '∞' }}m
      </span>
      <span
        v-if="validationCount > 0"
        role="status"
        class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-atlas-danger/16 text-atlas-danger border border-solid border-atlas-danger/38 text-[11px] font-500 shrink-0"
      >
        <StudioIcon name="alert" :size="11" />
        {{ validationCount }} 项提醒
      </span>
    </div>

    <!-- 右侧：撤销重做 + 旧版视图 + 主按钮导出 + 右栏折叠 -->
    <div class="flex items-center gap-1.5 shrink-0">
      <div class="flex items-center gap-0.5 pr-1.5 border-0 border-r border-solid border-[var(--ide-border)]">
        <button
          type="button"
          class="studio-tool-btn px-1.5"
          :disabled="!canUndo"
          aria-label="撤销上一步操作"
          title="撤销 (Ctrl/⌘+Z)"
          @click="emit('undo')"
        >
          <StudioIcon name="undo" :size="14" />
        </button>
        <button
          type="button"
          class="studio-tool-btn px-1.5"
          :disabled="!canRedo"
          aria-label="重做上一步操作"
          title="重做 (Ctrl/⌘+Shift+Z)"
          @click="emit('redo')"
        >
          <StudioIcon name="redo" :size="14" />
        </button>
      </div>

      <button
        type="button"
        class="studio-tool-btn studio-tool-btn--outlined"
        aria-label="打开独立设备集控中心"
        title="新标签页打开独立设备集控台（支持实时联动）"
        @click="emit('openControl')"
      >
        <StudioIcon name="sliders" :size="13" />
        <span class="hidden sm:inline">集控台</span>
      </button>

      <button
        type="button"
        class="studio-tool-btn studio-tool-btn--preview"
        aria-label="预览整体实景效果（含地图与地形）"
        title="跳转到实景预览页查看整体配置效果（含地图与地形）"
        @click="emit('preview')"
      >
        <StudioIcon name="eye" :size="13" />
        <span class="hidden sm:inline">预览</span>
      </button>

      <button
        type="button"
        class="studio-tool-btn studio-tool-btn--outlined"
        aria-label="导入场景 JSON 配置"
        title="导入场景 JSON 配置"
        @click="triggerImport"
      >
        <StudioIcon name="upload" :size="13" />
        <span class="hidden sm:inline">导入配置</span>
      </button>

      <button
        type="button"
        class="studio-tool-btn studio-tool-btn--primary"
        aria-label="导出场景 JSON 配置"
        title="导出场景 JSON 配置"
        @click="emit('exportJson')"
      >
        <StudioIcon name="download" :size="13" />
        <span class="hidden sm:inline">导出配置</span>
      </button>

      <button
        type="button"
        class="studio-tool-btn px-1.5"
        :class="{ 'studio-tool-btn--active': rightOpen }"
        :aria-pressed="rightOpen"
        aria-label="切换右侧大纲与属性面板"
        title="切换右侧面板 (])"
        @click="emit('toggleRight')"
      >
        <StudioIcon name="panel-right" :size="15" />
      </button>
    </div>
  </header>
</template>
