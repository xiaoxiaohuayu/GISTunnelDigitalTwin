<script setup lang="ts">
import { computed, ref } from 'vue'
import type { FacilityType, TunnelSceneDocument } from '../schema/tunnelSchema'
import type { SelectionTarget } from '../store/useTunnelStudioStore'
import type { DeviceCategory, DeviceKind } from '../devices/deviceSchema'
import { DEVICE_CATALOG_LIST, DEVICE_CATEGORIES } from '../devices/deviceCatalog'
import { FACILITY_CATEGORIES, FACILITY_LIST } from '../registry/facilityRegistry'
import StudioIcon, { type StudioIconName } from './StudioIcon.vue'

type RailTab = 'facilities' | 'devices' | 'structure'

const props = defineProps<{
  doc: TunnelSceneDocument
  drawerOpen: boolean
}>()

const emit = defineEmits<{
  toggleDrawer: [open: boolean]
  select: [target: SelectionTarget]
  addBore: []
  swapDirections: []
  addFacility: [type: FacilityType]
  addDevice: [kind: DeviceKind]
}>()

const activeRail = ref<RailTab>('facilities')
const searchQuery = ref('')
const collapsedGroups = ref<Record<string, boolean>>({})

const RAIL_ITEMS: Array<{ key: RailTab; label: string; icon: StudioIconName }> = [
  { key: 'facilities', label: '设施', icon: 'layers' },
  { key: 'devices', label: '设备', icon: 'cpu' },
  { key: 'structure', label: '结构', icon: 'tunnel' },
]

function onRailClick(tab: RailTab): void {
  if (activeRail.value === tab) {
    emit('toggleDrawer', !props.drawerOpen)
  } else {
    activeRail.value = tab
    if (!props.drawerOpen) emit('toggleDrawer', true)
  }
}

function toggleGroup(key: string): void {
  collapsedGroups.value = {
    ...collapsedGroups.value,
    [key]: !collapsedGroups.value[key],
  }
}

const normalizedQuery = computed(() => searchQuery.value.trim().toLowerCase())

const facilityGroups = computed(() => {
  const q = normalizedQuery.value
  return FACILITY_CATEGORIES.map(cat => ({
    key: `fac-${cat.key}`,
    label: cat.label,
    items: FACILITY_LIST.filter(item => {
      if (item.category !== cat.key) return false
      if (!q) return true
      return (
        item.shortLabel.toLowerCase().includes(q) ||
        item.label.toLowerCase().includes(q) ||
        item.description.toLowerCase().includes(q)
      )
    }),
  })).filter(group => group.items.length > 0)
})

const deviceGroups = computed(() => {
  const q = normalizedQuery.value
  return DEVICE_CATEGORIES.map(cat => ({
    key: `dev-${cat.key}`,
    label: cat.label,
    items: DEVICE_CATALOG_LIST.filter(item => {
      if (item.category !== cat.key) return false
      if (!q) return true
      return (
        item.shortLabel.toLowerCase().includes(q) ||
        item.label.toLowerCase().includes(q) ||
        item.description.toLowerCase().includes(q)
      )
    }),
  })).filter(group => group.items.length > 0)
})

function facilityAccentColor(type: FacilityType): string {
  switch (type) {
    case 'rain_canopy':
      return '#6cbaff'
    case 'pedestrian_passage':
    case 'vehicle_passage':
    case 'connecting_passage':
      return '#45d19e'
    case 'parking_bay':
      return '#f0b15b'
    case 'portal_sign':
    case 'portal_traffic_sign':
      return '#aa96ff'
    default:
      return '#6cbaff'
  }
}

function deviceCategoryColor(category: DeviceCategory): string {
  switch (category) {
    case 'fire_safety':
      return '#f06e64'
    case 'traffic':
      return '#f0b15b'
    case 'ventilation':
      return '#52b8ff'
    case 'monitoring':
      return '#45d19e'
    default:
      return '#6cbaff'
  }
}
</script>

