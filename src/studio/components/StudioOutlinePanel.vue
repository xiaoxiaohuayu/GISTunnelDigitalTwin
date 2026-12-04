<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { FacilityType, TunnelSceneDocument } from '../schema/tunnelSchema'
import type { SelectionTarget } from '../store/useTunnelStudioStore'
import type { DeviceCategory, DeviceKind } from '../devices/deviceSchema'
import { DEVICE_CATALOG, DEVICE_CATALOG_LIST, DEVICE_CATEGORIES } from '../devices/deviceCatalog'
import { FACILITY_CATEGORIES, FACILITY_LIST, FACILITY_REGISTRY } from '../registry/facilityRegistry'
import { formatChainage, getBoreDirectionLabel } from '../geometry/alignmentMath'
import StudioIcon from './StudioIcon.vue'

const props = defineProps<{
  doc: TunnelSceneDocument
  selection: SelectionTarget
}>()

const emit = defineEmits<{
  select: [target: SelectionTarget]
  addBore: []
  swapDirections: []
  addFacility: [type: FacilityType]
  toggleFacilityVisible: [facilityId: string, visible: boolean]
  focusFacility: [facilityId: string]
  duplicateFacility: [facilityId: string]
  removeFacility: [facilityId: string]
  addDevice: [kind: DeviceKind]
  toggleDeviceVisible: [deviceId: string, visible: boolean]
  focusDevice: [deviceId: string]
  removeDevice: [deviceId: string]
}>()

const activeTab = ref<'structure' | 'devices'>('structure')
const activeDeviceCategory = ref<DeviceCategory>('fire_safety')
const searchQuery = ref('')
const paletteExpanded = ref(true)

watch(
  () => props.selection.kind,
  kind => {
    if (kind === 'device') activeTab.value = 'devices'
    else if (kind === 'facility' || kind === 'bore' || kind === 'tunnel' || kind === 'wall') {
      activeTab.value = 'structure'
    }
  },
)

const normalizedQuery = computed(() => searchQuery.value.trim().toLowerCase())
const devices = computed(() => props.doc.devices ?? [])

const filteredBores = computed(() => {
  const q = normalizedQuery.value
  if (!q) return props.doc.tunnel.bores
  return props.doc.tunnel.bores.filter(
    bore =>
      bore.name.toLowerCase().includes(q) ||
      getBoreDirectionLabel(bore.direction).toLowerCase().includes(q),
  )
})

const groupedFacilities = computed(() => {
  const q = normalizedQuery.value
  return FACILITY_CATEGORIES.map(category => ({
    ...category,
    items: props.doc.facilities.filter(item => {
      if (FACILITY_REGISTRY[item.type]?.category !== category.key) return false
      if (!q) return true
      const label = FACILITY_REGISTRY[item.type]?.shortLabel ?? ''
      return item.name.toLowerCase().includes(q) || label.toLowerCase().includes(q)
    }),
  }))
})

const matchedFacilityCount = computed(() =>
  groupedFacilities.value.reduce((sum, group) => sum + group.items.length, 0),
)

const groupedDevices = computed(() => {
  const q = normalizedQuery.value
  return DEVICE_CATEGORIES.map(category => ({
    ...category,
    items: devices.value.filter(item => {
      if (DEVICE_CATALOG[item.kind]?.category !== category.key) return false
      if (!q) return true
      const spec = DEVICE_CATALOG[item.kind]
      const chainage = deviceChainageLabel(item.boreId, item.station).toLowerCase()
      return (
        item.name.toLowerCase().includes(q) ||
        item.code.toLowerCase().includes(q) ||
        (spec?.shortLabel.toLowerCase().includes(q) ?? false) ||
        chainage.includes(q)
      )
    }),
  }))
})

const matchedDeviceCount = computed(() =>
  groupedDevices.value.reduce((sum, group) => sum + group.items.length, 0),
)

