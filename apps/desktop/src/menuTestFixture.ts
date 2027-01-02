// Test-only: what somebody does with a MenuButton.
import { fireEvent, screen, within, type queries, type BoundFunctions } from '@testing-library/react'

type Place = Pick<BoundFunctions<typeof queries>, 'getByRole' | 'queryByRole'>
const named = (label: string) => ({ name: new RegExp(`^${label}: `) })

export const menuButton = (label: string, place: Place = screen) => place.getByRole('button', named(label)) as HTMLButtonElement
/** Without one there is nothing to choose. */
export const hasMenu = (label: string, place: Place = screen) => !!place.queryByRole('button', named(label))
/** What the button says is chosen. */
export const chosenIn = (label: string, place: Place = screen) => menuButton(label, place).getAttribute('aria-label')!.slice(label.length + 2)
export const openMenu = (label: string, place: Place = screen) => {
  fireEvent.click(menuButton(label, place))
  return within(screen.getByRole('menu', { name: label }))
}
export const rowsIn = (menu: ReturnType<typeof openMenu>) => [...menu.queryAllByRole('menuitemradio'), ...menu.queryAllByRole('menuitemcheckbox'), ...menu.queryAllByRole('menuitem')]
/** The names in an open menu, which is closed again. */
export const choicesIn = (label: string, place: Place = screen) => {
  const names = rowsIn(openMenu(label, place)).map(row => row.querySelector('.menu-row-name')!.firstChild!.textContent)
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
  return names
}
export const chooseIn = (label: string, name: string, place: Place = screen) => {
  const row = rowsIn(openMenu(label, place)).find(item => item.querySelector('.menu-row-name')!.firstChild!.textContent === name)
  if (!row) throw new Error(`${label} does not offer ${name}`)
  fireEvent.click(row)
}
