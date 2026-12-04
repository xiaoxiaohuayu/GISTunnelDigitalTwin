<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type {
  ConnectorOwnership,
  ConnectorStructureType,
  FacilityType,
  GeoPoint,
  TunnelConnectorConfig,
  TunnelUnitDocument,
} from '../../schema/tunnelSchema'
import type { DeviceKind } from '../../devices/deviceSchema'
import type { CenterlinePresetKind } from '../../geometry/centerlineMath'
import {
  getConnectorOwnershipLabel,
  resolveConnectorGeometry,
} from '../../geometry/tunnelGroupMath'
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
  addFacility: [type: FacilityType]
  selectFacility: [facilityId: string]
  removeFacility: [facilityId: string]
  addDevice: [kind: DeviceKind]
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
  { value: 'bridge', label: '桥梁连接段', desc: '双幅箱梁桥面 + 防撞护墙 + 双柱桥墩' },
  { value: 'shed', label: '明洞 / 棚洞', desc: '弧形钢拱肋 + 采光顶棚（0m 时自动形成连拱过渡）' },
]

const ownershipOptions = computed<Array<{ value: ConnectorOwnership; label: string; desc: string }>>(() => [
  { value: 'none', label: '不属于隧道', desc: '纯道路/桥梁衔接，不计入隧道管辖台账' },
  {
    value: 'prev_tunnel',
    label: `归属前隧道（${fromUnit.value?.tunnel.name ?? '上一座'}）`,
    desc: '纳入前一座隧道出口管辖范围',
  },
  {
    value: 'next_tunnel',
    label: `归属后隧道（${toUnit.value?.tunnel.name ?? '下一座'}）`,
    desc: '纳入后一座隧道进口管辖范围',
  },
  { value: 'group', label: '隧道群公共段', desc: '由隧道群统一管辖，不单独归属某座隧道' },
])

const quickConnectorDevices: Array<{ kind: DeviceKind; label: string }> = [
  { kind: 'streetlight', label: '路灯' },
  { kind: 'vms', label: '情报板' },
  { kind: 'traffic_signal', label: '信号灯' },
  { kind: 'camera', label: '监控摄像' },
]

