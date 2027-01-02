const MODIFIERS = new Set(['Shift', 'Control', 'Alt', 'Meta', 'CapsLock'])

/** The ring around a control shows where the keyboard is. WebKit also draws it where a script moves the focus after a click, such as in a dialog that has just opened, so the page says while the pointer is what was used last. A shortcut is no way through the controls and changes nothing. */
export function watchPointer() {
  const root = document.documentElement, pointer = () => { root.dataset.pointer = '' }
  pointer()
  window.addEventListener('pointerdown', pointer, true)
  window.addEventListener('keydown', event => { if (!event.metaKey && !event.ctrlKey && !MODIFIERS.has(event.key)) delete root.dataset.pointer }, true)
}
