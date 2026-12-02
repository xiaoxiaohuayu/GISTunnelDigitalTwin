<script setup lang="ts">
import { ref, watch } from 'vue'
import type { TunnelBodyConfig, TunnelBoreConfig } from '../../schema/tunnelSchema'
import StudioIcon from '../StudioIcon.vue'
import { formatChainage, parseChainage, type TunnelAlignmentMetrics } from '../../geometry/alignmentMath'

const props = defineProps<{
  tunnel: TunnelBodyConfig
  alignment: TunnelAlignmentMetrics
  samplingTerrain?: boolean
}>()

const emit = defineEmits<{
  updateBody: [patch: Partial<TunnelBodyConfig>]
  updateArch: [patch: Partial<TunnelBodyConfig['portalArch']>]
  updateBore: [boreId: string, patch: Partial<TunnelBoreConfig>]
  updatePoint: [which: 'startPoint' | 'endPoint', patch: Partial<TunnelBodyConfig['startPoint']>]
  applyVector: [next: { horizontalLength?: number; headingDeg?: number; gradePercent?: number }]
  sampleTerrain: []
}>()

// 各洞筒起始桩号标准格式输入框缓存（支持 K10+000 / K372+400 / 10000）
const boreChainageInputs = ref<Record<string, string>>({})
const boreChainageErrors = ref<Record<string, string>>({})

watch(
  () => props.tunnel.bores.map(b => `${b.id}:${b.startChainage}`).join('|'),
  () => {
    const next: Record<string, string> = {}
    for (const b of props.tunnel.bores) {
      next[b.id] = formatChainage(b.startChainage)
    }
    boreChainageInputs.value = next
    boreChainageErrors.value = {}
  },
  { immediate: true },
)

function commitBoreChainage(boreId: string): void {
  const raw = boreChainageInputs.value[boreId] ?? ''
  const parsed = parseChainage(raw)
  if (parsed === null || parsed < 0 || parsed > 500000) {
    boreChainageErrors.value = {
      ...boreChainageErrors.value,
      [boreId]: '格式无效，请输入如 K10+000 或米数 10000',
    }
    return
  }
  const { [boreId]: _removed, ...restErrors } = boreChainageErrors.value
  boreChainageErrors.value = restErrors
  const rounded = Math.round(parsed * 10) / 10
  emit('updateBore', boreId, { startChainage: rounded })
  boreChainageInputs.value = { ...boreChainageInputs.value, [boreId]: formatChainage(rounded) }
}

function asNum(value: unknown, cb: (num: number) => void): void {
  if (value !== null && value !== undefined && Number.isFinite(Number(value))) {
    cb(Number(value))
  }
}
</script>

