// @env browser
/**
 * 洞口交通标志 3D 渲染模块（基于原版 src/engines/portalTrafficSigns.ts 独立复制并重构）
 *
 * 保留原版立柱/悬臂/门架与圆形标志盘着色器几何，
 * 扩展为支持任意数量的标志牌组（限速、禁变道、限高、开灯、禁鸣笛、自定义文字）。
 * 坐标统一基于 `tunnelPoint(survey, tube, station, lateralOffset, heightOffset)`，
 * 与 3D Gizmo 锚点完全共用同一套位置基准，彻底消除起/终点洞口或任意洞筒间距下的偏移。
 */
import {
  BoundingSphere,
  Cartesian3,
  Color,
  ComponentDatatype,
  Geometry,
  GeometryAttribute,
  GeometryAttributes,
  GeometryInstance,
  GeometryPipeline,
  Material,
  MaterialAppearance,
  Matrix3,
  Matrix4,
  Primitive,
  PrimitiveType,
  Quaternion,
} from 'cesium'
import type { Entity, Viewer } from 'cesium'
import type { TunnelSurvey } from '../../types/tunnel'
import { boreLength } from '../../engines/projectConfig'
import { surveyFrameAt, surveyGradeAt } from '../../engines/projectSurvey'
import { PORTAL_EXTENSION, tunnelPoint } from '../../engines/tunnelDetails'
import type { PortalTrafficSignFacility, TunnelSceneDocument } from '../schema/tunnelSchema'
import { renderTrafficSignBadgeCanvas } from './signCanvasTextures'

export interface StudioPortalTrafficSignsHandle {
  dispose: () => void
}

export interface StudioPortalTrafficSignsOptions {
  /** 连接段模式：在连接段道路范围（0 ~ length）内定位交通标志门架 */
  inConnectorMode?: boolean
  /** 自定义拾取 ID 前缀（默认 `studio-facility:`） */
  idPrefix?: string
}

/** 计算洞口交通标志门架的统一定位参数（供渲染与 3D 拖拽 Gizmo 共用） */
export function resolvePortalTrafficSignPlacement(
  survey: TunnelSurvey,
  facility: PortalTrafficSignFacility,
  inConnectorMode = false,
): {
  tube: number
  end: 0 | 1
  station: number
  pivotWorld: Cartesian3
  gizmoCenterWorld: Cartesian3
  beamSpan: number
} {
  const matchedTube = survey.project?.bores.findIndex(b => b.id === facility.boreId) ?? -1
  const tube = matchedTube >= 0 ? matchedTube : 0
  const isStart = facility.portalEnd === 'start'
  const end: 0 | 1 = isStart ? 0 : 1
  const length = survey.project?.bores[tube] ? boreLength(survey.project.bores[tube]!) : survey.length
  const station = inConnectorMode
    ? isStart
      ? Math.max(4, Math.min(length - 4, facility.offsetFromPortal))
      : Math.max(4, Math.min(length - 4, length - facility.offsetFromPortal))
    : isStart
      ? -PORTAL_EXTENSION - facility.offsetFromPortal
      : length + PORTAL_EXTENSION + facility.offsetFromPortal

  const lateralOffset = facility.lateralOffset ?? 0
  const heightOffset = facility.heightOffset ?? 0
  const pivotWorld = tunnelPoint(survey, tube, station, lateralOffset, heightOffset)
  const gizmoCenterWorld = tunnelPoint(survey, tube, station, lateralOffset, 3.8 + heightOffset)
  const beamSpan = Math.max(8.9, facility.signs.length * 1.85 + 2.4)

  return { tube, end, station, pivotWorld, gizmoCenterWorld, beamSpan }
}

