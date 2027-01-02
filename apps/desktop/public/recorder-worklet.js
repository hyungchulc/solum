// Hands on what comes from the microphone, about ten times a second. It runs beside the page, so a busy screen leaves no gaps.
class Recorder extends AudioWorkletProcessor {
  constructor() {
    super()
    this.size = Math.max(128, Math.round(sampleRate / 10))
    this.samples = new Float32Array(this.size)
    this.filled = 0
    /** Which channels have ever had a sound. A microphone that has one can come with a second one that stays empty, and would be half as loud with it. */
    this.used = []
    /** Another microphone comes now. */
    this.port.onmessage = () => { this.used = [] }
  }

  process([input]) {
    input.forEach((channel, at) => { this.used[at] ||= channel.some(value => value !== 0) })
    const channels = input.filter((_, at) => this.used[at])
    for (let i = 0; i < (input[0]?.length ?? 0); i++) {
      let sum = 0
      for (const channel of channels) sum += channel[i]
      this.samples[this.filled++] = channels.length ? sum / channels.length : 0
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
