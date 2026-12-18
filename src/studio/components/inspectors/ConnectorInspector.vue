<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type {
  ConnectorOwnership,
  ConnectorStructureType,
  GeoPoint,
  TunnelConnectorConfig,
  TunnelUnitDocument,
} from '../../schema/tunnelSchema'
import type { CenterlinePresetKind } from '../../geometry/centerlineMath'
import { resolveConnectorGeometry } from '../../geometry/tunnelGroupMath'
import StudioIcon from '../StudioIcon.vue'

const props = defineProps<{
  connector: TunnelConnectorConfig
  tunnels: readonly TunnelUnitDocument[]
  centerlineEditVisible?: boolean
}>()

const emit = defineEmits<{
  update: [patch: Partial<TunnelConnectorConfig>]
  repositionGap: [gapMeters: number]
  focus: []
  selectTunnel: [tunnelId: string]
  toggleCenterlineEdit: []
  applyCenterlinePreset: [preset: CenterlinePresetKind]
  insertControlPoint: [segmentIndex: number]
  moveControlPoint: [key: string, nextPoint: GeoPoint]
  removeControlPoint: [pointId: string]
  focusControlPoint: [key: string, point: GeoPoint]
  selectFacility: [facilityId: string]
  removeFacility: [facilityId: string]
  selectDevice: [deviceId: string]
  removeDevice: [deviceId: string]
}>()

const fromUnit = computed(() => props.tunnels.find(t => t.id === props.connector.fromTunnelId))
const toUnit = computed(() => props.tunnels.find(t => t.id === props.connector.toTunnelId))

const resolvedGeometry = computed(() => {
  if (!fromUnit.value || !toUnit.value) return null
  return resolveConnectorGeometry(
    fromUnit.value.tunnel,
    toUnit.value.tunnel,
    props.connector.structureType,
    props.connector.controlPoints,
  )
})

const gapInput = ref<number>(props.connector.gapMeters)
watch(
  () => props.connector.gapMeters,
  val => {
    gapInput.value = val
  },
)

const structureOptions: Array<{ value: ConnectorStructureType; label: string; desc: string }> = [
  { value: 'open_road', label: '露天路基', desc: '双洞沥青路面 + 波形梁护栏 + 虚线车道线' },
  { value: 'bridge', label: '桥梁', desc: '双幅箱梁桥面 + 防撞护墙 + 双柱桥墩' },
  { value: 'shed', label: '明洞/棚洞', desc: '弧形钢拱肋 + 采光顶棚，平滑衔接相邻洞口' },
]

const ownershipOptions = computed<Array<{ value: ConnectorOwnership; label: string }>>(() => [
  { value: 'none', label: '不属于隧道' },
  { value: 'prev_tunnel', label: `归属前隧道（${fromUnit.value?.tunnel.name ?? '上一座'}）` },
  { value: 'next_tunnel', label: `归属后隧道（${toUnit.value?.tunnel.name ?? '下一座'}）` },
  { value: 'group', label: '隧道群公共段' },
])

const controlPoints = computed(() => props.connector.controlPoints ?? [])
const facilities = computed(() => props.connector.facilities ?? [])
const devices = computed(() => props.connector.devices ?? [])

function applyGap(meters: number): void {
  const safe = Math.max(0, Math.round(meters))
  gapInput.value = safe
  emit('repositionGap', safe)
}

function updatePointCoord(
  cp: { id: string; longitude: number; latitude: number; elevation: number },
  field: 'longitude' | 'latitude' | 'elevation',
  value: number | undefined,
): void {
  if (typeof value !== 'number' || !Number.isFinite(value)) return
  emit('moveControlPoint', cp.id, {
    longitude: field === 'longitude' ? value : cp.longitude,
    latitude: field === 'latitude' ? value : cp.latitude,
    elevation: field === 'elevation' ? value : cp.elevation,
  })
}
</script>

