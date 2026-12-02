<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { ElMessageBox } from 'element-plus'
import { useAppRouter } from '../../router'
import { useTunnelStudioStore } from '../store/useTunnelStudioStore'
import { FACILITY_REGISTRY } from '../registry/facilityRegistry'
import { DEVICE_CATALOG } from '../devices/deviceCatalog'
import StudioTopBar from '../components/StudioTopBar.vue'
import StudioAssetLibrary from '../components/StudioAssetLibrary.vue'
import StudioSceneTree from '../components/StudioSceneTree.vue'
import StudioViewport from '../components/StudioViewport.vue'
import StudioIcon, { type StudioIconName } from '../components/StudioIcon.vue'
import TunnelBodyInspector from '../components/inspectors/TunnelBodyInspector.vue'
import BoreInspector from '../components/inspectors/BoreInspector.vue'
import TunnelWallInspector from '../components/inspectors/TunnelWallInspector.vue'
import FacilityInspector from '../components/inspectors/FacilityInspector.vue'
import DeviceInspector from '../components/inspectors/DeviceInspector.vue'
import DeviceBatchInspector from '../components/inspectors/DeviceBatchInspector.vue'
import '../studio-theme.css'

const { navigateTo } = useAppRouter()
const store = useTunnelStudioStore()

const viewportRef = ref<InstanceType<typeof StudioViewport> | null>(null)
const isCompactViewport = ref(false)
const leftDrawerOpen = ref(true)
const rightOpen = ref(true)
const isSamplingTerrain = ref(false)

const toast = ref<{ message: string; canUndo: boolean; tone: 'info' | 'error' } | null>(null)
let toastTimer: number | null = null

function updateViewportMode(): void {
  const compact = window.innerWidth < 1120
  if (compact !== isCompactViewport.value) {
    isCompactViewport.value = compact
    if (compact) {
      leftDrawerOpen.value = false
      rightOpen.value = false
    } else {
      leftDrawerOpen.value = true
      rightOpen.value = true
    }
  }
}

function handleKeydown(event: KeyboardEvent): void {
  const target = event.target as HTMLElement | null
  const isEditingField =
    target?.tagName === 'INPUT' ||
    target?.tagName === 'TEXTAREA' ||
    target?.isContentEditable

  if (event.key === 'Escape' && isCompactViewport.value && (leftDrawerOpen.value || rightOpen.value)) {
    leftDrawerOpen.value = false
    rightOpen.value = false
    return
  }

  if (isEditingField) return

  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'z') {
    event.preventDefault()
    if (event.shiftKey) {
      if (store.canRedo.value) store.redo()
    } else if (store.canUndo.value) {
      store.undo()
    }
    return
  }

  if (event.key === '[') {
    handleToggleLeftDrawer(!leftDrawerOpen.value)
  } else if (event.key === ']') {
    toggleRightPanel()
  }
}

onMounted(() => {
  isCompactViewport.value = window.innerWidth < 1120
  if (isCompactViewport.value) {
    leftDrawerOpen.value = false
    rightOpen.value = false
  }
  window.addEventListener('resize', updateViewportMode)
  window.addEventListener('keydown', handleKeydown)
})

onBeforeUnmount(() => {
  window.removeEventListener('resize', updateViewportMode)
  window.removeEventListener('keydown', handleKeydown)
  if (toastTimer !== null) window.clearTimeout(toastTimer)
})

function handleToggleLeftDrawer(open: boolean): void {
  leftDrawerOpen.value = open
  if (isCompactViewport.value && open) {
    rightOpen.value = false
  }
}

function toggleRightPanel(): void {
  rightOpen.value = !rightOpen.value
  if (isCompactViewport.value && rightOpen.value) {
    leftDrawerOpen.value = false
  }
}

function showNotice(
  message: string,
  options?: { canUndo?: boolean; tone?: 'info' | 'error'; duration?: number },
): void {
  toast.value = {
    message,
    canUndo: options?.canUndo ?? false,
    tone: options?.tone ?? 'info',
  }
  if (toastTimer !== null) window.clearTimeout(toastTimer)
  toastTimer = window.setTimeout(() => {
    toast.value = null
    toastTimer = null
  }, options?.duration ?? (options?.canUndo ? 5000 : 3200))
}

