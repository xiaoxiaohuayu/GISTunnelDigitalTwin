import { computed, ref } from 'vue'
import {
  STUDIO_SCHEMA_VERSION,
  type BoreDirection,
  type FacilityType,
  type GeoPoint,
  type TunnelBoreConfig,
  type TunnelFacilityItem,
  type TunnelSceneDocument,
  type TunnelWallConfig,
} from '../schema/tunnelSchema'
import { createDefaultSceneDocument, validateSceneDocument, WALL_MATERIAL_PRESETS } from '../schema/defaultScene'
import { computeAlignmentMetrics, computeEndPointFromVector } from '../geometry/alignmentMath'
import { createFacilityByType } from '../registry/facilityRegistry'
import type { DeviceKind, TunnelDeviceItem } from '../devices/deviceSchema'
import { createBatchDevices, createDefaultDevice } from '../devices/deviceCatalog'
import { createMissingLaneDevicesForRow, resolveNonOverlappingPlacement } from '../devices/devicePlacement'
import {
  generateStandardDevicesForTunnel,
  generateStandardFacilitiesForTunnel,
} from '../devices/studioAutoLayout'

const STORAGE_KEY = 'codex-aigis:tunnel-studio:v1'
const MAX_HISTORY_SIZE = 50

export type SelectionTarget =
  | { kind: 'tunnel' }
  | { kind: 'bore'; id: string }
  | { kind: 'wall' }
  | { kind: 'facility'; id: string }
  | { kind: 'device'; id: string }
  | { kind: 'devices'; ids: string[] }

function cloneDoc(doc: TunnelSceneDocument): TunnelSceneDocument {
  return JSON.parse(JSON.stringify(doc)) as TunnelSceneDocument
}

function loadInitialDocument(): TunnelSceneDocument {
  if (typeof window === 'undefined') return createDefaultSceneDocument()
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (!raw) return createDefaultSceneDocument()
    const parsed = JSON.parse(raw) as Partial<TunnelSceneDocument>
    if (parsed && parsed.schemaVersion === STUDIO_SCHEMA_VERSION && parsed.tunnel && parsed.wall && Array.isArray(parsed.facilities)) {
      return parsed as TunnelSceneDocument
    }
  } catch {
    // 忽略损坏缓存并回退到默认场景
  }
  return createDefaultSceneDocument()
}

function persistDocument(doc: TunnelSceneDocument): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(doc))
  } catch {
    // 浏览器隐私模式或空间不足时静默降级
  }
}

const documentRef = ref<TunnelSceneDocument>(loadInitialDocument())
const selectionRef = ref<SelectionTarget>({ kind: 'tunnel' })
/** 当前布设目标洞筒（'auto' 表示自动跟随视角或当前选中设备所在洞筒，也可手动锁定为具体洞筒 ID） */
const targetBoreIdRef = ref<'auto' | string>('auto')
const undoStack = ref<TunnelSceneDocument[]>([])
const redoStack = ref<TunnelSceneDocument[]>([])

if (typeof window !== 'undefined') {
  window.addEventListener('storage', event => {
    if (event.key === STORAGE_KEY) {
      documentRef.value = loadInitialDocument()
    }
  })
}

function commitMutation(mutator: (draft: TunnelSceneDocument) => void): void {
  const previous = cloneDoc(documentRef.value)
  const draft = cloneDoc(documentRef.value)
  mutator(draft)
  draft.updatedAt = new Date().toISOString()

  undoStack.value.push(previous)
  if (undoStack.value.length > MAX_HISTORY_SIZE) {
    undoStack.value.shift()
  }
  redoStack.value = []

  documentRef.value = draft
  persistDocument(draft)
}

/**
 * 隧道场景编辑器响应式状态仓库（单例 Composable）
 */
