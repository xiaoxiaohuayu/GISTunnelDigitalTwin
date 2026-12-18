<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import type { TunnelSceneDocument } from '../schema/tunnelSchema'
import type { SelectionTarget } from '../store/useTunnelStudioStore'
import { FACILITY_REGISTRY } from '../registry/facilityRegistry'
import { DEVICE_CATALOG } from '../devices/deviceCatalog'
import { formatChainage, getBoreDirectionLabel, computeTunnelAlignmentMetrics } from '../geometry/alignmentMath'
import { getConnectorOwnershipLabel, getConnectorStructureLabel } from '../geometry/tunnelGroupMath'
import StudioIcon from './StudioIcon.vue'
import { deviceIconName, facilityIconName } from './studioIcons'
import { deviceCategoryColor, facilityAccentColor } from './studioTone'

const props = defineProps<{
  doc: TunnelSceneDocument
  selection: SelectionTarget
}>()

const emit = defineEmits<{
  select: [target: SelectionTarget]
  selectTunnel: [tunnelId: string]
  selectConnector: [connectorId: string]
  addTunnel: []
  smoothGroupVertical: []
  calibrateTerrain: []
  removeTunnel: [tunnelId: string]
  selectDevices: [ids: string[]]
  toggleDeviceSelection: [deviceId: string]
  toggleFacilityVisible: [facilityId: string, visible: boolean]
  focusFacility: [facilityId: string]
  removeFacility: [facilityId: string]
  toggleDeviceVisible: [deviceId: string, visible: boolean]
  focusDevice: [deviceId: string]
  removeDevice: [deviceId: string]
  removeDevicesBatch: [ids: string[]]
}>()

const lastClickedDeviceId = ref<string | null>(null)
/** 是否开启可视化多选模式（开启后直接单击设备即可勾选，无需按 Ctrl/Shift） */
const multiSelectMode = ref(false)

const searchQuery = ref('')
const treeExpanded = ref(true)
const treeScrollRef = ref<HTMLDivElement | null>(null)
const openBranches = ref({
  bores: true,
  facilities: true,
  devices: true,
})

/** 当 3D 视口或外部选中设备/设施/洞筒时，自动展开对应分组并将目标节点平滑滚动到可视区域 */
async function scrollSelectedNodeIntoView(selection: SelectionTarget): Promise<void> {
  let nodeKey: string | null = null
  if (selection.kind === 'device') {
    treeExpanded.value = true
    openBranches.value.devices = true
    nodeKey = `device:${selection.id}`
  } else if (selection.kind === 'devices' && selection.ids.length > 0) {
    treeExpanded.value = true
    openBranches.value.devices = true
    nodeKey = `device:${selection.ids[0]}`
  } else if (selection.kind === 'facility') {
    treeExpanded.value = true
    openBranches.value.facilities = true
    nodeKey = `facility:${selection.id}`
  } else if (selection.kind === 'bore') {
    treeExpanded.value = true
    openBranches.value.bores = true
    nodeKey = `bore:${selection.id}`
  }
  if (!nodeKey) return
  await nextTick()
  const container = treeScrollRef.value
  if (!container) return
  const target = Array.from(container.querySelectorAll<HTMLElement>('[data-node-key]')).find(
    el => el.dataset.nodeKey === nodeKey,
  )
  if (!target) return
  const cRect = container.getBoundingClientRect()
  const tRect = target.getBoundingClientRect()
  const isVisible = tRect.top >= cRect.top + 4 && tRect.bottom <= cRect.bottom - 4
  if (!isVisible) {
    target.scrollIntoView({ block: 'center', behavior: 'smooth' })
  }
}

watch(
  () => props.selection,
  next => {
    void scrollSelectedNodeIntoView(next)
  },
  { flush: 'post' },
)

const normalizedQuery = computed(() => searchQuery.value.trim().toLowerCase())
const devices = computed(() => props.doc.devices ?? [])
const groupTunnels = computed(() => props.doc.group?.tunnels ?? [])
const groupConnectors = computed(() => props.doc.group?.connectors ?? [])
const activeTunnelId = computed(() => props.doc.group?.activeTunnelId ?? props.doc.id)

