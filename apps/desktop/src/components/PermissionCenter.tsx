import { appleConnectionClient } from '../appleConnections'
import { DevicePermissionLink } from './DevicePermissions'
import { onWindowFocus } from '../windowFocus'
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { ShieldOff } from 'lucide-react'
import type { Permission, PermissionList, PermissionLogEntry } from '../api'
import { formatNumber, intlLocale, useI18n, type MessageKey } from '../i18n'
import { errorText } from '../i18n/said'
import { programIn } from '../../../../packages/core/src/models/accountIds'
import { everyModel, orderedName } from '../modelChoice'
import { nativeNotices } from '../nativeNotices'
import { speech } from '../speech'
import { useApi } from '../workspace'
import { AGENT_WAYS, agentWords } from './AgentAsks'
import { RIGHTS } from './PairedDevices'
import { usesManagedDaemon } from '../daemonConnection'
import { Disclosure, StatusPill, errorMessage, useAction, type ViewProps } from './ui'

/** Of this window and this computer. solumd knows nothing of them, so they are switched off here. */
type Own = { id: 'own:notices' | 'own:speech'; kind: 'notices' | 'speech'; name: ''; tracked: false; off: () => unknown }
type Item = Omit<Permission, 'level' | 'tracked'> & Pick<Permission, 'level' | 'tracked'> | Own
type Kind = Item['kind']

const TITLES: Partial<Record<Kind, MessageKey>> = {
  agents: 'Read the workspace and propose', 'agents-write': 'Add records and start jobs', 'agents-http': 'Connect at the MCP address', inbox: 'Take the tasks of the inbox', devices: 'Let devices in', 'devices-home': 'In my home network, without Tailscale', models: 'Models that get your messages by default', web: 'Search of the web',
  capture: 'Capture of the screen', backup: 'Scheduled backups', sync: 'Sync between your devices', notices: 'System notifications', speech: 'Speech recognition',
}
const AREAS: readonly (readonly [MessageKey, readonly Kind[]])[] = [
  ['Tools of MCP servers', ['mcp-server']], ['Other agents over MCP', ['agents', 'local-agent', 'agents-write', 'agents-http']], ['Agents in the cloud', ['inbox', 'inbox-agent']], ['Your phone and other devices', ['devices', 'devices-home', 'device']], ['Messengers', ['channel']], ['Memory outside the workspace', ['folder', 'plugin', 'forest']], ['App plugins', ['app-plugin']], ['Programs that answer in the chat', ['cli']],
  ['Models', ['models', 'web']], ['This computer', ['capture', 'meetings', 'speech', 'speech-program', 'notices', 'backup', 'sync']], ['Rules that you have set', ['rule']],
]
const CHATS = {
  all: 'It gets every chat, but those kept to this computer, and Solum reads the forest as its agent.', asked: 'It gets the chats that you have marked, and Solum reads the forest as its agent.', none: 'It gets no chats. Solum reads the forest as its agent.',
} as const satisfies Record<NonNullable<Permission['chats']>, MessageKey>
/** Of a rule: who, and what it may do. The app shows the exact folder, host, command or action below. */
const WHO = { mcp_server: 'MCP server', skill: 'Skill', connector: 'Connector', agent: 'Agent' } as const satisfies Record<NonNullable<Permission['subject']>, MessageKey>
const MAY = {
  read_files: 'Read files', write_files: 'Write files', network: 'Use the network', run_commands: 'Run a command', send_messages: 'Send messages', outside_action: 'Act outside Solum',
} as const satisfies Record<NonNullable<Permission['capability']>, MessageKey>
/** What becomes of it, where that is more than being off. */
const AFTER: Partial<Record<Kind, MessageKey>> = {
  'mcp-server': 'It is switched off, and so is each of its tools. A call that is under way is stopped.', 'mcp-tool': 'The tool is off. A call that is under way is stopped.',
  folder: 'Solum uses its own folder in the workspace again. Nothing in this folder is changed.', plugin: 'If it is the memory in use, Memory Forest takes its place. Its pages stay. What its code has started itself ends when Solum starts again.',
  'app-plugin': 'What it is doing is stopped. What it has stored stays until you remove it in Connections.',
  forest: 'It gets no more chats. What it has stays there.', cli: 'It is in Manual again, so it can only write answers. What is running with it is stopped.', models: 'Solum Local answers unless you choose another model. It sends nothing.', web: 'Home no longer searches the web.', channel: 'Solum reads and answers nothing there until you switch it on again.',
  'agents-write': 'The execution gate is strict from then on.', backup: 'One that is being made is thrown away.', capture: 'Nothing more is recorded. What is there stays until you delete it.', meetings: 'A recording that is being made of a call by itself ends. One that you have begun goes on.', sync: 'What is on this device stays, and its files stay in the folder.', speech: 'It stops listening now.', 'speech-program': 'What it is doing is stopped. Recordings become no text here until you say yes to a program again.',
  rule: 'Solum asks again the next time.', inbox: 'The inbox is closed at once. A task that an agent has already got stays with it.', 'local-agent': 'It is refused from its next request on, and its permission for the memory ends. Its settings still name Solum until you take that out in Connections.', 'inbox-agent': 'Its token is worth nothing from then on, and its open tasks are cancelled.',
  'devices-home': 'Nobody comes in from that network any more. An address that you lead here yourself goes on.',
  devices: 'No device comes in any more. Those that are paired stay so, and get in again only when you let devices in again.', device: 'It is cut off at once. To come in again, it has to be paired anew.',
}

