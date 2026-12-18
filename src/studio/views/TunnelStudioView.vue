<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { ElMessageBox } from 'element-plus'
import { useAppRouter } from '../../router'
import { useTunnelStudioStore } from '../store/useTunnelStudioStore'
import { FACILITY_REGISTRY } from '../registry/facilityRegistry'
import { DEVICE_CATALOG } from '../devices/deviceCatalog'
import type { GeoPoint } from '../schema/tunnelSchema'
import { STUDIO_SCENE_PRESETS, type StudioScenePresetId } from '../schema/defaultScene'
import { resolveConnectorGeometry } from '../geometry/tunnelGroupMath'
import type { CenterlinePresetKind } from '../geometry/centerlineMath'
import type { CenterlinePointKey } from '../engine/studioCenterlineEditor'
import StudioTopBar from '../components/StudioTopBar.vue'
import StudioAssetLibrary from '../components/StudioAssetLibrary.vue'
import StudioSceneTree from '../components/StudioSceneTree.vue'
import StudioViewport from '../components/StudioViewport.vue'
import StudioIcon, { type StudioIconName } from '../components/StudioIcon.vue'
import TunnelBodyInspector from '../components/inspectors/TunnelBodyInspector.vue'
import BoreInspector from '../components/inspectors/BoreInspector.vue'
import FacilityInspector from '../components/inspectors/FacilityInspector.vue'
import DeviceInspector from '../components/inspectors/DeviceInspector.vue'
import DeviceBatchInspector from '../components/inspectors/DeviceBatchInspector.vue'
import ConnectorInspector from '../components/inspectors/ConnectorInspector.vue'
import type {
  ConnectorOwnership,
  ConnectorStructureType,
} from '../schema/tunnelSchema'
import '../studio-theme.css'

const { navigateTo } = useAppRouter()
const store = useTunnelStudioStore()

const RIGHT_PANEL_WIDTH_KEY = 'codex-aigis:studio-right-panel-width'
const DEFAULT_RIGHT_PANEL_WIDTH = 324
const MIN_RIGHT_PANEL_WIDTH = 260
const MAX_RIGHT_PANEL_WIDTH = 560

function loadSavedRightPanelWidth(): number {
  if (typeof window === 'undefined') return DEFAULT_RIGHT_PANEL_WIDTH
  try {
    const raw = Number(window.localStorage.getItem(RIGHT_PANEL_WIDTH_KEY))
    if (Number.isFinite(raw) && raw >= MIN_RIGHT_PANEL_WIDTH && raw <= MAX_RIGHT_PANEL_WIDTH) {
      return Math.round(raw)
    }
  } catch {
    // 忽略本地存储读取异常
  }
  return DEFAULT_RIGHT_PANEL_WIDTH
}

const viewportRef = ref<InstanceType<typeof StudioViewport> | null>(null)
const isCompactViewport = ref(false)
const leftDrawerOpen = ref(true)
const rightOpen = ref(true)
const rightPanelWidth = ref<number>(loadSavedRightPanelWidth())
const isResizingRightPanel = ref(false)
let resizeStartX = 0
let resizeStartWidth = DEFAULT_RIGHT_PANEL_WIDTH
const centerlineEditVisible = ref(false)
const selectedControlPointKey = ref<CenterlinePointKey | null>(null)
const addTunnelDialogOpen = ref(false)
const newTunnelForm = ref<{
  name: string
  mode: 'continue' | 'coordinates'
  gapMeters: number
  lengthMeters: number
  turnAngleDeg: number
  structureType: ConnectorStructureType
  ownership: ConnectorOwnership
  startLon: number
  startLat: number
  startElev: number
  endLon: number
  endLat: number
  endElev: number
}>({
  name: '',
  mode: 'continue',
  gapMeters: 400,
  lengthMeters: 900,
  turnAngleDeg: 0,
  structureType: 'open_road',
  ownership: 'none',
  startLon: 103.59,
  startLat: 30.91,
  startElev: 700,
  endLon: 103.60,
  endLat: 30.91,
  endElev: 700,
})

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

function onRightPanelResizeMove(event: PointerEvent): void {
  if (!isResizingRightPanel.value) return
  const deltaX = resizeStartX - event.clientX
  const maxAllowed = Math.min(MAX_RIGHT_PANEL_WIDTH, Math.max(MIN_RIGHT_PANEL_WIDTH, window.innerWidth - 120))
  rightPanelWidth.value = Math.round(
    Math.max(MIN_RIGHT_PANEL_WIDTH, Math.min(maxAllowed, resizeStartWidth + deltaX)),
  )
}

function stopRightPanelResize(): void {
  if (!isResizingRightPanel.value) return
  isResizingRightPanel.value = false
  window.removeEventListener('pointermove', onRightPanelResizeMove)
  window.removeEventListener('pointerup', stopRightPanelResize)
  document.body.style.cursor = ''
  try {
    window.localStorage.setItem(RIGHT_PANEL_WIDTH_KEY, String(rightPanelWidth.value))
  } catch {
    // 忽略本地存储写入异常
  }
}

