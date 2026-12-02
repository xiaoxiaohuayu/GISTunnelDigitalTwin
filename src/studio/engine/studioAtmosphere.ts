// @env browser
/**
 * 实景环境氛围与天气系统（独立六态：晴天 / 黄昏 / 夜间 / 大雾 / 下雨 / 下雪）
 *
 * 设计原则：
 * - 六种模式完全独立配置，互不耦合：
 *   1. sunny  (晴天) ：高角度自然日光 + 通透大气；
 *   2. sunset (黄昏) ：低角度暖金落日光 + 晚霞大气偏移 + 轻量 HDR 暖色调色/太阳散射/暗角/去色带抖动；
 *   3. night  (夜间) ：冷蓝月光 + 压暗大气 + 自动点亮洞口路灯与隧道照明；
 *   4. fog    (大雾) ：阴天漫射光 + 洞口安全路灯 + 屏幕空间指数高度雾（低处浓高处淡、流动噪声、太阳散射、洞内平滑衰减）；
 *   5. rain   (下雨) ：阴雨冷灰漫射光 + 洞口安全路灯 + 多层视差斜向雨丝与雨雾（洞内自动遮罩不穿帮）；
 *   6. snow   (下雪) ：冷白冬日漫射光 + 洞口安全路灯 + 多层风摆飘雪与薄寒雾（洞内自动遮罩不穿帮）。
 * - 渲染架构：使用单个常驻 PostProcessStage（通过 u_mode 在 0..4 间无缝切换，0 为直通），
 *   切换六种天气时绝不频繁开关 Stage.enabled，避免触发 Cesium PostProcessStageCollection 递归重入与帧缓冲重建，
 *   同时在地下透视（translucent）与 CAD 网格（grid）模式下自动切回直通（u_mode = 0）。
 */
import {
  Cartesian3,
  Color,
  DirectionalLight,
  Matrix4,
  PostProcessStage,
  Transforms,
} from 'cesium'
import type { Viewer } from 'cesium'
import type { TunnelSurvey } from '../../types/tunnel'
import type { StudioEnvironmentMode } from './studioTunnelModel'

export type StudioAtmosphereMode = 'sunny' | 'sunset' | 'night' | 'fog' | 'rain' | 'snow'

export interface StudioAtmospherePresetMeta {
  readonly value: StudioAtmosphereMode
  readonly label: string
  readonly icon: 'sun' | 'sunset' | 'moon' | 'cloud-fog' | 'cloud-rain' | 'snowflake'
  readonly title: string
  /** 洞口/隧道照明系统映射：供 portalSite.setLighting 与桩号牌亮度判断使用 */
  readonly portalEnvironment: 'day' | 'night' | 'fog'
  readonly streetLightsOn: boolean
  readonly markersDaylight: boolean
  /** ENU 局部坐标系下的光照方向向量（从光源指向地面，Z 为负表示向下照射） */
  readonly sunDirectionEnu: readonly [number, number, number]
  readonly lightColor: readonly [number, number, number]
  readonly lightIntensity: number
  readonly sky: {
    readonly hueShift: number
    readonly saturationShift: number
    readonly brightnessShift: number
  }
  readonly cesiumFog: {
    readonly density: number
    readonly minimumBrightness: number
  }
}

