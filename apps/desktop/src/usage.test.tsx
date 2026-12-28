import { memoryBackendFixtures } from './memoryTestFixtures'
// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SOLUM_SETTINGS } from '../../../packages/core/src/settings/settings'
import { api, type Bootstrap, type UsageDashboardSnapshot } from './api'
import App from './App'
import { UsageView } from './components/UsageView'
import { HomeView } from './components/HomeView'
import { QuotaRadialGauge, UsageTrendAreaChart } from './components/charts/EvilCharts'
import { initializeI18n } from './i18n'
import { initializeTheme } from './theme'

const snapshot = (): UsageDashboardSnapshot => ({
  totalRequestsMonth: 12, totalTokensMonth: 1600, totalCostUsdMonth: 8, monthlyBudgetUsd: 10, budgetUsedPct: 80,
  autoFallbackCount: 1, overallProvenance: 'estimated', quotaWarningThresholdPct: 80, warningTriggered: true,
  resetAt: '2027-01-01T00:00:00Z',
  providers: [
    {providerId:'codex',name:'Codex',kind:'cli',command:'codex',available:true,health:'cooldown',requestsToday:2,requestsMonth:10,inputTokensMonth:1000,outputTokensMonth:500,costUsdMonth:8,monthlyLimitRequests:1000,remainingPct:99,resetAt:'2027-01-01T00:00:00Z',cooldownUntil:'2026-12-29T12:00:00Z',provenance:'estimated'},
    {providerId:'solum-local',name:'Solum Local',kind:'builtin',available:true,health:'ready',requestsToday:1,requestsMonth:2,inputTokensMonth:50,outputTokensMonth:50,costUsdMonth:0,monthlyLimitRequests:0,remainingPct:100,resetAt:'2027-01-01T00:00:00Z',provenance:'measured'},
  ],
  dailySeries:[{date:'2026-12-27',requests:9,tokens:1200,costUsd:6,byProvider:{codex:9}},{date:'2026-12-28',requests:3,tokens:400,costUsd:2,byProvider:{codex:1,'solum-local':2}}],
  recentDecisions:[{id:'route-1',taskCategory:'coding',routingMode:'auto',selectedProvider:'solum-local',fallbackFrom:'codex',reason:'Codex rate-limit cooldown. Selected local fallback.',candidates:[],createdAt:'2026-12-28T12:00:00Z'}],
})
function fixture(): Bootstrap {
  return {
    settings: structuredClone(DEFAULT_SOLUM_SETTINGS), workspaceDir:'/workspace/solum',
    usageSummary:{totalRequestsMonth:12,totalTokensMonth:1600,totalCostUsdMonth:8,monthlyBudgetUsd:10,budgetUsedPct:80,warningTriggered:true,overallProvenance:'estimated',activeRoutingMode:'auto',activeProvider:'solum-local',cooldownProviders:['codex']},
    models:[{id:'solum-local',name:'Solum Local',kind:'builtin',available:true,note:'Offline'}],
    records:[],dashboards:[],evaluatedDashboards:[],activeMemorySystem:'memory-forest',memoryBackends:memoryBackendFixtures(),memoryStatuses:[],memoryProposals:[],
    jobs:[],runs:[],overlaps:[],channels:[],agentServices:[],
    grokBotMcpConfig:{mcpServers:{solum:{type:'http',url:'http://localhost:47821/mcp'}}},
    exclusionRules:{excludeApps:[],excludeNotifications:{apps:[],keywords:[]}},audit:[],
    repriseStatus:{enabled:false,capturing:false,stage:'staged',platform:'linux',platformSupported:false,nativeBackendAvailable:false,requiredPermissions:[],note:'Staged',config:{enabled:false,captureScreen:true,captureAudio:false,intervalSeconds:10}},
  }
}
beforeEach(() => {
  window.matchMedia=vi.fn(()=>Object.assign(new EventTarget(),{matches:false})) as unknown as typeof window.matchMedia
  HTMLDialogElement.prototype.showModal=function(){this.open=true}
  HTMLDialogElement.prototype.close=function(){this.open=false}
  localStorage.clear(); window.history.replaceState({},'', '/')
  act(()=>{initializeI18n().setPreference('en');initializeTheme().syncFromSettings(DEFAULT_SOLUM_SETTINGS.appearance)})
  vi.spyOn(api,'usage').mockResolvedValue(snapshot())
  vi.spyOn(api,'bootstrap').mockResolvedValue(fixture())
})
afterEach(()=>{cleanup();vi.restoreAllMocks()})