/** Where one would not expect what follows from a single press. */
const TOLD: readonly Kind[] = ['cli', 'speech-program', 'folder', 'plugin', 'forest', 'models', 'agents-write', 'rule', 'local-agent', 'inbox-agent', 'devices', 'devices-home', 'device']
/** A refusal allows nothing, so it is not in what is taken back at once. */
const isRefusal = (item: Item) => 'level' in item && item.level === 'deny'

function useTexts(data: ViewProps['data']) {
  const { t, locale } = useI18n(), model = (id: string) => everyModel(data).find(known => known.id === id)?.name ?? orderedName(data.models, id, t)
  /** Of what an agent asked for. The log has a job by its id. */
  const changeName = (target = '') => target === 'create_record' ? t('Add a record') : target === 'change_record' ? t('Change an event') : target === 'settings_change' ? t('Change how Solum looks') : target.startsWith('run_job:') ? t('Run this job: {id}', { id: target.slice(8) }) : target.startsWith('connection:') ? `${t('Use a connection')}: ${target.slice(11)}` : target
  // With the year, because this can be long ago.
  const time = (at: string) => new Date(at).toLocaleString(intlLocale(locale), { dateStyle: 'medium', timeStyle: 'short' })
  const title = (item: Pick<Item, 'id' | 'kind' | 'name'>) => item.kind === 'meetings' ? t(item.id === 'meetings:notice' ? 'Notice calls' : 'Record the sound of the others') : TITLES[item.kind] ? t(TITLES[item.kind]!) : item.name
  function what(item: Item): string[] {
    switch (item.kind) {
      case 'mcp-server': return [t(item.level === 'off' ? 'Switched off. What its tools may do counts again when you switch it on.' : item.place && /^https?:/.test(item.place) ? 'This address gets what its tools are given.' : 'Solum starts this program with all your rights when one of its tools is used.'),
        ...(item.secrets ? [t('It gets these secrets of yours: {names}', { names: item.secrets.join(', ') })] : [])]
      case 'mcp-tool': return [t(!item.readOnly ? 'It may change something.' : item.outside ? 'The server says that it changes nothing, but reaches outside.' : 'The server says that it changes nothing. Solum cannot check that.'),
        ...(item.reach === 'any' ? [t('It goes without a question in every message, whatever it is given and whoever gets it, when it fits what you have just written.')] : item.reach ? [t('It goes without a question in every message to nobody but {to}, when it fits what you have just written. Anybody else asks again.', { to: item.reach.join(', ') })] : []),
        ...(item.exact ? [t('Only the exact call you allowed goes without a question. Any other call asks again.')] : [])]
      case 'agents': return [t('An agent that is connected over MCP can read records, the timeline, meetings, usage and settings. Memory pages need your yes for each agent, under “Memory Forest access”.')]
      case 'agents-write': return [t('Such an agent can also ask to add a record, run a job of Solum or change how Solum looks. Each change waits for your yes.')]
      case 'agents-http': return [t(usesManagedDaemon() ? 'In this app, no other program gets anything at this address. Agents on this computer come in by the program that you add in Connections, each with its own key.' : 'Every program on this computer can connect there, and another computer through a tunnel. Without it, only agents that start solum-mcp themselves can.')]
      case 'local-agent': return [t(item.level === 'off' ? 'Access for agents is off. Its key counts again when that is on.' : 'An agent on this computer with a key of its own. It can read what is listed for agents over MCP. Memory pages it gets only after your yes under “Memory Forest access”.')]
      case 'inbox': return [t('Agents in the cloud can come in through a tunnel of yours, with a token. On this port there is only the inbox, and what you have allowed each of them, such as pages of the memory or Gmail.')]
      case 'inbox-agent': return [t(item.level === 'off' ? 'The inbox is closed, or access for agents is off. The token counts again when that is on.' : 'It takes the tasks that you leave for it, and answers. Memory pages it gets only after your yes under “Memory Forest access”.')]
      case 'devices': return [t('Devices that you have paired can come in on a port of their own. There is only what they are allowed.')]
      case 'devices-home': return [t('Everybody in this network can reach the door, and nobody comes in without your yes.'), ...(item.place ? [] : [t('It is closed at the moment.')])]
      case 'device': return [...(item.may ?? []).map(right => [t(RIGHTS[right]), ...(item.maySince?.[right] ? [t('Since {time}', { time: time(item.maySince[right]) })] : [])].join(' · ')), ...(item.may?.length ? [] : [t('It may do nothing now.')]), ...(item.level === 'off' ? [t('No device is let in now. This one gets in again when you let devices in.')] : [])]
      case 'channel': return [t('Solum reads the chat “{chat}” and answers there. An answer can hold your notes.', { chat: item.place ?? '' }), ...(item.people?.length ? [t('In it: {people}', { people: item.people.join(', ') })] : [])]
      case 'folder': return [t('Solum reads the pages in this folder, and writes there what you approve.')]
      case 'plugin': return [t('This code runs in Solum with all your rights, and has the pages of its memory.')]
      case 'app-plugin': return [t('Solum starts this program when you use it, and for its jobs if you let it run by itself.'), ...(item.gaps?.includes('network') ? [t('Nothing keeps it from the network, so it can reach everything in Solum.')] : [])]
      case 'forest': return [t(CHATS[item.chats ?? 'none'])]
      case 'cli': return [t(item.level === 'free' ? 'For a message in the chat where you have chosen it, it uses its own tools and asks nobody.' : 'For a message in the chat, it uses its own tools and checks itself what is safe.')]
      case 'models': {
        const may = item.models ?? [], there = item.auto ? may.filter(id => data.models.some(row => row.available && programIn(row.id) === programIn(id))) : []
        return [t(item.auto ? 'Solum may give your message, with the notes and records that fit, to: {models}' : 'Without another choice in the chat, your message goes there, with the notes and records that fit: {models}', { models: (there.length ? there : may).map(model).join(', ') }), t('It also writes the answers in connected messengers.')]
      }
      case 'web': return [t('When your message needs it, Claude Code and Codex search the web in Home. The words of the search leave this computer.')]
      case 'capture': return [t('Solum keeps pictures and text of the whole screen in use, unless you pause it.')]
      case 'speech-program': return [t('Solum starts this program with all your rights to turn recordings into text, as long as it is the same file.')]
      case 'meetings': return item.id !== 'meetings:notice' ? [t('A meeting that you record has the sound of the call app too.')]
        : [t('Solum looks whether a call app uses the microphone, and offers to record.'), ...(item.name ? [t('It records calls of these without asking: {apps}', { apps: item.name })] : [])]
      case 'backup': return [t(item.encrypted ? 'A copy of the whole workspace goes to this folder by itself, encrypted.' : 'A copy of the whole workspace goes to this folder by itself, without encryption.')]
      case 'sync': return [t('Your records and chats go to this folder by themselves, encrypted, and those of your other devices come from there.')]
      case 'rule': return [`${t(WHO[item.subject!])} · ${t(MAY[item.capability!])}`, ...(item.place === '*' ? [t('Without a limit')] : [])]
      case 'notices': return [t('On this device, Solum may show a general message of the system. It says nothing about the content.')]
      case 'speech': return [t(speech.get().local ? 'It is listening now, and the sound stays on this computer.' : 'It is listening now, and the maker of the speech recognition may get the sound.')]
    }
  }
  return { t, locale, title, what, changeName, time }
}
type Texts = ReturnType<typeof useTexts>

