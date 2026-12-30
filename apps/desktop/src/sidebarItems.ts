import { CalendarClock, CalendarDays, Captions, Database, FileText, Globe, History, House, LayoutDashboard, Pin, Plug, Plus, ScrollText, Settings2, ShieldCheck, SquarePen, Trees, Users, type LucideIcon } from 'lucide-react'
import type { SidebarPage, SidebarSettingsTab, SidebarTarget } from '../../../packages/core/src/settings/sidebarLayout'
import { assistantIdentity } from '../../../packages/core/src/settings/assistantIdentity'
import type { Bootstrap } from './api'
import type { MessageKey } from './i18n'
import { jobName } from './i18n/jobLabels'

type T = (key: MessageKey, params?: Record<string, string | number>) => string

/** Search and Usage are pages that the sidebar does not have any more. */
export const sidebarPages: Partial<Record<SidebarPage, [name: MessageKey, icon: LucideIcon]>> = {
  home: ['Home', House], onedb: ['One DB', Database], memory: ['Memory', Trees], meetings: ['Meetings', Users], scheduler: ['Scheduler', CalendarClock],
  rules: ['Rules', ScrollText], connections: ['Connections', Plug], security: ['Security', ShieldCheck],
}
export const sidebarTabs: Record<SidebarSettingsTab, MessageKey> = {
  general: 'General', appearance: 'Appearance', models: 'Models', memory: 'Memory', connections: 'Connections', scheduler: 'Scheduler', privacy: 'Privacy & Security', usage: 'Usage', advanced: 'Advanced',
}
/** By their ids in the command palette. Only those that open something, because one press in the sidebar should not record, change or delete anything. */
export const sidebarCommands = {
  'action:new-record': ['New record', Plus], 'action:quick-capture': ['Quick capture', SquarePen], 'action:timeline': ['Timeline', History],
  'action:captions': ['Live captions', Captions],
} as const satisfies Record<string, readonly [MessageKey, LucideIcon]>
export type SidebarCommand = keyof typeof sidebarCommands
export const isSidebarCommand = (id: string): id is SidebarCommand => Object.hasOwn(sidebarCommands, id)

export const memoryAtHand = (data: Bootstrap) => {
  const memory = data.memoryStatuses.find(({ kind }) => kind === data.activeMemorySystem)
  return memory?.instance && !memory.unavailableDir && !memory.problem ? memory : undefined
}

/** What an item points at, by its own name. Without a name it is not there any more, or not now. */
export function sidebarTarget(target: SidebarTarget, data: Bootstrap, t: T): { name?: string; icon: LucideIcon } {
  switch (target.kind) {
    case 'page': { const page = sidebarPages[target.page]; return { name: (target.page === 'home' && assistantIdentity(data.settings.general).assistantName) || (page && t(page[0])), icon: page?.[1] ?? LayoutDashboard } }
    case 'settings': return { name: t('Settings: {tab}', { tab: t(sidebarTabs[target.tab]) }), icon: Settings2 }
    case 'view': return { name: data.savedViews.find(({ id }) => id === target.viewId)?.name, icon: Pin }
    case 'record': return { name: data.records.find(({ id }) => id === target.recordId)?.title, icon: FileText }
    // Whether the page is there is only known once it is opened, which says so.
    case 'memory': return { name: memoryAtHand(data) && target.path.split('/').pop()!.replace(/\.md$/, ''), icon: Trees }
    case 'job': { const job = data.jobs.find(({ id }) => id === target.jobId); return { name: job && jobName(job.id, job.type, job.name, t), icon: CalendarDays } }
    case 'command': return isSidebarCommand(target.commandId) ? { name: t(sidebarCommands[target.commandId][0]), icon: sidebarCommands[target.commandId][1] } : { icon: LayoutDashboard }
    case 'link': return { name: new URL(target.url).host, icon: Globe }
  }
}