/** 隧道群下拉框当前选中键（tunnel:<id> 或 connector:<id>） */
const activeDropdownKey = computed(() => {
  if (props.selection.kind === 'connector') {
    return `connector:${props.selection.id}`
  }
  if (
    props.selection.kind === 'connector_facility' ||
    props.selection.kind === 'connector_device'
  ) {
    return `connector:${props.selection.connectorId}`
  }
  return `tunnel:${activeTunnelId.value}`
})

/** 按 A -> D 路线顺序编排下拉选项：隧道 -> 连接段 -> 下一隧道 */
const groupDropdownItems = computed(() => {
  const items: Array<{
    value: string
    kind: 'tunnel' | 'connector'
    label: string
    meta: string
  }> = []
  groupTunnels.value.forEach((unit, idx) => {
    const len = Math.round(computeTunnelAlignmentMetrics(unit.tunnel).horizontalLength)
    items.push({
      value: `tunnel:${unit.id}`,
      kind: 'tunnel',
      label: `${idx + 1}. ${unit.tunnel.name || '未命名隧道'}`,
      meta: `${len}m`,
    })
    const conn = groupConnectors.value.find(c => c.fromTunnelId === unit.id)
    if (conn) {
      const nextUnit = groupTunnels.value.find(t => t.id === conn.toTunnelId)
      const ownerTag = getConnectorOwnershipLabel(conn.ownership, unit.tunnel.name, nextUnit?.tunnel.name)
      items.push({
        value: `connector:${conn.id}`,
        kind: 'connector',
        label: `↳ ${conn.name}`,
        meta: `${conn.gapMeters}m · ${getConnectorStructureLabel(conn.structureType)} · ${ownerTag}`,
      })
    }
  })
  return items
})

function handleDropdownChange(val: string): void {
  if (val.startsWith('tunnel:')) {
    emit('selectTunnel', val.slice('tunnel:'.length))
  } else if (val.startsWith('connector:')) {
    emit('selectConnector', val.slice('connector:'.length))
  }
}

const filteredBores = computed(() => {
  const q = normalizedQuery.value
  if (!q) return props.doc.tunnel.bores
  return props.doc.tunnel.bores.filter(
    b =>
      b.name.toLowerCase().includes(q) ||
      getBoreDirectionLabel(b.direction).toLowerCase().includes(q),
  )
})

const filteredFacilities = computed(() => {
  const q = normalizedQuery.value
  if (!q) return props.doc.facilities
  return props.doc.facilities.filter(item => {
    const label = FACILITY_REGISTRY[item.type]?.shortLabel ?? ''
    return item.name.toLowerCase().includes(q) || label.toLowerCase().includes(q)
  })
})

const filteredDevices = computed(() => {
  const q = normalizedQuery.value
  if (!q) return devices.value
  return devices.value.filter(item => {
    const spec = DEVICE_CATALOG[item.kind]
    const chainage = deviceChainageLabel(item.boreId, item.station).toLowerCase()
    return (
      item.name.toLowerCase().includes(q) ||
      item.code.toLowerCase().includes(q) ||
      (spec?.shortLabel.toLowerCase().includes(q) ?? false) ||
      chainage.includes(q)
    )
  })
})

const hasAnyMatch = computed(
  () =>
    !normalizedQuery.value ||
    filteredBores.value.length > 0 ||
    filteredFacilities.value.length > 0 ||
    filteredDevices.value.length > 0,
)

function deviceChainageLabel(boreId: string, station: number): string {
  const bore = props.doc.tunnel.bores.find(b => b.id === boreId) ?? props.doc.tunnel.bores[0]
  return formatChainage((bore?.startChainage ?? 10000) + station)
}

const selectedDeviceIdList = computed<string[]>(() => {
  if (props.selection.kind === 'device') return [props.selection.id]
  if (props.selection.kind === 'devices') return props.selection.ids
  return []
})

function isSelected(kind: SelectionTarget['kind'], id?: string): boolean {
  if (kind === 'device' && id) {
    return selectedDeviceIdList.value.includes(id)
  }
  if (props.selection.kind !== kind) return false
  if (kind === 'tunnel' || kind === 'wall') return true
  return 'id' in props.selection && props.selection.id === id
}

