/**
 * 编辑器配色语义：设施类型 / 机电专业 → 强调色。
 * 左侧资源库、场景大纲、属性面板共用同一套色板，保证跨面板识别一致。
 */
import type { FacilityCategory, FacilityType } from '../schema/tunnelSchema'
import type { DeviceCategory } from '../devices/deviceSchema'

/** 土建设施类型强调色 */
export function facilityAccentColor(type: FacilityType): string {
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

/** 土建设施分类强调色 */
export function facilityCategoryColor(category: FacilityCategory): string {
  switch (category) {
    case 'portal':
      return '#6cbaff'
    case 'passage':
      return '#45d19e'
    case 'roadside':
      return '#f0b15b'
    case 'signage':
      return '#aa96ff'
    default:
      return '#6cbaff'
  }
}

/** 机电设备专业强调色 */
export function deviceCategoryColor(category: DeviceCategory): string {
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
