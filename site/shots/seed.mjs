// Makes the workspace for the screenshots: node site/shots/seed.mjs <new folder> <en|ko> <light|dark>
// It writes through @solum/core, so run `pnpm build` first. See ../README.md.
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { Conversations, OneDb, SentLog, updateSettings, UsageLog } from '../../packages/core/dist/index.js'
import { STORY } from './story.mjs'

const [dir, lang = 'en', theme = 'light'] = process.argv.slice(2), s = STORY[lang]
if (!dir || !s) throw new Error('Usage: node site/shots/seed.mjs <new folder> <en|ko> <light|dark>')
mkdirSync(dir, { recursive: false })
const now = new Date(), at = (days, hour, minute = 0) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, hour, minute).toISOString()
const ago = minutes => new Date(now.getTime() - minutes * 60_000)

// Programs that do nothing, so that both show as installed and nobody is asked for anything.
mkdirSync(join(dir, 'bin'))
for (const name of ['claude', 'codex']) writeFileSync(join(dir, 'bin', name), '#!/bin/sh\nexit 0\n', { mode: 0o755 })

const workspaceDir = join(dir, 'workspace'), db = new OneDb({ workspaceDir }), provenance = 'user_direct'
for (const [title, body, status, due, tags] of s.projects) db.createRecord({ type: 'project', title, body, status, priority: 'high', dueAt: at(due, 17), tags, provenance })
for (const [title, body, status, priority, due, tags] of s.tasks) db.createRecord({ type: 'task', title, body, status, priority, dueAt: at(due, 17), tags, provenance })
for (const [title, day, from, to, tags] of s.events) db.createRecord({ type: 'event', title, status: 'todo', startAt: at(day, from), endAt: at(day, to), tags, provenance })
for (const [title, body, tags] of s.notes) db.createRecord({ type: 'note', title, body, tags, provenance })
const { meeting } = s, clock = seconds => `00:${String(seconds).padStart(2, '0')}`
db.createRecord({ type: 'event', title: meeting.title, status: 'done', startAt: at(-1, 18), endAt: at(-1, 19), properties: { kind: 'meeting' }, provenance,
  body: `## ${meeting.heads[0]}\n\n${meeting.summary}\n\n## ${meeting.heads[1]}\n\n${meeting.lines.map(([time, who, text]) => `- [${clock(time)}] ${who}: ${text}`).join('\n')}\n` })
s.others.forEach((title, index) => db.createRecord({ type: 'event', title, status: 'done', startAt: at(-6 - 7 * index, 17), endAt: at(-6 - 7 * index, 18), properties: { kind: 'meeting' }, provenance }))
const { dashboard } = s
db.createDashboard({ title: dashboard.title, description: dashboard.description, widgets: [
  ...['count', 'overdue', 'completed_pct'].map((metric, index) => ({ id: metric, kind: 'kpi', title: dashboard.kpis[index], query: { type: 'task' }, metric })),
  { id: 'status', kind: 'status_bar', title: dashboard.bar, query: { type: 'task' } },
  { id: 'next', kind: 'timeline', title: dashboard.next, query: { type: 'event', limit: 4 } }] })

const pages = { ...s.pages, ...Object.fromEntries(s.daily.map((text, index) => { const day = at(-index, 12).slice(0, 10); return [`05-daily/${day}.md`, `# ${day}\n\n${text}\n`] })) }
for (const [path, text] of Object.entries(pages)) { const file = join(workspaceDir, 'memory-forest', path); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text) }

let time = now
const chats = new Conversations(db, () => time), usage = new UsageLog(db), sent = new SentLog(db, () => time)
s.chats.toReversed().forEach((message, index) => {
  const newest = index === s.chats.length - 1
  time = ago(newest ? 3 : (s.chats.length - index) * 1400)
  const chat = chats.add(undefined, { message, reply: newest ? s.answer : s.answer.split('\n')[0], modelUsed: index % 2 ? 'codex' : 'claude', onDevice: false, routing: { task: 'chat', reason: 'Chosen by you.', skipped: [] }, context: newest ? s.context : [], files: [] })
  if (index === 1) chats.update(chat.id, { pinned: true })
})
const provider = name => ({ at: 'provider', name })
for (const [minutes, usedFor, model, place, parts, size, tokens, more] of [
  [190, 'meeting_summary', 'ollama/gemma3', { at: 'here' }, [{ kind: 'transcript', count: 1, names: [s.sent.meeting] }], 3180, [902, 214], {}],
  [95, 'web_search', 'codex', provider('Codex'), [{ kind: 'message' }], 412, [1260, 330], { web: true, searched: [s.sent.search] }],
  [41, 'chat', 'codex', provider('Codex'), [{ kind: 'message' }, { kind: 'files', count: 1, names: [s.sent.file] }], 5240, [1480, 612], {}],
  [3, 'chat', 'claude', provider('Claude'), [{ kind: 'message' }, { kind: 'memory', count: 2, names: s.sent.memory }], 2306, [713, 168], {}],
]) {
  time = ago(minutes)
  const { web, searched } = more, entry = sent.begin({ usedFor, name: model, place, task: 'chat', reason: 'Chosen by you.', parts, web, text: { prompt: 'x'.repeat(size) } })
  const { id } = usage.record({ at: time.toISOString(), model, task: 'chat', reason: 'Chosen by you.', status: 'ok', inputTokens: tokens[0], cachedInputTokens: 0, outputTokens: tokens[1], usageSource: 'measured', durationMs: 4200 })
  sent.end(entry, 'ok', { usageId: id, searched })
}
updateSettings(db, { general: { language: lang, showTips: false }, appearance: { theme }, models: { defaultProvider: 'claude' } })
db.close()
console.log(dir)