function toggleMultiSelectMode(): void {
  multiSelectMode.value = !multiSelectMode.value
  if (multiSelectMode.value) {
    openBranches.value.devices = true
  } else if (selectedDeviceIdList.value.length > 1) {
    emit('select', { kind: 'device', id: selectedDeviceIdList.value[0]! })
  }
}

function selectAllFilteredDevices(): void {
  const ids = filteredDevices.value.map(d => d.id)
  if (ids.length > 0) {
    multiSelectMode.value = true
    emit('selectDevices', ids)
  }
}

function handleDeviceClick(deviceId: string, event: MouseEvent): void {
  if (event.shiftKey && lastClickedDeviceId.value) {
    const ids = filteredDevices.value.map(d => d.id)
    const startIdx = ids.indexOf(lastClickedDeviceId.value)
    const endIdx = ids.indexOf(deviceId)
    if (startIdx >= 0 && endIdx >= 0) {
      const from = Math.min(startIdx, endIdx)
      const to = Math.max(startIdx, endIdx)
      const rangeIds = ids.slice(from, to + 1)
      const merged = event.metaKey || event.ctrlKey || multiSelectMode.value
        ? Array.from(new Set([...selectedDeviceIdList.value, ...rangeIds]))
        : rangeIds
      emit('selectDevices', merged)
      return
    }
  }
  if (multiSelectMode.value || event.metaKey || event.ctrlKey) {
    lastClickedDeviceId.value = deviceId
    emit('toggleDeviceSelection', deviceId)
    return
  }
  lastClickedDeviceId.value = deviceId
  emit('select', { kind: 'device', id: deviceId })
}

function selectSameKindInBore(): void {
  const firstId = selectedDeviceIdList.value[0]
  const anchor = firstId ? devices.value.find(d => d.id === firstId) : filteredDevices.value[0]
  if (!anchor) return
  const matched = filteredDevices.value
    .filter(d => d.kind === anchor.kind && d.boreId === anchor.boreId)
    .map(d => d.id)
  if (matched.length > 0) {
    multiSelectMode.value = true
    emit('selectDevices', matched)
  }
}
</script>

