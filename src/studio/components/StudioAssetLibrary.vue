<script setup lang="ts">
import { computed, ref } from 'vue'
import type { FacilityType, TunnelSceneDocument } from '../schema/tunnelSchema'
import type { SelectionTarget } from '../store/useTunnelStudioStore'
import type { DeviceKind } from '../devices/deviceSchema'
import { DEVICE_CATALOG_LIST, DEVICE_CATEGORIES } from '../devices/deviceCatalog'
import { FACILITY_CATEGORIES, FACILITY_LIST } from '../registry/facilityRegistry'
import StudioIcon, { type StudioIconName } from './StudioIcon.vue'
import { deviceCategoryIconName, deviceIconName, facilityCategoryIconName, facilityIconName } from './studioIcons'
import { deviceCategoryColor, facilityAccentColor, facilityCategoryColor } from './studioTone'

type RailTab = 'facilities' | 'devices' | 'structure'

const props = defineProps<{
  doc: TunnelSceneDocument
  drawerOpen: boolean
  targetBoreId: 'auto' | string
}>()

const emit = defineEmits<{
  toggleDrawer: [open: boolean]
  select: [target: SelectionTarget]
  'update:targetBoreId': [boreId: 'auto' | string]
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
    category: cat.key,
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
    category: cat.key,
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

</script>

<template>
  <aside
    aria-label="组件与设备资源库"
    class="flex min-h-0 shrink-0 bg-[var(--ide-panel)] border-0 border-r border-solid border-[var(--ide-border)]"
  >
    <!-- 极左侧 56px 竖向图标导航条（对标乐吾乐 & Realibox） -->
    <nav
      aria-label="资源分类导航"
      class="studio-rail w-[60px] shrink-0 bg-[var(--ide-rail)] border-0 border-r border-solid border-[var(--ide-border-subtle)] py-2 flex flex-col items-stretch gap-1"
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
        <StudioIcon :name="item.icon" :size="18" />
        <span class="studio-rail-btn__label">{{ item.label }}</span>
      </button>
    </nav>

    <!-- 二级资源面板（244px，可折叠） -->
    <div
      v-if="drawerOpen"
      class="w-[252px] max-w-[calc(100vw-64px)] flex flex-col min-h-0 overflow-hidden"
    >
      <!-- 面板标题与搜索 -->
      <div class="px-3 pt-2.5 pb-2.5 border-0 border-b border-solid border-[var(--ide-border-subtle)] space-y-2 shrink-0">
        <div class="flex items-center justify-between gap-2">
          <h2 class="m-0 flex items-center gap-1.5 text-[12.5px] font-600 text-[var(--ide-text)]">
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
            class="studio-search w-full h-[30px] pl-8 pr-7 rounded-[6px] bg-[#10151f] border border-solid border-[#273144] text-[12px] text-[var(--ide-text)] placeholder:text-[var(--ide-text-muted)] box-border"
          />
          <button
            v-if="searchQuery"
            type="button"
            class="studio-icon-btn absolute right-1.5 w-5 h-5"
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
              class="studio-group-btn"
              :aria-expanded="!collapsedGroups[group.key]"
              @click="toggleGroup(group.key)"
            >
              <span class="flex items-center gap-1.5 min-w-0">
                <StudioIcon
                  :name="collapsedGroups[group.key] ? 'chevron-right' : 'chevron-down'"
                  :size="11"
                  class="text-[var(--ide-text-muted)]"
                />
                <StudioIcon
                  :name="facilityCategoryIconName(group.category)"
                  :size="13"
                  :style="{ color: facilityCategoryColor(group.category) }"
                />
                <span class="truncate">{{ group.label }}</span>
              </span>
              <span class="studio-count">{{ group.items.length }}</span>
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
                  class="studio-asset-tile__icon"
                  :style="{ '--tile-accent': facilityAccentColor(item.type) }"
                >
                  <StudioIcon :name="facilityIconName(item.type)" :size="19" />
                </span>
                <span class="studio-asset-tile__label">{{ item.shortLabel }}</span>
                <span class="studio-asset-tile__add" aria-hidden="true">
                  <StudioIcon name="plus" :size="10" />
                </span>
              </button>
            </div>
          </section>
        </template>

        <!-- 2. 机电设备库（按专业分组的图标卡片网格） -->
        <template v-else-if="activeRail === 'devices'">
          <!-- 当前布设洞筒切换器：支持「跟随视角」或手动锁定到指定洞筒 -->
          <div class="p-2 rounded-[7px] bg-[#10151f] border border-solid border-[#252f42] space-y-1.5">
            <div class="flex items-center justify-between gap-1">
              <span class="text-[11px] font-600 text-[var(--ide-text-secondary)]">当前布设洞筒</span>
              <span class="text-[10px] text-[var(--ide-text-muted)]">
                {{ targetBoreId === 'auto' ? '跟随 3D 视角' : '已锁定目标洞' }}
              </span>
            </div>
            <div class="flex flex-wrap gap-1">
              <button
                type="button"
                class="px-2 py-1 rounded-[5px] text-[11px] border border-solid cursor-pointer transition"
                :class="
                  targetBoreId === 'auto'
                    ? 'bg-[#2b74ff]/24 border-[#4ea8ff]/65 text-white font-600'
                    : 'bg-white/4 border-white/10 text-[var(--ide-text-muted)] hover:bg-white/10'
                "
                @click="emit('update:targetBoreId', 'auto')"
              >
                跟随视角
              </button>
              <button
                v-for="bore in doc.tunnel.bores"
                :key="bore.id"
                type="button"
                class="px-2 py-1 rounded-[5px] text-[11px] border border-solid cursor-pointer transition truncate max-w-[105px]"
                :class="
                  targetBoreId === bore.id
                    ? 'bg-[#2b74ff]/24 border-[#4ea8ff]/65 text-white font-600'
                    : 'bg-white/4 border-white/10 text-[var(--ide-text-muted)] hover:bg-white/10'
                "
                :title="`点击锁定：后续新增设备均落入「${bore.name}」`"
                @click="emit('update:targetBoreId', bore.id)"
              >
                {{ bore.name }}
              </button>
            </div>
          </div>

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
              class="studio-group-btn"
              :aria-expanded="!collapsedGroups[group.key]"
              @click="toggleGroup(group.key)"
            >
              <span class="flex items-center gap-1.5 min-w-0">
                <StudioIcon
                  :name="collapsedGroups[group.key] ? 'chevron-right' : 'chevron-down'"
                  :size="11"
                  class="text-[var(--ide-text-muted)]"
                />
                <StudioIcon
                  :name="deviceCategoryIconName(group.category)"
                  :size="13"
                  :style="{ color: deviceCategoryColor(group.category) }"
                />
                <span class="truncate">{{ group.label }}</span>
              </span>
              <span class="studio-count">{{ group.items.length }}</span>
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
                  class="studio-asset-tile__icon"
                  :style="{ '--tile-accent': deviceCategoryColor(entry.category) }"
                >
                  <StudioIcon :name="deviceIconName(entry.kind)" :size="18" />
                </span>
                <span class="studio-asset-tile__label">{{ entry.shortLabel }}</span>
                <span class="studio-asset-tile__add" aria-hidden="true">
                  <StudioIcon name="plus" :size="10" />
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
                <span class="studio-asset-tile__icon" style="--tile-accent: #52b8ff">
                  <StudioIcon name="tunnel" :size="19" />
                </span>
                <span class="studio-asset-tile__label">隧道本体</span>
              </button>

              <button
                type="button"
                class="studio-asset-tile"
                @click="emit('select', { kind: 'wall' })"
              >
                <span class="studio-asset-tile__icon" style="--tile-accent: #aa96ff">
                  <StudioIcon name="wall" :size="19" />
                </span>
                <span class="studio-asset-tile__label">墙体衬砌</span>
              </button>

              <button
                type="button"
                class="studio-asset-tile"
                @click="emit('addBore')"
              >
                <span class="studio-asset-tile__icon" style="--tile-accent: #45d19e">
                  <StudioIcon name="plus" :size="19" />
                </span>
                <span class="studio-asset-tile__label">新增洞筒</span>
              </button>

              <button
                v-if="doc.tunnel.bores.length >= 2"
                type="button"
                class="studio-asset-tile"
                @click="emit('swapDirections')"
              >
                <span class="studio-asset-tile__icon" style="--tile-accent: #f0b15b">
                  <StudioIcon name="swap" :size="19" />
                </span>
                <span class="studio-asset-tile__label">互换上下行</span>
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
