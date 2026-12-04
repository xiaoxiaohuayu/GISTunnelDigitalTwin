// @env browser
/**
 * 新路由洞口场地与拱形结构加载模块（方案 A：纯净拱形洞门 + Cesium 真实地形精确开挖 + 防碰撞程序化景观）
 *
 * 相比旧版 portalSite.ts 的改进：
 * - 移除固定尺寸的 `portal-terrain-editable.glb` 人工假山块、`portal-finishes.glb` 烘焙树石与矩形硬拼过渡环，
 *   彻底消除树木/石头长到路面、假山斜切堵住洞口以及人工山体与真实卫星地形的直线割裂；
 * - 洞口保留高保真 `portal-structures.glb` 拱形混凝土门头（支持单洞/双洞及 3+ 洞扩展）与自定义门头题字；
 * - 洞口开挖裁切多边形严格按当前洞筒实际宽度计算，两侧安全区由 `studioPortalLandscape.ts` 程序化点缀松树与山石。
 */
import {
  Axis,
  Cartesian2,
  Cartesian3,
  ConstantProperty,
  CustomShader,
  ImageMaterialProperty,
  Matrix3,
  Matrix4,
  Model,
  Plane,
  Quaternion,
  UniformType,
} from 'cesium'
import type { Viewer } from 'cesium'
import type { TunnelSurvey } from '../../types/tunnel'
import { mouthName } from '../../engines/projectConfig'
import { surveyFrameAt, surveyGradeAt } from '../../engines/projectSurvey'
import { modelAssetUrl } from '../../engines/modelAssets'
import { PORTAL_EXTENSION, tunnelPoint } from '../../engines/tunnelDetails'
import type { SystemsState } from '../../engines/tunnelSystemsState'
import {
  studioPortalAlong,
  studioPortalGeometryUrl,
  studioPortalNameLateral,
} from './studioPortalGeometry'
import { addStudioPortalLandscape } from './studioPortalLandscape'
import { addStudioPortalExcavation } from './studioPortalExcavation'

export interface StudioPortalSiteOptions {
  /** 自定义点击拾取 ID（供隧道群上下文隧道点击洞门切换目标） */
  pickId?: string
  /** 该洞口接隧道群连接段时隐藏烘焙的洞外联络通道 */
  hideCrossover?: boolean
  /** 上下文隧道可跳过洞口周边景观树石以提升全群渲染性能 */
  skipLandscape?: boolean
}