function handleToastUndo(): void {
  if (!store.canUndo.value) return
  store.undo()
  showNotice('已撤销刚才的操作')
}

const inspectorMeta = computed<{
  badge: string
  title: string
  icon: StudioIconName
}>(() => {
  const sel = store.selection.value
  if (sel.kind === 'tunnel') {
    return {
      badge: '隧道本体',
      title: store.doc.value.tunnel.name || '未命名隧道',
      icon: 'tunnel',
    }
  }
  if (sel.kind === 'wall') {
    return {
      badge: '衬砌结构',
      title: '隧道墙体与衬砌',
      icon: 'wall',
    }
  }
  if (sel.kind === 'bore' && store.selectedBore.value) {
    return {
      badge: '洞筒车道',
      title: store.selectedBore.value.name,
      icon: 'bore',
    }
  }
  if (sel.kind === 'facility' && store.selectedFacility.value) {
    const f = store.selectedFacility.value
    return {
      badge: FACILITY_REGISTRY[f.type]?.shortLabel ?? '隧道设施',
      title: f.name,
      icon: 'layers',
    }
  }
  if (sel.kind === 'device' && store.selectedDevice.value) {
    const d = store.selectedDevice.value
    return {
      badge: DEVICE_CATALOG[d.kind]?.shortLabel ?? '机电设备',
      title: d.name,
      icon: 'cpu',
    }
  }
  if (sel.kind === 'devices' && store.selectedDevices.value.length > 0) {
    return {
      badge: '批量编辑',
      title: `已选中 ${store.selectedDevices.value.length} 台设备`,
      icon: 'layers',
    }
  }
  return {
    badge: '属性配置',
    title: '未选中对象',
    icon: 'sliders',
  }
})

function handleFocusFacility(facilityId: string): void {
  const target = store.doc.value.facilities.find(f => f.id === facilityId)
  if (!target) return
  store.select({ kind: 'facility', id: facilityId })
  viewportRef.value?.focusFacility(target)
}

function handleFocusDevice(deviceId: string): void {
  const target = (store.doc.value.devices ?? []).find(d => d.id === deviceId)
  if (!target) return
  store.select({ kind: 'device', id: deviceId })
  viewportRef.value?.focusDevice(target)
}

/** 【一键补齐整排】根据当前选中分车道设备的桩号，一次性补齐同排缺失车道的同类设备并弹出可撤销提示 */
function handleFillLaneRow(): void {
  const dev = store.selectedDevice.value
  if (!dev) return
  const added = store.fillLaneIndicatorRow(dev)
  if (added.length > 0) {
    const label = DEVICE_CATALOG[dev.kind]?.shortLabel ?? '设备'
    showNotice(`已为当前桩号补齐 ${added.length} 台${label}`, { canUndo: true })
  }
}

function handleRemoveFacility(facilityId: string): void {
  const target = store.doc.value.facilities.find(f => f.id === facilityId)
  store.removeFacility(facilityId)
  showNotice(`已删除设施「${target?.name ?? '未命名'}」`, { canUndo: true })
}

function handleRemoveDevice(deviceId: string): void {
  const target = (store.doc.value.devices ?? []).find(d => d.id === deviceId)
  store.removeDevice(deviceId)
  showNotice(`已删除设备「${target?.name ?? '未命名'}」`, { canUndo: true })
}

function handleUpdateDevicesBatch(patch: Partial<import('../devices/deviceSchema').TunnelDeviceItem>): void {
  const ids = store.selectedDevices.value.map(d => d.id)
  if (ids.length === 0) return
  store.updateDevicesBatch(ids, patch)
  showNotice(`已批量更新 ${ids.length} 台设备`, { canUndo: true })
}

function handleMirrorDevicesBatch(): void {
  const ids = store.selectedDevices.value.map(d => d.id)
  if (ids.length === 0) return
  store.mirrorDevicesBatch(ids)
  showNotice(`已左右镜像翻转 ${ids.length} 台设备`, { canUndo: true })
}

