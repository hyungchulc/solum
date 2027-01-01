import { APPLE_MODEL } from '../../../../packages/core/src/models/modelsHere'
import { API_VENDOR_IDS } from '../../../../packages/core/src/models/apiVendors'
import { Mark } from './ui'
import openaiLight from '../assets/program-logos/openai/OAI_OpenAI-Blossom_Black.svg'
import openaiDark from '../assets/program-logos/openai/OAI_OpenAI-Blossom_White.svg'
import spacexsiLight from '../assets/program-logos/spacexsi/spacex-symbol-black.svg'
import spacexsiDark from '../assets/program-logos/spacexsi/spacex-symbol-white.svg'
import antigravityLight from '../assets/program-logos/antigravity/antigravity-symbol-one-color.svg'
import antigravityDark from '../assets/program-logos/antigravity/antigravity-symbol-one-color-reverse.svg'
import opencodeLight from '../assets/program-logos/opencode/opencode-logo-light.svg'
import opencodeDark from '../assets/program-logos/opencode/opencode-logo-dark.svg'

/**
 * One catalogue for every program that Solum can show, so that Setup, Settings and every model picker use the same
 * name, the same logo and the same order (issue 946).
 *
 * A logo is the maker's own file, used unchanged and only to name that maker's program; light and dark are two files of
 * the same mark. Where a maker does not allow it, `whyNoLogo` says why and the name stands alone. Source, date and rule
 * of each maker are written in docs/program-logos.md, and `programBrand.test.tsx` checks that every reason is there.
 */
export type BrandId =
  | 'claude' | 'codex' | 'antigravity' | 'grok-cli' | 'grok-build' | 'cursor-cli' | 'opencode'
  | 'ollama' | 'apple' | 'solum-local'
  | 'openai-api' | 'anthropic-api' | 'xai-api' | 'gemini-api'

export type BrandGroup = 'program' | 'computer' | 'api'

export interface BrandLogo {
  /** The file for a light background. */
  light: string
  /** The file for a dark background. */
  dark: string
  /** The maker's file name, kept as it was, so that a change against the source is visible. */
  lightFile: string
  darkFile: string
  /** Optical scale of the mark's own proportions, so that marks of different shapes look the same size. */
  scale?: number
}

export interface ProgramBrand {
  id: BrandId
  /** The name that is shown everywhere. Product names are not translated. */
  name: string
  group: BrandGroup
  /** The order inside the group, in Setup, in Settings and in every picker. */
  order: number
  logo?: BrandLogo
  /** Written reason when only the name is shown (it appears in docs/program-logos.md). */
  whyNoLogo?: string
}

export const PROGRAM_BRANDS: readonly ProgramBrand[] = [
  { id: 'claude', name: 'Claude Code', group: 'program', order: 1,
    whyNoLogo: "Anthropic's Trademark Guidelines allow its marks only as specifically permitted and in materials approved beforehand, and name marketing@anthropic.com for that approval; until it is given, only the name is used." },
  { id: 'codex', name: 'Codex', group: 'program', order: 2,
    logo: { light: openaiLight, dark: openaiDark, lightFile: 'OAI_OpenAI-Blossom_Black.svg', darkFile: 'OAI_OpenAI-Blossom_White.svg' } },
  { id: 'antigravity', name: 'Antigravity CLI', group: 'program', order: 3,
    logo: { light: antigravityLight, dark: antigravityDark, lightFile: 'antigravity-symbol-one-color.svg', darkFile: 'antigravity-symbol-one-color-reverse.svg' } },
  { id: 'grok-cli', name: 'Grok CLI', group: 'program', order: 4,
    logo: { light: spacexsiLight, dark: spacexsiDark, lightFile: 'spacex-symbol-black.svg', darkFile: 'spacex-symbol-white.svg', scale: 1.28 } },
  { id: 'grok-build', name: 'Grok Build', group: 'program', order: 5,
    logo: { light: spacexsiLight, dark: spacexsiDark, lightFile: 'spacex-symbol-black.svg', darkFile: 'spacex-symbol-white.svg', scale: 1.28 } },
  { id: 'cursor-cli', name: 'Cursor CLI', group: 'program', order: 6,
    whyNoLogo: "cursor.com/brand offers its logos to represent Cursor itself and gives no permission to place a Cursor mark inside another app; cursor.com/brand also says Cursor is now Grok Build. Only the name is used." },
  { id: 'opencode', name: 'OpenCode', group: 'program', order: 7,
    logo: { light: opencodeLight, dark: opencodeDark, lightFile: 'opencode-logo-light.svg', darkFile: 'opencode-logo-dark.svg' } },
  { id: 'ollama', name: 'Ollama', group: 'computer', order: 10,
    whyNoLogo: 'Ollama publishes no brand page or licence for its logo; the only files are inside its own app and a GitHub issue. Only the name is used.' },
  { id: 'apple', name: 'Apple Intelligence', group: 'computer', order: 11,
    whyNoLogo: "Apple's Guidelines for Using Apple Trademarks and Copyrights allow the Apple logo only under an express written trademark licence and other Apple graphic symbols not at all; Apple Intelligence is named in text only." },
  { id: 'solum-local', name: 'Solum Local', group: 'computer', order: 12 },
  { id: 'openai-api', name: 'OpenAI API', group: 'api', order: 20,
    logo: { light: openaiLight, dark: openaiDark, lightFile: 'OAI_OpenAI-Blossom_Black.svg', darkFile: 'OAI_OpenAI-Blossom_White.svg' } },
  { id: 'anthropic-api', name: 'Anthropic API', group: 'api', order: 21,
    whyNoLogo: "Anthropic's Trademark Guidelines allow its marks only as specifically permitted and in materials approved beforehand, and name marketing@anthropic.com for that approval; until it is given, only the name is used." },
  { id: 'xai-api', name: 'xAI API', group: 'api', order: 22,
    logo: { light: spacexsiLight, dark: spacexsiDark, lightFile: 'spacex-symbol-black.svg', darkFile: 'spacex-symbol-white.svg', scale: 1.28 } },
  { id: 'gemini-api', name: 'Gemini API', group: 'api', order: 23,
    whyNoLogo: "Google's brand guidance asks for permission before its product marks are used outside plain text, and the Gemini API has no press page that offers a mark; only the name is used." },
]

