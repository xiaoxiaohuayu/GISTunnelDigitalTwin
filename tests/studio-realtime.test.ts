import assert from 'node:assert/strict'
import test from 'node:test'
import type { TunnelSceneDocument } from '../src/studio/schema/tunnelSchema.ts'
import {
  applyRealtimeCommand,
  createInitialRuntimeState,
  resolveEffectiveSceneDocument,
} from '../src/studio/realtime/realtimeProtocol.ts'

const SRC = { clientId: 'control-test', role: 'control' as const }

function createFixtureDoc(): TunnelSceneDocument {
  return {
    schemaVersion: 2,
    updatedAt: '2026-12-02T00:00:00Z',
    tunnel: {
      name: '青山隧道',
      startPoint: { longitude: 104.06, latitude: 30.57, elevation: 500 },
      endPoint: { longitude: 104.07, latitude: 30.57, elevation: 505 },
      portalArch: { textColor: '#e8eddf' },
      bores: [
        {
          id: 'bore-up',
          name: '上行洞',
          direction: 'up',
          laneCount: 2,
          laneWidth: 3.75,
          lateralOffset: -12,
          startChainage: 10000,
          startPortalName: '青山隧道',
          endPortalName: '青山隧道',
        },
      ],
    },
    wall: { visible: true, opacity: 1 },
    facilities: [
      {
        id: 'fac-sign-1',
        type: 'portal_sign',
        name: '起点入口标牌',
        visible: true,
        boreId: 'bore-up',
        portalEnd: 'start',
        offsetFromPortal: 12,
        mountType: 'cantilever',
        title: '青山隧道',
        lengthText: '1000m',
        backgroundColor: '#006837',
        textColor: '#ffffff',
      },
    ],
    devices: [
      {
        id: 'dev-jf-1',
        kind: 'jet_fan',
        name: '射流风机 #1',
        code: 'JF-001',
        visible: true,
        boreId: 'bore-up',
        station: 120,
        lateralOffset: -1.6,
        heightOffset: 6.25,
        heading: 0,
        scale: 1,
        params: { enabled: true, fanDirection: 'forward', fanSpeed: 1000 },
      },
      {
        id: 'dev-bl-1',
        kind: 'basic_light',
        name: '基本照明 #1',
        code: 'BL-001',
        visible: true,
        boreId: 'bore-up',
        station: 80,
        lateralOffset: -4.5,
        heightOffset: 4.65,
        heading: 0,
        scale: 1,
        params: { enabled: true, lightIntensity: 1.0 },
      },
      {
        id: 'dev-vms-1',
        kind: 'vms',
        name: '可变情报板 #1',
        code: 'VMS-001',
        visible: true,
        boreId: 'bore-up',
        station: 160,
        lateralOffset: 0,
        heightOffset: 0,
        heading: 0,
        scale: 1,
        params: { vmsText: '隧道畅通', vmsColor: '#ffb000', vmsScroll: 'none' },
      },
    ],
  }
}

test('device.patch and device.batch update runtime overrides without mutating base scene document', () => {
  const baseDoc = createFixtureDoc()
  let state = createInitialRuntimeState()

  const r1 = applyRealtimeCommand(baseDoc, state, {
    type: 'device.patch',
    commandId: 'c1',
    timestamp: Date.now(),
    source: SRC,
    deviceCode: 'JF-001',
    patch: { enabled: true, fanDirection: 'reverse', fanSpeed: 1500 },
  })
  assert.equal(r1.ok, true)
  state = r1.nextState

  const effective = resolveEffectiveSceneDocument(baseDoc, state)
  const effectiveFan = (effective.devices ?? []).find(d => d.id === 'dev-jf-1')!
  assert.equal(effectiveFan.params?.fanDirection, 'reverse')
  assert.equal(effectiveFan.params?.fanSpeed, 1500)
  // 编辑器基准文档保持未被污染
  assert.equal(baseDoc.devices?.[0]?.params?.fanSpeed, 1000)

  const r2 = applyRealtimeCommand(baseDoc, state, {
    type: 'device.batch',
    commandId: 'c2',
    timestamp: Date.now(),
    source: SRC,
    kind: 'basic_light',
    patch: { enabled: true, lightIntensity: 1.6 },
  })
  assert.equal(r2.ok, true)
  const effective2 = resolveEffectiveSceneDocument(baseDoc, r2.nextState)
  const light = (effective2.devices ?? []).find(d => d.id === 'dev-bl-1')!
  assert.equal(light.params?.lightIntensity, 1.6)
})

test('scenario.trigger fire_smoke, heavy_fog and runtime.reset link atmosphere and devices cleanly', () => {
  const baseDoc = createFixtureDoc()
  let state = createInitialRuntimeState()

  const fireRes = applyRealtimeCommand(baseDoc, state, {
    type: 'scenario.trigger',
    commandId: 'c-fire',
    timestamp: Date.now(),
    source: SRC,
    scenario: 'fire_smoke',
  })
  assert.equal(fireRes.ok, true)
  state = fireRes.nextState
  assert.equal(state.activeScenario, 'fire_smoke')

  const fireDoc = resolveEffectiveSceneDocument(baseDoc, state)
  const vms = (fireDoc.devices ?? []).find(d => d.id === 'dev-vms-1')!
  assert.equal(vms.params?.vmsColor, '#ff3b30')
  assert.equal(vms.params?.vmsScroll, 'left')

  const fogRes = applyRealtimeCommand(baseDoc, state, {
    type: 'scenario.trigger',
    commandId: 'c-fog',
    timestamp: Date.now(),
    source: SRC,
    scenario: 'heavy_fog',
  })
  assert.equal(fogRes.ok, true)
  assert.equal(fogRes.nextState.atmosphere, 'fog')

  const resetRes = applyRealtimeCommand(baseDoc, fogRes.nextState, {
    type: 'runtime.reset',
    commandId: 'c-reset',
    timestamp: Date.now(),
    source: SRC,
  })
  assert.equal(resetRes.ok, true)
  assert.equal(resetRes.nextState.atmosphere, 'sunny')
  assert.equal(Object.keys(resetRes.nextState.deviceOverrides).length, 0)
})