const catalogForActiveCategory = computed(() =>
  DEVICE_CATALOG_LIST.filter(item => item.category === activeDeviceCategory.value),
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

function clearSearch(): void {
  searchQuery.value = ''
}
</script>

<template>
  <aside
    aria-label="场景层级大纲与资源库"
    class="studio-panel rounded-[10px] w-[304px] max-w-[calc(100vw-24px)] shrink-0 flex flex-col min-h-0 overflow-hidden"
  >
    <!-- 顶栏与双页签切换 -->
    <div class="studio-panel-header px-3.5 pt-3 pb-2.5 space-y-2.5 shrink-0">
      <div class="flex items-center justify-between gap-2">
        <h2 class="studio-panel-title">场景层级大纲</h2>
        <span class="text-[11px] text-twin-muted tabular shrink-0">
          {{ doc.tunnel.bores.length }} 洞 · {{ doc.facilities.length }} 设施 · {{ devices.length }} 设备
        </span>
      </div>

      <!-- 双页签 -->
      <div
        role="tablist"
        aria-label="大纲分类"
        class="grid grid-cols-2 gap-1 p-1 rounded-[10px] bg-[#070d20]/70 border border-solid border-atlas-accent/18"
      >
        <button
          type="button"
          role="tab"
          :aria-selected="activeTab === 'structure'"
          class="py-1.5 px-2 text-[12px] rounded-[6px] border-0 cursor-pointer flex items-center justify-center gap-1.5 transition-colors"
          :class="
            activeTab === 'structure'
              ? 'bg-gradient-to-r from-[#2e7ed6]/85 to-[#5f7be8]/75 text-white font-600 shadow-[0_2px_10px_rgba(76,166,255,0.28)]'
              : 'bg-transparent text-twin-muted hover:text-twin-ink'
          "
          @click="activeTab = 'structure'"
        >
          <StudioIcon name="layers" :size="13" />
          <span>结构与设施</span>
        </button>
        <button
          type="button"
          role="tab"
          :aria-selected="activeTab === 'devices'"
          class="py-1.5 px-2 text-[12px] rounded-[6px] border-0 cursor-pointer flex items-center justify-center gap-1.5 transition-colors"
          :class="
            activeTab === 'devices'
              ? 'bg-gradient-to-r from-[#2e7ed6]/85 to-[#5f7be8]/75 text-white font-600 shadow-[0_2px_10px_rgba(76,166,255,0.28)]'
              : 'bg-transparent text-twin-muted hover:text-twin-ink'
          "
          @click="activeTab = 'devices'"
        >
          <StudioIcon name="cpu" :size="13" />
          <span>机电设备</span>
          <span
            class="px-1.5 py-0.2 rounded-full text-[11px] tabular"
            :class="activeTab === 'devices' ? 'bg-white/20 text-white' : 'bg-white/8 text-twin-muted'"
          >
            {{ devices.length }}
          </span>
        </button>
      </div>

      <!-- 搜索框 -->
      <div class="relative flex items-center">
        <StudioIcon
          name="search"
          :size="13"
          class="absolute left-2.5 text-twin-muted pointer-events-none"
        />
        <input
          v-model="searchQuery"
          type="search"
          :placeholder="activeTab === 'structure' ? '筛选洞筒或土建设施…' : '搜索设备名称、编号或桩号…'"
          :aria-label="activeTab === 'structure' ? '筛选洞筒或土建设施' : '搜索机电设备'"
          class="w-full h-[30px] pl-8 pr-7 rounded-[6px] bg-[#081229]/85 border border-solid border-atlas-accent/22 text-[12px] text-twin-ink placeholder:text-[#738bad] box-border"
        />
        <button
          v-if="searchQuery"
          type="button"
          class="absolute right-1.5 w-5 h-5 rounded flex items-center justify-center bg-transparent border-0 text-twin-muted hover:text-twin-ink cursor-pointer"
          aria-label="清空筛选条件"
          @click="clearSearch"
        >
          <StudioIcon name="x" :size="12" />
        </button>
      </div>
    </div>

    <!-- ═══ 页签 1：隧道本体、洞筒与土建设施 ═══ -->
    <template v-if="activeTab === 'structure'">
      <div class="flex-1 overflow-y-auto studio-scroll p-2.5 space-y-4 min-h-0">
        <!-- 1. 隧道本体 -->
        <section v-if="!normalizedQuery" class="space-y-2">
          <h3 class="studio-section-header">
            <StudioIcon name="cube" :size="11" />
            隧道本体结构
          </h3>
          <ul class="m-0 p-0 list-none space-y-1">
            <li>
              <button
                type="button"
                class="w-full text-left px-2.5 py-2 rounded-[10px] border border-solid transition-colors cursor-pointer flex items-center justify-between gap-2"
                :class="
                  isSelected('tunnel')
                    ? 'bg-atlas-accent/20 border-atlas-accent/60 text-twin-ink shadow-[inset_3px_0_0_#6cbaff]'
                    : 'bg-atlas-raised/55 border-transparent text-twin-text hover:bg-atlas-accent/16/70 hover:border-atlas-accent/24'
                "
                @click="emit('select', { kind: 'tunnel' })"
              >
                <span class="flex items-center gap-2 min-w-0">
                  <StudioIcon name="tunnel" :size="14" class="text-atlas-accent" />
                  <span class="text-[13px] font-500 truncate" :title="doc.tunnel.name || '未命名隧道'">
                    {{ doc.tunnel.name || '未命名隧道' }}
                  </span>
                </span>
                <span class="text-[11px] text-twin-muted shrink-0">洞口 · 轴线</span>
              </button>
            </li>
            <li>
              <button
                type="button"
                class="w-full text-left px-2.5 py-2 rounded-[10px] border border-solid transition-colors cursor-pointer flex items-center justify-between gap-2"
                :class="
                  isSelected('wall')
                    ? 'bg-atlas-accent/20 border-atlas-accent/60 text-twin-ink shadow-[inset_3px_0_0_#6cbaff]'
                    : 'bg-atlas-raised/55 border-transparent text-twin-text hover:bg-atlas-accent/16/70 hover:border-atlas-accent/24'
                "
                @click="emit('select', { kind: 'wall' })"
              >
                <span class="flex items-center gap-2 min-w-0">
                  <StudioIcon name="wall" :size="14" class="text-[#aa96ff]" />
                  <span class="text-[13px] font-500 truncate">隧道墙体与衬砌</span>
                </span>
                <span
                  class="text-[11px] px-1.5 py-0.5 rounded tabular shrink-0"
                  :class="doc.wall.visible ? 'bg-white/6 text-twin-muted' : 'bg-atlas-warn/16 text-[#ffd89c]'"
                >
                  {{ doc.wall.visible ? `${Math.round(doc.wall.opacity * 100)}%` : '透视中' }}
                </span>
              </button>
            </li>
          </ul>
        </section>

        <!-- 2. 洞筒与车道 -->
        <section class="space-y-2">
          <div class="flex items-center justify-between gap-2">
            <h3 class="studio-section-header">
              <StudioIcon name="bore" :size="11" />
              洞筒与上下行
            </h3>
            <div class="flex items-center gap-1.5">
              <button
                v-if="doc.tunnel.bores.length >= 2"
                type="button"
                class="studio-icon-btn studio-icon-btn--ghost px-2 py-1 h-auto min-h-0"
                title="一键互换上行/下行方向"
                @click="emit('swapDirections')"
              >
                <StudioIcon name="swap" :size="11" />
                <span class="text-[11px]">互换</span>
              </button>
              <button
                type="button"
                class="studio-icon-btn px-2 py-1 h-auto min-h-0 bg-atlas-accent/18 hover:bg-atlas-accent/32 border-atlas-accent/35"
                @click="emit('addBore')"
              >
                <StudioIcon name="plus" :size="11" />
                <span class="text-[11px]">洞筒</span>
              </button>
            </div>
          </div>

          <ul class="m-0 p-0 list-none space-y-1">
            <li v-for="bore in filteredBores" :key="bore.id">
              <button
                type="button"
                class="w-full text-left px-2.5 py-2 rounded-[10px] border border-solid transition-colors cursor-pointer flex items-center justify-between gap-2"
                :class="
                  isSelected('bore', bore.id)
                    ? 'bg-atlas-accent/20 border-atlas-accent/60 text-twin-ink shadow-[inset_3px_0_0_#6cbaff]'
                    : 'bg-atlas-raised/55 border-transparent text-twin-text hover:bg-atlas-accent/16/70 hover:border-atlas-accent/24'
                "
                @click="emit('select', { kind: 'bore', id: bore.id })"
              >
                <span class="flex items-center gap-2 min-w-0">
                  <StudioIcon name="bore" :size="14" class="text-atlas-ok" />
                  <span class="text-[13px] font-500 truncate" :title="bore.name">{{ bore.name }}</span>
                </span>
                <span class="text-[11px] text-twin-muted shrink-0 tabular">
                  {{ getBoreDirectionLabel(bore.direction) }} · {{ bore.laneCount }}车道
                </span>
              </button>
            </li>
          </ul>
        </section>

        <!-- 3. 隧道设施列表（按分类分组） -->
        <section class="space-y-2">
          <div class="flex items-center justify-between gap-2">
            <h3 class="studio-section-header flex-1">
              <StudioIcon name="layers" :size="11" />
              已配置隧道设施
            </h3>
            <span class="text-[11px] text-twin-muted tabular px-2 py-1 rounded-md bg-white/5">
              {{ matchedFacilityCount }} 项
            </span>
          </div>

          <!-- 搜索无结果空态 -->
          <div
            v-if="normalizedQuery && matchedFacilityCount === 0 && filteredBores.length === 0"
            class="px-3 py-5 rounded-[10px] bg-white/3 border border-dashed border-atlas-accent/22 text-center space-y-2"
          >
            <p class="m-0 text-[12px] text-twin-muted">
              未找到匹配「{{ searchQuery }}」的洞筒或设施
            </p>
            <button type="button" class="studio-icon-btn mx-auto" @click="clearSearch">
              清空筛选
            </button>
          </div>

          <div v-for="group in groupedFacilities" :key="group.key" class="studio-category-group space-y-1.5">
            <template v-if="!normalizedQuery || group.items.length > 0">
              <div class="flex items-center justify-between text-[11px] text-twin-muted px-1">
                <span class="font-500">{{ group.label }}</span>
                <span class="tabular px-1.5 py-0.5 rounded-md bg-white/8 text-[11px]">{{ group.items.length }}</span>
              </div>

              <div
                v-if="group.items.length === 0"
                class="px-2.5 py-2 text-[11px] text-twin-sub/70 rounded-[6px] bg-white/3 border border-dashed border-white/8 text-center"
              >
                暂无此类设施
              </div>

              <ul v-else class="m-0 p-0 list-none space-y-1.5">
                <li
                  v-for="item in group.items"
                  :key="item.id"
                  class="studio-facility-item"
                  :class="{
                    'studio-facility-item--selected': isSelected('facility', item.id),
                    'studio-facility-item--hidden': !item.visible
                  }"
                >
                  <!-- Facility info (clickable area) -->
                  <button
                    type="button"
                    class="studio-facility-info bg-transparent border-0 cursor-pointer text-left"
                    @click="emit('select', { kind: 'facility', id: item.id })"
                  >
                    <div class="studio-facility-name">
                      <span class="truncate" :title="item.name">{{ item.name }}</span>
                    </div>
                    <div class="studio-facility-type truncate">
                      {{ FACILITY_REGISTRY[item.type]?.shortLabel }}
                    </div>
                  </button>

                  <!-- Action buttons -->
                  <div class="flex items-center shrink-0">
                    <div class="studio-action-group">
                      <button
                        type="button"
                        class="studio-row-action"
                        :aria-label="`定位到 ${item.name}`"
                        title="定位视角"
                        @click="emit('focusFacility', item.id)"
                      >
                        <StudioIcon name="camera" :size="13" />
                      </button>
                      <button
                        type="button"
                        class="studio-row-action"
                        :aria-label="`${item.visible ? '隐藏' : '显示'} ${item.name}`"
                        :title="item.visible ? '隐藏' : '显示'"
                        @click="emit('toggleFacilityVisible', item.id, !item.visible)"
                      >
                        <StudioIcon :name="item.visible ? 'eye' : 'eye-off'" :size="13" />
                      </button>
                    </div>
                    <div class="studio-action-group studio-action-group--danger">
                      <button
                        type="button"
                        class="studio-row-action studio-row-action--danger"
                        :aria-label="`删除 ${item.name}`"
                        title="删除设施"
                        @click="emit('removeFacility', item.id)"
                      >
                        <StudioIcon name="trash" :size="13" />
                      </button>
                    </div>
                  </div>
                </li>
              </ul>
            </template>
          </div>
        </section>
      </div>

      <!-- 底部：可折叠土建设施库 -->
      <div class="studio-palette-section shrink-0">
        <button
          type="button"
          class="studio-palette-toggle"
          :aria-expanded="paletteExpanded"
          @click="paletteExpanded = !paletteExpanded"
        >
          <span class="studio-palette-badge">
            <StudioIcon name="plus" :size="11" />
            <span>快速添加隧道设施</span>
          </span>
          <StudioIcon :name="paletteExpanded ? 'chevron-down' : 'chevron-right'" :size="13" />
        </button>

        <div v-if="paletteExpanded" class="px-2.5 pb-2.5 grid grid-cols-2 gap-1.5">
          <button
            v-for="descriptor in FACILITY_LIST"
            :key="descriptor.type"
            type="button"
            class="px-2.5 py-1.5 text-[12px] text-left rounded-[6px] bg-atlas-accent/16/80 hover:bg-atlas-accent/16/90 text-twin-text hover:text-white border border-solid border-atlas-accent/22 hover:border-atlas-accent/50 cursor-pointer transition-colors truncate flex items-center gap-1.5"
            :title="descriptor.description"
            @click="emit('addFacility', descriptor.type)"
          >
            <StudioIcon name="plus" :size="11" class="text-atlas-accent" />
            <span class="truncate">{{ descriptor.shortLabel }}</span>
          </button>
        </div>
      </div>
    </template>

    <!-- ═══ 页签 2：机电设备层级与插件设备库 ═══ -->
    <template v-else>
      <div class="flex-1 overflow-y-auto studio-scroll p-2.5 space-y-4 min-h-0">
        <!-- 空态：无设备 -->
        <div
          v-if="devices.length === 0"
          class="px-3.5 py-7 rounded-[10px] bg-white/3 border border-dashed border-atlas-accent/22 text-center space-y-1.5"
        >
          <StudioIcon name="cpu" :size="20" class="mx-auto text-twin-muted opacity-75" />
          <p class="m-0 text-[13px] text-twin-text font-500">尚未布设机电设备</p>
          <p class="m-0 text-[12px] text-twin-muted">从下方按专业分类的设备库中点击即可快速添加到隧道。</p>
        </div>

        <!-- 空态：搜索无匹配 -->
        <div
          v-else-if="normalizedQuery && matchedDeviceCount === 0"
          class="px-3 py-5 rounded-[10px] bg-white/3 border border-dashed border-atlas-accent/22 text-center space-y-2"
        >
          <p class="m-0 text-[12px] text-twin-muted">
            未找到匹配「{{ searchQuery }}」的机电设备
          </p>
          <button type="button" class="studio-icon-btn mx-auto" @click="clearSearch">
            清空搜索
          </button>
        </div>

        <div v-for="group in groupedDevices" :key="group.key" class="studio-category-group space-y-1.5">
          <template v-if="group.items.length > 0">
            <div class="flex items-center justify-between text-[11px] text-twin-muted px-1">
              <span class="font-500">{{ group.label }}</span>
              <span class="tabular px-1.5 py-0.5 rounded-md bg-white/8 text-[11px]">{{ group.items.length }}</span>
            </div>

            <ul class="m-0 p-0 list-none space-y-1.5">
              <li
                v-for="item in group.items"
                :key="item.id"
                class="studio-device-item"
                :class="{
                  'studio-device-item--selected': isSelected('device', item.id),
                  'studio-device-item--hidden': !item.visible
                }"
              >
                <!-- Category color indicator -->
                <div
                  class="studio-device-indicator"
                  :class="`studio-device-indicator--${DEVICE_CATALOG[item.kind]?.category}`"
                />

                <!-- Device info (clickable area) -->
                <button
                  type="button"
                  class="studio-device-info bg-transparent border-0 cursor-pointer text-left"
                  @click="emit('select', { kind: 'device', id: item.id })"
                >
                  <div class="studio-device-name">
                    <span class="truncate" :title="item.name">{{ item.name }}</span>
                    <span
                      class="studio-device-type-badge"
                      :class="`studio-device-type-badge--${DEVICE_CATALOG[item.kind]?.category}`"
                    >
                      {{ DEVICE_CATALOG[item.kind]?.shortLabel }}
                    </span>
                  </div>
                  <div class="studio-device-meta">
                    <span class="studio-device-meta-item">
                      <span class="opacity-60">#</span>
                      <span>{{ item.code }}</span>
                    </span>
                    <span class="studio-device-meta-separator" />
                    <span class="studio-device-meta-item">
                      <StudioIcon name="crosshair" :size="9" class="opacity-60" />
                      <span>{{ deviceChainageLabel(item.boreId, item.station) }}</span>
                    </span>
                    <span class="studio-device-meta-separator" />
                    <span
                      class="studio-device-status-dot"
                      :class="item.visible ? 'studio-device-status-dot--visible' : 'studio-device-status-dot--hidden'"
                      :title="item.visible ? '显示中' : '已隐藏'"
                    />
                  </div>
                </button>

                <!-- Action buttons -->
                <div class="flex items-center shrink-0">
                  <div class="studio-action-group">
                    <button
                      type="button"
                      class="studio-row-action"
                      :aria-label="`定位到设备 ${item.name}`"
                      title="定位设备"
                      @click="emit('focusDevice', item.id)"
                    >
                      <StudioIcon name="camera" :size="13" />
                    </button>
                    <button
                      type="button"
                      class="studio-row-action"
                      :aria-label="`${item.visible ? '隐藏' : '显示'}设备 ${item.name}`"
                      :title="item.visible ? '隐藏' : '显示'"
                      @click="emit('toggleDeviceVisible', item.id, !item.visible)"
                    >
                      <StudioIcon :name="item.visible ? 'eye' : 'eye-off'" :size="13" />
                    </button>
                  </div>
                  <div class="studio-action-group studio-action-group--danger">
                    <button
                      type="button"
                      class="studio-row-action studio-row-action--danger"
                      :aria-label="`删除设备 ${item.name}`"
                      title="删除设备"
                      @click="emit('removeDevice', item.id)"
                    >
                      <StudioIcon name="trash" :size="13" />
                    </button>
                  </div>
                </div>
              </li>
            </ul>
          </template>
        </div>
      </div>

      <!-- 底部：可折叠机电设备库 -->
      <div class="studio-palette-section shrink-0">
        <button
          type="button"
          class="studio-palette-toggle"
          :aria-expanded="paletteExpanded"
          @click="paletteExpanded = !paletteExpanded"
        >
          <span class="studio-palette-badge">
            <StudioIcon name="plus" :size="11" />
            <span>添加机电设备</span>
          </span>
          <StudioIcon :name="paletteExpanded ? 'chevron-down' : 'chevron-right'" :size="13" />
        </button>

        <div v-if="paletteExpanded" class="px-2.5 pb-2.5 space-y-2">
          <div class="flex flex-wrap gap-1" role="tablist" aria-label="设备专业分类">
            <button
              v-for="cat in DEVICE_CATEGORIES"
              :key="cat.key"
              type="button"
              role="tab"
              :aria-selected="activeDeviceCategory === cat.key"
              class="px-2 py-0.5 text-[11px] rounded-md border border-solid cursor-pointer transition-colors"
              :class="
                activeDeviceCategory === cat.key
                  ? 'bg-atlas-accent/26 border-atlas-accent/55 text-twin-ink font-600'
                  : 'bg-white/4 border-transparent text-twin-muted hover:bg-white/10 hover:text-twin-text'
              "
              @click="activeDeviceCategory = cat.key"
            >
              {{ cat.label }}
            </button>
          </div>
          <div class="grid grid-cols-2 gap-1.5 max-h-[152px] overflow-y-auto studio-scroll pr-0.5">
            <button
              v-for="entry in catalogForActiveCategory"
              :key="entry.kind"
              type="button"
              class="px-2.5 py-1.5 text-[12px] text-left rounded-[6px] bg-atlas-accent/16/80 hover:bg-atlas-accent/16/90 text-twin-text hover:text-white border border-solid border-atlas-accent/22 hover:border-atlas-accent/50 cursor-pointer transition-colors truncate flex items-center gap-1.5"
              :title="entry.description"
              @click="emit('addDevice', entry.kind)"
            >
              <StudioIcon name="plus" :size="11" class="text-atlas-accent" />
              <span class="truncate">{{ entry.shortLabel }}</span>
            </button>
          </div>
        </div>
      </div>
    </template>
  </aside>
</template>