export async function addStudioPortalSite(
  viewer: Viewer,
  survey: TunnelSurvey,
  end: 0 | 1 = 0,
  options: StudioPortalSiteOptions = {},
) {
  const portalStation = end === 0 ? -PORTAL_EXTENSION : survey.length + PORTAL_EXTENSION
  const origin = survey.actualPointAt
    ? survey.actualPointAt(0, portalStation, survey.project!.bores[0]!.offset, 0)
    : tunnelPoint(survey, 0, portalStation, 12)

  const localGrade = surveyGradeAt(survey, portalStation)
  const rotation = Matrix3.multiply(
    Matrix3.fromRotationY(-Math.atan(localGrade / 100)),
    Matrix3.fromRotationZ(end * Math.PI),
    new Matrix3(),
  )
  const frame = Matrix4.multiply(
    surveyFrameAt(survey, portalStation, origin),
    Matrix4.fromRotationTranslation(rotation),
    new Matrix4(),
  )
  const world = (p: Cartesian3) => Matrix4.multiplyByPoint(frame, p, new Cartesian3())

  const primaryProject =
    survey.project && survey.project.bores.length > 2
      ? { ...survey.project, bores: survey.project.bores.slice(0, 2) }
      : survey.project

  const extraBores =
    survey.project && survey.project.bores.length > 2
      ? survey.project.bores.slice(2).map((bore, idx) => ({
          tube: idx + 2,
          project: { ...survey.project!, bores: [bore] },
        }))
      : []

  const [structuresUrl, extraUrls] = await Promise.all([
    studioPortalGeometryUrl(modelAssetUrl('portal-structures'), primaryProject, end, {
      hideCrossover: options.hideCrossover,
    }),
    Promise.all(
      extraBores.map(({ project }) =>
        studioPortalGeometryUrl(modelAssetUrl('portal-structures'), project, end, {
          hideCrossover: options.hideCrossover,
        }),
      ),
    ),
  ])

  const [structures, extraModels] = await Promise.all([
    Model.fromGltfAsync({
      url: structuresUrl,
      modelMatrix: frame,
      upAxis: Axis.Y,
      forwardAxis: Axis.X,
      id: options.pickId ?? `portal-structures:${end}`,
      enableVerticalExaggeration: false,
      allowPicking: true,
    }),
    Promise.all(
      extraUrls.map((url, idx) =>
        Model.fromGltfAsync({
          url,
          modelMatrix: frame,
          upAxis: Axis.Y,
          forwardAxis: Axis.X,
          id: options.pickId ?? `portal-structures:${end}:extra-${extraBores[idx]!.tube}`,
          enableVerticalExaggeration: false,
          allowPicking: true,
        }),
      ),
    ),
  ])

  const daylight = Array.from({ length: 9 }, (_, index) =>
    index === 0 ? new Cartesian3(0.8, 0.84, 0.9) : new Cartesian3(),
  )
  structures.imageBasedLighting.sphericalHarmonicCoefficients = daylight

  const lighting = new CustomShader({
    uniforms: {
      u_street: { type: UniformType.FLOAT, value: 0 },
      u_day: { type: UniformType.FLOAT, value: 1 },
      u_hideZ0: { type: UniformType.FLOAT, value: 999 },
      u_hideZ1: { type: UniformType.FLOAT, value: 999 },
      u_nameLeft: { type: UniformType.FLOAT, value: survey.project ? studioPortalAlong(survey.project, end, -12) : 0 },
      u_nameRight: { type: UniformType.FLOAT, value: survey.project ? studioPortalAlong(survey.project, end, 12) : 0 },
    },
    fragmentShaderText: `void fragmentMain(FragmentInput fsInput, inout czm_modelMaterial material) {
      material.diffuse *= mix(0.6, 1.0, u_day);
      vec3 vertex = fsInput.attributes.positionMC;
      bool fascia = vertex.y > 8.9 && vertex.y < 10.0 && (abs(vertex.x - u_nameLeft + 1.54) < 0.04 || abs(vertex.x - u_nameRight + 1.54) < 0.04);
      if (fascia && (abs(vertex.z - u_hideZ0) < 6.0 || abs(vertex.z - u_hideZ1) < 6.0)) discard;
      if (length(material.emissive) > 0.05 && material.emissive.g > material.emissive.r * 0.7) {
        material.diffuse = mix(vec3(0.055, 0.065, 0.075), vec3(1.0, 0.94, 0.78), u_street);
        material.roughness = 0.28;
        material.emissive = vec3(1.0, 0.86, 0.58) * u_street * 6.0;
      }
    }`,
  })
  structures.customShader = lighting
  viewer.scene.primitives.add(structures)

  // 第 3 条及以上扩展洞筒复用 portal-structures.glb 单洞洞门
  const extraShaders = extraModels.map(model => {
    model.imageBasedLighting.sphericalHarmonicCoefficients = daylight
    const shader = new CustomShader({
      uniforms: {
        u_day: { type: UniformType.FLOAT, value: 1 },
        u_street: { type: UniformType.FLOAT, value: 0 },
        u_hideZ0: { type: UniformType.FLOAT, value: 999 },
      },
      fragmentShaderText: `void fragmentMain(FragmentInput fsInput, inout czm_modelMaterial material) {
        material.diffuse *= mix(0.6, 1.0, u_day);
        vec3 vertex = fsInput.attributes.positionMC;
        bool fascia = vertex.y > 8.9 && vertex.y < 10.0 && abs(vertex.x + 1.54) < 0.04;
        if (fascia && abs(vertex.z - u_hideZ0) < 6.0) discard;
        if (length(material.emissive) > 0.05 && material.emissive.g > material.emissive.r * 0.7) {
          material.diffuse = mix(vec3(0.055, 0.065, 0.075), vec3(1.0, 0.94, 0.78), u_street);
          material.roughness = 0.28;
          material.emissive = vec3(1.0, 0.86, 0.58) * u_street * 6.0;
        }
      }`,
    })
    model.customShader = shader
    viewer.scene.primitives.add(model)
    return shader
  })

  // 道路外侧安全区真实冷杉树与山石景观（异步提取项目自有 GLB 模型，绝不落到道路或洞口内）
  const landscape = options.skipLandscape
    ? { setVisible: () => {}, dispose: () => {} }
    : await addStudioPortalLandscape(viewer, frame, survey, end)

  // 各洞口门头独立题字牌
  const nameMaterials = survey.tubes.map(() => new ImageMaterialProperty({ transparent: true }))
  const namePanels = survey.tubes.map((_, tube) => {
    const y = studioPortalNameLateral(survey.project, end, tube)
    const along = tube < 2 && survey.project ? studioPortalAlong(survey.project, end, (tube ^ end) === 0 ? -12 : 12) : 0
    return viewer.entities.add({
      show: false,
      position: world(new Cartesian3(-1.59 + along, y, 9.45)),
      orientation: Quaternion.fromRotationMatrix(Matrix4.getMatrix3(frame, new Matrix3())),
      plane: {
        plane: new Plane(new Cartesian3(-1, 0, 0), 0),
        dimensions: new Cartesian2(5, 0.85),
        material: nameMaterials[tube],
      },
    })
  })
  const namePanelVisible = survey.tubes.map(() => false)
  let siteVisible = true

  function paintName(name: string, textColor = '#e8eddf'): string {
    const canvas = document.createElement('canvas')
    canvas.width = 1024
    canvas.height = 174
    const ctx = canvas.getContext('2d')!
    ctx.clearRect(0, 0, 1024, 174)
    ctx.fillStyle = textColor || '#e8eddf'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    let size = 140
    do {
      ctx.font = `${size}px "PingFang SC","Microsoft YaHei",sans-serif`
      size -= 2
    } while (ctx.measureText(name).width > 980 && size > 24)
    ctx.fillText(name, 512, 87)
    return canvas.toDataURL()
  }

  function setNames(names: string[], textColor = '#e8eddf') {
    const hideZ = [999, 999]
    let slot = 0
    const customColor = textColor.toLowerCase() !== '#e8eddf'
    survey.tubes.forEach((_, tube) => {
      const name = (names[tube] ?? '青山隧道').trim() || '青山隧道'
      const custom = name !== '青山隧道' || customColor
      if (tube < 2) {
        if (custom && slot < 2) hideZ[slot++] = -studioPortalNameLateral(survey.project, end, tube)
      } else {
        extraShaders[tube - 2]?.setUniform(
          'u_hideZ0',
          custom ? -studioPortalNameLateral(survey.project, end, tube) : 999,
        )
      }
      if (custom) nameMaterials[tube]!.image = new ConstantProperty(paintName(name, textColor))
      namePanelVisible[tube] = custom
      namePanels[tube]!.show = siteVisible && custom
    })
    lighting.setUniform('u_hideZ0', hideZ[0])
    lighting.setUniform('u_hideZ1', hideZ[1])
    viewer.scene.requestRender()
  }

  setNames(
    survey.tubes.map((_, tube) => {
      const bore = survey.project?.bores[tube]
      return bore && survey.project ? mouthName(survey.project, bore.id, end) : '青山隧道'
    }),
  )

  // 按文档 2.2 A/B/C：洞口局部精准地形裁剪 + 岩土侧壁/洞顶仰坡/底板补壁 + 洞门加宽挡土翼墙盖缝
  const excavation = await addStudioPortalExcavation(viewer, survey, end, frame, {
    compactFront: options.hideCrossover,
  })
  const excavations = excavation.clippingPolygons
  let undergroundMode = false

  return {
    setNames,
    excavations,
    excavationBox: excavation.excavationBox,
    frame,
    structures,
    setVisible(visible: boolean) {
      siteVisible = visible
      structures.show = visible
      for (const m of extraModels) m.show = visible
      namePanels.forEach((panel, idx) => {
        panel.show = visible && Boolean(namePanelVisible[idx])
      })
      excavation.setVisible(visible && !undergroundMode)
      if (!visible) landscape.setVisible(false)
    },
    dispose() {
      excavation.dispose()
      landscape.dispose()
      if (!viewer.isDestroyed()) {
        if (viewer.scene.primitives.contains(structures)) viewer.scene.primitives.remove(structures)
        for (const m of extraModels) {
          if (viewer.scene.primitives.contains(m)) viewer.scene.primitives.remove(m)
        }
        for (const p of namePanels) {
          viewer.entities.remove(p)
        }
      }
      ;[structuresUrl, ...extraUrls].filter(u => u.startsWith('blob:')).forEach(u => URL.revokeObjectURL(u))
    },
    setLighting(state: SystemsState) {
      const skyLight = state.environment === 'night' ? 0.65 : state.environment === 'fog' ? 0.7 : 1
      for (const model of [structures, ...extraModels]) {
        model.imageBasedLighting.imageBasedLightingFactor = new Cartesian2(skyLight, skyLight)
      }
      lighting.setUniform('u_street', Number(state.street))
      lighting.setUniform('u_day', Number(state.environment === 'day'))
      for (const shader of extraShaders) {
        shader.setUniform('u_street', Number(state.street))
        shader.setUniform('u_day', Number(state.environment === 'day'))
      }
    },
    setUnderground(enabled: boolean) {
      undergroundMode = enabled
      landscape.setVisible(!enabled && siteVisible)
      excavation.setVisible(!enabled && siteVisible)
    },
  }
}