export const STUDIO_ATMOSPHERE_PRESETS: readonly StudioAtmospherePresetMeta[] = [
  {
    value: 'sunny',
    label: '晴天',
    icon: 'sun',
    title: '晴朗白天：高角度自然日光与通透大气视野',
    portalEnvironment: 'day',
    streetLightsOn: false,
    markersDaylight: true,
    sunDirectionEnu: [0.42, 0.28, -1.0],
    lightColor: [1.0, 0.99, 0.96],
    lightIntensity: 2.45,
    sky: { hueShift: 0.0, saturationShift: 0.04, brightnessShift: 0.04 },
    cesiumFog: { density: 0.00016, minimumBrightness: 0.05 },
  },
  {
    value: 'sunset',
    label: '黄昏',
    icon: 'sunset',
    title: '黄昏落日：低角度暖金夕阳、晚霞散射与电影感暖色调色',
    portalEnvironment: 'day',
    streetLightsOn: true,
    markersDaylight: true,
    sunDirectionEnu: [-0.88, -0.34, -0.24],
    lightColor: [1.0, 0.66, 0.38],
    lightIntensity: 2.15,
    sky: { hueShift: -0.05, saturationShift: 0.24, brightnessShift: -0.08 },
    cesiumFog: { density: 0.00028, minimumBrightness: 0.04 },
  },
  {
    value: 'night',
    label: '夜间',
    icon: 'moon',
    title: '夜间模式：冷蓝月光环境，自动开启洞口路灯与隧道照明',
    portalEnvironment: 'night',
    streetLightsOn: true,
    markersDaylight: false,
    sunDirectionEnu: [-0.35, 0.45, -0.82],
    lightColor: [0.68, 0.78, 1.0],
    lightIntensity: 0.38,
    sky: { hueShift: -0.04, saturationShift: -0.15, brightnessShift: -0.58 },
    cesiumFog: { density: 0.00038, minimumBrightness: 0.02 },
  },
  {
    value: 'fog',
    label: '大雾',
    icon: 'cloud-fog',
    title: '山区大雾：屏幕空间指数高度雾（低处浓高处淡、流动雾霭与太阳散射）',
    portalEnvironment: 'fog',
    streetLightsOn: true,
    markersDaylight: true,
    sunDirectionEnu: [0.32, 0.22, -0.85],
    lightColor: [0.88, 0.91, 0.95],
    lightIntensity: 1.38,
    sky: { hueShift: 0.0, saturationShift: -0.45, brightnessShift: 0.12 },
    cesiumFog: { density: 0.00032, minimumBrightness: 0.18 },
  },
  {
    value: 'rain',
    label: '下雨',
    icon: 'cloud-rain',
    title: '阴雨天气：多层斜向雨丝、潮湿雨雾与洞口安全照明',
    portalEnvironment: 'fog',
    streetLightsOn: true,
    markersDaylight: true,
    sunDirectionEnu: [0.25, 0.3, -0.92],
    lightColor: [0.76, 0.83, 0.92],
    lightIntensity: 1.12,
    sky: { hueShift: -0.02, saturationShift: -0.52, brightnessShift: -0.22 },
    cesiumFog: { density: 0.00036, minimumBrightness: 0.1 },
  },
  {
    value: 'snow',
    label: '下雪',
    icon: 'snowflake',
    title: '降雪天气：多层风摆飘雪、冷白漫射光与山谷薄寒雾',
    portalEnvironment: 'fog',
    streetLightsOn: true,
    markersDaylight: true,
    sunDirectionEnu: [0.36, -0.22, -0.88],
    lightColor: [0.9, 0.94, 1.0],
    lightIntensity: 1.55,
    sky: { hueShift: -0.01, saturationShift: -0.48, brightnessShift: 0.06 },
    cesiumFog: { density: 0.0003, minimumBrightness: 0.2 },
  },
] as const

export function getAtmospherePreset(mode: StudioAtmosphereMode): StudioAtmospherePresetMeta {
  return STUDIO_ATMOSPHERE_PRESETS.find(p => p.value === mode) ?? STUDIO_ATMOSPHERE_PRESETS[0]!
}

/**
 * 将局部 ENU 光照方向（从太阳指向地面）转换到地心地固世界坐标系
 */
export function computeWorldLightDirection(
  origin: Cartesian3,
  enuDir: readonly [number, number, number],
): Cartesian3 {
  const enu = Transforms.eastNorthUpToFixedFrame(origin)
  const worldDir = Matrix4.multiplyByPointAsVector(
    enu,
    new Cartesian3(enuDir[0], enuDir[1], enuDir[2]),
    new Cartesian3(),
  )
  return Cartesian3.normalize(worldDir, worldDir)
}

const ATMOSPHERE_STAGE_NAME = 'studio-atmosphere-post'

