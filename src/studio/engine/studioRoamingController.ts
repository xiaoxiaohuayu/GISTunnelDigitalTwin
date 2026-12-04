// @env browser
/**
 * 隧道数字孪生预览页自动漫游控制器
 *
 * 核心能力：
 * 1. 支持「当前隧道」与「全群贯通（跨隧道 + 连接段连续穿行）」两种漫游轨迹；
 * 2. 沿真实弯曲中线与纵坡采用前瞻平滑朝向（Look-Ahead, roll=0），驾驶视角自然不晕眩；
 * 3. 支持播放/暂停、速度档位（40~180 km/h）、进度拖动跳转、上下行洞筒切换、方向反转、驾驶/巡检高度切换与循环播放；
 * 4. 暂停或退出时自动同步轨道控制器焦点，无缝归还鼠标操作权，零后台动画残留。
 */
import { Cartesian3, Ellipsoid, Matrix4, Transforms } from 'cesium'
import type { Viewer } from 'cesium'
import type { TunnelBoreConfig, TunnelSceneDocument } from '../schema/tunnelSchema'
import { buildCenterlineAlignment } from '../geometry/centerlineMath'
import { formatChainage } from '../geometry/alignmentMath'
import { GROUP_PORTAL_EXTENSION, resolveConnectorGeometry } from '../geometry/tunnelGroupMath'

export type RoamingScope = 'tunnel' | 'group'
export type RoamingViewHeightMode = 'driver' | 'inspect'

export interface RoamingBoreOption {
  id: string
  name: string
  direction: TunnelBoreConfig['direction']
}

export interface RoamingStateSnapshot {
  /** 是否处于漫游模式（播放中或暂停中均为 true） */
  active: boolean
  /** 是否正在前进播放 */
  playing: boolean
  /** 漫游范围：当前隧道 或 全群贯通 */
  scope: RoamingScope
  /** 是否存在多座隧道（决定是否显示全群贯通选项） */
  hasGroup: boolean
  /** 当前所选洞筒 ID */
  boreId: string
  /** 可选洞筒列表 */
  bores: RoamingBoreOption[]
  /** 行进方向（false 为按桩号正向，true 为反向） */
  reversed: boolean
  /** 巡航速度（km/h） */
  speedKmh: number
  /** 视角高度模式（driver 驾驶视角 2.15m / inspect 巡检视角 3.8m） */
  viewHeightMode: RoamingViewHeightMode
  /** 是否到达终点后循环 */
  loop: boolean
  /** 已行驶距离（米） */
  distanceMeters: number
  /** 轨迹总长度（米） */
  totalMeters: number
  /** 归一化进度（0 ~ 1） */
  progress: number
  /** 当前所在段名称（隧道名或连接段名） */
  segmentName: string
  /** 当前位置桩号或区段文字 */
  chainageLabel: string
  /** 当前是否位于隧道洞内 */
  insideTunnel: boolean
}

interface TrackSample {
  s: number
  position: Cartesian3
  segmentName: string
  chainageLabel: string
  insideTunnel: boolean
}

export interface StudioRoamingController {
  setDocument: (doc: TunnelSceneDocument) => void
  isActive: () => boolean
  isPlaying: () => boolean
  getState: () => RoamingStateSnapshot
  start: (options?: Partial<{
    scope: RoamingScope
    boreId: string
    speedKmh: number
    viewHeightMode: RoamingViewHeightMode
    loop: boolean
    reversed: boolean
  }>) => void
  pause: () => void
  resume: () => void
  togglePlay: () => void
  stop: () => void
  setSpeed: (speedKmh: number) => void
  setProgress: (ratio: number) => void
  setBore: (boreId: string) => void
  setScope: (scope: RoamingScope) => void
  setReversed: (reversed: boolean) => void
  setViewHeightMode: (mode: RoamingViewHeightMode) => void
  setLoop: (loop: boolean) => void
  dispose: () => void
}

