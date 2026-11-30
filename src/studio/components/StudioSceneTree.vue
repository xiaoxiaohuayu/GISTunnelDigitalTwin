<script setup lang="ts">
import { computed, ref } from 'vue'
import type { TunnelSceneDocument } from '../schema/tunnelSchema'
import type { SelectionTarget } from '../store/useTunnelStudioStore'
import { FACILITY_REGISTRY } from '../registry/facilityRegistry'
import { DEVICE_CATALOG } from '../devices/deviceCatalog'
import { formatChainage, getBoreDirectionLabel } from '../geometry/alignmentMath'
import StudioIcon from './StudioIcon.vue'

const props = defineProps<{
  doc: TunnelSceneDocument
  selection: SelectionTarget
}>()

const emit = defineEmits<{
  select: [target: SelectionTarget]
  toggleFacilityVisible: [facilityId: string, visible: boolean]
  focusFacility: [facilityId: string]
  removeFacility: [facilityId: string]
  toggleDeviceVisible: [deviceId: string, visible: boolean]
  focusDevice: [deviceId: string]
  removeDevice: [deviceId: string]
}>()

const searchQuery = ref('')
const treeExpanded = ref(true)
const openBranches = ref({
  bores: true,
  facilities: true,
  devices: true,
})

const normalizedQuery = computed(() => searchQuery.value.trim().toLowerCase())
const devices = computed(() => props.doc.devices ?? [])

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

