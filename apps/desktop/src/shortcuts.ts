import type { SolumSettings } from '../../../packages/core/src/types'
import { ariaShortcut, endsShortcut, formatShortcut, matchesKeys, matchesShortcut, type ShortcutKeyboardEvent } from '../../../packages/core/src/shortcuts/shortcuts'
import type { MessageKey } from './i18n'

export const isApplePlatform = (platform = typeof navigator === 'undefined' ? '' : navigator.platform + ' ' + navigator.userAgent) => /Mac|iPhone|iPad/.test(platform)

type General = SolumSettings['general']

/** Where the keys work, in the order of the list. */
export const shortcutPlaces = {
  app: 'Everywhere in Solum', anywhere: 'In any app, with Quick write on in the Mac app', chat: 'In a message', palette: 'In the command palette', capture: 'In Quick note', timeline: 'In the timeline',
  record: 'In the window of a record', notes: 'In the notes of a record', page: 'In the editor of a memory page', captions: 'On the handle of the live captions',
} as const satisfies Record<string, MessageKey>

interface Shortcut {
  place: keyof typeof shortcutPlaces
  does: MessageKey
  /** Each of them does it. */
  keys?: readonly string[]
  /** The keys outside of a Mac, where others are usual there. No Windows key, which the system keeps, and no Ctrl+Alt with a letter, which is AltGr. */
  elsewhere?: readonly string[]
  /** The user chooses the keys in Settings. */
  setting?: { [K in keyof General]: K extends `${string}Shortcut` ? K : never }[keyof General]
  /** Command and Control both work, on every computer. */
  either?: true
  /** The text field does this itself, or the Mac app outside of its windows. */
  native?: true
}

/**
 * Every key that Solum listens to beyond what buttons, menus, tabs and forms do everywhere. The handlers ask `pressed` and the
 * list in Help shows the same rows, so neither can say something else than the other. A new shortcut starts here.
 */
export const shortcuts = {
  palette: { place: 'app', does: 'Open or close the command palette', keys: ['CommandOrControl+K'] },
  goto: { place: 'app', does: 'Go to a view, record or memory page', keys: ['CommandOrControl+P'] },
  refresh: { place: 'app', does: 'Refresh', keys: ['CommandOrControl+R'] },
  quickCapture: { place: 'app', does: 'Write a note or a task', setting: 'quickCaptureShortcut' },
  timeline: { place: 'app', does: 'Open or close the timeline', setting: 'globalShortcut' },
  speak: { place: 'app', does: 'Speak in the chat: hold it and speak', setting: 'voiceShortcut' },
  meeting: { place: 'app', does: 'Start or end the recording of a meeting', setting: 'meetingShortcut' },
  captions: { place: 'app', does: 'Show or hide the live captions', setting: 'captionsShortcut' },
  answer: { place: 'app', does: 'Look for an answer to what was said last', setting: 'answerShortcut' },
  freeze: { place: 'app', does: 'Draw around something on the screen and ask about it. It works in every app.', setting: 'freezeShortcut' },
  quickWriteDictate: { place: 'anywhere', does: 'Dictate: hold it and speak', setting: 'quickWriteDictateShortcut', native: true },
  quickWriteAsk: { place: 'anywhere', does: 'Write for me: hold it and say what you want, or press it', setting: 'quickWriteAskShortcut', native: true },
  quickWriteType: { place: 'anywhere', does: 'Type what you want written', setting: 'quickWriteTypeShortcut', native: true },
  settings: { place: 'app', does: 'Open or close Settings', keys: ['CommandOrControl+Comma'] },
  sidebar: { place: 'app', does: 'Show or hide the sidebar', keys: ['Command+Alt+S'], elsewhere: ['Control+Shift+S'] },
  inspector: { place: 'app', does: 'Show or hide the inspector', keys: ['Command+Alt+I'], elsewhere: ['Control+Shift+I'] },
  help: { place: 'app', does: 'Show this list, while no text field has the focus', keys: ['?'] },
  close: { place: 'app', does: 'Close what is in front', keys: ['Escape'] },
  send: { place: 'chat', does: 'Send the message', keys: ['Enter'] },
  newLine: { place: 'chat', does: 'Start a new line', keys: ['Shift+Enter'], native: true },
  next: { place: 'palette', does: 'Next result', keys: ['Down', 'Tab', 'Control+N'] },
  previous: { place: 'palette', does: 'Previous result', keys: ['Up', 'Shift+Tab'] },
  first: { place: 'palette', does: 'First result, while nothing is typed', keys: ['Home'] },
  last: { place: 'palette', does: 'Last result, while nothing is typed', keys: ['End'] },
  run: { place: 'palette', does: 'Open the result', keys: ['Enter'] },
  allResults: { place: 'palette', does: 'Show all results of the search', keys: ['CommandOrControl+Enter'], either: true },
  save: { place: 'capture', does: 'Save the note or task', keys: ['Enter'] },
  captureLine: { place: 'capture', does: 'Start a new line', keys: ['Shift+Enter'], native: true },
  older: { place: 'timeline', does: 'One capture back', keys: ['Left'] },
  newer: { place: 'timeline', does: 'One capture on', keys: ['Right'] },
  jumpBack: { place: 'timeline', does: '30 seconds back', keys: ['Shift+Left'] },
  jumpOn: { place: 'timeline', does: '30 seconds on', keys: ['Shift+Right'] },
  timelineSearch: { place: 'timeline', does: 'Find a moment', keys: ['CommandOrControl+F'] },
  timelineHome: { place: 'timeline', does: 'Continue in Home chat', keys: ['CommandOrControl+Enter'], either: true },
  oldest: { place: 'timeline', does: 'The oldest capture', keys: ['Home'] },
  newest: { place: 'timeline', does: 'The newest capture', keys: ['End'] },
  zoomIn: { place: 'timeline', does: 'Zoom in', keys: ['+', 'Equal'] },
  zoomOut: { place: 'timeline', does: 'Zoom out', keys: ['Minus'] },
  wholePicture: { place: 'timeline', does: 'Show the whole picture', keys: ['0'] },
  moveBox: { place: 'timeline', does: 'Move the box while you draw on a picture', keys: ['Left', 'Right', 'Up', 'Down'] },
  sizeBox: { place: 'timeline', does: 'Change the size of the box', keys: ['Shift+Left', 'Shift+Right', 'Shift+Up', 'Shift+Down'] },
  useMarked: { place: 'timeline', does: 'Ask about the marked part', keys: ['Enter'] },
  undoMark: { place: 'timeline', does: 'Undo the last line that you drew on the screen', keys: ['CommandOrControl+Z'] },
  saveRecord: { place: 'record', does: 'Save changes', keys: ['CommandOrControl+Enter'], either: true },
  previousRecord: { place: 'record', does: 'Previous record', keys: ['Alt+Up'] },
  nextRecord: { place: 'record', does: 'Next record', keys: ['Alt+Down'] },
  bold: { place: 'notes', does: 'Bold', keys: ['CommandOrControl+B'], either: true },
  italic: { place: 'notes', does: 'Italic', keys: ['CommandOrControl+I'], either: true },
  code: { place: 'notes', does: 'Code', keys: ['CommandOrControl+E'], either: true },
  link: { place: 'notes', does: 'Link', keys: ['CommandOrControl+K'], either: true },
  savePage: { place: 'page', does: 'Save the page', keys: ['CommandOrControl+S'], either: true },
  stopEditing: { place: 'page', does: 'Stop editing', keys: ['Escape'] },
  moveCaptions: { place: 'captions', does: 'Move the captions', keys: ['Left', 'Right', 'Up', 'Down'] },
} as const satisfies Record<string, Shortcut>
export type ShortcutId = keyof typeof shortcuts
type FixedShortcut = { [K in ShortcutId]: (typeof shortcuts)[K] extends { keys: readonly string[] } ? K : never }[ShortcutId]
const row = (id: ShortcutId, mac: boolean): Shortcut => { const one: Shortcut = shortcuts[id]; return !mac && one.elsewhere ? { ...one, keys: one.elsewhere } : one }

