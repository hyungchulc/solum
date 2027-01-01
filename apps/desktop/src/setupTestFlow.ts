import { fireEvent, screen } from '@testing-library/react'

/** Walk the same footer as the user. Fails if a page was skipped or the button is blocked. */
export function setupTo(target: 'models' | 'agents' | 'permissions' | 'memory') {
  const pages = ['welcome', 'models', 'agents', 'permissions', 'memory']
  const current = () => document.querySelector<HTMLElement>('.setup-scroll')?.dataset.step
  const start = pages.findIndex(page => page === current())
  if (start < 0 || start > pages.indexOf(target)) throw new Error('Unexpected Setup page: ' + current())
  for (let i = start; i < pages.indexOf(target); i++) {
    fireEvent.click(screen.getByRole('button', { name: i ? 'Next' : 'Get started' }))
    if (current() !== pages[i + 1]) throw new Error('Could not advance from ' + pages[i])
  }
}
