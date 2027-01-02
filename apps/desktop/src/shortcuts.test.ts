import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { DEFAULT_SOLUM_SETTINGS } from '../../../packages/core/src/settings/settings'
import { isTakenShortcut } from '../../../packages/core/src/shortcuts/shortcuts'
import { pressed, shortcutPlaces, shortcuts, shownKeys, type ShortcutId } from './shortcuts'

const here = new URL('.', import.meta.url)
const sources = (readdirSync(here, { recursive: true }) as string[]).filter(name => /\.tsx?$/.test(name) && !/\.test\.tsx?$|locales/.test(name))
  .map(name => ({ name, text: readFileSync(new URL(name, here), 'utf8') }))
const ids = Object.keys(shortcuts) as ShortcutId[]
const { general } = DEFAULT_SOLUM_SETTINGS
const press = (more: object) => ({ key: '', metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...more })

describe('the list of shortcuts and the handlers', () => {
  it('has no row that nothing listens to', () => {
    const handlers = sources.filter(({ name, text }) => name !== 'shortcuts.ts' && /\bpressed\(/.test(text))
    for (const id of ids) if (!('native' in shortcuts[id])) expect(handlers.some(({ text }) => new RegExp(`'${id}'|\\b${id}: `).test(text)), id).toBe(true)
  })
  it('misses none, because no other code looks at Command or Control itself', () => {
    const own = sources.filter(({ text }) => /\b(metaKey|ctrlKey|matchesShortcut|matchesKeys)\b/.test(text)).map(({ name }) => name.replaceAll('\\', '/')).sort()
    // On the board of the dashboard, a held key only switches the pull to the neighbours off, and a press with Control is left to the menu of the card. The pen leaves a click with Control to the system. The recorder records arbitrary chords. Editor/Timeline/Quick Ask/Draw and ask, the list of the memory and a menu only ignore modified keys when handling plain local navigation or Enter. desktopFiles rejects modified clicks for trusted native link actions; it is not a shortcut. The microphone button leaves a click with Control to the menu that macOS opens for it. focusRing takes any key for a sign of the keyboard, but not one with Command or Control; it does nothing with the key.
    expect(own).toEqual(['components/DrawAndAsk.tsx', 'components/DrawQuestion.tsx', 'components/MemoryList.tsx', 'components/MenuButton.tsx', 'components/NotesEditor.tsx', 'components/ShortcutRecorder.tsx', 'components/Timeline.tsx', 'components/TimelineConversation.tsx', 'components/TimelineSearch.tsx', 'components/VoiceInput.tsx', 'components/cardBoard.ts', 'components/useMemoryGraph.ts', 'desktopFiles.ts', 'focusRing.ts', 'shortcuts.ts'])
  })
  it('asks in one way whether a key belongs to the input method', () => {
    // In the web view of the Mac app, `isComposing` is false already for the Enter that ends a Korean syllable. `isImeEvent` knows that one, too.
    expect(sources.filter(({ text }) => /\.isComposing\b|\bkeyCode\b/.test(text)).map(({ name }) => name)).toEqual(['commandPalette.ts'])
  })
  it('keeps the user from choosing the keys that work everywhere', () => {
    expect(isTakenShortcut('CommandOrControl+Enter')).toBe(true)
    expect(isTakenShortcut('Control+Enter')).toBe(true)
    expect(isTakenShortcut('Command+Enter')).toBe(true)
    for (const id of ids) {
      const row = shortcuts[id]
      if (row.place === 'app' && 'keys' in row) for (const keys of row.keys) if (keys.includes('+')) expect(isTakenShortcut(keys), id).toBe(true)
    }
  })
  it('has every shortcut that can be changed, and at least one row for every place', () => {
    expect(ids.flatMap(id => 'setting' in shortcuts[id] ? [shortcuts[id].setting] : []).sort()).toEqual(Object.keys(general).filter(name => name.endsWith('Shortcut')).sort())
    for (const place of Object.keys(shortcutPlaces)) expect(ids.some(id => shortcuts[id].place === place), place).toBe(true)
  })
})

describe('a shortcut', () => {
  it('is what is set now, for the handler and for the list, on each kind of computer', () => {
    const changed = { ...general, meetingShortcut: 'Control+Alt+Comma' }, keys = press({ key: ',', code: 'Comma', ctrlKey: true, altKey: true })
    expect([shownKeys('meeting', general, true), shownKeys('meeting', changed, true), shownKeys('meeting', changed, false)]).toEqual([['⌘⇧M'], ['⌃⌥,'], ['Ctrl+Alt+,']])
    expect([pressed(keys, 'meeting', general, true), pressed(keys, 'meeting', changed, true), pressed(keys, 'meeting', undefined, true)]).toEqual([false, true, false])
  })
  it('is each of the keys that are named for it', () => {
    expect(shownKeys('next', general, true)).toEqual(['↓', 'Tab', '⌃N'])
    for (const keys of [{ key: 'ArrowDown' }, { key: 'Tab' }, { key: 'n', ctrlKey: true }]) expect(pressed(press(keys), 'next')).toBe(true)
    expect(pressed(press({ key: 'Tab', shiftKey: true }), 'next')).toBe(false)
    expect(pressed(press({ key: 'Tab', shiftKey: true }), 'previous')).toBe(true)
  })
  it('of an editor takes Command and Control everywhere, and one of the whole app only the one of this computer', () => {
    for (const mac of [true, false]) for (const held of ['metaKey', 'ctrlKey']) {
      expect(pressed(press({ key: 'b', [held]: true }), 'bold', undefined, mac)).toBe(true)
      expect(pressed(press({ key: 'k', [held]: true }), 'palette', undefined, mac)).toBe(mac === (held === 'metaKey'))
    }
    expect(pressed(press({ key: 'b', metaKey: true, shiftKey: true }), 'bold')).toBe(false)
  })
  it('opens Timeline search on the platform find shortcut',()=>{
    expect(pressed(press({key:'f',metaKey:true}),'timelineSearch',undefined,true)).toBe(true)
    expect(pressed(press({key:'f',ctrlKey:true}),'timelineSearch',undefined,false)).toBe(true)
    expect(pressed(press({key:'f',ctrlKey:true,shiftKey:true}),'timelineSearch',undefined,false)).toBe(false)
  })
  it('makes the picture of the Timeline larger with the plus of every keyboard, also where it needs Shift',()=>{
    for(const keys of [{key:'+',code:'Equal',shiftKey:true},{key:'=',code:'Equal'},{key:'+',code:'BracketRight'},{key:'+',code:'NumpadAdd'}])expect(pressed(press(keys),'zoomIn'),JSON.stringify(keys)).toBe(true)
    for(const keys of [{key:'-',code:'Minus'},{key:'-',code:'Slash'},{key:'-',code:'NumpadSubtract'}])expect(pressed(press(keys),'zoomOut'),JSON.stringify(keys)).toBe(true)
    expect(pressed(press({key:'0',code:'Digit0'}),'wholePicture')).toBe(true)
    expect(shownKeys('zoomIn',general,true)).toEqual(['+','='])
  })
  it('inventories the Timeline-to-Home shortcut and matches only its exact modifiers',()=>{
    for(const mac of [true,false])for(const held of ['metaKey','ctrlKey']){
      expect(pressed(press({key:'Enter',[held]:true}),'timelineHome',undefined,mac)).toBe(true)
      expect(pressed(press({key:'Enter',[held]:true,shiftKey:true}),'timelineHome',undefined,mac)).toBe(false)
      expect(pressed(press({key:'Enter',[held]:true,isComposing:true}),'timelineHome',undefined,mac)).toBe(false)
    }
    expect(pressed(press({key:'Enter'}),'timelineHome')).toBe(false)
    expect(shownKeys('timelineHome',general,true)).toEqual(['⌘Enter'])
    expect(shownKeys('timelineHome',general,false)).toEqual(['Ctrl+Enter'])
  })
})