/**
 * 统一大气与天气后处理着色器：
 * u_mode:
 *   0.0 = 直通（晴天 / 夜间 / 非实景地形模式）
 *   1.0 = 黄昏落日（晚霞方向散射 + 暖色调色 + 暗角 + 抖动）
 *   2.0 = 山区大雾（屏幕空间指数高度雾 + 流动噪声 + 太阳散射 + 洞内衰减）
 *   3.0 = 阴雨天气（三层视差斜向雨丝 + 雨雾 + 洞内遮罩）
 *   4.0 = 降雪天气（四层风摆飘雪 + 薄寒雾 + 洞内遮罩）
 */
const ATMOSPHERE_FRAGMENT_SHADER = /* glsl */ `
uniform sampler2D colorTexture;
uniform sampler2D depthTexture;
uniform float u_mode;
uniform vec3 u_tunnelOriginWC;
uniform vec3 u_tunnelUpWC;
uniform vec3 u_tunnelEastWC;
uniform vec3 u_tunnelNorthWC;
uniform vec3 u_tunnelStartWC;
uniform vec3 u_tunnelAxisWC;
uniform float u_tunnelLength;
uniform vec3 u_sunDirWC;
uniform float u_time;
in vec2 v_textureCoordinates;

float hash21(vec2 p) {
  p = fract(p * vec2(127.1, 311.7));
  p += dot(p, p + 34.12);
  return fract(p.x * p.y);
}

float valueNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

float fbmFog(vec2 p) {
  float v = 0.0;
  v += 0.62 * valueNoise(p);
  v += 0.38 * valueNoise(p * 2.13 + vec2(17.3, 9.2));
  return v;
}

float rainLayer(vec2 uv, float scaleX, float scaleY, float speed, float slant, float seed) {
  vec2 p = uv;
  p.x += p.y * slant;
  p.y += u_time * speed;
  vec2 grid = vec2(p.x * scaleX, p.y * scaleY);
  vec2 id = floor(grid);
  vec2 f = fract(grid);

  float rnd = hash21(id + seed);
  if (rnd < 0.74) return 0.0;

  float xOffset = 0.15 + 0.7 * fract(rnd * 13.73);
  float dx = abs(f.x - xOffset);
  float streakWidth = mix(0.032, 0.068, fract(rnd * 29.17));
  float horiz = 1.0 - smoothstep(0.0, streakWidth, dx);

  float tail = smoothstep(0.05, 0.92, f.y) * (1.0 - smoothstep(0.92, 1.0, f.y));
  return horiz * tail * mix(0.45, 1.0, fract(rnd * 7.31));
}

float snowLayer(vec2 uv, float scale, float fallSpeed, float swayAmp, float radius, float seed) {
  vec2 p = uv * scale;
  p.y += u_time * fallSpeed;
  p.x += sin(p.y * 0.55 + u_time * 0.9 + seed) * swayAmp;

  vec2 id = floor(p);
  vec2 f = fract(p) - 0.5;

  float rnd = hash21(id + seed);
  if (rnd < 0.56) return 0.0;

  vec2 jitter = vec2(fract(rnd * 17.31) - 0.5, fract(rnd * 31.79) - 0.5) * 0.58;
  float dist = length(f - jitter);
  float flakeRadius = radius * mix(0.65, 1.25, fract(rnd * 9.13));
  float alpha = 1.0 - smoothstep(flakeRadius * 0.3, flakeRadius, dist);
  return alpha * mix(0.55, 1.0, fract(rnd * 43.11));
}

float computeTunnelInteriorMask(vec3 worldPosWC) {
  if (u_tunnelLength <= 20.0) return 0.0;
  vec3 fromStart = worldPosWC - u_tunnelStartWC;
  vec3 axis = normalize(u_tunnelAxisWC);
  float along = dot(fromStart, axis);
  float radial = length(fromStart - axis * along);
  float insideAlong = smoothstep(2.0, 24.0, along) * (1.0 - smoothstep(u_tunnelLength - 24.0, u_tunnelLength - 2.0, along));
  float insideRadial = 1.0 - smoothstep(16.0, 32.0, radial);
  return insideAlong * insideRadial;
}

void main() {
  vec4 sceneColor = texture(colorTexture, v_textureCoordinates);
  if (u_mode < 0.5) {
    out_FragColor = sceneColor;
    return;
  }

  float rawDepth = texture(depthTexture, v_textureCoordinates).r;
  float linearClipDepth = czm_readDepth(depthTexture, v_textureCoordinates);
  bool isSky = rawDepth >= 0.99999 || linearClipDepth >= 0.99995;

  vec3 camPosWC = czm_inverseView[3].xyz;
  vec3 upDir = normalize(u_tunnelUpWC);

  vec3 worldPosWC;
  vec3 viewDirWC;
  float rayDist;

  if (isSky) {
    vec4 rayClip = vec4(v_textureCoordinates * 2.0 - 1.0, 1.0, 1.0);
    vec4 rayEye = czm_inverseProjection * rayClip;
    vec3 viewDirEC = normalize(rayEye.xyz / max(abs(rayEye.w), 1e-5));
    viewDirWC = normalize((czm_inverseView * vec4(viewDirEC, 0.0)).xyz);
    rayDist = 1800.0;
    worldPosWC = camPosWC + viewDirWC * rayDist;
  } else {
    vec4 eyePos = czm_windowToEyeCoordinates(gl_FragCoord.xy, rawDepth);
    vec3 eyePos3 = eyePos.xyz / max(abs(eyePos.w), 1e-6);
    worldPosWC = (czm_inverseView * vec4(eyePos3, 1.0)).xyz;
    vec3 delta = worldPosWC - camPosWC;
    rayDist = length(delta);
    viewDirWC = delta / max(rayDist, 1e-5);
  }

  float dither = (hash21(gl_FragCoord.xy) - 0.5) / 255.0;

  // ── Mode 1: 黄昏落日 ───────────────────────────────────────────────────
  if (u_mode < 1.5) {
    float sunAlign = max(dot(viewDirWC, normalize(u_sunDirWC)), 0.0);
    float horizonFactor = 1.0 - smoothstep(-0.08, 0.42, abs(dot(viewDirWC, upDir)));
    vec3 color = sceneColor.rgb;

    float skyWeight = isSky ? 1.0 : 0.22;
    vec3 sunsetGlow = vec3(1.0, 0.46, 0.18) * pow(sunAlign, 6.0) * 0.48
                    + vec3(1.0, 0.72, 0.42) * pow(sunAlign, 28.0) * 0.55
                    + vec3(0.95, 0.48, 0.26) * horizonFactor * 0.22;
    color += sunsetGlow * skyWeight;

    float warmth = 0.075;
    float luma = dot(color, vec3(0.2126, 0.7152, 0.0722));
    color *= vec3(1.0 + warmth * 1.15, 1.0 + warmth * 0.22, 1.0 - warmth * 1.35);
    color += vec3(0.012, 0.008, 0.024) * (1.0 - smoothstep(0.0, 0.35, luma));

    float newLuma = dot(color, vec3(0.2126, 0.7152, 0.0722));
    color = mix(vec3(newLuma), color, 1.09);
    color = (color - 0.5) * 1.05 + 0.5;

    vec2 centered = v_textureCoordinates * 2.0 - 1.0;
    float vig = 1.0 - 0.22 * dot(centered, centered) * 0.42;
    color *= clamp(vig, 0.65, 1.0);

    out_FragColor = vec4(clamp(color + dither, 0.0, 1.0), sceneColor.a);
    return;
  }

  // ── Mode 2: 屏幕空间指数高度雾 ─────────────────────────────────────────
  if (u_mode < 2.5) {
    float startDistance = 12.0;
    float effectiveDist = max(rayDist - startDistance, 0.0);
    if (effectiveDist <= 0.001) {
      out_FragColor = sceneColor;
      return;
    }

    float camH = dot(camPosWC - u_tunnelOriginWC, upDir);
    float targetH = dot(worldPosWC - u_tunnelOriginWC, upDir);
    float startH = mix(camH, targetH, min(startDistance / max(rayDist, 1e-4), 1.0));
    float deltaH = targetH - startH;

    vec3 samplePoint = mix(camPosWC, worldPosWC, isSky ? 0.35 : 0.65) - u_tunnelOriginWC;
    vec2 valleyUV = vec2(
      dot(samplePoint, normalize(u_tunnelEastWC)),
      dot(samplePoint, normalize(u_tunnelNorthWC))
    ) * 0.0055;
    float drift = fbmFog(valleyUV + vec2(u_time * 0.028, u_time * 0.016));
    float noiseMod = mix(0.76, 1.28, drift);

    float falloff = 0.018;
    float startExp = exp(-falloff * max(startH - 28.0, -25.0));
    float hParam = deltaH * falloff;
    float lineIntegral = abs(hParam) > 1e-4
      ? (1.0 - exp(-hParam)) / hParam
      : 1.0 - 0.5 * hParam;

    float opticalDepth = 0.0052 * noiseMod * startExp * effectiveDist * max(lineIntegral, 0.0);
    float fogFactor = 1.0 - exp(-opticalDepth);

    if (isSky) {
      float elev = clamp(dot(viewDirWC, upDir), 0.0, 1.0);
      float horizonMist = mix(0.92, 0.38, smoothstep(0.0, 0.45, elev));
      fogFactor = max(fogFactor, horizonMist * 0.90);
    } else {
      float interiorMask = computeTunnelInteriorMask(worldPosWC);
      fogFactor *= mix(1.0, 0.20, interiorMask);
    }

    fogFactor = clamp(fogFactor, 0.0, 0.90);

    vec3 baseFogColor = vec3(0.76, 0.81, 0.86);
    vec3 inscatterColor = vec3(0.96, 0.91, 0.82);
    float sunScatter = pow(max(dot(viewDirWC, normalize(u_sunDirWC)), 0.0), 7.0);
    vec3 finalFogColor = mix(baseFogColor, inscatterColor, clamp(sunScatter * 0.55, 0.0, 0.65));
    finalFogColor *= mix(0.96, 1.04, drift);

    vec3 mixed = mix(sceneColor.rgb, finalFogColor, fogFactor);
    out_FragColor = vec4(clamp(mixed + dither, 0.0, 1.0), sceneColor.a);
    return;
  }

  float exteriorMask = isSky ? 1.0 : (1.0 - computeTunnelInteriorMask(worldPosWC));
  vec2 aspectUV = vec2(v_textureCoordinates.x * (czm_viewport.z / max(czm_viewport.w, 1.0)), v_textureCoordinates.y);

  // ── Mode 3: 下雨 ───────────────────────────────────────────────────────
  if (u_mode < 3.5) {
    float rNear = rainLayer(aspectUV, 42.0, 5.2, 2.35, -0.16, 11.3) * 0.42;
    float rMid  = rainLayer(aspectUV, 74.0, 8.6, 1.75, -0.14, 37.9) * 0.30;
    float rFar  = rainLayer(aspectUV, 118.0, 13.5, 1.25, -0.12, 71.4) * 0.20;
    float rainIntensity = clamp((rNear + rMid + rFar) * exteriorMask, 0.0, 0.78);

    vec3 color = sceneColor.rgb;
    color = mix(color, color * vec3(0.84, 0.89, 0.96), 0.38 * exteriorMask);
    float rainMist = (1.0 - exp(-max(rayDist - 25.0, 0.0) * 0.0014)) * 0.48 * exteriorMask;
    color = mix(color, vec3(0.48, 0.54, 0.62), rainMist);
    color = mix(color, vec3(0.78, 0.85, 0.93), rainIntensity * 0.72);

    out_FragColor = vec4(clamp(color + dither, 0.0, 1.0), sceneColor.a);
    return;
  }

  // ── Mode 4: 下雪 ───────────────────────────────────────────────────────
  float s1 = snowLayer(aspectUV, 14.0, 1.05, 0.36, 0.14, 3.1) * 0.65;
  float s2 = snowLayer(aspectUV, 26.0, 1.35, 0.28, 0.12, 19.7) * 0.48;
  float s3 = snowLayer(aspectUV, 46.0, 1.70, 0.22, 0.10, 47.3) * 0.34;
  float s4 = snowLayer(aspectUV, 78.0, 2.05, 0.16, 0.085, 83.9) * 0.22;
  float snowIntensity = clamp((s1 + s2 + s3 + s4) * exteriorMask, 0.0, 0.92);

  vec3 color = sceneColor.rgb;
  color = mix(color, color * vec3(0.94, 0.97, 1.03), 0.32 * exteriorMask);
  float snowMist = (1.0 - exp(-max(rayDist - 35.0, 0.0) * 0.0012)) * 0.45 * exteriorMask;
  color = mix(color, vec3(0.80, 0.85, 0.91), snowMist);
  color = mix(color, vec3(0.96, 0.98, 1.0), snowIntensity * 0.86);

  out_FragColor = vec4(clamp(color + dither, 0.0, 1.0), sceneColor.a);
}
`

