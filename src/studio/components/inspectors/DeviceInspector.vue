<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { TunnelBoreConfig } from '../../schema/tunnelSchema'
import type { DeviceRuntimeParams, TunnelDeviceItem } from '../../devices/deviceSchema'
import { DEVICE_CATALOG, hasDeviceInspectorControls } from '../../devices/deviceCatalog'
import { formatChainage, parseChainage } from '../../geometry/alignmentMath'
import DeviceControlPanel from '../DeviceControlPanel.vue'
import StudioIcon from '../StudioIcon.vue'
import { deviceIconName } from '../studioIcons'

const props = defineProps<{
  device: TunnelDeviceItem
  bores: TunnelBoreConfig[]
  tunnelLength: number
  allDevices: TunnelDeviceItem[]
}>()

const emit = defineEmits<{
  update: [patch: Partial<TunnelDeviceItem>]
  focus: []
  duplicate: []
  remove: []
  fillLaneRow: []
  batchAdd: [
    options: {
      boreId: string
      startStation: number
      endStation: number
      spacing: number
    },
  ]
}>()

const spec = computed(() => DEVICE_CATALOG[props.device.kind])
const showControlSection = computed(() => hasDeviceInspectorControls(props.device.kind))

const activeBore = computed(
  () => props.bores.find(b => b.id === props.device.boreId) ?? props.bores[0],
)
const boreStartChainage = computed(() => activeBore.value?.startChainage ?? 10000)
const boreRangeHint = computed(
  () =>
    `${formatChainage(boreStartChainage.value)} ～ ${formatChainage(boreStartChainage.value + props.tunnelLength)}`,
)

// 单设备桩号输入（与 station 双向同步，支持 K10+120 / 10+120 / 10120）
const chainageInput = ref('')
const chainageError = ref('')

watch(
  () => [props.device.station, boreStartChainage.value] as const,
  ([station, start]) => {
    chainageInput.value = formatChainage(start + station)
    chainageError.value = ''
  },
  { immediate: true },
)

function commitChainageInput(): void {
  const parsed = parseChainage(chainageInput.value)
  if (parsed === null) {
    chainageError.value = '格式无效，请输入如 K10+120 或米数 10120'
    return
  }
  chainageError.value = ''
  const nextStation = Math.round((parsed - boreStartChainage.value) * 10) / 10
  emit('update', { station: nextStation })
  chainageInput.value = formatChainage(parsed)
}

// 批量按起止桩号等间距布设
const batchStartChainage = ref(formatChainage(boreStartChainage.value + 20))
const batchEndChainage = ref(
  formatChainage(boreStartChainage.value + Math.max(100, Math.round(props.tunnelLength - 20))),
)
const batchSpacing = ref(props.device.kind === 'basic_light' ? 10 : 100)
const batchError = ref('')

watch(
  () => [props.device.id, props.device.kind, boreStartChainage.value] as const,
  ([, kind, start]) => {
    batchStartChainage.value = formatChainage(start + 20)
    batchEndChainage.value = formatChainage(start + Math.max(100, Math.round(props.tunnelLength - 20)))
    batchSpacing.value = kind === 'basic_light' ? 10 : kind === 'enhanced_light' ? 6 : 100
    batchError.value = ''
  },
)

function asNum(value: unknown, cb: (num: number) => void): void {
  if (value !== null && value !== undefined && Number.isFinite(Number(value))) {
    cb(Number(value))
  }
}

function updateParams(patch: Partial<DeviceRuntimeParams>): void {
  emit('update', {
    params: {
      ...(props.device.params ?? {}),
      ...patch,
    },
  })
}

function submitBatchAdd(): void {
  const fromMeters = parseChainage(batchStartChainage.value)
  const toMeters = parseChainage(batchEndChainage.value)
  if (fromMeters === null || toMeters === null) {
    batchError.value = '请输入有效的起止桩号（如 K10+020）'
    return
  }
  batchError.value = ''
  emit('batchAdd', {
    boreId: props.device.boreId,
    startStation: fromMeters - boreStartChainage.value,
    endStation: toMeters - boreStartChainage.value,
    spacing: batchSpacing.value,
  })
}
</script>

