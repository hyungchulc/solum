// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LocalModel, LocalModels as Inventory, ModelDownload } from '../../../packages/core/src/models/localModels'
import type { ModelReferenceSummary } from '../../../packages/core/src/models/modelDeletionGuard'
import { DEFAULT_SOLUM_SETTINGS } from '../../../packages/core/src/settings/settings'
import { api, type SolumSettings } from './api'
import { LocalModels } from './components/LocalModels'

const GB = 1e9
const model = (name: string, more: Partial<LocalModel> = {}): LocalModel => ({
  name, location: 'this-computer', sizeBytes: 3 * GB, digest: 'd-' + name, family: 'fam', parameterSize: '4B', quantization: 'Q4', modifiedAt: '2026-12-02T10:00:00Z',
  contextLength: 8192, capabilities: ['completion'], loaded: null, ...more,
})
const inventory = (more: Partial<Inventory> = {}): Inventory => ({
  state: 'ready', address: '127.0.0.1:11434', endpoint:'http://127.0.0.1:11434',generation:'preview',deletionAvailable:true, elsewhere: false, commandFound: true, version: '0.13.5', models: [], loadedKnown: true, listedBytes: 0, freeBytes: 50 * GB, ...more,
})
const job = (more: Partial<ModelDownload> = {}): ModelDownload => ({
  id: 'j', model: 'chat:4b', host: 'registry.ollama.ai', address: 'http://127.0.0.1:11434', firstPart: null, revision:'job-revision', state: 'running', step: 'downloading', totalBytes: 4 * GB, doneBytes: GB, agreed: 4 * GB, freeBytes: 50 * GB, startedAt: '2026-12-29T00:00:00Z', ...more,
})
const save = vi.fn(async () => true), changed = vi.fn(async () => undefined)
let local: Inventory, downloads: ModelDownload[]
const refs = (model: string, more: Partial<ModelReferenceSummary> = {}): ModelReferenceSummary => {
  const counts={settings:0,home_conversation:0,conversations:0,waiting_messages:0,scheduled_jobs:0,tasks:0,answer_cases:0,earlier_conversations:0,...more.counts}
  const locations=Object.entries(counts).flatMap(([kind,count])=>count>0?[{kind:kind as keyof typeof counts,location:'fixture-'+kind,count}]:[])
  const unread=more.unread??[]
  return {model,total:Object.values(counts).reduce((a,b)=>a+b,0),complete:unread.length===0,counts,locations,unread,...more}
}

beforeEach(() => {
  vi.useFakeTimers()
  save.mockClear(); changed.mockClear()
  local = inventory(); downloads = []
  vi.spyOn(api, 'localModels').mockImplementation(async () => ({ local, downloads }))
  vi.spyOn(api, 'localModelReferences').mockImplementation(async model => refs(model))
  vi.spyOn(api, 'modelDownloads').mockImplementation(async () => downloads)
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.useRealTimers() })

const show = async (settings: SolumSettings = structuredClone(DEFAULT_SOLUM_SETTINGS)) => { render(<LocalModels settings={settings} nameOf={id => id} save={save} changed={changed}/>); await act(async () => undefined) }
const later = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement
const press = (name: string) => act(async () => { button(name).focus(); fireEvent.click(button(name)) })
const type = (value: string) => fireEvent.change(screen.getByLabelText('Get a model'), { target: { value } })

