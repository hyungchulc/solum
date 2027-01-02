import { useEffect, useRef, useState } from 'react'
import type { OneDbRecord } from '../api'
import { useI18n } from '../i18n'
import { useApi } from '../workspace'
import { errorMessage } from './ui'
import { sendInPieces, type UploadItem } from './uploads'

/** Sounds and films that were recorded elsewhere. One after the other becomes a meeting, also while another page is open. */
export function useAddedRecordings({ incognito, language, added }: { incognito: boolean; language?: string; added: (record: OneDbRecord) => Promise<void> }) {
  const api = useApi(), { t } = useI18n()
  const [adding, setAdding] = useState<string>(), [problem, setProblem] = useState('')
  const last = useRef(Promise.resolve()), waiting = useRef(0), stop = useRef<AbortController>(undefined)
  const cancel = () => stop.current?.abort()
  useEffect(() => cancel, [])
  const say = (name: string, why: string) => setProblem(before => (before && before + '\n') + name + ': ' + why)
  async function addOne(file: UploadItem, title: string, signal: AbortSignal) {
    try {
      if (signal.aborted) return
      if (!(file instanceof File)) { say(file.name, t('This file is not a recording that Solum can play.')); return }
      setAdding(file.name)
      const pieces = await sendInPieces(api, file, signal)
      const { record } = await api.addRecordedFile({ pieces, title: title || file.name.replace(/(?<=.)\.[^.]+$/, ''), changedAt: file.lastModified, ...(language && { language }) }, signal)
      await added(record)
    } catch (failure) {
      if (!signal.aborted) say(file.name, errorMessage(failure))
    } finally {
      if (!--waiting.current) setAdding(undefined)
    }
  }
  /** `title` is for one file, and several are called as they are. Says whether it was used. */
  function add(files: readonly UploadItem[], title: string): boolean {
    if (!waiting.current) setProblem('')
    if (!files.length) return false
    if (incognito) { setProblem(t('Solum is incognito, so this waits until you leave that. Nothing was saved.')); return false }
    if (!waiting.current || stop.current?.signal.aborted) stop.current = new AbortController()
    const { signal } = stop.current!, one = files.length === 1
    waiting.current += files.length
    for (const file of files) last.current = last.current.then(() => addOne(file, one ? title : '', signal))
    return one
  }
  return { adding, problem, add, cancel }
}
