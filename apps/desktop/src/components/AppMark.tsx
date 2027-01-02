import type { CSSProperties } from 'react'
import { appLook } from '../../../../packages/core/src/timeline/timeline'
import type { AppArtwork } from '../appArtwork'

/** The icon of an app, or its letters on its color while there is none. */
export function AppMark({ app, bundleId = '', artwork, style }: { app: string; bundleId?: string; artwork?: (bundleId: string) => AppArtwork | undefined; style?: CSSProperties }) {
  const icon = artwork?.(bundleId)?.icon
  if (icon) return <img className="timeline-app" data-app-mark={app} src={icon} alt="" draggable={false} style={style}/>
  const { letters, color } = appLook(app, bundleId)
  return <span className="timeline-app" data-app-mark={app} style={{ '--app': color, ...style } as CSSProperties} aria-hidden="true">{letters}</span>
}