const SAMPLE_STEP_METERS = 3.0
const APPROACH_LEAD_METERS = 26.0
const LOOK_AHEAD_METERS = 22.0

function resolveEyeHeight(mode: RoamingViewHeightMode): number {
  return mode === 'inspect' ? 3.8 : 2.15
}

/** 根据场景文档、范围与洞筒构建连续三维漫游轨迹 */
function buildRoamingTrack(
  doc: TunnelSceneDocument,
  scope: RoamingScope,
  boreId: string,
  reversed: boolean,
): TrackSample[] {
  const activeBores = doc.tunnel.bores.filter(b => b.visible)
  const borePool = activeBores.length > 0 ? activeBores : doc.tunnel.bores
  const selectedBoreIdx = Math.max(
    0,
    borePool.findIndex(b => b.id === boreId),
  )
  const selectedBore = borePool[selectedBoreIdx] ?? borePool[0]
  if (!selectedBore) return []

  const rawPoints: Array<{
    position: Cartesian3
    segmentName: string
    chainageLabel: string
    insideTunnel: boolean
  }> = []

  const appendPoint = (
    pos: Cartesian3,
    segmentName: string,
    chainageLabel: string,
    insideTunnel: boolean,
  ): void => {
    const prev = rawPoints[rawPoints.length - 1]
    if (prev && Cartesian3.distance(prev.position, pos) < 0.45) return
    rawPoints.push({ position: pos, segmentName, chainageLabel, insideTunnel })
  }

  const group = doc.group
  const useGroup = scope === 'group' && Boolean(group && group.tunnels.length > 1)

  if (useGroup && group) {
    const tunnels = group.tunnels
    for (let idx = 0; idx < tunnels.length; idx++) {
      const unit = tunnels[idx]!
      const unitBores = unit.tunnel.bores.filter(b => b.visible)
      const unitPool = unitBores.length > 0 ? unitBores : unit.tunnel.bores
      const unitBore =
        unitPool.find(b => b.id === selectedBore.id) ??
        unitPool[Math.min(selectedBoreIdx, unitPool.length - 1)] ??
        unitPool[0]!
      const alignment = buildCenterlineAlignment(
        unit.tunnel.startPoint,
        unit.tunnel.endPoint,
        unit.tunnel.controlPoints,
        2,
        { verticalProfileMode: unit.tunnel.verticalProfileMode ?? 'linear' },
      )
      const minS = idx === 0 ? -GROUP_PORTAL_EXTENSION - APPROACH_LEAD_METERS : -GROUP_PORTAL_EXTENSION
      const maxS =
        idx === tunnels.length - 1
          ? alignment.horizontalLength + GROUP_PORTAL_EXTENSION + APPROACH_LEAD_METERS
          : alignment.horizontalLength + GROUP_PORTAL_EXTENSION
      const steps = Math.max(4, Math.ceil((maxS - minS) / SAMPLE_STEP_METERS))
      const totalLateral = -unitBore.lateralOffset

      for (let i = 0; i <= steps; i++) {
        const st = minS + ((maxS - minS) * i) / steps
        const ecef = alignment.pointEcefAt(st, totalLateral, 0)
        const inside = st >= -GROUP_PORTAL_EXTENSION && st <= alignment.horizontalLength + GROUP_PORTAL_EXTENSION
        const ch = inside
          ? formatChainage(unitBore.startChainage + Math.max(0, Math.min(alignment.horizontalLength, st)))
          : st < 0
            ? '起点洞口引道'
            : '终点洞口引道'
        appendPoint(new Cartesian3(ecef.x, ecef.y, ecef.z), unit.tunnel.name, ch, inside)
      }

      // 拼接当前隧道与下一座隧道之间的连接段弯曲轨迹
      if (idx < tunnels.length - 1) {
        const nextUnit = tunnels[idx + 1]!
        const conn = group.connectors.find(
          c => c.fromTunnelId === unit.id && c.toTunnelId === nextUnit.id && c.visible,
        )
        const geom = resolveConnectorGeometry(
          unit.tunnel,
          nextUnit.tunnel,
          conn?.structureType,
          conn?.controlPoints,
        )
        if (!geom.isZeroGap && geom.actualGapMeters > 2) {
          const connSteps = Math.max(4, Math.ceil(geom.actualGapMeters / SAMPLE_STEP_METERS))
          const connName = conn?.name || `${unit.tunnel.name}–${nextUnit.tunnel.name}连接段`
          for (let j = 1; j < connSteps; j++) {
            const dist = (geom.actualGapMeters * j) / connSteps
            const ev = geom.evaluateAtDistance(dist, totalLateral, 0)
            appendPoint(
              new Cartesian3(ev.ecef.x, ev.ecef.y, ev.ecef.z),
              connName,
              `连接段 +${Math.round(dist)}m`,
              false,
            )
          }
        }
      }
    }
  } else {
    const alignment = buildCenterlineAlignment(
      doc.tunnel.startPoint,
      doc.tunnel.endPoint,
      doc.tunnel.controlPoints,
      2,
      { verticalProfileMode: doc.tunnel.verticalProfileMode ?? 'linear' },
    )
    const minS = -GROUP_PORTAL_EXTENSION - APPROACH_LEAD_METERS
    const maxS = alignment.horizontalLength + GROUP_PORTAL_EXTENSION + APPROACH_LEAD_METERS
    const steps = Math.max(8, Math.ceil((maxS - minS) / SAMPLE_STEP_METERS))
    const totalLateral = -selectedBore.lateralOffset

    for (let i = 0; i <= steps; i++) {
      const st = minS + ((maxS - minS) * i) / steps
      const ecef = alignment.pointEcefAt(st, totalLateral, 0)
      const inside = st >= -GROUP_PORTAL_EXTENSION && st <= alignment.horizontalLength + GROUP_PORTAL_EXTENSION
      const ch = inside
        ? formatChainage(selectedBore.startChainage + Math.max(0, Math.min(alignment.horizontalLength, st)))
        : st < 0
          ? '起点洞口引道'
          : '终点洞口引道'
      appendPoint(new Cartesian3(ecef.x, ecef.y, ecef.z), doc.tunnel.name, ch, inside)
    }
  }

  if (reversed) {
    rawPoints.reverse()
  }

  const samples: TrackSample[] = []
  let accumS = 0
  for (let i = 0; i < rawPoints.length; i++) {
    const cur = rawPoints[i]!
    if (i > 0) {
      accumS += Cartesian3.distance(rawPoints[i - 1]!.position, cur.position)
    }
    samples.push({
      s: accumS,
      position: cur.position,
      segmentName: cur.segmentName,
      chainageLabel: cur.chainageLabel,
      insideTunnel: cur.insideTunnel,
    })
  }
  return samples
}