describe('Usage dashboard',()=>{
  it('renders all KPIs, real SVG charts, provenance, provider quotas and routing decisions',async()=>{
    const warn=vi.spyOn(console,'warn'), error=vi.spyOn(console,'error')
    const openModelSettings=vi.fn()
    render(<UsageView data={fixture()} refresh={vi.fn()} openModelSettings={openModelSettings}/>)
    await screen.findByText('Monthly Requests')
    for(const label of ['Total Tokens','Monthly Spend','Auto Fallbacks']) expect(screen.getByText(label)).toBeTruthy()
    expect(screen.getByText('1,600')).toBeTruthy()
    expect(screen.getAllByText('Estimated').length).toBeGreaterThanOrEqual(4)
    expect(screen.getByText('Measured')).toBeTruthy()
    expect(screen.getByRole('group',{name:'Daily usage over time'}).querySelector('svg')).toBeTruthy()
    expect(screen.getByRole('group',{name:'Usage by provider'}).querySelector('svg')).toBeTruthy()
    expect(screen.getByRole('img',{name:'Budget used: 80%'})).toBeTruthy()
    const providers=screen.getByRole('region',{name:'Provider Quotas & Health'})
    expect(within(providers).getByText('Cooldown')).toBeTruthy()
    expect(within(providers).getByText('Ready')).toBeTruthy()
    expect(screen.getByRole('progressbar',{name:'Codex quota remaining'}).getAttribute('value')).toBe('99')
    const feed=screen.getByRole('region',{name:'Auto-Routing Decision Feed'})
    expect(within(feed).getByText('Coding')).toBeTruthy()
    expect(within(feed).getByText('Fallback from Codex')).toBeTruthy()
    expect(within(feed).getByText('Codex rate-limit cooldown. Selected local fallback.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button',{name:'Open model routing settings'}));expect(openModelSettings).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('radio',{name:'Requests'}));expect(screen.getByRole('radio',{name:'Requests'}).getAttribute('aria-checked')).toBe('true')
    expect(warn).not.toHaveBeenCalled();expect(error).not.toHaveBeenCalled()
  })

  it('refreshes and hides provenance when the preference is off',async()=>{
    const data=fixture();data.settings.usage.showEstimatedBadges=false
    const refresh=vi.fn(async()=>{})
    render(<UsageView data={data} refresh={refresh} openModelSettings={vi.fn()}/>)
    await screen.findByText('Monthly Requests')
    expect(screen.queryByText('Estimated')).toBeNull();expect(screen.queryByText('Measured')).toBeNull()
    fireEvent.click(screen.getByRole('button',{name:'Refresh'}))
    await waitFor(()=>expect(api.usage).toHaveBeenCalledTimes(2))
    expect(refresh).toHaveBeenCalledOnce()
  })

  it('renders an empty feed and surfaces a failed load with retry through Refresh',async()=>{
    vi.mocked(api.usage).mockRejectedValueOnce(new Error('Daemon unavailable'))
    render(<UsageView data={fixture()} refresh={vi.fn()} openModelSettings={vi.fn()}/>)
    expect((await screen.findByRole('alert')).textContent).toContain('Couldn’t load usage.')
    const empty=snapshot();empty.recentDecisions=[]
    vi.mocked(api.usage).mockResolvedValue(empty)
    fireEvent.click(screen.getByRole('button',{name:'Refresh'}))
    expect(await screen.findByText('Routing decisions appear after your next message.')).toBeTruthy()
  })

  it('renders Korean labels, dates, status and metric controls',async()=>{
    act(()=>initializeI18n().setPreference('ko'))
    const data=fixture();data.settings.general.language='ko'
    render(<UsageView data={data} refresh={vi.fn()} openModelSettings={vi.fn()}/>)
    await screen.findByText('월간 요청 수')
    for(const label of ['총 토큰 수','월간 비용','자동 대체 횟수','제공자별 할당량 및 상태','자동 라우팅 결정 내역','대기 중','실측']) expect(screen.getByText(label)).toBeTruthy()
    expect(screen.getAllByText('추정').length).toBeGreaterThan(0)
    expect(screen.getByRole('group',{name:'일별 사용량'})).toBeTruthy()
    expect(screen.queryByText('Monthly Requests')).toBeNull()
  })

  it.each(['light','dark'] as const)('uses semantic chart colors in %s mode and clamps radial progress',appearance=>{
    act(()=>initializeTheme().setMode(appearance))
    render(<><UsageTrendAreaChart data={snapshot().dailySeries}/><QuotaRadialGauge label="Budget" percent={150}/></>)
    expect(document.documentElement.dataset.theme).toBe(appearance)
    expect(screen.getByRole('img',{name:'Budget: 100%'}).querySelectorAll('circle')[1].getAttribute('stroke')).toBe('var(--status-destructive)')
    expect(document.querySelector('stop')?.getAttribute('stop-color')).toBe('var(--accent)')
  })
})

