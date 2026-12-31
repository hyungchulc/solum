import { useState } from 'react'
import type { CliPermissionCli, CliPermissionEffects, CliPermissionPreset } from '../../../../packages/core/src/models/cliPermissions'
import type { CliPresetOffer } from '../../../../packages/core/src/models/cliStart'
import type { CliBypassAuditEntry } from '../../../../packages/core/src/models/cliPermissionStore'
import type { CliCapabilityResult } from '../api'
import { formatElapsed, formatMoment, useI18n, type MessageKey } from '../i18n'
import { inLocale } from '../i18n/said'
import { useApi } from '../workspace'
import { Disclosure, errorMessage, Modal, StatusPill, useAction } from './ui'

/** The version of the warning below. A daemon with other terms refuses a yes to this one. */
const TERMS = 1
const PRESET_NAMES = { manual: 'Manual', auto: 'Auto (approve for me)', bypass: 'Bypass permissions' } as const satisfies Record<CliPermissionPreset, MessageKey>
const WHAT = {
  manual: 'As until now: Solum starts it without tools, so it can only write an answer. Nobody can answer a question of the program there, so whatever would need a yes is refused.',
  auto: 'It uses its own tools, and checks itself what is safe instead of asking you. What it does not let through is refused.',
  bypass: 'It uses its own tools and asks nobody. Its own protection is off.',
} as const satisfies Record<CliPermissionPreset, MessageKey>
const EFFECTS = { fileWrites: 'Write files', shell: 'Run a command', network: 'Use the network' } as const satisfies Partial<Record<keyof CliPermissionEffects, MessageKey>>

const ENDS = { answered: 'Answered', failed: 'Failed', limit: 'Limit reached', timeout: 'Took too long', stopped: 'Stopped', offline: 'Not reached' } as const satisfies Record<CliBypassAuditEntry['outcome'], MessageKey>

/** The runs with Bypass permissions, also from before the user went back to Manual. Read when it is opened. */
export function BypassRuns({ cli }: { cli: CliPermissionCli }) {
  const api = useApi(), { t, locale } = useI18n(), [runs, setRuns] = useState<CliBypassAuditEntry[]>(), [next, setNext] = useState<number>(), [problem, setProblem] = useState('')
  const load = (before?: number) => { void api.cliBypassRuns(cli, before).then(({ entries, nextBefore }) => { setRuns(now => before === undefined ? entries : [...now ?? [], ...entries]); setNext(nextBefore); setProblem('') }, failure => setProblem(errorMessage(failure))) }
  return <Disclosure title={t('Runs with Bypass permissions')} onOpen={open => { if (open) load() }}>
    {problem && <p role="alert">{problem}</p>}
    {runs && !runs.length && <p className="muted">{t('There was none.')}</p>}
    {!!runs?.length && <ul>{runs.map(({ id, startedAt, durationMs, outcome, cliVersion }) => <li key={id}>
      {[formatMoment(locale, startedAt), t(ENDS[outcome]), ...(durationMs === null ? [] : [formatElapsed(locale, Math.round(durationMs / 1000))]), cliVersion].join(' · ')}</li>)}</ul>}
    {next !== undefined && <button type="button" className="btn" onClick={() => load(next)}>{t('Show more')}</button>}
    <p className="muted">{t('Solum sees when such a run began and how it ended, and not what the program did in it. One that was cut off together with Solum is missing here.')}</p>
  </Disclosure>
}

