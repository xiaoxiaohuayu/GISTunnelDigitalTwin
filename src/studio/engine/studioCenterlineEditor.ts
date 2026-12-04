// @env browser
/**
 * 3D 视口弯曲中线可视化与控制点直接拖拽编辑模块
 *
 * 交互体验：
 * - 开启「弯道编辑」后，绘制青色平滑中线、控制多边形参考虚线、可拖拽控制点球与「+ 加弯点」节点；
 * - 鼠标悬停控制点自动切换抓手光标，直接按住左键拖拽即可在水平面上实时掰弯中线（按住 Shift 竖向调高程，按 Esc 取消）；
 * - 拖拽期间以 60fps 实时重算预览曲线与最小弯曲半径并显示浮动 HUD，松手后提交新坐标自动同步整条隧道与全部设备；
 * - 点击「+ 加弯点」节点可直接在该段中点插入新的中间控制点。
 */
import {
  Cartesian2,
  Cartesian3,
  Cartographic,
  Color,
  ColorMaterialProperty,
  ConstantPositionProperty,
  ConstantProperty,
  Ellipsoid,
  HorizontalOrigin,
  LabelStyle,
  Math as CesiumMath,
  PolylineDashMaterialProperty,
  SceneTransforms,
  VerticalOrigin,
} from 'cesium'
import type { Entity, Viewer } from 'cesium'
import type { TunnelSurvey } from '../../types/tunnel'
import type { GeoPoint, TunnelSceneDocument } from '../schema/tunnelSchema'
import {
  buildCenterlineAlignment,
  flattenControlPointElevations,
  type CenterlineAlignment,
} from '../geometry/centerlineMath'

/** 拾取 ID 前缀（保留用于外部兼容与实体识别） */
export const CENTERLINE_CP_PICK_PREFIX = 'studio-centerline-cp:'
export const CENTERLINE_INSERT_PICK_PREFIX = 'studio-centerline-insert:'

/** 控制点引用键：start | end | 中间控制点 ID */
export type CenterlinePointKey = 'start' | 'end' | string

export interface CenterlineEditorCallbacks {
  onSelectControlPoint?: (key: CenterlinePointKey | null) => void
  onMoveControlPoint?: (key: CenterlinePointKey, nextPoint: GeoPoint) => void
  onInsertControlPoint?: (segmentIndex: number) => void
}

export interface StudioCenterlineEditorHandle {
  update: (
    doc: TunnelSceneDocument,
    survey: TunnelSurvey,
    alignment: CenterlineAlignment,
    options: { visible: boolean; selectedKey: CenterlinePointKey | null },
  ) => void
  dispose: () => void
}

interface ControlNodeMeta {
  key: CenterlinePointKey
  label: string
  point: GeoPoint
  kind: 'start' | 'middle' | 'end'
  topWorld: Cartesian3
  pointEntity: Entity
  dropEntity: Entity
}

interface InsertNodeMeta {
  segmentIndex: number
  topWorld: Cartesian3
  entity: Entity
}

interface DragState {
  node: ControlNodeMeta
  pointerId: number
  startClientX: number
  startClientY: number
  moved: boolean
  originGeo: GeoPoint
  currentGeo: GeoPoint
  planeOrigin: Cartesian3
  planeNormal: Cartesian3
  verticalMode: boolean
  hudOffsetMeters: number
  previewLength: number
  previewMinRadius: number
}

const GUIDE_ELEVATION_OFFSET = 10.5
const HIT_RADIUS_CP_PX = 24
const HIT_RADIUS_INSERT_PX = 18
const DRAG_THRESHOLD_PX = 3

/** 将控制点地理坐标转成显示在隧道上方参考高度处的 Cesium 世界坐标 */
function controlPointWorld(point: GeoPoint, extraZ = GUIDE_ELEVATION_OFFSET): Cartesian3 {
  return Cartesian3.fromDegrees(point.longitude, point.latitude, point.elevation + extraZ)
}