/** Whether these keys were pressed. Look at `isImeEvent` before, and at `repeat` for what a held key must not do again. */
export function pressed(event: ShortcutKeyboardEvent | { nativeEvent: ShortcutKeyboardEvent }, id: ShortcutId, general?: General, mac = isApplePlatform()): boolean {
  const native = 'nativeEvent' in event ? event.nativeEvent : event
  const { keys, setting, either } = row(id, mac)
  if (setting) return !!general && matchesShortcut(native, general[setting], mac)
  return keys!.some(key => matchesKeys(native, key, mac) || !!either && matchesKeys(native, key, !mac))
}

/** The keys for speaking. Something else that the user had given them to, before there were any for speaking, keeps them. */
export const speakKeys = (general: Partial<General>) => Object.entries(general).some(([setting, keys]) => setting !== 'voiceShortcut' && setting.endsWith('Shortcut') && keys === general.voiceShortcut) ? undefined : general.voiceShortcut
/** Whether a key that the user chose is held no longer, once this one is let go of. */
export const letGo = (event: KeyboardEvent, shortcut: string, mac = isApplePlatform()) => endsShortcut(event, shortcut, mac)

function keysNow(id: ShortcutId, general: General, mac: boolean): readonly string[] {
  const { keys, setting } = row(id, mac)
  return setting ? [general[setting]].filter(Boolean) : keys!
}

/** The keys as this computer writes them. None when the user has switched them off. */
export const shownKeys = (id: ShortcutId, general: General, mac = isApplePlatform()): string[] => keysNow(id, general, mac).map(key => formatShortcut(key, mac))
/** The same keys for `aria-keyshortcuts`. */
export const ariaKeys = (id: ShortcutId, general: General, mac = isApplePlatform()): string => keysNow(id, general, mac).map(key => ariaShortcut(key, mac)).join(' ')
/** Of a row that is no setting, where the settings are not at hand. */
export const fixedKey = (id: FixedShortcut, mac = isApplePlatform()): string => formatShortcut(row(id, mac).keys![0]!, mac)

/** The key next to the Timeline-to-Home button follows the platform and the inventory. */
export const timelineHomeKeys=()=>fixedKey('timelineHome')
