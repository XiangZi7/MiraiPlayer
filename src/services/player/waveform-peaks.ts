const waveformPointCount = 2400

// 把各声道的实际振幅压为有限个时间段，保留每段中最强的瞬态。
export function createWaveformPeaks(audio: AudioBuffer): Float32Array {
  const count = Math.min(waveformPointCount, audio.length)
  const peaks = new Float32Array(count)
  for (let channel = 0; channel < audio.numberOfChannels; channel++) {
    const samples = audio.getChannelData(channel)
    for (let point = 0; point < count; point++) {
      const start = Math.floor((point * audio.length) / count)
      const end = Math.floor(((point + 1) * audio.length) / count)
      let peak = peaks[point]!
      for (let index = start; index < end; index++) {
        peak = Math.max(peak, Math.abs(samples[index]!) || 0)
      }
      peaks[point] = Math.min(1, peak)
    }
  }
  return peaks
}
