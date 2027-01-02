import type { CSSProperties } from 'react'
import './memoryEdgeGlow.css'

const EDGES = ['top', 'right', 'bottom', 'left'] as const
const SLOTS = [0, 1, 2, 3] as const

export interface MemoryEdgeGlowProps {
  /** Whether the glow is on. Off, it draws nothing, as Reprise takes the view away. */
  active?: boolean
  /** Corner radius in pixels, matched to the window or panel underneath. */
  cornerRadius?: number
  className?: string
}

/**
 * The border glow of Reprise's MemoryExplorerView (MemoryEdgeGlow.swift): a soft colored line on all
 * four edges of the window. A 2px stroke lies over three wider, fainter ones (6, 10 and 16px), and the
 * color moves through four palette colors over eight seconds. Each edge is two seconds behind the last,
 * so the color travels around the window. The palette is made of semantic tokens only, so both themes
 * and every accent work. When the system or the app asks for reduced motion, the accent stays still.
 */
export function MemoryEdgeGlow({ active = true, cornerRadius = 0, className }: MemoryEdgeGlowProps) {
  if (!active) return null
  const style = { '--glow-radius': `${cornerRadius}px` } as CSSProperties
  return (
    <div className={className ? 'memory-edge-glow ' + className : 'memory-edge-glow'} style={style} aria-hidden="true" data-edge-glow="">
      {EDGES.map((edge, index) => (
        <span key={edge} className="memory-edge-glow-edge" data-edge={edge}>
          {SLOTS.map(slot => (
            <span key={slot} className="memory-edge-glow-band" data-edge={edge} data-slot={slot}
              data-from={(index + slot) % 4} data-to={(index + slot + 1) % 4}/>
          ))}
        </span>
      ))}
    </div>
  )
}
