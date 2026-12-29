import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowDown, ArrowUp, X } from 'lucide-react'
import type { Bootstrap, McpServerInfo, ProfileImport, ProfileOverrides, ProfileView, SolumSettings, TaskCategory } from '../api'
import { useApi } from '../workspace'
import { useI18n, type MessageKey } from '../i18n'
import { inLocale } from '../i18n/said'
import { inEnglish, type SolumText } from '../../../../packages/core/src/texts'
import { DEFAULT_PROFILE, profileName } from '../profiles'
import { MAX_RULES_LENGTH, RULE_TASKS, ruleScopes, scopeName } from '../rules'
import { Group, Row, ValueInput } from './settingsParts'
import { errorMessage, memoryNames, useAction } from './ui'

type Path = readonly string[]
type Option = { value: string; label: string }
const TASKS: [TaskCategory, MessageKey][] = [['chat', 'Chat'], ['coding', 'Coding'], ['analysis', 'Analysis'], ['quick_lookup', 'Quick Lookup'], ['local_private', 'Local & Private']]
const EFFORTS: [string, MessageKey][] = [['auto', 'Set by the provider'], ['low', 'Low'], ['medium', 'Medium'], ['high', 'High']]
const SEARCHES: [string, MessageKey][] = [['hybrid', 'Combined'], ['keyword', 'Words'], ['vector', 'Meaning'], ['hierarchy', 'Memory layers']]
const MODES: [string, MessageKey][] = [['auto', 'Auto'], ['manual', 'Manual']]
/** No value of a setting. */
const INHERIT = 'inherit'
const LARGEST_FILE = 5_000_000

const at = (node: object | undefined, path: Path): unknown => path.reduce<unknown>((now, key) => now && Object.hasOwn(now, key) ? (now as Record<string, unknown>)[key] : undefined, node)
/** The same with another value there, or without it. What is left empty goes too. */
function put(node: object, [key, ...rest]: Path, value: unknown): object {
  const { [key]: was, ...others } = node as Record<string, unknown>
  const next = rest.length ? put((was ?? {}) as object, rest, value) : value
  return next === undefined || (rest.length > 0 && !Object.keys(next as object).length) ? others : { ...others, [key]: next }
}

