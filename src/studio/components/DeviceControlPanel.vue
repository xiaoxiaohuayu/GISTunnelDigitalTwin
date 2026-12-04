<script setup lang="ts">
import { computed } from 'vue'
import type { TunnelBoreConfig } from '../schema/tunnelSchema'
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
} from '../devices/deviceSchema'
import { DEVICE_CATALOG } from '../devices/deviceCatalog'
import { computeLaneCenters, findFreeLaneSlot } from '../devices/devicePlacement'
import { LIGHT_COLOR_PRESETS } from '../devices/studioLightFixture'
import { resolveShutterOpenRatio, SHUTTER_OPEN_PRESETS } from '../devices/studioFireShutter'

const props = withDefaults(
  defineProps<{
    device: TunnelDeviceItem
    /** editor: 场景编辑器（含板面尺寸与车道对齐等编辑态能力）；preview: 实景预览运行态控制 */
    mode?: 'editor' | 'preview'
    bores?: TunnelBoreConfig[]
    allDevices?: TunnelDeviceItem[]
  }>(),
  {
    mode: 'editor',
    bores: () => [],
    allDevices: () => [],
  },
)

const emit = defineEmits<{
  updateParams: [patch: Partial<DeviceRuntimeParams>]
  updateDevice: [patch: Partial<TunnelDeviceItem>]
  fillLaneRow: []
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

const isEditorMode = computed(() => props.mode === 'editor')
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
const hasFreeLaneAtStation = computed(() => {
  if (!isEditorMode.value || !caps.value.laneAligned || !activeBore.value) return false
  return findFreeLaneSlot(activeBore.value, props.allDevices, props.device.station, props.device.kind) !== null
})
const laneCenters = computed(() =>
  isEditorMode.value && activeBore.value ? computeLaneCenters(activeBore.value) : [],
)

function asNum(value: unknown, cb: (num: number) => void): void {
  if (value !== null && value !== undefined && Number.isFinite(Number(value))) {
    cb(Number(value))
  }
}

function updateParams(patch: Partial<DeviceRuntimeParams>): void {
  emit('updateParams', patch)
}
</script>

<template>
  <div class="space-y-2.5">
    <!-- 可变情报板完整专属参数：LED 开关与点阵、尺寸（仅编辑态）、内容、字体/字号/颜色、排版、滚动 -->
    <template v-if="caps.vmsText">
      <div class="grid grid-cols-2 gap-2">
        <div class="flex items-center justify-between px-2 py-1.5 rounded bg-white/4">
          <span class="text-[12px] text-twin-muted">LED 亮屏</span>
          <el-switch
            size="small"
            :model-value="device.params?.vmsEnabled !== false"
            @update:model-value="(v: unknown) => updateParams({ vmsEnabled: Boolean(v) })"
          />
        </div>
        <div class="flex items-center justify-between px-2 py-1.5 rounded bg-white/4">
          <span class="text-[12px] text-twin-muted">LED 点阵光效</span>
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

      <div v-if="isEditorMode" class="grid grid-cols-2 gap-2">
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
          <span class="text-[12px] text-twin-muted">LED 字体颜色</span>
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
            class="px-1.5 py-1 text-[11px] rounded-[6px] border border-solid cursor-pointer transition-colors flex items-center justify-center gap-1"
            :class="
              (device.params?.vmsColor ?? '#ffb000').toLowerCase() === preset.color.toLowerCase()
                ? 'bg-atlas-accent/24 border-atlas-accent/60 text-twin-ink font-600'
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
        <div class="flex justify-between text-[12px] text-twin-muted">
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
            class="px-1 py-1 text-[11px] rounded-[6px] border border-solid cursor-pointer transition-colors"
            :class="
              (device.params?.vmsScroll ?? 'none') === opt.value
                ? 'bg-atlas-accent/26 border-atlas-accent/65 text-twin-ink font-600'
                : 'bg-white/4 border-white/10 text-twin-muted hover:bg-white/10'
            "
            @click="updateParams({ vmsScroll: opt.value })"
          >
            {{ opt.label }}
          </button>
        </div>
      </div>

      <div v-if="(device.params?.vmsScroll ?? 'none') !== 'none'" class="space-y-1">
        <div class="flex justify-between text-[12px] text-twin-muted">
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
        <el-radio-button value="right">右转引导</el-radio-button>
      </el-radio-group>
    </div>

    <!-- 分车道对齐与一键补齐整排（仅编辑态展示：车道指示器 & 射流风机通用） -->
    <div v-if="isEditorMode && caps.laneAligned && laneCenters.length > 0" class="space-y-2">
      <div class="space-y-1">
        <label class="text-[11px] text-twin-muted block">快速对齐车道中心（{{ laneCount }} 车道）</label>
        <div class="grid grid-cols-3 gap-1">
          <button
            v-for="(center, idx) in laneCenters"
            :key="idx"
            type="button"
            class="px-1.5 py-1 text-[11px] rounded-[6px] border border-solid cursor-pointer transition-colors"
            :class="
              Math.abs(device.lateralOffset - center) < 0.35
                ? 'bg-atlas-accent/26 border-atlas-accent/65 text-twin-ink font-600'
                : 'bg-white/4 border-white/10 text-twin-muted hover:bg-white/10'
            "
            @click="emit('updateDevice', { lateralOffset: center })"
          >
            {{ idx + 1 }} 车道
          </button>
        </div>
      </div>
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
          class="px-1.5 py-1.5 text-[11px] rounded-[6px] border border-solid cursor-pointer transition-colors flex items-center justify-center gap-1"
          :class="
            (device.params?.signalState ?? 'green') === opt.value
              ? 'bg-atlas-accent/26 border-atlas-accent/65 text-twin-ink font-600'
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
      <div class="flex justify-between text-[12px] text-twin-muted">
        <span>卷帘门开合度</span>
        <span class="tabular text-twin-ink font-600">
          {{ resolveShutterOpenRatio(device) }}%
          <span class="text-[11px] text-twin-sub font-400">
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
          class="px-1.5 py-1 text-[11px] rounded-[6px] border border-solid cursor-pointer transition-colors"
          :class="
            resolveShutterOpenRatio(device) === preset.value
              ? 'bg-atlas-accent/24 border-atlas-accent/60 text-twin-ink font-600'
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
      <div class="flex justify-between text-[12px] text-twin-muted">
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
        <div class="flex justify-between text-[12px] text-twin-muted">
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
            class="px-1.5 py-1 text-[11px] rounded-[6px] border border-solid cursor-pointer transition-colors disabled:opacity-45 disabled:cursor-not-allowed"
            :class="
              (device.params?.fanSpeed ?? 1000) === preset.rpm
                ? 'bg-atlas-accent/24 border-atlas-accent/60 text-twin-ink font-600'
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
        <div class="flex justify-between text-[12px] text-twin-muted">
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
        <div class="flex justify-between text-[12px] text-twin-muted">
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
        <div class="flex justify-between text-[12px] text-twin-muted">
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
          <span class="text-[12px] text-twin-muted">色温 / 光色</span>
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
            class="px-2 py-1 text-[11px] rounded-[6px] border border-solid cursor-pointer transition-colors flex items-center gap-1.5"
            :class="
              (device.params?.lightColor ?? '').toLowerCase() === preset.color.toLowerCase()
                ? 'bg-atlas-accent/24 border-atlas-accent/60 text-twin-ink'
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

    <!-- 监控摄像机直播流地址（仅编辑态配置，实景预览弹窗中直接播放） -->
    <div v-if="isEditorMode && caps.liveStream" class="space-y-1">
      <label class="text-[11px] text-twin-muted block">HLS 直播流地址 (.m3u8)</label>
      <el-input
        size="small"
        :model-value="device.params?.streamUrl ?? ''"
        placeholder="https://.../index.m3u8"
        @update:model-value="(v: unknown) => updateParams({ streamUrl: String(v ?? '').trim() })"
      />
    </div>
  </div>
</template>
