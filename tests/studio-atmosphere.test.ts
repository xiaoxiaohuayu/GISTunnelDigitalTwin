import assert from 'node:assert/strict'
import test from 'node:test'
import { Cartesian3 } from 'cesium'
import {
  computeWorldLightDirection,
  getAtmospherePreset,
  STUDIO_ATMOSPHERE_PRESETS,
  type StudioAtmosphereMode,
} from '../src/studio/engine/studioAtmosphere.ts'

test('STUDIO_ATMOSPHERE_PRESETS exposes six independent modes: sunny, sunset, night, fog, rain, snow', () => {
  const modes = STUDIO_ATMOSPHERE_PRESETS.map(p => p.value)
  assert.deepEqual(modes, ['sunny', 'sunset', 'night', 'fog', 'rain', 'snow'])

  const labels = STUDIO_ATMOSPHERE_PRESETS.map(p => p.label)
  assert.deepEqual(labels, ['晴天', '黄昏', '夜间', '大雾', '下雨', '下雪'])

  // 晴天关闭洞口路灯，黄昏/夜间/大雾/下雨/下雪开启洞口路灯以贴合公路隧道运行规范
  assert.equal(getAtmospherePreset('sunny').streetLightsOn, false)
  assert.equal(getAtmospherePreset('sunset').streetLightsOn, true)
  assert.equal(getAtmospherePreset('night').streetLightsOn, true)
  assert.equal(getAtmospherePreset('fog').streetLightsOn, true)
  assert.equal(getAtmospherePreset('rain').streetLightsOn, true)
  assert.equal(getAtmospherePreset('snow').streetLightsOn, true)

  // 仅夜间切换暗色桩号牌，其余五种环境保持高对比日间桩号牌
  assert.equal(getAtmospherePreset('night').markersDaylight, false)
  for (const mode of ['sunny', 'sunset', 'fog', 'rain', 'snow'] as const) {
    assert.equal(getAtmospherePreset(mode).markersDaylight, true)
  }
})

test('computeWorldLightDirection returns unit-length world vector for every atmosphere preset', () => {
  const origin = Cartesian3.fromDegrees(104.0668, 30.5728, 520)
  const modes: StudioAtmosphereMode[] = ['sunny', 'sunset', 'night', 'fog', 'rain', 'snow']
  for (const mode of modes) {
    const preset = getAtmospherePreset(mode)
    const dir = computeWorldLightDirection(origin, preset.sunDirectionEnu)
    const mag = Cartesian3.magnitude(dir)
    assert.ok(Math.abs(mag - 1) < 1e-6, `expected unit vector for ${mode}, got magnitude ${mag}`)
  }
})