const BY_ID = new Map(PROGRAM_BRANDS.map(brand => [brand.id, brand]))
export const brand = (id: BrandId): ProgramBrand => BY_ID.get(id)!

/** The programs of the first group, in the order that the catalogue gives them. */
export const PROGRAM_ORDER: readonly BrandId[] = ['claude', 'codex', 'antigravity', 'grok-cli', 'grok-build', 'cursor-cli', 'opencode']
/** One program row of the model list (not an exact version, an account or a key). OpenCode models stand for OpenCode. */
export const isProgramModelId = (id: string) => id === 'claude' || id === 'codex' || id === 'agy' || id === 'grok' || id === 'cursor-agent' || id === 'opencode' || id.startsWith('opencode/')
/**
 * The program rows of a list, one for each command in the order of the catalogue. OpenCode is one program whatever
 * models it offers: the chosen one, else the first that is available, else the first, stands for it.
 */
export function programRowsByBrand<T extends { id: string; name?: string; available?: boolean }>(rows: readonly T[], chosen?: string): { brand: BrandId; row: T }[] {
  const out: { brand: BrandId; row: T }[] = []
  for (const id of PROGRAM_ORDER) {
    const mine = rows.filter(row => isProgramModelId(row.id) && brandOfModel(row.id, row.name) === id)
    if (!mine.length) continue
    if (id === 'opencode') out.push({ brand: id, row: mine.find(row => row.id === chosen) ?? mine.find(row => row.available) ?? mine[0]! })
    else for (const row of mine) out.push({ brand: id, row })
  }
  return out
}

/**
 * What a row of the model list stands for. Accounts (`claude@work`), exact versions (`claude/sonnet`) and API keys
 * (`openai-api@1a2b3c4d/gpt-5`) belong to the same program as the plain id.
 */
export function brandOfModel(id: string, name?: string): BrandId | undefined {
  const base = id.split(/[/@]/)[0] ?? id
  if (base === 'cursor-agent') return name === 'Grok Build' ? 'grok-build' : 'cursor-cli'
  if (base === 'grok') return name === 'Grok Build' ? 'grok-build' : 'grok-cli'
  if (base === 'claude') return 'claude'
  if (base === 'codex') return 'codex'
  if (base === 'agy') return 'antigravity'
  if (base === 'opencode') return 'opencode'
  if (base === 'ollama') return 'ollama'
  if (base === APPLE_MODEL) return 'apple'
  if (base === 'solum-local') return 'solum-local'
  for (const vendor of API_VENDOR_IDS) if (base === vendor) return vendor
  return undefined
}

/** The catalogue name for a program row, or the row's own name for something the catalogue does not know. */
export const brandNameOf = (id: string, name?: string): string => {
  const found = brandOfModel(id, name)
  return found ? brand(found).name : name ?? id
}

/** The order of the catalogue. Unknown ids keep their place after the known ones, in the order they came in. */
export function byBrand<T extends { id: string; name?: string }>(rows: readonly T[]): T[] {
  const rank = (row: T) => { const found = brandOfModel(row.id, row.name); return found ? brand(found).order : 1000 }
  return rows.map((row, index) => ({ row, index, rank: rank(row) }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index).map(({ row }) => row)
}

/**
 * The maker's logo of one program, unchanged. Both the light and the dark file are in the page; the stylesheet shows
 * the one for the appearance that is on. Nothing is loaded from the network (CSP img-src 'self').
 * A program without a logo shows its name alone: this returns null, never a drawing of our own.
 */
export function ProgramMark({ id, size = 20 }: { id: BrandId; size?: number }) {
  const entry = brand(id)
  if (id === 'solum-local') return <span className="program-mark" data-logo={id} aria-hidden="true" style={{ width: size, height: size }}><Mark width={size} /></span>
  if (!entry.logo) return null
  const shown = Math.round(size * (entry.logo.scale ?? 1))
  return <span className="program-mark" data-logo={id} aria-hidden="true" style={{ width: shown, height: shown }}>
    <img className="for-light" src={entry.logo.light} alt="" width={shown} height={shown} data-file={entry.logo.lightFile} />
    <img className="for-dark" src={entry.logo.dark} alt="" width={shown} height={shown} data-file={entry.logo.darkFile} />
  </span>
}

/** The mark of a model row, by its id. Undefined when the row is no program the catalogue knows. */
export function MarkOfModel({ id, name, size = 20 }: { id: string; name?: string; size?: number }) {
  const found = brandOfModel(id, name)
  return found ? <ProgramMark id={found} size={size} /> : null
}