const quickConnectorFacilities: Array<{ type: FacilityType; label: string }> = [
  { type: 'connecting_passage', label: '联络通道' },
  { type: 'parking_bay', label: '紧急停车带' },
]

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
  <div class="space-y-4 pb-2">
    <!-- 基本信息与定位 -->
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
        <label class="text-[12px] text-twin-muted block">连接段名称</label>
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
        <div class="flex items-center justify-between text-twin-sub">
          <span>当前业务归属</span>
          <span>{{ getConnectorOwnershipLabel(connector.ownership, fromUnit?.tunnel.name, toUnit?.tunnel.name) }}</span>
        </div>
      </div>

      <button
        type="button"
        class="w-full px-2.5 py-1.5 rounded-[6px] border border-solid border-atlas-accent/45 bg-atlas-accent/16 hover:bg-atlas-accent/26 text-atlas-accent text-[12px] font-600 cursor-pointer transition-colors"
        @click="emit('focus')"
      >
        在 3D 视口定位此连接段
      </button>
    </section>

    <!-- 连接段弯曲中线调整（仅当净距 > 12m 时可用） -->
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
              ? 'border-atlas-ok/70 bg-atlas-ok/12/80 text-atlas-ok'
              : 'border-white/15 bg-white/6 hover:bg-white/12 text-twin-text'
          "
          @click="emit('toggleCenterlineEdit')"
        >
          {{ centerlineEditVisible ? '完成 3D 弯道编辑' : '3D 拖拽调弯道' }}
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
          弯道控制点（{{ controlPoints.length }} 个）
        </span>
        <button
          type="button"
          class="px-2 py-0.5 rounded-[4px] border border-solid border-atlas-ok/45 bg-atlas-ok/12/55 hover:bg-atlas-ok/12/85 text-atlas-ok text-[11px] cursor-pointer"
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
              @update:model-value="(val: unknown) => updatePointCoord(cp, 'elevation', Number(val))"
            />
          </div>
        </div>
      </div>
      <p v-else class="m-0 text-[11px] leading-relaxed text-twin-muted">
        点击「单向弧弯 / S 形弯道」或「+ 插入弯道点」后，可开启「3D 拖拽调弯道」在视口直接拖动控制点调整连接段走向。
      </p>
    </section>

    <!-- 连接段道路设施与机电设备 -->
    <section v-if="!resolvedGeometry?.isZeroGap" class="twin-card p-3 space-y-2.5">
      <div class="flex items-center justify-between gap-2">
        <div class="studio-section-head studio-section-head--inline">
          <StudioIcon name="cpu" :size="13" />
          <h3 class="twin-section-title">连接段设施与设备</h3>
        </div>
        <span class="text-[11px] text-twin-muted tabular">
          {{ facilities.length }} 设施 · {{ devices.length }} 设备
        </span>
      </div>

      <div class="space-y-1.5">
        <div class="text-[11px] text-twin-muted">快捷添加道路设施</div>
        <div class="grid grid-cols-2 gap-1.5">
          <button
            v-for="item in quickConnectorFacilities"
            :key="item.type"
            type="button"
            class="px-2 py-1.5 rounded-[6px] border border-solid border-white/12 bg-white/4 hover:bg-atlas-accent/18 hover:border-atlas-accent/45 text-[11px] text-twin-text cursor-pointer transition-colors"
            @click="emit('addFacility', item.type)"
          >
            + {{ item.label }}
          </button>
        </div>
      </div>

      <div class="space-y-1.5">
        <div class="text-[11px] text-twin-muted">快捷添加机电设备</div>
        <div class="grid grid-cols-2 gap-1.5">
          <button
            v-for="item in quickConnectorDevices"
            :key="item.kind"
            type="button"
            class="px-2 py-1.5 rounded-[6px] border border-solid border-white/12 bg-white/4 hover:bg-atlas-ok/16 hover:border-atlas-ok/45 text-[11px] text-twin-text cursor-pointer transition-colors"
            @click="emit('addDevice', item.kind)"
          >
            + {{ item.label }}
          </button>
        </div>
      </div>

      <p class="m-0 text-[11px] leading-relaxed text-twin-muted">
        提示：选中连接段时，直接点击左侧「设施」或「设备」面板中的任意类型，也会自动添加到此连接段道路上。
      </p>

      <!-- 已布设设施列表 -->
      <div v-if="facilities.length > 0" class="space-y-1 pt-1 border-t border-solid border-white/10">
        <div class="text-[11px] text-twin-muted">已添加设施</div>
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

      <!-- 已布设设备列表 -->
      <div v-if="devices.length > 0" class="space-y-1 pt-1 border-t border-solid border-white/10">
        <div class="text-[11px] text-twin-muted">已添加设备</div>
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

    <!-- 结构形态 -->
    <section class="twin-card p-3 space-y-2">
      <div class="studio-section-head">
        <StudioIcon name="tunnel" :size="13" />
        <h3 class="twin-section-title">连接段结构形态</h3>
      </div>
      <div class="grid grid-cols-1 gap-1.5">
        <button
          v-for="opt in structureOptions"
          :key="opt.value"
          type="button"
          class="p-2 rounded-[6px] border border-solid text-left cursor-pointer transition-colors space-y-0.5"
          :class="
            connector.structureType === opt.value
              ? 'border-atlas-ok/65 bg-atlas-ok/12/65 text-white'
              : 'border-white/10 bg-white/4 hover:bg-white/8 text-twin-text'
          "
          @click="emit('update', { structureType: opt.value })"
        >
          <div class="text-[12px] font-600">{{ opt.label }}</div>
          <div class="text-[11px] text-twin-muted">{{ opt.desc }}</div>
        </button>
      </div>
    </section>

    <!-- 业务归属 -->
    <section class="twin-card p-3 space-y-2">
      <div class="studio-section-head">
        <StudioIcon name="info" :size="13" />
        <h3 class="twin-section-title">业务归属（是否属于隧道）</h3>
      </div>
      <div class="grid grid-cols-1 gap-1.5">
        <button
          v-for="opt in ownershipOptions"
          :key="opt.value"
          type="button"
          class="p-2 rounded-[6px] border border-solid text-left cursor-pointer transition-colors space-y-0.5"
          :class="
            connector.ownership === opt.value
              ? 'border-atlas-warn/65 bg-[#33240d]/70 text-[#fde6b8]'
              : 'border-white/10 bg-white/4 hover:bg-white/8 text-twin-text'
          "
          @click="emit('update', { ownership: opt.value })"
        >
          <div class="text-[12px] font-600">{{ opt.label }}</div>
          <div class="text-[11px] text-twin-muted">{{ opt.desc }}</div>
        </button>
      </div>
    </section>

    <!-- 间隔距离快捷重排 -->
    <section class="twin-card p-3 space-y-2.5">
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
      <p class="m-0 text-[11px] leading-relaxed text-twin-muted">
        提示：点击「重排间距」将沿前一座隧道出口切线自动顺延后续隧道坐标；0 m 时两座隧道自动无缝连拱衔接。
      </p>
    </section>
  </div>
</template>