export function addStudioPortalTrafficSigns(
  viewer: Viewer,
  survey: TunnelSurvey,
  doc: TunnelSceneDocument,
  options: StudioPortalTrafficSignsOptions = {},
): StudioPortalTrafficSignsHandle {
  const entities: Entity[] = []
  const primitives: Primitive[] = []
  const idPrefix = options.idPrefix ?? 'studio-facility:'

  const trafficFacilities = doc.facilities.filter(
    (item): item is PortalTrafficSignFacility => item.visible && item.type === 'portal_traffic_sign',
  )

  for (const facility of trafficFacilities) {
    if (facility.signs.length === 0) continue

    const { tube, end, station, pivotWorld, beamSpan } = resolvePortalTrafficSignPlacement(
      survey,
      facility,
      Boolean(options.inConnectorMode),
    )
    if (!survey.tubes[tube]) continue

    const headingRad = ((facility.heading ?? 0) * Math.PI) / 180
    const baseFrame = surveyFrameAt(survey, station, pivotWorld)
    const rotation = Matrix3.multiply(
      Matrix3.fromRotationY(-Math.atan(surveyGradeAt(survey, station) / 100)),
      Matrix3.fromRotationZ(end * Math.PI + headingRad),
      new Matrix3(),
    )
    const rotatedFrame = Matrix4.multiply(
      baseFrame,
      Matrix4.fromRotationTranslation(rotation),
      new Matrix4(),
    )
    const localRot = Matrix4.getMatrix3(rotatedFrame, new Matrix3())

    const world = (x: number, y: number, z: number) =>
      Matrix4.multiplyByPoint(rotatedFrame, new Cartesian3(x, y, z), new Cartesian3())

    const orientation = (axis: Cartesian3, angle: number) =>
      Quaternion.fromRotationMatrix(
        Matrix3.multiply(
          localRot,
          Matrix3.fromQuaternion(Quaternion.fromAxisAngle(axis, angle)),
          new Matrix3(),
        ),
      )

    const leftPoleY = -beamSpan / 2 - 0.6
    const rightPoleY = beamSpan / 2 + 0.6

    // 立柱（门架模式绘制双立柱，悬臂模式绘制外侧单立柱）
    entities.push(
      viewer.entities.add({
        id: `${idPrefix}${facility.id}:post`,
        name: facility.name,
        position: world(0, leftPoleY, 3.8),
        orientation: orientation(Cartesian3.UNIT_Z, 0),
        cylinder: { length: 7.4, topRadius: 0.095, bottomRadius: 0.095, material: Color.SILVER },
      }),
    )
    if (facility.mountType === 'gantry') {
      entities.push(
        viewer.entities.add({
          id: `${idPrefix}${facility.id}:post2`,
          name: facility.name,
          position: world(0, rightPoleY, 3.8),
          orientation: orientation(Cartesian3.UNIT_Z, 0),
          cylinder: { length: 7.4, topRadius: 0.095, bottomRadius: 0.095, material: Color.SILVER },
        }),
      )
    }

    // 横梁
    entities.push(
      viewer.entities.add({
        id: `${idPrefix}${facility.id}:beam`,
        name: facility.name,
        position: world(0, 0, 6.95),
        orientation: orientation(Cartesian3.UNIT_X, Math.PI / 2),
        cylinder: {
          length: beamSpan + 1.2,
          topRadius: 0.075,
          bottomRadius: 0.075,
          material: Color.SILVER,
        },
      }),
    )

    // 圆形交通标志盘阵列（支持任意数量标志）
    const count = facility.signs.length
    const spacing = 1.65
    facility.signs.forEach((badge, idx) => {
      const y = (idx - (count - 1) / 2) * spacing
      const badgeId = `${idPrefix}${facility.id}:badge:${badge.id}`

      // 金属圆形背板
      entities.push(
        viewer.entities.add({
          id: `${badgeId}:back`,
          name: `${facility.name}-${badge.label}`,
          position: world(-0.15, y, 6.95),
          orientation: orientation(Cartesian3.UNIT_Y, Math.PI / 2),
          cylinder: { length: 0.08, topRadius: 0.65, bottomRadius: 0.65, material: Color.SILVER },
        }),
      )

      const textureUrl =
        badge.preset === 'custom_image' && badge.imageDataUrl
          ? badge.imageDataUrl
          : renderTrafficSignBadgeCanvas(badge)
      const material = new Material({
        fabric: {
          type: 'StudioTrafficSignDisc',
          uniforms: { image: textureUrl, level: 1 },
          source: `czm_material czm_getMaterial(czm_materialInput materialInput) {
            if (distance(materialInput.st, vec2(0.5)) > 0.5) discard;
            czm_material m = czm_getDefaultMaterial(materialInput);
            vec4 tex = texture(image, materialInput.st);
            vec3 c = mix(vec3(1.0), tex.rgb, tex.a);
            m.diffuse = c * 0.65 * level;
            m.emission = c * 0.35 * level;
            return m;
          }`,
        },
        translucent: false,
      })

      const positions = [
        [y + 0.65, 6.3],
        [y - 0.65, 6.3],
        [y - 0.65, 7.6],
        [y + 0.65, 7.6],
      ].flatMap(([lateral, z]) => {
        const p = world(-0.205, lateral!, z!)
        return [p.x, p.y, p.z]
      })

      const attributes = new GeometryAttributes()
      attributes.position = new GeometryAttribute({
        componentDatatype: ComponentDatatype.DOUBLE,
        componentsPerAttribute: 3,
        values: new Float64Array(positions),
      })
      attributes.st = new GeometryAttribute({
        componentDatatype: ComponentDatatype.FLOAT,
        componentsPerAttribute: 2,
        values: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]),
      })

      const geometry = GeometryPipeline.computeNormal(
        new Geometry({
          attributes,
          indices: new Uint16Array([0, 1, 2, 0, 2, 3]),
          primitiveType: PrimitiveType.TRIANGLES,
          boundingSphere: BoundingSphere.fromVertices(positions),
        }),
      )

      const primitive = viewer.scene.primitives.add(
        new Primitive({
          asynchronous: false,
          compressVertices: false,
          geometryInstances: new GeometryInstance({ id: badgeId, geometry }),
          appearance: new MaterialAppearance({
            material,
            materialSupport: MaterialAppearance.MaterialSupport.TEXTURED,
            faceForward: true,
            closed: false,
          }),
        }),
      )
      primitives.push(primitive)
    })
  }

  return {
    dispose() {
      if (viewer.isDestroyed()) return
      for (const entity of entities) viewer.entities.remove(entity)
      for (const primitive of primitives) viewer.scene.primitives.remove(primitive)
    },
  }
}