function handleRemoveDevicesBatch(ids?: string[]): void {
  const targetIds = ids ?? store.selectedDevices.value.map(d => d.id)
  if (targetIds.length === 0) return
  store.removeDevicesBatch(targetIds)
  showNotice(`已批量删除 ${targetIds.length} 台设备`, { canUndo: true })
}

function handleRemoveBore(boreId: string): void {
  const target = store.doc.value.tunnel.bores.find(b => b.id === boreId)
  store.removeBore(boreId)
  showNotice(`已删除洞筒「${target?.name ?? '未命名'}」`, { canUndo: true })
}

function handleExportJson(): void {
  const json = store.exportJson()
  const blob = new Blob([json], { type: 'application/json;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = `${store.doc.value.tunnel.name || 'tunnel-scene'}.studio.json`
  link.click()
  URL.revokeObjectURL(url)
  showNotice('已导出场景配置 JSON 文件')
}

function handleImportJson(raw: string): void {
  const result = store.importJson(raw)
  if (result.ok) {
    if (result.geometryChanged) {
      window.setTimeout(() => {
        viewportRef.value?.focusPreset('start_portal')
      }, 240)
    }
    showNotice('已成功导入场景配置并刷新 3D 视口', { canUndo: true })
  } else {
    showNotice(result.error ?? '导入失败，请检查 JSON 文件格式', { tone: 'error', duration: 4500 })
  }
}

function handleApplyTunnel(nextTunnel: import('../schema/tunnelSchema').TunnelBodyConfig): void {
  store.applyTunnelBodyConfig(nextTunnel)
  showNotice('已应用隧道本体配置并刷新 3D 场景', { canUndo: true })
}

async function handleAutoPopulate(): Promise<void> {
  const len = Math.round(store.alignment.value.horizontalLength)
  const boreCount = store.doc.value.tunnel.bores.length
  try {
    await ElMessageBox.confirm(
      `将根据当前隧道（全长 ${len} m · ${boreCount} 个洞筒）按公路隧道规范自动布设防雨棚、标牌、横洞、停车带以及全套照明、风机、车道指示器、监控、消防和环监设备。操作支持「撤销」恢复。`,
      '一键智能布设设施与设备',
      {
        confirmButtonText: '全套布设（设施 + 设备）',
        cancelButtonText: '仅布设设备（保留当前设施）',
        distinguishCancelAndClose: true,
        type: 'info',
      },
    )
    const res = store.autoPopulateScene('all')
    showNotice(`已按当前隧道智能布设 ${res.facilityCount} 项设施与 ${res.deviceCount} 台设备`, { canUndo: true })
  } catch (action) {
    if (action === 'cancel') {
      const res = store.autoPopulateScene('devices_only')
      showNotice(`已保留现有设施，并智能布设 ${res.deviceCount} 台机电设备`, { canUndo: true })
    }
  }
}

async function handleResetDefault(): Promise<void> {
  try {
    await ElMessageBox.confirm(
      '重置将恢复默认隧道与设施布局，当前未导出的修改可通过「撤销」找回。是否继续？',
      '重置为默认场景',
      {
        confirmButtonText: '确认重置',
        cancelButtonText: '取消',
        type: 'warning',
      },
    )
    store.resetToDefault()
    viewportRef.value?.focusPreset('start_portal')
    showNotice('已恢复默认隧道配置', { canUndo: true })
  } catch {
    // 用户取消
  }
}

function handleOpenControl(): void {
  if (typeof window !== 'undefined') {
    window.open('#/studio/control', '_blank', 'noopener')
  }
}

async function handleSampleTerrainElevation(): Promise<void> {
  if (isSamplingTerrain.value) return
  isSamplingTerrain.value = true
  try {
    const { startPoint, endPoint } = store.doc.value.tunnel
    const res = await viewportRef.value?.samplePortalTerrainElevations(startPoint, endPoint)
    if (!res) {
      showNotice('3D 视口尚未就绪，请稍后再试', { tone: 'error' })
      return
    }
    if (!res.ok) {
      showNotice(res.reason, { tone: 'error', duration: 4000 })
      return
    }
    store.updatePortalElevations(res.startElevation, res.endElevation)
    showNotice(
      `已对齐实景地形高程：起点 ${res.startElevation} m，终点 ${res.endElevation} m`,
      { canUndo: true },
    )
  } finally {
    isSamplingTerrain.value = false
  }
}
</script>

<template>
  <div class="studio-shell w-full h-screen flex flex-col overflow-hidden select-none">
    <!-- 顶部 44px 贴边工具栏 -->
    <StudioTopBar
      :tunnel-name="store.doc.value.tunnel.name"
      :alignment="store.alignment.value"
      :can-undo="store.canUndo.value"
      :can-redo="store.canRedo.value"
      :validation-count="store.validationErrors.value.length"
      :right-open="rightOpen"
      @undo="store.undo"
      @redo="store.redo"
      @preview="navigateTo('studio-preview')"
      @export-json="handleExportJson"
      @import-json="handleImportJson"
      @auto-populate="handleAutoPopulate"
      @reset-default="handleResetDefault"
      @open-control="handleOpenControl"
      @toggle-right="toggleRightPanel"
    />

    <!-- 主工作区：左资源库（竖向图标栏+卡片面板） | 中全出血 3D 视口 | 右上下分栏（大纲树+扁平属性检查器） -->
    <main class="relative flex-1 min-h-0 flex min-w-0">
      <!-- 窄屏遮罩 -->
      <div
        v-if="isCompactViewport && (leftDrawerOpen || rightOpen)"
        class="absolute inset-0 bg-black/55 z-20"
        aria-hidden="true"
        @click="leftDrawerOpen = false; rightOpen = false"
      />

      <!-- 左侧：竖向图标导航 + 可折叠图标卡片资源库 -->
      <div
        :class="
          isCompactViewport && leftDrawerOpen
            ? 'absolute inset-y-0 left-0 z-30 flex min-h-0 shadow-2xl'
            : 'flex min-h-0 shrink-0 z-10'
        "
      >
        <StudioAssetLibrary
          :doc="store.doc.value"
          :drawer-open="leftDrawerOpen"
          :target-bore-id="store.targetBoreId.value"
          @toggle-drawer="handleToggleLeftDrawer"
          @update:target-bore-id="store.setTargetBoreId"
          @select="target => {
            store.select(target)
            if (isCompactViewport) leftDrawerOpen = false
          }"
          @add-bore="() => {
            store.addBore()
            showNotice('已新增洞筒')
          }"
          @swap-directions="() => {
            store.swapBoreDirections()
            showNotice('已互换双洞上下行方向')
          }"
          @add-facility="type => {
            const created = store.addFacility(type)
            viewportRef?.focusFacility(created)
            showNotice(`已添加「${created.name}」`)
            if (isCompactViewport) leftDrawerOpen = false
          }"
          @add-device="kind => {
            const hint = viewportRef?.getCameraPlacementHint() ?? null
            const { item, notice } = store.addDevice(kind, hint)
            viewportRef?.focusDevice(item)
            showNotice(notice ? `已布设「${item.name}」（${notice}）` : `已布设「${item.name}」`)
            if (isCompactViewport) leftDrawerOpen = false
          }"
        />
      </div>

      <!-- 中间：顶部副工具条 + 全出血 3D Cesium 视口 -->
      <StudioViewport
        ref="viewportRef"
        :doc="store.doc.value"
        :selected-facility-id="store.selection.value.kind === 'facility' ? store.selection.value.id : null"
        :selected-device-id="store.selection.value.kind === 'device' ? store.selection.value.id : null"
        :wall-visible="store.doc.value.wall.visible"
        @select-facility="id => store.select({ kind: 'facility', id })"
        @move-facility="(id, patch) => store.updateFacility(id, patch)"
        @select-device="id => store.select({ kind: 'device', id })"
        @move-device="(id, patch) => {
          const res = store.updateDevice(id, patch)
          if (res.notice) showNotice(res.notice)
        }"
        @toggle-wall-visible="store.updateWall({ visible: !store.doc.value.wall.visible })"
      />

      <!-- 右侧：Realibox 风格上下分栏（上：场景大纲树 | 下：扁平属性配置） -->
      <div
        v-show="rightOpen"
        :class="
          isCompactViewport
            ? 'absolute inset-y-0 right-0 z-30 flex min-h-0 shadow-2xl'
            : 'flex min-h-0 shrink-0'
        "
      >
        <aside
          aria-label="场景大纲与属性配置面板"
          class="w-[318px] max-w-[calc(100vw-56px)] shrink-0 flex flex-col min-h-0 bg-[var(--ide-panel)] border-0 border-l border-solid border-[var(--ide-border)] overflow-hidden"
        >
          <!-- 右上：场景层级大纲树 -->
          <StudioSceneTree
            :doc="store.doc.value"
            :selection="store.selection.value"
            @select="store.select"
            @select-devices="store.selectDevices"
            @toggle-device-selection="store.toggleDeviceSelection"
            @toggle-facility-visible="(id, visible) => store.updateFacility(id, { visible })"
            @focus-facility="handleFocusFacility"
            @remove-facility="handleRemoveFacility"
            @toggle-device-visible="(id, visible) => store.updateDevice(id, { visible })"
            @focus-device="handleFocusDevice"
            @remove-device="handleRemoveDevice"
            @remove-devices-batch="handleRemoveDevicesBatch"
          />

          <!-- 右下：扁平化属性检查器 -->
          <div class="flex-1 min-h-0 flex flex-col">
            <div class="px-3.5 py-2 bg-[var(--ide-subbar)] border-0 border-b border-solid border-[var(--ide-border-subtle)] flex items-center justify-between gap-2 shrink-0">
              <div class="flex items-center gap-1.5 min-w-0">
                <StudioIcon :name="inspectorMeta.icon" :size="13" class="text-[#6ca4ff]" />
                <h2
                  class="m-0 text-[12px] font-600 text-[var(--ide-text)] truncate"
                  :title="inspectorMeta.title"
                >
                  {{ inspectorMeta.title }}
                </h2>
                <span class="px-1.5 py-0.2 rounded bg-[#2b74ff]/16 text-[#7eb0ff] text-[10px] font-500 shrink-0">
                  {{ inspectorMeta.badge }}
                </span>
              </div>
              <span class="inline-flex items-center gap-1 text-[10.5px] text-[#34c98e] shrink-0">
                <span class="w-1.5 h-1.5 rounded-full bg-[#34c98e]" aria-hidden="true" />
                实时
              </span>
            </div>

            <div class="studio-inspector-body flex-1 overflow-y-auto studio-scroll min-h-0">
              <div
                v-if="store.validationErrors.value.length > 0"
                role="alert"
                class="m-3 p-2.5 rounded-[7px] bg-[#2e1419] border border-solid border-[#f06e64]/45 text-[11.5px] text-[#ffc4be] space-y-1"
              >
                <div class="font-600 flex items-center gap-1.5">
                  <StudioIcon name="alert" :size="12" />
                  <span>配置校验提醒</span>
                </div>
                <ul class="m-0 pl-4 space-y-0.5">
                  <li v-for="(err, idx) in store.validationErrors.value" :key="idx">{{ err }}</li>
                </ul>
              </div>

              <TunnelBodyInspector
                v-if="store.selection.value.kind === 'tunnel'"
                :tunnel="store.doc.value.tunnel"
                :alignment="store.alignment.value"
                :sampling-terrain="isSamplingTerrain"
                @apply-tunnel="handleApplyTunnel"
                @sample-terrain="handleSampleTerrainElevation"
              />

              <BoreInspector
                v-else-if="store.selection.value.kind === 'bore' && store.selectedBore.value"
                :bore="store.selectedBore.value"
                :tunnel-name="store.doc.value.tunnel.name"
                :can-delete="store.doc.value.tunnel.bores.length > 1"
                :tunnel-length="store.alignment.value.horizontalLength"
                @update="patch => store.updateBore(store.selectedBore.value!.id, patch)"
                @swap-directions="store.swapBoreDirections"
                @remove="handleRemoveBore(store.selectedBore.value!.id)"
              />

              <TunnelWallInspector
                v-else-if="store.selection.value.kind === 'wall'"
                :wall="store.doc.value.wall"
                @update="store.updateWall"
              />

              <FacilityInspector
                v-else-if="store.selection.value.kind === 'facility' && store.selectedFacility.value"
                :facility="store.selectedFacility.value"
                :bores="store.doc.value.tunnel.bores"
                :tunnel-length="store.alignment.value.horizontalLength"
                @update="patch => store.updateFacility(store.selectedFacility.value!.id, patch)"
                @focus="handleFocusFacility(store.selectedFacility.value!.id)"
                @duplicate="store.duplicateFacility(store.selectedFacility.value!.id)"
                @remove="handleRemoveFacility(store.selectedFacility.value!.id)"
              />

              <DeviceInspector
                v-else-if="store.selection.value.kind === 'device' && store.selectedDevice.value"
                :device="store.selectedDevice.value"
                :bores="store.doc.value.tunnel.bores"
                :tunnel-length="store.alignment.value.horizontalLength"
                :all-devices="store.doc.value.devices ?? []"
                @update="patch => {
                  const res = store.updateDevice(store.selectedDevice.value!.id, patch)
                  if (res.notice) showNotice(res.notice)
                }"
                @focus="handleFocusDevice(store.selectedDevice.value!.id)"
                @duplicate="store.duplicateDevice(store.selectedDevice.value!.id)"
                @remove="handleRemoveDevice(store.selectedDevice.value!.id)"
                @fill-lane-row="handleFillLaneRow"
                @batch-add="options => {
                  const created = store.addDevicesBatch(store.selectedDevice.value!, options)
                  if (created.length > 0) {
                    showNotice(`已批量生成 ${created.length} 台设备`, { canUndo: true })
                  }
                }"
              />

              <DeviceBatchInspector
                v-else-if="store.selection.value.kind === 'devices' && store.selectedDevices.value.length > 0"
                :devices="store.selectedDevices.value"
                :bores="store.doc.value.tunnel.bores"
                @update-batch="handleUpdateDevicesBatch"
                @mirror-batch="handleMirrorDevicesBatch"
                @remove-batch="handleRemoveDevicesBatch"
                @narrow-selection="store.selectDevices"
                @clear-selection="store.select({ kind: 'tunnel' })"
              />
            </div>
          </div>
        </aside>
      </div>
    </main>

    <!-- 轻量级操作反馈条（带撤销窗口） -->
    <div
      v-if="toast"
      role="status"
      aria-live="polite"
      class="studio-toast fixed bottom-5 left-1/2 -translate-x-1/2 px-3.5 py-2 rounded-[8px] border border-solid text-[12px] shadow-xl z-50 flex items-center gap-2.5 max-w-[calc(100vw-32px)]"
      :class="
        toast.tone === 'error'
          ? 'bg-[#2e1419] border-[#f06e64]/55 text-[#ffc4be]'
          : 'bg-[#1a2233] border-[#334361] text-[var(--ide-text)]'
      "
    >
      <StudioIcon
        :name="toast.tone === 'error' ? 'alert' : 'check'"
        :size="14"
        :class="toast.tone === 'error' ? 'text-[#f06e64]' : 'text-[#34c98e]'"
      />
      <span class="truncate">{{ toast.message }}</span>
      <button
        v-if="toast.canUndo && store.canUndo.value"
        type="button"
        class="px-2 py-0.5 rounded bg-[#2b74ff]/20 hover:bg-[#2b74ff]/35 border border-solid border-[#2b74ff]/45 text-[#7eb0ff] text-[11.5px] font-600 cursor-pointer shrink-0"
        @click="handleToastUndo"
      >
        撤销
      </button>
    </div>
  </div>
</template>
