import { CHOOSING_MODELS, isChoosing } from '../../../../packages/core/src/settings/settings'
import type { Bootstrap } from '../api'
import { cliName, cliOrder } from '../cliOrder'
import { intlLocale, useI18n } from '../i18n'
import { MODE_NAMES } from '../modelChoice'
import { brand, brandOfModel } from './ProgramBrand'

type Model = Bootstrap['models'][number]
type Translate = ReturnType<typeof useI18n>['t']
const groups = ['cli', 'api', 'device', 'ollama', 'opencode', 'routing'] as const
const routeOrder: readonly string[] = CHOOSING_MODELS

function groupOf(item: Model): typeof groups[number] {
  if (isChoosing(item.id)) return 'routing'
  const source = brandOfModel(item.id, item.name)
  // Ollama reports models outside this computer as API rows.
  if (source === 'opencode' || source === 'ollama') return source
  if (item.kind === 'api') return 'api'
  if (item.kind === 'local') return 'device'
  return 'cli'
}

export function pickerModelName(item: Model, t: Translate, grouped = false): string {
  if (isChoosing(item.id)) return t(MODE_NAMES[item.id])
  const source = brandOfModel(item.id, item.name)
  let name = item.kind === 'cli' ? cliName(item.id, item.name) : item.name
  if (grouped && source === 'opencode') name = name.replace(/ \(OpenCode\)$/, '')
  if (grouped && source === 'ollama') name = name.replace(/ \(Ollama\)$/, '')
  return name + (item.learns ? ' · ' + t('May learn from what you send') : '')
}

export function ModelOptionGroups({ models, available = item => item.available }: {
  models: readonly Model[]
  available?: (model: Model) => boolean
}) {
  const { t, locale } = useI18n()
  const labels = { cli: 'CLI', api: 'API', device: t('On this computer'), ollama: t('Ollama'), opencode: 'OpenCode', routing: t('Routing mode') }
  const collator = new Intl.Collator(intlLocale(locale), { numeric: true, sensitivity: 'base' })
  const byName = (a: Model, b: Model) => collator.compare(a.name, b.name) || a.id.localeCompare(b.id, 'en')
  const apiRank = (model: Model) => {
    const source = brandOfModel(model.id, model.name)
    return source ? brand(source).order : Number.MAX_SAFE_INTEGER
  }

  return <>{groups.map(group => {
    const options = models.filter(item => groupOf(item) === group)
    if (!options.length) return null
    options.sort((a, b) => {
      if (group === 'cli') return cliOrder(a.id, a.name) - cliOrder(b.id, b.name) || byName(a, b)
      if (group === 'api') return apiRank(a) - apiRank(b) || byName(a, b)
      if (group === 'routing') return routeOrder.indexOf(a.id) - routeOrder.indexOf(b.id)
      return byName(a, b)
    })
    return <optgroup key={group} label={labels[group]}>{options.map(item => {
      const disabled = !available(item)
      return <option key={item.id} value={item.id} disabled={disabled}>{pickerModelName(item, t, true)}{disabled ? ' · ' + t('Unavailable') : ''}</option>
    })}</optgroup>
  })}</>
}