<template>
  <div class="space-y-4">
    <!-- 1. 设备基础信息 -->
    <section class="twin-card p-3 space-y-3">
      <div class="flex items-center justify-between gap-2">
        <div class="min-w-0 flex-1">
          <div class="flex items-center gap-2 mb-1">
            <StudioIcon :name="deviceIconName(device.kind)" :size="14" class="text-atlas-accent" />
            <h3 class="twin-section-title m-0">{{ spec?.label }}</h3>
            <span
              class="studio-device-type-badge"
              :class="`studio-device-type-badge--${spec?.category}`"
            >
              {{ spec?.category === 'fire_safety' ? '消防' : spec?.category === 'traffic' ? '交通' : spec?.category === 'ventilation' ? '通风' : '监测' }}
            </span>
          </div>
          <p class="m-0 text-[11px] text-twin-sub">{{ spec?.description }}</p>
        </div>
        <el-switch
          size="small"
          :model-value="device.visible"
          active-text="显示"
          @update:model-value="(v: unknown) => emit('update', { visible: Boolean(v) })"
        />
      </div>

      <div class="grid grid-cols-2 gap-2">
        <div class="space-y-1">
          <label class="text-[11px] text-twin-muted block">设备名称</label>
          <el-input
            size="small"
            :model-value="device.name"
            placeholder="如：射流风机 #1"
            @update:model-value="(v: unknown) => emit('update', { name: String(v ?? '') })"
          />
        </div>
        <div class="space-y-1">
          <label class="text-[11px] text-twin-muted block">台账编号</label>
          <el-input
            size="small"
            :model-value="device.code"
            placeholder="如：JF-001"
            @update:model-value="(v: unknown) => emit('update', { code: String(v ?? '') })"
          />
        </div>
      </div>

      <div class="flex items-center gap-2 pt-1">
        <el-button size="small" type="primary" plain class="flex-1" @click="emit('focus')">
          <span class="flex items-center justify-center gap-1">
            <StudioIcon name="crosshair" :size="13" />
            定位观察
          </span>
        </el-button>
        <el-button size="small" class="flex-1" @click="emit('duplicate')">
          <span class="flex items-center justify-center gap-1">
            <StudioIcon name="copy" :size="13" />
            复制设备
          </span>
        </el-button>
      </div>
    </section>

    <!-- 2. 安装位置与姿态（支持按标准桩号直接定位） -->
    <section class="twin-card p-3 space-y-2.5">
      <div class="flex items-center justify-between">
        <div class="studio-section-head studio-section-head--inline">
          <StudioIcon name="map-pin" :size="13" />
          <h3 class="twin-section-title">安装位置与桩号</h3>
        </div>
        <span class="text-[11px] text-twin-sub tabular">{{ boreRangeHint }}</span>
      </div>

      <div class="space-y-1">
        <label class="text-[11px] text-twin-muted block">所属洞筒</label>
        <el-select
          size="small"
          class="w-full"
          :model-value="device.boreId"
          @update:model-value="(v: unknown) => emit('update', { boreId: String(v) })"
        >
          <el-option v-for="b in bores" :key="b.id" :label="b.name" :value="b.id" />
        </el-select>
      </div>

      <div class="grid grid-cols-2 gap-2">
        <div class="space-y-1">
          <label class="text-[11px] text-twin-muted block">安装桩号（如 K10+120）</label>
          <el-input
            size="small"
            v-model="chainageInput"
            placeholder="K10+120 或 10120"
            @blur="commitChainageInput"
            @keyup.enter="commitChainageInput"
          />
        </div>
        <div class="space-y-1">
          <label class="text-[11px] text-twin-muted block">X 距起点距离 (m)</label>
          <el-input-number
            size="small"
            class="w-full"
            :min="-220"
            :max="Math.round(tunnelLength + 220)"
            :step="2"
            :precision="1"
            :model-value="device.station"
            @update:model-value="(v: unknown) => asNum(v, station => emit('update', { station }))"
          />
        </div>
      </div>
      <div v-if="chainageError" class="text-[11px] text-atlas-danger">{{ chainageError }}</div>

      <div class="grid grid-cols-2 gap-2">
        <div class="space-y-1">
          <label class="text-[11px] text-twin-muted block">Y 横向位置 (m)</label>
          <el-input-number
            size="small"
            class="w-full"
            :step="0.2"
            :precision="2"
            :model-value="device.lateralOffset"
            @update:model-value="(v: unknown) => asNum(v, lateralOffset => emit('update', { lateralOffset }))"
          />
        </div>
        <div class="space-y-1">
          <label class="text-[11px] text-twin-muted block">Z 安装高度 (m)</label>
          <el-input-number
            size="small"
            class="w-full"
            :step="0.2"
            :precision="2"
            :model-value="device.heightOffset"
            @update:model-value="(v: unknown) => asNum(v, heightOffset => emit('update', { heightOffset }))"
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
            :model-value="device.heading"
            @update:model-value="(v: unknown) => asNum(v, heading => emit('update', { heading }))"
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
            :model-value="device.pitch ?? 0"
            @update:model-value="(v: unknown) => asNum(v, pitch => emit('update', { pitch }))"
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
            :model-value="device.roll ?? 0"
            @update:model-value="(v: unknown) => asNum(v, roll => emit('update', { roll }))"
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
            :model-value="device.scale"
            @update:model-value="(v: unknown) => asNum(v, scale => emit('update', { scale }))"
          />
        </div>
        <el-button
          size="small"
          plain
          class="w-full"
          @click="emit('update', { heading: spec?.defaultHeading ?? 0, pitch: 0, roll: 0 })"
        >
          复位三轴角度
        </el-button>
      </div>
    </section>

    <!-- 3. 设备专属交互参数（复用共用控制面板组件） -->
    <section v-if="showControlSection" class="twin-card p-3 space-y-2.5">
      <div class="studio-section-head">
        <StudioIcon name="settings" :size="13" />
        <h3 class="twin-section-title">设备专属参数</h3>
      </div>

      <DeviceControlPanel
        :device="device"
        mode="editor"
        :bores="bores"
        :all-devices="allDevices"
        @update-params="updateParams"
        @update-device="patch => emit('update', patch)"
        @fill-lane-row="emit('fillLaneRow')"
      />
    </section>

    <!-- 4. 按起止桩号等间距批量布设 -->
    <section class="twin-card p-3 space-y-2.5 border-2 border-solid border-atlas-accent/30">
      <div class="flex items-center gap-2">
        <div class="w-8 h-8 rounded-lg bg-gradient-to-br from-atlas-accent/30 to-[#5f7be8]/25 flex items-center justify-center shrink-0">
          <StudioIcon name="package" :size="16" class="text-atlas-accent" />
        </div>
        <div class="flex-1 min-w-0">
          <h3 class="twin-section-title m-0">按桩号等间距批量布设</h3>
          <p class="m-0 text-[11px] text-twin-sub mt-0.5">根据当前设备的高度和偏移批量生成</p>
        </div>
      </div>
      <div class="grid grid-cols-3 gap-2">
        <div class="space-y-1">
          <label class="text-[11px] text-twin-muted block">起始桩号</label>
          <el-input size="small" v-model="batchStartChainage" placeholder="K10+020" />
        </div>
        <div class="space-y-1">
          <label class="text-[11px] text-twin-muted block">结束桩号</label>
          <el-input size="small" v-model="batchEndChainage" placeholder="K10+780" />
        </div>
        <div class="space-y-1">
          <label class="text-[11px] text-twin-muted block">间距 (m)</label>
          <el-input-number size="small" class="w-full" :min="2" :controls="false" v-model="batchSpacing" />
        </div>
      </div>
      <div v-if="batchError" class="text-[11px] text-atlas-danger">{{ batchError }}</div>
      <el-button size="small" type="primary" plain class="w-full" @click="submitBatchAdd">
        <span class="flex items-center justify-center gap-1.5">
          <span>🔄</span>
          <span>批量生成「{{ spec?.shortLabel }}」</span>
        </span>
      </el-button>
    </section>

    <!-- 危险操作区域 -->
    <div class="pt-2 mt-2 border-t border-solid border-atlas-danger/25">
      <div class="px-2.5 py-2 mb-2 rounded-lg bg-atlas-danger/12/50 border border-solid border-atlas-danger/30 text-[11px] text-atlas-danger flex items-start gap-2">
        <span class="text-atlas-danger mt-0.5 shrink-0">⚠️</span>
        <span>删除设备后无法恢复，请确认操作</span>
      </div>
      <el-button size="small" type="danger" plain class="w-full" @click="emit('remove')">
        <span class="flex items-center justify-center gap-1.5">
          <span>🗑️</span>
          <span>删除当前设备</span>
        </span>
      </el-button>
    </div>
  </div>
</template>
