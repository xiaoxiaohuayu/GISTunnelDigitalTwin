<script setup lang="ts">
import { computed } from 'vue'
import type { TunnelBoreConfig } from '../../schema/tunnelSchema'
import type { TunnelDeviceItem } from '../../devices/deviceSchema'
import { DEVICE_CATALOG } from '../../devices/deviceCatalog'
import StudioIcon from '../StudioIcon.vue'

const props = defineProps<{
  devices: TunnelDeviceItem[]
  bores: TunnelBoreConfig[]
}>()

const emit = defineEmits<{
  updateBatch: [patch: Partial<TunnelDeviceItem>]
  mirrorBatch: []
  removeBatch: []
  narrowSelection: [ids: string[]]
  clearSelection: []
}>()

function commonValue<T>(getter: (d: TunnelDeviceItem) => T): T | undefined {
  if (props.devices.length === 0) return undefined
  const first = getter(props.devices[0]!)
  return props.devices.every(d => getter(d) === first) ? first : undefined
}

const commonBoreId = computed(() => commonValue(d => d.boreId) ?? '')
const commonLateral = computed(() => commonValue(d => Math.round(d.lateralOffset * 100) / 100))
const commonHeight = computed(() => commonValue(d => Math.round(d.heightOffset * 100) / 100))
const commonHeading = computed(() => commonValue(d => Math.round((d.heading ?? 0) * 10) / 10))
const commonPitch = computed(() => commonValue(d => Math.round((d.pitch ?? 0) * 10) / 10))
const commonRoll = computed(() => commonValue(d => Math.round((d.roll ?? 0) * 10) / 10))
const commonScale = computed(() => commonValue(d => Math.round((d.scale || 1) * 10) / 10))

const kindSummary = computed(() => {
  const counts = new Map<string, number>()
  for (const d of props.devices) {
    const label = DEVICE_CATALOG[d.kind]?.shortLabel ?? d.kind
    counts.set(label, (counts.get(label) ?? 0) + 1)
  }
  return Array.from(counts.entries())
    .map(([label, n]) => `${label}×${n}`)
    .join(' · ')
})

const leftCount = computed(() => props.devices.filter(d => d.lateralOffset < -0.1).length)
const rightCount = computed(() => props.devices.filter(d => d.lateralOffset > 0.1).length)

/** 数值变更时立即同步到全部选中设备，实时刷新 3D 场景 */
function applyNum(
  val: unknown,
  key: 'lateralOffset' | 'heightOffset' | 'heading' | 'pitch' | 'roll' | 'scale',
): void {
  if (val === null || val === undefined || val === '') return
  const num = Number(val)
  if (!Number.isFinite(num)) return
  emit('updateBatch', { [key]: num })
}
</script>

