import type { ReactNode } from 'react'
import { ArrowUpRight } from 'lucide-react'
import { useI18n, type MessageKey } from '../i18n'
import { dialogPart } from './Part'
import { Modal } from './ui'

/** The pages that something on another page leads to. */
const open = {
  'One DB': 'Open in One DB', Meetings: 'Open Meetings', Scheduler: 'Open Scheduler', Memory: 'Open Memory', Usage: 'Open Usage', Security: 'Open Security', Connections: 'Open Connections',
} as const satisfies Record<string, MessageKey>
/** One DB itself never lies over another page, only a record or a list of it. */
export type WindowPage = Exclude<keyof typeof open, 'One DB'>

/** The way out of a window to the page of its own. Without `go`, that page is behind the window. */
export function OpenPage({ page, go }: { page: keyof typeof open; go?: () => void }) {
  const { t } = useI18n()
  return go && <button type="button" className="btn quiet" onClick={go}>{t(open[page])}<ArrowUpRight/></button>
}

/** A page over the one that somebody is on, with the same parts as at its own place. Closing it leaves the page behind it as it was. */
export const PageWindow = dialogPart(function PageWindow({ page, part, go, close, children }: { page: WindowPage; /** What is shown of it, when that is not all. */ part?: string; go: () => void; close: () => void; children: ReactNode }) {
  const { t } = useI18n()
  return <Modal size={part ? 'record' : 'page'} reading title={part ?? t(page)} close={close} actions={<OpenPage page={page} go={go}/>}>{children}</Modal>
})