const LEVELS = { free: 'Runs by itself', ask: 'Asks each time', on: 'Allowed', off: 'Switched off', once: 'Allowed once', always: 'Runs by itself', deny: 'Refused' } as const satisfies Record<Permission['level'], MessageKey>

function When({ item, recordedSince, texts: { t, time } }: { item: Item; recordedSince: string; texts: Texts }) {
  if (!('level' in item)) return null
  return <p className="muted text-xs">{[
    !item.since ? t('Since when is not known') : item.before ? t('Already so on {time}, when this log began', { time: time(item.since) }) : t('Since {time}', { time: time(item.since) }),
    ...(isRefusal(item) || item.level === 'once' ? [] : [item.lastUsed ? t('Last recorded use: {time}', { time: time(item.lastUsed) }) : item.kind === 'web' ? t('No search is in the list of what was sent.') : item.tracked ? t('No use recorded since {time}', { time: time(item.kind === 'rule' ? item.since! : recordedSince) }) : t('Solum does not write down when it is used')]),
  ].join(' · ')}</p>
}

interface RowProps { item: Item; recordedSince: string; texts: Texts; busy: boolean; takeBack: (item: Item) => void; askAgain: (tool: Permission) => void }
function Row({ item, recordedSince, texts, busy, takeBack, askAgain }: RowProps) {
  const { t, title, what } = texts, name = item.kind === 'mcp-tool' ? item.tool! : title(item)
  return <div className="flex flex-wrap items-start gap-3">
    <div className="min-w-0 flex-1 basis-64 space-y-1">
      <div className="flex flex-wrap items-center gap-2"><strong className="wrap-anywhere">{name}</strong>
        {'level' in item && <StatusPill tone={item.level === 'free' || item.level === 'always' ? 'warning' : item.level === 'off' || item.level === 'deny' ? 'neutral' : 'success'}>{t(LEVELS[item.level])}</StatusPill>}
        {'away' in item && item.away && <StatusPill tone="neutral">{t('Did not answer')}</StatusPill>}</div>
      {what(item).map(line => <p key={line} className="break-words">{line}</p>)}
      {'place' in item && item.place && item.place !== '*' && item.kind !== 'channel' && <p className="muted break-all"><code>{item.place}</code></p>}
      {'description' in item && item.description && <p className="muted break-words">{t('In the words of the server: {text}', { text: item.description.length > 300 ? item.description.slice(0, 300) + '…' : item.description })}</p>}
      {TOLD.includes(item.kind) && <p className="muted break-words">{t('When you take it back: {what}', { what: t(AFTER[item.kind]!) })}</p>}
      <When item={item} recordedSince={recordedSince} texts={texts}/>
    </div>
    <div className="actions">
      {item.kind === 'mcp-tool' && item.level === 'free' && <button type="button" className="btn" disabled={busy} aria-label={t('Ask each time again: {name}', { name: item.name })} onClick={() => askAgain(item)}>{t('Ask each time')}</button>}
      <button type="button" className="btn" disabled={busy} aria-label={t(isRefusal(item) ? 'Remove the refusal: {name}' : 'Take back: {name}', { name: item.name || name })} title={AFTER[item.kind] && t(AFTER[item.kind]!)} onClick={() => takeBack(item)}>{t(isRefusal(item) ? 'Remove the refusal' : 'Take back')}</button>
    </div>
  </div>
}

