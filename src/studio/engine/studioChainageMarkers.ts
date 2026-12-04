// @env browser
/**
 * 隧道洞内墙面桩号牌独立模块（可随时开关显示，零业务耦合）
 *
 * 职责边界：
 * - 按各洞筒的 `startChainage` 与隧道全长，每隔 100 m 在外侧衬砌墙面 1.05 m 高度处自动布设绿底白字反光桩号牌；
 * - 遇到紧急停车带加宽段时，自动叠加 `studioLayByWidthAt` 偏移，保证牌面紧贴外扩侧墙不悬空；
 * - 提供 `setVisible` 与 `setDaylight` 方法，支持编辑器一键开关显隐及昼夜亮度适配。
 */
import { Matrix3, Matrix4 } from 'cesium'
import type { Viewer } from 'cesium'
import type { TunnelSurvey } from '../../types/tunnel'
import { boreIndices, surveyFrameAt, surveyGradeAt } from '../../engines/projectSurvey'
import { tunnelPoint } from '../../engines/tunnelDetails'
import {
  createChainageMarker,
  MILESTONE_MOUNT_HEIGHT,
  MILESTONE_SPACING,
  MILESTONE_WALL_OFFSET,
  type ChainageMarkerHandle,
} from '../../engines/chainageMarker'
import type { TunnelSceneDocument } from '../schema/tunnelSchema'
import { formatChainage } from '../geometry/alignmentMath'
import { studioBoreInnerSide, studioLayByWidthAt } from './studioFacilityLayout'

export interface StudioChainageMarkersHandle {
  setVisible: (visible: boolean) => void
  setDaylight: (isDay: boolean) => void
  dispose: () => void
}

export interface StudioChainageMarkersOptions {
  /** 初始是否显示桩号牌，默认 true */
  visible?: boolean
  /** 当前是否为白天光照，默认 true */
  isDay?: boolean
  /** 桩号牌纵向间距（米），默认 100 m */
  spacing?: number
}

/**
 * 为当前隧道场景的所有洞筒生成洞内墙面桩号牌
 */
export function addStudioChainageMarkers(
  viewer: Viewer,
  survey: TunnelSurvey,
  doc: TunnelSceneDocument,
  options: StudioChainageMarkersOptions = {},
): StudioChainageMarkersHandle {
  const spacing = Math.max(20, options.spacing ?? MILESTONE_SPACING)
  let currentVisible = options.visible ?? true
  let currentIsDay = options.isDay ?? true

  const markers: ChainageMarkerHandle[] = []

  for (const tube of boreIndices(survey)) {
    const bore = doc.tunnel.bores[tube]
    if (bore && !bore.visible) continue

    const outer: -1 | 1 = studioBoreInnerSide(survey, tube) === 1 ? -1 : 1
    // 牌面默认朝向局部 +Y；外墙在 -Y 侧时 angle=0 面向车道，外墙在 +Y 侧时旋转 180° 面向车道
    const angle = outer === -1 ? 0 : Math.PI
    const startChainage = bore?.startChainage ?? 0

    for (let s = spacing; s < survey.length; s += spacing) {
      const layByExtra = studioLayByWidthAt(s, doc, survey, tube, outer)
      const lateral = outer * (MILESTONE_WALL_OFFSET + layByExtra)
      const point = tunnelPoint(survey, tube, s, lateral, MILESTONE_MOUNT_HEIGHT)
      const gradePitch = -Math.atan(surveyGradeAt(survey, s) / 100)
      const rotation = Matrix3.multiply(
        Matrix3.fromRotationY(gradePitch),
        Matrix3.fromRotationZ(angle),
        new Matrix3(),
      )
      const matrix = Matrix4.multiply(
        surveyFrameAt(survey, s, point),
        Matrix4.fromRotationTranslation(rotation),
        new Matrix4(),
      )
      const label = formatChainage(startChainage + s)
      const id = `studio-chainage:${bore?.id ?? tube}:${s}`
      const handle = createChainageMarker(viewer, matrix, label, id)
      handle.setVisible(currentVisible)
      handle.setBrightness(currentIsDay ? 0.78 : 0.92)
      markers.push(handle)
    }
  }

  return {
    setVisible(visible: boolean) {
      currentVisible = visible
      for (const m of markers) {
        m.setVisible(visible)
      }
    },
    setDaylight(isDay: boolean) {
      currentIsDay = isDay
      const level = isDay ? 0.78 : 0.92
      for (const m of markers) {
        m.setBrightness(level)
      }
    },
    dispose() {
      for (const m of markers) {
        m.dispose()
      }
      markers.length = 0
    },
  }
}