describe('local models', () => {
  it('says what is wrong with Ollama, and offers nothing that cannot work then', async () => {
    for (const [more, said] of [
      [{ state: 'missing' }, /was not found on this computer.*Solum does not install it/], [{ state: 'stopped' }, /installed but not running.*Solum does not start it/],
      [{ state: 'unclear' }, /Something answers at 127.0.0.1:11434/], [{ elsewhere: true, address: 'nas:11434', freeBytes: null }, /nas:11434, which is another computer/],
    ] as const) {
      local = inventory(more)
      await show()
      expect(screen.getByText(said)).toBeTruthy()
      expect(screen.queryByLabelText('Get a model')).toBeNull()
      cleanup()
    }
    local = inventory({ loadedKnown: false, version: '0.1.20', commandFound: false, freeBytes: null, models: [model('chat:4b')] })
    await show()
    expect(screen.getByText(/does not say which models are loaded/)).toBeTruthy()
    expect(button('Delete chat:4b').disabled).toBe(true)
    expect(screen.getByText(/did not find the ollama command/)).toBeTruthy()
    expect(screen.getByText(/How much space is free there is not known/)).toBeTruthy()
  })

  it('removes a model only after a yes that names it and its size, with what was seen', async () => {
    const chat = model('chat:4b')
    local = inventory({ models: [chat, model('busy:4b', { loaded: { memoryBytes: 5 * GB, gpuBytes: 2 * GB } }), model('odd:4b', { digest: null }), model('big:cloud', { location: 'ollama-cloud' })] })
    await show()
    expect(screen.getByText('Takes 5 GB of memory, 2 GB of it for the graphics processor.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Delete big:cloud' })).toBeNull()
    expect([button('Delete busy:4b').disabled, button('Delete odd:4b').disabled]).toEqual([true, true])
    expect(screen.getByText(/It is loaded now, so something may be using it/)).toBeTruthy()
    expect(screen.getByText(/does not say which version of this model/)).toBeTruthy()
    const remove = vi.spyOn(api, 'removeModel').mockResolvedValue(inventory())
    await press('Delete chat:4b')
    const yes = screen.getByRole('group', { name: 'Delete chat:4b' })
    expect(yes.textContent).toContain('“chat:4b” will be deleted from Ollama. That frees up to 3 GB')
    expect(document.activeElement).toBe(within(yes).getByRole('button', { name: 'Cancel' }))
    await press('Cancel')
    expect(document.activeElement).toBe(button('Delete chat:4b'))
    expect(remove).not.toHaveBeenCalled()
    await press('Delete chat:4b')
    await press('Remove for good')
    expect(remove).toHaveBeenCalledWith(chat,{endpoint:'http://127.0.0.1:11434',generation:'preview'})
    expect(screen.getByText('“chat:4b” was deleted.')).toBeTruthy()
    expect([document.activeElement?.textContent, changed.mock.calls.length]).toEqual(['Local models in Ollama', 1])
  })

  it('shows daemon references before asking for deletion, then checks again on retry', async () => {
    local = inventory({ models: [model('chat:4b')] })
    const lookup = vi.mocked(api.localModelReferences)
    lookup.mockResolvedValueOnce(refs('chat:4b', { total: 3, counts: {...refs('chat:4b').counts, tasks: 2, scheduled_jobs: 1} }))
    const remove = vi.spyOn(api, 'removeModel').mockResolvedValue(inventory())
    await show()
    await press('Delete chat:4b')
    expect(lookup).toHaveBeenCalledWith('chat:4b')
    expect(screen.queryByRole('group', { name: 'Delete chat:4b' })).toBeNull()
    expect(screen.getByText(/Tasks: 2/)).toBeTruthy()
    expect(screen.getByText(/Scheduled jobs: 1/)).toBeTruthy()
    expect(remove).not.toHaveBeenCalled()
    await press('Delete chat:4b')
    expect(screen.getByRole('group', { name: 'Delete chat:4b' })).toBeTruthy()
  })

  it.each([
    {model:'chat:4b',complete:true,total:0},
    {model:'chat:4b',complete:true,total:1},
    {...refs('chat:4b'),counts:{...refs('chat:4b').counts,tasks:1},locations:[{kind:'tasks',location:'main',count:1}]},
    {...refs('chat:4b'),complete:true,unread:['tasks']},
    {...refs('chat:4b'),counts:{...refs('chat:4b').counts,unknown_category:1}},
    {...refs('chat:4b'),counts:{...refs('chat:4b').counts,tasks:-1}},
    {...refs('chat:4b'),locations:[{kind:'tasks',location:'main',count:1}]},
    {...refs('chat:4b',{counts:{...refs('chat:4b').counts,tasks:2}}),locations:[{kind:'tasks',location:'main',count:1},{kind:'tasks',location:'main',count:1}]}
  ])('fails closed for malformed or contradictory preflight data',async response=>{
    local=inventory({models:[model('chat:4b')]})
    vi.mocked(api.localModelReferences).mockResolvedValueOnce(response as ModelReferenceSummary)
    const remove=vi.spyOn(api,'removeModel').mockResolvedValue(inventory())
    await show();await press('Delete chat:4b')
    expect(screen.queryByRole('group',{name:'Delete chat:4b'})).toBeNull()
    expect(screen.getByRole('alert').textContent).toContain('Deleting Ollama models is unavailable')
    expect(remove).not.toHaveBeenCalled()
  })

  it('fails closed when the daemon cannot verify references or its lookup fails', async () => {
    local = inventory({ models: [model('chat:4b')] })
    const lookup = vi.mocked(api.localModelReferences)
    lookup.mockResolvedValueOnce(refs('chat:4b', {complete: false, unread: ['tasks']}))
      .mockRejectedValueOnce(new Error('Unavailable'))
    const remove = vi.spyOn(api, 'removeModel').mockResolvedValue(inventory())
    await show()
    await press('Delete chat:4b')
    expect(screen.queryByRole('group', { name: 'Delete chat:4b' })).toBeNull()
    await press('Delete chat:4b')
    expect(screen.queryByRole('group', { name: 'Delete chat:4b' })).toBeNull()
    expect(remove).not.toHaveBeenCalled()
  })

  it('refreshes the reference reason when new saved work blocks the final deletion', async () => {
    local = inventory({ models: [model('chat:4b')] })
    const lookup = vi.mocked(api.localModelReferences)
    lookup.mockResolvedValueOnce(refs('chat:4b'))
      .mockResolvedValueOnce(refs('chat:4b', {total:1, counts:{...refs('chat:4b').counts, home_conversation:1}}))
    const remove = vi.spyOn(api, 'removeModel').mockRejectedValueOnce(new Error('Saved work still uses this model'))
    await show()
    await press('Delete chat:4b')
    await press('Remove for good')
    expect(remove).toHaveBeenCalledTimes(1)
    expect(screen.getByText(/Home: 1/)).toBeTruthy()
    expect(screen.queryByRole('group', {name:'Delete chat:4b'})).toBeNull()
    expect(screen.queryByText('“chat:4b” was deleted.')).toBeNull()
  })

  it('does not expose deletion or initial pull without a verified current inventory',async()=>{
    local=inventory({models:[model('chat:4b')],generation:undefined,deletionAvailable:false})
    await show();const get=vi.spyOn(api,'getModel')
    expect(button('Delete chat:4b').disabled).toBe(true)
    type('chat:4b');fireEvent.click(screen.getByLabelText(/Allow this initial pull first/))
    expect(button('Look for it').disabled).toBe(true);expect(get).not.toHaveBeenCalled()
  })

  it('looks again before a download, because what was shown counts for two minutes, and goes no further at another Ollama', async () => {
    await show()
    const get = vi.spyOn(api, 'getModel').mockResolvedValue(job({ step: 'looking' }))
    type('chat:4b'); fireEvent.click(screen.getByLabelText(/Allow this initial pull first/))
    local = inventory({ endpoint: 'http://127.0.0.1:1', generation: 'other' })
    await press('Look for it')
    expect([get.mock.calls.length, (screen.getByLabelText(/Allow this initial pull first/) as HTMLInputElement).checked]).toEqual([0, false])
    fireEvent.click(screen.getByLabelText(/Allow this initial pull first/))
    local = inventory({ endpoint: 'http://127.0.0.1:1', generation: 'later' })
    await press('Look for it')
    expect(get).toHaveBeenCalledExactlyOnceWith('chat:4b', undefined, { endpoint: 'http://127.0.0.1:1', generation: 'later', allowInitialPull: true })
  })

  it('begins nothing that is not wanted any more when the second look ends', async () => {
    await show()
    const get = vi.spyOn(api, 'getModel').mockResolvedValue(job({ step: 'looking' })), look = vi.mocked(api.localModels), pull = () => screen.getByLabelText(/Allow this initial pull first/) as HTMLInputElement
    const field = () => screen.getByLabelText('Get a model') as HTMLInputElement
    /** Presses the button, does something while Ollama is looked at, and lets that end. */
    const meanwhile = async (what: () => void) => {
      let end!: () => void
      look.mockImplementationOnce(() => new Promise(done => { end = () => done({ local, downloads }) }))
      await press('Look for it'); what(); await act(async () => { end() })
    }
    const ready = () => { type(''); type('hf.co/a/b'); fireEvent.click(pull()); fireEvent.click(screen.getByLabelText('Allow hf.co for this model')) }
    ready(); await meanwhile(() => type('hf.co/a/c'))
    expect([field().value, pull().checked]).toEqual(['hf.co/a/c', false])
    ready(); await meanwhile(() => fireEvent.click(pull()))
    ready(); await meanwhile(() => fireEvent.click(screen.getByLabelText('Allow hf.co for this model')))
    // Taken back and given again is a new yes, for a new press.
    ready(); await meanwhile(() => { fireEvent.click(pull()); fireEvent.click(pull()) })
    expect([get.mock.calls.length, field().value, pull().checked]).toEqual([0, 'hf.co/a/b', true])
    local = inventory({ endpoint: 'http://127.0.0.1:1' })
    await meanwhile(() => {})
    expect(screen.getByText(/Ollama has changed meanwhile, so nothing was started/)).toBeTruthy()
    ready(); await meanwhile(() => { fireEvent.click(button('Look for it')); cleanup() })
    expect(get).not.toHaveBeenCalled()
    await show(); ready()
    await meanwhile(() => fireEvent.click(button('Look for it')))
    expect([get.mock.calls.length, field().value]).toEqual([1, ''])
  })

  it('keeps the next name that is typed while a download is asked for', async () => {
    await show()
    let end!: () => void
    vi.spyOn(api, 'getModel').mockImplementation(() => new Promise(done => { end = () => done(job({ step: 'looking' })) }))
    type('chat:4b'); fireEvent.click(screen.getByLabelText(/Allow this initial pull first/))
    await press('Look for it'); type('other:1b'); await act(async () => { end() })
    expect((screen.getByLabelText('Get a model') as HTMLInputElement).value).toBe('other:1b')
  })

  it('does not promise space for a second name, and does not remove what the settings use', async () => {
    local = inventory({ models: [model('a:latest', { digest: 'same' }), model('b:latest', { digest: 'same' })] })
    const settings = structuredClone(DEFAULT_SOLUM_SETTINGS)
    settings.memory.embeddingModel = 'b'
    await show(settings)
    expect(button('Delete b:latest').disabled).toBe(true)
    expect(screen.getByText(/Used by your settings: Search by meaning\. Choose another/)).toBeTruthy()
    await press('Delete a:latest')
    expect(screen.getByRole('group').textContent).toContain('“b:latest” is the same model under another name')
  })

  it('sets the models for local answers and for the search by meaning, and says when the chosen one is missing', async () => {
    local = inventory({ models: [model('chat:4b'), model('embed:latest', { capabilities: ['embedding'] }), model('old:latest', { capabilities: null })] })
    const settings = structuredClone(DEFAULT_SOLUM_SETTINGS)
    settings.memory.embeddingModel = 'gone'
    await show(settings)
    const values = (name: string) => [...(screen.getByLabelText(name) as HTMLSelectElement).options].map(({ value }) => value)
    expect(values('Answers that stay on this computer')).toEqual(['', 'ollama/chat:4b', 'ollama/old:latest'])
    expect(values('Search by meaning')).toEqual(['', 'gone', 'embed:latest', 'old:latest'])
    expect(screen.getByRole('alert').textContent).toContain('“gone” is chosen but not downloaded')
    fireEvent.change(screen.getByLabelText('Answers that stay on this computer'), { target: { value: 'ollama/chat:4b' } })
    fireEvent.change(screen.getByLabelText('Search by meaning'), { target: { value: 'embed:latest' } })
    expect(save.mock.calls).toEqual([[{ models: { taskOverrides: { ...settings.models.taskOverrides, local_private: 'ollama/chat:4b' } } }], [{ memory: { embeddingModel: 'embed:latest' } }]])
    const get = vi.spyOn(api, 'getModel').mockResolvedValue(job({ model: 'gone:latest', state: 'running', step: 'looking' }))
    await press('Look for gone')
    expect(get).not.toHaveBeenCalled();fireEvent.click(screen.getByLabelText(/Allow this initial pull first/));await press('Look for it')
    expect(get).toHaveBeenCalledWith('gone:latest',undefined,{endpoint:'http://127.0.0.1:11434',generation:'preview',allowInitialPull:true})
  })

  it('names another server and gets nothing from it before it is allowed, also not after the name has changed', async () => {
    const get = vi.spyOn(api, 'getModel').mockResolvedValue(job({ model: 'hf.co/a/b:latest', host: 'hf.co', step: 'looking' }))
    await show()
    const submit = () => fireEvent.submit(screen.getByLabelText('Get a model').closest('form')!)
    for (const wrong of ['https://ollama.com/library/a', 'localhost/a/b', 'a b']) { type(wrong); submit(); expect(button('Look for it').disabled).toBe(true) }
    type('hf.co/a/b')
    expect(screen.getByText(/This name leads to another server: hf.co/)).toBeTruthy()
    submit()
    fireEvent.click(screen.getByLabelText('Allow hf.co for this model'))
    type('other.example/a/b')
    submit()
    expect(get).not.toHaveBeenCalled()
    type('hf.co/a/b')
    fireEvent.click(screen.getByLabelText('Allow hf.co for this model'))
    await act(async () => { submit() });expect(get).not.toHaveBeenCalled()
    fireEvent.click(screen.getByLabelText(/Allow this initial pull first/));await act(async () => { submit() })
    expect(get).toHaveBeenCalledWith('hf.co/a/b:latest','hf.co',{endpoint:'http://127.0.0.1:11434',generation:'preview',allowInitialPull:true})
    type('big:120b-cloud')
    expect(screen.getByText(/runs on Ollama’s servers/)).toBeTruthy()
  })
})

