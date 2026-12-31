import type { LocalAgentsState } from '../api'

type Cli = LocalAgentsState['programs'][number]['cli']

/**
 * A small mark for each program that can use Solum over its tool server (issue 947). Each is drawn here, so no picture is
 * fetched and nothing is loaded from the network. Only semantic colors are used, so every mark follows light and dark.
 */
export function ProgramLogo({ cli, size = 32 }: { cli: Cli; size?: number }) {
  const mark: Record<Cli, { ground: string; ink: string; draw: React.ReactNode }> = {
    claude: {
      ground: 'var(--warning)', ink: 'var(--bg-elevated)',
      draw: <g fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round"><path d="M12 5.2v13.6M5.2 12h13.6M7.2 7.2l9.6 9.6M16.8 7.2l-9.6 9.6"/></g>,
    },
    codex: {
      ground: 'var(--label-primary)', ink: 'var(--bg-elevated)',
      draw: <g fill="none" stroke="currentColor" strokeWidth="1.7"><circle cx="9.5" cy="12" r="4.2"/><circle cx="14.5" cy="12" r="4.2"/><path d="M8.4 8.4a4.2 4.2 0 0 1 7.2 0M15.6 15.6a4.2 4.2 0 0 1-7.2 0"/></g>,
    },
    grok: {
      ground: 'var(--label-secondary)', ink: 'var(--bg-elevated)',
      draw: <g fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round"><path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/><circle cx="12" cy="12" r="3.1" strokeWidth="1.5"/></g>,
    },
    grokBuild: {
      ground: 'var(--accent)', ink: 'var(--accent-contrast)',
      draw: <g fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round"><path d="M6.5 8.5l4.5 3.5-4.5 3.5M12.5 16.5h5"/><circle cx="12" cy="12" r="8.2" strokeWidth="1.3" opacity=".45"/></g>,
    },
    antigravity: {
      ground: 'var(--success)', ink: 'var(--bg-elevated)',
      draw: <g fill="none" stroke="currentColor" strokeLinecap="round"><ellipse cx="12" cy="12" rx="8" ry="3.4" strokeWidth="1.5" transform="rotate(-28 12 12)"/><circle cx="12" cy="12" r="2.3" fill="currentColor" stroke="none"/><circle cx="18.2" cy="8.2" r="1.2" fill="currentColor" stroke="none" opacity=".65"/></g>,
    },
    opencode: {
      ground: 'var(--label-primary)', ink: 'var(--bg-elevated)',
      draw: <g fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round"><path d="M7 8.5l4 3.5-4 3.5M12.5 16h4.5"/></g>,
    },
  }
  const { ground, ink, draw } = mark[cli]
  return <svg viewBox="0 0 24 24" width={size} height={size} className="rounded-md shrink-0" role="img" aria-label={cli} data-logo={cli} style={{ color: ink }}>
    <rect width="24" height="24" rx="5" style={{ fill: ground }}/>{draw}
  </svg>
}
