// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { MemoryEdgeGlow } from './components/MemoryEdgeGlow'

const css = readFileSync(resolve(import.meta.dirname, 'components/memoryEdgeGlow.css'), 'utf8')

afterEach(() => cleanup())

describe('the edge glow', () => {
  it('draws four edges, each with the four colors a slot apart, and moves around the window', () => {
    const { container } = render(<MemoryEdgeGlow cornerRadius={14} className="over-timeline" active/>)
    const glow = container.querySelector('.memory-edge-glow')!
    expect(glow.className).toBe('memory-edge-glow over-timeline')
    expect(glow.getAttribute('aria-hidden')).toBe('true')
    expect(glow.getAttribute('style')).toContain('--glow-radius: 14px')
    const edges = [...glow.querySelectorAll('.memory-edge-glow-edge')]
    expect(edges.map(edge => edge.getAttribute('data-edge'))).toEqual(['top', 'right', 'bottom', 'left'])
    for (const edge of edges) expect(edge.querySelectorAll('.memory-edge-glow-band')).toHaveLength(4)
    const bands = [...glow.querySelectorAll('.memory-edge-glow-band')]
    expect(bands).toHaveLength(16)
    // The right edge is one color after the top, the bottom two, the left three; every slot goes on by one.
    expect(bands.slice(0, 4).map(band => [band.getAttribute('data-from'), band.getAttribute('data-to')])).toEqual([['0', '1'], ['1', '2'], ['2', '3'], ['3', '0']])
    expect(bands.slice(4, 8).map(band => [band.getAttribute('data-from'), band.getAttribute('data-to')])).toEqual([['1', '2'], ['2', '3'], ['3', '0'], ['0', '1']])
    expect(bands.slice(8, 12).map(band => band.getAttribute('data-from'))).toEqual(['2', '3', '0', '1'])
    expect(bands.slice(12, 16).map(band => band.getAttribute('data-from'))).toEqual(['3', '0', '1', '2'])
  })

  it('draws nothing while it is not on, and rests at no corner', () => {
    const { container } = render(<MemoryEdgeGlow active={false}/>)
    expect(container.querySelector('.memory-edge-glow')).toBeNull()
    cleanup()
    const resting = render(<MemoryEdgeGlow/>)
    expect(resting.container.querySelector('.memory-edge-glow')!.getAttribute('style')).toContain('--glow-radius: 0px')
  })

  it('animates for eight seconds through semantic colors and stops for reduced motion', () => {
    expect(css).toContain('@keyframes memory-edge-glow-fade')
    expect(css).toContain('animation: memory-edge-glow-fade 8s linear infinite')
    // Each slot is two seconds after the one before it, and the first rests on the accent.
    expect(css).toContain('data-slot="0"] { opacity: 1; animation-delay: 0s; }')
    expect(css).toContain('data-slot="1"] { animation-delay: -6s; }')
    expect(css).toContain('data-slot="2"] { animation-delay: -4s; }')
    expect(css).toContain('data-slot="3"] { animation-delay: -2s; }')
    expect(css).toContain('--glow-0: var(--accent);')
    expect(css).toContain('--glow-1: var(--success);')
    expect(css).toContain('--glow-2: var(--destructive);')
    expect(css).toContain('--glow-3: var(--warning);')
    // The 2px line over the 6, 10 and 16px strokes, using only the current semantic color.
    expect(css).toContain('currentColor 0 2px')
    expect(css).toContain('currentColor 26%, transparent') 
    expect(css).toContain('currentColor 14%, transparent')
    expect(css).toContain('currentColor 8%, transparent')
    // No fixed color anywhere in the stylesheet.
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\(/i)
    // Motion stops when the system asks for less, unless the app's setting is Off, and when the app's setting is On.
    expect(css).toContain('@media (prefers-reduced-motion: reduce)')
    expect(css).toContain(':root:not([data-reduced-motion="off"]) .memory-edge-glow-band { animation: none; }')
    expect(css).toContain('[data-reduced-motion="on"] .memory-edge-glow-band { animation: none; }')
  })
})