describe('the download of a model', () => {
  it('asks with the size and what is free, and passes on that very size', async () => {
    downloads = [job({ state: 'asks', doneBytes: 0, agreed: null, freeBytes: 2 * GB })]
    await show()
    expect(screen.getByText('It needs at least 4 GB more. Download it?')).toBeTruthy()
    expect(screen.getByText('Only 2 GB are free on the drive for the models. Make room first.')).toBeTruthy()
    expect(button('Download 4 GB').disabled).toBe(true)
    downloads = [job({ state: 'asks', doneBytes: 0, agreed: null, freeBytes: null })]
    await later(5000)
    expect(screen.getByText(/How much space is free there is not known/)).toBeTruthy()
    const go = vi.spyOn(api, 'goOnWithModel').mockResolvedValue(job())
    await press('Download 4 GB')
    expect(go).toHaveBeenCalledWith('j',4*GB,'job-revision')
    expect(document.activeElement?.getAttribute('aria-label')).toBe('chat:4b')
  })

  it('shows one that is running already, also from another window, and tells the rest of the app when it is there', async () => {
    await show()
    downloads = [job()]
    await later(5000)
    const bar = screen.getByRole('progressbar', { name: 'Download of chat:4b' }) as HTMLProgressElement
    expect([bar.value, bar.max, bar.getAttribute('aria-valuetext')]).toEqual([GB, 4 * GB, '25%, 1 GB of 4 GB'])
    downloads = [job({ doneBytes: null })]
    await later(1000)
    expect(screen.getByRole('progressbar').hasAttribute('value')).toBe(false)
    expect(changed).not.toHaveBeenCalled()
    downloads = [job({ state: 'done' })]
    local = inventory({ models: [model('chat:4b')] })
    await later(1000)
    expect(screen.getByText('Downloaded. It is in the list of models.')).toBeTruthy()
    expect([changed.mock.calls.length, !!button('Delete chat:4b')]).toEqual([1, true])
  })

  it('goes on after a stop, a failure and an end of solumd, and says what is there', async () => {
    downloads = [job({ state: 'interrupted' }), job({ id: 'f', model: 'b:latest', state: 'failed', totalBytes: null, doneBytes: null, error: 'x', errorText: { key: 'Ollama could not reach {host}. Check the internet connection, then go on.', params: { host: 'registry.ollama.ai' } } })]
    await show()
    expect(screen.getByText(/Solum stopped tracking this download/)).toBeTruthy()
    expect(screen.getByText('1 GB of 4 GB')).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toContain('could not reach registry.ollama.ai')
    const go = vi.spyOn(api, 'goOnWithModel').mockResolvedValue(job())
    await press('Go on with chat:4b')
    expect(go).toHaveBeenCalledWith('j',undefined,'job-revision')
    vi.spyOn(api, 'forgetModel').mockResolvedValue([])
    await press('Take b:latest off this list')
    expect(api.forgetModel).toHaveBeenCalledWith('f','job-revision')
    expect(screen.queryByText('b:latest')).toBeNull()
  })

  it('says when solumd does not answer, and goes on asking', async () => {
    downloads = [job()]
    await show()
    vi.mocked(api.modelDownloads).mockRejectedValueOnce(new Error('no answer'))
    await later(1000)
    expect(screen.getByText('no answer')).toBeTruthy()
    await later(1000)
    expect(screen.queryByText('no answer')).toBeNull()
  })
})
