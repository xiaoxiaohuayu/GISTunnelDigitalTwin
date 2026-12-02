<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { TunnelBoreConfig } from '../../schema/tunnelSchema'
import type {
  DeviceRuntimeParams,
  EscapeSignDirection,
  JetFanDirection,
  LaneIndicatorState,
  TrafficSignalState,
  TunnelDeviceItem,
  VmsFontFamily,
  VmsHorizontalAlign,
  VmsScrollMode,
  VmsVerticalAlign,
} from '../../devices/deviceSchema'
import { DEVICE_CATALOG } from '../../devices/deviceCatalog'
import { computeLaneCenters, findFreeLaneSlot } from '../../devices/devicePlacement'
import { LIGHT_COLOR_PRESETS } from '../../devices/studioLightFixture'
import { resolveShutterOpenRatio, SHUTTER_OPEN_PRESETS } from '../../devices/studioFireShutter'
import { formatChainage, parseChainage } from '../../geometry/alignmentMath'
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

const trafficSignalOptions: readonly { value: TrafficSignalState; label: string; dot: string }[] = [
  { value: 'red', label: '红灯', dot: '#ff3b30' },
  { value: 'yellow', label: '黄灯', dot: '#ffb800' },
  { value: 'green', label: '绿灯', dot: '#22c55e' },
  { value: 'all_on', label: '全开', dot: '#e2e8f0' },
  { value: 'all_off', label: '全灭', dot: '#475569' },
]

const vmsColorPresets: readonly { label: string; color: string }[] = [
  { label: '琥珀黄', color: '#ffb000' },
  { label: '警示红', color: '#ff3b30' },
  { label: '通行绿', color: '#22ff66' },
  { label: '纯白', color: '#ffffff' },
]

const vmsFontOptions: readonly { value: VmsFontFamily; label: string }[] = [
  { value: 'sans', label: '黑体' },
  { value: 'serif', label: '宋体' },
  { value: 'kai', label: '楷体' },
]

const vmsScrollOptions: readonly { value: VmsScrollMode; label: string }[] = [
  { value: 'none', label: '静止' },
  { value: 'left', label: '向左' },
  { value: 'right', label: '向右' },
  { value: 'up', label: '向上' },
  { value: 'down', label: '向下' },
]

const fanSpeedPresets: readonly { label: string; rpm: number }[] = [
  { label: '低速 600', rpm: 600 },
  { label: '中速 1000', rpm: 1000 },
  { label: '高速 1500', rpm: 1500 },
]

const spec = computed(() => DEVICE_CATALOG[props.device.kind])
const caps = computed(() => spec.value?.capabilities ?? {})
const isLightDevice = computed(
  () => props.device.kind === 'basic_light' || props.device.kind === 'enhanced_light',
)
const isStreetlightDevice = computed(() => props.device.kind === 'streetlight')