/** 构造用于绘制平滑中线曲线的采样世界坐标点列 */
function buildCurvePolylinePositions(alignment: CenterlineAlignment): Cartesian3[] {
  const positions: Cartesian3[] = []
  const sampleStep = Math.max(4, Math.min(12, alignment.horizontalLength / 80))
  for (let s = 0; s < alignment.horizontalLength; s += sampleStep) {
    const ecef = alignment.pointEcefAt(s, 0, GUIDE_ELEVATION_OFFSET)
    positions.push(new Cartesian3(ecef.x, ecef.y, ecef.z))
  }
  const endEcef = alignment.pointEcefAt(alignment.horizontalLength, 0, GUIDE_ELEVATION_OFFSET)
  positions.push(new Cartesian3(endEcef.x, endEcef.y, endEcef.z))
  return positions
}

/** 鼠标射线与过 planeOrigin、法向量为 planeNormal 的空间平面求交 */
function intersectRayWithPlane(
  rayOrigin: Cartesian3,
  rayDirection: Cartesian3,
  planeOrigin: Cartesian3,
  planeNormal: Cartesian3,
): Cartesian3 | null {
  const denom = Cartesian3.dot(rayDirection, planeNormal)
  if (Math.abs(denom) < 1e-4) return null
  const diff = Cartesian3.subtract(planeOrigin, rayOrigin, new Cartesian3())
  const t = Cartesian3.dot(diff, planeNormal) / denom
  if (t < 0 || t > 100_000) return null
  return Cartesian3.add(
    rayOrigin,
    Cartesian3.multiplyByScalar(rayDirection, t, new Cartesian3()),
    new Cartesian3(),
  )
}