<template>
  <aside
    aria-label="组件与设备资源库"
    class="flex min-h-0 shrink-0 bg-[var(--ide-panel)] border-0 border-r border-solid border-[var(--ide-border)]"
  >
    <!-- 极左侧 56px 竖向图标导航条（对标乐吾乐 & Realibox） -->
    <nav
      aria-label="资源分类导航"
      class="w-[56px] shrink-0 bg-[var(--ide-rail)] border-0 border-r border-solid border-[var(--ide-border-subtle)] py-2.5 flex flex-col items-center gap-1.5"
    >
      <button
        v-for="item in RAIL_ITEMS"
        :key="item.key"
        type="button"
        class="studio-rail-btn"
        :class="{ 'studio-rail-btn--active': activeRail === item.key && drawerOpen }"
        :aria-pressed="activeRail === item.key && drawerOpen"
        :title="`${item.label}库（再次点击可折叠）`"
        @click="onRailClick(item.key)"
      >
        <StudioIcon :name="item.icon" :size="17" />
        <span>{{ item.label }}</span>
      </button>
    </nav>

    <!-- 二级资源面板（244px，可折叠） -->
    <div
      v-if="drawerOpen"
      class="w-[244px] max-w-[calc(100vw-60px)] flex flex-col min-h-0 overflow-hidden"
    >
      <!-- 面板标题与搜索 -->
      <div class="px-3 pt-2.5 pb-2.5 border-0 border-b border-solid border-[var(--ide-border-subtle)] space-y-2 shrink-0">
        <div class="flex items-center justify-between gap-2">
          <h2 class="m-0 text-[12.5px] font-600 text-[var(--ide-text)]">
            {{
              activeRail === 'facilities'
                ? '土建设施库'
                : activeRail === 'devices'
                  ? '机电设备库'
                  : '隧道结构快捷项'
            }}
          </h2>
          <button
            type="button"
            class="studio-tree-action"
            aria-label="收起左侧资源库"
            title="收起面板 ([)"
            @click="emit('toggleDrawer', false)"
          >
            <StudioIcon name="x" :size="13" />
          </button>
        </div>

        <div v-if="activeRail !== 'structure'" class="relative flex items-center">
          <StudioIcon
            name="search"
            :size="13"
            class="absolute left-2.5 text-[var(--ide-text-muted)] pointer-events-none"
          />
          <input
            v-model="searchQuery"
            type="search"
            :placeholder="activeRail === 'facilities' ? '搜索土建设施…' : '搜索机电设备…'"
            :aria-label="activeRail === 'facilities' ? '搜索土建设施' : '搜索机电设备'"
            class="w-full h-[30px] pl-8 pr-7 rounded-[6px] bg-[#10151f] border border-solid border-[#273144] text-[12px] text-[var(--ide-text)] placeholder:text-[var(--ide-text-muted)] box-border"
          />
          <button
            v-if="searchQuery"
            type="button"
            class="absolute right-1.5 w-5 h-5 rounded flex items-center justify-center bg-transparent border-0 text-[var(--ide-text-muted)] hover:text-white cursor-pointer"
            aria-label="清空搜索"
            @click="searchQuery = ''"
          >
            <StudioIcon name="x" :size="12" />
          </button>
        </div>
      </div>

      <!-- 资源列表主体 -->
      <div class="flex-1 overflow-y-auto studio-scroll p-2.5 space-y-3 min-h-0">
        <!-- 1. 土建设施库（图标卡片网格） -->
        <template v-if="activeRail === 'facilities'">
          <div
            v-if="facilityGroups.length === 0"
            class="px-3 py-6 text-center space-y-2 rounded-[8px] border border-dashed border-[var(--ide-border)]"
          >
            <p class="m-0 text-[12px] text-[var(--ide-text-muted)]">
              未找到匹配「{{ searchQuery }}」的设施
            </p>
            <button
              type="button"
              class="studio-tool-btn studio-tool-btn--outlined mx-auto"
              @click="searchQuery = ''"
            >
              清空搜索
            </button>
          </div>

          <section v-for="group in facilityGroups" :key="group.key" class="space-y-2">
            <button
              type="button"
              class="w-full px-1 py-0.5 bg-transparent border-0 cursor-pointer flex items-center justify-between text-[11.5px] font-600 text-[var(--ide-text-secondary)] hover:text-white"
              :aria-expanded="!collapsedGroups[group.key]"
              @click="toggleGroup(group.key)"
            >
              <span class="flex items-center gap-1">
                <StudioIcon
                  :name="collapsedGroups[group.key] ? 'chevron-right' : 'chevron-down'"
                  :size="12"
                />
                <span>{{ group.label }}</span>
              </span>
              <span class="text-[10.5px] text-[var(--ide-text-muted)] tabular">
                {{ group.items.length }}
              </span>
            </button>

            <div v-if="!collapsedGroups[group.key]" class="grid grid-cols-2 gap-1.5">
              <button
                v-for="item in group.items"
                :key="item.type"
                type="button"
                class="studio-asset-tile"
                :title="`${item.label}：${item.description}（点击添加到 3D 场景）`"
                @click="emit('addFacility', item.type)"
              >
                <span
                  class="w-9 h-9 rounded-[8px] bg-[#131926] border border-solid border-white/6 flex items-center justify-center"
                  :style="{ color: facilityAccentColor(item.type) }"
                >
                  <StudioIcon name="layers" :size="17" />
                </span>
                <span class="text-[11.5px] leading-tight text-center truncate w-full">
                  {{ item.shortLabel }}
                </span>
              </button>
            </div>
          </section>
        </template>

        <!-- 2. 机电设备库（按专业分组的图标卡片网格） -->
        <template v-else-if="activeRail === 'devices'">
          <div
            v-if="deviceGroups.length === 0"
            class="px-3 py-6 text-center space-y-2 rounded-[8px] border border-dashed border-[var(--ide-border)]"
          >
            <p class="m-0 text-[12px] text-[var(--ide-text-muted)]">
              未找到匹配「{{ searchQuery }}」的机电设备
            </p>
            <button
              type="button"
              class="studio-tool-btn studio-tool-btn--outlined mx-auto"
              @click="searchQuery = ''"
            >
              清空搜索
            </button>
          </div>

          <section v-for="group in deviceGroups" :key="group.key" class="space-y-2">
            <button
              type="button"
              class="w-full px-1 py-0.5 bg-transparent border-0 cursor-pointer flex items-center justify-between text-[11.5px] font-600 text-[var(--ide-text-secondary)] hover:text-white"
              :aria-expanded="!collapsedGroups[group.key]"
              @click="toggleGroup(group.key)"
            >
              <span class="flex items-center gap-1">
                <StudioIcon
                  :name="collapsedGroups[group.key] ? 'chevron-right' : 'chevron-down'"
                  :size="12"
                />
                <span>{{ group.label }}</span>
              </span>
              <span class="text-[10.5px] text-[var(--ide-text-muted)] tabular">
                {{ group.items.length }}
              </span>
            </button>

            <div v-if="!collapsedGroups[group.key]" class="grid grid-cols-2 gap-1.5">
              <button
                v-for="entry in group.items"
                :key="entry.kind"
                type="button"
                class="studio-asset-tile"
                :title="`${entry.label}：${entry.description}（点击添加到 3D 场景）`"
                @click="emit('addDevice', entry.kind)"
              >
                <span
                  class="w-9 h-9 rounded-[8px] bg-[#131926] border border-solid border-white/6 flex items-center justify-center"
                  :style="{ color: deviceCategoryColor(entry.category) }"
                >
                  <StudioIcon name="cpu" :size="16" />
                </span>
                <span class="text-[11.5px] leading-tight text-center truncate w-full">
                  {{ entry.shortLabel }}
                </span>
              </button>
            </div>
          </section>
        </template>

        <!-- 3. 隧道结构快捷入口 -->
        <template v-else>
          <section class="space-y-2">
            <div class="px-1 text-[11.5px] font-600 text-[var(--ide-text-secondary)]">
              核心结构编辑
            </div>
            <div class="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                class="studio-asset-tile"
                @click="emit('select', { kind: 'tunnel' })"
              >
                <span class="w-9 h-9 rounded-[8px] bg-[#131926] border border-solid border-white/6 flex items-center justify-center text-[#52b8ff]">
                  <StudioIcon name="tunnel" :size="17" />
                </span>
                <span class="text-[11.5px]">隧道本体</span>
              </button>

              <button
                type="button"
                class="studio-asset-tile"
                @click="emit('select', { kind: 'wall' })"
              >
                <span class="w-9 h-9 rounded-[8px] bg-[#131926] border border-solid border-white/6 flex items-center justify-center text-[#aa96ff]">
                  <StudioIcon name="wall" :size="17" />
                </span>
                <span class="text-[11.5px]">墙体衬砌</span>
              </button>

              <button
                type="button"
                class="studio-asset-tile"
                @click="emit('addBore')"
              >
                <span class="w-9 h-9 rounded-[8px] bg-[#131926] border border-solid border-white/6 flex items-center justify-center text-[#45d19e]">
                  <StudioIcon name="plus" :size="17" />
                </span>
                <span class="text-[11.5px]">新增洞筒</span>
              </button>

              <button
                v-if="doc.tunnel.bores.length >= 2"
                type="button"
                class="studio-asset-tile"
                @click="emit('swapDirections')"
              >
                <span class="w-9 h-9 rounded-[8px] bg-[#131926] border border-solid border-white/6 flex items-center justify-center text-[#f0b15b]">
                  <StudioIcon name="swap" :size="17" />
                </span>
                <span class="text-[11.5px]">互换上下行</span>
              </button>
            </div>
          </section>

          <p class="m-0 px-1 text-[11px] leading-relaxed text-[var(--ide-text-muted)]">
            提示：点击左侧卡片可直接添加设施或机电设备到 3D 场景，并在右侧「场景大纲」与「属性配置」中微调参数。
          </p>
        </template>
      </div>
    </div>
  </aside>
</template>
