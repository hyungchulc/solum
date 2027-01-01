const CLI_NAMES = new Map([
  ['codex', 'Codex CLI'],
  ['claude', 'Claude CLI'],
  ['agy', 'Antigravity CLI'],
  ['grok', 'Grok CLI'],
  ['grok-build', 'Grok Build'],
])
const ordered = [...CLI_NAMES.keys()]

// Grok Build can be discovered under either command. A legacy Cursor install
// has the same cursor-agent command but remains a different product.
const cliId = (id: string, name?: string) =>
  (id === 'grok' || id === 'cursor-agent') && name === 'Grok Build' ? 'grok-build' : id

export function cliOrder(id: string, name?: string): number {
  const index = ordered.indexOf(cliId(id, name))
  return index < 0 ? ordered.length : index
}

export const cliName = (id: string, fallback: string): string => CLI_NAMES.get(cliId(id, fallback)) ?? fallback
