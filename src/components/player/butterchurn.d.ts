declare module 'butterchurn' {
  interface Visualizer {
    connectAudio(source: AudioNode): void
    loadPreset(preset: object, blendTime: number): void
    setRendererSize(width: number, height: number): void
    render(): void
  }

  interface Butterchurn {
    createVisualizer(
      context: AudioContext,
      canvas: HTMLCanvasElement,
      options: {
        width: number
        height: number
        pixelRatio: number
        textureRatio: number
        meshWidth: number
        meshHeight: number
      }
    ): Visualizer
  }

  const butterchurn: Butterchurn | { default: Butterchurn }
  export default butterchurn
}