const BY: Record<string, MessageKey> = { user: 'You', model: 'A model that uses your tools', ...AGENT_WAYS, inbox: 'An agent through the inbox', device: 'A paired device', solum: 'Solum itself' }
function eventOf({ event, level }: PermissionLogEntry): MessageKey {
  if (event === 'used') return 'Used'
  if (event === 'denied') return 'Refused'
  if (event === 'reset') return 'All rules were removed'
  if (event === 'revoked') return level === 'ask' ? 'Asks each time again' : level === 'deny' ? 'Refusal removed' : 'Taken back'
  if (level === 'deny') return 'Refused from now on'
  return level === 'once' ? 'Allowed once' : level === 'free' || level === 'always' ? 'Allowed without a question' : level === 'ask' ? 'Allowed, asks each time' : 'Allowed'
}

/** Read when the user opens it, and again when something was changed here. */
function History({ changes, texts: { t, title, changeName, time } }: { changes: number; texts: Texts }) {
  const api = useApi(), [open, setOpen] = useState(false), [entries, setEntries] = useState<PermissionLogEntry[]>(), [next, setNext] = useState<number>(), [error, setError] = useState(''), newest = useRef(0)
  const load = (before?: number) => {
    const mine = ++newest.current
    api.permissionLog(before).then(page => {
      if (mine !== newest.current) return
      setEntries(now => before === undefined ? page.entries : [...now ?? [], ...page.entries]); setNext(page.next); setError('')
    }, failure => { if (mine === newest.current) setError(errorMessage(failure)) })
  }
  useEffect(() => { if (open) load(); return () => { newest.current++ } }, [api, open, changes])
  const about = ({ subject, name, capability, target }: PermissionLogEntry) => {
    if (capability === 'change_solum') return `${agentWords(t, subject.split(':')[1] as keyof typeof AGENT_WAYS, name)} ${changeName(target)}`
    if (capability === 'device_right') return t('{name} may: {what}', { name, what: Object.hasOwn(RIGHTS, target ?? '') ? t(RIGHTS[target as keyof typeof RIGHTS]) : target ?? '' })
    if (capability) return [name, t(MAY[capability]), target === '*' ? t('Without a limit') : target].filter(Boolean).join(' · ')
    const kind = subject.split(':', 1)[0]!, known = kind === 'meetings' || Object.hasOwn(TITLES, kind) ? title({ id: subject, kind: kind as Kind, name: '' }) : ''
    return [known, name].filter(Boolean).join(': ')
  }
  return <Disclosure title={t('What was allowed, refused, taken back and used')} onOpen={setOpen}>
    <p className="muted">{t('By name, and for a rule with the exact folder, address, command or action, but never with what was sent or answered. Of uses and refusals, the last 1,000 of each area stay. Agents cannot read this.')}</p>
    {error && <p role="alert">{error}</p>}
    {entries && !entries.length && <p className="muted">{t('Nothing here.')}</p>}
    <ol className="divide-y">{entries?.map(entry => <li key={entry.number} className="py-2 flex flex-wrap gap-x-3 gap-y-1">
      <time className="muted" dateTime={entry.at}>{time(entry.at)}</time><strong>{entry.until ? t('Allowed until {time}', { time: time(entry.until) }) : t(eventOf(entry))}</strong><span className="break-all">{about(entry)}</span>{entry.by && <span className="muted">{BY[entry.by] ? t(BY[entry.by]!) : entry.by}</span>}</li>)}</ol>
    {next !== undefined && <button type="button" className="btn" onClick={() => load(next)}>{t('Show more')}</button>}
  </Disclosure>
}

