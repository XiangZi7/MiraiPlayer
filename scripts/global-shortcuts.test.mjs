import assert from 'node:assert/strict'
import test from 'node:test'
import { captureGlobalShortcut, readGlobalShortcuts } from '../src/services/player/global-shortcuts.ts'

test('全局快捷键默认关闭，存量偏好损坏时仍可打开设置', () => {
  assert.equal(readGlobalShortcuts('').enabled, false)
  assert.equal(readGlobalShortcuts('bad json').enabled, false)
  assert.deepEqual(readGlobalShortcuts(JSON.stringify({
    enabled: true, toggle: 'Ctrl+Shift+F12', previous: 'Alt+A', next: '', show: 'A',
  })), { enabled: true, toggle: 'Ctrl+Shift+F12', previous: 'Alt+A', next: '', show: 'Ctrl+Alt+M' })
})

test('录入只接收有修饰键的受支持组合，避免拦截普通输入和 AltGr', () => {
  const event = { ctrlKey: true, altKey: true, shiftKey: false, metaKey: false,
    code: 'KeyK', getModifierState: () => false }
  assert.equal(captureGlobalShortcut(event), 'Ctrl+Alt+K')
  assert.equal(captureGlobalShortcut({ ...event, code: 'Digit2', shiftKey: true }), 'Ctrl+Alt+Shift+2')
  assert.equal(captureGlobalShortcut({ ...event, ctrlKey: false, altKey: false }), undefined)
  assert.equal(captureGlobalShortcut({ ...event, metaKey: true }), undefined)
  assert.equal(captureGlobalShortcut({ ...event, getModifierState: name => name === 'AltGraph' }), undefined)
  assert.equal(captureGlobalShortcut({ ...event, code: 'Tab' }), undefined)
})