function startRightPanelResize(event: PointerEvent): void {
  if (event.button !== 0) return
  event.preventDefault()
  isResizingRightPanel.value = true
  resizeStartX = event.clientX
  resizeStartWidth = rightPanelWidth.value
  document.body.style.cursor = 'col-resize'
  window.addEventListener('pointermove', onRightPanelResizeMove)
  window.addEventListener('pointerup', stopRightPanelResize)
}

function resetRightPanelWidth(): void {
  rightPanelWidth.value = DEFAULT_RIGHT_PANEL_WIDTH
  try {
    window.localStorage.setItem(RIGHT_PANEL_WIDTH_KEY, String(DEFAULT_RIGHT_PANEL_WIDTH))
  } catch {
    // 忽略本地存储写入异常
  }
}

onBeforeUnmount(() => {
  stopRightPanelResize()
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

const editingConnectorId = computed(() => store.selectedConnector.value?.id ?? null)

const editingConnectorLength = computed(() => {
  const conn = store.selectedConnector.value
  if (!conn) return 400
  const fromUnit = store.groupTunnels.value.find(t => t.id === conn.fromTunnelId)
  const toUnit = store.groupTunnels.value.find(t => t.id === conn.toTunnelId)
  if (!fromUnit || !toUnit) return Math.max(20, conn.gapMeters)
  return Math.max(
    20,
    resolveConnectorGeometry(
      fromUnit.tunnel,
      toUnit.tunnel,
      conn.structureType,
      conn.controlPoints,
    ).actualGapMeters,
  )
})

const inspectorMeta = computed<{
  badge: string
  title: string
  icon: StudioIconName
}>(() => {
  const sel = store.selection.value
  if (sel.kind === 'connector' && store.selectedConnector.value) {
    return {
      badge: '连接段',
      title: store.selectedConnector.value.name,
      icon: 'layers',
    }
  }
  if (sel.kind === 'connector_facility' && store.selectedConnectorFacility.value) {
    const f = store.selectedConnectorFacility.value
    return {
      badge: `连接段·${FACILITY_REGISTRY[f.type]?.shortLabel ?? '设施'}`,
      title: f.name,
      icon: 'layers',
    }
  }
  if (sel.kind === 'connector_device' && store.selectedConnectorDevice.value) {
    const d = store.selectedConnectorDevice.value
    return {
      badge: `连接段·${DEVICE_CATALOG[d.kind]?.shortLabel ?? '设备'}`,
      title: d.name,
      icon: 'cpu',
    }
  }
  if (sel.kind === 'tunnel' || sel.kind === 'wall') {
    return {
      badge: '隧道本体',
      title: store.doc.value.tunnel.name || '未命名隧道',
      icon: 'tunnel',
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

function handleToggleCenterlineEdit(): void {
  centerlineEditVisible.value = !centerlineEditVisible.value
  if (centerlineEditVisible.value) {
    selectedControlPointKey.value = null
    if (editingConnectorId.value) {
      viewportRef.value?.focusConnector(editingConnectorId.value)
      showNotice('已开启连接段 3D 弯道编辑：按住控制点直接拖拽掰弯，点击「+ 加弯点」插入新弯道点')
    } else {
      store.select({ kind: 'tunnel' })
      viewportRef.value?.focusPreset('overview')
      showNotice('已开启 3D 弯道编辑：按住中线上的控制点直接拖拽掰弯，点击「+ 加弯点」插入新控制点')
    }
  } else {
    selectedControlPointKey.value = null
  }
}

function handleApplyCenterlinePreset(preset: CenterlinePresetKind): void {
  store.applyCenterlinePreset(preset)
  selectedControlPointKey.value = null
  const label = preset === 'straight' ? '直线中线' : preset === 'gentle_arc' ? '平缓单弯' : 'S 形弯道'
  showNotice(`已切换为「${label}」，全部设施与设备已自动沿新中线桩号贴合`, { canUndo: true })
}

function handleMoveControlPoint(key: CenterlinePointKey, nextPoint: GeoPoint): void {
  if (editingConnectorId.value) {
    if (key === 'start' || key === 'end') {
      showNotice('连接段起终点与相邻隧道洞门绑定，请拖动中间控制点或点击「+ 加弯点」调整弯曲')
      return
    }
    store.moveConnectorControlPoint(editingConnectorId.value, key, nextPoint)
    showNotice('已更新连接段弯曲中线与全部设备位置', { canUndo: true })
    return
  }
  store.moveCenterlineControlPoint(key, nextPoint)
  showNotice('已更新中线控制点位置，隧道与全部设备已自动跟随弯曲', { canUndo: true })
}

function handleInsertControlPoint(segmentIndex: number): void {
  if (editingConnectorId.value) {
    const created = store.insertConnectorControlPoint(editingConnectorId.value, segmentIndex)
    if (created) {
      selectedControlPointKey.value = created.id
      showNotice(`已在连接段插入「${created.label ?? '连接弯点'}」，直接拖动控制点即可掰弯道路`, { canUndo: true })
    }
    return
  }
  const created = store.insertCenterlineControlPoint(segmentIndex)
  selectedControlPointKey.value = created.id
  showNotice(`已插入中间控制点「${created.label ?? '弯道点'}」，可拖动箭头调整弯道形状`, { canUndo: true })
}

function handleFocusControlPoint(key: CenterlinePointKey, point: GeoPoint): void {
  centerlineEditVisible.value = true
  selectedControlPointKey.value = key
  viewportRef.value?.focusControlPoint(point)
}

function handleImportCenterline(points: GeoPoint[]): void {
  store.importCenterlinePoints(points)
  selectedControlPointKey.value = null
  window.setTimeout(() => {
    viewportRef.value?.focusPreset('overview')
  }, 240)
  showNotice(`已导入 ${points.length} 个里程桩坐标并生成弯曲隧道`, { canUndo: true })
}

function handleSelectGroupTunnel(tunnelId: string): void {
  const prevId = store.activeTunnelId.value
  const switched = store.setActiveTunnel(tunnelId)
  if (!switched) return
  selectedControlPointKey.value = null
  if (prevId !== tunnelId) {
    window.setTimeout(() => {
      viewportRef.value?.focusPreset('start_portal')
    }, 320)
    const target = store.groupTunnels.value.find(t => t.id === tunnelId)
    showNotice(`已切换至「${target?.tunnel.name ?? '隧道'}」`)
  }
}

function handleSelectConnector(connectorId: string): void {
  selectedControlPointKey.value = null
  store.select({ kind: 'connector', id: connectorId })
  viewportRef.value?.focusConnector(connectorId)
}

function focusConnectorFacilityDeferred(connectorId: string, facilityId: string): void {
  // 等待 StudioViewport 120ms 防抖同步场景后再飞镜对焦新设施
  window.setTimeout(() => {
    viewportRef.value?.focusConnectorFacility(connectorId, facilityId)
  }, 180)
}

function focusConnectorDeviceDeferred(connectorId: string, deviceId: string): void {
  // 等待 StudioViewport 120ms 防抖同步场景后再飞镜对焦新设备
  window.setTimeout(() => {
    viewportRef.value?.focusConnectorDevice(connectorId, deviceId)
  }, 180)
}

function openAddTunnelDialog(): void {
  const count = store.groupTunnels.value.length
  const last = store.groupTunnels.value[count - 1]?.tunnel
  const baseEnd = last?.endPoint ?? store.doc.value.tunnel.endPoint
  newTunnelForm.value = {
    name: `青山${count + 1}号隧道`,
    mode: 'continue',
    gapMeters: 400,
    lengthMeters: 900,
    turnAngleDeg: 0,
    structureType: 'open_road',
    ownership: 'none',
    startLon: Number((baseEnd.longitude + 0.005).toFixed(6)),
    startLat: baseEnd.latitude,
    startElev: baseEnd.elevation,
    endLon: Number((baseEnd.longitude + 0.015).toFixed(6)),
    endLat: baseEnd.latitude,
    endElev: baseEnd.elevation,
  }
  addTunnelDialogOpen.value = true
}

function handleQuickGapSelect(gap: number): void {
  newTunnelForm.value.gapMeters = gap
  if (gap === 0) {
    newTunnelForm.value.structureType = 'shed'
    newTunnelForm.value.ownership = 'prev_tunnel'
  } else if (newTunnelForm.value.structureType === 'shed') {
    newTunnelForm.value.structureType = 'open_road'
    newTunnelForm.value.ownership = 'none'
  }
}

function handleConfirmAddTunnel(): void {
  const form = newTunnelForm.value
  const created = store.addTunnelToGroup({
    name: form.name.trim() || `隧道 #${store.groupTunnels.value.length + 1}`,
    mode: form.mode,
    gapMeters: form.gapMeters,
    lengthMeters: form.lengthMeters,
    turnAngleDeg: form.turnAngleDeg,
    structureType: form.structureType,
    ownership: form.ownership,
    startPoint:
      form.mode === 'coordinates'
        ? { longitude: form.startLon, latitude: form.startLat, elevation: form.startElev }
        : undefined,
    endPoint:
      form.mode === 'coordinates'
        ? { longitude: form.endLon, latitude: form.endLat, elevation: form.endElev }
        : undefined,
  })
  addTunnelDialogOpen.value = false
  selectedControlPointKey.value = null
  window.setTimeout(() => {
    viewportRef.value?.focusPreset('group_overview')
  }, 360)
  showNotice(`已新增「${created.tunnel.name}」并自动生成连接段`, { canUndo: true })
}

async function handleCalibrateTerrain(): Promise<void> {
  if (!viewportRef.value) return
  showNotice('正在沿线采样 Cesium 真实地形高程并体检埋深…')
  const report = await viewportRef.value.inspectTerrainProfile()
  if (!report || !report.terrainAvailable) {
    showNotice('当前未加载有效地形高程服务（或处于离线椭球模式），无法采样实景地形')
    return
  }

  const lines = report.reports.map(r => {
    const status =
      r.maxExposureMeters > 0.05
        ? `⚠️ 破土露头 ${r.maxExposureMeters}m（${r.exposedSampleCount}/${r.totalSampleCount}点）`
        : `✅ 最小埋深 ${r.minBodyCoverMeters}m`
    return `${r.tunnelName}：地形 ${r.minTerrainElevation}~${r.maxTerrainElevation}m，${status}`
  })
  const summaryHeader = report.hasAnyExposure
    ? `检测到隧道洞身破土穿模（最大露头 ${report.worstExposureMeters} m）。是否按实测地形自动标定安全埋深（保持平纵分离且纵坡 ≤ ±3%，最小覆土 6 m）？`
    : `当前各隧道洞身均在山体之下（全线最小埋深 ${report.minBodyCoverMeters} m）。是否仍按实测地形重新标定最贴近洞口的安全高程？`

  try {
    await ElMessageBox.confirm(
      `${summaryHeader}\n\n${lines.join('\n')}`,
      '实景地形埋深体检与防穿模标定',
      {
        confirmButtonText: '一键标定埋深',
        cancelButtonText: '仅查看结果',
        type: report.hasAnyExposure ? 'warning' : 'info',
      },
    )
    const calibrated = await viewportRef.value.calibrateTerrainElevations({
      minSafeCoverMeters: 6,
      maxGradePercent: 3.0,
    })
    if (!calibrated) {
      showNotice('地形高程标定失败，请确认已切换到实景地形并等待地形瓦片加载完成')
      return
    }
    store.applyCalibratedGroupVerticalProfile(calibrated.tunnels, calibrated.connectors)
    showNotice(
      `已完成地形埋深标定：纵坡 ${calibrated.gradePercent}%（${calibrated.startElevation}m → ${calibrated.endElevation}m），最小覆土 ${calibrated.afterMinCover}m`,
      { canUndo: true },
    )
  } catch {
    // 用户仅查看体检结果
  }
}

async function handleSmoothGroupVertical(): Promise<void> {
  const count = store.groupTunnels.value.length
  if (count === 0) return
  try {
    await ElMessageBox.confirm(
      `将重新按沿线累计水平里程顺平全部 ${count} 座隧道及连接段的高程，并开启平纵分离（恒定纵坡），彻底消除“过山车”起伏与隧道间高程跳变。操作支持「撤销」恢复。`,
      '一键顺平隧道群纵坡',
      {
        confirmButtonText: '首尾连坡顺平（推荐）',
        cancelButtonText: '全群水平拉平',
        distinguishCancelAndClose: true,
        type: 'info',
      },
    )
    const res = store.smoothGroupVerticalProfile('uniform_grade')
    showNotice(
      `已顺平 ${res.tunnelCount} 座隧道纵断面（统一纵坡 ${res.gradePercent}% ，高程 ${res.startElevation}m → ${res.endElevation}m）`,
      { canUndo: true },
    )
  } catch (action) {
    if (action === 'cancel') {
      const res = store.smoothGroupVerticalProfile('level')
      showNotice(
        `已将全部 ${res.tunnelCount} 座隧道与连接段水平拉平至 ${res.startElevation}m`,
        { canUndo: true },
      )
    }
  }
}

async function handleRemoveTunnel(tunnelId: string): Promise<void> {
  const target = store.groupTunnels.value.find(t => t.id === tunnelId)
  if (!target || store.groupTunnels.value.length <= 1) return
  try {
    await ElMessageBox.confirm(
      `确认从隧道群移除「${target.tunnel.name}」？操作支持「撤销」恢复。`,
      '移除隧道',
      { confirmButtonText: '确认移除', cancelButtonText: '取消', type: 'warning' },
    )
    if (store.removeTunnelFromGroup(tunnelId)) {
      selectedControlPointKey.value = null
      showNotice(`已移除「${target.tunnel.name}」`, { canUndo: true })
    }
  } catch {
    // 用户取消
  }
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
        cancelButtonText: '仅布设设备',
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

async function handleSelectScenePreset(presetId: StudioScenePresetId): Promise<void> {
  if (store.activeScenePresetId.value === presetId) return
  const preset = STUDIO_SCENE_PRESETS.find(item => item.id === presetId)
  centerlineEditVisible.value = false
  selectedControlPointKey.value = null
  const { deviceCount } = store.loadScenePreset(presetId)
  const extra = deviceCount > 0 ? `（含 ${deviceCount} 台可交互设备）` : ''
  showNotice(`已切换至「${preset?.label ?? presetId}」${extra}`, { canUndo: true })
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
</script>

<template>
  <div class="studio-shell w-full h-screen flex flex-col overflow-hidden select-none">
    <!-- 顶部 44px 贴边工具栏 -->
    <StudioTopBar
      :tunnel-name="store.doc.value.tunnel.name"
      :active-preset-id="store.activeScenePresetId.value"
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
      @select-preset="handleSelectScenePreset"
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
          @add-facility="type => {
            if (editingConnectorId && store.selectedConnector.value) {
              const targetConnId = editingConnectorId
              const targetConnName = store.selectedConnector.value.name
              const created = store.addConnectorFacility(targetConnId, type)
              if (created) {
                focusConnectorFacilityDeferred(targetConnId, created.id)
                showNotice(`已向「${targetConnName}」添加设施「${created.name}」`, { canUndo: true })
              }
              if (isCompactViewport) leftDrawerOpen = false
              return
            }
            const created = store.addFacility(type)
            viewportRef?.focusFacility(created)
            showNotice(`已添加「${created.name}」`)
            if (isCompactViewport) leftDrawerOpen = false
          }"
          @add-device="kind => {
            if (editingConnectorId && store.selectedConnector.value) {
              const targetConnId = editingConnectorId
              const targetConnName = store.selectedConnector.value.name
              const res = store.addConnectorDevice(targetConnId, kind)
              if (res) {
                focusConnectorDeviceDeferred(targetConnId, res.item.id)
                showNotice(
                  `已向「${targetConnName}」布设设备「${res.item.name}」`,
                  { canUndo: true },
                )
              }
              if (isCompactViewport) leftDrawerOpen = false
              return
            }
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
        :selected-connector-facility="
          store.selection.value.kind === 'connector_facility'
            ? { connectorId: store.selection.value.connectorId, id: store.selection.value.id }
            : null
        "
        :selected-connector-device="
          store.selection.value.kind === 'connector_device'
            ? { connectorId: store.selection.value.connectorId, id: store.selection.value.id }
            : null
        "
        :centerline-edit-visible="centerlineEditVisible"
        :selected-control-point-key="selectedControlPointKey"
        :editing-connector-id="editingConnectorId"
        :wall-visible="store.doc.value.wall.visible"
        @select-facility="id => { selectedControlPointKey = null; store.select({ kind: 'facility', id }) }"
        @move-facility="(id, patch) => store.updateFacility(id, patch)"
        @select-device="id => { selectedControlPointKey = null; store.select({ kind: 'device', id }) }"
        @move-device="(id, patch) => {
          const res = store.updateDevice(id, patch)
          if (res.notice) showNotice(res.notice)
        }"
        @toggle-centerline-edit="handleToggleCenterlineEdit"
        @select-control-point="key => {
          selectedControlPointKey = key
          if (!editingConnectorId) store.select({ kind: 'tunnel' })
        }"
        @move-control-point="handleMoveControlPoint"
        @insert-control-point="handleInsertControlPoint"
        @select-group-tunnel="handleSelectGroupTunnel"
        @select-connector="handleSelectConnector"
        @select-connector-device="(connId, devId) => {
          selectedControlPointKey = null
          store.select({ kind: 'connector_device', connectorId: connId, id: devId })
        }"
        @move-connector-device="(connId, devId, patch) => store.updateConnectorDevice(connId, devId, patch)"
        @select-connector-facility="(connId, facId) => {
          selectedControlPointKey = null
          store.select({ kind: 'connector_facility', connectorId: connId, id: facId })
        }"
        @move-connector-facility="(connId, facId, patch) => store.updateConnectorFacility(connId, facId, patch)"
        @toggle-wall-visible="store.updateWall({ visible: !store.doc.value.wall.visible })"
      />

      <!-- 右侧：Realibox 风格上下分栏（左侧边缘支持鼠标拖拽调节宽度） -->
      <div
        v-show="rightOpen"
        :class="
          isCompactViewport
            ? 'absolute inset-y-0 right-0 z-30 flex min-h-0 shadow-2xl'
            : 'relative flex min-h-0 shrink-0'
        "
      >
        <!-- 右侧栏左边缘拖拽调宽手柄（横跨边线左右各 4px，不占布局宽度且易于抓取） -->
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="拖拽调节右侧场景大纲宽度"
          title="左右拖拽调节面板宽度（双击恢复默认）"
          class="absolute inset-y-0 -left-[4px] w-[8px] cursor-col-resize z-30 flex items-center justify-center group"
          @pointerdown="startRightPanelResize"
          @dblclick="resetRightPanelWidth"
        >
          <span
            class="w-[2px] h-full transition-colors"
            :class="
              isResizingRightPanel
                ? 'bg-atlas-accent'
                : 'bg-transparent group-hover:bg-atlas-accent/70'
            "
          />
        </div>

        <aside
          aria-label="场景大纲与属性配置面板"
          :style="{ width: `${rightPanelWidth}px` }"
          class="max-w-[calc(100vw-56px)] shrink-0 flex flex-col min-h-0 bg-[var(--ide-panel)] border-0 border-l border-solid border-[var(--ide-border)] overflow-hidden"
        >
          <!-- 右上：场景层级大纲树 -->
          <StudioSceneTree
            :doc="store.doc.value"
            :selection="store.selection.value"
            @select="store.select"
            @select-tunnel="handleSelectGroupTunnel"
            @select-connector="handleSelectConnector"
            @add-tunnel="openAddTunnelDialog"
            @smooth-group-vertical="handleSmoothGroupVertical"
            @calibrate-terrain="handleCalibrateTerrain"
            @remove-tunnel="handleRemoveTunnel"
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
                <StudioIcon :name="inspectorMeta.icon" :size="13" class="text-atlas-accent" />
                <h2
                  class="m-0 text-[12px] font-600 text-[var(--ide-text)] truncate"
                  :title="inspectorMeta.title"
                >
                  {{ inspectorMeta.title }}
                </h2>
                <span class="px-1.5 py-0.2 rounded bg-atlas-accent/16 text-atlas-accent text-[11px] font-500 shrink-0">
                  {{ inspectorMeta.badge }}
                </span>
              </div>
              <span class="inline-flex items-center gap-1 text-[11px] text-atlas-ok shrink-0">
                <span class="w-1.5 h-1.5 rounded-full bg-atlas-ok" aria-hidden="true" />
                实时
              </span>
            </div>

            <div class="studio-inspector-body flex-1 overflow-y-auto studio-scroll min-h-0">
              <div
                v-if="store.validationErrors.value.length > 0"
                role="alert"
                class="m-3 p-2.5 rounded-[6px] bg-atlas-danger/12 border border-solid border-atlas-danger/45 text-[12px] text-atlas-danger space-y-1"
              >
                <div class="font-600 flex items-center gap-1.5">
                  <StudioIcon name="alert" :size="12" />
                  <span>配置校验提醒</span>
                </div>
                <ul class="m-0 pl-4 space-y-0.5">
                  <li v-for="(err, idx) in store.validationErrors.value" :key="idx">{{ err }}</li>
                </ul>
              </div>

              <ConnectorInspector
                v-if="store.selection.value.kind === 'connector' && store.selectedConnector.value"
                :connector="store.selectedConnector.value"
                :tunnels="store.groupTunnels.value"
                :centerline-edit-visible="centerlineEditVisible"
                @update="patch => store.updateConnector(store.selectedConnector.value!.id, patch)"
                @reposition-gap="gap => {
                  store.repositionAfterConnectorGap(store.selectedConnector.value!.id, gap)
                  showNotice(`已按 ${gap} m 间隔重新衔接后续隧道`, { canUndo: true })
                }"
                @focus="viewportRef?.focusConnector(store.selectedConnector.value!.id)"
                @select-tunnel="handleSelectGroupTunnel"
                @toggle-centerline-edit="handleToggleCenterlineEdit"
                @apply-centerline-preset="preset => {
                  store.applyConnectorCenterlinePreset(store.selectedConnector.value!.id, preset)
                  showNotice('已应用连接段弯道形态', { canUndo: true })
                }"
                @insert-control-point="segIdx => handleInsertControlPoint(segIdx)"
                @move-control-point="(key, pt) => handleMoveControlPoint(key, pt)"
                @remove-control-point="ptId => {
                  store.removeConnectorControlPoint(store.selectedConnector.value!.id, ptId)
                  showNotice('已删除连接段弯道点', { canUndo: true })
                }"
                @focus-control-point="handleFocusControlPoint"
                @select-facility="facId => {
                  const connId = store.selectedConnector.value!.id
                  store.select({ kind: 'connector_facility', connectorId: connId, id: facId })
                  viewportRef?.focusConnectorFacility(connId, facId)
                }"
                @remove-facility="facId => {
                  store.removeConnectorFacility(store.selectedConnector.value!.id, facId)
                  showNotice('已删除连接段设施', { canUndo: true })
                }"
                @select-device="devId => {
                  store.select({ kind: 'connector_device', connectorId: store.selectedConnector.value!.id, id: devId })
                  viewportRef?.focusConnectorDevice(store.selectedConnector.value!.id, devId)
                }"
                @remove-device="devId => {
                  store.removeConnectorDevice(store.selectedConnector.value!.id, devId)
                  showNotice('已删除连接段设备', { canUndo: true })
                }"
              />

              <div
                v-else-if="
                  store.selection.value.kind === 'connector_facility' &&
                  store.selectedConnector.value &&
                  store.selectedConnectorFacility.value
                "
                class="space-y-2"
              >
                <div class="px-3 pt-2.5">
                  <button
                    type="button"
                    class="w-full px-2.5 py-1.5 rounded-[6px] border border-solid border-white/15 bg-white/5 hover:bg-white/10 text-[12px] text-atlas-accent cursor-pointer text-left"
                    @click="store.select({ kind: 'connector', id: store.selectedConnector.value!.id })"
                  >
                    ← 返回连接段「{{ store.selectedConnector.value.name }}」
                  </button>
                </div>
                <FacilityInspector
                  :facility="store.selectedConnectorFacility.value"
                  :bores="store.doc.value.tunnel.bores"
                  :tunnel-length="editingConnectorLength"
                  @update="patch => store.updateConnectorFacility(store.selectedConnector.value!.id, store.selectedConnectorFacility.value!.id, patch)"
                  @focus="viewportRef?.focusConnectorFacility(store.selectedConnector.value!.id, store.selectedConnectorFacility.value!.id)"
                  @duplicate="() => {
                    const connId = store.selectedConnector.value!.id
                    const created = store.addConnectorFacility(connId, store.selectedConnectorFacility.value!.type)
                    if (created) {
                      focusConnectorFacilityDeferred(connId, created.id)
                      showNotice(`已复制设施「${created.name}」`, { canUndo: true })
                    }
                  }"
                  @remove="() => {
                    store.removeConnectorFacility(store.selectedConnector.value!.id, store.selectedConnectorFacility.value!.id)
                    showNotice('已删除连接段设施', { canUndo: true })
                  }"
                />
              </div>

              <div
                v-else-if="
                  store.selection.value.kind === 'connector_device' &&
                  store.selectedConnector.value &&
                  store.selectedConnectorDevice.value
                "
                class="space-y-2"
              >
                <div class="px-3 pt-2.5">
                  <button
                    type="button"
                    class="w-full px-2.5 py-1.5 rounded-[6px] border border-solid border-white/15 bg-white/5 hover:bg-white/10 text-[12px] text-atlas-accent cursor-pointer text-left"
                    @click="store.select({ kind: 'connector', id: store.selectedConnector.value!.id })"
                  >
                    ← 返回连接段「{{ store.selectedConnector.value.name }}」
                  </button>
                </div>
                <DeviceInspector
                  :device="store.selectedConnectorDevice.value"
                  :bores="store.doc.value.tunnel.bores"
                  :tunnel-length="editingConnectorLength"
                  :all-devices="store.selectedConnector.value.devices ?? []"
                  @update="patch => store.updateConnectorDevice(store.selectedConnector.value!.id, store.selectedConnectorDevice.value!.id, patch)"
                  @focus="viewportRef?.focusConnectorDevice(store.selectedConnector.value!.id, store.selectedConnectorDevice.value!.id)"
                  @duplicate="() => {
                    const connId = store.selectedConnector.value!.id
                    const res = store.addConnectorDevice(connId, store.selectedConnectorDevice.value!.kind)
                    if (res) {
                      focusConnectorDeviceDeferred(connId, res.item.id)
                      showNotice(`已复制设备「${res.item.name}」`, { canUndo: true })
                    }
                  }"
                  @remove="() => {
                    store.removeConnectorDevice(store.selectedConnector.value!.id, store.selectedConnectorDevice.value!.id)
                    showNotice('已删除连接段设备', { canUndo: true })
                  }"
                />
              </div>

              <TunnelBodyInspector
                v-else-if="store.selection.value.kind === 'tunnel' || store.selection.value.kind === 'wall'"
                :tunnel="store.doc.value.tunnel"
                :wall="store.doc.value.wall"
                :alignment="store.alignment.value"
                :centerline-edit-visible="centerlineEditVisible"
                :selected-control-point-key="selectedControlPointKey"
                @apply-tunnel="handleApplyTunnel"
                @update-wall="store.updateWall"
                @swap-directions="() => {
                  store.swapBoreDirections()
                  showNotice('已互换双洞上下行方向', { canUndo: true })
                }"
                @apply-preset="handleApplyCenterlinePreset"
                @toggle-centerline-edit="handleToggleCenterlineEdit"
                @focus-control-point="handleFocusControlPoint"
                @import-centerline="handleImportCenterline"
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

    <!-- 新增隧道到隧道群深色模态弹窗 -->
    <Teleport to="body">
      <div
        v-if="addTunnelDialogOpen"
        class="fixed inset-0 z-50 flex items-center justify-center bg-black/65 backdrop-blur-sm p-4"
        @click.self="addTunnelDialogOpen = false"
      >
        <div
          role="dialog"
          aria-modal="true"
          aria-label="向隧道群新增隧道"
          class="w-[460px] max-w-full rounded-[10px] bg-[#121928] border border-solid border-[#2d3c57] shadow-2xl overflow-hidden text-[var(--ide-text)]"
        >
          <div class="px-4 py-3 bg-[#172033] border-0 border-b border-solid border-white/10 flex items-center justify-between">
            <div class="flex items-center gap-2 text-[13px] font-600">
              <StudioIcon name="tunnel" :size="15" class="text-atlas-accent" />
              <span>向隧道群新增隧道</span>
            </div>
            <button
              type="button"
              class="w-6 h-6 rounded flex items-center justify-center bg-transparent hover:bg-white/10 border-0 text-twin-muted hover:text-white cursor-pointer"
              aria-label="关闭弹窗"
              @click="addTunnelDialogOpen = false"
            >
              <StudioIcon name="x" :size="14" />
            </button>
          </div>

          <div class="p-4 space-y-3 text-[12px]">
            <div class="space-y-1">
              <label class="text-twin-muted block">隧道名称</label>
              <el-input v-model="newTunnelForm.name" size="small" placeholder="例如：青山4号隧道" />
            </div>

            <div class="space-y-1">
              <label class="text-twin-muted block">位置创建方式</label>
              <div class="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  class="px-2.5 py-1.5 rounded-[6px] border border-solid text-[12px] font-600 cursor-pointer transition-colors"
                  :class="
                    newTunnelForm.mode === 'continue'
                      ? 'border-atlas-accent/65 bg-atlas-accent/24 text-white'
                      : 'border-white/12 bg-white/4 text-twin-muted hover:bg-white/10'
                  "
                  @click="newTunnelForm.mode = 'continue'"
                >
                  沿上一座隧道按间隔续接
                </button>
                <button
                  type="button"
                  class="px-2.5 py-1.5 rounded-[6px] border border-solid text-[12px] font-600 cursor-pointer transition-colors"
                  :class="
                    newTunnelForm.mode === 'coordinates'
                      ? 'border-atlas-accent/65 bg-atlas-accent/24 text-white'
                      : 'border-white/12 bg-white/4 text-twin-muted hover:bg-white/10'
                  "
                  @click="newTunnelForm.mode = 'coordinates'"
                >
                  独立输入起止经纬度
                </button>
              </div>
            </div>

            <template v-if="newTunnelForm.mode === 'continue'">
              <div class="space-y-1.5">
                <label class="text-twin-muted block">与上一座隧道的净间隔（米）</label>
                <div class="flex items-center gap-1.5">
                  <button
                    v-for="gap in [0, 400, 800]"
                    :key="gap"
                    type="button"
                    class="px-2.5 py-1 rounded-[6px] border border-solid text-[12px] font-500 cursor-pointer transition-colors tabular"
                    :class="
                      newTunnelForm.gapMeters === gap
                        ? 'border-atlas-ok/65 bg-atlas-ok/12 text-atlas-ok'
                        : 'border-white/12 bg-white/4 text-twin-muted hover:bg-white/10'
                    "
                    @click="handleQuickGapSelect(gap)"
                  >
                    {{ gap === 0 ? '0 m（紧邻）' : `${gap} m` }}
                  </button>
                  <el-input-number
                    v-model="newTunnelForm.gapMeters"
                    size="small"
                    class="flex-1"
                    :min="0"
                    :max="10000"
                    :step="50"
                    :controls="false"
                  />
                </div>
              </div>

              <div class="grid grid-cols-2 gap-2">
                <div class="space-y-1">
                  <label class="text-twin-muted block">新隧道长度（米）</label>
                  <el-input-number
                    v-model="newTunnelForm.lengthMeters"
                    size="small"
                    class="w-full"
                    :min="120"
                    :max="15000"
                    :step="50"
                    :controls="false"
                  />
                </div>
                <div class="space-y-1">
                  <label class="text-twin-muted block">偏转角（度，左负右正）</label>
                  <el-input-number
                    v-model="newTunnelForm.turnAngleDeg"
                    size="small"
                    class="w-full"
                    :min="-60"
                    :max="60"
                    :step="2"
                    :controls="false"
                  />
                </div>
              </div>
            </template>

            <template v-else>
              <div class="space-y-1">
                <div class="text-twin-accent font-600 text-[12px]">起点坐标（经度 / 纬度 / 高程）</div>
                <div class="grid grid-cols-3 gap-2">
                  <el-input-number v-model="newTunnelForm.startLon" size="small" :precision="6" :controls="false" />
                  <el-input-number v-model="newTunnelForm.startLat" size="small" :precision="6" :controls="false" />
                  <el-input-number v-model="newTunnelForm.startElev" size="small" :precision="1" :controls="false" />
                </div>
              </div>
              <div class="space-y-1">
                <div class="text-twin-accent font-600 text-[12px]">终点坐标（经度 / 纬度 / 高程）</div>
                <div class="grid grid-cols-3 gap-2">
                  <el-input-number v-model="newTunnelForm.endLon" size="small" :precision="6" :controls="false" />
                  <el-input-number v-model="newTunnelForm.endLat" size="small" :precision="6" :controls="false" />
                  <el-input-number v-model="newTunnelForm.endElev" size="small" :precision="1" :controls="false" />
                </div>
              </div>
            </template>

            <div class="grid grid-cols-2 gap-2 pt-1">
              <div class="space-y-1">
                <label class="text-twin-muted block">间隔段结构形态</label>
                <el-select v-model="newTunnelForm.structureType" size="small" class="w-full">
                  <el-option value="open_road" label="露天路基" />
                  <el-option value="bridge" label="桥梁连接段" />
                  <el-option value="shed" label="明洞 / 棚洞" />
                </el-select>
              </div>
              <div class="space-y-1">
                <label class="text-twin-muted block">间隔段业务归属</label>
                <el-select v-model="newTunnelForm.ownership" size="small" class="w-full">
                  <el-option value="none" label="不属于隧道" />
                  <el-option value="prev_tunnel" label="归属前隧道" />
                  <el-option value="next_tunnel" label="归属后隧道" />
                  <el-option value="group" label="隧道群公共段" />
                </el-select>
              </div>
            </div>
          </div>

          <div class="px-4 py-3 bg-[#151d2e] border-0 border-t border-solid border-white/10 flex justify-end gap-2">
            <el-button size="small" @click="addTunnelDialogOpen = false">取消</el-button>
            <el-button size="small" type="primary" @click="handleConfirmAddTunnel">确认添加</el-button>
          </div>
        </div>
      </div>
    </Teleport>

    <!-- 轻量级操作反馈条（带撤销窗口） -->
    <div
      v-if="toast"
      role="status"
      aria-live="polite"
      class="studio-toast fixed bottom-5 left-1/2 -translate-x-1/2 px-3.5 py-2 rounded-[6px] border border-solid text-[12px] shadow-xl z-50 flex items-center gap-2.5 max-w-[calc(100vw-32px)]"
      :class="
        toast.tone === 'error'
          ? 'bg-atlas-danger/12 border-atlas-danger/55 text-atlas-danger'
          : 'bg-[#1a2233] border-[#334361] text-[var(--ide-text)]'
      "
    >
      <StudioIcon
        :name="toast.tone === 'error' ? 'alert' : 'check'"
        :size="14"
        :class="toast.tone === 'error' ? 'text-atlas-danger' : 'text-atlas-ok'"
      />
      <span class="truncate">{{ toast.message }}</span>
      <button
        v-if="toast.canUndo && store.canUndo.value"
        type="button"
        class="px-2 py-0.5 rounded bg-atlas-accent/20 hover:bg-atlas-accent/35 border border-solid border-atlas-accent/45 text-atlas-accent text-[12px] font-600 cursor-pointer shrink-0"
        @click="handleToastUndo"
      >
        撤销
      </button>
    </div>
  </div>
</template>
