/**
 * What the three menus of the message field hold: the provider, its models, and how long that model can think. Pure functions over
 * the rows that solumd reports. An id is always one of those rows and is sent as it is.
 */
import { programIn } from '../../../packages/core/src/models/accountIds'
import { API_VENDORS, apiChoice } from '../../../packages/core/src/models/apiVendors'
import { PROGRAM_NAMES } from '../../../packages/core/src/models/programNames'
import { EFFORTS } from '../../../packages/core/src/settings/settings'
import type { Bootstrap, Effort } from './api'
import { isLanguageModel } from './modelChoice'

type Row = Bootstrap['models'][number]

/** "none" comes only from Antigravity. */
export type Level = Effort | 'none'
const LEVELS: readonly Level[] = ['none', ...EFFORTS]

export interface ModelPick {
  id: string
  name: string
  available: boolean
  /** It names no exact model, so the program takes the one that it is set to. */
  byProgram?: true
  learns?: true
  efforts: readonly Effort[]
  /** Antigravity lists a model once for each level, so there the level is another id and no effort. */
  peers?: readonly { level: Level; id: string; available: boolean }[]
  /** The same model in the faster tier of its program. */
  fast?: string
}

export interface ProviderPick {
  id: string
  name: string
  available: boolean
  /** It runs on this computer, or is paid for by the use of a key. Neither has a plan. */
  without?: 'here' | 'key'
  signedOut?: true
  room?: Row['room']
  models: readonly ModelPick[]
}

/** The program of a model, or the key that it is asked with. */
export const providerIn = (id: string): string => apiChoice(id)?.slot ?? programIn(id)

/** A name without what the menu beside it says already: "GPT-6.2-Sol (Codex)", "Claude Opus (latest)". */
function shortName({ id, name, model }: Row): string {
  const key = apiChoice(id), at = key ? name.lastIndexOf(` (${API_VENDORS[key.vendor].name}`) : -1
  if (at > 0) return name.slice(0, at)
  // Grok lists its models by their ids alone.
  if (name === model && name.startsWith('grok-')) return name.split('-').map(word => word.charAt(0).toUpperCase() + word.slice(1)).join(' ')
  const short = name.replace(/ \((?:Codex|OpenCode|Ollama|latest)\)$/, '')
  if (programIn(id) === 'claude') return short.replace(/^Claude /, '')
  // One for Ollama can be named by the whole place where it was found.
  return programIn(id) === 'ollama' ? short.slice(short.lastIndexOf('/') + 1) : short
}

const pickOf = (row: Row): ModelPick => ({ id: row.id, name: shortName(row), available: row.available, efforts: row.efforts ?? [], ...(row.learns && { learns: true }) })

/** One entry for what is listed once for each level. Only exact rows count, and nothing is made up. */
function agyModels(rows: readonly Row[]): ModelPick[] {
  const families = new Map<string, { row: Row; level: Level }[]>()
  for (const row of rows) {
    const [, family = row.id, level] = row.id.match(new RegExp(`^(.+)-(${LEVELS.join('|')})$`)) ?? []
    families.set(family, [...families.get(family) ?? [], { row, level: level as Level }])
  }
  return [...families.values()].flatMap((peers): ModelPick[] => {
    if (peers.length < 2 || new Set(peers.map(({ level }) => level)).size < peers.length) return peers.map(({ row }) => pickOf(row))
    peers.sort((a, b) => LEVELS.indexOf(a.level) - LEVELS.indexOf(b.level))
    const there = peers.filter(({ row }) => row.available), { row, level } = there.find(peer => peer.level === 'medium') ?? there[0] ?? peers[0]!
    const names = new Set(peers.map(peer => peer.row.name.replace(new RegExp(String.raw`(?:[\s_-]+|\s*\()${peer.level}\)?$`, 'i'), '').trim()))
    return [{ ...pickOf(row), name: names.size === 1 ? [...names][0]! : row.model!.slice(0, -level.length - 1), peers: peers.map(peer => ({ level: peer.level, id: peer.row.id, available: peer.row.available })) }]
  })
}

/** Every provider with its models, in the order of the rows, which is the order of the user. */
export function providersOf(rows: readonly Row[]): ProviderPick[] {
  const found = new Map<string, Row[]>()
  // One account of a program is no model that can be picked: which one answers is chosen once, beside the program.
  for (const row of rows) if (!row.account && isLanguageModel(row)) found.set(providerIn(row.id), [...found.get(providerIn(row.id)) ?? [], row])
  return [...found].map(([id, mine]) => {
    const own = mine.find(row => row.id === id), exact = mine.filter(row => row !== own), first = own ?? mine[0]!, key = apiChoice(first.id)
    const standard = exact.filter(({ serviceTier }) => serviceTier !== 'fast')
    const models = id === 'agy' ? agyModels(standard) : standard.map((row): ModelPick => {
      const fast = exact.find(other => other.serviceTier === 'fast' && other.model === row.model && other.available)
      return { ...pickOf(row), ...(fast && { fast: fast.id }) }
    })
    return {
      id, models: own ? [{ ...pickOf(own), byProgram: true }, ...models] : models, available: mine.some(({ available }) => available),
      name: own?.name ?? (key ? first.name.slice(shortName(first).length + 2, -1) : id === 'opencode' ? PROGRAM_NAMES.opencode : id === 'ollama' ? 'Ollama' : id),
      room: first.room, ...(key ? { without: 'key' } : first.kind !== 'cli' && { without: 'here' }), ...(mine.every(({ signedIn }) => signedIn === false) && { signedOut: true }),
    } satisfies ProviderPick
  })
}

/** The model that an id stands for, also when it is the id of a level or of the faster tier. */
export const modelIn = (provider: ProviderPick | undefined, id: string): ModelPick | undefined =>
  provider?.models.find(model => model.id === id || model.fast === id || model.peers?.some(peer => peer.id === id))

export interface Picked { modelId: string; effort?: Effort }

const KEY = 'solum.model-picks'

/** What was used last with each provider. Like the programs, it is of this computer, and all its windows share it. */
function usedPicks(): Record<string, Picked | undefined> {
  try { return JSON.parse(window.localStorage.getItem(KEY) ?? '{}') as Record<string, Picked> } catch { return {} }
}
export function keepPick(picked: Picked): void {
  try { window.localStorage.setItem(KEY, JSON.stringify({ ...usedPicks(), [providerIn(picked.modelId)]: picked })) } catch { /* Then each provider begins with its default again. */ }
}

/** The model and the level that come with another provider: what was used with it last, as far as that is still there. Without one, Quota. */
export function pickFor(provider?: ProviderPick): Picked {
  const last = usedPicks()[provider?.id ?? 'quota']
  if (!provider) return { modelId: 'quota', effort: last?.effort }
  const model = last && modelIn(provider, last.modelId)
  if (model && (model.peers?.find(({ id }) => id === last.modelId) ?? model).available) return { modelId: last.modelId, effort: last.effort && model.efforts.includes(last.effort) ? last.effort : undefined }
  const there = provider.models.filter(({ available }) => available)
  return { modelId: (there.find(({ learns }) => !learns) ?? there[0])?.id ?? provider.id }
}
