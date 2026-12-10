import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import {
  createJiangjungouSceneDocument,
  createSceneDocumentByPreset,
  PORTAL_TITLE_IMAGE_PRESETS,
  validateSceneDocument,
} from '../src/studio/schema/defaultScene.ts'
import { computeTunnelAlignmentMetrics } from '../src/studio/geometry/alignmentMath.ts'

test('将军沟隧道预设包含真实大弯道曲线且通过全部校验', () => {
  const doc = createJiangjungouSceneDocument()
  const metrics = computeTunnelAlignmentMetrics(doc.tunnel)
  const errors = validateSceneDocument(doc)

  assert.equal(doc.id, 'studio-jiangjungou-01')
  assert.equal(doc.tunnel.name, '将军沟隧道')
  assert.equal(doc.tunnel.bores.length, 2)
  assert.equal(metrics.isCurved, true)
  assert.ok(metrics.horizontalLength > 1350 && metrics.horizontalLength < 1550, `水平弧长异常：${metrics.horizontalLength}`)
  assert.ok(Math.abs(metrics.gradePercent) <= 3.0, `平均纵坡超出常规范围：${metrics.gradePercent}%`)
  assert.ok(metrics.minCurveRadius > 200, `最小曲线半径过小：${metrics.minCurveRadius}m`)
  assert.deepEqual(errors, [], `预期零校验错误，实际：${errors.join('；')}`)
})

test('将军沟隧道预设默认启用门头图片贴图与石砌端墙纹理，且静态贴图文件存在', () => {
  const doc = createJiangjungouSceneDocument()
  assert.equal(doc.tunnel.portalArch.titleMode, 'image')
  assert.equal(doc.tunnel.portalArch.facadeTexture, 'stone_masonry')
  assert.ok(doc.tunnel.portalArch.titleImageUrl)

  const publicDir = path.resolve(process.cwd(), 'public')
  for (const preset of PORTAL_TITLE_IMAGE_PRESETS) {
    assert.ok(fs.existsSync(path.join(publicDir, preset.url)), `缺少门头贴图文件：${preset.url}`)
  }
  assert.ok(fs.existsSync(path.join(publicDir, 'textures/jiangjungou/portal-stone-wall.jpg')))
  assert.ok(fs.existsSync(path.join(publicDir, 'textures/jiangjungou/portal-concrete.jpg')))
})

test('createSceneDocumentByPreset 正确返回青山隧道群与将军沟隧道', () => {
  const qingshan = createSceneDocumentByPreset('qingshan_group')
  const jiangjungou = createSceneDocumentByPreset('jiangjungou')
  assert.equal(qingshan.id, 'studio-tunnel-group-01')
  assert.equal(jiangjungou.id, 'studio-jiangjungou-01')
})
