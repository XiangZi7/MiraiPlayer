import assert from 'node:assert/strict'
import test from 'node:test'
import { mergeAutostartStatus } from '../src/services/player/autostart.ts'

test('从 Windows 读取实际状态，初始开关没有预设值', () => {
  const loading = { status: 'loading', active: null, selected: null }
  assert.deepEqual(mergeAutostartStatus(loading, true), { status: 'ready', active: true, selected: true })
  assert.deepEqual(mergeAutostartStatus(loading, null), { status: 'unavailable', active: null, selected: null })
})

test('刷新系统状态时保留尚未应用的选择，系统自行生效时解除草稿', () => {
  const initial = { status: 'ready', active: false, selected: false }
  assert.equal(mergeAutostartStatus(initial, true).selected, true)
  const draft = { ...initial, selected: true }
  assert.deepEqual(mergeAutostartStatus(draft, false), draft)
  assert.deepEqual(mergeAutostartStatus(draft, true), { status: 'ready', active: true, selected: true })
})