describe('compact usage and chat routing',()=>{
  it('shows warning tone, navigates to Usage, and opens Settings > Models',async()=>{
    render(<App/>);await screen.findByRole('heading',{name:'Home'})
    const indicator=screen.getByRole('button',{name:'Open usage dashboard'})
    expect(indicator.className).toContain('status-warning')
    expect(indicator.textContent).toContain('80%')
    fireEvent.click(indicator)
    await screen.findByText('Monthly Requests')
    expect(screen.getByRole('main',{name:'Usage'})).toBeTruthy()
    fireEvent.click(screen.getByRole('button',{name:'Open model routing settings'}))
    expect(screen.getByRole('tab',{name:'Models'}).getAttribute('aria-selected')).toBe('true')
    expect(screen.getByText('Auto and Manual routing are live. Models run through their installed CLI. Only ChatGPT OAuth sign-in remains staged.')).toBeTruthy()
  })

  it('hides the indicator when disabled while keeping Usage navigation',async()=>{
    const data=fixture();data.settings.usage.showCompactIndicator=false
    vi.mocked(api.bootstrap).mockResolvedValue(data)
    render(<App/>);await screen.findByRole('heading',{name:'Home'})
    expect(screen.queryByRole('button',{name:'Open usage dashboard'})).toBeNull()
    expect(within(screen.getByRole('navigation')).getByRole('button',{name:'Usage'})).toBeTruthy()
  })

  it('shows Auto as the default choice and displays the returned routing rationale',async()=>{
    const data=fixture(), select=vi.fn(), refresh=vi.fn(async()=>{})
    vi.spyOn(api,'chat').mockResolvedValue({reply:'Answer',modelUsed:'solum-local',contextSnippets:[],routingDecision:snapshot().recentDecisions[0],usageSummary:data.usageSummary})
    render(<HomeView data={data} refresh={refresh} modelId="auto" selectModel={select} visible/>)
    expect((screen.getByRole('combobox',{name:'Chat model'}) as HTMLSelectElement).value).toBe('auto')
    expect(screen.getByRole('option',{name:'Auto (Usage-Aware)'})).toBeTruthy()
    fireEvent.change(screen.getByRole('textbox',{name:'Message Solum'}),{target:{value:'Hi'}})
    fireEvent.click(screen.getByRole('button',{name:'Send message'}))
    expect(await screen.findByText('Routing rationale')).toBeTruthy()
    expect(api.chat).toHaveBeenCalledWith('Hi','auto',[])
    expect(refresh).toHaveBeenCalledOnce()
  })
})