function save(name: string, content: string) {
  const url = URL.createObjectURL(new Blob([content], { type: 'application/json' })), link = document.createElement('a')
  link.href = url; link.download = name.replace(/[^\p{L}\p{N} _-]+/gu, '_') + '.solum-profile.json'; link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

/** Every change goes to solumd at once, for exactly the profile that is on the screen. */
export function ProfilesPanel({ data, settings, changed }: { data: Bootstrap; settings: SolumSettings; changed: () => Promise<void> }) {
  const api = useApi(), { t, locale } = useI18n()
  const [profiles, setProfiles] = useState<ProfileView[]>(), [servers, setServers] = useState<McpServerInfo[]>([])
  const [open, setOpen] = useState<string>(), [name, setName] = useState(''), [asking, setAsking] = useState<ProfileView>(), [folder, setFolder] = useState('')
  const [file, setFile] = useState<{ content: string; preview: ProfileImport }>(), [failure, setFailure] = useState('')
  const { run, busy, error } = useAction(), chooser = useRef<HTMLInputElement>(null)
  const load = useCallback(async () => {
    try { const [all, mine] = await Promise.all([api.profiles(), api.mcpServers()]); setProfiles(all.profiles); setServers(mine.servers); setFailure('') }
    catch (problem) { setFailure(errorMessage(problem)) }
  }, [api])
  useEffect(() => { void load() }, [load])
  /** After a refusal too, because what is on the screen is old then. */
  const act = (key: string, work: () => Promise<{ profiles: ProfileView[] }>) => run(key, async () => {
    try { setProfiles((await work()).profiles) } catch (problem) { await load(); throw problem }
    await changed()
  })
  const words = (text: SolumText) => inLocale(text, locale) ?? inEnglish(text)
  const view = profiles?.find(({ id }) => id === open && id !== DEFAULT_PROFILE)
  const serverName = (id: string) => servers.find(server => server.id === id)?.name ?? id

  return <fieldset disabled={!!busy || !profiles} className="settings-fields">
    {(failure || error) && <p role="alert">{failure || error}</p>}
    <Group title={t('Profiles')} hint={t('A profile only narrows what Settings and Connections allow. You choose it below the message, and each chat keeps its own.')}>
      {profiles?.map(profile => <Row key={profile.id} label={profileName(profile, t)} hint={profile.id === DEFAULT_PROFILE ? t('What Settings says.') : [t('Chats: {count}', { count: profile.chats }), ...profile.folders].join(' · ')}>
        {profile.id !== DEFAULT_PROFILE && <button type="button" className="btn" aria-expanded={open === profile.id} aria-label={t('Edit {item}', { item: profile.name })} onClick={() => { setOpen(open === profile.id ? undefined : profile.id); setAsking(undefined) }}>{t('Edit')}</button>}
        <button type="button" className="btn" aria-label={t('Duplicate {item}', { item: profileName(profile, t) })} onClick={() => void act('copy', async () => { const made = await api.createProfile(t('Copy of {name}', { name: profileName(profile, t) }).slice(0, 100), profile.id); setOpen(made.id); return made })}>{t('Duplicate')}</button>
        {profile.id !== DEFAULT_PROFILE && <><button type="button" className="btn" aria-label={t('Export {item}', { item: profile.name })} onClick={() => void run('export', async () => { const made = await api.exportProfile(profile.id); save(made.name, made.content) })}>{t('Export')}</button>
          <button type="button" className="btn danger" aria-label={t('Delete {item}', { item: profile.name })} onClick={() => setAsking(profile)}>{t('Delete')}</button></>}
      </Row>)}
      <form className="settings-list-add" onSubmit={event => { event.preventDefault(); void act('new', async () => { const made = await api.createProfile(name); setName(''); setOpen(made.id); return made }) }}>
        <input aria-label={t('Name of the new profile')} placeholder={t('Name of the new profile')} maxLength={100} value={name} onChange={event => setName(event.target.value)}/>
        <button className="btn" disabled={!name.trim()}>{t('Create')}</button>
        <input hidden type="file" accept=".json,application/json" ref={chooser} onChange={event => {
          const [chosen] = Array.from(event.target.files ?? []); event.target.value = ''
          if (chosen) void run('read', async () => {
            if (chosen.size > LARGEST_FILE * 3) throw new Error(t('This file is too large for a profile.'))
            const content = await chosen.text(); setFile({ content, preview: (await api.previewProfile(content)).preview })
          })
        }}/>
        <button type="button" className="btn" onClick={() => chooser.current?.click()}>{t('Import from a file…')}</button>
      </form>
      <p className="settings-hint">{t('An exported file has your rules as you wrote them, and MCP servers by name only, without address or secret. It has no folders.')}</p>
    </Group>
    {asking && <section className="settings-confirm" role="alertdialog" aria-label={t('Delete {item}', { item: asking.name })}>
      <h3>{t('Delete the profile “{name}”?', { name: asking.name })}</h3>
      <p>{t('Its chats stay ({count}). To go on in one of them, you choose another profile there. What was written under this one does not go along then.', { count: asking.chats })}</p>
      <div><button type="button" className="btn" onClick={() => setAsking(undefined)}>{t('Cancel')}</button><button type="button" className="btn danger" onClick={() => void act('delete', async () => { const done = await api.deleteProfile(asking); return done }).then(() => setAsking(undefined))}>{t('Delete')}</button></div>
    </section>}
    {file && <section className="settings-confirm" role="alertdialog" aria-label={t('Import this profile?')}>
      <h3>{t('Import the profile “{name}”?', { name: file.preview.name })}</h3>
      <p>{t('This makes a new profile with exactly this. No chat goes under it until you choose it, and it switches nothing on that is off here.')}</p>
      <Sets overrides={file.preview.overrides} models={data.models} serverName={serverName}/>
      {!!file.preview.notes.length && <ul className="warning rounded-lg p-3">{file.preview.notes.map((note, index) => <li key={index}>{words(note)}</li>)}</ul>}
      <div><button type="button" className="btn" onClick={() => setFile(undefined)}>{t('Cancel')}</button>
        <button type="button" className="btn primary" onClick={() => void act('import', async () => { const { content, preview } = file; setFile(undefined); return api.importProfile(content, preview.digest) })}>{t('Import')}</button></div>
    </section>}
    {view && profiles && <Editor key={view.id} view={view} profiles={profiles} data={data} settings={settings} servers={servers} words={words}
      change={next => act('change', () => api.changeProfile(view, next))} folders={<Group title={t('Folders')} hint={t('Choose a folder in the list below the message, and the chat goes under this profile. Other programs on this computer can name the folder that they work in. The nearest folder counts.')}>
        {view.folders.map(path => <Row key={path} label={path}><button type="button" className="btn" aria-label={t('Remove {item}', { item: path })} onClick={() => void act('unbind', () => api.unbindProfile(view.id, path))}>{t('Remove')}</button></Row>)}
        <form className="settings-list-add" onSubmit={event => { event.preventDefault(); void act('bind', async () => { const done = await api.bindProfile(view.id, folder); setFolder(''); return done }) }}>
          <input aria-label={t('Whole path of a folder')} placeholder={t('Whole path of a folder')} value={folder} onChange={event => setFolder(event.target.value)}/><button className="btn" disabled={!folder.trim()}>{t('Add')}</button></form>
      </Group>}/>}
  </fieldset>
}

const PATHS: [Path, MessageKey][] = [
  [['models', 'routingMode'], 'Routing mode'], [['models', 'defaultProvider'], 'Default provider'], [['models', 'reasoningEffort'], 'Reasoning effort'], [['models', 'monthlyBudgetUsd'], 'Monthly budget (USD)'],
  [['allowedProviders'], 'Models it may use'], [['memory', 'read'], 'Read a memory'], [['memory', 'activeSystem'], 'Which memory'], [['memory', 'retrievalMode'], 'Search method'],
  [['privacy', 'onDeviceOnly'], 'Only on this computer'], [['privacy', 'webSearch'], 'Search of the web'], [['privacy', 'keepSentText'], 'Keep the exact words, too'],
]

/** All that a profile from a file sets, also the rules word for word, because a model will follow them. */
function Sets({ overrides, models, serverName }: { overrides: ProfileOverrides; models: Bootstrap['models']; serverName: (id: string) => string }) {
  const { t } = useI18n(), modelName = (id: string) => models.find(model => model.id === id)?.name ?? id
  const known = new Map([...MODES, ...EFFORTS, ...SEARCHES])
  const word = (value: unknown): string => Array.isArray(value) ? value.map(one => modelName(String(one))).join(', ') || t('None') : typeof value === 'boolean' ? t(value ? 'Yes' : 'No') : known.has(String(value)) ? t(known.get(String(value))!) : String(value) in memoryNames ? memoryNames[value as Bootstrap['activeMemorySystem']] : modelName(String(value))
  const rows: [string, string][] = [
    ...PATHS.flatMap(([path, label]): [string, string][] => { const value = at(overrides, path); return value === undefined ? [] : [[t(label), word(value)]] }),
    ...TASKS.flatMap(([task, label]): [string, string][] => { const model = overrides.models?.taskOverrides?.[task]; return model === undefined ? [] : [[t(label), model ? modelName(model) : t('Use default')]] }),
    ...(overrides.memoryScope?.kind === 'plugin' ? [[t('Which memory'), overrides.memoryScope.pluginId] as [string, string]] : []),
    ...(overrides.enabledMcpServers ? [[t('Tools'), overrides.enabledMcpServers.map(id => `${serverName(id)}: ${overrides.mcpTools?.[id]?.join(', ') ?? t('all that are switched on')}`).join(' · ') || t('None')] as [string, string]] : []),
  ]
  return <>{rows.length ? <dl>{rows.map(([label, value], index) => <div key={index} className="flex gap-2"><dt className="muted">{label}</dt><dd className="break-all">{value}</dd></div>)}</dl> : !overrides.harness && <p className="muted">{t('It sets nothing.')}</p>}
    {Object.entries(overrides.harness ?? {}).map(([scope, text]) => <div key={scope}><p>{t('Rules for {model}', { model: scopeName(scope, models, t) })}</p><pre className="rules-text">{text}</pre></div>)}</>
}

function Editor({ view, profiles, data, settings, servers, words, change, folders }: {
  view: ProfileView; profiles: ProfileView[]; data: Bootstrap; settings: SolumSettings; servers: McpServerInfo[]; words: (text: SolumText) => string
  change: (next: { name?: string; extends?: string; overrides?: ProfileOverrides }) => Promise<boolean>; folders: ReactNode
}) {
  const { t } = useI18n(), { overrides, values, sources } = view
  const [scope, setScope] = useState('global'), [drafts, setDrafts] = useState<Record<string, string>>({})
  const modelName = (id: string) => id === 'auto' ? t('Auto') : id === 'ollama' ? t('Every Ollama model') : data.models.find(model => model.id === id)?.name ?? id
  const set = (path: Path, value: unknown) => change({ overrides: put(overrides, path, value) as ProfileOverrides })
  const options = (list: [string, MessageKey][]): Option[] => list.map(([value, label]) => ({ value, label: t(label) }))

  /** One setting: where it comes from, and the way back when it is set here. */
  function field(label: string, path: Path, control: ReactNode, { hint, id, also = [] }: { hint?: string; id?: string; also?: Path[] } = {}) {
    const from = sources[path.join('.')], own = from === view.id, parent = profiles.find(profile => profile.id === from)
    return <Row key={path.join('.')} label={label} id={id} hint={hint}>{control}
      <span className="muted text-xs">{from === undefined ? t('As in Settings') : t('From the profile “{name}”', { name: own ? view.name : parent?.name ?? from })}</span>
      {own && <button type="button" className="btn" aria-label={t('Reset {setting}', { setting: label })} onClick={() => void change({ overrides: [path, ...also].reduce<object>((now, one) => put(now, one, undefined), overrides) as ProfileOverrides })}>{t('Reset')}</button>}
    </Row>
  }
  function choice(label: MessageKey, path: Path, list: Option[], usual: unknown, { hint, read = (value: string): unknown => value }: { hint?: MessageKey; read?: (value: string) => unknown } = {}) {
    const own = at(overrides, path), id = `profile-${path.join('-')}`, inherited = at(values, path) ?? usual
    const named = own === undefined ? list.find(({ value }) => value === String(inherited))?.label : undefined
    // One that this list does not have, such as a model that is not installed, is shown all the same.
    const all = own === undefined || list.some(({ value }) => value === String(own)) ? list : [...list, { value: String(own), label: modelName(String(own)) }]
    return field(t(label), path, <select id={id} aria-label={t(label)} value={own === undefined ? INHERIT : String(own)} onChange={event => void set(path, event.target.value === INHERIT ? undefined : read(event.target.value))}>
      <option value={INHERIT}>{named ? t('Inherited: {value}', { value: named }) : t('Inherited')}</option>{all.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}</select>, { hint: hint && t(hint), id })
  }

  const askable = [...new Set([...data.models.filter(model => model.available && model.id !== 'auto').map(({ id }) => id)])], modelOptions = askable.map(id => ({ value: id, label: modelName(id) }))
  const only = overrides.allowedProviders, shown = values.allowedProviders
  const more = [...askable.filter(id => id !== 'solum-local'), ...(askable.some(id => id.startsWith('ollama/')) ? ['ollama'] : [])].filter(id => !only?.includes(id))
  const yes = (value: string) => value === 'true'
  const on = (server: McpServerInfo) => server.tools.filter(({ mode }) => mode !== 'off').map(({ name }) => name)
  /** What is chosen, server by server. One without a list of its own has all that are switched on. */
  const chosen = new Map((values.enabledMcpServers ?? servers.map(({ id }) => id)).map(id => { const server = servers.find(server => server.id === id); return [id, values.mcpTools?.[id] ?? (server ? on(server) : [])] }))
  function pickTool(server: McpServerInfo, tool: string, use: boolean) {
    const next = new Map(values.enabledMcpServers ? chosen : [...chosen].filter(([, tools]) => tools.length)), was = next.get(server.id) ?? [], tools = use ? [...was, tool] : was.filter(name => name !== tool)
    if (tools.length) next.set(server.id, tools); else next.delete(server.id)
    return change({ overrides: { ...overrides, enabledMcpServers: [...next.keys()], mcpTools: Object.fromEntries(next) } })
  }
  const tools = servers.flatMap(server => server.tools.filter(tool => tool.mode !== 'off' || (values.enabledMcpServers && chosen.get(server.id)?.includes(tool.name))).map(tool => ({ server, tool })))
  const folderScope = overrides.memoryScope?.kind === 'folder' ? overrides.memoryScope.folder : '', memoryKind = values.memory?.activeSystem ?? settings.memory.activeSystem
  const scopes = [...ruleScopes(data.models, Object.keys(values.harness ?? {})), ...RULE_TASKS.map(([of]) => of)], text = drafts[scope] ?? values.harness?.[scope] ?? ''
  const forget = () => setDrafts(({ [scope]: _, ...others }) => others)

  return <section aria-label={t('Edit {item}', { item: view.name })}>
    {!!view.problems.length && <ul className="warning rounded-lg p-3" aria-label={t('What does not work here')}>{view.problems.map((problem, index) => <li key={index}>{words(problem)}</li>)}</ul>}
    <Group title={view.name}>
      <Row label={t('Name')} id="profile-name"><ValueInput id="profile-name" label={t('Name')} value={view.name} onChange={next => change({ name: String(next) })}/></Row>
      <Row label={t('Based on')} id="profile-based-on" hint={t('What is not set here comes from there, and what is set nowhere from Settings.')}><select id="profile-based-on" value={view.extends ?? DEFAULT_PROFILE} onChange={event => void change({ extends: event.target.value })}>
        {profiles.filter(({ id }) => id !== view.id).map(profile => <option key={profile.id} value={profile.id}>{profileName(profile, t)}</option>)}</select></Row>
    </Group>
    <Group title={t('Models')}>
      {choice('Routing mode', ['models', 'routingMode'], options(MODES), settings.models.routingMode)}
      {choice('Default provider', ['models', 'defaultProvider'], modelOptions, settings.models.defaultProvider)}
      {choice('Reasoning effort', ['models', 'reasoningEffort'], options(EFFORTS), settings.models.reasoningEffort)}
      {field(t('Monthly budget (USD)'), ['models', 'monthlyBudgetUsd'], <ValueInput id="profile-monthlyBudgetUsd" label={t('Monthly budget (USD)')} min={0} max={1_000_000} value={overrides.models?.monthlyBudgetUsd ?? values.models?.monthlyBudgetUsd ?? settings.models.monthlyBudgetUsd} onChange={usd => set(['models', 'monthlyBudgetUsd'], usd)}/>,
        { id: 'profile-monthlyBudgetUsd', hint: t('Auto stops here at this much, counted over the whole workspace. The lower one of this and the budget in Settings counts.') })}
      {field(t('Models it may use'), ['allowedProviders'], <div className="settings-list">
        {only ? <ol className="provider-priority" aria-label={t('Models it may use')}>{only.map((id, index) => <li key={id}><span>{index + 1}. {modelName(id)}</span>
          {([-1, 1] as const).map(step => <button key={step} type="button" className="icon" disabled={index + step < 0 || index + step >= only.length} aria-label={t(step === -1 ? 'Move {item} up' : 'Move {item} down', { item: modelName(id) })} onClick={() => {
            const next = [...only]; [next[index], next[index + step]] = [next[index + step]!, next[index]!]; void set(['allowedProviders'], next)
          }}>{step === -1 ? <ArrowUp/> : <ArrowDown/>}</button>)}
          <button type="button" className="icon" aria-label={t('Remove {item}', { item: modelName(id) })} onClick={() => void set(['allowedProviders'], only.filter(other => other !== id))}><X/></button></li>)}
          {!only.length && <li><span>{t('Only Solum Local.')}</span></li>}</ol> : <p className="muted">{shown ? shown.map(modelName).join(', ') || t('Only Solum Local.') : t('All that Settings allows, in that order.')}</p>}
        <select aria-label={t('Add a model')} value="" onChange={event => void set(['allowedProviders'], [...only ?? [], event.target.value])}><option value="" disabled>{t(only ? 'Add a model' : 'Use only…')}</option>{more.map(id => <option key={id} value={id}>{modelName(id)}</option>)}</select>
      </div>, { hint: t('Auto asks them in this order, and only those that Settings lets it ask.') })}
      {TASKS.map(([task, label]) => choice(label, ['models', 'taskOverrides', task], [{ value: '', label: t('Use default') }, ...modelOptions], settings.models.taskOverrides[task]))}
    </Group>
    <Group title={t('Tools')} hint={t('Only tools that are switched on under Connections are here, and whether one asks first stays as it is there. Once you choose here, one that you switch on later is used only after you choose it here, too.')}>
      {field(t('MCP servers and tools'), ['enabledMcpServers'], <span>{values.enabledMcpServers ? t('Tools: {count}', { count: tools.filter(({ server, tool }) => server.enabled && tool.mode !== 'off' && chosen.get(server.id)?.includes(tool.name)).length }) : t('All that are switched on')}</span>, { also: [['mcpTools']] })}
      {tools.map(({ server, tool }) => { const name = `${server.name}: ${tool.name}`, off = !server.enabled || tool.mode === 'off'
        return <Row key={server.id + tool.name} label={name} id={`profile-tool-${server.id}-${tool.name}`} hint={off ? t('Switched off under Connections, so it is not used.') : undefined}>
          <input type="checkbox" id={`profile-tool-${server.id}-${tool.name}`} checked={!!chosen.get(server.id)?.includes(tool.name)} onChange={event => void pickTool(server, tool.name, event.target.checked)}/></Row> })}
      {!tools.length && <p className="muted">{t('No tool is switched on.')}</p>}
    </Group>
    <Group title={t('Memory')}>
      {choice('Read a memory', ['memory', 'read'], [{ value: 'true', label: t('Yes') }, { value: 'false', label: t('No') }], true, { read: yes, hint: 'Without it, a chat gets only what you write and attach.' })}
      {choice('Which memory', ['memory', 'activeSystem'], data.memoryStatuses.map(({ kind }) => ({ value: kind, label: memoryNames[kind] })), settings.memory.activeSystem, { hint: 'It is only read, and stays the one in use everywhere else. Chats under a profile with a memory of its own do not go into a forest that takes every chat.' })}
      {field(t('Only this folder of it'), ['memoryScope'], <ValueInput id="profile-memory-folder" label={t('Only this folder of it')} value={folderScope || (values.memoryScope?.kind === 'folder' ? values.memoryScope.folder : '')} placeholder={t('The whole memory')}
        onChange={path => set(['memoryScope'], String(path).trim() ? { kind: 'folder', folder: String(path).trim() } : { kind: 'workspace' })}/>, { id: 'profile-memory-folder', hint: t('A whole path in {folder}', { folder: data.memoryStatuses.find(({ kind }) => kind === memoryKind)?.rootDir ?? '…' }) })}
      {choice('Search method', ['memory', 'retrievalMode'], options(SEARCHES), settings.memory.retrievalMode)}
    </Group>
    <Group title={t('What leaves your computer')}>
      {choice('Only on this computer', ['privacy', 'onDeviceOnly'], [{ value: 'true', label: t('Yes') }, { value: 'false', label: t('No') }], false, { read: yes, hint: 'Only models that run here answer, and no tool is used.' })}
      {choice('Search of the web', ['privacy', 'webSearch'], [{ value: 'true', label: t('When you allow it in the chat') }, { value: 'false', label: t('Never') }], true, { read: yes })}
      {choice('Keep the exact words, too', ['privacy', 'keepSentText'], [{ value: 'true', label: t('Only when Settings does') }, { value: 'false', label: t('Never') }], settings.privacy.keepSentText, { read: yes })}
    </Group>
    <Group title={t('Rules')} hint={t('They go to the model after your own rules and win where both differ. The rules of Solum itself stay first.')}>
      <Row label={t('Rules for')} id="profile-rules-for"><select id="profile-rules-for" value={scope} onChange={event => setScope(event.target.value)}>{scopes.map(of => <option key={of} value={of}>{scopeName(of, data.models, t)}{values.harness?.[of] ? ' ·' : ''}</option>)}</select></Row>
      <textarea className="field" rows={6} maxLength={MAX_RULES_LENGTH} aria-label={t('Rules for {model}', { model: scopeName(scope, data.models, t) })} value={text} onChange={event => setDrafts(now => ({ ...now, [scope]: event.target.value }))}/>
      {field(scopeName(scope, data.models, t), ['harness', scope], <button type="button" className="btn primary" disabled={drafts[scope] === undefined || drafts[scope] === (values.harness?.[scope] ?? '')} onClick={() => void set(['harness', scope], text).then(done => { if (done) forget() })}>{t('Save rules')}</button>)}
    </Group>
    {folders}
  </section>
}