export interface StudioAtmosphereController {
  getMode: () => StudioAtmosphereMode
  setMode: (mode: StudioAtmosphereMode) => void
  setSurvey: (survey: TunnelSurvey | null) => void
  setEnvironmentMode: (envMode: StudioEnvironmentMode) => void
  dispose: () => void
}

function removeStageByName(viewer: Viewer, name: string): void {
  if (viewer.isDestroyed()) return
  const stages = viewer.scene.postProcessStages
  for (let i = stages.length - 1; i >= 0; i--) {
    const stage = stages.get(i)
    if (stage?.name === name) {
      stages.remove(stage)
    }
  }
}

function resolveShaderMode(mode: StudioAtmosphereMode, envMode: StudioEnvironmentMode): number {
  if (envMode !== 'terrain') return 0
  switch (mode) {
    case 'sunset':
      return 1
    case 'fog':
      return 2
    case 'rain':
      return 3
    case 'snow':
      return 4
    default:
      return 0
  }
}

export function createStudioAtmosphereController(viewer: Viewer): StudioAtmosphereController {
  let currentMode: StudioAtmosphereMode = 'sunny'
  let currentEnvMode: StudioEnvironmentMode = 'grid'
  let currentSurvey: TunnelSurvey | null = null
  let disposed = false
  let rafId: number | null = null
  let lastFrameMs = 0
  let weatherTime = 0
  let shaderMode = 0

  const state = {
    tunnelOriginWC: Cartesian3.fromDegrees(116.39, 39.9, 120),
    tunnelUpWC: new Cartesian3(0, 0, 1),
    tunnelEastWC: new Cartesian3(1, 0, 0),
    tunnelNorthWC: new Cartesian3(0, 1, 0),
    tunnelStartWC: Cartesian3.fromDegrees(116.39, 39.9, 120),
    tunnelAxisWC: new Cartesian3(1, 0, 0),
    tunnelLength: 400,
    sunDirWC: new Cartesian3(0.4, 0.25, 0.85),
  }

  removeStageByName(viewer, ATMOSPHERE_STAGE_NAME)

  // 单个常驻 PostProcessStage，避免切换天气时频繁改变 activeStages 触发 Cesium 内部后处理链重入异常
  const atmosphereStage = new PostProcessStage({
    name: ATMOSPHERE_STAGE_NAME,
    fragmentShader: ATMOSPHERE_FRAGMENT_SHADER,
    uniforms: {
      u_mode: () => shaderMode,
      u_tunnelOriginWC: () => state.tunnelOriginWC,
      u_tunnelUpWC: () => state.tunnelUpWC,
      u_tunnelEastWC: () => state.tunnelEastWC,
      u_tunnelNorthWC: () => state.tunnelNorthWC,
      u_tunnelStartWC: () => state.tunnelStartWC,
      u_tunnelAxisWC: () => state.tunnelAxisWC,
      u_tunnelLength: () => state.tunnelLength,
      u_sunDirWC: () => state.sunDirWC,
      u_time: () => weatherTime,
    },
  })
  atmosphereStage.enabled = true
  viewer.scene.postProcessStages.add(atmosphereStage)

  function stopWeatherAnimation(): void {
    if (rafId !== null) {
      cancelAnimationFrame(rafId)
      rafId = null
    }
  }

  function syncWeatherAnimation(): void {
    const isAnimatedWeather = currentMode === 'fog' || currentMode === 'rain' || currentMode === 'snow'
    const shouldAnimate = !disposed && isAnimatedWeather && currentEnvMode === 'terrain'
    if (!shouldAnimate) {
      stopWeatherAnimation()
      return
    }
    if (rafId !== null) return
    lastFrameMs = performance.now()
    const tick = (now: number) => {
      if (disposed || viewer.isDestroyed()) {
        stopWeatherAnimation()
        return
      }
      const dt = now - lastFrameMs
      if (dt >= 33) {
        weatherTime += Math.min(dt, 100) * 0.001
        lastFrameMs = now
        viewer.scene.requestRender()
      }
      rafId = requestAnimationFrame(tick)
    }
    rafId = requestAnimationFrame(tick)
  }

  function updateFrameFromSurvey(survey: TunnelSurvey | null): void {
    if (!survey) return
    const center = survey.center
    Cartesian3.clone(center, state.tunnelOriginWC)

    const enu = Transforms.eastNorthUpToFixedFrame(center)
    const east = Matrix4.multiplyByPointAsVector(enu, new Cartesian3(1, 0, 0), new Cartesian3())
    const north = Matrix4.multiplyByPointAsVector(enu, new Cartesian3(0, 1, 0), new Cartesian3())
    const up = Matrix4.multiplyByPointAsVector(enu, new Cartesian3(0, 0, 1), new Cartesian3())
    Cartesian3.normalize(east, state.tunnelEastWC)
    Cartesian3.normalize(north, state.tunnelNorthWC)
    Cartesian3.normalize(up, state.tunnelUpWC)

    const tube0 = survey.tubes[0]
    const startPt = tube0?.[0]
    const endPt = tube0?.[tube0.length - 1]
    if (startPt && endPt) {
      Cartesian3.clone(startPt, state.tunnelStartWC)
      const axis = Cartesian3.subtract(endPt, startPt, new Cartesian3())
      const len = Cartesian3.magnitude(axis)
      if (len > 1) {
        Cartesian3.divideByScalar(axis, len, state.tunnelAxisWC)
        state.tunnelLength = len
      }
    } else {
      Cartesian3.clone(center, state.tunnelStartWC)
      state.tunnelLength = Math.max(survey.length, 0)
    }
  }

  function applyCurrentAtmosphere(): void {
    if (disposed || viewer.isDestroyed()) return
    const preset = getAtmospherePreset(currentMode)
    const isTerrain = currentEnvMode === 'terrain'

    const lightDirWC = computeWorldLightDirection(state.tunnelOriginWC, preset.sunDirectionEnu)
    Cartesian3.negate(lightDirWC, state.sunDirWC)
    viewer.scene.light = new DirectionalLight({
      direction: lightDirWC,
      color: new Color(preset.lightColor[0], preset.lightColor[1], preset.lightColor[2], 1.0),
      intensity: preset.lightIntensity,
    })

    if (viewer.scene.skyAtmosphere) {
      viewer.scene.skyAtmosphere.hueShift = preset.sky.hueShift
      viewer.scene.skyAtmosphere.saturationShift = preset.sky.saturationShift
      viewer.scene.skyAtmosphere.brightnessShift = preset.sky.brightnessShift
    }

    viewer.scene.fog.enabled = isTerrain
    viewer.scene.fog.density = preset.cesiumFog.density
    viewer.scene.fog.minimumBrightness = preset.cesiumFog.minimumBrightness

    shaderMode = resolveShaderMode(currentMode, currentEnvMode)

    syncWeatherAnimation()
    viewer.scene.requestRender()
  }

  return {
    getMode() {
      return currentMode
    },
    setMode(mode: StudioAtmosphereMode) {
      currentMode = mode
      applyCurrentAtmosphere()
    },
    setSurvey(survey: TunnelSurvey | null) {
      currentSurvey = survey
      updateFrameFromSurvey(survey)
      applyCurrentAtmosphere()
    },
    setEnvironmentMode(envMode: StudioEnvironmentMode) {
      currentEnvMode = envMode
      if (currentSurvey) {
        updateFrameFromSurvey(currentSurvey)
      }
      applyCurrentAtmosphere()
    },
    dispose() {
      disposed = true
      stopWeatherAnimation()
      if (!viewer.isDestroyed()) {
        removeStageByName(viewer, ATMOSPHERE_STAGE_NAME)
      }
    },
  }
}