function isSelected(kind: SelectionTarget['kind'], id?: string): boolean {
  if (props.selection.kind !== kind) return false
  if (kind === 'tunnel' || kind === 'wall') return true
  return 'id' in props.selection && props.selection.id === id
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
            class="w-full h-[27px] pl-7 pr-6 rounded-[6px] bg-[#10151f] border border-solid border-[#252f42] text-[11.5px] text-[var(--ide-text)] placeholder:text-[var(--ide-text-muted)] box-border"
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
      <div class="flex-1 overflow-y-auto studio-scroll px-1.5 py-1.5 space-y-0.5 min-h-0">
        <div
          v-if="!hasAnyMatch"
          class="px-3 py-4 text-center space-y-1.5"
        >
          <p class="m-0 text-[11.5px] text-[var(--ide-text-muted)]">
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
          <!-- 根节点：隧道本体 & 墙体 -->
          <template v-if="!normalizedQuery">
            <li>
              <button
                type="button"
                class="w-full h-[28px] px-2 rounded-[6px] border-0 cursor-pointer flex items-center justify-between gap-2 text-left transition-colors"
                :class="
                  isSelected('tunnel')
                    ? 'bg-[var(--ide-surface-active)] text-white font-500'
                    : 'bg-transparent text-[var(--ide-text-secondary)] hover:bg-[var(--ide-surface)] hover:text-white'
                "
                @click="emit('select', { kind: 'tunnel' })"
              >
                <span class="flex items-center gap-1.5 min-w-0">
                  <StudioIcon name="tunnel" :size="13" class="text-[#52b8ff]" />
                  <span class="text-[12px] truncate" :title="doc.tunnel.name || '未命名隧道'">
                    {{ doc.tunnel.name || '未命名隧道' }}
                  </span>
                </span>
                <span class="text-[10.5px] text-[var(--ide-text-muted)] shrink-0">本体</span>
              </button>
            </li>

            <li>
              <button
                type="button"
                class="w-full h-[28px] px-2 rounded-[6px] border-0 cursor-pointer flex items-center justify-between gap-2 text-left transition-colors"
                :class="
                  isSelected('wall')
                    ? 'bg-[var(--ide-surface-active)] text-white font-500'
                    : 'bg-transparent text-[var(--ide-text-secondary)] hover:bg-[var(--ide-surface)] hover:text-white'
                "
                @click="emit('select', { kind: 'wall' })"
              >
                <span class="flex items-center gap-1.5 min-w-0">
                  <StudioIcon name="wall" :size="13" class="text-[#aa96ff]" />
                  <span class="text-[12px] truncate">隧道墙体与衬砌</span>
                </span>
                <span class="text-[10.5px] text-[var(--ide-text-muted)] tabular shrink-0">
                  {{ doc.wall.visible ? `${Math.round(doc.wall.opacity * 100)}%` : '透视' }}
                </span>
              </button>
            </li>
          </template>

          <!-- 分组：洞筒 -->
          <li v-if="filteredBores.length > 0" class="pt-0.5">
            <button
              type="button"
              class="w-full h-[24px] px-1.5 rounded-[5px] bg-transparent border-0 cursor-pointer flex items-center justify-between text-[11px] font-600 text-[var(--ide-text-muted)] hover:text-[var(--ide-text-secondary)]"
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
              <li v-for="bore in filteredBores" :key="bore.id">
                <button
                  type="button"
                  class="w-full h-[27px] px-2 rounded-[6px] border-0 cursor-pointer flex items-center justify-between gap-2 text-left transition-colors"
                  :class="
                    isSelected('bore', bore.id)
                      ? 'bg-[var(--ide-surface-active)] text-white font-500'
                      : 'bg-transparent text-[var(--ide-text-secondary)] hover:bg-[var(--ide-surface)] hover:text-white'
                  "
                  @click="emit('select', { kind: 'bore', id: bore.id })"
                >
                  <span class="flex items-center gap-1.5 min-w-0">
                    <StudioIcon name="bore" :size="12" class="text-[#45d19e]" />
                    <span class="text-[12px] truncate" :title="bore.name">{{ bore.name }}</span>
                  </span>
                  <span class="text-[10.5px] text-[var(--ide-text-muted)] tabular shrink-0">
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
              class="w-full h-[24px] px-1.5 rounded-[5px] bg-transparent border-0 cursor-pointer flex items-center justify-between text-[11px] font-600 text-[var(--ide-text-muted)] hover:text-[var(--ide-text-secondary)]"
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
                class="group rounded-[6px] flex items-center gap-0.5 pr-1 transition-colors"
                :class="
                  isSelected('facility', item.id)
                    ? 'bg-[var(--ide-surface-active)] text-white'
                    : 'text-[var(--ide-text-secondary)] hover:bg-[var(--ide-surface)] hover:text-white'
                "
              >
                <button
                  type="button"
                  class="flex-1 min-w-0 h-[27px] px-2 bg-transparent border-0 cursor-pointer flex items-center gap-1.5 text-left text-inherit"
                  @click="emit('select', { kind: 'facility', id: item.id })"
                >
                  <StudioIcon name="layers" :size="12" class="text-[#6cbaff] shrink-0" />
                  <span
                    class="text-[12px] truncate"
                    :class="{ 'opacity-45 line-through': !item.visible }"
                    :title="item.name"
                  >
                    {{ item.name }}
                  </span>
                </button>

                <div class="flex items-center shrink-0 opacity-70 group-hover:opacity-100 focus-within:opacity-100">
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
            <button
              type="button"
              class="w-full h-[24px] px-1.5 rounded-[5px] bg-transparent border-0 cursor-pointer flex items-center justify-between text-[11px] font-600 text-[var(--ide-text-muted)] hover:text-[var(--ide-text-secondary)]"
              :aria-expanded="openBranches.devices"
              @click="openBranches.devices = !openBranches.devices"
            >
              <span class="flex items-center gap-1">
                <StudioIcon :name="openBranches.devices ? 'chevron-down' : 'chevron-right'" :size="11" />
                <span>机电设备</span>
              </span>
              <span class="tabular">{{ filteredDevices.length }}</span>
            </button>

            <ul v-if="openBranches.devices" class="m-0 p-0 pl-3 list-none space-y-0.5 mt-0.5">
              <li
                v-for="item in filteredDevices"
                :key="item.id"
                class="group rounded-[6px] flex items-center gap-0.5 pr-1 transition-colors"
                :class="
                  isSelected('device', item.id)
                    ? 'bg-[var(--ide-surface-active)] text-white'
                    : 'text-[var(--ide-text-secondary)] hover:bg-[var(--ide-surface)] hover:text-white'
                "
              >
                <button
                  type="button"
                  class="flex-1 min-w-0 h-[27px] px-2 bg-transparent border-0 cursor-pointer flex items-center justify-between gap-1.5 text-left text-inherit"
                  @click="emit('select', { kind: 'device', id: item.id })"
                >
                  <span class="flex items-center gap-1.5 min-w-0">
                    <StudioIcon name="cpu" :size="12" class="text-[#f0b15b] shrink-0" />
                    <span
                      class="text-[12px] truncate"
                      :class="{ 'opacity-45 line-through': !item.visible }"
                      :title="`${item.name} (${item.code})`"
                    >
                      {{ item.name }}
                    </span>
                  </span>
                  <span class="text-[10px] text-[var(--ide-text-muted)] tabular shrink-0">
                    {{ deviceChainageLabel(item.boreId, item.station) }}
                  </span>
                </button>

                <div class="flex items-center shrink-0 opacity-70 group-hover:opacity-100 focus-within:opacity-100">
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
