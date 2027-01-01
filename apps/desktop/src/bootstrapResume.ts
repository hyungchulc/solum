import type { Bootstrap } from './api'

export type ResumeReply = {
  workspaceKey:string
  recordsRevision:string
  resumeFrom:string
  resumeRevision:string
  changed:Partial<Bootstrap>
  removed:string[]
}

export const revisionOf = (value: unknown) => typeof value === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value) ? value : undefined

const reserved = new Set(['workspaceKey','records','captures','recordsRevision','recordsUnchanged','resumeRevision','resumeFrom','recoveryOnly','__proto__','constructor','prototype'])

// Never apply a delta from a different window, daemon generation or record
// snapshot. A missing base asks the daemon for a complete snapshot instead.
export function resumeBootstrap(previous:Bootstrap, reply:ResumeReply):Bootstrap|undefined {
  const { workspaceKey, recordsRevision, resumeFrom, resumeRevision, changed, removed } = reply
  if (workspaceKey !== previous.workspaceKey || recordsRevision !== previous.recordsRevision ||
    resumeFrom !== previous.resumeRevision || !revisionOf(resumeRevision) ||
    !changed || typeof changed !== 'object' || Array.isArray(changed) || !Array.isArray(removed) ||
    removed.some(key => typeof key !== 'string' || reserved.has(key) || !Object.hasOwn(previous,key) || Object.hasOwn(changed,key)) ||
    Object.keys(changed).some(key => reserved.has(key))) return
  if (resumeFrom === resumeRevision) return removed.length || Object.keys(changed).length ? undefined : previous
  const result = {...previous,...changed,resumeRevision}
  for (const key of removed) Reflect.deleteProperty(result,key)
  return result
}
