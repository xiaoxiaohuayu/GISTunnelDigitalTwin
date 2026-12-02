/**
 * 隧道数字孪生实时联动协议与运行态合并器（纯函数、零 DOM/Cesium 依赖，可直接单测）
 *
 * 设计目标：
 * - 统一 WebSocket 与 BroadcastChannel 的消息信封，业务层不感知传输协议；
 * - 配置态（TunnelSceneDocument）与运行态（TunnelRuntimeOverlay）严格分离：
 *   实时控制指令只更新运行态覆盖层，不污染编辑器的持久化工程配置；
 * - 支持单设备控制、按洞筒/类型群控、设施控制、六态天气联动、一键应急预案、
 *   3D 镜头定位（camera.focus）、状态快照与指令回执。
 */
import type { StudioAtmosphereMode } from '../engine/studioAtmosphere'
import type { DeviceKind, DeviceRuntimeParams, TunnelDeviceItem } from '../devices/deviceSchema'
import type { TunnelFacilityItem, TunnelSceneDocument } from '../schema/tunnelSchema'

export type TunnelScenarioId = 'normal' | 'fire_smoke' | 'heavy_fog' | 'night_energy'
export type RealtimeCameraPreset = 'overview' | 'start_portal' | 'end_portal' | 'interior'

export interface RealtimeFocusTarget {
  readonly targetType: 'device' | 'facility' | 'preset'
  readonly targetId?: string
  readonly preset?: RealtimeCameraPreset
  readonly title: string
  readonly subtitle?: string
}

export interface TunnelScenarioMeta {
  readonly id: TunnelScenarioId
  readonly label: string
  readonly description: string
  readonly tone: 'normal' | 'danger' | 'warn' | 'info'
}

export const TUNNEL_SCENARIOS: readonly TunnelScenarioMeta[] = [
  {
    id: 'normal',
    label: '常态通行',
    description: '晴天、绿灯绿箭、情报板畅通提示、风机常态正转、照明标准亮度',
    tone: 'normal',
  },
  {
    id: 'fire_smoke',
    label: '火灾排烟联动',
    description: '情报板红字滚动告警、红灯红叉禁行、风机 1600rpm 高速排烟、照明 180% 全开、卷帘门联动',
    tone: 'danger',
  },
  {
    id: 'heavy_fog',
    label: '洞口团雾预警',
    description: '切换大雾天气、情报板团雾减速滚动提示、洞口路灯 180% 与加强照明 150% 全亮',
    tone: 'warn',
  },
  {
    id: 'night_energy',
    label: '夜间节能巡航',
    description: '切换夜间模式、洞口路灯开启、洞内基本照明 65% 节能、风机 600rpm 低速运行',
    tone: 'info',
  },
] as const

export interface RealtimeSourceMeta {
  readonly clientId: string
  readonly role: 'preview' | 'control' | 'server'
}

export interface DevicePatchCommand {
  readonly type: 'device.patch'
  readonly commandId: string
  readonly timestamp: number
  readonly source: RealtimeSourceMeta
  readonly deviceId?: string
  readonly deviceCode?: string
  readonly patch: Partial<DeviceRuntimeParams>
  readonly visible?: boolean
  readonly autoFocus?: boolean
  readonly statusText?: string
}

export interface DeviceBatchCommand {
  readonly type: 'device.batch'
  readonly commandId: string
  readonly timestamp: number
  readonly source: RealtimeSourceMeta
  readonly boreId?: string
  readonly kind?: DeviceKind
  readonly patch: Partial<DeviceRuntimeParams>
  readonly autoFocus?: boolean
}

export interface FacilityPatchCommand {
  readonly type: 'facility.patch'
  readonly commandId: string
  readonly timestamp: number
  readonly source: RealtimeSourceMeta
  readonly facilityId: string
  readonly patch: Partial<TunnelFacilityItem>
  readonly autoFocus?: boolean
}

export interface AtmosphereSetCommand {
  readonly type: 'atmosphere.set'
  readonly commandId: string
  readonly timestamp: number
  readonly source: RealtimeSourceMeta
  readonly mode: StudioAtmosphereMode
  readonly autoFocus?: boolean
}

export interface ScenarioTriggerCommand {
  readonly type: 'scenario.trigger'
  readonly commandId: string
  readonly timestamp: number
  readonly source: RealtimeSourceMeta
  readonly scenario: TunnelScenarioId
  readonly boreId?: string
  readonly autoFocus?: boolean
}

export interface CameraFocusCommand {
  readonly type: 'camera.focus'
  readonly commandId: string
  readonly timestamp: number
  readonly source: RealtimeSourceMeta
  readonly targetType: 'device' | 'facility' | 'preset'
  readonly targetId?: string
  readonly preset?: RealtimeCameraPreset
  readonly statusText?: string
}

