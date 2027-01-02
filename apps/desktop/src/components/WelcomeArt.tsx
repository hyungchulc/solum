import { useId } from 'react'
import { useComputer } from '../computer'
import { Mark } from './ui'

/** A little desktop, drawn locally. The window furniture follows the workspace computer. */
export function WelcomeArt() {
  const { system } = useComputer()
  const id = useId()
  const sky = id + '-sky', sun = id + '-sun', frame = id + '-frame'
  return <svg aria-hidden="true" className="welcome-art" data-system={system} viewBox="0 0 420 230" fill="none">
    <defs>
      <linearGradient id={sky} x1="0" x2="0" y1="0" y2="1">
        <stop stopColor="var(--art-sky)"/>
        <stop offset=".55" stopColor="var(--art-horizon)"/>
        <stop offset="1" stopColor="var(--art-dusk)"/>
      </linearGradient>
      <linearGradient id={sun} x1="0" x2="0" y1="0" y2="1">
        <stop stopColor="var(--art-sun)"/>
        <stop offset="1" stopColor="var(--art-glow)"/>
      </linearGradient>
      <clipPath id={frame}><rect x="64" y="24" width="292" height="172" rx="14"/></clipPath>
    </defs>
    <ellipse cx="210" cy="208" rx="162" ry="8" fill="currentColor" opacity=".07"/>
    <rect x="57" y="17" width="306" height="192" rx="21" fill="currentColor" opacity=".06"/>
    <rect x="58" y="14" width="304" height="188" rx="20" fill="var(--bg-elevated)" stroke="var(--separator)"/>
    <g clipPath={`url(#${frame})`}>
      <path fill={`url(#${sky})`} d="M64 24h292v172H64z"/>
      <circle cx="272" cy="104" r="38" fill={`url(#${sun})`}/>
      <path d="M64 103c56-35 69-1 119 4s72-17 107-2 44 13 66 7v84H64z" fill="var(--art-ridge)"/>
      <path d="M64 111c55-15 92 39 160 24s95-41 132-31v92H64z" fill="var(--art-forest)"/>
      <path d="M64 128c77-3 115 63 192 21 44-24 60-21 100-25v72H64z" fill="var(--art-hills)"/>
      <path d="M64 147c73 51 154-19 205 14 35 23 49 3 87-1v36H64z" fill="var(--art-valley)"/>
      <path d="M249 196q28-18-21-30t10-28q-74 19-29 33t-7 25" fill="var(--art-trail)"/>
      <path stroke="var(--art-cloud)" opacity=".7" strokeLinecap="round" strokeWidth="3" d="M90 77h32m-18-7h40m153 21h32"/>
      <path d="M64 24h292v24H64z" fill="var(--bg-canvas)"/>
      {system === 'mac' ? <>
        <circle cx="80" cy="36" r="4" fill="var(--art-close)"/>
        <circle cx="93" cy="36" r="4" fill="var(--art-minimize)"/>
        <circle cx="106" cy="36" r="4" fill="var(--art-zoom)"/>
      </> : <path stroke="currentColor" opacity=".7" strokeWidth="1.4" d="M283 36h9m17-4h8v8h-8zM335 32l8 8m0-8-8 8"/>}
    </g>
    <g transform="translate(164 62)">
      <rect y="5" width="92" height="92" rx="24" fill="var(--art-shadow)" opacity=".17"/>
      <rect width="92" height="92" rx="24" fill="var(--art-tile)"/>
      <g transform="translate(13 10)" color="var(--art-valley)"><Mark width={66}/></g>
    </g>
    <g transform="translate(16 119) rotate(-9)">
      <path d="M0 11Q0 0 11 0h46q11 0 11 11v28q0 11-11 11H27l-13 9v-9h-3Q0 50 0 39z" fill="var(--art-bubble)" stroke="var(--art-bubble-edge)"/>
      <path d="M15 18h38M15 30h24" stroke="var(--art-ink)" strokeWidth="4" strokeLinecap="round"/>
    </g>
    <g transform="translate(338 130) rotate(10)">
      <rect width="57" height="68" rx="8" fill="var(--art-paper)" stroke="var(--art-paper-edge)"/>
      <path d="M15 19h26m-26 11h20m-20 11h24m-24 11h12" stroke="var(--art-lines)" strokeWidth="3.5" strokeLinecap="round"/>
    </g>
    <path fill="var(--art-sparkle)" d="M373 48q1 17 16 18-15 1-16 18-2-17-17-18 15-1 17-18M37 64q1 10 10 11-9 1-10 11-1-10-10-11 9-1 10-11"/>
  </svg>
}
