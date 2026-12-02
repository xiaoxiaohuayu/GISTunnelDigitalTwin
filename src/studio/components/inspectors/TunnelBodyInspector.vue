<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { TunnelBodyConfig, TunnelBoreConfig } from '../../schema/tunnelSchema'
import StudioIcon from '../StudioIcon.vue'
import {
  computeAlignmentMetrics,
  computeEndPointFromVector,
  formatChainage,
  parseChainage,
  type TunnelAlignmentMetrics,
} from '../../geometry/alignmentMath'

const props = defineProps<{
  tunnel: TunnelBodyConfig
  alignment: TunnelAlignmentMetrics
  samplingTerrain?: boolean
}>()

const emit = defineEmits<{
  applyTunnel: [nextTunnel: TunnelBodyConfig]
  sampleTerrain: []
}>()

function cloneTunnel(src: TunnelBodyConfig): TunnelBodyConfig {
  return JSON.parse(JSON.stringify(src)) as TunnelBodyConfig
}

const draftTunnel = ref<TunnelBodyConfig>(cloneTunnel(props.tunnel))
const boreChainageInputs = ref<Record<string, string>>({})
const boreChainageErrors = ref<Record<string, string>>({})

function syncDraftFromProps(src: TunnelBodyConfig): void {
  draftTunnel.value = cloneTunnel(src)
  const nextInputs: Record<string, string> = {}
  for (const b of src.bores) {
    nextInputs[b.id] = formatChainage(b.startChainage)
  }
  boreChainageInputs.value = nextInputs
  boreChainageErrors.value = {}
}

watch(
  () => props.tunnel,
  next => {
    syncDraftFromProps(next)
  },
  { deep: true, immediate: true },
)

const draftAlignment = computed(() =>
  computeAlignmentMetrics(draftTunnel.value.startPoint, draftTunnel.value.endPoint),
)

const hasChainageErrors = computed(() => Object.keys(boreChainageErrors.value).length > 0)

const hasPendingChanges = computed(
  () => JSON.stringify(draftTunnel.value) !== JSON.stringify(props.tunnel),
)

function updateDraftBody(patch: Partial<TunnelBodyConfig>): void {
  draftTunnel.value = { ...draftTunnel.value, ...patch }
}

function updateDraftArch(patch: Partial<TunnelBodyConfig['portalArch']>): void {
  draftTunnel.value = {
    ...draftTunnel.value,
    portalArch: { ...draftTunnel.value.portalArch, ...patch },
  }
}

function updateDraftBore(boreId: string, patch: Partial<TunnelBoreConfig>): void {
  draftTunnel.value = {
    ...draftTunnel.value,
    bores: draftTunnel.value.bores.map(b => (b.id === boreId ? { ...b, ...patch } : b)),
  }
}

function updateDraftPoint(which: 'startPoint' | 'endPoint', patch: Partial<TunnelBodyConfig['startPoint']>): void {
  draftTunnel.value = {
    ...draftTunnel.value,
    [which]: { ...draftTunnel.value[which], ...patch },
  }
}

function applyDraftVector(next: { horizontalLength?: number; headingDeg?: number; gradePercent?: number }): void {
  const current = draftAlignment.value
  const nextEnd = computeEndPointFromVector(
    draftTunnel.value.startPoint,
    next.horizontalLength ?? current.horizontalLength,
    next.headingDeg ?? current.headingDeg,
    next.gradePercent ?? current.gradePercent,
  )
  updateDraftPoint('endPoint', nextEnd)
}

function commitBoreChainage(boreId: string): boolean {
  const raw = boreChainageInputs.value[boreId] ?? ''
  const parsed = parseChainage(raw)
  if (parsed === null || parsed < 0 || parsed > 500000) {
    boreChainageErrors.value = {
      ...boreChainageErrors.value,
      [boreId]: '格式无效，请输入如 K10+000 或米数 10000',
    }
    return false
  }
  const { [boreId]: _removed, ...restErrors } = boreChainageErrors.value
  boreChainageErrors.value = restErrors
  const rounded = Math.round(parsed * 10) / 10
  updateDraftBore(boreId, { startChainage: rounded })
  boreChainageInputs.value = { ...boreChainageInputs.value, [boreId]: formatChainage(rounded) }
  return true
}

function handleApply(): void {
  let allValid = true
  for (const bore of draftTunnel.value.bores) {
    if (!commitBoreChainage(bore.id)) {
      allValid = false
    }
  }
  if (!allValid || hasChainageErrors.value) return
  emit('applyTunnel', cloneTunnel(draftTunnel.value))
}

function handleResetDraft(): void {
  syncDraftFromProps(props.tunnel)
}

function asNum(value: unknown, cb: (num: number) => void): void {
  if (value !== null && value !== undefined && Number.isFinite(Number(value))) {
    cb(Number(value))
  }
}
</script>

