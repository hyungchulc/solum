import { expect, it } from 'vitest'
import { createEar, levelOf, PAUSE_MS } from './voiceEar'

const RATE = 16_000
/** What a microphone gives in tenths of a second, at a level that `at` says for each. */
function play(ear: ReturnType<typeof createEar>, ms: number, level: number | ((at: number) => number)) {
  const happened: [string, number][] = []
  for (let at = 0; at < ms; at += 100) {
    const loud = typeof level === 'number' ? level : level(at)
    const event = ear.hear(new Float32Array(RATE / 10).map((_, index) => index % 2 ? loud : -loud))
    if (event) happened.push([event, at + 100])
  }
  return happened
}
/** Words with short gaps, as people speak. */
const words = (loud: number) => (at: number) => at % 500 === 400 ? 0.002 : loud

it('hears a sentence begin and end, with the pauses of one message in it', () => {
  const ear = createEar(RATE)
  expect(play(ear, 1000, 0.001)).toEqual([])
  expect(play(ear, 2000, words(0.05))).toEqual([['begins', 200]])
  // Somebody who thinks for a second is not done.
  expect([play(ear, 1000, 0.001), ear.speaks()]).toEqual([[], true])
  expect(play(ear, 1000, words(0.05))).toEqual([])
  // The last word was over a tenth of a second before.
  expect([play(ear, 5000, 0.001), ear.speaks()]).toEqual([[['ends', PAUSE_MS - 100]], false])
})

it('takes no click, key or cough for speech', () => {
  const ear = createEar(RATE)
  for (let i = 0; i < 20; i++) { expect(play(ear, 100, 0.3)).toEqual([]); expect(play(ear, 400, 0.001)).toEqual([]) }
})

it('gets used to the room: a fan is speech for a while at most, and a voice above it counts', () => {
  const ear = createEar(RATE)
  play(ear, 1000, 0.001)
  const fan = play(ear, 30_000, 0.02)
  expect(fan.map(([event]) => event)).toEqual(['begins', 'ends'])
  expect(fan[1]![1]).toBeLessThan(20_000)
  expect(play(ear, 1000, 0.03)).toEqual([])
  expect(play(ear, 1000, 0.12)).toEqual([['begins', 200]])
  // It is quiet again, and so is a voice that would have been lost in the noise.
  play(ear, 4000, 0.001); expect(play(ear, 1000, 0.02)).toEqual([['begins', 200]])
})

it('does not end a long message because it takes it for the room', () => {
  const ear = createEar(RATE)
  expect(play(ear, 110_000, words(0.05))).toEqual([['begins', 200]])
})

it('wants a louder and longer voice while the computer speaks, also right after', () => {
  const ear = createEar(RATE)
  play(ear, 1000, 0.001); ear.expectEcho(true)
  // What is left of its own voice.
  expect(play(ear, 20_000, words(0.02))).toEqual([])
  ear.expectEcho(false, 300); expect(play(ear, 200, 0.02)).toEqual([]); play(ear, 1000, 0.001)
  expect(play(ear, 500, 0.02)).toEqual([['begins', 200]])
  play(ear, 3000, 0.001); ear.expectEcho(true)
  expect(play(ear, 300, 0.2)).toEqual([]); play(ear, 500, 0.001)
  expect(play(ear, 1000, 0.2)).toEqual([['begins', 400]])
  // Somebody speaks on in their own voice then.
  ear.expectEcho(false); expect(play(ear, 1500, words(0.03))).toEqual([]); expect(ear.speaks()).toBe(true)
})

it('hears the same in pieces of another size', () => {
  const ear = createEar(48_000)
  let events = 0
  for (let i = 0; i < 700; i++) if (ear.hear(new Float32Array(128).fill(i < 500 ? 0.1 : 0))) events++
  expect(events).toBe(1)
  expect([levelOf(new Float32Array(0)), levelOf(new Float32Array([0.5, -0.5]))]).toEqual([0, 0.5])
})