/** 在采样轨迹上按里程线性插值求位置与区段信息（支持末尾沿切线平滑外推供前瞻使用） */
function sampleTrackAt(
  samples: readonly TrackSample[],
  distance: number,
): {
  position: Cartesian3
  segmentName: string
  chainageLabel: string
  insideTunnel: boolean
} {
  const first = samples[0]!
  const last = samples[samples.length - 1]!
  if (samples.length < 2) {
    return {
      position: Cartesian3.clone(first.position),
      segmentName: first.segmentName,
      chainageLabel: first.chainageLabel,
      insideTunnel: first.insideTunnel,
    }
  }
  if (distance <= 0) {
    return {
      position: Cartesian3.clone(first.position),
      segmentName: first.segmentName,
      chainageLabel: first.chainageLabel,
      insideTunnel: first.insideTunnel,
    }
  }
  if (distance >= last.s) {
    const extra = distance - last.s
    if (extra > 1e-3) {
      const prev = samples[samples.length - 2]!
      const dir = Cartesian3.subtract(last.position, prev.position, new Cartesian3())
      const mag = Cartesian3.magnitude(dir)
      if (mag > 1e-4) {
        Cartesian3.multiplyByScalar(dir, extra / mag, dir)
        return {
          position: Cartesian3.add(last.position, dir, new Cartesian3()),
          segmentName: last.segmentName,
          chainageLabel: last.chainageLabel,
          insideTunnel: last.insideTunnel,
        }
      }
    }
    return {
      position: Cartesian3.clone(last.position),
      segmentName: last.segmentName,
      chainageLabel: last.chainageLabel,
      insideTunnel: last.insideTunnel,
    }
  }

  let lo = 0
  let hi = samples.length - 1
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1
    if (samples[mid]!.s <= distance) lo = mid
    else hi = mid
  }
  const a = samples[lo]!
  const b = samples[hi]!
  const span = Math.max(1e-6, b.s - a.s)
  const t = Math.max(0, Math.min(1, (distance - a.s) / span))
  const pos = Cartesian3.lerp(a.position, b.position, t, new Cartesian3())
  const ref = t < 0.5 ? a : b
  return {
    position: pos,
    segmentName: ref.segmentName,
    chainageLabel: ref.chainageLabel,
    insideTunnel: ref.insideTunnel,
  }
}

