// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SOLUM_SETTINGS } from '../../../packages/core/src/settings/settings'
import { limitText } from '../../../packages/core/src/models/limits'
import { api, type Bootstrap, type BudgetStatus, type ModelCall, type ModelLimit, type ModelUsageTotal, type UsageReport } from './api'
import App from './App'
import { mockHome } from './homeTestFixture'
import { dailyPoints, UsageView } from './components/UsageView'
import { CompactUsage, compactQuotaState, quotaReadings } from './components/CompactUsage'
import { quotaGroups,quotaPercent,quotaGroupName } from './quotaPresentation'
import type { QuotaRow, QuotaStatus } from '../../../packages/core/src/models/quotaStatus'
import { HomeView } from './components/HomeView'
import { UsageConnections } from './components/UsageConnections'
import { BudgetGauge, ModelBreakdownBarChart, UsageTrendAreaChart } from './components/charts/EvilCharts'
import { formatMoment, initializeI18n, translate } from './i18n'
import { errorText } from './i18n/said'
import { initializeTheme } from './theme'

const total = (model: string, values: Partial<ModelUsageTotal> = {}): ModelUsageTotal =>
  ({ model, calls: 1, failures: 0, inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, estimatedCalls: 0, unknownCalls: 0, callsWithoutCost: 0, ...values })
const call = (id: string, values: Partial<ModelCall> = {}): ModelCall => ({
  id, at: '2026-12-28T12:00:00Z', model: 'claude', task: 'coding', reason: 'Your choice for coding.', status: 'ok', inputTokens: 1, cachedInputTokens: 0, outputTokens: 1,
  usageSource: 'measured', durationMs: 5, ...values,
})
const budget: BudgetStatus = { limitUsd: 10, spentUsd: 8, callsWithoutCost: 3, since: '2026-12-01T00:00:00', resetsAt: '2027-01-01T00:00:00', warning: true, usedUp: false,models:[] }
const report = (): UsageReport => ({
  days: 30, budget: { ...budget },
  totals: [
    total('claude', { calls: 6, inputTokens: 1000, outputTokens: 500, costUsd: 8 }),
    total('codex', { calls: 4, failures: 1, inputTokens: 60, outputTokens: 40, unknownCalls: 1, callsWithoutCost: 4 }),
    total('ollama/small', { calls: 2, estimatedCalls: 2, callsWithoutCost: 2 }),
  ],
  daily: [{ date: '2026-12-28', ...total('claude') }],
  calls: [call('1'), call('2', { model: 'codex', task: 'chat', reason: 'First available in your list for chat.', status: 'limit', error: 'Codex says that its limit is used up.', usageSource: 'unknown' })],
  limits: [],
})
function fixture(): Bootstrap {
  return {
    settings: { ...structuredClone(DEFAULT_SOLUM_SETTINGS), general: { ...DEFAULT_SOLUM_SETTINGS.general, onboardingCompleted: true } }, workspaceDir:'/workspace/solum',workspaceKey:'key', budget:{...budget}, databaseRights:'private', nextRuns:{}, schedulerTimeZone:'UTC',
    models:[{id:'solum-local',name:'Solum Local',kind:'builtin',available:true,note:'Offline'},{id:'claude',name:'Claude',kind:'cli',command:'claude',available:true,note:''},{id:'codex',name:'Codex',kind:'cli',command:'codex',available:true,note:''},{id:'auto',name:'Auto',kind:'builtin',available:true,note:''}],
    savedViews: [], captures: {total:0,listed:0}, records:[],dashboards:[],evaluatedDashboards:[],activeMemorySystem:'memory-forest',memoryStatuses:[],memoryProposals:[],
    jobs:[],runs:[],overlaps:[],channels:[],agentServices:[],
    grokBotBridge: { command: 'ssh …' }, grokBotMcpConfig:{mcpServers:{solum:{type:'http',url:'http://localhost:47821/mcp'}}},
    exclusionRules:{excludeApps:[],excludeNotifications:{apps:[],keywords:[]}},audit:[],
    incognito: { chats: [], holds: { chats: 0, turns: 0, files: 0, unanswered: 0 }, mark: ':0' },
    capture: { supported: false, state: 'off', permission: 'unknown' },
  }
}
beforeEach(() => {
  window.matchMedia=vi.fn(()=>Object.assign(new EventTarget(),{matches:false})) as unknown as typeof window.matchMedia
  HTMLDialogElement.prototype.showModal=function(){this.open=true}
  HTMLDialogElement.prototype.close=function(){this.open=false}
  localStorage.clear(); window.history.replaceState({},'', '/')
  act(()=>{initializeI18n().setPreference('en');initializeTheme().syncFromSettings(DEFAULT_SOLUM_SETTINGS.appearance)})
  mockHome('key')
  vi.spyOn(api,'modelKeys').mockResolvedValue([])
  vi.spyOn(api,'usage').mockResolvedValue(report())
  vi.spyOn(api,'bootstrap').mockResolvedValue(fixture())
  vi.spyOn(api,'subscriptionQuotas').mockResolvedValue([])
})
afterEach(()=>{cleanup();vi.unstubAllGlobals();vi.restoreAllMocks()})