<template>
  <div class="space-y-4 pb-2">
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
          :model-value="draftTunnel.name"
          placeholder="例如：青山隧道"
          @update:model-value="(value: unknown) => updateDraftBody({ name: String(value ?? '') })"
        />
      </div>
      <div class="space-y-1">
        <label class="text-[12px] text-twin-muted block">工程编号</label>
        <el-input
          size="small"
          :model-value="draftTunnel.code"
          placeholder="例如：G42-QS-01"
          @update:model-value="(value: unknown) => updateDraftBody({ code: String(value ?? '') })"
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
            :model-value="draftTunnel.portalArch.textColor"
            @update:model-value="(value: unknown) => value && updateDraftArch({ textColor: String(value) })"
          />
        </div>
      </div>

      <div
        v-for="bore in draftTunnel.bores"
        :key="bore.id"
        class="p-2.5 rounded-[8px] bg-white/4 border border-solid border-white/10 space-y-2"
      >
        <div class="text-[12px] font-600 text-twin-accent">{{ bore.name }}</div>
        <div class="space-y-1">
          <label class="text-[11px] text-twin-muted block">起点洞口文字（留空跟随主名称）</label>
          <el-input
            size="small"
            :model-value="bore.startPortalName ?? ''"
            :placeholder="draftTunnel.name || '青山隧道'"
            @update:model-value="(value: unknown) => updateDraftBore(bore.id, { startPortalName: String(value ?? '') })"
          />
        </div>
        <div class="space-y-1">
          <label class="text-[11px] text-twin-muted block">终点洞口文字（留空跟随主名称）</label>
          <el-input
            size="small"
            :model-value="bore.endPortalName ?? ''"
            :placeholder="draftTunnel.name || '青山隧道'"
            @update:model-value="(value: unknown) => updateDraftBore(bore.id, { endPortalName: String(value ?? '') })"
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
              :model-value="formatChainage(bore.startChainage + draftAlignment.horizontalLength)"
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
            :model-value="draftTunnel.startPoint.longitude"
            @update:model-value="(value: unknown) => asNum(value, longitude => updateDraftPoint('startPoint', { longitude }))"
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
            :model-value="draftTunnel.startPoint.latitude"
            @update:model-value="(value: unknown) => asNum(value, latitude => updateDraftPoint('startPoint', { latitude }))"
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
          :model-value="draftTunnel.startPoint.elevation"
          @update:model-value="(value: unknown) => asNum(value, elevation => updateDraftPoint('startPoint', { elevation }))"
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
            :model-value="draftTunnel.endPoint.longitude"
            @update:model-value="(value: unknown) => asNum(value, longitude => updateDraftPoint('endPoint', { longitude }))"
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
            :model-value="draftTunnel.endPoint.latitude"
            @update:model-value="(value: unknown) => asNum(value, latitude => updateDraftPoint('endPoint', { latitude }))"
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
          :model-value="draftTunnel.endPoint.elevation"
          @update:model-value="(value: unknown) => asNum(value, elevation => updateDraftPoint('endPoint', { elevation }))"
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
            :model-value="draftAlignment.horizontalLength"
            @update:model-value="(value: unknown) => asNum(value, horizontalLength => applyDraftVector({ horizontalLength }))"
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
            :model-value="draftAlignment.headingDeg"
            @update:model-value="(value: unknown) => asNum(value, headingDeg => applyDraftVector({ headingDeg }))"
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
            :model-value="draftAlignment.gradePercent"
            @update:model-value="(value: unknown) => asNum(value, gradePercent => applyDraftVector({ gradePercent }))"
          />
        </div>
      </div>
      <div class="text-[11px] text-twin-sub tabular">
        空间斜距：{{ draftAlignment.slopeLength }} m · 高差：{{ draftAlignment.elevationDelta }} m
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
            :model-value="draftTunnel.startApproachLength ?? 240"
            @update:model-value="(value: unknown) => asNum(value, startApproachLength => updateDraftBody({ startApproachLength }))"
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
            :model-value="draftTunnel.endApproachLength ?? 240"
            @update:model-value="(value: unknown) => asNum(value, endApproachLength => updateDraftBody({ endApproachLength }))"
          />
        </div>
      </div>
    </section>

    <!-- 底部吸底操作栏：避免逐字修改频繁重建 3D 场景 -->
    <div
      class="sticky bottom-0 z-10 p-2.5 rounded-[10px] bg-[#101726]/96 backdrop-blur-md border border-solid shadow-xl space-y-2"
      :class="hasPendingChanges ? 'border-[#4ea8ff]/55' : 'border-white/10'"
    >
      <div v-if="hasPendingChanges" class="flex items-center gap-1.5 text-[11px] text-[#fbd49d]">
        <span class="w-1.5 h-1.5 rounded-full bg-[#f0b15b] shrink-0" />
        <span>配置已修改，点击「应用」后更新 3D 场景</span>
      </div>
      <div class="flex items-center gap-2">
        <el-button
          size="small"
          type="primary"
          class="flex-1"
          :disabled="!hasPendingChanges || hasChainageErrors"
          @click="handleApply"
        >
          应用配置
        </el-button>
        <el-button
          size="small"
          :disabled="!hasPendingChanges"
          @click="handleResetDraft"
        >
          还原
        </el-button>
      </div>
    </div>
  </div>
</template>
