// @env browser
/**
 * 新路由隧道洞内细部、横洞拱体、联络通道与多停车带标线渲染模块
 * （基于原版 src/engines/tunnelDetails.ts 独立复制并扩展）
 *
 * 相比原版的扩展：
 * - 支持同洞筒内【任意多个】紧急停车带各自生成入口虚线、停车带边线、加宽检修道及可点击标识牌；
 * - 支持人行横洞、车行横洞与联络通道（洞口外/洞内）均响应 X/Y/Z 三轴自由拖拽移动；
 * - 横洞地面使用与主隧道一致的 PBR 沥青材质（asphalt-diff / asphalt-arm）并与主路面齐平衔接。
 */
import {
  BoundingSphere,
  BoxGeometry,
  Cartesian2,
  Cartesian3,
  Color,
  ColorGeometryInstanceAttribute,
  ColorMaterialProperty,
  ComponentDatatype,
  CornerType,
  DistanceDisplayCondition,
  Geometry,
  GeometryAttribute,
  GeometryAttributes,
  GeometryInstance,
  GeometryPipeline,
  Material,
  MaterialAppearance,
  Matrix3,
  Matrix4,
  PerInstanceColorAppearance,
  Primitive,
  PrimitiveType,
  VerticalOrigin,
} from 'cesium'
import type { Entity, Viewer } from 'cesium'
import type { TunnelSurvey } from '../../types/tunnel'
import portalAccessDefaults from '../../config/portalAccess.json'
import { boreIndices, lanePositions, surveyFrameAt, surveyGradeAt } from '../../engines/projectSurvey'
import { isRoadMarking, roadArrow, roadPaint } from '../../engines/roadMarkings'
import { PORTAL_EXTENSION, tunnelPoint } from '../../engines/tunnelDetails'
import { illuminationAt, initialSystems, type SystemsState } from '../../engines/tunnelSystemsState'
import type { TunnelSceneDocument } from '../schema/tunnelSchema'
import { resolveApproachLengths } from '../geometry/alignmentMath'
import {
  studioBoreInnerSide,
  studioLayByWidthAt,
  studioLayoutLayBys,
  studioLayoutPassages,
  studioProjectStations,
} from './studioFacilityLayout'

function subtractIntervals(start: number, end: number, cutouts: Array<[number, number]>): Array<[number, number]> {
  let segments: Array<[number, number]> = [[start, end]]
  for (const [cutA, cutB] of cutouts) {
    const next: Array<[number, number]> = []
    for (const [s, e] of segments) {
      if (cutB <= s || cutA >= e) {
        next.push([s, e])
      } else {
        if (cutA > s) next.push([s, cutA])
        if (cutB < e) next.push([cutB, e])
      }
    }
    segments = next
  }
  return segments
}

export interface StudioTunnelDetailsOptions {
  /** 非活跃上下文隧道传入前缀（如 `ctx-tunnel-2:`），避免与主隧道实体 ID 冲突 */
  idPrefix?: string
  /** 上下文隧道可跳过内部停车带/横洞悬浮文字标签，避免全群俯视画面杂乱 */
  skipFacilityLabels?: boolean
}