export interface RuntimeResetCommand {
  readonly type: 'runtime.reset'
  readonly commandId: string
  readonly timestamp: number
  readonly source: RealtimeSourceMeta
}

export interface StateRequestMessage {
  readonly type: 'state.request'
  readonly timestamp: number
  readonly source: RealtimeSourceMeta
}

export interface TunnelRuntimeState {
  atmosphere: StudioAtmosphereMode
  activeScenario: TunnelScenarioId
  deviceOverrides: Record<string, Partial<DeviceRuntimeParams>>
  deviceVisibility: Record<string, boolean>
  facilityOverrides: Record<string, Partial<TunnelFacilityItem>>
}

export interface StateSnapshotMessage {
  readonly type: 'state.snapshot'
  readonly timestamp: number
  readonly source: RealtimeSourceMeta
  readonly state: TunnelRuntimeState
}

export interface CommandAckMessage {
  readonly type: 'command.ack'
  readonly commandId: string
  readonly timestamp: number
  readonly source: RealtimeSourceMeta
  readonly ok: boolean
  readonly summary: string
}

export type TunnelControlCommand =
  | DevicePatchCommand
  | DeviceBatchCommand
  | FacilityPatchCommand
  | AtmosphereSetCommand
  | ScenarioTriggerCommand
  | CameraFocusCommand
  | RuntimeResetCommand

export type TunnelRealtimeMessage =
  | TunnelControlCommand
  | StateRequestMessage
  | StateSnapshotMessage
  | CommandAckMessage

export function createInitialRuntimeState(): TunnelRuntimeState {
  return {
    atmosphere: 'sunny',
    activeScenario: 'normal',
    deviceOverrides: {},
    deviceVisibility: {},
    facilityOverrides: {},
  }
}

export function createCommandId(prefix = 'cmd'): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
}

export function isTunnelRealtimeMessage(raw: unknown): raw is TunnelRealtimeMessage {
  if (!raw || typeof raw !== 'object') return false
  const rec = raw as Record<string, unknown>
  return (
    typeof rec.type === 'string' &&
    typeof rec.timestamp === 'number' &&
    rec.source !== null &&
    typeof rec.source === 'object'
  )
}

function mergeDevicePatch(
  overrides: Record<string, Partial<DeviceRuntimeParams>>,
  deviceId: string,
  patch: Partial<DeviceRuntimeParams>,
): Record<string, Partial<DeviceRuntimeParams>> {
  return {
    ...overrides,
    [deviceId]: {
      ...(overrides[deviceId] ?? {}),
      ...patch,
    },
  }
}

/**
 * 将一条实时控制指令纯函数式地应用到运行态覆盖层，返回新状态、执行摘要与 3D 定位目标
 */