const LOOK_MS = 10_000, MANY = 8

/** Everything that may act or reach beyond the workspace, read from the features themselves, with their own switches. */
export function PermissionCenter({ data, refresh }: Pick<ViewProps, 'data' | 'refresh'>) {
  const api = useApi(), texts = useTexts(data), { t, locale, title } = texts
  const [found, setFound] = useState<PermissionList>(), [problem, setProblem] = useState(''), [words, setWords] = useState(''), [done, setDone] = useState(''), [failed, setFailed] = useState<string[]>([])
  /** Exactly what the user is asked about. What is allowed meanwhile is not in it. */
  const [asking, setAsking] = useState<Item[]>()
  const { run, busy, error } = useAction(), [changes, setChanges] = useState(0), newest = useRef(0), status = useRef<HTMLParagraphElement>(null), question = useRef<HTMLHeadingElement>(null), all = useRef<HTMLButtonElement>(null)
  const heard = useSyncExternalStore(speech.watch, speech.get), [notices, setNotices] = useState(() => nativeNotices.enabled())

  const look = useCallback(() => {
    const mine = ++newest.current
    setNotices(nativeNotices.enabled())
    return api.permissions().then(list => { if (mine === newest.current) { setFound(list); setProblem('') } }, failure => { if (mine === newest.current) setProblem(errorMessage(failure)) })
  }, [api])
  useEffect(() => {
    void look()
    // Another window or an agent can change it at any time.
    const again = () => { if (!document.hidden) void look() }, timer = setInterval(again, LOOK_MS)
    const stopFocus = onWindowFocus(again)
    return () => { newest.current++; clearInterval(timer); stopFocus() }
  }, [look, data])
  useEffect(() => { if (asking) question.current?.focus() }, [asking])

  const own: Own[] = [
    ...(heard.step !== 'off' ? [{ id: 'own:speech', kind: 'speech', name: '', tracked: false, off: () => speech.stop() } as const] : []),
    ...(notices ? [{ id: 'own:notices', kind: 'notices', name: '', tracked: false, off: () => nativeNotices.setEnabled(false) } as const] : []),
  ]
  const items: Item[] = [...found?.permissions ?? [], ...own], toolsOf = (server: string) => items.filter((item): item is Permission => item.kind === 'mcp-tool' && item.server === server)
  const allowed = items.filter(item => item.kind !== 'mcp-tool' && !isRefusal(item))
  // The Finder keeps Korean names of folders in parts.
  const plain = (text = '') => text.normalize('NFC').toLocaleLowerCase(locale), query = plain(words.trim())
  const fits = (item: Item): boolean => !query || [title(item), 'place' in item ? item.place : '', 'description' in item ? item.description : '', ...('people' in item ? item.people ?? [] : [])].some(text => plain(text).includes(query))
  const nameOf = (item: Item) => item.name || title(item)

  /** The focus goes to what became of it, because its button is gone. */
  const tell = (text: string) => { setDone(text); setChanges(count => count + 1); requestAnimationFrame(() => status.current?.focus()) }
  const takeBack = (wanted: Item[]) => run('off', async () => {
    setDone(''); setFailed([])
    const items = wanted.filter((item): item is Permission => !('off' in item)).map(({ id, revision }) => ({ id, revision })), problems: string[] = []
    // First what is of this window, which no answer of solumd can keep from it, and which keeps nothing from solumd.
    for (const item of wanted) if ('off' in item) {
      try {
        await item.off()
        if (item.kind === 'notices' && nativeNotices.enabled()) throw new Error(t('It is still allowed, or was allowed again at the same moment. Look at it again.'))
      } catch (failure) { problems.push(`${nameOf(item)}: ${errorMessage(failure)}`) }
    }
    setNotices(nativeNotices.enabled()); setFailed(problems)
    if (items.length) {
      // Without an answer, only a look can say what was taken back.
      const result = await api.takeBackPermissions(items).catch((failure: unknown) => { void look(); throw failure })
      newest.current++
      setFound(result); setProblem('')
      for (const { id, error, text } of result.failed) problems.push(`${nameOf(wanted.find(item => item.id === id)!)}: ${errorText(error, text, locale)}`)
      setFailed([...problems])
    }
    setAsking(undefined)
    tell(t('Taken back: {count}', { count: formatNumber(locale, wanted.length - problems.length) }) + (wanted.length === 1 && !problems.length ? ` (${nameOf(wanted[0]!)})` : ''))
    void refresh()
  })
  const askAgain = (tool: Permission) => run('ask', async () => {
    setDone(''); setFailed([])
    await api.allowMcpTool(tool.server!, { name: tool.tool!, digest: tool.digest! }, 'ask')
    await look()
    tell(t('{name} asks each time again.', { name: tool.name }))
  })
  const close = () => { setAsking(undefined); requestAnimationFrame(() => all.current?.focus()) }
  const row = (item: Item) => <Row item={item} recordedSince={found!.recordedSince} texts={texts} busy={!!busy} takeBack={item => void takeBack([item])} askAgain={tool => void askAgain(tool)}/>

  return <section className="card space-y-4" aria-labelledby="permission-center">
    {appleConnectionClient.here()&&<DevicePermissionLink/>}
    <div className="flex flex-wrap items-center gap-3"><h2 id="permission-center" className="flex items-center gap-2 flex-1 basis-64"><ShieldOff className="text-accent"/>{t('What you have allowed')}</h2>
      <button ref={all} type="button" className="btn danger" disabled={!!busy || !found || !allowed.length || !!asking} onClick={() => setAsking(allowed)}>{t('Take everything back')}</button></div>
    <p className="muted">{t('Everything that may act or reach beyond this workspace, as each feature has it now. Taking something back counts at once. To allow more, go to the feature itself.')}</p>
    <p ref={status} role="status" tabIndex={-1} className={done ? '' : 'sr-only'}>{done}</p>
    {(problem || error) && <p role="alert">{problem || error}</p>}
    {failed.length > 0 && <div role="alert" className="warning rounded-lg p-3"><p>{t('This could not be taken back:')}</p><ul>{failed.map(line => <li key={line} className="break-words">{line}</li>)}</ul></div>}
    {asking && <div role="group" aria-labelledby="take-everything-back" className="warning rounded-lg p-3 space-y-3" onKeyDown={event => { if (event.key === 'Escape' && !busy) { event.stopPropagation(); close() } }}>
      <h3 id="take-everything-back" ref={question} tabIndex={-1}>{t('Take all of this back?')}</h3>
      <ul className="list-disc ps-5 space-y-1">{asking.map(item => <li key={item.id} className="break-words"><strong>{nameOf(item)}</strong>
        {item.kind === 'mcp-server' && !!toolsOf(item.server!).length && ` (${t('allowed tools: {count}', { count: formatNumber(locale, toolsOf(item.server!).length) })})`}{AFTER[item.kind] && `. ${t(AFTER[item.kind]!)}`}</li>)}</ul>
      <p>{t('Your records, chats and pages stay. What was sent already cannot be called back, and what you allow while this is open stays.')}</p>
      <div className="actions"><button type="button" className="btn" disabled={!!busy} onClick={close}>{t('Cancel')}</button>
        <button type="button" className="btn danger" disabled={!!busy} onClick={() => void takeBack(asking)}>{t(busy ? 'Taking back…' : 'Take all of it back')}</button></div>
    </div>}
    {items.length > MANY && <input type="search" className="field" aria-label={t('Find a permission')} placeholder={t('Find a permission')} value={words} onChange={event => setWords(event.target.value)}/>}
    {!found && !problem && <p className="muted">{t('Loading…')}</p>}
    {found && !allowed.length && <p>{t('Nothing may act or reach beyond this workspace by itself now.')}</p>}
    {found && AREAS.map(([area, kinds]) => {
      const shown = items.filter(item => kinds.includes(item.kind) && (fits(item) || item.kind === 'mcp-server' && toolsOf(item.server!).some(fits)))
      return shown.length ? <section key={area} className="space-y-2"><h3>{t(area)}</h3><ul className="divide-y">{shown.map(item => {
        const tools = item.kind === 'mcp-server' ? toolsOf(item.server!) : [], fitting = fits(item) ? tools : tools.filter(fits)
        return <li key={item.id} className="py-3 space-y-2">{row(item)}
          {item.kind === 'mcp-server' && <>
            {!!fitting.length && <Disclosure key={String(!!query)} defaultOpen={!!query} title={t('Allowed tools of {name}: {count}', { name: item.name, count: formatNumber(locale, tools.length) })}>
              <ul className="divide-y">{fitting.map(tool => <li key={tool.id} className="py-3">{row(tool)}</li>)}</ul></Disclosure>}
            <p className="muted text-xs">{t('Tools that are off: {count}', { count: formatNumber(locale, item.toolsOff ?? 0) })}</p></>}
        </li>
      })}</ul></section> : null
    })}
    {found && query && !items.some(fits) && <p role="status">{t('Nothing here.')}</p>}
    <section className="space-y-1"><h3>{t('What has no standing permission')}</h3><ul className="list-disc ps-5 space-y-1 muted">
      <li>{t('Search of the web in a meeting: only where you switch it on, and only until that ends.')} {found && !items.some(({ kind }) => kind === 'web') && (found.webSearchedAt ? t('Last recorded use: {time}', { time: texts.time(found.webSearchedAt) }) : t('No search is in the list of what was sent.'))}</li>
      <li>{t('Your tools: each call asks first, unless you have let the tool run by itself.')}</li>
      <li>{t(data.settings?.general?.voiceElsewhere ? 'Speech recognition: only while you let it listen. You have allowed one that may send the sound to its maker.' : 'Speech recognition: only while you let it listen. It asks first when the sound could leave this computer.')}</li>
      <li>{t('Jobs of the scheduler: a job sends something only through a model, a messenger or a plugin that you have chosen for it.')}</li></ul></section>
    <History changes={changes} texts={texts}/>
  </section>
}
