<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { BoreDirection, TunnelBoreConfig } from '../../schema/tunnelSchema'
import { formatChainage, getBoreRoadWidth, parseChainage } from '../../geometry/alignmentMath'
import StudioIcon from '../StudioIcon.vue'

const props = defineProps<{
  bore: TunnelBoreConfig
  tunnelName: string
  canDelete: boolean
  tunnelLength: number
}>()

const emit = defineEmits<{
  update: [patch: Partial<TunnelBoreConfig>]
  swapDirections: []
  remove: []
}>()

const roadWidth = computed(() => getBoreRoadWidth(props.bore))
const endChainageLabel = computed(() => formatChainage(props.bore.startChainage + props.tunnelLength))

// 起始桩号标准格式输入（支持 K10+000 / K372+400 / ZK10+050 或纯米数 10000）
const startChainageInput = ref('')
const startChainageError = ref('')

watch(
  () => props.bore.startChainage,
  val => {
    startChainageInput.value = formatChainage(val)
    startChainageError.value = ''
  },
  { immediate: true },
)

function commitStartChainage(): void {
  const parsed = parseChainage(startChainageInput.value)
  if (parsed === null || parsed < 0 || parsed > 500000) {
    startChainageError.value = '格式无效，请输入如 K10+000、K372+400 或米数 10000'
    return
  }
  startChainageError.value = ''
  const rounded = Math.round(parsed * 10) / 10
  emit('update', { startChainage: rounded })
  startChainageInput.value = formatChainage(rounded)
}

function asNum(value: unknown, cb: (num: number) => void): void {
  if (value !== null && value !== undefined && Number.isFinite(Number(value))) {
    cb(Number(value))
  }
}
</script>

<template>
  <div class="space-y-4">
    <section class="twin-card p-3 space-y-3">
      <div class="flex items-center justify-between">
        <div class="studio-section-head studio-section-head--inline">
          <StudioIcon name="bore" :size="13" />
          <h3 class="twin-section-title">洞筒与上下行配置</h3>
        </div>
        <el-switch
          size="small"
          :model-value="bore.visible"
          active-text="显示"
          @update:model-value="(value: unknown) => emit('update', { visible: Boolean(value) })"
        />
      </div>

      <div class="space-y-1">
        <label class="text-[12px] text-twin-muted block">洞筒名称</label>
        <el-input
          size="small"
          :model-value="bore.name"
          @update:model-value="(value: unknown) => emit('update', { name: String(value ?? '') })"
        />
      </div>

      <div class="grid grid-cols-2 gap-2">
        <div class="space-y-1">
          <label class="text-[11px] text-twin-muted block">起点洞口文字</label>
          <el-input
            size="small"
            :model-value="bore.startPortalName ?? ''"
            :placeholder="tunnelName || '跟随主名称'"
            @update:model-value="(value: unknown) => emit('update', { startPortalName: String(value ?? '') })"
          />
        </div>
        <div class="space-y-1">
          <label class="text-[11px] text-twin-muted block">终点洞口文字</label>
          <el-input
            size="small"
            :model-value="bore.endPortalName ?? ''"
            :placeholder="tunnelName || '跟随主名称'"
            @update:model-value="(value: unknown) => emit('update', { endPortalName: String(value ?? '') })"
          />
        </div>
      </div>

      <div class="space-y-1.5">
        <div class="flex items-center justify-between">
          <label class="text-[12px] text-twin-muted">上下行方向</label>
          <el-button size="small" link type="primary" @click="emit('swapDirections')">
            一键互换双洞上下行
          </el-button>
        </div>
        <el-radio-group
          size="small"
          class="w-full"
          :model-value="bore.direction"
          @update:model-value="(value: unknown) => emit('update', { direction: value as BoreDirection })"
        >
          <el-radio-button value="upbound" title="上行（起点→终点）">上行 →</el-radio-button>
          <el-radio-button value="downbound" title="下行（终点→起点）">← 下行</el-radio-button>
          <el-radio-button value="bidirectional" title="双向通行">双向 ↔</el-radio-button>
        </el-radio-group>
      </div>
    </section>

    <section class="twin-card p-3 space-y-3">
      <div class="studio-section-head">
        <StudioIcon name="ruler" :size="13" />
        <h3 class="twin-section-title">隧道车道与断面定位</h3>
      </div>

      <div class="grid grid-cols-2 gap-2">
        <div class="space-y-1">
          <label class="text-[12px] text-twin-muted block">隧道内车道数</label>
          <el-input-number
            size="small"
            class="w-full"
            :min="1"
            :max="6"
            :step="1"
            :model-value="bore.laneCount"
            @update:model-value="(value: unknown) => asNum(value, laneCount => emit('update', { laneCount }))"
          />
        </div>
        <div class="space-y-1">
          <label class="text-[12px] text-twin-muted block">单车道宽 (m)</label>
          <el-input-number
            size="small"
            class="w-full"
            :min="2.5"
            :max="4.5"
            :step="0.25"
            :precision="2"
            :model-value="bore.laneWidth"
            @update:model-value="(value: unknown) => asNum(value, laneWidth => emit('update', { laneWidth }))"
          />
        </div>
      </div>

      <div class="grid grid-cols-2 gap-2">
        <div class="space-y-1">
          <label class="text-[12px] text-twin-muted block">横向偏移 (m)</label>
          <el-input-number
            size="small"
            class="w-full"
            :min="-120"
            :max="120"
            :step="1"
            :model-value="bore.lateralOffset"
            @update:model-value="(value: unknown) => asNum(value, lateralOffset => emit('update', { lateralOffset }))"
          />
        </div>
        <div class="space-y-1">
          <label class="text-[12px] text-twin-muted block">起始桩号（如 K10+000）</label>
          <el-input
            size="small"
            v-model="startChainageInput"
            placeholder="K10+000 或 10000"
            @blur="commitStartChainage"
            @keyup.enter="commitStartChainage"
          />
        </div>
      </div>
      <div v-if="startChainageError" class="text-[11px] text-atlas-danger">{{ startChainageError }}</div>

      <div class="px-2.5 py-2 rounded bg-white/4 text-[12px] text-twin-muted space-y-1 tabular">
        <div>路面净宽：{{ roadWidth }} m（{{ bore.laneCount }} × {{ bore.laneWidth }} m）</div>
        <div>桩号区间：{{ formatChainage(bore.startChainage) }} ～ {{ endChainageLabel }}</div>
      </div>
    </section>

    <div v-if="canDelete" class="pt-3 mt-3 border-t border-solid border-atlas-danger/25">
      <div class="px-2.5 py-2 mb-2 rounded-lg bg-atlas-danger/12/50 border border-solid border-atlas-danger/30 text-[11px] text-atlas-danger flex items-start gap-2">
        <span class="text-atlas-danger mt-0.5 shrink-0">⚠️</span>
        <span>删除洞筒后，该洞筒下的所有设备和设施也会被移除</span>
      </div>
      <el-button size="small" type="danger" plain class="w-full" @click="emit('remove')">
        <span class="flex items-center justify-center gap-1.5">
          <span>🗑️</span>
          <span>删除当前洞筒</span>
        </span>
      </el-button>
    </div>
  </div>
</template>