export function applyRealtimeCommand(
  baseDoc: TunnelSceneDocument,
  current: TunnelRuntimeState,
  command: TunnelControlCommand,
): {
  nextState: TunnelRuntimeState
  ok: boolean
  summary: string
  focusTarget?: RealtimeFocusTarget
} {
  const devices = baseDoc.devices ?? []

  switch (command.type) {
    case 'camera.focus': {
      if (command.targetType === 'device' && command.targetId) {
        const target = devices.find(d => d.id === command.targetId)
        if (!target) {
          return { nextState: current, ok: false, summary: `未找到要定位的设备（${command.targetId}）` }
        }
        return {
          nextState: current,
          ok: true,
          summary: `已定位至 ${target.name}（${target.code}）`,
          focusTarget: {
            targetType: 'device',
            targetId: target.id,
            title: `${target.name} (${target.code})`,
            subtitle: command.statusText ?? '3D 视角已锁定',
          },
        }
      }
      if (command.targetType === 'facility' && command.targetId) {
        const target = baseDoc.facilities.find(f => f.id === command.targetId)
        if (!target) {
          return { nextState: current, ok: false, summary: `未找到要定位的设施（${command.targetId}）` }
        }
        return {
          nextState: current,
          ok: true,
          summary: `已定位至设施「${target.name}」`,
          focusTarget: {
            targetType: 'facility',
            targetId: target.id,
            title: target.name,
            subtitle: command.statusText ?? '3D 视角已锁定',
          },
        }
      }
      const preset = command.preset ?? 'overview'
      return {
        nextState: current,
        ok: true,
        summary: `已切换 3D 视角预设（${preset}）`,
        focusTarget: {
          targetType: 'preset',
          preset,
          title: '视角切换',
        },
      }
    }

    case 'device.patch': {
      const target = devices.find(
        d =>
          (command.deviceId && d.id === command.deviceId) ||
          (command.deviceCode && d.code === command.deviceCode),
      )
      if (!target) {
        return {
          nextState: current,
          ok: false,
          summary: `未找到目标设备（${command.deviceCode ?? command.deviceId ?? 'unknown'}）`,
        }
      }
      const nextOverrides = mergeDevicePatch(current.deviceOverrides, target.id, command.patch)
      const nextVisibility =
        command.visible !== undefined
          ? { ...current.deviceVisibility, [target.id]: command.visible }
          : current.deviceVisibility
      return {
        nextState: {
          ...current,
          deviceOverrides: nextOverrides,
          deviceVisibility: nextVisibility,
        },
        ok: true,
        summary: `已更新设备 ${target.name}（${target.code}）`,
        focusTarget: {
          targetType: 'device',
          targetId: target.id,
          title: `${target.name} (${target.code})`,
          subtitle: command.statusText ?? '实时联动已更新',
        },
      }
    }

    case 'device.batch': {
      const matched = devices.filter(
        d =>
          (!command.boreId || d.boreId === command.boreId) &&
          (!command.kind || d.kind === command.kind),
      )
      if (matched.length === 0) {
        return { nextState: current, ok: false, summary: '群控条件未匹配到任何设备' }
      }
      let nextOverrides = { ...current.deviceOverrides }
      for (const dev of matched) {
        nextOverrides = mergeDevicePatch(nextOverrides, dev.id, command.patch)
      }
      const first = matched[0]!
      const isPortalKind = command.kind === 'streetlight' || command.kind === 'traffic_signal'
      return {
        nextState: { ...current, deviceOverrides: nextOverrides },
        ok: true,
        summary: `已群控 ${matched.length} 台设备`,
        focusTarget: isPortalKind
          ? { targetType: 'preset', preset: 'start_portal', title: '洞口群控视角' }
          : {
              targetType: 'device',
              targetId: first.id,
              title: `${first.name} 等 ${matched.length} 台`,
              subtitle: '群控指令已生效',
            },
      }
    }

    case 'facility.patch': {
      const target = baseDoc.facilities.find(f => f.id === command.facilityId)
      if (!target) {
        return { nextState: current, ok: false, summary: `未找到目标设施（${command.facilityId}）` }
      }
      return {
        nextState: {
          ...current,
          facilityOverrides: {
            ...current.facilityOverrides,
            [target.id]: {
              ...(current.facilityOverrides[target.id] ?? {}),
              ...command.patch,
            },
          },
        },
        ok: true,
        summary: `已更新设施 ${target.name}`,
        focusTarget: {
          targetType: 'facility',
          targetId: target.id,
          title: target.name,
          subtitle: '设施状态已更新',
        },
      }
    }

    case 'atmosphere.set': {
      return {
        nextState: { ...current, atmosphere: command.mode },
        ok: true,
        summary: `已切换环境天气为 ${command.mode}`,
        focusTarget: {
          targetType: 'preset',
          preset: 'start_portal',
          title: '洞口实景天气视角',
        },
      }
    }

    case 'runtime.reset': {
      return {
        nextState: createInitialRuntimeState(),
        ok: true,
        summary: '已重置全部运行态覆盖，恢复编辑器基准状态',
      }
    }

    case 'scenario.trigger': {
      let nextOverrides = { ...current.deviceOverrides }
      let nextAtmosphere: StudioAtmosphereMode = current.atmosphere
      const scopedDevices = command.boreId
        ? devices.filter(d => d.boreId === command.boreId)
        : devices

      if (command.scenario === 'normal') {
        return {
          nextState: createInitialRuntimeState(),
          ok: true,
          summary: '已切换「常态通行」预案并恢复默认运行态',
          focusTarget: { targetType: 'preset', preset: 'overview', title: '常态全景视角' },
        }
      }

      if (command.scenario === 'fire_smoke') {
        for (const dev of scopedDevices) {
          if (dev.kind === 'vms') {
            nextOverrides = mergeDevicePatch(nextOverrides, dev.id, {
              vmsEnabled: true,
              vmsText: '洞内火情应急排烟 请立即靠边撤离',
              vmsColor: '#ff3b30',
              vmsDots: true,
              vmsScroll: 'left',
              vmsSpeed: 85,
            })
          } else if (dev.kind === 'lane_indicator') {
            nextOverrides = mergeDevicePatch(nextOverrides, dev.id, { laneState: 'closed' })
          } else if (dev.kind === 'traffic_signal') {
            nextOverrides = mergeDevicePatch(nextOverrides, dev.id, { signalState: 'red' })
          } else if (dev.kind === 'jet_fan') {
            nextOverrides = mergeDevicePatch(nextOverrides, dev.id, {
              enabled: true,
              fanDirection: 'forward',
              fanSpeed: 1600,
            })
          } else if (dev.kind === 'basic_light' || dev.kind === 'enhanced_light') {
            nextOverrides = mergeDevicePatch(nextOverrides, dev.id, {
              enabled: true,
              lightIntensity: 1.8,
            })
          } else if (dev.kind === 'pedestrian_shutter') {
            nextOverrides = mergeDevicePatch(nextOverrides, dev.id, {
              shutterOpenRatio: 100,
              shutterOpen: true,
            })
          } else if (dev.kind === 'vehicle_shutter') {
            nextOverrides = mergeDevicePatch(nextOverrides, dev.id, {
              shutterOpenRatio: 0,
              shutterOpen: false,
            })
          }
        }
        return {
          nextState: {
            ...current,
            activeScenario: 'fire_smoke',
            deviceOverrides: nextOverrides,
          },
          ok: true,
          summary: `已启动「火灾排烟联动」预案（影响 ${scopedDevices.length} 台设备）`,
          focusTarget: { targetType: 'preset', preset: 'interior', title: '洞内火灾排烟视角' },
        }
      }

      if (command.scenario === 'heavy_fog') {
        nextAtmosphere = 'fog'
        for (const dev of scopedDevices) {
          if (dev.kind === 'vms') {
            nextOverrides = mergeDevicePatch(nextOverrides, dev.id, {
              vmsEnabled: true,
              vmsText: '洞口山区团雾 能见度低 请开雾灯限速 60',
              vmsColor: '#ffb000',
              vmsDots: true,
              vmsScroll: 'left',
              vmsSpeed: 65,
            })
          } else if (dev.kind === 'streetlight') {
            nextOverrides = mergeDevicePatch(nextOverrides, dev.id, {
              enabled: true,
              lightIntensity: 1.8,
            })
          } else if (dev.kind === 'enhanced_light') {
            nextOverrides = mergeDevicePatch(nextOverrides, dev.id, {
              enabled: true,
              lightIntensity: 1.5,
            })
          }
        }
        return {
          nextState: {
            ...current,
            atmosphere: nextAtmosphere,
            activeScenario: 'heavy_fog',
            deviceOverrides: nextOverrides,
          },
          ok: true,
          summary: '已启动「洞口团雾预警」预案（切换大雾并点亮洞口诱导照明）',
          focusTarget: { targetType: 'preset', preset: 'start_portal', title: '洞口团雾视角' },
        }
      }

      nextAtmosphere = 'night'
      for (const dev of scopedDevices) {
        if (dev.kind === 'streetlight') {
          nextOverrides = mergeDevicePatch(nextOverrides, dev.id, {
            enabled: true,
            lightIntensity: 1.25,
          })
        } else if (dev.kind === 'basic_light') {
          nextOverrides = mergeDevicePatch(nextOverrides, dev.id, {
            enabled: true,
            lightIntensity: 0.65,
          })
        } else if (dev.kind === 'jet_fan') {
          nextOverrides = mergeDevicePatch(nextOverrides, dev.id, {
            enabled: true,
            fanDirection: 'forward',
            fanSpeed: 600,
          })
        }
      }
      return {
        nextState: {
          ...current,
          atmosphere: nextAtmosphere,
          activeScenario: 'night_energy',
          deviceOverrides: nextOverrides,
        },
        ok: true,
        summary: '已启动「夜间节能巡航」预案（夜间模式 + 节能照明与低速通风）',
        focusTarget: { targetType: 'preset', preset: 'start_portal', title: '夜间洞口照明视角' },
      }
    }
  }
}

