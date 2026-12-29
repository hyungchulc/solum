// Hands on what comes from the microphone, about ten times a second. It runs beside the page, so a busy screen leaves no gaps.
class Recorder extends AudioWorkletProcessor {
  constructor() {
    super()
    this.size = Math.max(128, Math.round(sampleRate / 10))
    this.samples = new Float32Array(this.size)
    this.filled = 0
  }

  process([input]) {
    const channels = input.length
    for (let i = 0; channels && i < input[0].length; i++) {
      let sum = 0
      for (let channel = 0; channel < channels; channel++) sum += input[channel][i]
      this.samples[this.filled++] = sum / channels
      if (this.filled === this.size) {
        this.port.postMessage(this.samples, [this.samples.buffer])
        this.samples = new Float32Array(this.size)
        this.filled = 0
      }
    }
    return true
  }
}

registerProcessor('recorder', Recorder)