export function useTunnelStudioStore() {
  const alignment = computed(() =>
    computeAlignmentMetrics(documentRef.value.tunnel.startPoint, documentRef.value.tunnel.endPoint),
  )

  const validationErrors = computed(() => validateSceneDocument(documentRef.value))
  const canUndo = computed(() => undoStack.value.length > 0)
  const canRedo = computed(() => redoStack.value.length > 0)

  const selectedBore = computed(() => {
    const sel = selectionRef.value
    if (sel.kind !== 'bore') return null
    return documentRef.value.tunnel.bores.find(b => b.id === sel.id) ?? null
  })

  const selectedFacility = computed(() => {
    const sel = selectionRef.value
    if (sel.kind !== 'facility') return null
    return documentRef.value.facilities.find(f => f.id === sel.id) ?? null
  })

  const selectedDevice = computed(() => {
    const sel = selectionRef.value
    if (sel.kind !== 'device') return null
    return (documentRef.value.devices ?? []).find(d => d.id === sel.id) ?? null
  })

  const selectedDevices = computed(() => {
    const sel = selectionRef.value
    const devices = documentRef.value.devices ?? []
    if (sel.kind === 'device') {
      const found = devices.find(d => d.id === sel.id)
      return found ? [found] : []
    }
    if (sel.kind === 'devices') {
      const idSet = new Set(sel.ids)
      return devices.filter(d => idSet.has(d.id))
    }
    return []
  })

  function select(target: SelectionTarget): void {
    selectionRef.value = target
  }

  function selectDevices(ids: string[]): void {
    const unique = Array.from(new Set(ids))
    if (unique.length === 0) {
      selectionRef.value = { kind: 'tunnel' }
    } else if (unique.length === 1) {
      selectionRef.value = { kind: 'device', id: unique[0]! }
    } else {
      selectionRef.value = { kind: 'devices', ids: unique }
    }
  }

  function toggleDeviceSelection(deviceId: string): void {
    const sel = selectionRef.value
    if (sel.kind === 'device') {
      if (sel.id === deviceId) {
        selectionRef.value = { kind: 'tunnel' }
      } else {
        selectionRef.value = { kind: 'devices', ids: [sel.id, deviceId] }
      }
      return
    }
    if (sel.kind === 'devices') {
      const exists = sel.ids.includes(deviceId)
      const next = exists ? sel.ids.filter(id => id !== deviceId) : [...sel.ids, deviceId]
      selectDevices(next)
      return
    }
    selectionRef.value = { kind: 'device', id: deviceId }
  }

  function setTargetBoreId(boreId: 'auto' | string): void {
    targetBoreIdRef.value = boreId
  }

  function undo(): void {
    const previous = undoStack.value.pop()
    if (!previous) return
    redoStack.value.push(cloneDoc(documentRef.value))
    documentRef.value = previous
    persistDocument(previous)
  }

  function redo(): void {
    const next = redoStack.value.pop()
    if (!next) return
    undoStack.value.push(cloneDoc(documentRef.value))
    documentRef.value = next
    persistDocument(next)
  }

  /** 更新隧道本体基础属性（名称、编号、起止点、洞口拱形结构） */
  function updateTunnelBody(patch: Partial<TunnelSceneDocument['tunnel']>): void {
    commitMutation(draft => {
      Object.assign(draft.tunnel, patch)
    })
  }

  /** 一次性应用隧道本体配置（用于编辑面板“应用配置”按钮，避免逐字触发 3D 重建） */
  function applyTunnelBodyConfig(nextTunnel: TunnelSceneDocument['tunnel']): void {
    commitMutation(draft => {
      draft.tunnel = JSON.parse(JSON.stringify(nextTunnel)) as TunnelSceneDocument['tunnel']
    })
  }

  function updatePortalArch(patch: Partial<TunnelSceneDocument['tunnel']['portalArch']>): void {
    commitMutation(draft => {
      Object.assign(draft.tunnel.portalArch, patch)
    })
  }

  function updateGeoPoint(which: 'startPoint' | 'endPoint', patch: Partial<GeoPoint>): void {
    commitMutation(draft => {
      Object.assign(draft.tunnel[which], patch)
    })
  }

  /** 一次性更新起终点高程（支持单步撤销） */
  function updatePortalElevations(startElevation: number, endElevation: number): void {
    commitMutation(draft => {
      draft.tunnel.startPoint.elevation = startElevation
      draft.tunnel.endPoint.elevation = endElevation
    })
  }

  /** 通过修改水平长度、方位角或纵坡，自动反算终点经纬度高程 */
  function applyAlignmentVector(next: { horizontalLength?: number; headingDeg?: number; gradePercent?: number }): void {
    const current = alignment.value
    const nextEnd = computeEndPointFromVector(
      documentRef.value.tunnel.startPoint,
      next.horizontalLength ?? current.horizontalLength,
      next.headingDeg ?? current.headingDeg,
      next.gradePercent ?? current.gradePercent,
    )
    updateGeoPoint('endPoint', nextEnd)
  }

  /** 新增隧道洞筒（支持从单洞扩展到双洞或多洞） */
  function addBore(): TunnelBoreConfig {
    const existing = documentRef.value.tunnel.bores
    const nextIndex = existing.length + 1
    const direction: BoreDirection = existing.length % 2 === 0 ? 'upbound' : 'downbound'
    const maxOffset = existing.reduce((acc, b) => Math.max(acc, Math.abs(b.lateralOffset)), 0)
    const offset = existing.length === 0 ? 0 : (existing.length % 2 === 1 ? maxOffset + 24 : -(maxOffset + 24))
    const newBore: TunnelBoreConfig = {
      id: `bore-${Date.now().toString(36)}`,
      name: direction === 'upbound' ? `上行洞 #${nextIndex}` : `下行洞 #${nextIndex}`,
      direction,
      laneCount: 2,
      laneWidth: 3.75,
      lateralOffset: existing.length === 1 ? -existing[0]!.lateralOffset || 14 : offset,
      startChainage: existing[0]?.startChainage ?? 10000,
      visible: true,
    }
    commitMutation(draft => {
      draft.tunnel.bores.push(newBore)
    })
    select({ kind: 'bore', id: newBore.id })
    return newBore
  }

  function updateBore(boreId: string, patch: Partial<TunnelBoreConfig>): void {
    commitMutation(draft => {
      const target = draft.tunnel.bores.find(b => b.id === boreId)
      if (target) Object.assign(target, patch)
    })
  }

  function removeBore(boreId: string): void {
    if (documentRef.value.tunnel.bores.length <= 1) return
    commitMutation(draft => {
      draft.tunnel.bores = draft.tunnel.bores.filter(b => b.id !== boreId)
      const fallbackId = draft.tunnel.bores[0]?.id
      if (fallbackId) {
        for (const f of draft.facilities) {
          if ('boreId' in f && f.boreId === boreId) {
            f.boreId = fallbackId
          }
        }
      }
    })
    if (targetBoreIdRef.value === boreId) {
      targetBoreIdRef.value = 'auto'
    }
    if (selectionRef.value.kind === 'bore' && selectionRef.value.id === boreId) {
      select({ kind: 'tunnel' })
    }
  }

  /** 一键互换上下行洞筒的行车方向（上行 <-> 下行） */
  function swapBoreDirections(): void {
    commitMutation(draft => {
      for (const bore of draft.tunnel.bores) {
        if (bore.direction === 'upbound') {
          bore.direction = 'downbound'
          if (bore.name.includes('上行')) bore.name = bore.name.replace('上行', '下行')
        } else if (bore.direction === 'downbound') {
          bore.direction = 'upbound'
          if (bore.name.includes('下行')) bore.name = bore.name.replace('下行', '上行')
        }
      }
    })
  }

  /** 更新隧道墙体配置 */
  function updateWall(patch: Partial<TunnelWallConfig>): void {
    commitMutation(draft => {
      Object.assign(draft.wall, patch)
    })
  }

  function applyWallMaterialPreset(preset: TunnelWallConfig['materialPreset']): void {
    const colors = WALL_MATERIAL_PRESETS[preset]
    updateWall({
      materialPreset: preset,
      wallColor: colors.wallColor,
      archColor: colors.archColor,
      wainscotColor: colors.wainscotColor,
    })
  }

  /** 新增任意类型的隧道设施 */
  function addFacility(type: FacilityType): TunnelFacilityItem {
    const item = createFacilityByType(type, documentRef.value.tunnel, documentRef.value.facilities)
    commitMutation(draft => {
      draft.facilities.push(item)
    })
    select({ kind: 'facility', id: item.id })
    return item
  }

  function updateFacility<T extends TunnelFacilityItem>(facilityId: string, patch: Partial<T>): void {
    commitMutation(draft => {
      const target = draft.facilities.find(f => f.id === facilityId)
      if (target) Object.assign(target, patch)
    })
  }

  function removeFacility(facilityId: string): void {
    commitMutation(draft => {
      draft.facilities = draft.facilities.filter(f => f.id !== facilityId)
    })
    if (selectionRef.value.kind === 'facility' && selectionRef.value.id === facilityId) {
      select({ kind: 'tunnel' })
    }
  }

  function duplicateFacility(facilityId: string): void {
    const source = documentRef.value.facilities.find(f => f.id === facilityId)
    if (!source) return
    const copy = JSON.parse(JSON.stringify(source)) as TunnelFacilityItem
    copy.id = `${source.type}-${Date.now().toString(36)}`
    copy.name = `${source.name} 副本`
    if ('station' in copy) {
      copy.station = Math.round(copy.station + 40)
    } else if ('offsetFromPortal' in copy) {
      copy.offsetFromPortal = Math.round(copy.offsetFromPortal + 12)
    }
    commitMutation(draft => {
      draft.facilities.push(copy)
    })
    select({ kind: 'facility', id: copy.id })
  }

  /**
   * 新增单个机电设备：
   * 1. 若用户手动锁定了「当前布设洞筒」，优先落到该洞筒；
   * 2. 在「自动跟随」模式下，若 3D 镜头已切换到另一洞筒则跟随镜头洞筒，否则沿用当前选中设备洞筒与桩号；
   * 3. 自动执行车道分槽（车道指示器/射流风机）与三维包围盒防重叠避让。
   */
  function addDevice(
    kind: DeviceKind,
    cameraHint?: { boreId: string; station: number } | null,
  ): { item: TunnelDeviceItem; notice?: string } {
    const existing = documentRef.value.devices ?? []
    const tunnel = documentRef.value.tunnel
    const isPortalKind = kind === 'streetlight' || kind === 'fire_pump' || kind === 'water_tank'

    let anchorBoreId: string | undefined
    let anchorStation: number | undefined

    const lockedBore =
      targetBoreIdRef.value !== 'auto'
        ? tunnel.bores.find(b => b.id === targetBoreIdRef.value)?.id
        : undefined

    const currentSel = selectedDevice.value
    const hintMatchesPortal = cameraHint ? isPortalKind === (cameraHint.station < 0) : false

    if (lockedBore) {
      anchorBoreId = lockedBore
      if (currentSel && currentSel.boreId === lockedBore && isPortalKind === (currentSel.station < 0)) {
        anchorStation = currentSel.station
      } else if (cameraHint && cameraHint.boreId === lockedBore && hintMatchesPortal) {
        anchorStation = cameraHint.station
      }
    } else if (currentSel) {
      const selIsPortal = currentSel.station < 0
      if (cameraHint && hintMatchesPortal && cameraHint.boreId !== currentSel.boreId) {
        // 自动模式下：3D 镜头明显飞到了另一个洞筒，优先跟随镜头所在洞筒与桩号
        anchorBoreId = cameraHint.boreId
        anchorStation = cameraHint.station
      } else if (isPortalKind === selIsPortal) {
        anchorBoreId = currentSel.boreId
        anchorStation = currentSel.station
      }
    } else if (cameraHint && hintMatchesPortal) {
      anchorBoreId = cameraHint.boreId
      anchorStation = cameraHint.station
    }

    const rawItem = createDefaultDevice(kind, tunnel, existing, {
      ...(anchorBoreId ? { boreId: anchorBoreId } : {}),
      ...(anchorStation !== undefined ? { station: anchorStation } : {}),
    })

    const resolved = resolveNonOverlappingPlacement(rawItem, existing, tunnel)
    const item: TunnelDeviceItem = {
      ...rawItem,
      boreId: resolved.boreId,
      station: resolved.station,
      lateralOffset: resolved.lateralOffset,
    }

    commitMutation(draft => {
      if (!draft.devices) draft.devices = []
      draft.devices.push(item)
    })
    select({ kind: 'device', id: item.id })
    return { item, notice: resolved.adjusted ? resolved.reason : undefined }
  }

  /**
   * 「一键补齐整排」提交动作：
   * 根据参考设备所在桩号补齐当前洞筒其余空缺车道的同类设备（车道指示器 / 射流风机），
   * 并合并在单次 commitMutation 中入栈，支持 Ctrl+Z 一步撤销整排生成。
   */
  function fillLaneIndicatorRow(sourceDevice: TunnelDeviceItem): TunnelDeviceItem[] {
    const bore = documentRef.value.tunnel.bores.find(b => b.id === sourceDevice.boreId) ?? documentRef.value.tunnel.bores[0]
    if (!bore) return []
    const existing = documentRef.value.devices ?? []
    const created = createMissingLaneDevicesForRow(
      bore,
      sourceDevice.station,
      sourceDevice,
      documentRef.value.tunnel,
      existing,
    )
    if (created.length === 0) return []
    commitMutation(draft => {
      if (!draft.devices) draft.devices = []
      draft.devices.push(...created)
    })
    return created
  }

  /** 按起止桩号与间距批量布设同类机电设备 */
  function addDevicesBatch(
    sourceDevice: TunnelDeviceItem,
    options: { boreId: string; startStation: number; endStation: number; spacing: number },
  ): TunnelDeviceItem[] {
    const existing = documentRef.value.devices ?? []
    const created = createBatchDevices(sourceDevice.kind, documentRef.value.tunnel, existing, {
      ...options,
      lateralOffset: sourceDevice.lateralOffset,
      heightOffset: sourceDevice.heightOffset,
      heading: sourceDevice.heading,
      scale: sourceDevice.scale,
      params: sourceDevice.params,
    })
    if (created.length === 0) return []
    commitMutation(draft => {
      if (!draft.devices) draft.devices = []
      draft.devices.push(...created)
    })
    select({ kind: 'device', id: created[0]!.id })
    return created
  }

  function updateDevice(deviceId: string, patch: Partial<TunnelDeviceItem>): { notice?: string } {
    let notice: string | undefined
    commitMutation(draft => {
      const devices = draft.devices ?? []
      const target = devices.find(d => d.id === deviceId)
      if (!target) return
      Object.assign(target, patch)

      if (patch.station !== undefined || patch.boreId !== undefined) {
        const resolved = resolveNonOverlappingPlacement(target, devices, draft.tunnel)
        if (resolved.adjusted) {
          target.boreId = resolved.boreId
          target.station = resolved.station
          target.lateralOffset = resolved.lateralOffset
          notice = resolved.reason
        }
      }
    })
    return { notice }
  }

  function removeDevice(deviceId: string): void {
    commitMutation(draft => {
      draft.devices = (draft.devices ?? []).filter(d => d.id !== deviceId)
    })
    if (selectionRef.value.kind === 'device' && selectionRef.value.id === deviceId) {
      select({ kind: 'tunnel' })
    } else if (selectionRef.value.kind === 'devices') {
      selectDevices(selectionRef.value.ids.filter(id => id !== deviceId))
    }
  }

  /** 批量更新多台选中设备的公共属性（Y 横向偏移、Z 高度、朝向、洞筒、缩放等），单次入栈支持一步撤销 */
  function updateDevicesBatch(ids: string[], patch: Partial<TunnelDeviceItem>): void {
    const idSet = new Set(ids)
    if (idSet.size === 0) return
    commitMutation(draft => {
      for (const dev of draft.devices ?? []) {
        if (!idSet.has(dev.id)) continue
        const { params, ...rest } = patch
        Object.assign(dev, rest)
        if (params) {
          dev.params = { ...(dev.params ?? {}), ...params }
        }
      }
    })
  }

  /** 批量左右镜像翻转（Y 横向位置取反 + 水平朝向旋转 180°），用于快速把左侧设备翻到右侧 */
  function mirrorDevicesBatch(ids: string[]): void {
    const idSet = new Set(ids)
    if (idSet.size === 0) return
    commitMutation(draft => {
      for (const dev of draft.devices ?? []) {
        if (!idSet.has(dev.id)) continue
        dev.lateralOffset = Math.round(-dev.lateralOffset * 100) / 100
        let nextHeading = Math.round(((dev.heading ?? 0) + 180) * 10) / 10
        if (nextHeading > 360) nextHeading -= 360
        if (nextHeading < -180) nextHeading += 360
        dev.heading = nextHeading
      }
    })
  }

  /** 批量删除多台选中设备，支持一步撤销 */
  function removeDevicesBatch(ids: string[]): void {
    const idSet = new Set(ids)
    if (idSet.size === 0) return
    commitMutation(draft => {
      draft.devices = (draft.devices ?? []).filter(d => !idSet.has(d.id))
    })
    select({ kind: 'tunnel' })
  }

  function duplicateDevice(deviceId: string): void {
    const source = (documentRef.value.devices ?? []).find(d => d.id === deviceId)
    if (!source) return
    const copy = JSON.parse(JSON.stringify(source)) as TunnelDeviceItem
    copy.id = `dev-copy-${Date.now().toString(36)}`
    copy.name = `${source.name} 副本`
    copy.station = Math.round((source.station + 25) * 10) / 10
    commitMutation(draft => {
      if (!draft.devices) draft.devices = []
      draft.devices.push(copy)
    })
    select({ kind: 'device', id: copy.id })
  }

  /** 按当前隧道实际几何与洞筒参数一键智能布设标准设施与全套机电设备（支持一步撤销） */
  function autoPopulateScene(
    mode: 'all' | 'devices_only' = 'all',
  ): { facilityCount: number; deviceCount: number } {
    const tunnel = documentRef.value.tunnel
    const nextFacilities =
      mode === 'all' ? generateStandardFacilitiesForTunnel(tunnel) : documentRef.value.facilities
    const nextDevices = generateStandardDevicesForTunnel(tunnel, nextFacilities)
    commitMutation(draft => {
      if (mode === 'all') {
        draft.facilities = nextFacilities
      }
      draft.devices = nextDevices
    })
    select({ kind: 'tunnel' })
    return {
      facilityCount: mode === 'all' ? nextFacilities.length : 0,
      deviceCount: nextDevices.length,
    }
  }

  function resetToDefault(): void {
    commitMutation(draft => {
      const fresh = createDefaultSceneDocument()
      draft.id = fresh.id
      draft.tunnel = fresh.tunnel
      draft.wall = fresh.wall
      draft.facilities = fresh.facilities
      draft.devices = []
      draft.extensions = fresh.extensions
    })
    select({ kind: 'tunnel' })
  }

  function exportJson(): string {
    return JSON.stringify(documentRef.value, null, 2)
  }

  function importJson(rawText: string): { ok: boolean; error?: string; geometryChanged?: boolean } {
    try {
      const cleaned = rawText.replace(/^\uFEFF/, '').trim()
      if (!cleaned) {
        return { ok: false, error: '导入失败：文件内容为空' }
      }
      const parsed = JSON.parse(cleaned) as Partial<TunnelSceneDocument>
      const versionOk =
        parsed?.schemaVersion === STUDIO_SCHEMA_VERSION ||
        String(parsed?.schemaVersion ?? '') === '1' ||
        parsed?.schemaVersion === undefined
      if (
        !parsed ||
        typeof parsed !== 'object' ||
        !versionOk ||
        !parsed.tunnel ||
        !Array.isArray(parsed.tunnel.bores) ||
        parsed.tunnel.bores.length === 0 ||
        !parsed.wall ||
        !Array.isArray(parsed.facilities)
      ) {
        return { ok: false, error: 'JSON 格式不符合隧道场景编辑器 Schema v1.0 规范' }
      }

      const prevStart = documentRef.value.tunnel.startPoint
      const prevEnd = documentRef.value.tunnel.endPoint
      const nextStart = parsed.tunnel.startPoint
      const nextEnd = parsed.tunnel.endPoint
      const geometryChanged =
        !nextStart ||
        !nextEnd ||
        prevStart.longitude !== nextStart.longitude ||
        prevStart.latitude !== nextStart.latitude ||
        prevEnd.longitude !== nextEnd.longitude ||
        prevEnd.latitude !== nextEnd.latitude

      const fallback = createDefaultSceneDocument()
      commitMutation(draft => {
        draft.id = parsed.id ?? draft.id
        draft.tunnel = {
          ...fallback.tunnel,
          ...parsed.tunnel!,
          portalArch: {
            ...fallback.tunnel.portalArch,
            ...(parsed.tunnel!.portalArch ?? {}),
          },
          bores: parsed.tunnel!.bores,
        }
        draft.wall = {
          ...fallback.wall,
          ...parsed.wall!,
        }
        draft.facilities = parsed.facilities!
        draft.devices = Array.isArray(parsed.devices) ? parsed.devices : []
        draft.extensions = parsed.extensions && typeof parsed.extensions === 'object' ? parsed.extensions : {}
      })
      if (
        targetBoreIdRef.value !== 'auto' &&
        !parsed.tunnel.bores.some(b => b.id === targetBoreIdRef.value)
      ) {
        targetBoreIdRef.value = 'auto'
      }
      select({ kind: 'tunnel' })
      return { ok: true, geometryChanged }
    } catch (error) {
      return { ok: false, error: `JSON 解析失败：${error instanceof Error ? error.message : String(error)}` }
    }
  }

  return {
    doc: documentRef,
    selection: selectionRef,
    targetBoreId: targetBoreIdRef,
    alignment,
    validationErrors,
    canUndo,
    canRedo,
    selectedBore,
    selectedFacility,
    selectedDevice,
    selectedDevices,
    select,
    selectDevices,
    toggleDeviceSelection,
    setTargetBoreId,
    undo,
    redo,
    updateTunnelBody,
    applyTunnelBodyConfig,
    updatePortalArch,
    updateGeoPoint,
    updatePortalElevations,
    applyAlignmentVector,
    addBore,
    updateBore,
    removeBore,
    swapBoreDirections,
    updateWall,
    applyWallMaterialPreset,
    addFacility,
    updateFacility,
    removeFacility,
    duplicateFacility,
    addDevice,
    fillLaneIndicatorRow,
    addDevicesBatch,
    updateDevice,
    updateDevicesBatch,
    mirrorDevicesBatch,
    removeDevice,
    removeDevicesBatch,
    duplicateDevice,
    autoPopulateScene,
    resetToDefault,
    exportJson,
    importJson,
  }
}
