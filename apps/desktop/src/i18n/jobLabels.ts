import { PLUGIN_JOB } from '../../../../packages/core/src/appPlugins/jobs'
import type { MessageKey } from './index'

type Translator = (key: MessageKey) => string
// Keep server history and custom names verbatim. Only the matching built-in
// ID AND original label are localized; never translate arbitrary record content.
const builtInJobs: Record<string, {name: MessageKey; description: MessageKey; /** What it does by now, when the text that is stored with the job says less. */ says?: MessageKey}> = {
  brief: {name: "Daily Workspace Brief", description: "Review recent memory and pending proposals.", says: "What today has, what is due, what waits for you and what is new."},
  nightly_maintenance: {name: "Nightly Memory Maintenance", description: "Compact daily notes for owner review."},
  retrieval_eval: {name: "Memory Retrieval Eval", description: "Measure search accuracy against stored pages."},
  backup: {name: "Workspace Backup", description: "Copy the workspace to the folder you chose."},
  benchmark_eval: {name: "Offline retrieval benchmark", description: "Offline retrieval benchmark"},
  answer_eval: {name: "Answer & Provenance Eval", description: "Check answer evidence and write authorization."},
}
function knownLabel(id: string, type: string, value: string, field: 'name'|'description', t: Translator) {
  const key = id === type && Object.hasOwn(builtInJobs,id) ? builtInJobs[id][field] : undefined
  return key !== value ? value : t(field === 'description' && builtInJobs[id].says || key)
}
export const jobName = (id: string, type: string, name: string, t: Translator) => knownLabel(id,type,name,'name',t)
export const jobDescription = (id: string, type: string, description: string, t: Translator) => type === 'app_plugin' && description === PLUGIN_JOB ? t(PLUGIN_JOB) : knownLabel(id,type,description,'description',t)
