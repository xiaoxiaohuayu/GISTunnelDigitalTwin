import { computed, ref } from 'vue'
import {
  STUDIO_SCHEMA_VERSION,
  type BoreDirection,
  type CenterlineControlPoint,
  type ConnectorOwnership,
  type ConnectorStructureType,
  type FacilityType,
  type GeoPoint,
  type TunnelBoreConfig,
  type TunnelConnectorConfig,
  type TunnelFacilityItem,
  type TunnelSceneDocument,
  type TunnelUnitDocument,
  type TunnelWallConfig,
  type VerticalProfileMode,
} from '../schema/tunnelSchema'
import {
  createDefaultSceneDocument,
  createSceneDocumentByPreset,
  ensureTunnelGroup,
  validateSceneDocument,
  WALL_MATERIAL_PRESETS,
  type StudioScenePresetId,
} from '../schema/defaultScene'
import { computeEndPointFromVector, computeTunnelAlignmentMetrics } from '../geometry/alignmentMath'
import {
  createMidpointControlPoint,
  flattenControlPointElevations,
  generatePresetControlPoints,
  type CenterlinePresetKind,
} from '../geometry/centerlineMath'
import {
  buildConnectorVirtualDocument,
  computeContinuedTunnelGeometry,
  computeTunnelGroupSummary,
  resolveConnectorGeometry,
  smoothTunnelGroupVerticalProfile,
  type GroupVerticalSmoothMode,
} from '../geometry/tunnelGroupMath'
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
  | { kind: 'connector'; id: string }
  | { kind: 'connector_facility'; connectorId: string; id: string }
  | { kind: 'connector_device'; connectorId: string; id: string }

function cloneDoc(doc: TunnelSceneDocument): TunnelSceneDocument {
  return JSON.parse(JSON.stringify(doc)) as TunnelSceneDocument
}

/** 将顶层当前编辑的隧道镜像同步写回 group.tunnels 中对应的隧道单元 */
function syncActiveTunnelIntoGroup(draft: TunnelSceneDocument): void {
  const ensured = ensureTunnelGroup(draft)
  draft.group = ensured.group
  const group = draft.group!
  const idx = group.tunnels.findIndex(t => t.id === group.activeTunnelId)
  const snapshot: TunnelUnitDocument = {
    id: idx >= 0 ? group.tunnels[idx]!.id : group.activeTunnelId,
    tunnel: JSON.parse(JSON.stringify(draft.tunnel)),
    wall: JSON.parse(JSON.stringify(draft.wall)),
    facilities: JSON.parse(JSON.stringify(draft.facilities)),
    devices: JSON.parse(JSON.stringify(draft.devices ?? [])),
  }
  if (idx >= 0) {
    group.tunnels[idx] = snapshot
  } else {
    group.tunnels.unshift(snapshot)
    group.activeTunnelId = snapshot.id
  }
}

/** 将 group.tunnels 中指定隧道的数据加载到顶层活跃字段 */
function hydrateActiveTunnelFromGroup(draft: TunnelSceneDocument, targetId: string): boolean {
  const ensured = ensureTunnelGroup(draft)
  draft.group = ensured.group
  const group = draft.group!
  const target = group.tunnels.find(t => t.id === targetId)
  if (!target) return false
  group.activeTunnelId = target.id
  draft.tunnel = JSON.parse(JSON.stringify(target.tunnel))
  draft.wall = JSON.parse(JSON.stringify(target.wall))
  draft.facilities = JSON.parse(JSON.stringify(target.facilities))
  draft.devices = JSON.parse(JSON.stringify(target.devices ?? []))
  return true
}

/** 识别旧版默认演示存档（103.56 平地版或 3 号隧道东端露头过渡版），自动迁移到最新实测山峰-山谷走廊选址，保留用户设施与设备 */
function migrateLegacyFlatDefaultElevations(doc: TunnelSceneDocument): boolean {
  const tunnels = doc.group?.tunnels
  if (doc.id !== 'studio-tunnel-group-01' || !tunnels || tunnels.length === 0) return false
  const first = tunnels[0]!
  const isLegacyDefaultOrigin =
    Math.abs(first.tunnel.startPoint.longitude - 103.56) < 0.001 &&
    Math.abs(first.tunnel.startPoint.latitude - 30.91) < 0.001
  const third = tunnels.find(u => u.id === 'tunnel-c')
  const bridgeConn = (doc.group?.connectors ?? []).find(c => c.id === 'conn-a-b')
  const isTransitionGoldenDraft =
    Math.abs(first.tunnel.startPoint.longitude - 103.545) < 0.002 &&
    Math.abs(first.tunnel.startPoint.latitude - 30.941) < 0.002 &&
    (third?.tunnel.endApproachLength === 240 ||
      bridgeConn?.gapMeters === 330 ||
      bridgeConn?.gapMeters === 375 ||
      bridgeConn?.gapMeters === 410)
  if (!isLegacyDefaultOrigin && !isTransitionGoldenDraft) return false

  const fresh = createDefaultSceneDocument()
  const freshMap = new Map((fresh.group?.tunnels ?? []).map(u => [u.id, u]))
  for (const unit of tunnels) {
    const template = freshMap.get(unit.id)
    if (!template) continue
    unit.tunnel.verticalProfileMode = 'linear'
    unit.tunnel.startPoint = { ...template.tunnel.startPoint }
    unit.tunnel.endPoint = { ...template.tunnel.endPoint }
    unit.tunnel.controlPoints = JSON.parse(JSON.stringify(template.tunnel.controlPoints ?? []))
    unit.tunnel.startApproachLength = template.tunnel.startApproachLength
    unit.tunnel.endApproachLength = template.tunnel.endApproachLength
  }
  const freshConnMap = new Map((fresh.group?.connectors ?? []).map(c => [c.id, c]))
  for (const conn of doc.group?.connectors ?? []) {
    const templateConn = freshConnMap.get(conn.id)
    if (!templateConn) continue
    conn.name = templateConn.name
    conn.gapMeters = templateConn.gapMeters
    conn.structureType = templateConn.structureType
    conn.controlPoints = []
  }
  hydrateActiveTunnelFromGroup(doc, doc.group!.activeTunnelId)
  return true
}