/**
 * 将运行态覆盖层无损叠加到编辑器基准文档上，供 3D 实景预览渲染（不修改基准配置）
 */
export function resolveEffectiveSceneDocument(
  baseDoc: TunnelSceneDocument,
  runtimeState: TunnelRuntimeState,
): TunnelSceneDocument {
  const hasDeviceOverrides =
    Object.keys(runtimeState.deviceOverrides).length > 0 ||
    Object.keys(runtimeState.deviceVisibility).length > 0
  const hasFacilityOverrides = Object.keys(runtimeState.facilityOverrides).length > 0

  if (!hasDeviceOverrides && !hasFacilityOverrides) {
    return baseDoc
  }

  const nextDevices: TunnelDeviceItem[] = (baseDoc.devices ?? []).map(dev => {
    const patch = runtimeState.deviceOverrides[dev.id]
    const visOverride = runtimeState.deviceVisibility[dev.id]
    if (!patch && visOverride === undefined) return dev
    return {
      ...dev,
      ...(visOverride !== undefined ? { visible: visOverride } : {}),
      params: {
        ...(dev.params ?? {}),
        ...(patch ?? {}),
      },
    }
  })

  const nextFacilities: TunnelFacilityItem[] = baseDoc.facilities.map(fac => {
    const patch = runtimeState.facilityOverrides[fac.id]
    if (!patch) return fac
    return { ...fac, ...patch } as TunnelFacilityItem
  })

  return {
    ...baseDoc,
    devices: nextDevices,
    facilities: nextFacilities,
  }
}
