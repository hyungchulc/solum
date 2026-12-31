// Whether somebody speaks, from nothing but how loud it is. It runs in this window, keeps no sound, and knows no words.

/** How long one look at the sound is. Shorter than a syllable, longer than a wave of a low voice. */
const FRAME_MS = 20
/** Speech is this much louder than the room, and never quieter than `LEAST`, which is about what a silent room gives. */
const ABOVE = 3, LEAST = 0.006
/** So that the quiet end of a word is not a pause yet. */
const STAYS = 0.6
/** A click, a key or a cough is shorter. */
const SPEECH_MS = 200
/** Between two sentences of one message people wait for less than this. */
export const PAUSE_MS = 1200
/**
 * While the computer speaks. The echo cancellation of the engine takes most of its voice out of the microphone, but the rest is still
 * louder than the room, so a voice has to be four times as loud as before it spoke (12 dB), twice as far above what is heard now, and
 * there for twice as long to count.
 *
 * What this cannot do: with loud speakers beside a distant microphone, or an engine that has no echo cancellation, the rest can still be
 * louder than that, and Solum interrupts itself. The other way round, a quiet interruption is not heard. Headphones help with both. The
 * numbers are from made-up sound and not from a real room.
 */
const RAISED = 4, RAISED_ABOVE = 2 * ABOVE, RAISED_SPEECH_MS = 400
/** How long the room takes to be believed 2.7 times as loud: while nobody speaks, and while it could also be a voice. */
const LOUDER_MS = 1000, LOUDER_VOICE_MS = 6000

export const levelOf = (samples: Float32Array) => { let sum = 0; for (const value of samples) sum += value * value; return samples.length ? Math.sqrt(sum / samples.length) : 0 }

/**
 * Listens for one speaker after another. The room is what is heard while nobody speaks: it is believed at once when it gets quieter, and
 * slowly when it gets louder, also during speech. So a fan that starts counts as a voice for ten or twenty seconds and then as the room.
 * Speech has a quiet moment in all of them.
 */
export function createEar(rate: number) {
  const size = Math.max(1, Math.round(rate * FRAME_MS / 1000))
  let room = LEAST / ABOVE, before = room, voiced = 0, silent = 0, speaks = false, raised = false, stays = 0, frame = new Float32Array(size), filled = 0
  function look(level: number): 'begins' | 'ends' | undefined {
    if (stays > 0 && (stays -= FRAME_MS) <= 0) raised = false
    const over = raised ? Math.max(LEAST * RAISED, before * ABOVE * RAISED, room * RAISED_ABOVE) : Math.max(LEAST, room * ABOVE), voice = level >= over * (speaks ? STAYS : 1)
    // A room without any sound at all would never get louder again.
    room = level < room ? Math.max(LEAST / 100, room + (level - room) * 0.2) : Math.min(level, room * (1 + FRAME_MS / (voice ? LOUDER_VOICE_MS : LOUDER_MS)))
    if (!speaks) {
      voiced = voice ? voiced + FRAME_MS : Math.max(0, voiced - FRAME_MS / 2)
      if (voiced < (raised ? RAISED_SPEECH_MS : SPEECH_MS)) return
      speaks = true; silent = 0
      return 'begins'
    }
    silent = voice ? 0 : silent + FRAME_MS
    if (silent < PAUSE_MS) return
    speaks = false; voiced = 0
    return 'ends'
  }
  return {
    /** Whether somebody speaks now, with the pauses within a message. */
    speaks: () => speaks,
    /** For how long it has been quiet within what is said, or since it ended. */
    quietMs: () => silent,
    /** At most one thing happens in the tenth of a second that a microphone gives at once. */
    hear(samples: Float32Array): 'begins' | 'ends' | undefined {
      let happened: 'begins' | 'ends' | undefined
      for (let at = 0; at < samples.length;) {
        const part = samples.subarray(at, at + size - filled)
        frame.set(part, filled); filled += part.length; at += part.length
        if (filled === size) { filled = 0; happened = look(levelOf(frame)) ?? happened }
      }
      return happened
    },
    /** The computer speaks from now on, or not any more. What it said last is still in the room for a moment (`afterMs`). */
    expectEcho(speaking: boolean, afterMs = 0) {
      if (speaking && !raised) before = room
      if (speaking || afterMs <= 0) { raised = speaking; stays = 0 } else if (raised) stays = afterMs
    },
  }
}
export type Ear = ReturnType<typeof createEar>