describe('Usage dashboard',()=>{
  const view=(data=fixture(),refresh=vi.fn(async()=>{}),openModelSettings=vi.fn())=>render(<UsageView data={data} refresh={refresh} openModelSettings={openModelSettings}/>)
  const card=(name:string)=>screen.getByRole('heading',{level:4,name}).closest('article')!

  it('shows what was reported, and how much of it is estimated or missing',async()=>{
    const warn=vi.spyOn(console,'warn'), error=vi.spyOn(console,'error'), openModelSettings=vi.fn()
    const limited=report();limited.budget.models=[{model:'codex',limitTokens:1000,usedTokens:1200,incomplete:true,usedUp:true},{model:'claude',limitTokens:4000,usedTokens:1000,incomplete:false,usedUp:false}]
    vi.mocked(api.usage).mockResolvedValue(limited)
    view(fixture(),undefined,openModelSettings)
    const tokens=(await screen.findByText('Tokens in 30 days')).closest('.usage-kpi') as HTMLElement
    expect(within(tokens).getByText('1,600')).toBeTruthy();expect(within(tokens).getByText('Estimated')).toBeTruthy()
    const spend=screen.getByText('Reported spend').closest('.usage-kpi') as HTMLElement
    expect(spend.textContent).toContain('$8.00')
    expect(screen.getByRole('img',{name:'Budget used: 80%'})).toBeTruthy()
    expect(screen.getByRole('img',{name:'Limit of Claude used: 25%'})).toBeTruthy()
    expect(screen.getByRole('list',{name:'Soft limits for Auto'}).textContent).toMatch(/^CodexEstimated120%1,200 of 1,000 tokens\. Starts over on Jan 1, 2027\.Counted by Solum from its own requests\. Use outside Solum is not in it\.Some requests reported no tokens, .*Auto passes over it\.Claude25%/)
    expect(screen.getByText('1 request reported no tokens. 3 requests reported no cost.')).toBeTruthy()
    expect(screen.getByText('You reached your warning mark for this budget.')).toBeTruthy()
    expect(card('Claude').textContent).toBe('Claude1,500 tokens6 requests · 0 failed$8.00 reported')
    expect(card('Codex').textContent).toBe('Codex100 tokens4 requests · 1 failedNo cost reported')
    expect(within(card('ollama/small')).getByText('Estimated')).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/Incomplete|Measured/)
    for(const name of ['Daily usage over time','Usage by model']) expect(screen.getByRole('group',{name}).querySelector('svg')).toBeTruthy()
    const feed=screen.getByRole('region',{name:'Recent requests'})
    for(const text of ['Coding','Your choice for coding.','Answered','Limit reached','Codex says that its limit is used up.']) expect(within(feed).getByText(text)).toBeTruthy()
    fireEvent.click(screen.getByRole('button',{name:/Open model routing settings/}));expect(openModelSettings).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('radio',{name:'Requests'}));expect(screen.getByRole('radio',{name:'Requests'}).getAttribute('aria-checked')).toBe('true')
    expect(warn).not.toHaveBeenCalled();expect(error).not.toHaveBeenCalled()
  })

  it('puts what is left of the subscriptions first, keeps the history closed below it, and the budget warning outside',async()=>{
    const {container}=view()
    await screen.findByText('Reported spend')
    const history=container.querySelector<HTMLDetailsElement>('details.usage-history')!
    expect(history.open).toBe(false)
    expect(within(history).getByRole('heading',{name:'History'})).toBeTruthy()
    for(const text of ['Reported spend','Recent requests','Daily usage over time']) expect(within(history).getAllByText(text).length).toBeGreaterThan(0)
    const limits=screen.getByRole('heading',{name:'Limits of your subscriptions'})
    expect(history.contains(limits)).toBe(false)
    expect(limits.compareDocumentPosition(history)&Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(history.contains(screen.getByText('You reached your warning mark for this budget.'))).toBe(false)
  })

  it('says nothing beside numbers that were all reported, and shows no gauge without a budget',async()=>{
    const measured=report();measured.totals=[total('claude',{costUsd:0})];measured.budget={...budget,limitUsd:0,callsWithoutCost:0,warning:false}
    vi.mocked(api.usage).mockResolvedValue(measured)
    view();await screen.findByText('Reported spend')
    expect(screen.queryByText('Estimated')).toBeNull();expect(screen.queryByText(/reported no/)).toBeNull()
    expect(screen.queryByRole('img')).toBeNull();expect(screen.getByText('No budget cap')).toBeTruthy()
  })

  it('has no zero where nothing was reported',async()=>{
    const silent=report();silent.totals=[total('codex',{calls:3,unknownCalls:3,callsWithoutCost:3})];silent.budget={...budget,callsWithoutCost:3}
    vi.mocked(api.usage).mockResolvedValue(silent)
    view()
    expect((await screen.findByText('Tokens in 30 days')).closest('.usage-kpi')!.textContent).toBe('Tokens in 30 days–Not reported')
    expect(card('Codex').textContent).toBe('CodexNo tokens reported3 requests · 0 failedNo cost reported')
    expect(screen.getByText('3 requests reported no tokens. 3 requests reported no cost.')).toBeTruthy()
  })

  it('refreshes, and hides the badges when the user wants that',async()=>{
    const data=fixture();data.settings.usage.showEstimatedBadges=false
    const refresh=vi.fn(async()=>{})
    view(data,refresh);await screen.findByText('Reported spend')
    expect(screen.queryByText('Estimated')).toBeNull()
    fireEvent.click(screen.getByRole('button',{name:'Refresh'}))
    await waitFor(()=>expect(api.usage).toHaveBeenCalledTimes(2));expect(refresh).toHaveBeenCalledOnce()
  })

  it('recovers from a failed load and says that nothing was asked yet',async()=>{
    vi.mocked(api.usage).mockRejectedValueOnce(new Error('Daemon unavailable'))
    view();expect((await screen.findByRole('alert')).textContent).toContain('Couldn’t load usage.')
    vi.mocked(api.usage).mockResolvedValue({...report(),totals:[],daily:[],calls:[]})
    fireEvent.click(screen.getByRole('button',{name:'Refresh'}))
    expect(await screen.findByText('No requests yet.')).toBeTruthy()
    // No large charts of nothing.
    expect(document.querySelector('.evil-chart')).toBeNull()
    expect(screen.getByText('Routing decisions appear after your next message.')).toBeTruthy()
  })

  it('speaks Korean',async()=>{
    act(()=>initializeI18n().setPreference('ko'))
    view();await screen.findByText('최근 30일 토큰 수')
    for(const label of ['보고된 비용','모델별 사용량','최근 요청','한도 도달']) expect(screen.getByText(label)).toBeTruthy()
    expect(screen.getAllByText('추정')).toHaveLength(2)
    expect(screen.queryByText('Reported spend')).toBeNull()
    expect(screen.getByRole('heading',{name:'사용 기록'})).toBeTruthy();expect(screen.queryByRole('heading',{name:'변경 내역'})).toBeNull()
  })

  it('gives every day a point, by the days of this computer',()=>{
    const points=dailyPoints({days:3,daily:[{date:'2026-12-31',...total('a',{inputTokens:2,outputTokens:1})},{date:'2026-12-31',...total('b',{calls:2,inputTokens:4})}]},new Date(2027,0,1,0,30))
    expect(points).toEqual([{date:'2026-12-30',tokens:0,requests:0},{date:'2026-12-31',tokens:7,requests:3},{date:'2027-01-01',tokens:0,requests:0}])
  })

  it.each(['light','dark'] as const)('uses semantic chart colors in %s mode and keeps the gauge inside its ring',appearance=>{
    act(()=>initializeTheme().setMode(appearance))
    render(<><UsageTrendAreaChart data={dailyPoints(report())}/><BudgetGauge label="Budget" percent={150}/></>)
    expect(document.documentElement.dataset.theme).toBe(appearance)
    const ring=screen.getByRole('img',{name:'Budget: 150%'}).querySelectorAll('circle')[1]
    expect(ring.getAttribute('stroke')).toBe('var(--status-destructive)');expect(ring.getAttribute('stroke-dasharray')).toBe('100 100')
    expect(document.querySelector('stop')?.getAttribute('stop-color')).toBe('var(--accent)')
  })

  it('offers the usage charts as tables for keyboard and screen-reader users, and hides the drawing from them',()=>{
    render(<>
      <UsageTrendAreaChart data={[{date:'2026-12-28',tokens:1200,requests:3},{date:'2026-12-29',tokens:0,requests:1}]} metric="tokens"/>
      <ModelBreakdownBarChart totals={[{...total('claude',{inputTokens:1000,outputTokens:500}),name:'Claude'}]}/>
    </>)
    const summaries=screen.getAllByText('View as table')
    expect(summaries).toHaveLength(2)
    expect(summaries.every(summary=>summary.tagName==='SUMMARY'&&summary.closest('details')?.classList.contains('chart-table'))).toBe(true)
    const rows=(table:HTMLTableElement)=>[...table.querySelectorAll('tr')].map(row=>[...row.querySelectorAll('th,td')].map(cell=>cell.textContent))
    const daily=summaries[0]!.closest('details')!.querySelector('table')!
    expect(rows(daily).slice(0,1)).toEqual([['Date','Tokens']])
    expect(rows(daily).slice(1)).toEqual([[expect.stringContaining('2026'),'1,200'],[expect.stringContaining('2026'),'0']])
    const byModel=summaries[1]!.closest('details')!.querySelector('table')!
    expect(screen.getAllByRole('region',{hidden:true}).map(region=>region.getAttribute('aria-label'))).toEqual(['Daily usage over time: View as table','Usage by model: View as table'])
    expect(rows(byModel)).toEqual([['Model','Input tokens','Output tokens'],['Claude','1,000','500']])
    // The chart drawing is decorative once read out; the text alternative and summary carry it to assistive tech.
    for(const summary of summaries){
      const group=summary.closest('.evil-chart')!
      expect(group.getAttribute('role')).toBe('group')
      const drawing=group.querySelector('[aria-hidden="true"]')!
      expect(drawing).toBeTruthy()
      expect(drawing.contains(group.querySelector('table')!)).toBe(false)
      // The Recharts accessibility layer is off for these charts: nothing focusable or application-like stays in the hidden drawing.
      expect(drawing.querySelector('[tabindex]:not([tabindex="-1"])')).toBeNull()
      expect(drawing.querySelector('[role="application"]')).toBeNull()
    }
  })
})

