import assert from 'node:assert/strict'
import test from 'node:test'
import { createWaveformPeaks } from '../src/services/player/waveform-peaks.ts'

test('整曲波形保留各声道的真实振幅和静音', () => {
  const channels = [
    new Float32Array([0, 0.25, -0.5]),
    new Float32Array([0, -0.75, 0.5]),
  ]
  const data = {
    length: 3,
    numberOfChannels: channels.length,
    getChannelData: channel => channels[channel],
  }
  assert.deepEqual([...createWaveformPeaks(data)], [0, 0.75, 0.5])
})

test('长音频限量输出且保留起点到末尾的瞬态', () => {
  const samples = new Float32Array(4801)
  samples[0] = -0.5
  samples[201] = 0.75
  samples[samples.length - 1] = -0.875
  const peaks = createWaveformPeaks({
    length: samples.length,
    numberOfChannels: 1,
    getChannelData: () => samples,
  })
  assert.equal(peaks.length, 2400)
  assert.equal(peaks[0], 0.5)
  assert.equal(peaks[100], 0.75)
  assert.equal(peaks.at(-1), 0.875)
})