<template>
  <div class="space-y-3 pb-2">
    <!-- 基本信息、形态与业务归属 -->
    <section class="twin-card p-3 space-y-2.5">
      <div class="flex items-center justify-between gap-2">
        <div class="studio-section-head studio-section-head--inline">
          <StudioIcon name="layers" :size="13" />
          <h3 class="twin-section-title">隧道连接段信息</h3>
        </div>
        <el-switch
          size="small"
          :model-value="connector.visible"
          active-text="显示"
          @update:model-value="(val: unknown) => emit('update', { visible: Boolean(val) })"
        />
      </div>

      <div class="space-y-1">
        <label class="text-[11px] text-twin-muted block">连接段名称</label>
        <el-input
          size="small"
          :model-value="connector.name"
          @update:model-value="(val: unknown) => emit('update', { name: String(val ?? '') })"
        />
      </div>

      <div class="p-2 rounded-[6px] bg-white/4 border border-solid border-white/10 space-y-1.5 text-[12px]">
        <div class="flex items-center justify-between gap-2">
          <span class="text-twin-muted">衔接关系</span>
          <div class="flex items-center gap-1 min-w-0">
            <button
              v-if="fromUnit"
              type="button"
              class="px-1.5 py-0.5 rounded bg-atlas-accent/16 hover:bg-atlas-accent/28 border-0 text-[11px] text-atlas-accent cursor-pointer truncate max-w-[92px]"
              @click="emit('selectTunnel', fromUnit.id)"
            >
              {{ fromUnit.tunnel.name }}
            </button>
            <span class="text-twin-muted">→</span>
            <button
              v-if="toUnit"
              type="button"
              class="px-1.5 py-0.5 rounded bg-atlas-accent/16 hover:bg-atlas-accent/28 border-0 text-[11px] text-atlas-accent cursor-pointer truncate max-w-[92px]"
              @click="emit('selectTunnel', toUnit.id)"
            >
              {{ toUnit.tunnel.name }}
            </button>
          </div>
        </div>
        <div class="flex items-center justify-between text-twin-sub tabular">
          <span>实测洞门净距</span>
          <span class="font-600 text-atlas-ok">
            {{ resolvedGeometry ? `${Math.round(resolvedGeometry.actualGapMeters)} m` : `${connector.gapMeters} m` }}
          </span>
        </div>
      </div>

      <div class="space-y-1">
        <label class="text-[11px] text-twin-muted block">结构形态</label>
        <div class="grid grid-cols-3 gap-1.5">
          <button
            v-for="opt in structureOptions"
            :key="opt.value"
            type="button"
            :title="opt.desc"
            class="px-2 py-1.5 rounded-[6px] border border-solid text-center text-[12px] font-500 cursor-pointer transition-colors"
            :class="
              connector.structureType === opt.value
                ? 'border-atlas-ok/70 bg-atlas-ok/20 text-white font-600'
                : 'border-white/10 bg-white/4 hover:bg-white/10 text-twin-text'
            "
            @click="emit('update', { structureType: opt.value })"
          >
            {{ opt.label }}
          </button>
        </div>
      </div>

      <div class="space-y-1">
        <label class="text-[11px] text-twin-muted block">业务归属</label>
        <el-select
          size="small"
          class="w-full"
          :model-value="connector.ownership"
          @update:model-value="(val: unknown) => emit('update', { ownership: val as ConnectorOwnership })"
        >
          <el-option
            v-for="opt in ownershipOptions"
            :key="opt.value"
            :label="opt.label"
            :value="opt.value"
          />
        </el-select>
      </div>

      <button
        type="button"
        class="w-full px-2.5 py-1.5 rounded-[6px] border border-solid border-atlas-accent/45 bg-atlas-accent/16 hover:bg-atlas-accent/26 text-atlas-accent text-[12px] font-600 cursor-pointer transition-colors"
        @click="emit('focus')"
      >
        在 3D 视口定位此连接段
      </button>
    </section>

    <!-- 间隔距离调整 -->
    <section class="twin-card p-3 space-y-2">
      <div class="studio-section-head">
        <StudioIcon name="ruler" :size="13" />
        <h3 class="twin-section-title">间隔距离调整</h3>
      </div>
      <div class="grid grid-cols-3 gap-1.5">
        <button
          v-for="preset in [0, 400, 800]"
          :key="preset"
          type="button"
          class="px-2 py-1.5 rounded-[6px] border border-solid border-white/12 bg-white/4 hover:bg-atlas-accent/18 hover:border-atlas-accent/45 text-[11px] text-twin-text font-500 cursor-pointer transition-colors tabular"
          @click="applyGap(preset)"
        >
          {{ preset === 0 ? '0 m（紧邻）' : `${preset} m` }}
        </button>
      </div>
      <div class="flex items-center gap-2">
        <el-input-number
          v-model="gapInput"
          size="small"
          class="flex-1"
          :min="0"
          :max="10000"
          :step="50"
          :controls="false"
          placeholder="输入间隔米数"
        />
        <el-button size="small" type="primary" @click="applyGap(gapInput)">
          重排间距
        </el-button>
      </div>
    </section>

    <!-- 连接段弯曲中线调整（非紧邻无缝衔接段可用） -->
    <section v-if="!resolvedGeometry?.isZeroGap" class="twin-card p-3 space-y-2.5">
      <div class="flex items-center justify-between gap-2">
        <div class="studio-section-head studio-section-head--inline">
          <StudioIcon name="sliders" :size="13" />
          <h3 class="twin-section-title">连接段弯曲中线</h3>
        </div>
        <button
          type="button"
          class="px-2 py-1 rounded-[6px] border border-solid text-[11px] font-600 cursor-pointer transition-colors"
          :class="
            centerlineEditVisible
              ? 'border-atlas-ok/70 bg-atlas-ok/20 text-atlas-ok'
              : 'border-white/15 bg-white/6 hover:bg-white/12 text-twin-text'
          "
          @click="emit('toggleCenterlineEdit')"
        >
          {{ centerlineEditVisible ? '完成 3D 编辑' : '3D 调弯道' }}
        </button>
      </div>

      <div class="grid grid-cols-3 gap-1.5">
        <button
          type="button"
          class="px-2 py-1.5 rounded-[6px] border border-solid border-white/12 bg-white/4 hover:bg-atlas-accent/18 text-[11px] text-twin-text cursor-pointer transition-colors"
          @click="emit('applyCenterlinePreset', 'straight')"
        >
          自动平滑
        </button>
        <button
          type="button"
          class="px-2 py-1.5 rounded-[6px] border border-solid border-white/12 bg-white/4 hover:bg-atlas-accent/18 text-[11px] text-twin-text cursor-pointer transition-colors"
          @click="emit('applyCenterlinePreset', 'gentle_arc')"
        >
          单向弧弯
        </button>
        <button
          type="button"
          class="px-2 py-1.5 rounded-[6px] border border-solid border-white/12 bg-white/4 hover:bg-atlas-accent/18 text-[11px] text-twin-text cursor-pointer transition-colors"
          @click="emit('applyCenterlinePreset', 's_curve')"
        >
          S 形弯道
        </button>
      </div>

      <div class="flex items-center justify-between gap-2">
        <span class="text-[11px] text-twin-muted">
          弯道控制点（{{ controlPoints.length }}）
        </span>
        <button
          type="button"
          class="px-2 py-0.5 rounded-[4px] border border-solid border-atlas-ok/45 bg-atlas-ok/15 hover:bg-atlas-ok/25 text-atlas-ok text-[11px] cursor-pointer"
          @click="emit('insertControlPoint', Math.floor(controlPoints.length / 2))"
        >
          + 插入弯道点
        </button>
      </div>

      <div v-if="controlPoints.length > 0" class="space-y-2">
        <div
          v-for="(cp, idx) in controlPoints"
          :key="cp.id"
          class="p-2 rounded-[6px] bg-white/4 border border-solid border-white/10 space-y-1.5"
        >
          <div class="flex items-center justify-between gap-1 text-[11px]">
            <button
              type="button"
              class="bg-transparent border-0 p-0 text-atlas-ok hover:underline font-600 cursor-pointer"
              @click="emit('focusControlPoint', cp.id, cp)"
            >
              {{ cp.label || `连接弯点 ${idx + 1}` }}
            </button>
            <button
              type="button"
              class="px-1.5 py-0.5 rounded bg-red-500/15 hover:bg-red-500/28 border-0 text-[11px] text-red-300 cursor-pointer"
              @click="emit('removeControlPoint', cp.id)"
            >
              删除
            </button>
          </div>
          <div class="grid grid-cols-3 gap-1">
            <el-input-number
              size="small"
              :model-value="cp.longitude"
              :precision="6"
              :step="0.0002"
              :controls="false"
              @update:model-value="(val: unknown) => updatePointCoord(cp, 'longitude', Number(val))"
            />
            <el-input-number
              size="small"
              :model-value="cp.latitude"
              :precision="6"
              :step="0.0002"
              :controls="false"
              @update:model-value="(val: unknown) => updatePointCoord(cp, 'latitude', Number(val))"
            />
            <el-input-number
              size="small"
              :model-value="cp.elevation"
              :precision="1"
              :step="1"
              :controls="false"
              disabled
            />
          </div>
        </div>
      </div>
    </section>

    <!-- 连接段已布设设施与设备（统一从左侧资源库添加） -->
    <section v-if="!resolvedGeometry?.isZeroGap" class="twin-card p-3 space-y-2">
      <div class="flex items-center justify-between gap-2">
        <div class="studio-section-head studio-section-head--inline">
          <StudioIcon name="cpu" :size="13" />
          <h3 class="twin-section-title">已添加设施与设备</h3>
        </div>
        <span class="text-[11px] text-twin-muted tabular">
          {{ facilities.length }} 设施 · {{ devices.length }} 设备
        </span>
      </div>

      <div v-if="facilities.length === 0 && devices.length === 0" class="text-[11px] text-twin-muted">
        暂无，可直接在左侧资源库点击添加
      </div>

      <div v-if="facilities.length > 0" class="space-y-1">
        <div class="text-[11px] text-twin-muted">设施</div>
        <div
          v-for="fac in facilities"
          :key="fac.id"
          class="flex items-center justify-between gap-1 px-2 py-1 rounded-[6px] bg-white/4 hover:bg-white/8 text-[12px]"
        >
          <button
            type="button"
            class="flex-1 text-left bg-transparent border-0 p-0 text-twin-text cursor-pointer truncate"
            @click="emit('selectFacility', fac.id)"
          >
            {{ fac.name }}
          </button>
          <button
            type="button"
            class="px-1.5 py-0.5 rounded bg-red-500/15 hover:bg-red-500/28 border-0 text-[11px] text-red-300 cursor-pointer"
            @click="emit('removeFacility', fac.id)"
          >
            删
          </button>
        </div>
      </div>

      <div v-if="devices.length > 0" class="space-y-1 pt-1 border-t border-solid border-white/10">
        <div class="text-[11px] text-twin-muted">设备</div>
        <div
          v-for="dev in devices"
          :key="dev.id"
          class="flex items-center justify-between gap-1 px-2 py-1 rounded-[6px] bg-white/4 hover:bg-white/8 text-[12px]"
        >
          <button
            type="button"
            class="flex-1 text-left bg-transparent border-0 p-0 text-twin-text cursor-pointer truncate"
            @click="emit('selectDevice', dev.id)"
          >
            {{ dev.name }} · {{ Math.round(dev.station) }}m
          </button>
          <button
            type="button"
            class="px-1.5 py-0.5 rounded bg-red-500/15 hover:bg-red-500/28 border-0 text-[11px] text-red-300 cursor-pointer"
            @click="emit('removeDevice', dev.id)"
          >
            删
          </button>
        </div>
      </div>
    </section>
  </div>
</template>
