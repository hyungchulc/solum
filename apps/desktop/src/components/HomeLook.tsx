import { useEffect, useState } from 'react'
import type { AppPluginInfo } from '../api'
import type { AppleHomeLook, GoogleHomeService } from '../../../../packages/core/src/connectors/homeLooks'
import { useI18n, type MessageKey } from '../i18n'
import { useApi } from '../workspace'
import { errorMessage } from './ui'

/** What the yes is about: what may then go to a model, one sentence for each source. */
const MAY_GO: Record<AppleHomeLook | GoogleHomeService, MessageKey> = {
  'apple-mail': 'When you ask something in Home, the model that answers, which can be an online service, may then get mails from the chosen mailboxes, with their senders and texts.',
  'apple-notes': 'When you ask something in Home, the model that answers, which can be an online service, may then get notes from the chosen folders, with their texts.',
  'apple-contacts': 'When you ask something in Home, the model that answers, which can be an online service, may then get names and organizations, and an address or a number when your question needs it.',
  gmail: 'When you ask something in Home, the model that answers, which can be an online service, may then get mails of this account, with their senders and texts, and Google gets the words that are searched for.',
  calendar: 'When you ask something in Home, the model that answers, which can be an online service, may then get events of this account, with who is invited, and Google gets the words that are searched for.',
  drive: 'When you ask something in Home, the model that answers, which can be an online service, may then get the picked files of this account, with their texts, and Google gets the words that are searched for.',
}

export function HomeLookSwitch({ source, on, disabled, change }: { source: keyof typeof MAY_GO | AppPluginInfo['contributes']['connectors'][number]; on: boolean; disabled?: boolean; change: (on: boolean) => void }) {
  const { t } = useI18n(), connector = typeof source === 'string' ? undefined : source
  return <div className="space-y-1">
    {/* A plugin can have more than one. */}
    {connector && <strong className="break-words">{connector.title}</strong>}
    <label className="flex items-center gap-2"><button type="button" role="switch" className="mac-switch" aria-label={connector ? t('Let Home look here: {name}', { name: connector.title }) : t('Let Home look here')} aria-checked={on} disabled={disabled} onClick={() => change(!on)}><span/></button><span>{t('Let Home look here')}</span></label>
    <p className="muted break-words">{typeof source === 'string' ? t(MAY_GO[source])
      : t('When you ask something in Home, the model that answers, which can be an online service, may then get what this plugin finds. The plugin and {hosts} get the words that are searched for.', { hosts: source.hosts.join(', ') })}</p>
  </div>
}

/** For an app of this Mac that is connected. Off, until the user says otherwise. */
export function AppleHomeLookSwitch({ source }: { source: AppleHomeLook }) {
  const api = useApi(), [on, setOn] = useState<boolean>(), [failed, setFailed] = useState('')
  useEffect(() => {
    let here = true
    void api.appleHomeLooks().then(({ looks }) => { if (here) setOn(looks.includes(source)) }, failure => { if (here) setFailed(errorMessage(failure)) })
    return () => { here = false }
  }, [api, source])
  const change = (next: boolean) => { setFailed(''); void api.changeAppleHomeLook(source, next).then(({ looks }) => setOn(looks.includes(source)), failure => setFailed(errorMessage(failure))) }
  return <>{on !== undefined && <HomeLookSwitch source={source} on={on} change={change}/>}{failed && <p role="alert">{failed}</p>}</>
}