const activeBore = computed(
  () => props.bores.find(b => b.id === props.device.boreId) ?? props.bores[0],
)
const laneCount = computed(() => activeBore.value?.laneCount ?? 2)
/** 判断当前桩号是否仍有未被同类设备占用的空闲车道（用于控制「一键补齐整排」按钮状态） */
const hasFreeLaneAtStation = computed(() => {
  if (!caps.value.laneAligned || !activeBore.value) return false
  return findFreeLaneSlot(activeBore.value, props.allDevices, props.device.station, props.device.kind) !== null
})
/** 当前所属洞筒各车道中心横向坐标数组（用于渲染 1/2/3 车道快捷对齐按钮） */
const laneCenters = computed(() => (activeBore.value ? computeLaneCenters(activeBore.value) : []))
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
            <StudioIcon :name="deviceIconName(device.kind)" :size="14" class="text-[#6ca4ff]" />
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
        <span class="text-[10.5px] text-twin-sub tabular">{{ boreRangeHint }}</span>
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
      <div v-if="chainageError" class="text-[11px] text-[#ff8f80]">{{ chainageError }}</div>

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

    <!-- 3. 设备专属交互参数（按设备能力动态展示） -->
    <section
      v-if="caps.vmsText || caps.laneState || caps.laneAligned || caps.signalState || caps.shutterToggle || caps.escapeDirection || caps.powerToggle || caps.streetlightControl || caps.fanControl"
      class="twin-card p-3 space-y-2.5"
    >
      <div class="studio-section-head">
        <StudioIcon name="settings" :size="13" />
        <h3 class="twin-section-title">设备专属参数</h3>
      </div>

      <!-- 可变情报板完整专属参数：LED 开关与点阵、尺寸、内容、字体/字号/颜色、排版、滚动 -->
      <template v-if="caps.vmsText">
        <div class="grid grid-cols-2 gap-2">
          <div class="flex items-center justify-between px-2 py-1.5 rounded bg-white/4">
            <span class="text-[11.5px] text-twin-muted">LED 亮屏</span>
            <el-switch
              size="small"
              :model-value="device.params?.vmsEnabled !== false"
              @update:model-value="(v: unknown) => updateParams({ vmsEnabled: Boolean(v) })"
            />
          </div>
          <div class="flex items-center justify-between px-2 py-1.5 rounded bg-white/4">
            <span class="text-[11.5px] text-twin-muted">LED 点阵光效</span>
            <el-switch
              size="small"
              :model-value="device.params?.vmsDots !== false"
              @update:model-value="(v: unknown) => updateParams({ vmsDots: Boolean(v) })"
            />
          </div>
        </div>

        <div class="space-y-1">
          <label class="text-[11px] text-twin-muted block">情报板显示文字（支持回车换行）</label>
          <el-input
            type="textarea"
            :rows="2"
            size="small"
            :model-value="device.params?.vmsText ?? ''"
            placeholder="输入 LED 显示内容"
            @update:model-value="(v: unknown) => updateParams({ vmsText: String(v ?? '') })"
          />
        </div>

        <div class="grid grid-cols-2 gap-2">
          <div class="space-y-1">
            <label class="text-[11px] text-twin-muted block">情报板宽度 (m)</label>
            <el-input-number
              size="small"
              class="w-full"
              :min="2.0"
              :max="12.0"
              :step="0.2"
              :precision="2"
              :model-value="device.params?.vmsWidth ?? 6.6"
              @update:model-value="(v: unknown) => asNum(v, vmsWidth => updateParams({ vmsWidth }))"
            />
          </div>
          <div class="space-y-1">
            <label class="text-[11px] text-twin-muted block">情报板高度 (m)</label>
            <el-input-number
              size="small"
              class="w-full"
              :min="0.4"
              :max="2.4"
              :step="0.08"
              :precision="2"
              :model-value="device.params?.vmsHeight ?? 0.88"
              @update:model-value="(v: unknown) => asNum(v, vmsHeight => updateParams({ vmsHeight }))"
            />
          </div>
        </div>

        <div class="space-y-1.5">
          <div class="flex items-center justify-between">
            <span class="text-[11.5px] text-twin-muted">LED 字体颜色</span>
            <el-color-picker
              size="small"
              :model-value="device.params?.vmsColor ?? '#ffb000'"
              @update:model-value="(v: unknown) => v && updateParams({ vmsColor: String(v) })"
            />
          </div>
          <div class="grid grid-cols-4 gap-1">
            <button
              v-for="preset in vmsColorPresets"
              :key="preset.color"
              type="button"
              class="px-1.5 py-1 text-[10.5px] rounded-[6px] border border-solid cursor-pointer transition flex items-center justify-center gap-1"
              :class="
                (device.params?.vmsColor ?? '#ffb000').toLowerCase() === preset.color.toLowerCase()
                  ? 'bg-[#4ea8ff]/24 border-[#6cbaff]/60 text-twin-ink font-600'
                  : 'bg-white/4 border-white/10 text-twin-muted hover:bg-white/10'
              "
              @click="updateParams({ vmsColor: preset.color })"
            >
              <span class="w-2 h-2 rounded-full shrink-0" :style="{ backgroundColor: preset.color }" />
              <span>{{ preset.label }}</span>
            </button>
          </div>
        </div>

        <div class="space-y-1">
          <div class="flex justify-between text-[11.5px] text-twin-muted">
            <span>字号大小</span>
            <span class="tabular">{{ device.params?.vmsFontSize ?? 56 }} px</span>
          </div>
          <el-slider
            size="small"
            :min="20"
            :max="96"
            :step="2"
            :model-value="device.params?.vmsFontSize ?? 56"
            @update:model-value="(v: unknown) => asNum(v, vmsFontSize => updateParams({ vmsFontSize }))"
          />
        </div>

        <div class="space-y-1">
          <label class="text-[11px] text-twin-muted block">字体样式</label>
          <el-radio-group
            size="small"
            :model-value="device.params?.vmsFont ?? 'sans'"
            @update:model-value="(v: unknown) => updateParams({ vmsFont: v as VmsFontFamily })"
          >
            <el-radio-button v-for="opt in vmsFontOptions" :key="opt.value" :value="opt.value">
              {{ opt.label }}
            </el-radio-button>
          </el-radio-group>
        </div>

        <div class="grid grid-cols-2 gap-2">
          <div class="space-y-1">
            <label class="text-[11px] text-twin-muted block">水平排版</label>
            <el-radio-group
              size="small"
              :model-value="device.params?.vmsAlign ?? 'center'"
              @update:model-value="(v: unknown) => updateParams({ vmsAlign: v as VmsHorizontalAlign })"
            >
              <el-radio-button value="left">左</el-radio-button>
              <el-radio-button value="center">中</el-radio-button>
              <el-radio-button value="right">右</el-radio-button>
            </el-radio-group>
          </div>
          <div class="space-y-1">
            <label class="text-[11px] text-twin-muted block">垂直排版</label>
            <el-radio-group
              size="small"
              :model-value="device.params?.vmsVertical ?? 'middle'"
              @update:model-value="(v: unknown) => updateParams({ vmsVertical: v as VmsVerticalAlign })"
            >
              <el-radio-button value="top">顶</el-radio-button>
              <el-radio-button value="middle">中</el-radio-button>
              <el-radio-button value="bottom">底</el-radio-button>
            </el-radio-group>
          </div>
        </div>

        <div class="space-y-1">
          <label class="text-[11px] text-twin-muted block">文字滚动方式</label>
          <div class="grid grid-cols-5 gap-1">
            <button
              v-for="opt in vmsScrollOptions"
              :key="opt.value"
              type="button"
              class="px-1 py-1 text-[11px] rounded-[6px] border border-solid cursor-pointer transition"
              :class="
                (device.params?.vmsScroll ?? 'none') === opt.value
                  ? 'bg-[#4ea8ff]/26 border-[#6cbaff]/65 text-twin-ink font-600'
                  : 'bg-white/4 border-white/10 text-twin-muted hover:bg-white/10'
              "
              @click="updateParams({ vmsScroll: opt.value })"
            >
              {{ opt.label }}
            </button>
          </div>
        </div>

        <div v-if="(device.params?.vmsScroll ?? 'none') !== 'none'" class="space-y-1">
          <div class="flex justify-between text-[11.5px] text-twin-muted">
            <span>滚动速度</span>
            <span class="tabular">{{ device.params?.vmsSpeed ?? 60 }} px/s</span>
          </div>
          <el-slider
            size="small"
            :min="10"
            :max="240"
            :step="5"
            :model-value="device.params?.vmsSpeed ?? 60"
            @update:model-value="(v: unknown) => asNum(v, vmsSpeed => updateParams({ vmsSpeed }))"
          />
        </div>
      </template>

      <!-- 车道指示器状态 -->
      <div v-if="caps.laneState" class="space-y-1">
        <label class="text-[11px] text-twin-muted block">通行指示状态</label>
        <el-radio-group
          size="small"
          :model-value="device.params?.laneState ?? 'open'"
          @update:model-value="(v: unknown) => updateParams({ laneState: v as LaneIndicatorState })"
        >
          <el-radio-button value="open">绿箭通行</el-radio-button>
          <el-radio-button value="closed">红叉禁行</el-radio-button>
          <el-radio-button value="left">左转引导</el-radio-button>
        </el-radio-group>
      </div>

      <!-- 分车道对齐与一键补齐整排（车道指示器 & 射流风机通用） -->
      <div v-if="caps.laneAligned" class="space-y-2">
        <div class="space-y-1">
          <label class="text-[11px] text-twin-muted block">快速对齐车道中心（{{ laneCount }} 车道）</label>
          <div class="grid grid-cols-3 gap-1">
            <!-- 横向偏移在车道中心 ±0.35m 内即高亮当前所在车道 -->
            <button
              v-for="(center, idx) in laneCenters"
              :key="idx"
              type="button"
              class="px-1.5 py-1 text-[11px] rounded-[6px] border border-solid cursor-pointer transition"
              :class="
                Math.abs(device.lateralOffset - center) < 0.35
                  ? 'bg-[#4ea8ff]/26 border-[#6cbaff]/65 text-twin-ink font-600'
                  : 'bg-white/4 border-white/10 text-twin-muted hover:bg-white/10'
              "
              @click="emit('update', { lateralOffset: center })"
            >
              {{ idx + 1 }} 车道
            </button>
          </div>
        </div>
        <!-- 仅当当前桩号还有空缺车道时可点击，触发后一次性补齐整排并支持一步撤销 -->
        <el-button
          size="small"
          type="primary"
          plain
          class="w-full"
          :disabled="!hasFreeLaneAtStation"
          @click="emit('fillLaneRow')"
        >
          {{ hasFreeLaneAtStation ? `按当前 ${laneCount} 车道一键补齐整排` : `当前桩号 ${laneCount} 车道已全部配齐` }}
        </el-button>
      </div>

      <!-- 交通信号灯状态：红灯 / 黄灯 / 绿灯 / 全开 / 全灭 -->
      <div v-if="caps.signalState" class="space-y-1.5">
        <label class="text-[11px] text-twin-muted block">信号灯显示状态</label>
        <div class="grid grid-cols-5 gap-1">
          <button
            v-for="opt in trafficSignalOptions"
            :key="opt.value"
            type="button"
            class="px-1.5 py-1.5 text-[11px] rounded-[6px] border border-solid cursor-pointer transition flex items-center justify-center gap-1"
            :class="
              (device.params?.signalState ?? 'green') === opt.value
                ? 'bg-[#4ea8ff]/26 border-[#6cbaff]/65 text-twin-ink font-600'
                : 'bg-white/4 border-white/10 text-twin-muted hover:bg-white/10'
            "
            @click="updateParams({ signalState: opt.value })"
          >
            <span class="w-2 h-2 rounded-full shrink-0" :style="{ backgroundColor: opt.dot }" />
            <span>{{ opt.label }}</span>
          </button>
        </div>
      </div>

      <!-- 防火门 / 卷帘门连续开合度控制（0% 全关 ~ 100% 全开） -->
      <div v-if="caps.shutterToggle" class="space-y-2">
        <div class="flex justify-between text-[11.5px] text-twin-muted">
          <span>卷帘门开合度</span>
          <span class="tabular text-twin-ink font-600">
            {{ resolveShutterOpenRatio(device) }}%
            <span class="text-[10.5px] text-twin-sub font-400">
              ({{ resolveShutterOpenRatio(device) === 0 ? '全关' : resolveShutterOpenRatio(device) === 100 ? '全开' : '部分开启' }})
            </span>
          </span>
        </div>
        <el-slider
          size="small"
          :min="0"
          :max="100"
          :step="5"
          :model-value="resolveShutterOpenRatio(device)"
          @update:model-value="(v: unknown) => asNum(v, shutterOpenRatio => updateParams({ shutterOpenRatio, shutterOpen: shutterOpenRatio > 0 }))"
        />
        <div class="grid grid-cols-4 gap-1">
          <button
            v-for="preset in SHUTTER_OPEN_PRESETS"
            :key="preset.value"
            type="button"
            class="px-1.5 py-1 text-[11px] rounded-[6px] border border-solid cursor-pointer transition"
            :class="
              resolveShutterOpenRatio(device) === preset.value
                ? 'bg-[#4ea8ff]/24 border-[#6cbaff]/60 text-twin-ink font-600'
                : 'bg-white/4 border-white/10 text-twin-muted hover:bg-white/10'
            "
            @click="updateParams({ shutterOpenRatio: preset.value, shutterOpen: preset.value > 0 })"
          >
            {{ preset.label }}
          </button>
        </div>
      </div>

      <!-- 疏散指示牌方向 -->
      <div v-if="caps.escapeDirection" class="space-y-1">
        <label class="text-[11px] text-twin-muted block">疏散箭头方向</label>
        <el-radio-group
          size="small"
          :model-value="device.params?.escapeDirection ?? 'center'"
          @update:model-value="(v: unknown) => updateParams({ escapeDirection: v as EscapeSignDirection })"
        >
          <el-radio-button value="left">向左</el-radio-button>
          <el-radio-button value="center">双向/默认</el-radio-button>
          <el-radio-button value="right">向右</el-radio-button>
        </el-radio-group>
      </div>

      <!-- 照明灯具 / 洞口路灯 / 射流风机启停 -->
      <div v-if="caps.powerToggle" class="flex items-center justify-between">
        <span class="text-[12px] text-twin-muted">
          {{ isLightDevice ? '照明开关' : isStreetlightDevice ? '路灯开关' : '风机运行（叶轮旋转）' }}
        </span>
        <el-switch
          size="small"
          :model-value="device.params?.enabled !== false"
          @update:model-value="(v: unknown) => updateParams({ enabled: Boolean(v) })"
        />
      </div>

      <!-- 洞口路灯亮度调节 -->
      <div v-if="caps.streetlightControl" class="space-y-1">
        <div class="flex justify-between text-[11.5px] text-twin-muted">
          <span>路灯亮度</span>
          <span class="tabular">{{ Math.round((device.params?.lightIntensity ?? 1) * 100) }}%</span>
        </div>
        <el-slider
          size="small"
          :min="0"
          :max="2"
          :step="0.05"
          :disabled="device.params?.enabled === false"
          :model-value="device.params?.lightIntensity ?? 1"
          @update:model-value="(v: unknown) => asNum(v, lightIntensity => updateParams({ lightIntensity }))"
        />
      </div>

      <!-- 射流风机专属参数：正转 / 反转 + 转速调节 -->
      <template v-if="caps.fanControl">
        <div class="space-y-1">
          <label class="text-[11px] text-twin-muted block">旋转方向</label>
          <el-radio-group
            size="small"
            :disabled="device.params?.enabled === false"
            :model-value="device.params?.fanDirection ?? 'forward'"
            @update:model-value="(v: unknown) => updateParams({ fanDirection: v as JetFanDirection })"
          >
            <el-radio-button value="forward">正转（排风）</el-radio-button>
            <el-radio-button value="reverse">反转（送风）</el-radio-button>
          </el-radio-group>
        </div>

        <div class="space-y-1.5">
          <div class="flex justify-between text-[11.5px] text-twin-muted">
            <span>风机转速</span>
            <span class="tabular">{{ device.params?.fanSpeed ?? 1000 }} rpm</span>
          </div>
          <el-slider
            size="small"
            :min="300"
            :max="1800"
            :step="50"
            :disabled="device.params?.enabled === false"
            :model-value="device.params?.fanSpeed ?? 1000"
            @update:model-value="(v: unknown) => asNum(v, fanSpeed => updateParams({ fanSpeed }))"
          />
          <div class="grid grid-cols-3 gap-1">
            <button
              v-for="preset in fanSpeedPresets"
              :key="preset.rpm"
              type="button"
              :disabled="device.params?.enabled === false"
              class="px-1.5 py-1 text-[10.5px] rounded-[6px] border border-solid cursor-pointer transition disabled:opacity-45 disabled:cursor-not-allowed"
              :class="
                (device.params?.fanSpeed ?? 1000) === preset.rpm
                  ? 'bg-[#4ea8ff]/24 border-[#6cbaff]/60 text-twin-ink font-600'
                  : 'bg-white/4 border-white/10 text-twin-muted hover:bg-white/10'
              "
              @click="updateParams({ fanSpeed: preset.rpm })"
            >
              {{ preset.label }}
            </button>
          </div>
        </div>
      </template>

      <!-- 照明光学参数：光照强度/亮度、照射范围、色温预设与光色 -->
      <template v-if="caps.lightingControl">
        <div class="space-y-1">
          <div class="flex justify-between text-[11.5px] text-twin-muted">
            <span>光照强度（亮度）</span>
            <span class="tabular">{{ Math.round((device.params?.lightIntensity ?? (device.kind === 'basic_light' ? 1 : 1.35)) * 100) }}%</span>
          </div>
          <el-slider
            size="small"
            :min="0"
            :max="2"
            :step="0.05"
            :disabled="device.params?.enabled === false"
            :model-value="device.params?.lightIntensity ?? (device.kind === 'basic_light' ? 1 : 1.35)"
            @update:model-value="(v: unknown) => asNum(v, lightIntensity => updateParams({ lightIntensity }))"
          />
        </div>

        <div class="space-y-1">
          <div class="flex justify-between text-[11.5px] text-twin-muted">
            <span>沿隧道照射范围</span>
            <span class="tabular">{{ device.params?.lightRange ?? (device.kind === 'basic_light' ? 10 : 14) }} m</span>
          </div>
          <el-slider
            size="small"
            :min="4"
            :max="30"
            :step="1"
            :disabled="device.params?.enabled === false"
            :model-value="device.params?.lightRange ?? (device.kind === 'basic_light' ? 10 : 14)"
            @update:model-value="(v: unknown) => asNum(v, lightRange => updateParams({ lightRange }))"
          />
        </div>

        <div class="space-y-1">
          <div class="flex justify-between text-[11.5px] text-twin-muted">
            <span>光束照射角度</span>
            <span class="tabular">{{ device.params?.lightBeamAngle ?? (device.kind === 'basic_light' ? 110 : 120) }}°</span>
          </div>
          <el-slider
            size="small"
            :min="45"
            :max="150"
            :step="5"
            :disabled="device.params?.enabled === false"
            :model-value="device.params?.lightBeamAngle ?? (device.kind === 'basic_light' ? 110 : 120)"
            @update:model-value="(v: unknown) => asNum(v, lightBeamAngle => updateParams({ lightBeamAngle }))"
          />
        </div>

        <div class="space-y-1.5">
          <div class="flex items-center justify-between">
            <span class="text-[11.5px] text-twin-muted">色温 / 光色</span>
            <el-color-picker
              size="small"
              :model-value="device.params?.lightColor ?? (device.kind === 'basic_light' ? '#f3f7ea' : '#ffe6b3')"
              @update:model-value="(v: unknown) => v && updateParams({ lightColor: String(v) })"
            />
          </div>
          <div class="grid grid-cols-2 gap-1">
            <button
              v-for="preset in LIGHT_COLOR_PRESETS"
              :key="preset.key"
              type="button"
              class="px-2 py-1 text-[11px] rounded-[6px] border border-solid cursor-pointer transition flex items-center gap-1.5"
              :class="
                (device.params?.lightColor ?? '').toLowerCase() === preset.color.toLowerCase()
                  ? 'bg-[#4ea8ff]/24 border-[#6cbaff]/60 text-twin-ink'
                  : 'bg-white/4 border-white/10 text-twin-muted hover:bg-white/10'
              "
              @click="updateParams({ lightColor: preset.color })"
            >
              <span
                class="w-2.5 h-2.5 rounded-full shrink-0 border border-solid border-black/30"
                :style="{ backgroundColor: preset.color }"
              />
              <span class="truncate">{{ preset.label }}</span>
            </button>
          </div>
        </div>
      </template>
    </section>

    <!-- 4. 按起止桩号等间距批量布设 -->
    <section class="twin-card p-3 space-y-2.5 border-2 border-solid border-[#4ea8ff]/30">
      <div class="flex items-center gap-2">
        <div class="w-8 h-8 rounded-lg bg-gradient-to-br from-[#4ea8ff]/30 to-[#5f7be8]/25 flex items-center justify-center shrink-0">
          <StudioIcon name="package" :size="16" class="text-[#7eb0ff]" />
        </div>
        <div class="flex-1 min-w-0">
          <h3 class="twin-section-title m-0">按桩号等间距批量布设</h3>
          <p class="m-0 text-[10.5px] text-twin-sub mt-0.5">根据当前设备的高度和偏移批量生成</p>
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
      <div v-if="batchError" class="text-[11px] text-[#ff8f80]">{{ batchError }}</div>
      <el-button size="small" type="primary" plain class="w-full" @click="submitBatchAdd">
        <span class="flex items-center justify-center gap-1.5">
          <span>🔄</span>
          <span>批量生成「{{ spec?.shortLabel }}」</span>
        </span>
      </el-button>
    </section>

    <!-- 危险操作区域 -->
    <div class="pt-2 mt-2 border-t border-solid border-[#f07b6b]/25">
      <div class="px-2.5 py-2 mb-2 rounded-lg bg-[#3b151a]/50 border border-solid border-[#f07b6b]/30 text-[11px] text-[#ffc4ba] flex items-start gap-2">
        <span class="text-[#ff8f80] mt-0.5 shrink-0">⚠️</span>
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