<template>
  <div class="space-y-4">
    <!-- 隧道名称与编号 -->
    <section class="twin-card p-3 space-y-2.5">
      <div class="studio-section-head">
        <StudioIcon name="info" :size="13" />
        <h3 class="twin-section-title">隧道基础信息</h3>
      </div>
      <div class="space-y-1">
        <label class="text-[12px] text-twin-muted block">隧道主名称（各洞口默认题字）</label>
        <el-input
          size="small"
          :model-value="tunnel.name"
          placeholder="例如：青山隧道"
          @update:model-value="(value: unknown) => emit('updateBody', { name: String(value ?? '') })"
        />
      </div>
      <div class="space-y-1">
        <label class="text-[12px] text-twin-muted block">工程编号</label>
        <el-input
          size="small"
          :model-value="tunnel.code"
          placeholder="例如：G42-QS-01"
          @update:model-value="(value: unknown) => emit('updateBody', { code: String(value ?? '') })"
        />
      </div>
    </section>

    <!-- 各洞口门头独立题字 -->
    <section class="twin-card p-3 space-y-3">
      <div class="flex items-center justify-between">
        <div class="studio-section-head studio-section-head--inline">
          <StudioIcon name="portal-sign" :size="13" />
          <h3 class="twin-section-title">各洞口门头题字</h3>
        </div>
        <div class="flex items-center gap-1.5">
          <span class="text-[11px] text-twin-muted">字色</span>
          <el-color-picker
            size="small"
            :model-value="tunnel.portalArch.textColor"
            @update:model-value="(value: unknown) => value && emit('updateArch', { textColor: String(value) })"
          />
        </div>
      </div>

      <div
        v-for="bore in tunnel.bores"
        :key="bore.id"
        class="p-2.5 rounded-[8px] bg-white/4 border border-solid border-white/10 space-y-2"
      >
        <div class="text-[12px] font-600 text-twin-accent">{{ bore.name }}</div>
        <div class="space-y-1">
          <label class="text-[11px] text-twin-muted block">起点洞口文字（留空跟随主名称）</label>
          <el-input
            size="small"
            :model-value="bore.startPortalName ?? ''"
            :placeholder="tunnel.name || '青山隧道'"
            @update:model-value="(value: unknown) => emit('updateBore', bore.id, { startPortalName: String(value ?? '') })"
          />
        </div>
        <div class="space-y-1">
          <label class="text-[11px] text-twin-muted block">终点洞口文字（留空跟随主名称）</label>
          <el-input
            size="small"
            :model-value="bore.endPortalName ?? ''"
            :placeholder="tunnel.name || '青山隧道'"
            @update:model-value="(value: unknown) => emit('updateBore', bore.id, { endPortalName: String(value ?? '') })"
          />
        </div>
        <div class="grid grid-cols-2 gap-2 pt-0.5">
          <div class="space-y-1">
            <label class="text-[11px] text-twin-muted block">起始桩号（如 K10+000）</label>
            <el-input
              size="small"
              v-model="boreChainageInputs[bore.id]"
              placeholder="K10+000 或 10000"
              @blur="commitBoreChainage(bore.id)"
              @keyup.enter="commitBoreChainage(bore.id)"
            />
          </div>
          <div class="space-y-1">
            <label class="text-[11px] text-twin-muted block">结束桩号（自动）</label>
            <el-input
              size="small"
              :model-value="formatChainage(bore.startChainage + alignment.horizontalLength)"
              disabled
            />
          </div>
        </div>
        <div v-if="boreChainageErrors[bore.id]" class="text-[11px] text-[#ff8f80]">
          {{ boreChainageErrors[bore.id] }}
        </div>
      </div>
    </section>

    <!-- 起止经纬度与高程 -->
    <section class="twin-card p-3 space-y-2.5">
      <div class="flex items-center justify-between gap-2">
        <div class="studio-section-head studio-section-head--inline">
          <StudioIcon name="globe" :size="13" />
          <h3 class="twin-section-title">隧道起止经纬度</h3>
        </div>
        <button
          type="button"
          class="px-2 py-1 rounded-[6px] border border-solid border-[#4ea8ff]/45 bg-[#2b74ff]/16 hover:bg-[#2b74ff]/28 text-[#8ec0ff] text-[11px] font-600 cursor-pointer transition disabled:opacity-50 disabled:cursor-not-allowed"
          :disabled="samplingTerrain"
          title="采样当前起终点经纬度的实景地形高程并自动回填"
          @click="emit('sampleTerrain')"
        >
          {{ samplingTerrain ? '采样中…' : '对齐地形高程' }}
        </button>
      </div>

      <div class="text-[11px] font-600 text-twin-accent">开始坐标（起点洞口）</div>
      <div class="grid grid-cols-2 gap-2">
        <div class="space-y-1">
          <label class="text-[11px] text-twin-muted block">经度 (°)</label>
          <el-input-number
            size="small"
            class="w-full"
            :precision="6"
            :step="0.0005"
            :min="-180"
            :max="180"
            :controls="false"
            :model-value="tunnel.startPoint.longitude"
            @update:model-value="(value: unknown) => asNum(value, longitude => emit('updatePoint', 'startPoint', { longitude }))"
          />
        </div>
        <div class="space-y-1">
          <label class="text-[11px] text-twin-muted block">纬度 (°)</label>
          <el-input-number
            size="small"
            class="w-full"
            :precision="6"
            :step="0.0005"
            :min="-85"
            :max="85"
            :controls="false"
            :model-value="tunnel.startPoint.latitude"
            @update:model-value="(value: unknown) => asNum(value, latitude => emit('updatePoint', 'startPoint', { latitude }))"
          />
        </div>
      </div>
      <div class="space-y-1">
        <label class="text-[11px] text-twin-muted block">起点高程 (m)</label>
        <el-input-number
          size="small"
          class="w-full"
          :precision="2"
          :step="1"
          :min="-500"
          :max="8000"
          :model-value="tunnel.startPoint.elevation"
          @update:model-value="(value: unknown) => asNum(value, elevation => emit('updatePoint', 'startPoint', { elevation }))"
        />
      </div>

      <div class="text-[11px] font-600 text-twin-accent pt-1">结束坐标（终点洞口）</div>
      <div class="grid grid-cols-2 gap-2">
        <div class="space-y-1">
          <label class="text-[11px] text-twin-muted block">经度 (°)</label>
          <el-input-number
            size="small"
            class="w-full"
            :precision="6"
            :step="0.0005"
            :min="-180"
            :max="180"
            :controls="false"
            :model-value="tunnel.endPoint.longitude"
            @update:model-value="(value: unknown) => asNum(value, longitude => emit('updatePoint', 'endPoint', { longitude }))"
          />
        </div>
        <div class="space-y-1">
          <label class="text-[11px] text-twin-muted block">纬度 (°)</label>
          <el-input-number
            size="small"
            class="w-full"
            :precision="6"
            :step="0.0005"
            :min="-85"
            :max="85"
            :controls="false"
            :model-value="tunnel.endPoint.latitude"
            @update:model-value="(value: unknown) => asNum(value, latitude => emit('updatePoint', 'endPoint', { latitude }))"
          />
        </div>
      </div>
      <div class="space-y-1">
        <label class="text-[11px] text-twin-muted block">终点高程 (m)</label>
        <el-input-number
          size="small"
          class="w-full"
          :precision="2"
          :step="1"
          :min="-500"
          :max="8000"
          :model-value="tunnel.endPoint.elevation"
          @update:model-value="(value: unknown) => asNum(value, elevation => emit('updatePoint', 'endPoint', { elevation }))"
        />
      </div>
    </section>

    <!-- 快捷轴线反算 -->
    <section class="twin-card p-3 space-y-2.5">
      <div class="studio-section-head">
        <StudioIcon name="ruler" :size="13" />
        <h3 class="twin-section-title">轴线几何解算（双向联动）</h3>
      </div>
      <div class="grid grid-cols-3 gap-2">
        <div class="space-y-1">
          <label class="text-[11px] text-twin-muted block">水平全长 (m)</label>
          <el-input-number
            size="small"
            class="w-full"
            :min="50"
            :max="20000"
            :step="20"
            :controls="false"
            :model-value="alignment.horizontalLength"
            @update:model-value="(value: unknown) => asNum(value, horizontalLength => emit('applyVector', { horizontalLength }))"
          />
        </div>
        <div class="space-y-1">
          <label class="text-[11px] text-twin-muted block">方位角 (°)</label>
          <el-input-number
            size="small"
            class="w-full"
            :min="0"
            :max="360"
            :step="1"
            :controls="false"
            :model-value="alignment.headingDeg"
            @update:model-value="(value: unknown) => asNum(value, headingDeg => emit('applyVector', { headingDeg }))"
          />
        </div>
        <div class="space-y-1">
          <label class="text-[11px] text-twin-muted block">纵坡 (%)</label>
          <el-input-number
            size="small"
            class="w-full"
            :min="-10"
            :max="10"
            :step="0.2"
            :precision="2"
            :controls="false"
            :model-value="alignment.gradePercent"
            @update:model-value="(value: unknown) => asNum(value, gradePercent => emit('applyVector', { gradePercent }))"
          />
        </div>
      </div>
      <div class="text-[11px] text-twin-sub tabular">
        空间斜距：{{ alignment.slopeLength }} m · 高差：{{ alignment.elevationDelta }} m
      </div>

      <div class="pt-2 border-t border-solid border-white/10 grid grid-cols-2 gap-2">
        <div class="space-y-1">
          <label class="text-[11px] text-twin-muted block">起点引道长度 (m)</label>
          <el-input-number
            size="small"
            class="w-full"
            :min="60"
            :max="1000"
            :step="20"
            :model-value="tunnel.startApproachLength ?? 240"
            @update:model-value="(value: unknown) => asNum(value, startApproachLength => emit('updateBody', { startApproachLength }))"
          />
        </div>
        <div class="space-y-1">
          <label class="text-[11px] text-twin-muted block">终点引道长度 (m)</label>
          <el-input-number
            size="small"
            class="w-full"
            :min="60"
            :max="1000"
            :step="20"
            :model-value="tunnel.endApproachLength ?? 240"
            @update:model-value="(value: unknown) => asNum(value, endApproachLength => emit('updateBody', { endApproachLength }))"
          />
        </div>
      </div>
    </section>
  </div>
</template>