<template>
  <div class="space-y-4">
    <!-- 1. 批量选中概览 -->
    <section class="twin-card p-3 space-y-2.5">
      <div class="flex items-center justify-between gap-2">
        <div class="flex items-center gap-2 min-w-0">
          <StudioIcon name="layers" :size="14" class="text-atlas-accent shrink-0" />
          <h3 class="twin-section-title m-0 truncate">已选中 {{ devices.length }} 台设备</h3>
        </div>
        <button
          type="button"
          class="px-2 py-0.5 rounded bg-white/6 hover:bg-white/12 border border-solid border-white/12 text-[11px] text-twin-muted cursor-pointer shrink-0"
          @click="emit('clearSelection')"
        >
          退出多选
        </button>
      </div>

      <p class="m-0 text-[11px] text-twin-sub leading-relaxed">
        {{ kindSummary }}
      </p>

      <div v-if="leftCount > 0 && rightCount > 0" class="flex items-center gap-1.5 pt-0.5">
        <span class="text-[11px] text-twin-muted shrink-0">仅保留：</span>
        <button
          type="button"
          class="px-2 py-0.5 rounded bg-white/5 hover:bg-white/12 border border-solid border-white/10 text-[11px] text-twin-ink cursor-pointer"
          @click="emit('narrowSelection', devices.filter(d => d.lateralOffset < -0.1).map(d => d.id))"
        >
          左侧 ({{ leftCount }})
        </button>
        <button
          type="button"
          class="px-2 py-0.5 rounded bg-white/5 hover:bg-white/12 border border-solid border-white/10 text-[11px] text-twin-ink cursor-pointer"
          @click="emit('narrowSelection', devices.filter(d => d.lateralOffset > 0.1).map(d => d.id))"
        >
          右侧 ({{ rightCount }})
        </button>
      </div>
    </section>

    <!-- 2. 批量修改空间位置与姿态（修改即实时生效） -->
    <section class="twin-card p-3 space-y-2.5">
      <div class="studio-section-head">
        <StudioIcon name="map-pin" :size="13" />
        <h3 class="twin-section-title">批量调整位置与姿态</h3>
      </div>

      <div class="space-y-1">
        <label class="text-[11px] text-twin-muted block">所属洞筒（选择即全部迁移）</label>
        <el-select
          size="small"
          class="w-full"
          :model-value="commonBoreId"
          placeholder="多个洞筒（点击统一迁移）"
          @update:model-value="(v: unknown) => v && emit('updateBatch', { boreId: String(v) })"
        >
          <el-option v-for="b in bores" :key="b.id" :label="b.name" :value="b.id" />
        </el-select>
      </div>

      <div class="grid grid-cols-2 gap-2">
        <div class="space-y-1">
          <label class="text-[11px] text-twin-muted block">Y 横向位置 (m)</label>
          <el-input-number
            size="small"
            class="w-full"
            :step="0.2"
            :precision="2"
            :model-value="commonLateral"
            :placeholder="commonLateral === undefined ? '混合' : ''"
            @update:model-value="(v: unknown) => applyNum(v, 'lateralOffset')"
          />
        </div>

        <div class="space-y-1">
          <label class="text-[11px] text-twin-muted block">Z 安装高度 (m)</label>
          <el-input-number
            size="small"
            class="w-full"
            :step="0.2"
            :precision="2"
            :model-value="commonHeight"
            :placeholder="commonHeight === undefined ? '混合' : ''"
            @update:model-value="(v: unknown) => applyNum(v, 'heightOffset')"
          />
        </div>
      </div>

      <div class="grid grid-cols-3 gap-2">
        <div class="space-y-1">
          <label class="text-[11px] text-twin-muted block">水平朝向 (°)</label>
          <el-input-number
            size="small"
            class="w-full"
            :controls="false"
            :min="-180"
            :max="360"
            :step="15"
            :model-value="commonHeading"
            :placeholder="commonHeading === undefined ? '混合' : ''"
            @update:model-value="(v: unknown) => applyNum(v, 'heading')"
          />
        </div>
        <div class="space-y-1">
          <label class="text-[11px] text-twin-muted block">俯仰 Pitch (°)</label>
          <el-input-number
            size="small"
            class="w-full"
            :controls="false"
            :min="-180"
            :max="180"
            :step="5"
            :model-value="commonPitch"
            :placeholder="commonPitch === undefined ? '混合' : ''"
            @update:model-value="(v: unknown) => applyNum(v, 'pitch')"
          />
        </div>
        <div class="space-y-1">
          <label class="text-[11px] text-twin-muted block">横滚 Roll (°)</label>
          <el-input-number
            size="small"
            class="w-full"
            :controls="false"
            :min="-180"
            :max="180"
            :step="5"
            :model-value="commonRoll"
            :placeholder="commonRoll === undefined ? '混合' : ''"
            @update:model-value="(v: unknown) => applyNum(v, 'roll')"
          />
        </div>
      </div>

      <div class="grid grid-cols-2 gap-2 items-end">
        <div class="space-y-1">
          <label class="text-[11px] text-twin-muted block">模型缩放</label>
          <el-input-number
            size="small"
            class="w-full"
            :min="0.2"
            :max="5"
            :step="0.1"
            :precision="1"
            :model-value="commonScale"
            :placeholder="commonScale === undefined ? '混合' : ''"
            @update:model-value="(v: unknown) => applyNum(v, 'scale')"
          />
        </div>
        <el-button
          size="small"
          plain
          class="w-full"
          @click="emit('updateBatch', { heading: 0, pitch: 0, roll: 0 })"
        >
          复位三轴角度
        </el-button>
      </div>

      <div class="pt-1 border-t border-solid border-white/8 space-y-1.5">
        <el-button size="small" plain class="w-full" @click="emit('mirrorBatch')">
          <span class="flex items-center justify-center gap-1.5">
            <StudioIcon name="swap" :size="13" />
            <span>左右镜像翻转（Y 取反 + 朝向 +180°）</span>
          </span>
        </el-button>

        <div class="grid grid-cols-2 gap-1.5">
          <el-button size="small" plain @click="emit('updateBatch', { visible: true })">全部显示</el-button>
          <el-button size="small" plain @click="emit('updateBatch', { visible: false })">全部隐藏</el-button>
        </div>
      </div>
    </section>

    <!-- 3. 批量删除 -->
    <div class="pt-2 border-t border-solid border-atlas-danger/25">
      <el-button size="small" type="danger" plain class="w-full" @click="emit('removeBatch')">
        <span class="flex items-center justify-center gap-1.5">
          <StudioIcon name="trash" :size="13" />
          <span>批量删除所选 {{ devices.length }} 台设备</span>
        </span>
      </el-button>
    </div>
  </div>
</template>