export function createStudioRoamingController(options: {
  viewer: Viewer
  initialDoc: TunnelSceneDocument
  onCameraMoved?: (lookTarget: Cartesian3) => void
  onStateChange?: (state: RoamingStateSnapshot) => void
}): StudioRoamingController {
  const { viewer, onCameraMoved, onStateChange } = options
  let currentDoc = options.initialDoc
  let active = false
  let playing = false
  let scope: RoamingScope =
    currentDoc.group && currentDoc.group.tunnels.length > 1 ? 'group' : 'tunnel'
  let boreId = currentDoc.tunnel.bores[0]?.id ?? ''
  let reversed = currentDoc.tunnel.bores[0]?.direction === 'downbound'
  let speedKmh = 80
  let viewHeightMode: RoamingViewHeightMode = 'driver'
  let loop = true
  let distanceMeters = 0
  let track: TrackSample[] = []
  let rafId: number | null = null
  let lastFrameTime = 0
  let lastEmitTime = 0
  let disposed = false

  const scratchUp = new Cartesian3()
  const scratchEye = new Cartesian3()
  const scratchTarget = new Cartesian3()
  const scratchEnu = new Matrix4()
  const scratchInvEnu = new Matrix4()
  const scratchLocalDir = new Cartesian3()

  function getBoreOptions(): RoamingBoreOption[] {
    const visible = currentDoc.tunnel.bores.filter(b => b.visible)
    const pool = visible.length > 0 ? visible : currentDoc.tunnel.bores
    return pool.map(b => ({ id: b.id, name: b.name, direction: b.direction }))
  }

  function rebuildTrack(preserveProgress = false): void {
    const prevTotal = track.length > 0 ? track[track.length - 1]!.s : 0
    const prevRatio = prevTotal > 1e-3 ? Math.max(0, Math.min(1, distanceMeters / prevTotal)) : 0
    const bores = getBoreOptions()
    if (bores.length > 0 && !bores.some(b => b.id === boreId)) {
      boreId = bores[0]!.id
      reversed = bores[0]!.direction === 'downbound'
    }
    const hasGroup = Boolean(currentDoc.group && currentDoc.group.tunnels.length > 1)
    if (!hasGroup && scope === 'group') {
      scope = 'tunnel'
    }
    track = buildRoamingTrack(currentDoc, scope, boreId, reversed)
    const nextTotal = track.length > 0 ? track[track.length - 1]!.s : 0
    distanceMeters = preserveProgress ? nextTotal * prevRatio : 0
  }

  function snapshot(): RoamingStateSnapshot {
    const totalMeters = track.length > 0 ? track[track.length - 1]!.s : 0
    const cur =
      track.length > 0
        ? sampleTrackAt(track, distanceMeters)
        : {
            segmentName: currentDoc.tunnel.name,
            chainageLabel: 'K0+000',
            insideTunnel: false,
          }
    return {
      active,
      playing,
      scope,
      hasGroup: Boolean(currentDoc.group && currentDoc.group.tunnels.length > 1),
      boreId,
      bores: getBoreOptions(),
      reversed,
      speedKmh,
      viewHeightMode,
      loop,
      distanceMeters: Math.round(distanceMeters),
      totalMeters: Math.round(totalMeters),
      progress: totalMeters > 1e-3 ? Math.max(0, Math.min(1, distanceMeters / totalMeters)) : 0,
      segmentName: cur.segmentName,
      chainageLabel: cur.chainageLabel,
      insideTunnel: cur.insideTunnel,
    }
  }

  function emitState(force = false): void {
    const now = performance.now()
    if (!force && now - lastEmitTime < 75) return
    lastEmitTime = now
    onStateChange?.(snapshot())
  }

  function applyCameraAtCurrentDistance(): void {
    if (disposed || viewer.isDestroyed() || track.length < 2) return
    const eyeHeight = resolveEyeHeight(viewHeightMode)
    const cur = sampleTrackAt(track, distanceMeters)
    const ahead = sampleTrackAt(track, distanceMeters + LOOK_AHEAD_METERS)

    Ellipsoid.WGS84.geodeticSurfaceNormal(cur.position, scratchUp)
    Cartesian3.add(
      cur.position,
      Cartesian3.multiplyByScalar(scratchUp, eyeHeight, new Cartesian3()),
      scratchEye,
    )

    const aheadUp = Ellipsoid.WGS84.geodeticSurfaceNormal(ahead.position, new Cartesian3())
    Cartesian3.add(
      ahead.position,
      Cartesian3.multiplyByScalar(aheadUp, Math.max(0.8, eyeHeight - 0.35), new Cartesian3()),
      scratchTarget,
    )

    Transforms.eastNorthUpToFixedFrame(scratchEye, Ellipsoid.WGS84, scratchEnu)
    Matrix4.inverse(scratchEnu, scratchInvEnu)
    Matrix4.multiplyByPoint(scratchInvEnu, scratchTarget, scratchLocalDir)

    const horiz = Math.hypot(scratchLocalDir.x, scratchLocalDir.y)
    if (horiz < 1e-4) return
    const heading = Math.atan2(scratchLocalDir.x, scratchLocalDir.y)
    const pitch = Math.atan2(scratchLocalDir.z, horiz)

    viewer.camera.setView({
      destination: scratchEye,
      orientation: { heading, pitch, roll: 0 },
    })
    onCameraMoved?.(Cartesian3.clone(scratchTarget))
    viewer.scene.requestRender()
  }

  function stopLoop(): void {
    if (rafId !== null) {
      cancelAnimationFrame(rafId)
      rafId = null
    }
  }

  function stepFrame(now: number): void {
    if (disposed || !active || !playing || viewer.isDestroyed()) {
      rafId = null
      return
    }
    const dt = Math.min(Math.max(0, (now - lastFrameTime) / 1000), 0.08)
    lastFrameTime = now

    const total = track.length > 0 ? track[track.length - 1]!.s : 0
    if (total <= 1e-3) {
      playing = false
      stopLoop()
      emitState(true)
      return
    }

    const nextS = distanceMeters + (speedKmh / 3.6) * dt
    if (nextS >= total) {
      if (loop) {
        distanceMeters = nextS % total
      } else {
        distanceMeters = total
        playing = false
        applyCameraAtCurrentDistance()
        stopLoop()
        emitState(true)
        return
      }
    } else {
      distanceMeters = nextS
    }

    applyCameraAtCurrentDistance()
    emitState(false)
    rafId = requestAnimationFrame(stepFrame)
  }

  function startLoop(): void {
    stopLoop()
    lastFrameTime = performance.now()
    rafId = requestAnimationFrame(stepFrame)
  }

  rebuildTrack(false)

  return {
    setDocument(doc: TunnelSceneDocument) {
      currentDoc = doc
      rebuildTrack(active)
      if (active) {
        applyCameraAtCurrentDistance()
      }
      emitState(true)
    },
    isActive: () => active,
    isPlaying: () => active && playing,
    getState: snapshot,
    start(opts = {}) {
      if (disposed || viewer.isDestroyed()) return
      if (opts.scope !== undefined) scope = opts.scope
      if (opts.boreId !== undefined) boreId = opts.boreId
      if (opts.speedKmh !== undefined) speedKmh = Math.max(20, Math.min(240, opts.speedKmh))
      if (opts.viewHeightMode !== undefined) viewHeightMode = opts.viewHeightMode
      if (opts.loop !== undefined) loop = opts.loop
      if (opts.reversed !== undefined) {
        reversed = opts.reversed
      } else if (!active) {
        const targetBore = getBoreOptions().find(b => b.id === boreId) ?? getBoreOptions()[0]
        if (targetBore) {
          boreId = targetBore.id
          reversed = targetBore.direction === 'downbound'
        }
      }

      const wasActive = active
      active = true
      playing = true
      rebuildTrack(wasActive)
      if (!wasActive) distanceMeters = 0
      applyCameraAtCurrentDistance()
      startLoop()
      emitState(true)
    },
    pause() {
      if (!active || !playing) return
      playing = false
      stopLoop()
      emitState(true)
    },
    resume() {
      if (!active || playing) return
      const total = track.length > 0 ? track[track.length - 1]!.s : 0
      if (distanceMeters >= total - 0.5) {
        distanceMeters = 0
      }
      playing = true
      applyCameraAtCurrentDistance()
      startLoop()
      emitState(true)
    },
    togglePlay() {
      if (!active) {
        this.start()
      } else if (playing) {
        this.pause()
      } else {
        this.resume()
      }
    },
    stop() {
      if (!active) return
      active = false
      playing = false
      stopLoop()
      emitState(true)
    },
    setSpeed(nextKmh: number) {
      speedKmh = Math.max(20, Math.min(240, Math.round(nextKmh)))
      emitState(true)
    },
    setProgress(ratio: number) {
      const clamped = Math.max(0, Math.min(1, ratio))
      const total = track.length > 0 ? track[track.length - 1]!.s : 0
      distanceMeters = total * clamped
      if (active) {
        applyCameraAtCurrentDistance()
      }
      emitState(true)
    },
    setBore(nextBoreId: string) {
      const target = getBoreOptions().find(b => b.id === nextBoreId)
      if (!target) return
      boreId = target.id
      reversed = target.direction === 'downbound'
      rebuildTrack(true)
      if (active) {
        applyCameraAtCurrentDistance()
      }
      emitState(true)
    },
    setScope(nextScope: RoamingScope) {
      if (scope === nextScope) return
      scope = nextScope
      rebuildTrack(false)
      if (active) {
        applyCameraAtCurrentDistance()
      }
      emitState(true)
    },
    setReversed(nextReversed: boolean) {
      if (reversed === nextReversed) return
      reversed = nextReversed
      const total = track.length > 0 ? track[track.length - 1]!.s : 0
      const mirroredRatio = total > 1e-3 ? 1 - Math.max(0, Math.min(1, distanceMeters / total)) : 0
      rebuildTrack(false)
      const nextTotal = track.length > 0 ? track[track.length - 1]!.s : 0
      distanceMeters = nextTotal * mirroredRatio
      if (active) {
        applyCameraAtCurrentDistance()
      }
      emitState(true)
    },
    setViewHeightMode(mode: RoamingViewHeightMode) {
      viewHeightMode = mode
      if (active) {
        applyCameraAtCurrentDistance()
      }
      emitState(true)
    },
    setLoop(nextLoop: boolean) {
      loop = nextLoop
      emitState(true)
    },
    dispose() {
      disposed = true
      active = false
      playing = false
      stopLoop()
    },
  }
}
