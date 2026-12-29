// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { Bootstrap } from './api'
import { RegisteredMemoryCatalog } from './components/RegisteredMemoryCatalog'
import { initializeI18n } from './i18n'

type Status = Bootstrap['memoryStatuses'][number]
const status = (kind:Status['kind'],extra:Partial<Status>={}):Status => ({
  kind,rootDir:'/fixture/private-root',fileCount:0,pendingProposals:0,currentRevision:'fixture',...extra
})
beforeEach(()=>initializeI18n().setPreference('en'))
afterEach(cleanup)

it('shows only reported systems, dynamic custom names and IDs, without leaking paths or errors',()=>{
  const data = [status('memory-forest'),status('custom:my-store',{name:'My custom store',readOnly:true,pluginDir:'/fixture/private-plugin'}),
    status('custom:unavailable',{problem:'fixture internal error',name:'Offline store',unavailableDir:'/fixture/private-path'})]
  const view = render(<RegisteredMemoryCatalog memoryStatuses={data} activeMemorySystem="custom:unavailable"/>)
  const custom = within(screen.getByRole('article',{name:'My custom store'}))
  custom.getByText('my-store');custom.getByText('Read only');custom.getByText('Available')
  const offline = within(screen.getByRole('article',{name:'Offline store'}))
  offline.getByText('Active memory');offline.getByText('Unavailable')
  expect(offline.queryByText('Available')).toBeNull()
  expect(screen.queryByText('LLM Wiki')).toBeNull()
  expect(view.container.textContent).not.toContain('/fixture/private')
  expect(view.container.textContent).not.toContain('fixture internal error')
  expect(screen.queryByRole('button')).toBeNull()
  view.rerender(<RegisteredMemoryCatalog memoryStatuses={[status('custom:new-store')]} activeMemorySystem="custom:new-store"/>)
  expect(screen.queryByRole('article',{name:'My custom store'})).toBeNull()
  within(screen.getByRole('article',{name:'new-store'})).getByText('Active memory')
})

it('does not manufacture available or built-in memory when the registry is empty',()=>{
  render(<RegisteredMemoryCatalog memoryStatuses={[]} activeMemorySystem="memory-forest"/>)
  screen.getByText('No registered memory systems were reported.')
  expect(screen.queryByRole('article')).toBeNull()
  expect(screen.queryByText('Available')).toBeNull()
})
