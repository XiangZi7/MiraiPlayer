import assert from 'node:assert/strict'
import test from 'node:test'
import { replayGainScale } from '../src/services/player/replay-gain.ts'

test('仅在曲目增益、峰值成对有效时应用 ReplayGain', () => {
  assert.equal(replayGainScale({ gainDb: -6, peak: 0.7 }), 10 ** -0.3)
  for (const tags of [undefined, {}, { gainDb: 8 }, { gainDb: 8, peak: 0 }, { gainDb: 8, peak: Infinity }, { gainDb: 61, peak: 0.2 }])
    assert.equal(replayGainScale(tags), 1)
})

test('正增益和衰减都有边界，并按标签峰值预留余量', () => {
  assert.equal(replayGainScale({ gainDb: 20, peak: 0.1 }), 10 ** 0.3)
  assert.equal(replayGainScale({ gainDb: -45, peak: 0.1 }), 10 ** -1.2)
  assert.equal(replayGainScale({ gainDb: 6, peak: 0.95 }), 0.98 / 0.95)
})
