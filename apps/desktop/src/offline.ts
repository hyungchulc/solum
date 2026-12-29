import type { AttachmentMeta, Bootstrap } from './api'

type ModelList = Bootstrap['models']

/** Models that run on this computer: Solum Local (builtin) and Ollama models that are not on a remote host. */
const runsHere = (kind: ModelList[number]['kind'] | undefined) => kind === 'local' || kind === 'builtin'

export type ChatTask = 'chat' | 'quick_lookup' | 'analysis' | 'coding'

/**
 * Which task Auto classifies a chat message as. Mirrors `classifyTask` in `packages/core/src/models/routing.ts`,
 * which the daemon uses to resolve task overrides; keep the two in step.
 */
export function taskOfMessage(message: string): ChatTask {
  if (/```|\b(code|coding|bugs?|debug|function|typescript|javascript|python|swift|rust|sql|regex|refactor|compile|stack trace)\b|코드|코딩|버그|함수|리팩터|컴파일|(?<![A-Za-zァ-ヶー証])コード|コーディング|バグ|関数|リファクタ|コンパイル/i.test(message)) return 'coding'
  if (message.length > 600 || /\b(analy[sz]e|analysis|compare|comparison|evaluate|trade-?offs?|strategy|pros and cons)\b|분석|비교|평가|전략|장단점|分析|比較|評価|戦略|長所と短所/i.test(message)) return 'analysis'
  return message.length <= 60 ? 'quick_lookup' : 'chat'
}

/** The same provider name expansion as `resolveModels` in the daemon: a name such as "ollama" stands for its local models. */
const expandAliases = (names: readonly string[], models: ModelList): string[] => [...new Set(names.flatMap(name => {
  const local = models.filter(model => model.kind === 'local' && model.command === name).map(model => model.id)
  return local.length ? local : [name]
}))]

/**
 * Whether a chat message with this model and switch can only be answered with a connection.
 * Auto follows the models of the user's list for the message's task (its task override, then provider priority with
 * provider aliases expanded), so it counts as local only when every model it may ask runs on this computer.
 */
export function chatNeedsConnection(models: ModelList, { model, onDevice, priority, overrides = {}, task = 'chat' }: {
  model: string; onDevice: boolean; priority: readonly string[]
  /** `models.taskOverrides`: the model the user chose for a task, if any. */
  overrides?: Partial<Record<string, string>>
  /** `taskOfMessage(message)`: the task Auto uses for this message. */
  task?: ChatTask
}): boolean {
  if (onDevice) return false
  if (model === 'auto') {
    const chosen = overrides[task] ? [overrides[task]!] : []
    const names = expandAliases([...chosen, ...priority], models)
    const listed = names.length ? names : models.map(item => item.id)
    return listed.some(id => { const found = models.find(item => item.id === id); return !!found?.available && !runsHere(found.kind) })
  }
  const found = models.find(item => item.id === model)
  // A model that this workspace does not list cannot be shown to run here.
  return !found || !runsHere(found.kind)
}

/** The on-device model that answers in place of one that needs a connection. Solum Local when it is listed, otherwise the first one. */
export function localModelFor(models: ModelList): string | undefined {
  const here = models.filter(item => item.available && runsHere(item.kind) && item.id !== 'auto')
  return here.find(item => item.id === 'solum-local')?.id ?? here[0]?.id
}

/** An error of a model or of solumd that reads like the network was the reason. */
export const connectionFailure = /fetch failed|failed to fetch|network|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENETUNREACH|getaddrinfo|could not resolve|internet connection/i

/**
 * One message queued while offline, with everything fixed when it was written: the workspace it belongs to, the model
 * (chosen or the workspace default of that moment), the chat it was written in (or the new-chat token shared by the
 * messages of one new chat), the attachments and the web/tools consent that was on. The consent is checked again
 * against the composer's switches right before the message is sent.
 */
export interface QueuedDelivery {
  text: string
  files: AttachmentMeta[]
  workspaceKey: string
  /** Always the resolved model: `picked || defaultModel` as it was when the message was written. */
  modelId?: string
  onDevice: boolean
  /** The chat it was written in; absent for a new chat. */
  conversationId?: string
  /** Messages written in the same new chat share this, so they go into the chat the first one starts. */
  newChat?: string
  webModel?: string
  toolsModel?: string
  toolsGrant?: string
  /** For an Auto (sentinel) message: the provider list and task overrides it was queued under, checked before sending. */
  autoRouting?: { priority: string[]; overrides: Record<string, string> }
  offline?: boolean
  /** Written before the request leaves. An item still marked so when read back may already have been sent. */
  sending?: boolean
}
export interface QueuedItem { key: number; delivery: QueuedDelivery }

export const CHAT_QUEUE_KEY = 'solum.chat-queue.'
type QueueStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

function queueStorage(): QueueStorage | undefined {
  try { return window.localStorage } catch { return undefined }
}

const isText = (value: unknown): value is string => typeof value === 'string'

function isQueuedFile(value: unknown): boolean {
  return typeof value === 'object' && value !== null && isText((value as AttachmentMeta).id) && isText((value as AttachmentMeta).name)
}

function isQueuedItem(value: unknown): value is QueuedItem {
  if (typeof value !== 'object' || value === null) return false
  const { key, delivery } = value as Partial<QueuedItem>
  if (typeof key !== 'number' || !Number.isFinite(key) || typeof delivery !== 'object' || delivery === null) return false
  const d = delivery as Partial<QueuedDelivery>
  if (!isText(d.text) || !isText(d.workspaceKey) || typeof d.onDevice !== 'boolean') return false
  if (!Array.isArray(d.files) || !d.files.every(isQueuedFile)) return false
  for (const field of ['modelId', 'conversationId', 'newChat', 'webModel', 'toolsModel', 'toolsGrant'] as const) {
    if (d[field] !== undefined && !isText(d[field])) return false
  }
  for (const field of ['offline', 'sending'] as const) {
    if (d[field] !== undefined && typeof d[field] !== 'boolean') return false
  }
  if (d.autoRouting !== undefined) {
    const routing = d.autoRouting as unknown
    if (typeof routing !== 'object' || routing === null) return false
    const { priority, overrides } = routing as { priority?: unknown; overrides?: unknown }
    if (!Array.isArray(priority) || !priority.every(isText)) return false
    if (typeof overrides !== 'object' || overrides === null || Array.isArray(overrides)) return false
    if (!Object.values(overrides as Record<string, unknown>).every(isText)) return false
  }
  return true
}

/** Queued messages of one workspace, kept on this computer so a remount, a workspace switch or closing the app does not lose them. */
export function readChatQueue(workspaceKey: string, storage: QueueStorage | undefined = queueStorage()): QueuedItem[] {
  if (!workspaceKey) return []
  try {
    const raw = storage?.getItem(CHAT_QUEUE_KEY + workspaceKey)
    if (!raw) return []
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed.filter(isQueuedItem).filter(item => item.delivery.workspaceKey === workspaceKey)
  } catch {
    return []
  }
}

/** Writes the queue of a workspace; false when this computer would not keep it (then nothing may be sent on its word). */
export function writeChatQueue(workspaceKey: string, items: readonly QueuedItem[], storage: QueueStorage | undefined = queueStorage()): boolean {
  if (!workspaceKey) return false
  try {
    if (items.length) {
      if (!storage) return false
      storage.setItem(CHAT_QUEUE_KEY + workspaceKey, JSON.stringify(items))
    } else {
      storage?.removeItem(CHAT_QUEUE_KEY + workspaceKey)
    }
    return true
  } catch {
    return false
  }
}
