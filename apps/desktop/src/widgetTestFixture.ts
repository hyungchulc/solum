// Test-only virtual daemon for the widgets. It has the real checks of a description, and values that the test sets.
import { vi } from 'vitest'
import { widgetAdds } from '../../../packages/core/src/widgets/adds'
import { matchWidget } from '../../../packages/core/src/widgets/match'
import { groupUsage } from '../../../packages/core/src/widgets/usage'
import { readDashboardLayout, setDashboardCardHidden } from '../../../packages/core/src/settings/dashboardLayout'
import { checkedWidget } from '../../../packages/core/src/widgets/description'
import { api, type SavedWidget, type WidgetSpec, type WidgetValues } from './api'

export type Task = { id: string; title: string; at?: string; done?: boolean }
export function mockWidgets(first: SavedWidget[] = [], tasks: Task[] = []) {
  const state = { made: first, tasks }
  const conflict = () => Object.assign(new Error('This widget has changed since you looked at it, so nothing was done. Look at it again.'), { status: 409 })
  const values = ({ version, title, size, parts }: WidgetSpec): WidgetValues => ({
    version, title, size, at: new Date().toISOString(), timeZone: 'UTC', parts: parts.map(({ kind, title, tone, query, ...part }): WidgetValues['parts'][number] => {
      const open = state.tasks.filter(task => !task.done), records = open.slice(0, query?.limit).map(({ done: _, ...task }) => ({ ...task, check: true })), shown = { ...(title && { title }), ...(tone && { tone }) }
      switch (kind) {
        case 'kpi': return { ...shown, kind, value: open.length }
        case 'record_list': case 'check_list': return { ...shown, kind, total: open.length, records }
        case 'progress': return { ...shown, kind, done: state.tasks.length - open.length, total: state.tasks.length }
        case 'chart': return { ...shown, kind, style: part.style!, total: 3, days: [{ day: '2030-05-14', count: 1 }, { day: '2030-05-15', count: 2 }] }
        case 'usage': return { ...shown, ...groupUsage([], part.period!, part.groupBy!) }
        case 'clock': return { ...shown, kind, zone: part.zone }
        case 'countdown': return { ...shown, kind, to: part.to }
        case 'text': return { ...shown, kind, text: part.text! }
        case 'buttons': return { ...shown, kind, buttons: part.buttons!.map(button => button.do === 'check_off' && records[0] ? { ...button, record: records[0] } : button) }
      }
    }),
  })
  const find = (id: string, seen: string) => { const made = state.made.find(one => one.id === id); if (!made || made.updatedAt !== seen) throw conflict(); return made }
  let clock = 0
  const now = () => new Date(Date.UTC(2030, 4, 15, 12, 0, ++clock)).toISOString()
  return Object.assign(state, {
    widgets: vi.spyOn(api, 'widgets').mockImplementation(async (hidden = []) => structuredClone(state.made).map(made => hidden.includes(made.id) ? made : { ...made, values: values(made.widget) })),
    look: vi.spyOn(api, 'lookAtWidget').mockImplementation(async (widget, before, about) => {
      const match = about ? matchWidget(widget, state.made, readDashboardLayout((await api.dashboardLayout()).layout), about) : undefined
      const from = before ?? match?.saved?.widget
      return { values: values(checkedWidget(widget)), match, ...(from && { adds: widgetAdds(from, widget) }) }
    }),
    show: vi.spyOn(api, 'showWidgetCard').mockImplementation(async card => api.saveDashboardLayout(setDashboardCardHidden(readDashboardLayout((await api.dashboardLayout()).layout), card, false))),
    add: vi.spyOn(api, 'addWidget').mockImplementation(async ({ id = 'w' + state.made.length, widget, wish, createdAt }) => { const at = now(), made = { id, widget: checkedWidget(widget), ...(wish && { wish }), createdAt: createdAt ?? at, updatedAt: at }; state.made = [...state.made, made].sort((a, b) => a.createdAt.localeCompare(b.createdAt)); return made }),
    change: vi.spyOn(api, 'changeWidget').mockImplementation(async (id, { widget, wish, seen, agreed }) => {
      const made = find(id, seen)
      if (widgetAdds(made.widget, widget).length && !agreed) throw conflict()
      const next = { ...made, widget: checkedWidget(widget), ...(wish && { wish }), updatedAt: now() }
      state.made = state.made.map(one => one.id === id ? next : one); return next
    }),
    remove: vi.spyOn(api, 'removeWidget').mockImplementation(async (id, seen) => { const made = find(id, seen); state.made = state.made.filter(one => one.id !== id); return made }),
    check: vi.spyOn(api, 'checkOffInWidget').mockImplementation(async id => { const task = state.tasks.find(one => one.id === id)!; task.done = true; return { recordId: id, title: task.title, receiptId: 'receipt-' + id } }),
  })
}
export const bills = (more: object = {}): WidgetSpec => ({ version: 1, title: 'Bills', size: 'medium', parts: [{ kind: 'check_list', query: { types: ['task'], tags: ['bills'], limit: 5, ...more } }] })
