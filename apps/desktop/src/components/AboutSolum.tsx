import { useI18n, type MessageKey } from '../i18n'
import { thirdPartyNotices } from '../thirdPartyNotices'
import { Group } from './settingsParts'

/** The names of the groups, and of the parts that make Solum. */
export const NOTICE_GROUPS: readonly { id: string; title: MessageKey }[] = [
  { id: 'fonts', title: 'Fonts' },
  { id: 'node', title: 'Node.js' },
  { id: 'web', title: 'App libraries' },
  { id: 'rust', title: 'Rust libraries' },
  { id: 'daemon', title: 'Local service libraries' },
]

/** About Solum → Licences: every bundled font, Node.js and every library of the app, its Rust code and its service. */
export function AboutSolum() {
  const { t } = useI18n()
  return <Group title={t('Licences')} hint={t('The list is made from the lock files when Solum is built.')}>
    <div className="licence-groups">
      {NOTICE_GROUPS.map(({ id, title }) => {
        const group = thirdPartyNotices.groups.find(item => item.id === id)
        if (!group?.components.length) return null
        return <section key={id} className="licence-group" aria-label={t(title)}>
          <h4>{t(title)}</h4>
          <div className="table-wrap"><table className="licence-table" aria-label={t(title)}>
            <thead><tr><th scope="col">{t('Name')}</th><th scope="col">{t('Version')}</th><th scope="col">{t('Licence')}</th><th scope="col">{t('Text')}</th></tr></thead>
            <tbody>
              {group.components.map(component => <tr key={`${component.name}@${component.version}`}>
                <td>{component.name}{component.file && <span className="licence-file"> {component.file}</span>}</td>
                <td>{component.version}</td>
                <td>{component.licence}</td>
                <td>
                  <details>
                    <summary>{t('Text')}</summary>
                    <pre className="licence-text">{thirdPartyNotices.texts[component.text] ?? ''}</pre>
                  </details>
                </td>
              </tr>)}
            </tbody>
          </table></div>
        </section>
      })}
    </div>
  </Group>
}
