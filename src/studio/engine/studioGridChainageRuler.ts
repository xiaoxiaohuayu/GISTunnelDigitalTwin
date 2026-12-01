// @env browser
/**
 * 编辑模式 CAD 网格桩号标尺独立模块（始终正对镜头，支持间距配置与一键开关）
 *
 * 职责边界：
 * - 仅用于 CAD 网格编辑环境（`environmentMode === 'grid'`），在隧道最外侧洞筒边缘的参考网格上
 *   沿线路按指定间距（默认 100 m，可配置 50 / 100 / 200 / 500 m）绘制正对镜头的桩号标签与短刻度线；
 * - 多洞隧道自动只取最外侧两洞的外边缘标注，避免双洞/多洞内侧间隙文字拥挤；
 * - 与洞内真实墙面桩号牌（studioChainageMarkers.ts）完全解耦，可独立维护或移除。
 */
import {
  Cartesian2,
  Color,
  HorizontalOrigin,
  LabelCollection,
  LabelStyle,
  Material,
  NearFarScalar,
  PolylineCollection,
  VerticalOrigin,
} from 'cesium'
import type { Viewer } from 'cesium'
import type { TunnelSurvey } from '../../types/tunnel'
import { boreIndices } from '../../engines/projectSurvey'
import { tunnelPoint } from '../../engines/tunnelDetails'
import type { TunnelSceneDocument } from '../schema/tunnelSchema'
import { formatChainage, resolveApproachLengths } from '../geometry/alignmentMath'
import { studioBoreInnerSide, studioLayByWidthAt } from './studioFacilityLayout'

export const GRID_CHAINAGE_SPACING_OPTIONS = [50, 100, 200, 500] as const

export interface StudioGridChainageRulerHandle {
  setVisible: (visible: boolean) => void
  dispose: () => void
}

export interface StudioGridChainageRulerOptions {
  /** 是否显示网格桩号标尺，默认 true */
  visible?: boolean
  /** 桩号标注间距（米），默认 100 m */
  spacing?: number
}

/**
 * 解析需要绘制网格标尺的外侧洞筒列表（最多取最左、最右两个外缘洞筒，避免内侧间隙重叠）
 */
function resolveOuterBoreEdges(
  survey: TunnelSurvey,
  doc: TunnelSceneDocument,
): Array<{ tube: number; outer: -1 | 1; startChainage: number }> {
  const candidates = boreIndices(survey)
    .map(tube => ({
      tube,
      bore: doc.tunnel.bores[tube],
      offset: survey.project?.bores[tube]?.offset ?? (tube === 0 ? -12 : 12),
    }))
    .filter(item => !item.bore || item.bore.visible)

  if (candidates.length === 0) return []
  if (candidates.length === 1) {
    const only = candidates[0]!
    return [{ tube: only.tube, outer: -1, startChainage: only.bore?.startChainage ?? 0 }]
  }

  // 按 offset 排序：最小 offset 位于局部 +Y 侧（外侧为 +1），最大 offset 位于局部 -Y 侧（外侧为 -1）
  const sorted = [...candidates].sort((a, b) => a.offset - b.offset)
  const first = sorted[0]!
  const last = sorted[sorted.length - 1]!

  const firstOuter: -1 | 1 = studioBoreInnerSide(survey, first.tube) === 1 ? -1 : 1
  const lastOuter: -1 | 1 = studioBoreInnerSide(survey, last.tube) === 1 ? -1 : 1

  return [
    { tube: first.tube, outer: firstOuter, startChainage: first.bore?.startChainage ?? 0 },
    { tube: last.tube, outer: lastOuter, startChainage: last.bore?.startChainage ?? 0 },
  ]
}

/**
 * 在编辑模式参考网格边缘创建正对镜头的桩号标尺（标签 + 刻度线）
 */
export function addStudioGridChainageRuler(
  viewer: Viewer,
  survey: TunnelSurvey,
  doc: TunnelSceneDocument,
  options: StudioGridChainageRulerOptions = {},
): StudioGridChainageRulerHandle {
  const spacing = Math.max(10, Math.round(options.spacing ?? 100))
  const initialVisible = options.visible ?? true

  const labels = viewer.scene.primitives.add(new LabelCollection())
  const polylines = viewer.scene.primitives.add(new PolylineCollection())

  const edges = resolveOuterBoreEdges(survey, doc)
  const tickColor = Color.fromCssColorString('#5cb3ff').withAlpha(0.75)
  const textColor = Color.fromCssColorString('#f4f8ff')
  const outlineColor = Color.fromCssColorString('#071121')
  const bgColor = Color.fromCssColorString('#091326').withAlpha(0.72)
  const scaleByDistance = new NearFarScalar(35, 1.0, 950, 0.72)

  // 跟随隧道起点/终点独立引道长度延伸标尺，并按 spacing 对齐确保 0（洞口起点）必被标注
  const { start: startApproach, end: endApproach } = resolveApproachLengths(doc.tunnel)
  const startS = -Math.floor(startApproach / spacing) * spacing
  const endS = survey.length + endApproach

  for (const edge of edges) {
    for (let s = startS; s <= endS; s += spacing) {
      const layByExtra = studioLayByWidthAt(s, doc, survey, edge.tube, edge.outer)
      const innerY = edge.outer * (5.65 + layByExtra)
      const outerY = edge.outer * (7.35 + layByExtra)
      const labelY = edge.outer * (8.1 + layByExtra)

      // 网格平面短刻度线（指向精确桩号断面）
      polylines.add({
        positions: [
          tunnelPoint(survey, edge.tube, s, innerY, 0.05),
          tunnelPoint(survey, edge.tube, s, outerY, 0.05),
        ],
        width: 1.8,
        material: Material.fromType('Color', { color: tickColor }),
      })

      // 始终正对镜头的高清桩号标签（底部锚定在网格上方 + 禁用深度测试，彻底避免远处被网格平面裁切）
      labels.add({
        position: tunnelPoint(survey, edge.tube, s, labelY, 0.25),
        text: formatChainage(edge.startChainage + s),
        font: '700 13px "DIN Alternate", "Helvetica Neue", "PingFang SC", sans-serif',
        style: LabelStyle.FILL_AND_OUTLINE,
        fillColor: textColor,
        outlineColor,
        outlineWidth: 3,
        showBackground: true,
        backgroundColor: bgColor,
        backgroundPadding: new Cartesian2(6, 3),
        horizontalOrigin: HorizontalOrigin.CENTER,
        verticalOrigin: VerticalOrigin.BOTTOM,
        pixelOffset: new Cartesian2(0, -4),
        scaleByDistance,
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
      })
    }
  }

  labels.show = initialVisible
  polylines.show = initialVisible

  return {
    setVisible(visible: boolean) {
      labels.show = visible
      polylines.show = visible
    },
    dispose() {
      if (!viewer.isDestroyed()) {
        if (viewer.scene.primitives.contains(labels)) viewer.scene.primitives.remove(labels)
        if (viewer.scene.primitives.contains(polylines)) viewer.scene.primitives.remove(polylines)
      }
    },
  }
}