<template>
  <section
    aria-label="场景层级大纲树"
    class="flex flex-col border-0 border-b border-solid border-[var(--ide-border)] shrink-0"
    :class="treeExpanded ? 'h-[38%] min-h-[180px] max-h-[48%]' : 'h-auto'"
  >
    <!-- 大纲标题栏 -->
    <div class="px-3 py-2 bg-[var(--ide-subbar)] border-0 border-b border-solid border-[var(--ide-border-subtle)] flex items-center justify-between gap-2 shrink-0">
      <button
        type="button"
        class="bg-transparent border-0 p-0 cursor-pointer flex items-center gap-1.5 text-[12px] font-600 text-[var(--ide-text)]"
        :aria-expanded="treeExpanded"
        @click="treeExpanded = !treeExpanded"
      >
        <StudioIcon :name="treeExpanded ? 'chevron-down' : 'chevron-right'" :size="13" />
        <span>场景大纲</span>
      </button>
      <span class="text-[11px] text-[var(--ide-text-muted)] tabular">
        {{ doc.tunnel.bores.length }}洞 · {{ doc.facilities.length }}设施 · {{ devices.length }}设备
      </span>
    </div>

    <template v-if="treeExpanded">
      <!-- 隧道群切换下拉栏（按 A -> D 路线顺序快速切换单座隧道或相邻连接段） -->
      <div class="px-2.5 py-2 border-0 border-b border-solid border-[var(--ide-border-subtle)] bg-[#0f1624] space-y-1.5 shrink-0">
        <div class="flex items-center justify-between gap-1 text-[11px] text-[var(--ide-text-muted)]">
          <span class="font-600 text-atlas-accent truncate">
            {{ doc.group?.name || '隧道群' }}（{{ Math.max(1, groupTunnels.length) }}座）
          </span>
          <div class="flex items-center gap-1 shrink-0">
            <button
              type="button"
              class="px-1.5 py-0.5 rounded bg-[#2d2412] hover:bg-[#463618] border border-solid border-[#f59e0b]/45 text-[#fcd38d] hover:text-white text-[11px] font-600 cursor-pointer transition-colors"
              title="沿线采样 Cesium 真实地形，检测破土穿模并一键标定安全埋深高程"
              @click="emit('calibrateTerrain')"
            >
              埋深防穿模
            </button>
            <button
              v-if="groupTunnels.length > 1"
              type="button"
              class="px-1.5 py-0.5 rounded bg-[#0f3a2c] hover:bg-[#14523e] border border-solid border-[#38e8c6]/45 text-[#8ef7e0] hover:text-white text-[11px] font-600 cursor-pointer transition-colors"
              title="消除相邻隧道间高程跳变与洞身波浪起伏，按平缓纵坡顺平整个隧道群"
              @click="emit('smoothGroupVertical')"
            >
              顺平纵坡
            </button>
            <button
              type="button"
              class="px-1.5 py-0.5 rounded bg-atlas-accent/20 hover:bg-atlas-accent/34 border border-solid border-atlas-accent/40 text-atlas-accent hover:text-white text-[11px] font-600 cursor-pointer transition-colors"
              title="向隧道群新增一座隧道（支持按 0m/400m/800m 续接或独立录入起止经纬度）"
              @click="emit('addTunnel')"
            >
              + 新增隧道
            </button>
            <button
              v-if="groupTunnels.length > 1 && selection.kind !== 'connector'"
              type="button"
              class="studio-tree-action studio-tree-action--danger"
              title="从隧道群删除当前隧道"
              aria-label="删除当前隧道"
              @click="emit('removeTunnel', activeTunnelId)"
            >
              <StudioIcon name="trash" :size="11" />
            </button>
          </div>
        </div>

        <el-select
          size="small"
          class="w-full"
          :model-value="activeDropdownKey"
          placeholder="选择要编辑的隧道或连接段"
          @update:model-value="(val: unknown) => typeof val === 'string' && handleDropdownChange(val)"
        >
          <el-option
            v-for="opt in groupDropdownItems"
            :key="opt.value"
            :value="opt.value"
            :label="opt.label"
          >
            <div class="flex items-center justify-between gap-2 w-full">
              <span
                class="truncate text-[12px]"
                :class="opt.kind === 'connector' ? 'pl-2 text-[#94a3b8]' : 'font-600'"
              >
                {{ opt.label }}
              </span>
              <span class="text-[11px] text-[#7c93b0] shrink-0 tabular">
                {{ opt.meta }}
              </span>
            </div>
          </el-option>
        </el-select>
      </div>

      <!-- 大纲搜索框（对标 Realibox 右上角搜索） -->
      <div class="px-2.5 py-2 border-0 border-b border-solid border-[var(--ide-border-subtle)] shrink-0">
        <div class="relative flex items-center">
          <StudioIcon
            name="search"
            :size="12"
            class="absolute left-2.5 text-[var(--ide-text-muted)] pointer-events-none"
          />
          <input
            v-model="searchQuery"
            type="search"
            placeholder="搜索节点名称、编号或桩号…"
            aria-label="搜索场景大纲节点"
            class="w-full h-[27px] pl-7 pr-6 rounded-[6px] bg-atlas-raised border border-solid border-atlas-line text-[12px] text-[var(--ide-text)] placeholder:text-[var(--ide-text-muted)] box-border"
          />
          <button
            v-if="searchQuery"
            type="button"
            class="absolute right-1 w-5 h-5 rounded flex items-center justify-center bg-transparent border-0 text-[var(--ide-text-muted)] hover:text-white cursor-pointer"
            aria-label="清空大纲搜索"
            @click="searchQuery = ''"
          >
            <StudioIcon name="x" :size="11" />
          </button>
        </div>
      </div>

      <!-- 树形层级列表 -->
      <div ref="treeScrollRef" class="flex-1 overflow-y-auto studio-scroll px-1.5 py-1.5 space-y-0.5 min-h-0">
        <div
          v-if="!hasAnyMatch"
          class="px-3 py-4 text-center space-y-1.5"
        >
          <p class="m-0 text-[12px] text-[var(--ide-text-muted)]">
            未找到匹配「{{ searchQuery }}」的场景节点
          </p>
          <button
            type="button"
            class="studio-tool-btn studio-tool-btn--outlined mx-auto"
            @click="searchQuery = ''"
          >
            清空筛选
          </button>
        </div>

        <ul v-else class="m-0 p-0 list-none space-y-0.5">
          <!-- 根节点：隧道本体（含墙体衬砌配置） -->
          <template v-if="!normalizedQuery">
            <li>
              <button
                type="button"
                class="studio-tree-root"
                :class="{ 'is-selected': isSelected('tunnel') }"
                @click="emit('select', { kind: 'tunnel' })"
              >
                <span class="flex items-center gap-1.5 min-w-0">
                  <StudioIcon name="tunnel" :size="13" class="text-atlas-accent" />
                  <span class="studio-tree-root__title text-[12px] truncate" :title="doc.tunnel.name || '未命名隧道'">
                    {{ doc.tunnel.name || '未命名隧道' }}
                  </span>
                </span>
                <span class="text-[11px] text-[var(--ide-text-muted)] tabular shrink-0">
                  {{ doc.wall.visible ? `本体 · 墙${Math.round(doc.wall.opacity * 100)}%` : '本体 · 透视' }}
                </span>
              </button>
            </li>
          </template>

          <!-- 分组：洞筒 -->
          <li v-if="filteredBores.length > 0" class="pt-0.5">
            <button
              type="button"
              class="studio-tree-group"
              :aria-expanded="openBranches.bores"
              @click="openBranches.bores = !openBranches.bores"
            >
              <span class="flex items-center gap-1">
                <StudioIcon :name="openBranches.bores ? 'chevron-down' : 'chevron-right'" :size="11" />
                <span>洞筒与车道</span>
              </span>
              <span class="tabular">{{ filteredBores.length }}</span>
            </button>

            <ul v-if="openBranches.bores" class="m-0 p-0 pl-3 list-none space-y-0.5 mt-0.5">
              <li v-for="bore in filteredBores" :key="bore.id" :data-node-key="`bore:${bore.id}`">
                <button
                  type="button"
                  class="studio-tree-root studio-tree-root--slim"
                  :class="{ 'is-selected': isSelected('bore', bore.id) }"
                  @click="emit('select', { kind: 'bore', id: bore.id })"
                >
                  <span class="flex items-center gap-1.5 min-w-0">
                    <StudioIcon name="bore" :size="12" class="text-atlas-ok" />
                    <span class="text-[12px] truncate" :title="bore.name">{{ bore.name }}</span>
                  </span>
                  <span class="text-[11px] text-[var(--ide-text-muted)] tabular shrink-0">
                    {{ getBoreDirectionLabel(bore.direction) }}·{{ bore.laneCount }}道
                  </span>
                </button>
              </li>
            </ul>
          </li>

          <!-- 分组：土建设施 -->
          <li v-if="filteredFacilities.length > 0" class="pt-0.5">
            <button
              type="button"
              class="studio-tree-group"
              :aria-expanded="openBranches.facilities"
              @click="openBranches.facilities = !openBranches.facilities"
            >
              <span class="flex items-center gap-1">
                <StudioIcon :name="openBranches.facilities ? 'chevron-down' : 'chevron-right'" :size="11" />
                <span>土建设施</span>
              </span>
              <span class="tabular">{{ filteredFacilities.length }}</span>
            </button>

            <ul v-if="openBranches.facilities" class="m-0 p-0 pl-3 list-none space-y-0.5 mt-0.5">
              <li
                v-for="item in filteredFacilities"
                :key="item.id"
                :data-node-key="`facility:${item.id}`"
                class="studio-tree-item"
                :class="{ 'is-selected': isSelected('facility', item.id) }"
              >
                <button
                  type="button"
                  class="flex-1 min-w-0 h-[27px] px-2 bg-transparent border-0 cursor-pointer flex items-center gap-1.5 text-left text-inherit"
                  @click="emit('select', { kind: 'facility', id: item.id })"
                >
                  <StudioIcon
                    :name="facilityIconName(item.type)"
                    :size="13"
                    class="shrink-0"
                    :style="{ color: facilityAccentColor(item.type) }"
                  />
                  <span
                    class="text-[12px] truncate"
                    :class="{ 'opacity-45 line-through': !item.visible }"
                    :title="item.name"
                  >
                    {{ item.name }}
                  </span>
                </button>

                <div class="studio-tree-actions">
                  <button
                    type="button"
                    class="studio-tree-action"
                    :aria-label="`定位到 ${item.name}`"
                    title="定位"
                    @click="emit('focusFacility', item.id)"
                  >
                    <StudioIcon name="crosshair" :size="12" />
                  </button>
                  <button
                    type="button"
                    class="studio-tree-action"
                    :aria-label="`${item.visible ? '隐藏' : '显示'} ${item.name}`"
                    :title="item.visible ? '隐藏' : '显示'"
                    @click="emit('toggleFacilityVisible', item.id, !item.visible)"
                  >
                    <StudioIcon :name="item.visible ? 'eye' : 'eye-off'" :size="12" />
                  </button>
                  <button
                    type="button"
                    class="studio-tree-action studio-tree-action--danger"
                    :aria-label="`删除 ${item.name}`"
                    title="删除"
                    @click="emit('removeFacility', item.id)"
                  >
                    <StudioIcon name="trash" :size="12" />
                  </button>
                </div>
              </li>
            </ul>
          </li>

          <!-- 分组：机电设备 -->
          <li v-if="filteredDevices.length > 0" class="pt-0.5">
            <div class="flex items-center gap-1">
              <button
                type="button"
                class="studio-tree-group flex-1"
                :aria-expanded="openBranches.devices"
                @click="openBranches.devices = !openBranches.devices"
              >
                <span class="flex items-center gap-1">
                  <StudioIcon :name="openBranches.devices ? 'chevron-down' : 'chevron-right'" :size="11" />
                  <span>机电设备</span>
                  <span
                    v-if="selectedDeviceIdList.length > 1"
                    class="px-1.5 py-0 rounded bg-atlas-accent/25 text-atlas-accent text-[11px] font-600"
                  >
                    已选 {{ selectedDeviceIdList.length }}
                  </span>
                </span>
                <span class="tabular">{{ filteredDevices.length }}</span>
              </button>
              <button
                v-if="filteredDevices.length > 1"
                type="button"
                class="px-2 py-0.5 rounded border border-solid text-[11px] cursor-pointer shrink-0 transition-colors"
                :class="
                  multiSelectMode
                    ? 'bg-atlas-accent/28 border-atlas-accent/70 text-white font-600'
                    : 'bg-white/5 hover:bg-atlas-accent/22 border-white/12 text-[var(--ide-text-muted)] hover:text-white'
                "
                :title="multiSelectMode ? '退出多选模式' : '开启多选编辑，直接勾选多台设备批量修改位置与朝向'"
                @click.stop="toggleMultiSelectMode"
              >
                {{ multiSelectMode ? '完成多选' : '多选编辑' }}
              </button>
            </div>

            <!-- 多选模式快捷操作条（全选 / 选同类 / 清空 / 批量删除） -->
            <div
              v-if="(multiSelectMode || selectedDeviceIdList.length > 1) && openBranches.devices"
              class="ml-3 mt-1 mb-1 px-2 py-1 rounded-[6px] bg-[#131b2b] border border-solid border-atlas-accent/30 flex items-center justify-between gap-1 text-[11px]"
            >
              <span class="text-atlas-accent tabular shrink-0">
                已选 {{ selectedDeviceIdList.length }}/{{ filteredDevices.length }}
              </span>
              <div class="flex items-center gap-1">
                <button
                  type="button"
                  class="px-1.5 py-0.5 rounded bg-white/6 hover:bg-white/14 border-0 text-[11px] text-[var(--ide-text)] cursor-pointer"
                  @click="selectAllFilteredDevices"
                >
                  全选
                </button>
                <button
                  type="button"
                  class="px-1.5 py-0.5 rounded bg-white/6 hover:bg-white/14 border-0 text-[11px] text-[var(--ide-text)] cursor-pointer"
                  title="勾选与当前设备同洞筒的全部同类设备"
                  @click="selectSameKindInBore"
                >
                  选同类
                </button>
                <button
                  type="button"
                  class="px-1.5 py-0.5 rounded bg-white/6 hover:bg-white/14 border-0 text-[11px] text-[var(--ide-text-muted)] hover:text-white cursor-pointer"
                  @click="emit('selectDevices', [])"
                >
                  清空
                </button>
                <button
                  type="button"
                  :disabled="selectedDeviceIdList.length === 0"
                  class="px-1.5 py-0.5 rounded border-0 text-[11px] font-600 transition-colors"
                  :class="
                    selectedDeviceIdList.length > 0
                      ? 'bg-atlas-danger/25 hover:bg-atlas-danger/45 text-atlas-danger cursor-pointer'
                      : 'bg-white/4 text-white/25 cursor-not-allowed'
                  "
                  title="批量删除已勾选设备（可点击提示条撤销）"
                  @click="emit('removeDevicesBatch', [...selectedDeviceIdList])"
                >
                  删除
                </button>
              </div>
            </div>

            <ul v-if="openBranches.devices" class="m-0 p-0 pl-3 list-none space-y-0.5 mt-0.5">
              <li
                v-for="item in filteredDevices"
                :key="item.id"
                :data-node-key="`device:${item.id}`"
                class="studio-tree-item"
                :class="{ 'is-selected': isSelected('device', item.id) }"
              >
                <button
                  type="button"
                  class="flex-1 min-w-0 h-[27px] px-2 bg-transparent border-0 cursor-pointer flex items-center justify-between gap-1.5 text-left text-inherit"
                  :title="multiSelectMode ? '点击勾选或取消勾选' : '点击单选；可点右上角「多选编辑」批量勾选'"
                  @click="handleDeviceClick(item.id, $event)"
                >
                  <span class="flex items-center gap-1.5 min-w-0">
                    <span
                      v-if="multiSelectMode || selectedDeviceIdList.length > 1"
                      class="w-3.5 h-3.5 rounded-[4px] border border-solid flex items-center justify-center shrink-0 transition-colors"
                      :class="
                        isSelected('device', item.id)
                          ? 'bg-atlas-accent border-[#5aa0ff] text-white'
                          : 'bg-atlas-shell border-white/25 text-transparent'
                      "
                      aria-hidden="true"
                    >
                      <StudioIcon name="check" :size="10" />
                    </span>
                    <StudioIcon
                      :name="deviceIconName(item.kind)"
                      :size="13"
                      class="shrink-0"
                      :style="{ color: deviceCategoryColor(DEVICE_CATALOG[item.kind]?.category ?? 'monitoring') }"
                    />
                    <span
                      class="text-[12px] truncate"
                      :class="{ 'opacity-45 line-through': !item.visible }"
                      :title="`${item.name} (${item.code})`"
                    >
                      {{ item.name }}
                    </span>
                  </span>
                  <span class="text-[11px] text-[var(--ide-text-muted)] tabular shrink-0">
                    {{ deviceChainageLabel(item.boreId, item.station) }}
                  </span>
                </button>

                <div class="studio-tree-actions">
                  <button
                    type="button"
                    class="studio-tree-action"
                    :aria-label="`定位到设备 ${item.name}`"
                    title="定位"
                    @click="emit('focusDevice', item.id)"
                  >
                    <StudioIcon name="crosshair" :size="12" />
                  </button>
                  <button
                    type="button"
                    class="studio-tree-action"
                    :aria-label="`${item.visible ? '隐藏' : '显示'}设备 ${item.name}`"
                    :title="item.visible ? '隐藏' : '显示'"
                    @click="emit('toggleDeviceVisible', item.id, !item.visible)"
                  >
                    <StudioIcon :name="item.visible ? 'eye' : 'eye-off'" :size="12" />
                  </button>
                  <button
                    type="button"
                    class="studio-tree-action studio-tree-action--danger"
                    :aria-label="`删除设备 ${item.name}`"
                    title="删除"
                    @click="emit('removeDevice', item.id)"
                  >
                    <StudioIcon name="trash" :size="12" />
                  </button>
                </div>
              </li>
            </ul>
          </li>
        </ul>
      </div>
    </template>
  </section>
</template>