export function addStudioTunnelDetails(
  viewer: Viewer,
  survey: TunnelSurvey,
  doc: TunnelSceneDocument,
  options: StudioTunnelDetailsOptions = {},
) {
  const idPrefix = options.idPrefix ?? ''
  const skipFacilityLabels = options.skipFacilityLabels ?? false
  const boxes: GeometryInstance[] = []
  const surfaces: { id: string; station: number; tube: number; color: Color }[] = []
  const trays: Entity[] = []
  const createdEntities: Entity[] = []
  const createdPrimitives: Primitive[] = []
  const crossWalls: { entity: Entity; station: number }[] = []
  const crossFloors: { material: Material; station: number }[] = []
  const passages = studioLayoutPassages(doc, survey)
  const trackEntity = (entity: Entity): Entity => {
    createdEntities.push(entity)
    return entity
  }

  /** 创建与主隧道地面完全一致的 PBR 沥青路面贴片（4m UV 重复，齐平衔接，支持点击选中） */
  function addAsphaltPatch(
    id: string,
    center: Cartesian3,
    alongAxis: Cartesian3,
    acrossAxis: Cartesian3,
    alongLength: number,
    acrossLength: number,
    station: number,
  ): void {
    const halfAlong = Cartesian3.multiplyByScalar(alongAxis, alongLength / 2, new Cartesian3())
    const halfAcross = Cartesian3.multiplyByScalar(acrossAxis, acrossLength / 2, new Cartesian3())
    const edgeA = Cartesian3.subtract(center, halfAcross, new Cartesian3())
    const edgeB = Cartesian3.add(center, halfAcross, new Cartesian3())
    const p0 = Cartesian3.subtract(edgeA, halfAlong, new Cartesian3())
    const p1 = Cartesian3.add(edgeA, halfAlong, new Cartesian3())
    const p2 = Cartesian3.add(edgeB, halfAlong, new Cartesian3())
    const p3 = Cartesian3.subtract(edgeB, halfAlong, new Cartesian3())

    const positions = [p0, p1, p2, p3].flatMap(p => [p.x, p.y, p.z])
    const attrs = new GeometryAttributes()
    attrs.position = new GeometryAttribute({
      componentDatatype: ComponentDatatype.DOUBLE,
      componentsPerAttribute: 3,
      values: new Float64Array(positions),
    })
    attrs.st = new GeometryAttribute({
      componentDatatype: ComponentDatatype.FLOAT,
      componentsPerAttribute: 2,
      values: new Float32Array([0, 0, alongLength / 4, 0, alongLength / 4, acrossLength / 4, 0, acrossLength / 4]),
    })
    const geometry = GeometryPipeline.computeNormal(
      new Geometry({
        attributes: attrs,
        indices: new Uint16Array([0, 1, 2, 0, 2, 3]),
        primitiveType: PrimitiveType.TRIANGLES,
        boundingSphere: BoundingSphere.fromVertices(positions),
      }),
    )
    const material = new Material({
      fabric: {
        type: 'StudioCrossPassageAsphalt',
        uniforms: {
          u_image: `${import.meta.env.BASE_URL}textures/asphalt-diff.jpg`,
          u_arm: `${import.meta.env.BASE_URL}textures/asphalt-arm.jpg`,
          u_light: 0.8,
        },
        source: `czm_material czm_getMaterial(czm_materialInput materialInput) {
          czm_material m = czm_getDefaultMaterial(materialInput);
          vec2 uv = fract(materialInput.st);
          vec3 diff = texture(u_image, uv).rgb;
          vec3 arm = texture(u_arm, uv).rgb;
          m.diffuse = diff * mix(0.82, 1.0, arm.r) * u_light;
          m.specular = (1.0 - arm.g) * 0.09 * u_light;
          m.shininess = mix(8.0, 32.0, 1.0 - arm.g);
          m.alpha = 1.0;
          return m;
        }`,
      },
      translucent: false,
    })
    const floorPrim = viewer.scene.primitives.add(
      new Primitive({
        asynchronous: false,
        compressVertices: false,
        geometryInstances: new GeometryInstance({ id: `${idPrefix}${id}`, geometry }),
        appearance: new MaterialAppearance({
          material,
          materialSupport: MaterialAppearance.MaterialSupport.TEXTURED,
          faceForward: true,
          closed: false,
        }),
      }),
    )
    createdPrimitives.push(floorPrim)
    crossFloors.push({ material, station })
  }

  function addBox(
    id: string,
    tube: number,
    station: number,
    y: number,
    z: number,
    xSize: number,
    ySize: number,
    zSize: number,
    color: string,
  ): void {
    const fullId = `${idPrefix}${id}`
    surfaces.push({ id: fullId, station, tube, color: Color.fromCssColorString(color) })
    boxes.push(
      new GeometryInstance({
        id: fullId,
        geometry: BoxGeometry.fromDimensions({
          dimensions: new Cartesian3(xSize, ySize, zSize),
          vertexFormat: PerInstanceColorAppearance.VERTEX_FORMAT,
        }),
        modelMatrix: Matrix4.multiply(
          surveyFrameAt(survey, station, tunnelPoint(survey, tube, station, y, z)),
          Matrix4.fromRotationTranslation(Matrix3.fromRotationY(-Math.atan(surveyGradeAt(survey, station) / 100))),
          new Matrix4(),
        ),
        attributes: { color: ColorGeometryInstanceAttribute.fromColor(Color.fromCssColorString(color)) },
      }),
    )
  }

  function addStrip(
    id: string,
    tube: number,
    side: -1 | 1,
    start: number,
    end: number,
    y: number,
    z: number,
    width: number,
    height: number,
    color: string,
  ): void {
    const fullId = `${idPrefix}${id}`
    const geometry = BoxGeometry.createGeometry(
      BoxGeometry.fromDimensions({
        dimensions: new Cartesian3(end - start, width, height),
        vertexFormat: PerInstanceColorAppearance.VERTEX_FORMAT,
      }),
    )!
    const positions = geometry.attributes.position!.values
    for (let i = 0; i < positions.length; i += 3) {
      const station = positions[i]! < 0 ? start : end
      const widening = studioLayByWidthAt(station, doc, survey, tube, side)
      const point = tunnelPoint(survey, tube, station, side * (y + widening) + positions[i + 1]!, z + positions[i + 2]!)
      positions[i] = point.x
      positions[i + 1] = point.y
      positions[i + 2] = point.z
    }
    geometry.boundingSphere = BoundingSphere.fromVertices(positions)
    GeometryPipeline.computeNormal(geometry)
    surfaces.push({ id: fullId, station: (start + end) / 2, tube, color: Color.fromCssColorString(color) })
    boxes.push(
      new GeometryInstance({
        id: fullId,
        geometry,
        attributes: { color: ColorGeometryInstanceAttribute.fromColor(Color.fromCssColorString(color)) },
      }),
    )
  }

  const { start: startApproach, end: endApproach } = resolveApproachLengths(doc.tunnel)

  for (const tube of boreIndices(survey)) {
    const innerSide: -1 | 1 = studioBoreInnerSide(survey, tube)
    const outerSide: -1 | 1 = innerSide === 1 ? -1 : 1
    const bays = studioLayoutLayBys(doc, survey, tube)

    // 1. 车道方向箭头
    for (let station = -startApproach + 35; station < survey.length + endApproach - 10; station += 80) {
      for (const laneInfo of lanePositions(survey, tube)) {
        const lane = laneInfo.lateral
        const id = `${idPrefix}direction-arrow-${tube}-${lane}-${station}`
        const positions = roadArrow(laneInfo.direction === 1 ? 0 : 1).flatMap(([along, lateral]) => {
          const point = tunnelPoint(survey, tube, station + along!, lane + lateral!, 0.26)
          return [point.x, point.y, point.z]
        })
        const attributes = new GeometryAttributes()
        attributes.position = new GeometryAttribute({
          componentDatatype: ComponentDatatype.DOUBLE,
          componentsPerAttribute: 3,
          values: new Float64Array(positions),
        })
        const geometry = GeometryPipeline.computeNormal(
          new Geometry({
            attributes,
            indices: new Uint16Array([0, 1, 2, 0, 2, 3, 4, 5, 6]),
            primitiveType: PrimitiveType.TRIANGLES,
            boundingSphere: BoundingSphere.fromVertices(positions),
          }),
        )
        const color = Color.fromCssColorString(roadPaint)
        surfaces.push({ id, station, tube, color })
        boxes.push(
          new GeometryInstance({
            id,
            geometry,
            attributes: { color: ColorGeometryInstanceAttribute.fromColor(color) },
          }),
        )
      }
    }

    // 2. 车道分界线：隧道内（含洞口段）按规范禁止变道超车，统一绘连续白色实线；洞外引道绘标准虚线
    const laneCount = survey.project?.bores[tube]?.lanes.length ?? 2
    const tunnelSolidStart = -PORTAL_EXTENSION
    const tunnelSolidEnd = survey.length + PORTAL_EXTENSION
    const solidStep = survey.isCurved ? 4 : 12
    for (let i = 1; i < laneCount; i++) {
      const laneY = -4.3 + (i * 8.6) / laneCount
      // 起点洞外引道虚线
      for (let s = -startApproach; s + 4 <= tunnelSolidStart; s += 12) {
        addBox(`lane-${tube}-pre-${s}-${i}`, tube, s + 2, laneY, 0.235, 4, 0.15, 0.025, roadPaint)
      }
      // 洞内全段连续实线（禁止超车变更车道；弯道小步长微重叠无缝衔接）
      for (let s = tunnelSolidStart; s < tunnelSolidEnd; s += solidStep) {
        const extent = Math.min(solidStep, tunnelSolidEnd - s)
        addBox(
          `lane-${tube}-solid-${s}-${i}`,
          tube,
          s + extent / 2,
          laneY,
          0.235,
          extent + 0.04,
          0.15,
          0.025,
          roadPaint,
        )
      }
      // 终点洞外引道虚线
      for (let s = tunnelSolidEnd + 4; s < survey.length + endApproach; s += 12) {
        const dashLen = Math.min(4, survey.length + endApproach - s)
        if (dashLen >= 1) {
          addBox(`lane-${tube}-post-${s}-${i}`, tube, s + dashLen / 2, laneY, 0.235, dashLen, 0.15, 0.025, roadPaint)
        }
      }
    }

    // 3. 两侧边缘实线、多停车带虚线/外边线、检修道与电缆托架
    for (const side of [-1, 1] as const) {
      const sideBays = bays.filter(bay => (bay.sideSign === 1 ? outerSide : innerSide) === side)
      const access = survey.project?.portalAccess
      const accessEnabled = access ? access.enabled : false
      const accessStart = access?.start ?? portalAccessDefaults.start
      const accessEnd = access?.end ?? portalAccessDefaults.end

      const baseIntervals: Array<[number, number]> =
        side === innerSide && accessEnabled
          ? [
              [-startApproach, -PORTAL_EXTENSION + accessStart],
              [-PORTAL_EXTENSION + accessEnd, survey.length + PORTAL_EXTENSION - accessEnd],
              [survey.length + PORTAL_EXTENSION - accessStart, survey.length + endApproach],
            ]
          : [[-startApproach, survey.length + endApproach]]

      const cutouts: Array<[number, number]> = sideBays.map(b => [b.start, b.end])
      const edgeStep = survey.isCurved ? 4 : 12
      for (const [baseA, baseB] of baseIntervals) {
        for (const [a, b] of subtractIntervals(baseA, baseB, cutouts)) {
          for (let s = a; s < b; s += edgeStep) {
            const extent = Math.min(edgeStep, b - s)
            addBox(`edge-${tube}-${side}-${s}`, tube, s + extent / 2, side * 4.35, 0.25, extent + 0.04, 0.14, 0.025, roadPaint)
          }
        }
      }

      for (const bay of sideBays) {
        for (let s = bay.start; s < bay.end; s += 6) {
          addBox(`bay-dash-${bay.id}-${s}`, tube, s + 1.5, side * 4.35, 0.245, 3, 0.14, 0.025, roadPaint)
        }
        const outerLineY = 4.35 + bay.width - 0.1
        for (let s = bay.flatStart + 2; s < bay.flatEnd; s += 4) {
          addBox(`bay-edge-${bay.id}-${s}`, tube, s, side * outerLineY, 0.245, 3.8, 0.14, 0.025, roadPaint)
        }
        if (!skipFacilityLabels) {
          trackEntity(
            viewer.entities.add({
              id: `${idPrefix}studio-facility:${bay.id}:label`,
              name: bay.name,
              position: tunnelPoint(survey, tube, bay.center, side * (4.6 + bay.width * 0.55), 3.6),
              label: {
                text: `P ${bay.name}`,
                font: '13px sans-serif',
                fillColor: Color.WHITE,
                showBackground: true,
                backgroundColor: Color.fromCssColorString('#0d63c4'),
                backgroundPadding: new Cartesian2(8, 5),
                verticalOrigin: VerticalOrigin.BOTTOM,
                pixelOffset: new Cartesian2(0, -8),
                eyeOffset: new Cartesian3(0, 0, -0.6),
                distanceDisplayCondition: new DistanceDisplayCondition(0, 140),
              },
            }),
          )
        }
      }

      const stations = studioProjectStations(doc, survey, tube)
      for (let i = 1; i < stations.length; i++) {
        const start = stations[i - 1]!
        const end = stations[i]!
        const mid = (start + end) / 2
        const opening = side === innerSide && passages.some(p => Math.abs(mid - p.station) < p.halfWidth)
        if (!opening) {
          addStrip(`walkway-${tube}-${side}-${start}`, tube, side, start, end, 5, 0.36, 0.9, 0.32, '#a7aaa0')
          addStrip(`curb-cap-${tube}-${side}-${start}`, tube, side, start, end, 4.57, 0.5, 0.16, 0.055, '#d0d0bc')
        }
      }

      for (const [y, z, w, h] of [
        [4.9, 3.88, 0.045, 0.13],
        [5.15, 3.88, 0.045, 0.13],
        [5.03, 3.82, 0.3, 0.045],
      ]) {
        const path = stations.map(station => {
          const width = studioLayByWidthAt(station, doc, survey, tube, side)
          const vehicle = passages.find(p => p.vehicle && Math.abs(station - p.station) < p.halfWidth + 3)
          const lift =
            side === innerSide && vehicle
              ? Math.max(0, Math.min(1, (vehicle.halfWidth + 3 - Math.abs(station - vehicle.station)) / 3))
              : 0
          return tunnelPoint(survey, tube, station, side * (y! + width - lift * 0.6), z! + lift * 1.5)
        })
        trays.push(
          trackEntity(
            viewer.entities.add({
              polylineVolume: {
                positions: path,
                cornerType: CornerType.MITERED,
                shape: [
                  new Cartesian2(-w! / 2, -h! / 2),
                  new Cartesian2(w! / 2, -h! / 2),
                  new Cartesian2(w! / 2, h! / 2),
                  new Cartesian2(-w! / 2, h! / 2),
                ],
                material: Color.fromCssColorString('#63736b'),
              },
            }),
          ),
        )
      }

      // 3.5 洞外自由引道镀锌波形梁金属护栏（严格沿道路中线与弯道切线贴合，自动避让洞外联络通道）
      const outsideCutouts: Array<[number, number]> = []
      if (side === innerSide) {
        if (accessEnabled) {
          outsideCutouts.push(
            [-PORTAL_EXTENSION + accessStart - 1, -PORTAL_EXTENSION + accessEnd + 1],
            [survey.length + PORTAL_EXTENSION - accessEnd - 1, survey.length + PORTAL_EXTENSION - accessStart + 1],
          )
        }
        for (const cp of doc.facilities) {
          if (!cp.visible || cp.type !== 'connecting_passage' || cp.placement !== 'portal_outside') continue
          const centerS =
            cp.portalEnd === 'start'
              ? -PORTAL_EXTENSION - cp.station
              : survey.length + PORTAL_EXTENSION + cp.station
          outsideCutouts.push([centerS - cp.length / 2 - 1.5, centerS + cp.length / 2 + 1.5])
        }
      }

      const approachSpans: Array<[number, number]> = []
      if (startApproach > PORTAL_EXTENSION + 6) {
        approachSpans.push([-startApproach + 1, -PORTAL_EXTENSION - 2.4])
      }
      if (endApproach > PORTAL_EXTENSION + 6) {
        approachSpans.push([survey.length + PORTAL_EXTENSION + 2.4, survey.length + endApproach - 1])
      }

      const guardrailY = side * 5.12
      const postY = side * 5.26
      const reflectorColor = side === outerSide ? '#f5b82e' : '#f1f5f9'

      for (const [spanA, spanB] of approachSpans) {
        for (const [segA, segB] of subtractIntervals(spanA, spanB, outsideCutouts)) {
          if (segB - segA < 2) continue
          // 镀锌双波护栏板（上波 + 凹槽阴影 + 下波，4m 分段紧密贴合弯道）
          for (let s = segA; s < segB; s += 4) {
            const segLen = Math.min(4, segB - s)
            const midS = s + segLen * 0.5
            addBox(`guard-top-${tube}-${side}-${s}`, tube, midS, guardrailY, 0.88, segLen + 0.04, 0.08, 0.11, '#c3ccd4')
            addBox(`guard-mid-${tube}-${side}-${s}`, tube, midS, guardrailY + side * 0.02, 0.77, segLen + 0.04, 0.06, 0.09, '#8b959e')
            addBox(`guard-bot-${tube}-${side}-${s}`, tube, midS, guardrailY, 0.66, segLen + 0.04, 0.08, 0.11, '#b6c0c9')
          }
          // 镀锌工字钢立柱（每 4m 一根）+ 顶部反光轮廓标（每 8m 一处）
          let postIndex = 0
          for (let s = segA + 0.5; s <= segB - 0.3; s += 4) {
            addBox(`guard-post-${tube}-${side}-${s}`, tube, s, postY, 0.54, 0.12, 0.14, 0.78, '#7d8893')
            addBox(`guard-blk-${tube}-${side}-${s}`, tube, s, side * 5.19, 0.77, 0.14, 0.14, 0.24, '#9aa5af')
            if (postIndex % 2 === 0) {
              addBox(`guard-ref-${tube}-${side}-${s}`, tube, s, postY, 0.99, 0.09, 0.09, 0.11, reflectorColor)
            }
            postIndex++
          }
        }
      }
    }
  }

  // 4. 洞内横向贯通通道（人行横洞、车行横洞、洞内联络通道统一管线：主墙开孔 + 拱形壳体 + PBR 沥青地面）
  if (boreIndices(survey).includes(0) && survey.tubes.length >= 2) {
    passages.forEach(passage => {
      const { id, station, length, halfWidth: w, height: h, archRise, kind, name, lateralOffset, heightOffset } = passage
      const c0 = tunnelPoint(survey, 0, station, lateralOffset, 0.2 + heightOffset)
      const c1 = tunnelPoint(survey, 1, station, lateralOffset, 0.2 + heightOffset)
      const boreDistance = Cartesian3.distance(c0, c1)
      const defaultClearSpan = Math.max(2, boreDistance - 11.2)
      const actualLength = Math.max(1, length ?? defaultClearSpan)
      const mid = Cartesian3.midpoint(c0, c1, new Cartesian3())
      const axis = Cartesian3.normalize(Cartesian3.subtract(c1, c0, new Cartesian3()), new Cartesian3())
      const halfVec = Cartesian3.multiplyByScalar(axis, actualLength / 2, new Cartesian3())
      const a = Cartesian3.subtract(mid, halfVec, new Cartesian3())
      const b = Cartesian3.add(mid, halfVec, new Cartesian3())

      const shape = [new Cartesian2(-w - 0.3, 0.2), new Cartesian2(-w - 0.3, h)]
      for (let i = 0; i <= 40; i++) {
        const angle = Math.PI - (i * Math.PI) / 40
        shape.push(new Cartesian2((w + 0.3) * Math.cos(angle), h + (archRise + 0.3) * Math.sin(angle)))
      }
      shape.push(new Cartesian2(w + 0.3, 0.2), new Cartesian2(w, 0.2), new Cartesian2(w, h))
      for (let i = 0; i <= 40; i++) {
        const angle = (i * Math.PI) / 40
        shape.push(new Cartesian2(w * Math.cos(angle), h + archRise * Math.sin(angle)))
      }
      shape.push(new Cartesian2(-w, 0.2))

      const entity = trackEntity(
        viewer.entities.add({
          id: `${idPrefix}studio-facility:${id}:body`,
          name,
          polylineVolume: {
            positions: [a, b],
            cornerType: CornerType.MITERED,
            shape,
            material: Color.fromCssColorString('#647180'),
          },
        }),
      )
      crossWalls.push({ entity, station })

      // 通道沥青地面：与主隧道地面（z = 0.2）齐平（0.21 防闪烁），使用同一套 asphalt PBR 贴图与 4m UV
      const along = Cartesian3.normalize(
        Cartesian3.subtract(
          tunnelPoint(survey, 0, station + 1, lateralOffset, 0.21 + heightOffset),
          tunnelPoint(survey, 0, station, lateralOffset, 0.21 + heightOffset),
          new Cartesian3(),
        ),
        new Cartesian3(),
      )
      const floorMid = Cartesian3.midpoint(
        tunnelPoint(survey, 0, station, lateralOffset, 0.21 + heightOffset),
        tunnelPoint(survey, 1, station, lateralOffset, 0.21 + heightOffset),
        new Cartesian3(),
      )
      addAsphaltPatch(`studio-facility:${id}:floor`, floorMid, along, axis, 2 * w, actualLength, station)

      const labelText = kind === 'connecting' ? name : `${name} · ${kind === 'vehicle' ? '车行' : '人行'}`
      const labelColor = kind === 'connecting' ? '#1f5f9e' : kind === 'vehicle' ? '#b86d10' : '#08764f'

      // 将文字标牌置于横洞拱顶与防火卷帘门卷轴箱正上方，避免穿插门体与衬砌模型
      const minSignZ = kind === 'vehicle' ? 5.85 : 3.55
      const signZ = Math.max(h + archRise + 0.45, minSignZ) + heightOffset
      const signLateralAbs = kind === 'vehicle' ? 4.35 : 4.65
      if (!skipFacilityLabels) {
        for (const tube of boreIndices(survey)) {
          const signSide = studioBoreInnerSide(survey, tube)
          trackEntity(
            viewer.entities.add({
              id: `${idPrefix}studio-facility:${id}:sign:${tube}`,
              name,
              position: tunnelPoint(survey, tube, station, signSide * signLateralAbs + lateralOffset, signZ),
              label: {
                text: labelText,
                font: '13px sans-serif',
                fillColor: Color.WHITE,
                showBackground: true,
                backgroundColor: Color.fromCssColorString(labelColor),
                backgroundPadding: new Cartesian2(8, 5),
                verticalOrigin: VerticalOrigin.BOTTOM,
                pixelOffset: new Cartesian2(0, -8),
                eyeOffset: new Cartesian3(0, 0, -0.6),
                distanceDisplayCondition: new DistanceDisplayCondition(0, 120),
              },
            }),
          )
        }
      }
    })

    // 5. 洞口外联络通道（露天 PBR 沥青路面 + 导流标线；洞内联络通道已由上方统一贯通通道管线渲染）
    for (const cp of doc.facilities) {
      if (!cp.visible || cp.type !== 'connecting_passage' || cp.placement !== 'portal_outside') continue
      const isStart = cp.portalEnd === 'start'
      const station = isStart
        ? -PORTAL_EXTENSION - cp.station
        : survey.length + PORTAL_EXTENSION + cp.station

      const latOffset = cp.lateralOffset ?? 0
      const hOffset = cp.heightOffset ?? 0
      const pt0 = tunnelPoint(survey, 0, station, latOffset, 0.21 + hOffset)
      const pt1 = tunnelPoint(survey, 1, station, latOffset, 0.21 + hOffset)
      const midPoint = Cartesian3.midpoint(pt0, pt1, new Cartesian3())
      const acrossAxis = Cartesian3.normalize(Cartesian3.subtract(pt1, pt0, new Cartesian3()), new Cartesian3())
      const alongAxis = Cartesian3.normalize(
        Cartesian3.subtract(
          tunnelPoint(survey, 0, station + 1, latOffset, 0.21 + hOffset),
          pt0,
          new Cartesian3(),
        ),
        new Cartesian3(),
      )

      addAsphaltPatch(`studio-facility:${cp.id}:road`, midPoint, alongAxis, acrossAxis, cp.length, cp.width, station)
      if (cp.showMarkings) {
        for (const side of [-1, 1] as const) {
          const lineStation = station + side * (cp.length / 2 - 0.5)
          const lp0 = tunnelPoint(survey, 0, lineStation, latOffset + 4.2, 0.32 + hOffset)
          const lp1 = tunnelPoint(survey, 1, lineStation, latOffset - 4.2, 0.32 + hOffset)
          trackEntity(
            viewer.entities.add({
              id: `${idPrefix}studio-facility:${cp.id}:line:${side}`,
              polyline: {
                positions: [lp0, lp1],
                width: 3,
                material: Color.fromCssColorString('#ffd147'),
              },
            }),
          )
        }
      }

      if (!skipFacilityLabels) {
        trackEntity(
          viewer.entities.add({
            id: `${idPrefix}studio-facility:${cp.id}:label`,
            name: cp.name,
            position: Cartesian3.midpoint(
              tunnelPoint(survey, 0, station, latOffset, 3.6 + hOffset),
              tunnelPoint(survey, 1, station, latOffset, 3.6 + hOffset),
              new Cartesian3(),
            ),
            label: {
              text: cp.name,
              font: '13px sans-serif',
              fillColor: Color.WHITE,
              showBackground: true,
              backgroundColor: Color.fromCssColorString('#1f5f9e'),
              backgroundPadding: new Cartesian2(8, 5),
              verticalOrigin: VerticalOrigin.BOTTOM,
              pixelOffset: new Cartesian2(0, -8),
              eyeOffset: new Cartesian3(0, 0, -0.6),
              distanceDisplayCondition: new DistanceDisplayCondition(0, 180),
            },
          }),
        )
      }
    }
  }

  const primitive = viewer.scene.primitives.add(
    new Primitive({
      geometryInstances: boxes,
      appearance: new PerInstanceColorAppearance({ flat: true, translucent: false, closed: true }),
      asynchronous: false,
    }),
  )
  createdPrimitives.push(primitive)

  let state = initialSystems
  function update(next: SystemsState): void {
    state = next
    if (!primitive.ready) return
    for (const surface of surfaces) {
      const { id, station, tube, color } = surface
      const rawId = idPrefix && id.startsWith(idPrefix) ? id.slice(idPrefix.length) : id
      if (isRoadMarking(rawId)) {
        primitive.getGeometryInstanceAttributes(id).color = ColorGeometryInstanceAttribute.toValue(Color.WHITE)
        continue
      }
      let brightness = illuminationAt(station, survey.length, state, tube)
      if (station < -60 || station > survey.length + 60) {
        brightness = state.environment === 'day' ? 1 : state.street ? 0.48 : 0.025
      }
      primitive.getGeometryInstanceAttributes(id).color = ColorGeometryInstanceAttribute.toValue(
        new Color(color.red * brightness, color.green * brightness, color.blue * brightness, 1),
      )
    }
    for (const { entity, station } of crossWalls) {
      const light = Math.max(0.04, illuminationAt(station, survey.length, state))
      if (entity.polylineVolume) {
        entity.polylineVolume.material = new ColorMaterialProperty(new Color(0.39 * light, 0.44 * light, 0.5 * light, 1))
      }
    }
    for (const { material, station } of crossFloors) {
      const isExterior = station < -60 || station > survey.length + 60
      material.uniforms.u_light = isExterior
        ? state.environment === 'day'
          ? 0.92
          : 0.35
        : Math.max(0.08, illuminationAt(station, survey.length, state))
    }
    const level = illuminationAt(survey.length / 2, survey.length, state)
    for (const tray of trays) {
      if (tray.polylineVolume) {
        tray.polylineVolume.material = new ColorMaterialProperty(new Color(0.39 * level, 0.45 * level, 0.42 * level, 1))
      }
    }
    viewer.scene.requestRender()
  }

  const remove = viewer.scene.postRender.addEventListener(() => {
    if (primitive.ready) {
      update(state)
      remove()
    }
  })

  return {
    dispose() {
      remove()
      if (!viewer.isDestroyed()) {
        for (const prim of createdPrimitives) {
          if (viewer.scene.primitives.contains(prim)) {
            viewer.scene.primitives.remove(prim)
          }
        }
        for (const ent of createdEntities) {
          viewer.entities.remove(ent)
        }
      }
    },
    setVisible(visible: boolean) {
      for (const prim of createdPrimitives) prim.show = visible
      for (const ent of createdEntities) ent.show = visible
      viewer.scene.requestRender()
    },
    setLighting: update,
    // 关闭隧道主墙体时保留横洞墙体独立可见，横洞显隐由自身设施开关独立控制
    setWallsVisible(_visible: boolean) {
      viewer.scene.requestRender()
    },
  }
}