describe('limits that programs report',()=>{
  const MINUTE=60_000, HOUR=60*MINUTE
  const at=(ms:number)=>new Date(Date.now()+ms).toISOString()
  const limit=(values:Partial<ModelLimit>):ModelLimit=>({model:'claude',window:'five_hour',reached:false,over:false,room:false,at:at(-5*MINUTE-1000),...values})
  const show=async(limits:ModelLimit[],data=fixture())=>{
    for (const model of data.models) if (model.kind === 'cli') model.signedIn = true
    vi.mocked(api.usage).mockResolvedValue({...report(),limits})
    render(<UsageView data={data} refresh={vi.fn(async()=>{})} openModelSettings={vi.fn()}/>)
    await screen.findByText('Reported spend')
    const list = screen.getByRole('list',{name:'Limits of your subscriptions'})
    for (const detail of list.querySelectorAll('details')) {
      expect(detail.open).toBe(false)
      fireEvent.click(detail.querySelector('summary')!)
      expect(detail.open).toBe(true)
    }
    return within(list)
  }

  it('shows remaining quota before history with accessible bars and hides stale values',async()=>{
    const resetsAt=at(40*MINUTE), time=formatMoment('en',resetsAt)
    const list=await show([limit({usedPct:29,resetsAt,room:true}),limit({window:'seven_day',usedPct:94,resetsAt:at(50*HOUR),at:at(-30*MINUTE)}),limit({window:'seven_day_sonnet',usedPct:40,resetsAt:at(50*HOUR),at:at(-26*HOUR)})])
    const [five,week]=list.getAllByRole('progressbar') as HTMLProgressElement[]
    expect([five!.getAttribute('aria-label'),five!.getAttribute('aria-valuetext'),five!.value]).toEqual(['Claude CLI, 5-hour limit','71% left',71])
    expect([week!.getAttribute('aria-label'),week!.getAttribute('aria-valuetext')]).toEqual(['Claude CLI, weekly limit','6% left'])
    expect(five!.closest('.limit-window')!.textContent).toBe(`5-hour limit71% leftResets ${time}. Reported 5 minutes ago.Resets soon with 71% left.`)
    expect(week!.closest('.limit-window')!.textContent).toContain('Reported 30 minutes ago.')
    expect(list.getByText('Report is stale',{selector:'.limit-window strong'})).toBeTruthy()
    expect(list.queryByText('60% left')).toBeNull()
    expect(screen.getByRole('heading',{name:'Limits of your subscriptions'}).compareDocumentPosition(screen.getByText('Reported spend')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(screen.getByRole('button',{name:'Refresh subscription quotas'}).compareDocumentPosition(screen.getByRole('heading',{name:'History'})) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(list.queryByText('Measured')).toBeNull();expect(list.getAllByText(/^Resets soon/)).toHaveLength(1)
    expect(list.getByText('No quota reported')).toBeTruthy()
  })

  it('groups long provider buckets once and retains exact quota values for accessibility',async()=>{
    const data=fixture(),now=at(0),name='Gemini long distinct model group',other='Other model group'
    data.models.push({id:'agy',name:'Gemini',kind:'cli',available:true,note:''})
    const readings:QuotaRow[]=[{...limit({model:'agy',window:'seven_day',usedPct:99.875,at:now}),group:name},
      {...limit({model:'agy',window:'five_hour',usedPct:0.125,at:now}),group:name},
      {...limit({model:'agy',window:'five_hour',usedPct:37.625,at:now}),group:other}]
    const list=await show(readings,data)
    expect(list.getAllByText(name)).toHaveLength(1);expect(list.getAllByText(other)).toHaveLength(1)
    const [five,week,distinct]=list.getAllByRole('progressbar') as HTMLProgressElement[]
    expect([five!.value,week!.value,distinct!.value]).toEqual([99.875,0.125,62.375])
    expect(five!.getAttribute('aria-label')).toBe(`Antigravity CLI, ${name}, 5-hour limit`)
    expect(week!.getAttribute('aria-valuetext')).toBe('0.125% left')
    expect(five!.getAttribute('aria-valuetext')).toBe('99.875% left')
    expect(list.getByText('<1% left',{selector:'.limit-window strong'})).toBeTruthy();expect(list.getByText('>99% left',{selector:'.limit-window strong'})).toBeTruthy();expect(list.getByText('62% left',{selector:'.limit-window strong'})).toBeTruthy()
    expect(list.getAllByText('No quota reported')).toHaveLength(2)
  })

  it('localizes only the known quota group prefix in Usage and footer, keeping model names and identity',async()=>{
    const data=fixture(),now=at(0),group='Models within this group: Gemini Ultra, Claude Sonnet'
    data.models.push({id:'agy',name:'Gemini',kind:'cli',available:true,note:''})
    const rows:QuotaRow[]=[{...limit({model:'agy',window:'seven_day',usedPct:25,at:now}),group}]
    act(()=>initializeI18n().setPreference('ko'))
    vi.mocked(api.usage).mockResolvedValue({...report(),limits:rows})
    render(<UsageView data={data} refresh={vi.fn(async()=>{})} openModelSettings={vi.fn()}/>)
    await screen.findByText(translate('ko','Reported spend'))
    const list=within(screen.getByRole('list',{name:translate('ko','Limits of your subscriptions')}))
    expect(list.getByText('Gemini Ultra +1')).toBeTruthy()
    expect(list.getByText('Gemini Ultra, Claude Sonnet')).toBeTruthy()
    expect(list.queryByText(/이 그룹의 모델/)).toBeNull()
    expect(list.getByRole('progressbar').getAttribute('aria-label')).toContain('이 그룹의 모델: Gemini Ultra, Claude Sonnet')
    cleanup()
    render(<CompactUsage data={data} current={false} open={vi.fn()} live={[{model:'agy',at:now,signedIn:true,supported:true,readings:rows}]}/>)
    expect(screen.getByText('Gemini Ultra +1')).toBeTruthy()
    expect(quotaGroups(rows)[0]!.name).toBe(group)
    expect(quotaGroupName('ja',group)).toBe('このグループのモデル: Gemini Ultra, Claude Sonnet')
    expect(quotaGroupName('ko','Provider: Another model')).toBe('Provider: Another model')
  })

  it('calls a group by the name that its provider has for it, with what is in it below',async()=>{
    const data=fixture(),now=at(0),group='Models within this group: Example One, Example Two'
    data.models.push({id:'agy',name:'Gemini',kind:'cli',available:true,note:''})
    const rows:QuotaRow[]=[{...limit({model:'agy',window:'five_hour',usedPct:25,at:now}),group,groupName:'Example Models'},{...limit({model:'agy',window:'seven_day',usedPct:40,at:now}),group,groupName:'Example Models'}]
    render(<UsageConnections data={data} live={[{model:'agy',at:now,signedIn:true,supported:true,readings:rows}]} busy={false} refresh={vi.fn()} error=""/>)
    const list=within(screen.getByRole('list',{name:'Limits of your subscriptions'})), head=list.getByText('Example Models',{selector:'.quota-family'}), title=list.getByRole('heading',{name:'Example Models'})
    expect([head.title,title.nextElementSibling?.textContent]).toEqual(['Example Models: Example One, Example Two','Example One, Example Two'])
    expect(list.getAllByRole('progressbar').map(bar=>bar.getAttribute('aria-label')!.replace(/^[^,]+, /,''))).toEqual(['Example Models, 5-hour limit','Example Models, weekly limit'])
    expect(list.queryByText(/\+1/)).toBeNull()
    cleanup()
    render(<CompactUsage data={data} current={false} open={vi.fn()} live={[{model:'agy',at:now,signedIn:true,supported:true,readings:rows}]}/>)
    expect(screen.getByText('Example Models').title).toBe('Example Models: Example One, Example Two')
  })

  it('names the limit of a single model beside the one for all',()=>{
    const data=fixture(),now=at(0)
    const rows:QuotaRow[]=[limit({window:'seven_day',usedPct:10,at:now}),{...limit({window:'seven_day',usedPct:30,at:now}),group:'Opus'}]
    render(<UsageConnections data={data} live={[{model:'claude',at:now,signedIn:true,supported:true,readings:rows}]} busy={false} refresh={vi.fn()} error=""/>)
    expect([...document.querySelectorAll('.limit-name')].map(name=>name.textContent)).toEqual(['weekly limit','weekly limit · Opus'])
    expect(screen.getAllByRole('progressbar').map(bar=>bar.getAttribute('aria-label')!.replace(/^[^,]+, /,''))).toEqual(['weekly limit','Opus, weekly limit'])
  })

  it('has every figure of a closed row in one column, and the name of a group below the name of its program',()=>{
    const data=fixture(),now=at(0),row=(model:string,window:'five_hour'|'seven_day',usedPct:number,group?:string):QuotaRow=>({...limit({model,window,usedPct,at:now}),...(group&&{group})})
    data.models.push({id:'agy',name:'Gemini',kind:'cli',available:true,note:''},{id:'grok',name:'Grok',kind:'cli',available:true,note:''})
    const status=(model:string,readings:QuotaRow[],more:Partial<QuotaStatus>={}):QuotaStatus=>({model,at:now,signedIn:true,supported:true,readings,...more})
    render(<UsageConnections data={data} busy={false} refresh={vi.fn()} error="" live={[status('claude',[row('claude','seven_day',0,'Opus'),row('claude','seven_day',18)]),status('codex',[row('codex','seven_day',0),row('codex','five_hour',60)]),
      status('agy',[row('agy','five_hour',91,'One'),row('agy','seven_day',0,'One'),row('agy','five_hour',0,'Two'),row('agy','seven_day',62,'Two')]),status('grok',[],{failed:true})]}/>)
    const afterName=(program:RegExp)=>{const name=[...document.querySelectorAll('.subscription-quota-card summary > strong')].find(one=>program.test(one.textContent!))!
      return [...name.parentElement!.children].slice(2).map(part=>part.childElementCount?[...part.children].map(one=>one.textContent):part.textContent)}
    expect(afterName(/Claude/)).toEqual([['weekly 82% left'],'Opus',['weekly 100% left']])
    expect(afterName(/Codex/)).toEqual([['5-hour 40% left','weekly 100% left']])
    expect(afterName(/Gemini|Antigravity/)).toEqual(['One',['5-hour 9% left','weekly 100% left'],'Two',['5-hour 100% left','weekly 38% left']])
    expect(afterName(/Grok/)).toEqual(['The check failed'])
    // The first of two windows has the room of the widest one in every line.
    expect([...new Set([...document.querySelectorAll<HTMLElement>('.quota-stat[data-room]')].map(one=>one.dataset.room!))].map(room=>room.split('\n').sort())).toEqual([['5-hour 100% left','5-hour 40% left','5-hour 9% left']])
  })

  it('uses exact edge values and localized compact captions without turning partial quota into zero or full',()=>{
    expect(quotaPercent('en',0)).toEqual({text:'0% left',compact:'0% left'})
    expect(quotaPercent('en',100)).toEqual({text:'100% left',compact:'100% left'})
    expect(quotaPercent('en',0.000001)).toEqual({text:'0.000001% left',compact:'<1% left'})
    expect(quotaPercent('en',99.999999)).toEqual({text:'99.999999% left',compact:'>99% left'})
    expect(quotaPercent('ko',0.125)).toEqual({text:'0.125% 남음',compact:'1% 미만 남음'})
    expect(quotaPercent('ko',99.875).compact).toBe('99% 초과 남음')
    const row:QuotaRow={...limit({model:'agy',window:'seven_day'}),group:'A'}
    const groups=quotaGroups([row,{...row,window:'five_hour'},{...row,group:'B'}])
    expect(groups.map(item=>[item.name,item.windows.map(x=>x.window)])).toEqual([['A',['five_hour','seven_day']],['B',['seven_day']]])
  })

  it('shows the newest number of a window, whether it came with an answer or with a check',()=>{
    const row=(usedPct:number,minutes:number,more={})=>limit({usedPct,at:at(-minutes),...more})
    const status=(...readings:ReturnType<typeof row>[])=>({model:'claude',at:at(-5),signedIn:true,supported:true,readings})
    expect(quotaReadings([row(40,1)],status(row(30,5)))).toMatchObject([{usedPct:40}])
    expect(quotaReadings([row(20,9)],status(row(30,5)))).toMatchObject([{usedPct:30}])
    // The groups of Antigravity stay apart, and a report without a number is no newer one.
    expect(quotaReadings([row(40,1)],status(row(30,5,{group:'A'}),row(10,5,{group:'B'})))).toMatchObject([{usedPct:30},{usedPct:10}])
    expect(quotaReadings([row(0,1,{usedPct:undefined})],status(row(30,5)))).toMatchObject([{usedPct:30}])
    expect(quotaReadings([row(40,1)],{...status(),signedIn:false})).toEqual([])
  })

  it('asks for the order of Quota again after a check, so that it goes by the same numbers',async()=>{
    const view=(asked?:string)=><UsageView data={data} refresh={vi.fn(async()=>{})} openModelSettings={vi.fn()} live={[{model:'claude',at:at(0),signedIn:asked?true:null,supported:true,readings:[],...(asked&&{asked})}]}/>
    const data=fixture(), {rerender}=render(view())
    await waitFor(()=>expect(api.usage).toHaveBeenCalledTimes(1))
    rerender(view()); expect(api.usage).toHaveBeenCalledTimes(1)
    rerender(view(at(0))); await waitFor(()=>expect(api.usage).toHaveBeenCalledTimes(2))
  })

  it('shows primary quotas without waiting for historical usage and never revives a failed checked account reading',async()=>{
    const data=fixture(), now=at(0)
    data.limits=[limit({usedPct:20,at:now}),limit({model:'codex',usedPct:30,at:now})]
    vi.mocked(api.usage).mockImplementation(()=>new Promise(()=>{}))
    render(<UsageView data={data} refresh={vi.fn(async()=>{})} openModelSettings={vi.fn()} live={[
      {model:'claude',at:now,signedIn:false,supported:false,readings:[]},
      {model:'codex',at:now,signedIn:true,supported:true,readings:[]}
    ]}/>)
    const quotas=within(screen.getByRole('list',{name:'Limits of your subscriptions'}))
    expect(quotas.queryAllByRole('progressbar')).toHaveLength(0)
    expect(quotas.queryByText('Claude CLI')).toBeNull();expect(quotas.getByText('No quota reported')).toBeTruthy()
    expect(screen.getByRole('button',{name:'Refresh subscription quotas'})).toBeTruthy()
    expect(screen.getByText('Loading usage…')).toBeTruthy()
  })

  it('hides signed-out accounts, distinguishes reached, failed and missing quota, and names the billing period',async()=>{
    const data=fixture(),now=at(0),resetsAt=at(50*HOUR)
    data.models.push({id:'agy',name:'Gemini',kind:'cli',command:'agy',available:true,note:''},{id:'grok',name:'Grok',kind:'cli',command:'grok',available:false,installed:true,note:''},{id:'cursor-agent',name:'Grok Build',kind:'cli',command:'cursor-agent',available:false,installed:true,note:''})
    vi.mocked(api.usage).mockResolvedValue(report())
    const row=(model:string,usedPct:number):QuotaRow=>({...limit({model,window:'billing_period',usedPct,resetsAt,at:now})})
    const status=(model:string,values:Partial<QuotaStatus>={}):QuotaStatus=>({model,at:now,signedIn:true,supported:true,readings:[],...values})
    const live=[status('claude',{signedIn:true,supported:false,failed:true}),status('codex',{signedIn:false}),status('agy'),status('grok',{readings:[row('grok',100)]}),status('cursor-agent',{readings:[row('cursor-agent',63)]})]
    for(const [language,texts] of Object.entries({
      en:{claude:'The check failed',codex:'Not signed in',agy:'No quota reported',grok:'Limit reached',period:'billing period limit',nothing:'Solum asks it for nothing but its usage.'},
      ko:{claude:'확인하지 못했습니다',codex:translate('ko','Not signed in'),agy:translate('ko','No quota reported'),grok:translate('ko','Limit reached'),period:'결제 기간',nothing:'Solum은 여기에 사용량만 묻고 답변은 맡기지 않습니다.'},
      ja:{claude:'確認できませんでした',codex:translate('ja','Not signed in'),agy:translate('ja','No quota reported'),grok:translate('ja','Limit reached'),period:'請求期間',nothing:'Solumはここに使用量だけを尋ね、回答は求めません。'},
    })) {
      act(()=>initializeI18n().setPreference(language as 'en'))
      const {container}=render(<UsageView data={data} refresh={vi.fn(async()=>{})} openModelSettings={vi.fn()} live={live}/>)
      const card=(name:string)=>[...container.querySelectorAll('.subscription-quota-card')].find(one=>one.querySelector('strong')?.textContent===name)!.textContent!
      const said=[texts.claude,texts.codex,texts.agy,texts.grok]
      expect(new Set(said).size).toBe(4)
      expect(container.querySelector('.usage-connections')?.textContent).not.toContain('Codex CLI')
      for(const [name,expected] of [['Claude CLI',texts.claude],['Antigravity CLI',texts.agy],['Grok CLI',texts.grok]] as const)
        for (const text of said) expect(card(name).includes(text),name).toBe(text===expected)
      expect(card('Grok Build')).toContain(texts.period);expect(card('Grok Build')).toContain(formatMoment(language as 'en',resetsAt));expect(card('Grok Build')).toContain('37%')
      expect(card('Grok Build')).toContain(texts.nothing);expect(card('Grok CLI')).toContain(texts.nothing);expect(card('Claude CLI')).not.toContain(texts.nothing)
      expect(container.textContent).not.toMatch(/(?<!\d)0% /)
      cleanup()
    }
    act(()=>initializeI18n().setPreference('en'))
    const {container}=render(<UsageView data={data} refresh={vi.fn(async()=>{})} openModelSettings={vi.fn()} live={[status('cursor-agent',{grokBuild:true,readings:[row('cursor-agent',10)]})]}/>)
    expect(container.textContent).toContain('Grok Build');expect(container.textContent).not.toContain('Cursor')
    cleanup()
    // An account of a program that answers nothing is no model, so it stands here only while there is something to say about it.
    const {container:accounts}=render(<UsageView data={data} refresh={vi.fn(async()=>{})} openModelSettings={vi.fn()} live={[status('grok',{readings:[row('grok',10)]}),status('grok@1a2b3c4d',{name:'Work',readings:[row('grok@1a2b3c4d',25)]})]}/>)
    const work=[...accounts.querySelectorAll('.subscription-quota-card')].find(one=>one.querySelector('strong')?.textContent==='Grok CLI (Work)')!
    expect(work.textContent).toContain('75%');expect(work.textContent).toContain('Solum asks it for nothing but its usage.')
  })

  it('shows no bar for what nobody reported or what has started over since',async()=>{
    const list=await show([limit({over:true,resetsAt:at(-HOUR)}),limit({window:'seven_day',resetsAt:at(HOUR)}),limit({model:'codex',window:undefined,reached:true,resetsAt:at(HOUR)})])
    expect(list.getByText('Started over since',{selector:'.limit-window strong'}).closest('.limit-window')!.textContent).toMatch(/How much is used now comes with the next answer\./)
    expect(list.getByText('Not reported',{selector:'.limit-window strong'})).toBeTruthy()
    const bars=list.queryAllByRole('progressbar');expect(bars).toHaveLength(0);expect(list.getByText('Limit reached',{selector:'.limit-window strong'})).toBeTruthy()
  })

  it('lists only connected programs in the same order even when a stale quota or a named variant exists',async()=>{
    const data=fixture()
    data.models.push(
      {id:'agy',name:'Antigravity CLI',kind:'cli',available:true,note:''},
      {id:'grok',name:'Grok',kind:'cli',available:true,signedIn:false,note:''},
      {id:'codex/example',name:'Example',kind:'cli',provider:'codex',available:true,signedIn:true,note:''},
      {id:'cursor-agent',name:'Grok Build',kind:'cli',available:true,signedIn:true,note:''})
    data.models[1]!.signedIn=true
    data.models[2]!.signedIn=true
    vi.mocked(api.usage).mockResolvedValue({...report(),limits:[limit({model:'gone',usedPct:34}),limit({model:'grok',usedPct:41})]})
    const {container}=render(<UsageView data={data} refresh={vi.fn()} openModelSettings={vi.fn()}/>)
    await screen.findByText('Reported spend')
    expect(Array.from(container.querySelectorAll('.subscription-quota-card strong:first-of-type')).map(el=>el.textContent))
      .toEqual(['Codex CLI','Claude CLI','Grok Build'])
    expect(screen.queryByText('Your own API keys')).toBeNull()
  })

  it('shows registered API slots with their own Solum totals, says once what is missing from them, and keeps absent and zero costs apart',async()=>{
    const key={vendor:'openai-api' as const,slot:'openai-api',chosen:[],models:[],hasKey:true,ready:true}
    vi.mocked(api.modelKeys).mockResolvedValue([key,{...key,slot:'openai-api@1a2b3c4d',name:'Work'},
      {...key,slot:'openai-api@1a2b3c4e',name:'No calls'},{...key,slot:'openai-api@1a2b3c4f',name:'Removed',hasKey:false,ready:false}])
    vi.mocked(api.usage).mockResolvedValue({...report(),totals:[
      total('openai-api/first',{inputTokens:70,outputTokens:30,costUsd:0,estimatedCalls:1}),
      total('openai-api/second',{callsWithoutCost:1,unknownCalls:1}),
      total('openai-api@1a2b3c4d/first',{costUsd:1.5,inputTokens:12}),
      total('openai-api@1a2b3c4f/old',{costUsd:777})]})
    render(<UsageView data={fixture()} refresh={vi.fn()} openModelSettings={vi.fn()}/>)
    const apis=await screen.findByRole('list',{name:'Your own API keys'})
    const rows=within(apis).getAllByRole('listitem')
    expect(rows).toHaveLength(3)
    const summary=rows[0]!.querySelector('summary')!
    expect(summary.textContent).toContain('100')
    expect(summary.textContent).toContain('$0.00 reported')
    expect(summary.textContent).not.toContain('Incomplete')
    expect(screen.getByText('Counted by Solum from its own requests. Use outside Solum is not in it. 1 request reported no tokens. 1 request reported no cost.')).toBeTruthy()
    expect(apis.textContent).not.toMatch(/Removed|777|1a2b3c4/)
    expect(rows[1]!.textContent).toContain('Work')
    expect(rows[1]!.textContent).toContain('$1.50 reported')
    expect(rows[2]!.textContent).toContain('No requests yet.')
    expect(rows[2]!.querySelector('details')).toBeNull()
    fireEvent.click(summary)
    expect(rows[0]!.querySelector('details')!.open).toBe(true)
    expect(rows[0]!.querySelectorAll('.api-model-row')[1]!.textContent).toBe('secondRequests 1No tokens reportedNo cost reported')
    expect(new Set([...apis.querySelectorAll<HTMLElement>('[data-room]')].map(one=>one.dataset.room))).toEqual(new Set(['Requests 2\nRequests 1','Tokens 100 Estimated\nNo tokens reported\nTokens 12']))
    expect(rows[0]!.textContent).toContain('Estimated')
  })

  it('shows none without a program, and says so when nothing has come yet',async()=>{
    expect((await show([])).getAllByText('No quota reported')).toHaveLength(2)
    cleanup()
    const data=fixture();data.models=data.models.filter(({kind})=>kind!=='cli')
    vi.mocked(api.usage).mockResolvedValue(report())
    render(<UsageView data={data} refresh={vi.fn(async()=>{})} openModelSettings={vi.fn()}/>);await screen.findByText('Reported spend')
    expect(screen.queryByText('Limits of your subscriptions')).toBeNull()
  })

  it('names the limit and the reset in the list of requests, in the language of the app',async()=>{
    const resetsAt=at(HOUR), limited={...report(),calls:[call('1',{status:'limit',error:'Claude: Its weekly limit is used up. It resets on Dec 1, 1:00 PM.',limit:{window:'seven_day',resetsAt}})]}
    vi.mocked(api.usage).mockResolvedValue(limited)
    act(()=>initializeI18n().setPreference('ko'))
    render(<UsageView data={fixture()} refresh={vi.fn(async()=>{})} openModelSettings={vi.fn()}/>)
    expect(await screen.findByText(`주간 한도 도달 · ${formatMoment('ko',resetsAt)} 초기화`)).toBeTruthy()
    expect(errorText('Claude: Its weekly limit is used up.',{key:'{name}: {reason}',params:{name:'Claude',reason:limitText({window:'seven_day',resetsAt})}},'ja')).toBe(`Claude:週間の上限に達しました。${formatMoment('ja',resetsAt)}にリセットされます。`)
  })

  it('has one line under an answer that came from another model, now and when the chat is opened again',async()=>{
    const resetsAt=at(3*HOUR), line=`Claude: 5-hour limit reached · resets ${formatMoment('en',resetsAt)} · Codex answered instead`
    const routing={task:'chat' as const,reason:'First available in your list for chat.',skipped:[{model:'claude',reason:'…',limit:{window:'five_hour' as const,resetsAt}},{model:'grok',reason:'It is not available.'}]}
    const conversation={id:'c',title:'T',pinned:false,onDevice:false,createdAt:'',updatedAt:''}
    const daemon=mockHome(fixture().workspaceKey)
    daemon.ask.mockImplementation(async req=>daemon.accept(req,{conversation,reply:'Answer',modelUsed:'codex',contextSnippets:[],routing}))
    const home=()=><HomeView data={fixture()} refresh={vi.fn(async()=>{})} visible picked="" defaultModel="auto" selectModel={vi.fn()}/>
    const view=render(home())
    await waitFor(()=>expect((screen.getByRole('combobox',{name:'Chat model'}) as HTMLSelectElement).disabled).toBe(false))
    fireEvent.change(screen.getByRole('textbox',{name:'Message Solum'}),{target:{value:'Hello'}});fireEvent.click(screen.getByRole('button',{name:'Send message'}))
    expect(await screen.findByText(line)).toBeTruthy()
    view.unmount()
    daemon.set({conversation,turns:[{message:'Hello',reply:'Answer',modelUsed:'codex',onDevice:false,context:[],files:[],createdAt:'',routing:{...routing,skipped:[{model:'claude',reason:'…',limit:{}}]}}]})
    render(home())
    expect(await screen.findByText('Claude: Limit reached · reset time not known · Codex answered instead')).toBeTruthy()
    expect(screen.queryByText(line)).toBeNull()
  })
})

describe('compact usage and chat routing',()=>{
  it('shows last reported subscription quotas, opens Usage, and from there the model settings',async()=>{
    const data=fixture(), now=Date.now(), at=new Date(now-60_000).toISOString()
    data.limits=[{model:'claude',window:'five_hour',at,usedPct:25,reached:false,over:false,room:false},
      {model:'claude',window:'seven_day',at,usedPct:70,reached:false,over:false,room:false}]
    data.providerActivity=[{model:'codex',at}]
    vi.mocked(api.bootstrap).mockResolvedValue(data)
    render(<App/>);await screen.findByRole('heading',{name:'Home'})
    const indicator=screen.getByRole('button',{name:/Open usage dashboard/})
    expect(within(screen.getByRole('navigation')).queryByRole('button',{name:'Usage'})).toBeNull()
    expect(within(indicator).getByText('75% left')).toBeTruthy();expect(within(indicator).getByText('30% left')).toBeTruthy()
    expect(indicator.querySelectorAll('progress')).toHaveLength(2)
    expect(within(indicator).getByText('Codex')).toBeTruthy();expect(within(indicator).getByText('No quota reported')).toBeTruthy()
    expect(indicator.textContent).not.toContain('$');expect(indicator.textContent).not.toContain('80%')
    fireEvent.click(indicator);await screen.findByText('Reported spend')
    const main=screen.getByRole('main',{name:'Usage'})
    const pane=within(main).getByRole('region',{name:'Usage overview'})
    expect(pane.classList.contains('usage-page')).toBe(true)
    expect(pane.tabIndex).toBe(0)
    expect(pane.contains(screen.getByRole('radio',{name:'Usage'}))).toBe(false)
    expect(pane.contains(screen.getByRole('region',{name:'Recent requests'}))).toBe(true)
    const summary=within(pane).getAllByText('View as table')[0]
    expect(summary.closest('details')?.querySelector('.table-wrap')?.getAttribute('tabindex')).toBe('0')
    fireEvent.click(screen.getByRole('button',{name:/Open model routing settings/}))
    expect(screen.getByRole('tab',{name:'Models'}).getAttribute('aria-selected')).toBe('true')
  })

  it('scales the SVG chart labels and the budget gauge with the text size setting',async()=>{
    act(()=>initializeTheme().setTextSize('larger'))
    try{
      render(<UsageView data={fixture()} refresh={vi.fn(async()=>{})} openModelSettings={vi.fn()}/>)
      await screen.findAllByText('View as table')
      const ticks=await waitFor(()=>{
        const found=[...document.querySelectorAll('.evil-chart svg text')] as SVGTextElement[]
        expect(found.length).toBeGreaterThan(0)
        return found
      })
      for(const tick of ticks) expect(Number(tick.getAttribute('font-size'))).toBeGreaterThanOrEqual(10.5*1.3-0.01)
      const {container}=render(<BudgetGauge percent={80} label="Budget used"/>)
      expect(container.querySelector('.quota-radial text')!.getAttribute('font-size')).toBe(String(11*1.3))
      act(()=>initializeTheme().setTextSize('default'))
      const {container:atDefault}=render(<BudgetGauge percent={80} label="Budget used"/>)
      expect(atDefault.querySelector('.quota-radial text')!.getAttribute('font-size')).toBe('11')
    } finally { act(()=>initializeTheme().setTextSize('default')) }
  })

  it('does not fabricate quotas for installed programs; hides only details when switched off',async()=>{
    const data=fixture();data.budget={...budget,limitUsd:0,spentUsd:1.5,warning:false}
    vi.mocked(api.bootstrap).mockResolvedValue(data)
    const {unmount}=render(<App/>);await screen.findByRole('heading',{name:'Home'})
    const indicator=screen.getByRole('button',{name:/Open usage dashboard/})
    expect(within(indicator).getByText('No quota reported')).toBeTruthy()
    expect(indicator.textContent).not.toContain('$1.50');expect(indicator.textContent).not.toContain('Claude');expect(indicator.querySelectorAll('progress')).toHaveLength(0)
    unmount();data.settings.usage.showCompactIndicator=false
    render(<App/>);await screen.findByRole('heading',{name:'Home'})
    const plain=screen.getByRole('button',{name:'Usage Open usage dashboard'})
    expect(within(plain).queryByText('No quota reported')).toBeNull()
    expect(within(screen.getByRole('navigation')).queryByRole('button',{name:'Usage'})).toBeNull()
    fireEvent.click(plain);expect(await screen.findByRole('heading',{name:'Usage'})).toBeTruthy()
  })

  it('keeps weekly-only, reset, stale and unreported readings distinct without fabricating a percentage',()=>{
    const now=Date.now(), at=new Date(now-60_000).toISOString(), old=new Date(now-3_600_000).toISOString()
    const data=fixture();data.models.push({id:'grok',name:'Grok',kind:'cli',available:true,note:''})
    data.limits=[{model:'grok',window:'seven_day',at,usedPct:33,reached:false,over:false,room:false},
      {model:'claude',window:'seven_day',at:old,usedPct:15,reached:false,over:false,room:false},
      {model:'claude',window:'five_hour',at,usedPct:99,reached:false,over:false,room:false,resetsAt:new Date(now-1000).toISOString()},
      {model:'codex',at,reached:true,over:false,room:false}]
    const {container}=render(<CompactUsage data={data} current={false} open={vi.fn()}/>)
    const rows=[...container.querySelectorAll('.compact-quota-provider')]
    const grok=rows.find(row=>row.textContent?.startsWith('Grok'))!
    expect(grok.textContent).toContain('weekly67% left');expect(grok.textContent).not.toContain('5-hour')
    expect(grok.querySelectorAll('progress')).toHaveLength(1)
    expect(screen.getByText('Report is stale')).toBeTruthy();expect(screen.getByText('Started over since')).toBeTruthy();expect(screen.getByText('Limit reached')).toBeTruthy()
    expect(container.querySelectorAll('progress')).toHaveLength(1);expect(container.textContent).not.toContain('85% left');expect(container.textContent).not.toContain('0% left')
  })

  it('says in the footer when a limit starts over, only where the provider has said so',()=>{
    const now=Date.now(), at=new Date(now-60_000).toISOString(), soon=new Date(now+3_600_000).toISOString(), week=new Date(now+5*86_400_000).toISOString()
    const data=fixture();data.limits=[{model:'claude',window:'five_hour',at,usedPct:20,reached:false,over:false,room:false,resetsAt:soon},
      {model:'claude',window:'seven_day',at,usedPct:20,reached:true,over:false,room:false,resetsAt:week},
      {model:'codex',window:'seven_day',at,usedPct:20,reached:false,over:false,room:false}]
    const {container}=render(<CompactUsage data={data} current={false} open={vi.fn()}/>)
    expect([...container.querySelectorAll('.compact-quota-window')].map(row=>row.querySelector('.compact-quota-reset')?.textContent)).toEqual([
      undefined,`Resets ${formatMoment('en',soon)}.`,`Resets ${formatMoment('en',week)}.`])
  })

  it('refreshes real-provider quota data after startup and explicit refresh in the shared footer without claiming unsupported quota',async()=>{
    const now=new Date().toISOString(), data=fixture()
    data.models.push({id:'agy',name:'Gemini',kind:'cli',available:true,note:''})
    vi.mocked(api.bootstrap).mockResolvedValue(data)
    const get=vi.spyOn(api,'subscriptionQuotas').mockResolvedValue([
      {model:'codex',at:now,signedIn:true,supported:true,readings:[{model:'codex',window:'seven_day',at:now,usedPct:26,over:false,reached:false,room:false}]},
      {model:'claude',at:now,signedIn:true,supported:false,readings:[]},
      {model:'agy',at:now,signedIn:true,supported:true,readings:[{model:'agy',group:'Gemini Example',window:'five_hour',at:now,usedPct:50,over:false,reached:false,room:false}]},
    ])
    const {container}=render(<App/>)
    await screen.findByRole('heading',{name:'Home'})
    await waitFor(()=>expect(get).toHaveBeenCalledTimes(1))
    expect(get.mock.calls[0]?.[1]).toBe(true)
    await waitFor(()=>expect(container.querySelector('.compact-usage')?.textContent).toContain('74% left'))
    fireEvent.click(screen.getByRole('button',{name:/^Usage.*Open usage dashboard$/}))
    const refresh=await screen.findByRole('button',{name:'Refresh subscription quotas'})
    expect(get).toHaveBeenCalledTimes(1)
    fireEvent.click(refresh)
    await waitFor(()=>expect(container.querySelector('.compact-usage')?.textContent).toContain('74% left'))
    expect(container.querySelector('.compact-usage')?.textContent).toContain('Gemini Example')
    expect(container.querySelector('.compact-usage')?.textContent).toContain('No quota reported')
    await waitFor(()=>expect(get).toHaveBeenCalledTimes(2))
    expect(get.mock.calls[1]?.[1]).toBe(false)
  })

  it('keeps grouped footer names once, visually compact but accessible exact percentage',()=>{
    const data=fixture(),now=new Date().toISOString();data.models.push({id:'agy',name:'Gemini',kind:'cli',available:true,note:''})
    const group='Gemini extremely long distinct group name'
    const {container}=render(<CompactUsage data={data} current={false} open={vi.fn()} live={[{model:'agy',at:now,signedIn:true,supported:true,readings:[
      {model:'agy',group,window:'seven_day',at:now,usedPct:99.875,over:false,reached:false,room:false},
      {model:'agy',group,window:'five_hour',at:now,usedPct:0.125,over:false,reached:false,room:false}
    ]}]}/>)
    expect(screen.getAllByText(group)).toHaveLength(1);expect(screen.getByText('<1% left')).toBeTruthy();expect(screen.getByText('>99% left')).toBeTruthy()
    expect(screen.getByText('0.125% left').className).toBe('sr-only');expect(screen.getByText('99.875% left').className).toBe('sr-only')
    const bars=[...container.querySelectorAll('progress')];expect(bars.map(bar=>bar.value)).toEqual([99.875,0.125])
    expect(bars.every(bar=>bar.getAttribute('aria-hidden')==='true')).toBe(true)
  })

  it('bounds the compact preview by complete provider groups in the configured order',()=>{
    const data=fixture(), at=new Date().toISOString()
    data.models.push({id:'grok',name:'Grok',kind:'cli',available:true,note:''})
    data.settings.models.providerPriority=['grok','claude','codex']
    data.limits=['grok','claude','codex'].flatMap(model=>(['five_hour','seven_day','seven_day_sonnet'] as const).map(window=>({model,window,at,usedPct:20,reached:false,over:false,room:false})))
    const {container}=render(<CompactUsage data={data} current={false} open={vi.fn()}/>)
    expect([...container.querySelectorAll('.compact-quota-name')].map(el=>el.textContent)).toEqual(['Grok','Claude'])
    expect(container.querySelectorAll('progress')).toHaveLength(6);expect(screen.getByText('1 more in Usage')).toBeTruthy()
  })

  it('shows in the sidebar only what has room as a whole, and counts the rest',()=>{
    const data=fixture(), at=new Date().toISOString(), observers:(()=>void)[]=[]
    // Heights as a browser would give them: 34 for the heading, 18 for a name, 20 for each line of a limit and 15 for the count.
    let room=0
    const height=(element:Element):number=>element.matches('.compact-quota-name')?18:element.matches('.compact-quota-window')?20:[...element.children].reduce((sum,child)=>sum+height(child),0)
    vi.stubGlobal('ResizeObserver',class{constructor(look:()=>void){observers.push(look)} observe(){} disconnect(){}})
    vi.spyOn(HTMLElement.prototype,'clientHeight','get').mockImplementation(()=>34+room)
    vi.spyOn(HTMLElement.prototype,'offsetHeight','get').mockReturnValue(34)
    vi.spyOn(Element.prototype,'getClientRects').mockReturnValue([{}] as unknown as DOMRectList)
    vi.spyOn(Element.prototype,'getBoundingClientRect').mockImplementation(function(this:Element){return {height:height(this)} as DOMRect})
    data.models.push({id:'agy',name:'Antigravity CLI',kind:'cli',available:true,note:''})
    data.settings.models.providerPriority=['claude','agy']
    data.limits=[...(['five_hour','seven_day'] as const).map(window=>({model:'claude',window})),...['First','Second'].map(group=>({model:'agy',window:'seven_day' as const,group}))].map(limit=>({...limit,at,usedPct:20,reached:false,over:false,room:false}))
    const {container}=render(<footer className="sidebar-footer"><CompactUsage data={data} current={false} open={vi.fn()}/></footer>)
    const list=container.querySelector<HTMLElement>('.compact-quota-list')!
    list.style.lineHeight='15px'
    const seen=(height:number)=>{
      room=height; act(()=>observers.at(-1)!())
      return [...list.querySelectorAll('.compact-quota-name, .compact-quota-group-name, .compact-quota-more')].filter(part=>!part.closest('[data-left-out]')).map(part=>part.textContent)
    }
    expect(seen(116)).toEqual(['Claude','Antigravity CLI','First','Second'])
    expect(seen(115)).toEqual(['Claude','Antigravity CLI','First','1 more in Usage'])
    expect(seen(110)).toEqual(['Claude','1 more in Usage'])
    expect(seen(72)).toEqual(['2 more in Usage'])
    expect(seen(116)).toHaveLength(4)
  })

  it('expires displayed quotas conservatively at reset or local freshness boundary',()=>{
    const now=Date.now(), base:ModelLimit={model:'claude',window:'five_hour',at:new Date(now-1000).toISOString(),usedPct:40,reached:false,over:false,room:false}
    expect(compactQuotaState(base,now)).toEqual({kind:'remaining',percent:60})
    expect(compactQuotaState({...base,resetsAt:new Date(now).toISOString()},now)).toEqual({kind:'reset'})
    expect(compactQuotaState({...base,at:new Date(now-3600000).toISOString()},now)).toEqual({kind:'stale'})
    expect(compactQuotaState({...base,usedPct:undefined},now)).toEqual({kind:'unknown'})
    expect(compactQuotaState({...base,usedPct:NaN},now)).toEqual({kind:'unknown'})
    expect(compactQuotaState({...base,usedPct:undefined,reached:true},now)).toEqual({kind:'reached'})
    expect(compactQuotaState({...base,at:new Date(now+1000).toISOString()},now)).toEqual({kind:'stale'})
  })

  it('offers Auto once and says why it picked a model',async()=>{
    const select=vi.fn(), refresh=vi.fn(async()=>{})
    const daemon=mockHome(fixture().workspaceKey)
    daemon.ask.mockImplementation(async req=>daemon.accept(req,{reply:'Answer',modelUsed:'claude',contextSnippets:[],routing:{task:'chat',reason:'First available in your list for chat.',skipped:[]}}))
    render(<HomeView data={fixture()} refresh={refresh} visible picked="" defaultModel="auto" selectModel={select}/>)
    await waitFor(()=>expect((screen.getByRole('combobox',{name:'Chat model'}) as HTMLSelectElement).disabled).toBe(false))
    const picker=screen.getByRole('combobox',{name:'Chat model'}) as HTMLSelectElement
    expect([...picker.options].filter(option=>option.value==='auto')).toHaveLength(1)
    fireEvent.change(screen.getByRole('textbox',{name:'Message Solum'}),{target:{value:'Hello'}})
    fireEvent.click(screen.getByRole('button',{name:'Send message'}))
    expect(await screen.findByText('First available in your list for chat.')).toBeTruthy()
    expect(api.askHome).toHaveBeenCalledWith(expect.objectContaining({message:'Hello',attachmentIds:[],onDevice:false,expectedRevision:expect.any(Number)}))
    fireEvent.change(picker,{target:{value:'claude'}});await waitFor(()=>expect(daemon.read().draft.modelId).toBe('claude'));expect(select).toHaveBeenLastCalledWith('claude')
  })
})

it('opens the list of what was sent from Usage and from Settings', async () => {
  const sent = vi.spyOn(api, 'sent').mockResolvedValue({ entries: [], names: [] })
  render(<App/>); await screen.findByRole('heading', { name: 'Home' })
  fireEvent.click(screen.getAllByRole('button', { name: /^Settings/ })[0]!); fireEvent.click(screen.getByRole('tab', { name: 'Privacy & Security' })); fireEvent.click(screen.getByRole('button', { name: 'Open the list' }))
  expect(await screen.findByRole('heading', { name: 'What leaves your computer' })).toBeTruthy(); expect(screen.getByRole('region',{name:'What leaves your computer'}).classList.contains('usage-page')).toBe(true); expect(screen.queryByRole('dialog')).toBeNull(); expect(sent).toHaveBeenCalled()
  fireEvent.click(screen.getByRole('radio', { name: 'Usage' })); expect(await screen.findByRole('heading', { name: 'Usage overview' })).toBeTruthy()
  fireEvent.click(screen.getByRole('radio', { name: 'What leaves your computer' })); expect(await screen.findByText('Nothing here.')).toBeTruthy()
})