/** How Solum starts one program for messages in the chat. Only what the last look at the installed version has shown can be chosen. */
export function CliPresetChoice({ cli, name, preset, checked, busy, changed }: { cli: CliPermissionCli; name: string; preset: CliPermissionPreset; checked?: CliCapabilityResult; busy: boolean; changed: () => unknown }) {
  const api = useApi(), { t, locale } = useI18n(), action = useAction(), [warning, setWarning] = useState<{ version: string; fingerprint: string }>()
  const waits = busy || !!action.busy, offers = checked?.offers, version = checked?.version
  const choose = (next: CliPermissionPreset) => {
    if (next === 'bypass') { if (version && offers?.bypass.capabilityFingerprint) setWarning({ version, fingerprint: offers.bypass.capabilityFingerprint }); return }
    void action.run(next, () => api.setCliPreset(cli, next).finally(changed))
  }
  const allow = () => action.run('bypass', async () => {
    const { version: cliVersion, fingerprint: capabilityFingerprint } = warning!
    try { await api.acceptCliBypass(cli, { cliVersion, capabilityFingerprint, termsVersion: TERMS, affirmative: true }) } finally { setWarning(undefined); changed() }
  })
  const line = (offer?: CliPresetOffer) => !offer ? t('Check the program first.') : offer.can ? t('It may: {what}', { what: Object.entries(EFFECTS).filter(([key]) => offer.allows?.[key as keyof typeof EFFECTS]).map(([, text]) => t(text)).join(', ') })
    : offer.problem && inLocale(offer.problem, locale) || t('Unavailable')

  return <><fieldset className="space-y-2 min-w-0" disabled={waits}>
    <legend className="flex flex-wrap items-center gap-2"><strong>{t('How Solum starts {name} for the chat', { name })}</strong>{preset !== 'manual' && <StatusPill tone="warning">{t(PRESET_NAMES[preset])}</StatusPill>}</legend>
    {(['manual', 'auto', 'bypass'] as const).map(one => {
      const offer = one === 'manual' ? undefined : offers?.[one], can = one === 'manual' || one === preset || !!offer?.can
      return <label key={one} className="flex items-start gap-2">
        <input type="radio" name={`cli-preset-${cli}`} value={one} checked={preset === one} disabled={!can} onChange={() => choose(one)}/>
        <span className="min-w-0 break-words"><strong>{t(PRESET_NAMES[one])}</strong><span className="block muted">{t(WHAT[one])}</span>
          {one !== 'manual' && (one !== preset || offer) && <span className="block muted">{line(offer)}</span>}
          {one === 'auto' && cli === 'codex' && <span className="block muted">{t('Its sandbox lets it write only in the folder where it starts, so files that it makes are gone after the answer.')}</span>}</span>
      </label>
    })}
    <p className="muted">{t('This counts only for messages that you send in the chat. Jobs, messengers, meetings, incognito, private mode, and answers that use the web or a tool of a server stay in Manual. The answer says how it ran.')}</p>
    <p className="muted">{t('It starts in an empty folder that is removed after the answer, so tell it where to put a file that has to stay.')}</p>
    {preset !== 'manual' && <div className="actions"><button type="button" className="btn" onClick={() => choose('manual')}>{t('Back to Manual now')}</button></div>}
    {action.error && <p role="alert">{action.error}</p>}
    {warning && <Modal title={t('Let {name} {version} do everything?', { name, version: warning.version })} close={() => setWarning(undefined)} busy={!!action.busy}>
      <div className="space-y-3">
        <p>{t('It then asks nobody any more, and its own sandbox is off. It can read, change and delete your files, run any command and use the network, with all your rights.')}</p>
        <p>{t('A text in your notes, files or pages could lead it to do something that you do not want. Solum cannot stop a single step.')}</p>
        <p>{t('Your yes counts only for this version, and only for messages in the chat where you have chosen {name} yourself. Each run is written down. You can take it back at any time, which also stops what is running. What it has done until then stays.', { name })}</p>
        <div className="actions"><button type="button" className="btn" disabled={!!action.busy} onClick={() => setWarning(undefined)}>{t('Cancel')}</button>
          <button type="button" className="btn danger" disabled={!!action.busy} onClick={() => void allow()}>{t('Let it do everything')}</button></div>
      </div>
    </Modal>}
  </fieldset>
  <BypassRuns cli={cli}/></>
}