function loadInitialDocument(): TunnelSceneDocument {
  if (typeof window === 'undefined') return createDefaultSceneDocument()
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (!raw) return createDefaultSceneDocument()
    const parsed = JSON.parse(raw) as Partial<TunnelSceneDocument>
    if (parsed && parsed.schemaVersion === STUDIO_SCHEMA_VERSION && parsed.tunnel && parsed.wall && Array.isArray(parsed.facilities)) {
      const normalized = ensureTunnelGroup(parsed as TunnelSceneDocument)
      syncActiveTunnelIntoGroup(normalized)
      if (migrateLegacyFlatDefaultElevations(normalized)) {
        persistDocument(normalized)
      }
      return normalized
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

function commitMutation(mutator: (draft: TunnelSceneDocument) => void, skipActiveSync = false): void {
  const previous = cloneDoc(documentRef.value)
  const draft = cloneDoc(documentRef.value)
  mutator(draft)
  if (!skipActiveSync) {
    syncActiveTunnelIntoGroup(draft)
  }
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
  const alignment = computed(() => computeTunnelAlignmentMetrics(documentRef.value.tunnel))

  const tunnelGroup = computed(() => ensureTunnelGroup(documentRef.value).group!)
  const groupTunnels = computed(() => tunnelGroup.value.tunnels)
  const groupConnectors = computed(() => tunnelGroup.value.connectors)
  const activeTunnelId = computed(() => tunnelGroup.value.activeTunnelId)
  const groupSummary = computed(() =>
    computeTunnelGroupSummary(groupTunnels.value, groupConnectors.value),
  )

  const selectedConnector = computed(() => {
    const sel = selectionRef.value
    if (sel.kind === 'connector') {
      return groupConnectors.value.find(c => c.id === sel.id) ?? null
    }
    if (sel.kind === 'connector_facility' || sel.kind === 'connector_device') {
      return groupConnectors.value.find(c => c.id === sel.connectorId) ?? null
    }
    return null
  })

  const selectedConnectorFacility = computed(() => {
    const sel = selectionRef.value
    if (sel.kind !== 'connector_facility') return null
    const conn = groupConnectors.value.find(c => c.id === sel.connectorId)
    return (conn?.facilities ?? []).find(f => f.id === sel.id) ?? null
  })

  const selectedConnectorDevice = computed(() => {
    const sel = selectionRef.value
    if (sel.kind !== 'connector_device') return null
    const conn = groupConnectors.value.find(c => c.id === sel.connectorId)
    return (conn?.devices ?? []).find(d => d.id === sel.id) ?? null
  })

  const activeScenePresetId = computed<StudioScenePresetId | 'custom'>(() => {
    const id = documentRef.value.id
    if (id === 'studio-jiangjungou-01') return 'jiangjungou'
    if (id === 'studio-tunnel-group-01') return 'qingshan_group'
    return 'custom'
  })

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

  /** 切换当前正在编辑/聚焦的隧道（自动保存原隧道状态并载入目标隧道） */
  function setActiveTunnel(tunnelId: string): boolean {
    const draft = cloneDoc(documentRef.value)
    syncActiveTunnelIntoGroup(draft)
    if (draft.group?.activeTunnelId === tunnelId) {
      if (
        selectionRef.value.kind === 'connector' ||
        selectionRef.value.kind === 'connector_facility' ||
        selectionRef.value.kind === 'connector_device'
      ) {
        selectionRef.value = { kind: 'tunnel' }
      }
      return true
    }
    const ok = hydrateActiveTunnelFromGroup(draft, tunnelId)
    if (!ok) return false
    documentRef.value = draft
    persistDocument(draft)
    targetBoreIdRef.value = 'auto'
    selectionRef.value = { kind: 'tunnel' }
    return true
  }

  /** 修改隧道群名称 */
  function updateGroupName(name: string): void {
    commitMutation(draft => {
      const group = ensureTunnelGroup(draft).group!
      group.name = name
    })
  }

  /** 向隧道群末尾新增一座隧道（支持按间隔续接或独立起止经纬度创建） */
  function addTunnelToGroup(options: {
    name: string
    code?: string
    mode: 'continue' | 'coordinates'
    gapMeters: number
    lengthMeters?: number
    turnAngleDeg?: number
    curvePreset?: CenterlinePresetKind
    startPoint?: GeoPoint
    endPoint?: GeoPoint
    structureType?: ConnectorStructureType
    ownership?: ConnectorOwnership
  }): TunnelUnitDocument {
    const newId = `tunnel-${Date.now().toString(36)}`
    let createdUnit!: TunnelUnitDocument

    commitMutation(draft => {
      syncActiveTunnelIntoGroup(draft)
      const group = draft.group!
      const prevUnit = group.tunnels[group.tunnels.length - 1]!
      const indexNum = group.tunnels.length + 1
      const safeGap = Math.max(0, Math.round(options.gapMeters))

      let startPoint: GeoPoint
      let endPoint: GeoPoint
      let controlPoints: CenterlineControlPoint[] = []

      if (options.mode === 'coordinates' && options.startPoint && options.endPoint) {
        startPoint = { ...options.startPoint }
        endPoint = { ...options.endPoint }
      } else {
        const geom = computeContinuedTunnelGeometry(prevUnit.tunnel, {
          gapMeters: safeGap,
          lengthMeters: Math.max(120, options.lengthMeters ?? 900),
          turnAngleDeg: options.turnAngleDeg ?? 0,
          curvePreset: options.curvePreset ?? 'straight',
        })
        startPoint = geom.startPoint
        endPoint = geom.endPoint
        controlPoints = geom.controlPoints
      }

      const prevMetrics = computeTunnelAlignmentMetrics(prevUnit.tunnel)
      const prevStartChainage = prevUnit.tunnel.bores[0]?.startChainage ?? 0
      const nextStartChainage = Math.round(prevStartChainage + prevMetrics.horizontalLength + safeGap + 120)

      createdUnit = {
        id: newId,
        tunnel: {
          name: options.name.trim() || `隧道 #${indexNum}`,
          code: options.code?.trim() || `${prevUnit.tunnel.code.replace(/-\d+$/, '') || 'TN'}-${String(indexNum).padStart(2, '0')}`,
          startPoint,
          endPoint,
          controlPoints,
          startApproachLength: 120,
          endApproachLength: 240,
          portalArch: JSON.parse(JSON.stringify(prevUnit.tunnel.portalArch)),
          bores: prevUnit.tunnel.bores.map(b => ({
            ...JSON.parse(JSON.stringify(b)),
            startChainage: nextStartChainage,
          })),
        },
        wall: JSON.parse(JSON.stringify(prevUnit.wall)),
        facilities: [],
        devices: [],
      }

      group.tunnels.push(createdUnit)

      // 自动生成与上一座隧道的连接段配置
      const resolvedGeom = resolveConnectorGeometry(prevUnit.tunnel, createdUnit.tunnel)
      const actualGap = options.mode === 'coordinates' ? Math.round(resolvedGeom.actualGapMeters) : safeGap
      const defaultStructure: ConnectorStructureType =
        options.structureType ?? (actualGap <= 5 ? 'shed' : 'open_road')
      const defaultOwnership: ConnectorOwnership =
        options.ownership ?? (actualGap <= 5 ? 'prev_tunnel' : 'none')

      const connector: TunnelConnectorConfig = {
        id: `conn-${prevUnit.id}-${newId}`,
        name: `${prevUnit.tunnel.name}–${createdUnit.tunnel.name}${actualGap <= 5 ? '分界段' : '连接段'}`,
        fromTunnelId: prevUnit.id,
        toTunnelId: newId,
        gapMeters: actualGap,
        structureType: defaultStructure,
        ownership: defaultOwnership,
        visible: true,
        controlPoints: [],
        facilities: [],
        devices: [],
      }
      group.connectors.push(connector)

      // 立即切换焦点到新建隧道
      hydrateActiveTunnelFromGroup(draft, newId)
    }, true)

    targetBoreIdRef.value = 'auto'
    selectionRef.value = { kind: 'tunnel' }
    return createdUnit
  }

  /** 从隧道群移除指定隧道（至少保留 1 座），并自动修复相邻连接段 */
  function removeTunnelFromGroup(tunnelId: string): boolean {
    if (groupTunnels.value.length <= 1) return false
    commitMutation(draft => {
      syncActiveTunnelIntoGroup(draft)
      const group = draft.group!
      const idx = group.tunnels.findIndex(t => t.id === tunnelId)
      if (idx < 0 || group.tunnels.length <= 1) return

      group.tunnels.splice(idx, 1)
      // 移除与该隧道相关的连接段
      group.connectors = group.connectors.filter(
        c => c.fromTunnelId !== tunnelId && c.toTunnelId !== tunnelId,
      )
      // 若删除的是中间隧道，自动补齐前后两座隧道的新连接段
      if (idx > 0 && idx < group.tunnels.length) {
        const prev = group.tunnels[idx - 1]!
        const next = group.tunnels[idx]!
        const geom = resolveConnectorGeometry(prev.tunnel, next.tunnel)
        const gap = Math.round(geom.actualGapMeters)
        group.connectors.splice(idx - 1, 0, {
          id: `conn-${prev.id}-${next.id}-${Date.now().toString(36)}`,
          name: `${prev.tunnel.name}–${next.tunnel.name}${gap <= 5 ? '分界段' : '连接段'}`,
          fromTunnelId: prev.id,
          toTunnelId: next.id,
          gapMeters: gap,
          structureType: gap <= 5 ? 'shed' : 'open_road',
          ownership: gap <= 5 ? 'prev_tunnel' : 'none',
          visible: true,
          controlPoints: [],
          facilities: [],
          devices: [],
        })
      }

      if (group.activeTunnelId === tunnelId) {
        const fallback = group.tunnels[Math.max(0, idx - 1)]!
        hydrateActiveTunnelFromGroup(draft, fallback.id)
      }
    }, true)

    selectionRef.value = { kind: 'tunnel' }
    return true
  }

  /** 更新相邻隧道连接段属性（结构形态、业务归属、名称、显隐） */
  function updateConnector(connectorId: string, patch: Partial<TunnelConnectorConfig>): void {
    commitMutation(draft => {
      const group = ensureTunnelGroup(draft).group!
      const target = group.connectors.find(c => c.id === connectorId)
      if (target) Object.assign(target, patch)
    })
  }

  /** 按新的目标间隔距离自动顺延调整后一座隧道（及之后所有隧道）的地理位置 */
  function repositionAfterConnectorGap(connectorId: string, newGapMeters: number): void {
    const safeGap = Math.max(0, Math.round(newGapMeters))
    commitMutation(draft => {
      syncActiveTunnelIntoGroup(draft)
      const group = draft.group!
      const conn = group.connectors.find(c => c.id === connectorId)
      if (!conn) return
      const fromIdx = group.tunnels.findIndex(t => t.id === conn.fromTunnelId)
      const toIdx = group.tunnels.findIndex(t => t.id === conn.toTunnelId)
      if (fromIdx < 0 || toIdx < 0) return

      conn.gapMeters = safeGap
      conn.controlPoints = []
      if (safeGap <= 5) {
        conn.structureType = 'shed'
      } else if (conn.structureType === 'shed' && safeGap >= 50) {
        conn.structureType = 'open_road'
      }

      // 从 toIdx 开始按各自已有长度和预设依次重新续接坐标
      for (let i = toIdx; i < group.tunnels.length; i++) {
        const prev = group.tunnels[i - 1]!
        const curr = group.tunnels[i]!
        const segConn = group.connectors.find(c => c.fromTunnelId === prev.id && c.toTunnelId === curr.id)
        const segGap = segConn ? Math.max(0, segConn.gapMeters) : 0
        const currMetrics = computeTunnelAlignmentMetrics(curr.tunnel)
        const hasCurve = (curr.tunnel.controlPoints?.length ?? 0) > 0
        const nextGeom = computeContinuedTunnelGeometry(prev.tunnel, {
          gapMeters: segGap,
          lengthMeters: Math.max(120, currMetrics.horizontalLength),
          curvePreset: hasCurve ? 'gentle_arc' : 'straight',
        })
        curr.tunnel.startPoint = nextGeom.startPoint
        curr.tunnel.endPoint = nextGeom.endPoint
        curr.tunnel.controlPoints = nextGeom.controlPoints
      }

      hydrateActiveTunnelFromGroup(draft, group.activeTunnelId)
    }, true)
  }

  /** 应用连接段弯曲中线预设（straight 恢复默认光滑连线 / gentle_arc 单弯 / s_curve S形弯） */
  function applyConnectorCenterlinePreset(connectorId: string, preset: CenterlinePresetKind): void {
    commitMutation(draft => {
      const group = ensureTunnelGroup(draft).group!
      const conn = group.connectors.find(c => c.id === connectorId)
      if (!conn) return
      const fromUnit = group.tunnels.find(t => t.id === conn.fromTunnelId)
      const toUnit = group.tunnels.find(t => t.id === conn.toTunnelId)
      if (!fromUnit || !toUnit) return
      const geom = resolveConnectorGeometry(fromUnit.tunnel, toUnit.tunnel, conn.structureType)
      conn.controlPoints =
        preset === 'straight' ? [] : generatePresetControlPoints(geom.startGeo, geom.endGeo, preset)
    })
  }

  /** 在连接段中线的指定段中点插入新的可拖拽弯道控制点 */
  function insertConnectorControlPoint(connectorId: string, segmentIndex: number): CenterlineControlPoint | null {
    let created: CenterlineControlPoint | null = null
    commitMutation(draft => {
      const group = ensureTunnelGroup(draft).group!
      const conn = group.connectors.find(c => c.id === connectorId)
      if (!conn) return
      const fromUnit = group.tunnels.find(t => t.id === conn.fromTunnelId)
      const toUnit = group.tunnels.find(t => t.id === conn.toTunnelId)
      if (!fromUnit || !toUnit) return
      const geom = resolveConnectorGeometry(
        fromUnit.tunnel,
        toUnit.tunnel,
        conn.structureType,
        conn.controlPoints,
      )
      const list = conn.controlPoints ?? []
      const chain: GeoPoint[] = [geom.startGeo, ...list, geom.endGeo]
      const idx = Math.max(0, Math.min(chain.length - 2, segmentIndex))
      created = createMidpointControlPoint(
        chain[idx]!,
        chain[idx + 1]!,
        list.length + 1,
      )
      list.splice(idx, 0, created)
      conn.controlPoints = list
    })
    return created
  }

  /** 移动连接段中线上的指定控制点（两端洞门与前后隧道锚定，高程自动按洞门线性纵坡顺接） */
  function moveConnectorControlPoint(connectorId: string, key: string, nextPoint: GeoPoint): void {
    if (key === 'start' || key === 'end') return
    commitMutation(draft => {
      const group = ensureTunnelGroup(draft).group!
      const conn = group.connectors.find(c => c.id === connectorId)
      if (!conn?.controlPoints) return
      const target = conn.controlPoints.find(cp => cp.id === key)
      if (!target) return
      target.longitude = Number(nextPoint.longitude.toFixed(6))
      target.latitude = Number(nextPoint.latitude.toFixed(6))
      target.elevation = Number(nextPoint.elevation.toFixed(2))
      const fromUnit = group.tunnels.find(t => t.id === conn.fromTunnelId)
      const toUnit = group.tunnels.find(t => t.id === conn.toTunnelId)
      if (fromUnit && toUnit) {
        const geom = resolveConnectorGeometry(fromUnit.tunnel, toUnit.tunnel, conn.structureType)
        conn.controlPoints = flattenControlPointElevations(
          geom.startGeo,
          geom.endGeo,
          conn.controlPoints,
        )
      }
    })
  }

  /** 删除连接段上的指定中线控制点 */
  function removeConnectorControlPoint(connectorId: string, pointId: string): void {
    commitMutation(draft => {
      const group = ensureTunnelGroup(draft).group!
      const conn = group.connectors.find(c => c.id === connectorId)
      if (!conn?.controlPoints) return
      conn.controlPoints = conn.controlPoints.filter(cp => cp.id !== pointId)
    })
  }

  /** 向连接段道路添加土建设施（联络通道、停车带、防雨棚、标牌、交通标志等） */
  function addConnectorFacility(connectorId: string, type: FacilityType): TunnelFacilityItem | null {
    const group = tunnelGroup.value
    const conn = group.connectors.find(c => c.id === connectorId)
    if (!conn) return null
    const fromUnit = group.tunnels.find(t => t.id === conn.fromTunnelId)
    const toUnit = group.tunnels.find(t => t.id === conn.toTunnelId)
    if (!fromUnit || !toUnit) return null

    const virtualDoc = buildConnectorVirtualDocument(conn, fromUnit, toUnit)
    const existing = conn.facilities ?? []
    const item = createFacilityByType(type, virtualDoc.tunnel, existing)
    const span = Math.max(
      24,
      resolveConnectorGeometry(fromUnit.tunnel, toUnit.tunnel, conn.structureType, conn.controlPoints)
        .actualGapMeters,
    )
    if ('station' in item) {
      item.station = Math.round(Math.min(span - 10, Math.max(12, span * 0.35 + existing.length * 28)))
    } else if ('offsetFromPortal' in item) {
      item.offsetFromPortal = Math.round(
        Math.min(Math.max(16, span * 0.5), Math.max(12, 24 + existing.length * 20)),
      )
    }
    if (item.type === 'connecting_passage') {
      item.placement = 'interior'
    }

    commitMutation(draft => {
      const target = ensureTunnelGroup(draft).group!.connectors.find(c => c.id === connectorId)
      if (!target) return
      if (!Array.isArray(target.facilities)) target.facilities = []
      target.facilities.push(item)
    })
    select({ kind: 'connector_facility', connectorId, id: item.id })
    return item
  }

  function updateConnectorFacility(
    connectorId: string,
    facilityId: string,
    patch: Partial<TunnelFacilityItem>,
  ): void {
    commitMutation(draft => {
      const target = ensureTunnelGroup(draft).group!.connectors.find(c => c.id === connectorId)
      const fac = target?.facilities?.find(f => f.id === facilityId)
      if (fac) Object.assign(fac, patch)
    })
  }

  function removeConnectorFacility(connectorId: string, facilityId: string): void {
    commitMutation(draft => {
      const target = ensureTunnelGroup(draft).group!.connectors.find(c => c.id === connectorId)
      if (!target?.facilities) return
      target.facilities = target.facilities.filter(f => f.id !== facilityId)
    })
    if (selectionRef.value.kind === 'connector_facility' && selectionRef.value.id === facilityId) {
      select({ kind: 'connector', id: connectorId })
    }
  }

  /** 向连接段道路添加机电设备（路灯、情报板、信号灯、摄像头、照明等全目录支持） */
  function addConnectorDevice(
    connectorId: string,
    kind: DeviceKind,
  ): { item: TunnelDeviceItem; notice?: string } | null {
    const group = tunnelGroup.value
    const conn = group.connectors.find(c => c.id === connectorId)
    if (!conn) return null
    const fromUnit = group.tunnels.find(t => t.id === conn.fromTunnelId)
    const toUnit = group.tunnels.find(t => t.id === conn.toTunnelId)
    if (!fromUnit || !toUnit) return null

    const virtualDoc = buildConnectorVirtualDocument(conn, fromUnit, toUnit)
    const existing = conn.devices ?? []
    const geom = resolveConnectorGeometry(
      fromUnit.tunnel,
      toUnit.tunnel,
      conn.structureType,
      conn.controlPoints,
    )
    const span = Math.max(24, geom.actualGapMeters)
    const defaultStation = Math.round(
      Math.max(10, Math.min(span - 10, span * 0.25 + (existing.length % 10) * Math.min(28, span / 12))),
    )
    const rawItem = createDefaultDevice(kind, virtualDoc.tunnel, existing, {
      station: defaultStation,
    })
    // 洞口类设备（如路灯、门架情报板）加到连接段上时强制落在连接段内部正里程处
    if (rawItem.station < 4 || rawItem.station > span - 4) {
      rawItem.station = defaultStation
    }
    const resolved = resolveNonOverlappingPlacement(rawItem, existing, virtualDoc.tunnel)
    const item: TunnelDeviceItem = {
      ...rawItem,
      boreId: resolved.boreId,
      station: Math.max(4, Math.min(span - 4, resolved.station)),
      lateralOffset: resolved.lateralOffset,
    }

    commitMutation(draft => {
      const target = ensureTunnelGroup(draft).group!.connectors.find(c => c.id === connectorId)
      if (!target) return
      if (!Array.isArray(target.devices)) target.devices = []
      target.devices.push(item)
    })
    select({ kind: 'connector_device', connectorId, id: item.id })
    return { item, notice: resolved.adjusted ? resolved.reason : undefined }
  }

  function updateConnectorDevice(
    connectorId: string,
    deviceId: string,
    patch: Partial<TunnelDeviceItem>,
  ): void {
    commitMutation(draft => {
      const target = ensureTunnelGroup(draft).group!.connectors.find(c => c.id === connectorId)
      const dev = target?.devices?.find(d => d.id === deviceId)
      if (dev) Object.assign(dev, patch)
    })
  }

  function removeConnectorDevice(connectorId: string, deviceId: string): void {
    commitMutation(draft => {
      const target = ensureTunnelGroup(draft).group!.connectors.find(c => c.id === connectorId)
      if (!target?.devices) return
      target.devices = target.devices.filter(d => d.id !== deviceId)
    })
    if (selectionRef.value.kind === 'connector_device' && selectionRef.value.id === deviceId) {
      select({ kind: 'connector', id: connectorId })
    }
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
      const cloned = JSON.parse(JSON.stringify(nextTunnel)) as TunnelSceneDocument['tunnel']
      if ((cloned.verticalProfileMode ?? 'linear') === 'linear' && cloned.controlPoints?.length) {
        cloned.controlPoints = flattenControlPointElevations(
          cloned.startPoint,
          cloned.endPoint,
          cloned.controlPoints,
        )
      }
      draft.tunnel = cloned
    })
  }

  /** 切换当前隧道的纵断面模式（切至恒定纵坡时自动按起止高程拉平中间控制点） */
  function setVerticalProfileMode(mode: VerticalProfileMode): void {
    commitMutation(draft => {
      draft.tunnel.verticalProfileMode = mode
      if (mode === 'linear' && draft.tunnel.controlPoints?.length) {
        draft.tunnel.controlPoints = flattenControlPointElevations(
          draft.tunnel.startPoint,
          draft.tunnel.endPoint,
          draft.tunnel.controlPoints,
        )
      }
    })
  }

  /** 一键按起止高程拉平当前隧道所有中间控制点高程并启用平纵分离 */
  function flattenActiveTunnelElevations(): void {
    setVerticalProfileMode('linear')
  }

  /** 应用实测地形标定后的整组隧道群高程（支持一步撤销） */
  function applyCalibratedGroupVerticalProfile(
    nextTunnels: readonly TunnelUnitDocument[],
    nextConnectors: readonly TunnelConnectorConfig[],
  ): void {
    commitMutation(draft => {
      syncActiveTunnelIntoGroup(draft)
      const group = ensureTunnelGroup(draft).group!
      group.tunnels = JSON.parse(JSON.stringify(nextTunnels)) as TunnelUnitDocument[]
      group.connectors = JSON.parse(JSON.stringify(nextConnectors)) as TunnelConnectorConfig[]
      hydrateActiveTunnelFromGroup(draft, group.activeTunnelId)
    })
  }

  /** 一键顺平整个隧道群纵断面（消除相邻隧道高程跳变与洞身波浪起伏，支持一步撤销） */
  function smoothGroupVerticalProfile(
    mode: GroupVerticalSmoothMode = 'uniform_grade',
  ): { gradePercent: number; startElevation: number; endElevation: number; tunnelCount: number } {
    let summary = { gradePercent: 0, startElevation: 0, endElevation: 0, tunnelCount: 1 }
    commitMutation(draft => {
      syncActiveTunnelIntoGroup(draft)
      const group = ensureTunnelGroup(draft).group!
      const result = smoothTunnelGroupVerticalProfile(group.tunnels, group.connectors, { mode })
      group.tunnels = result.tunnels
      group.connectors = result.connectors
      hydrateActiveTunnelFromGroup(draft, group.activeTunnelId)
      summary = {
        gradePercent: result.gradePercent,
        startElevation: result.startElevation,
        endElevation: result.endElevation,
        tunnelCount: group.tunnels.length,
      }
    })
    return summary
  }

  function updatePortalArch(patch: Partial<TunnelSceneDocument['tunnel']['portalArch']>): void {
    commitMutation(draft => {
      Object.assign(draft.tunnel.portalArch, patch)
    })
  }

  function updateGeoPoint(which: 'startPoint' | 'endPoint', patch: Partial<GeoPoint>): void {
    commitMutation(draft => {
      Object.assign(draft.tunnel[which], patch)
      if ((draft.tunnel.verticalProfileMode ?? 'linear') === 'linear' && draft.tunnel.controlPoints?.length) {
        draft.tunnel.controlPoints = flattenControlPointElevations(
          draft.tunnel.startPoint,
          draft.tunnel.endPoint,
          draft.tunnel.controlPoints,
        )
      }
    })
  }

  /** 应用弯曲中线预设（直线 / 平缓单弯 / S 形弯道），支持一步撤销 */
  function applyCenterlinePreset(preset: CenterlinePresetKind): void {
    commitMutation(draft => {
      draft.tunnel.controlPoints = generatePresetControlPoints(
        draft.tunnel.startPoint,
        draft.tunnel.endPoint,
        preset,
      )
    })
  }

  /** 在指定相邻控制点区间插入新的中间控制点（segmentIndex: 0 表示起点与第一中间点之间） */
  function insertCenterlineControlPoint(segmentIndex: number): CenterlineControlPoint {
    const { startPoint, endPoint, controlPoints = [] } = documentRef.value.tunnel
    const all: GeoPoint[] = [startPoint, ...controlPoints, endPoint]
    const safeSeg = Math.max(0, Math.min(all.length - 2, segmentIndex))
    const newPoint = createMidpointControlPoint(
      all[safeSeg]!,
      all[safeSeg + 1]!,
      controlPoints.length + 1,
      0,
    )
    commitMutation(draft => {
      const list = draft.tunnel.controlPoints ? [...draft.tunnel.controlPoints] : []
      list.splice(safeSeg, 0, newPoint)
      draft.tunnel.controlPoints =
        (draft.tunnel.verticalProfileMode ?? 'linear') === 'linear'
          ? flattenControlPointElevations(draft.tunnel.startPoint, draft.tunnel.endPoint, list)
          : list
    })
    return newPoint
  }

  /** 更新中线任意控制点（start / end / 中间控制点 ID）的经纬度与高程（供 3D 视口拖拽实时提交） */
  function moveCenterlineControlPoint(key: 'start' | 'end' | string, nextPoint: GeoPoint): void {
    commitMutation(draft => {
      if (key === 'start') {
        draft.tunnel.startPoint = { ...nextPoint }
      } else if (key === 'end') {
        draft.tunnel.endPoint = { ...nextPoint }
      } else {
        const target = draft.tunnel.controlPoints?.find(cp => cp.id === key)
        if (target) {
          target.longitude = nextPoint.longitude
          target.latitude = nextPoint.latitude
          target.elevation = nextPoint.elevation
        }
      }
      if ((draft.tunnel.verticalProfileMode ?? 'linear') === 'linear' && draft.tunnel.controlPoints?.length) {
        draft.tunnel.controlPoints = flattenControlPointElevations(
          draft.tunnel.startPoint,
          draft.tunnel.endPoint,
          draft.tunnel.controlPoints,
        )
      }
    })
  }

  /** 删除指定中间控制点 */
  function removeCenterlineControlPoint(controlPointId: string): void {
    commitMutation(draft => {
      draft.tunnel.controlPoints = (draft.tunnel.controlPoints ?? []).filter(
        cp => cp.id !== controlPointId,
      )
    })
  }

  /** 批量导入完整中线点列（首点作起点、末点作终点、中间点作弯曲控制点；默认按平纵分离拉平洞身高程） */
  function importCenterlinePoints(points: readonly GeoPoint[]): void {
    if (points.length < 2) return
    commitMutation(draft => {
      draft.tunnel.startPoint = { ...points[0]! }
      draft.tunnel.endPoint = { ...points[points.length - 1]! }
      const rawMiddle: CenterlineControlPoint[] = points.slice(1, -1).map((pt, idx) => ({
        id: `cp-imp-${Date.now().toString(36)}-${idx + 1}`,
        label: `里程点 ${idx + 1}`,
        longitude: pt.longitude,
        latitude: pt.latitude,
        elevation: pt.elevation,
      }))
      const mode = draft.tunnel.verticalProfileMode ?? 'linear'
      draft.tunnel.verticalProfileMode = mode
      draft.tunnel.controlPoints =
        mode === 'linear'
          ? flattenControlPointElevations(draft.tunnel.startPoint, draft.tunnel.endPoint, rawMiddle)
          : rawMiddle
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
      draft.devices = fresh.devices ?? []
      draft.group = fresh.group
      draft.extensions = fresh.extensions
    }, true)
    select({ kind: 'tunnel' })
  }

  /** 切换内置场景预设（如：青山隧道群 / 将军沟隧道），支持一步撤销 */
  function loadScenePreset(presetId: StudioScenePresetId): { deviceCount: number } {
    const fresh = createSceneDocumentByPreset(presetId)
    let deviceCount = fresh.devices?.length ?? 0
    if (presetId === 'jiangjungou' && deviceCount === 0) {
      const autoDevices = generateStandardDevicesForTunnel(fresh.tunnel, fresh.facilities)
      fresh.devices = autoDevices
      if (fresh.group?.tunnels[0]) {
        fresh.group.tunnels[0].devices = JSON.parse(JSON.stringify(autoDevices))
      }
      deviceCount = autoDevices.length
    }
    commitMutation(draft => {
      draft.id = fresh.id
      draft.tunnel = fresh.tunnel
      draft.wall = fresh.wall
      draft.facilities = fresh.facilities
      draft.devices = fresh.devices ?? []
      draft.group = fresh.group
      draft.extensions = fresh.extensions
    }, true)
    targetBoreIdRef.value = 'auto'
    select({ kind: 'tunnel' })
    return { deviceCount }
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
        prevEnd.latitude !== nextEnd.latitude ||
        JSON.stringify(documentRef.value.tunnel.controlPoints ?? []) !==
          JSON.stringify(parsed.tunnel.controlPoints ?? [])

      const fallback = createDefaultSceneDocument()
      commitMutation(draft => {
        draft.id = parsed.id ?? draft.id
        draft.tunnel = {
          ...fallback.tunnel,
          ...parsed.tunnel!,
          controlPoints: Array.isArray(parsed.tunnel!.controlPoints)
            ? parsed.tunnel!.controlPoints
            : [],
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
        draft.group = parsed.group ? JSON.parse(JSON.stringify(parsed.group)) : undefined
        draft.extensions = parsed.extensions && typeof parsed.extensions === 'object' ? parsed.extensions : {}
        const ensured = ensureTunnelGroup(draft)
        draft.group = ensured.group
        if (parsed.group?.activeTunnelId) {
          hydrateActiveTunnelFromGroup(draft, parsed.group.activeTunnelId)
        } else {
          syncActiveTunnelIntoGroup(draft)
        }
      }, true)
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
    tunnelGroup,
    groupTunnels,
    groupConnectors,
    activeTunnelId,
    activeScenePresetId,
    groupSummary,
    selectedConnector,
    selectedConnectorFacility,
    selectedConnectorDevice,
    validationErrors,
    canUndo,
    canRedo,
    selectedBore,
    selectedFacility,
    selectedDevice,
    selectedDevices,
    select,
    setActiveTunnel,
    updateGroupName,
    addTunnelToGroup,
    removeTunnelFromGroup,
    updateConnector,
    repositionAfterConnectorGap,
    applyConnectorCenterlinePreset,
    insertConnectorControlPoint,
    moveConnectorControlPoint,
    removeConnectorControlPoint,
    addConnectorFacility,
    updateConnectorFacility,
    removeConnectorFacility,
    addConnectorDevice,
    updateConnectorDevice,
    removeConnectorDevice,
    selectDevices,
    toggleDeviceSelection,
    setTargetBoreId,
    undo,
    redo,
    updateTunnelBody,
    applyTunnelBodyConfig,
    setVerticalProfileMode,
    flattenActiveTunnelElevations,
    smoothGroupVerticalProfile,
    applyCalibratedGroupVerticalProfile,
    updatePortalArch,
    updateGeoPoint,
    applyCenterlinePreset,
    insertCenterlineControlPoint,
    moveCenterlineControlPoint,
    removeCenterlineControlPoint,
    importCenterlinePoints,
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
    loadScenePreset,
    resetToDefault,
    exportJson,
    importJson,
  }
}