export function createStudioCenterlineEditor(
  viewer: Viewer,
  callbacks: CenterlineEditorCallbacks = {},
): StudioCenterlineEditorHandle {
  const canvas = viewer.canvas
  let entities: Entity[] = []
  let curveEntity: Entity | null = null
  let polygonEntity: Entity | null = null
  let controlNodes: ControlNodeMeta[] = []
  let insertNodes: InsertNodeMeta[] = []
  let isVisible = false
  let currentDoc: TunnelSceneDocument | null = null
  let currentSelectedKey: CenterlinePointKey | null = null
  let hoveredKey: CenterlinePointKey | null = null
  let drag: DragState | null = null
  let pendingInsert: { segmentIndex: number; pointerId: number; startX: number; startY: number } | null = null
  let disposed = false

  // 拖拽实时数值 HUD（挂载在 Cesium 容器内，零阻塞）
  const hud = document.createElement('div')
  Object.assign(hud.style, {
    position: 'absolute',
    left: '0px',
    top: '0px',
    zIndex: '12',
    display: 'none',
    pointerEvents: 'none',
    padding: '6px 10px',
    borderRadius: '8px',
    background: 'rgba(8, 17, 34, 0.92)',
    border: '1px solid rgba(56, 232, 198, 0.55)',
    color: '#e6f6ff',
    fontSize: '11.5px',
    lineHeight: '1.45',
    boxShadow: '0 8px 24px rgba(0, 0, 0, 0.45)',
    whiteSpace: 'nowrap',
    fontFamily: '"PingFang SC", "Microsoft YaHei", sans-serif',
  })
  viewer.container.append(hud)

  function showDragHud(clientX: number, clientY: number, state: DragState): void {
    const rect = viewer.container.getBoundingClientRect()
    const x = Math.min(rect.width - 230, Math.max(12, clientX - rect.left + 16))
    const y = Math.min(rect.height - 80, Math.max(12, clientY - rect.top - 52))
    hud.style.left = `${x}px`
    hud.style.top = `${y}px`
    hud.style.display = 'block'

    const radiusText = Number.isFinite(state.previewMinRadius)
      ? `${Math.round(state.previewMinRadius)} m`
      : '∞'
    const modeTag = state.verticalMode ? '调高程 (Shift)' : '水平掰弯'
    hud.innerHTML = `
      <div style="font-weight:600;color:#7ef2d4;margin-bottom:2px;">
        ${state.node.label} · ${modeTag}
      </div>
      <div style="font-variant-numeric:tabular-nums;color:#cfe2f8;">
        偏移 ${state.hudOffsetMeters.toFixed(1)} m · 全长 ${Math.round(state.previewLength)} m · Rmin ${radiusText}
      </div>
      <div style="font-size:10.5px;color:#8fa6c2;">
        高程 ${state.currentGeo.elevation.toFixed(1)} m · 松手应用 · 按住 Shift 调高程 · Esc 取消
      </div>
    `
  }

  function hideDragHud(): void {
    hud.style.display = 'none'
  }

  function clearEntities(): void {
    if (!viewer.isDestroyed()) {
      for (const entity of entities) {
        viewer.entities.remove(entity)
      }
    }
    entities = []
    curveEntity = null
    polygonEntity = null
    controlNodes = []
    insertNodes = []
  }

  function canvasPointFromEvent(event: PointerEvent): Cartesian2 {
    const rect = canvas.getBoundingClientRect()
    return new Cartesian2(event.clientX - rect.left, event.clientY - rect.top)
  }

  function hitTestControlNode(screenPt: Cartesian2): ControlNodeMeta | null {
    if (!isVisible || viewer.isDestroyed()) return null
    let best: ControlNodeMeta | null = null
    let bestDist = HIT_RADIUS_CP_PX
    const scratchWin = new Cartesian2()
    for (const node of controlNodes) {
      const win = SceneTransforms.worldToWindowCoordinates(viewer.scene, node.topWorld, scratchWin)
      if (!win || !Number.isFinite(win.x) || !Number.isFinite(win.y)) continue
      const d = Math.hypot(win.x - screenPt.x, win.y - screenPt.y)
      if (d <= bestDist) {
        bestDist = d
        best = node
      }
    }
    return best
  }

  function hitTestInsertNode(screenPt: Cartesian2): InsertNodeMeta | null {
    if (!isVisible || viewer.isDestroyed()) return null
    let best: InsertNodeMeta | null = null
    let bestDist = HIT_RADIUS_INSERT_PX
    const scratchWin = new Cartesian2()
    for (const node of insertNodes) {
      const win = SceneTransforms.worldToWindowCoordinates(viewer.scene, node.topWorld, scratchWin)
      if (!win || !Number.isFinite(win.x) || !Number.isFinite(win.y)) continue
      const d = Math.hypot(win.x - screenPt.x, win.y - screenPt.y)
      if (d <= bestDist) {
        bestDist = d
        best = node
      }
    }
    return best
  }

  function applyNodeVisualStyle(node: ControlNodeMeta): void {
    const isActive = drag?.node.key === node.key
    const isSelected = currentSelectedKey === node.key
    const isHovered = hoveredKey === node.key
    const fillHex = isActive || isSelected
      ? '#ffd166'
      : isHovered
        ? '#7ef7dc'
        : node.kind === 'middle'
          ? '#38e8c6'
          : '#4ea8ff'
    const size = isActive ? 17 : isSelected ? 15 : isHovered ? 15 : node.kind === 'middle' ? 13 : 12

    if (node.pointEntity.point) {
      node.pointEntity.point.pixelSize = new ConstantProperty(size)
      node.pointEntity.point.color = new ConstantProperty(Color.fromCssColorString(fillHex))
      node.pointEntity.point.outlineWidth = new ConstantProperty(isActive || isSelected || isHovered ? 3 : 2)
    }
  }

  /** 拖拽过程中以 60fps 实时更新控制点球、参考折线与弯曲中线曲线预览 */
  function updateLiveDragPreview(state: DragState): void {
    if (!currentDoc || viewer.isDestroyed()) return
    const nextTop = controlPointWorld(state.currentGeo, GUIDE_ELEVATION_OFFSET)
    const nextBase = controlPointWorld(state.currentGeo, 0.3)

    state.node.topWorld = nextTop
    state.node.pointEntity.position = new ConstantPositionProperty(nextTop)
    if (state.node.dropEntity.polyline) {
      state.node.dropEntity.polyline.positions = new ConstantProperty([nextBase, nextTop])
    }

    // 用当前拖拽中的临时控制点即时重算整条平滑中线预览
    const nextStart = state.node.key === 'start' ? state.currentGeo : currentDoc.tunnel.startPoint
    const nextEnd = state.node.key === 'end' ? state.currentGeo : currentDoc.tunnel.endPoint
    const nextMiddle = (currentDoc.tunnel.controlPoints ?? []).map(cp =>
      cp.id === state.node.key ? { ...cp, ...state.currentGeo } : cp,
    )

    const mode = currentDoc.tunnel.verticalProfileMode ?? 'linear'
    const previewAlignment = buildCenterlineAlignment(nextStart, nextEnd, nextMiddle, 6, {
      verticalProfileMode: mode,
    })
    const displayMiddle =
      mode === 'linear' && nextMiddle.length > 0
        ? flattenControlPointElevations(nextStart, nextEnd, nextMiddle)
        : nextMiddle
    if (mode === 'linear' && state.node.kind === 'middle') {
      const matched = displayMiddle.find(cp => cp.id === state.node.key)
      if (matched) {
        state.currentGeo = { ...state.currentGeo, elevation: matched.elevation }
        const snappedTop = controlPointWorld(state.currentGeo, GUIDE_ELEVATION_OFFSET)
        const snappedBase = controlPointWorld(state.currentGeo, 0.3)
        state.node.topWorld = snappedTop
        state.node.pointEntity.position = new ConstantPositionProperty(snappedTop)
        if (state.node.dropEntity.polyline) {
          state.node.dropEntity.polyline.positions = new ConstantProperty([snappedBase, snappedTop])
        }
      }
    }
    state.previewLength = previewAlignment.horizontalLength
    state.previewMinRadius = previewAlignment.minCurveRadius

    if (curveEntity?.polyline) {
      curveEntity.polyline.positions = new ConstantProperty(buildCurvePolylinePositions(previewAlignment))
      curveEntity.polyline.material = new ColorMaterialProperty(Color.fromCssColorString('#ffd166').withAlpha(0.95))
    }

    const polyPositions = [
      controlPointWorld(nextStart),
      ...displayMiddle.map(cp => controlPointWorld(cp)),
      controlPointWorld(nextEnd),
    ]
    if (polygonEntity?.polyline) {
      polygonEntity.polyline.positions = new ConstantProperty(polyPositions)
    }

    // 同步更新各段「+ 加弯点」位置
    const allPts: GeoPoint[] = [nextStart, ...displayMiddle, nextEnd]
    for (let i = 0; i < insertNodes.length && i < allPts.length - 1; i++) {
      const a = allPts[i]!
      const b = allPts[i + 1]!
      const midPos = controlPointWorld({
        longitude: (a.longitude + b.longitude) * 0.5,
        latitude: (a.latitude + b.latitude) * 0.5,
        elevation: (a.elevation + b.elevation) * 0.5,
      })
      insertNodes[i]!.topWorld = midPos
      insertNodes[i]!.entity.position = new ConstantPositionProperty(midPos)
    }

    viewer.scene.requestRender()
  }

  function restoreDragCancel(): void {
    if (!drag) return
    const cancelled = drag
    cancelled.currentGeo = { ...cancelled.originGeo }
    updateLiveDragPreview(cancelled)
    if (curveEntity?.polyline) {
      curveEntity.polyline.material = new ColorMaterialProperty(Color.fromCssColorString('#38e8c6').withAlpha(0.92))
    }
    finishDragSession(false)
  }

  function finishDragSession(commit: boolean): void {
    if (!drag) return
    const finished = drag
    drag = null
    hideDragHud()
    if (!viewer.isDestroyed()) {
      viewer.scene.screenSpaceCameraController.enableInputs = true
    }
    if (canvas.hasPointerCapture(finished.pointerId)) {
      canvas.releasePointerCapture(finished.pointerId)
    }
    canvas.style.cursor = ''
    applyNodeVisualStyle(finished.node)

    if (commit && finished.moved) {
      callbacks.onMoveControlPoint?.(finished.node.key, finished.currentGeo)
    } else if (!finished.moved && commit) {
      currentSelectedKey = finished.node.key
      for (const n of controlNodes) applyNodeVisualStyle(n)
      callbacks.onSelectControlPoint?.(finished.node.key)
    }
    if (!viewer.isDestroyed()) {
      viewer.scene.requestRender()
    }
  }

  function onPointerDown(event: PointerEvent): void {
    if (disposed || !isVisible || viewer.isDestroyed() || event.button !== 0) return

    const screenPt = canvasPointFromEvent(event)
    const hitCp = hitTestControlNode(screenPt)
    if (hitCp) {
      // 捕获阶段直接接管，彻底阻止地图左键平移与控制点拖拽冲突
      event.preventDefault()
      event.stopImmediatePropagation()

      const planeOrigin = Cartesian3.clone(hitCp.topWorld)
      const planeNormal = Ellipsoid.WGS84.geodeticSurfaceNormal(planeOrigin, new Cartesian3())
      drag = {
        node: hitCp,
        pointerId: event.pointerId,
        startClientX: event.clientX,
        startClientY: event.clientY,
        moved: false,
        originGeo: { ...hitCp.point },
        currentGeo: { ...hitCp.point },
        planeOrigin,
        planeNormal,
        verticalMode: event.shiftKey,
        hudOffsetMeters: 0,
        previewLength: 0,
        previewMinRadius: Infinity,
      }

      viewer.scene.screenSpaceCameraController.enableInputs = false
      try {
        canvas.setPointerCapture(event.pointerId)
      } catch {
        // 忽略合成事件下无活动指针捕获的异常
      }
      canvas.style.cursor = 'grabbing'
      applyNodeVisualStyle(hitCp)
      viewer.scene.requestRender()
      return
    }

    const hitInsert = hitTestInsertNode(screenPt)
    if (hitInsert) {
      event.preventDefault()
      event.stopImmediatePropagation()
      pendingInsert = {
        segmentIndex: hitInsert.segmentIndex,
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
      }
    }
  }

  function onPointerMove(event: PointerEvent): void {
    if (disposed || viewer.isDestroyed()) return

    if (drag && event.pointerId === drag.pointerId) {
      event.preventDefault()
      event.stopImmediatePropagation()

      const dx = event.clientX - drag.startClientX
      const dy = event.clientY - drag.startClientY
      if (!drag.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return
      drag.moved = true
      const allowVerticalDrag =
        drag.node.kind !== 'middle' || currentDoc?.tunnel.verticalProfileMode === 'custom'
      drag.verticalMode = event.shiftKey && allowVerticalDrag

      if (drag.verticalMode) {
        // 按住 Shift 竖向拖拽：向上拖动增加高程，向下拖动降低高程
        const camDist = Cartesian3.distance(viewer.camera.positionWC, drag.planeOrigin)
        const metersPerPx = Math.max(0.05, Math.min(2.0, camDist * 0.0014))
        const deltaZ = -dy * metersPerPx
        const nextElev = Math.max(-500, Math.min(8000, Number((drag.originGeo.elevation + deltaZ).toFixed(2))))
        drag.currentGeo = {
          longitude: drag.currentGeo.longitude,
          latitude: drag.currentGeo.latitude,
          elevation: nextElev,
        }
        drag.hudOffsetMeters = Math.abs(nextElev - drag.originGeo.elevation)
      } else {
        // 默认水平面直接拖拽：射线求交控制点所在水平切面，自由掰弯经纬度
        const screenPt = canvasPointFromEvent(event)
        const ray = viewer.camera.getPickRay(screenPt)
        if (!ray) return
        const hitWorld = intersectRayWithPlane(ray.origin, ray.direction, drag.planeOrigin, drag.planeNormal)
        if (!hitWorld) return
        const carto = Cartographic.fromCartesian(hitWorld)
        if (!carto) return
        drag.currentGeo = {
          longitude: Number(CesiumMath.toDegrees(carto.longitude).toFixed(6)),
          latitude: Number(CesiumMath.toDegrees(carto.latitude).toFixed(6)),
          elevation: drag.originGeo.elevation,
        }
        drag.hudOffsetMeters = Cartesian3.distance(drag.planeOrigin, hitWorld)
      }

      updateLiveDragPreview(drag)
      showDragHud(event.clientX, event.clientY, drag)
      return
    }

    if (!isVisible) return

    // 非拖拽态下的悬停光标与控制点高亮提示
    const screenPt = canvasPointFromEvent(event)
    const hitCp = hitTestControlNode(screenPt)
    const nextHover = hitCp?.key ?? null
    if (nextHover !== hoveredKey) {
      hoveredKey = nextHover
      for (const n of controlNodes) applyNodeVisualStyle(n)
      viewer.scene.requestRender()
    }
    if (hitCp) {
      canvas.style.cursor = 'grab'
    } else if (hitTestInsertNode(screenPt)) {
      canvas.style.cursor = 'pointer'
    } else if (canvas.style.cursor === 'grab' || canvas.style.cursor === 'pointer') {
      canvas.style.cursor = ''
    }
  }

  function onPointerUp(event: PointerEvent): void {
    if (drag && event.pointerId === drag.pointerId) {
      event.preventDefault()
      event.stopImmediatePropagation()
      finishDragSession(true)
      return
    }
    if (pendingInsert && event.pointerId === pendingInsert.pointerId) {
      const targetSeg = pendingInsert.segmentIndex
      const moved = Math.hypot(event.clientX - pendingInsert.startX, event.clientY - pendingInsert.startY)
      pendingInsert = null
      if (moved < 8) {
        event.preventDefault()
        event.stopImmediatePropagation()
        callbacks.onInsertControlPoint?.(targetSeg)
      }
    }
  }

  function onKeyDown(event: KeyboardEvent): void {
    if (event.key === 'Escape' && drag) {
      event.preventDefault()
      restoreDragCancel()
    }
  }

  // 在捕获阶段注册，确保优先于 tunnelOrbitController 拦截控制点拖拽
  canvas.addEventListener('pointerdown', onPointerDown, { capture: true })
  window.addEventListener('pointermove', onPointerMove, { capture: true })
  window.addEventListener('pointerup', onPointerUp, { capture: true })
  window.addEventListener('pointercancel', onPointerUp, { capture: true })
  window.addEventListener('keydown', onKeyDown)

  function update(
    doc: TunnelSceneDocument,
    _survey: TunnelSurvey,
    alignment: CenterlineAlignment,
    options: { visible: boolean; selectedKey: CenterlinePointKey | null },
  ): void {
    if (drag) {
      finishDragSession(false)
    }
    isVisible = options.visible
    currentDoc = doc
    currentSelectedKey = options.selectedKey
    hoveredKey = null
    clearEntities()

    if (!options.visible || viewer.isDestroyed()) {
      canvas.style.cursor = ''
      if (!viewer.isDestroyed()) viewer.scene.requestRender()
      return
    }

    const { startPoint, endPoint } = doc.tunnel
    const rawMiddlePoints = doc.tunnel.controlPoints ?? []
    const middlePoints =
      alignment.verticalProfileMode === 'linear' && rawMiddlePoints.length > 0
        ? flattenControlPointElevations(startPoint, endPoint, rawMiddlePoints)
        : rawMiddlePoints

    // 1. 平滑中线曲线
    curveEntity = viewer.entities.add({
      id: 'studio-centerline:curve',
      polyline: {
        positions: buildCurvePolylinePositions(alignment),
        width: 3.4,
        material: Color.fromCssColorString('#38e8c6').withAlpha(0.92),
        depthFailMaterial: Color.fromCssColorString('#38e8c6').withAlpha(0.45),
      },
    })
    entities.push(curveEntity)

    // 2. 控制多边形参考虚线
    const allRawNodes: Array<{
      key: CenterlinePointKey
      label: string
      point: GeoPoint
      kind: 'start' | 'middle' | 'end'
    }> = [
      { key: 'start', label: '起点 S', point: startPoint, kind: 'start' },
      ...middlePoints.map((cp, idx) => ({
        key: cp.id,
        label: cp.label?.trim() || `P${idx + 1}`,
        point: cp,
        kind: 'middle' as const,
      })),
      { key: 'end', label: '终点 E', point: endPoint, kind: 'end' },
    ]

    if (allRawNodes.length >= 2) {
      polygonEntity = viewer.entities.add({
        id: 'studio-centerline:polygon',
        polyline: {
          positions: allRawNodes.map(n => controlPointWorld(n.point)),
          width: 1.6,
          material: new PolylineDashMaterialProperty({
            color: Color.fromCssColorString('#7ec8ff').withAlpha(0.6),
            dashLength: 14,
          }),
          depthFailMaterial: new PolylineDashMaterialProperty({
            color: Color.fromCssColorString('#7ec8ff').withAlpha(0.3),
            dashLength: 14,
          }),
        },
      })
      entities.push(polygonEntity)
    }

    // 3. 每个控制点锚点球（支持直接按住左键拖拽）+ 竖向落线
    for (const node of allRawNodes) {
      const isSelected = options.selectedKey === node.key
      const topPos = controlPointWorld(node.point, GUIDE_ELEVATION_OFFSET)
      const basePos = controlPointWorld(node.point, 0.3)

      const dropEntity = viewer.entities.add({
        id: `studio-centerline:drop:${node.key}`,
        polyline: {
          positions: [basePos, topPos],
          width: isSelected ? 2.2 : 1.5,
          material: Color.fromCssColorString(isSelected ? '#ffd166' : '#64d2ff').withAlpha(0.78),
        },
      })
      entities.push(dropEntity)

      const fillHex = isSelected
        ? '#ffd166'
        : node.kind === 'middle'
          ? '#38e8c6'
          : '#4ea8ff'

      const pointEntity = viewer.entities.add({
        id: `${CENTERLINE_CP_PICK_PREFIX}${node.key}`,
        name: node.label,
        position: topPos,
        point: {
          pixelSize: isSelected ? 15 : node.kind === 'middle' ? 13 : 12,
          color: Color.fromCssColorString(fillHex),
          outlineColor: Color.fromCssColorString('#071121'),
          outlineWidth: isSelected ? 3 : 2,
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
        },
        label: {
          text: node.label,
          font: isSelected
            ? '700 13px "PingFang SC", "Microsoft YaHei", sans-serif'
            : '600 11.5px "PingFang SC", "Microsoft YaHei", sans-serif',
          style: LabelStyle.FILL_AND_OUTLINE,
          fillColor: Color.fromCssColorString(isSelected ? '#fff3c4' : '#eaf4ff'),
          outlineColor: Color.fromCssColorString('#071121'),
          outlineWidth: 3,
          showBackground: true,
          backgroundColor: Color.fromCssColorString(isSelected ? '#2b2208' : '#09162b').withAlpha(0.86),
          backgroundPadding: new Cartesian2(7, 4),
          horizontalOrigin: HorizontalOrigin.CENTER,
          verticalOrigin: VerticalOrigin.BOTTOM,
          pixelOffset: new Cartesian2(0, -13),
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
        },
      })
      entities.push(pointEntity)

      controlNodes.push({
        key: node.key,
        label: node.label,
        point: { ...node.point },
        kind: node.kind,
        topWorld: topPos,
        pointEntity,
        dropEntity,
      })
    }

    // 4. 各段中点「+ 加弯点」快捷插点节点
    for (let i = 0; i < allRawNodes.length - 1; i++) {
      const a = allRawNodes[i]!
      const b = allRawNodes[i + 1]!
      const midPos = controlPointWorld({
        longitude: (a.point.longitude + b.point.longitude) * 0.5,
        latitude: (a.point.latitude + b.point.latitude) * 0.5,
        elevation: (a.point.elevation + b.point.elevation) * 0.5,
      })
      const entity = viewer.entities.add({
        id: `${CENTERLINE_INSERT_PICK_PREFIX}${i}`,
        name: '在此处插入控制点',
        position: midPos,
        point: {
          pixelSize: 9,
          color: Color.fromCssColorString('#1d4ed8').withAlpha(0.92),
          outlineColor: Color.fromCssColorString('#93c5fd'),
          outlineWidth: 2,
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
        },
        label: {
          text: '+ 加弯点',
          font: '600 10.5px "PingFang SC", "Microsoft YaHei", sans-serif',
          style: LabelStyle.FILL_AND_OUTLINE,
          fillColor: Color.fromCssColorString('#bfdbfe'),
          outlineColor: Color.fromCssColorString('#071121'),
          outlineWidth: 2.5,
          showBackground: true,
          backgroundColor: Color.fromCssColorString('#0c1e3d').withAlpha(0.76),
          backgroundPadding: new Cartesian2(5, 2.5),
          horizontalOrigin: HorizontalOrigin.CENTER,
          verticalOrigin: VerticalOrigin.BOTTOM,
          pixelOffset: new Cartesian2(0, -10),
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
        },
      })
      entities.push(entity)
      insertNodes.push({ segmentIndex: i, topWorld: midPos, entity })
    }

    viewer.scene.requestRender()
  }

  return {
    update,
    dispose() {
      disposed = true
      if (drag) finishDragSession(false)
      hideDragHud()
      hud.remove()
      canvas.removeEventListener('pointerdown', onPointerDown, { capture: true })
      window.removeEventListener('pointermove', onPointerMove, { capture: true })
      window.removeEventListener('pointerup', onPointerUp, { capture: true })
      window.removeEventListener('pointercancel', onPointerUp, { capture: true })
      window.removeEventListener('keydown', onKeyDown)
      canvas.style.cursor = ''
      clearEntities()
    },
  }
}
