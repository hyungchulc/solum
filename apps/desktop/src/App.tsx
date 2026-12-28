import { useCallback, useEffect, useRef, useState } from 'react'
import { CalendarClock, Database, House, LoaderCircle, Plug, RefreshCw, Settings2, ShieldCheck, Trees } from 'lucide-react'
import { api, endpoint, type Bootstrap } from './api'
import { Mark, errorMessage } from './components/ui'
import { HomeView } from './components/HomeView'
import { OneDbView } from './components/OneDbView'
import { MemoryView } from './components/MemoryView'
import { SchedulerView } from './components/SchedulerView'
import { ConnectionsView } from './components/ConnectionsView'
import { SecurityView } from './components/SecurityView'
import { OnboardingModal } from './components/OnboardingModal'

const navigation = [
  ['Home', House], ['One DB', Database], ['Memory', Trees],
  ['Scheduler', CalendarClock], ['Connections', Plug], ['Security', ShieldCheck],
] as const
const views = { 'One DB': OneDbView, Memory: MemoryView, Scheduler: SchedulerView, Connections: ConnectionsView, Security: SecurityView }
type Page = typeof navigation[number][0]

export default function App() {
  const [page,setPage] = useState<Page>('Home')
  const [setup,setSetup] = useState(false)
  const [data,setData] = useState<Bootstrap>()
  const [error,setError] = useState('')
  const [preferred,setPreferred] = useState(()=>localStorage.getItem('solum.model') ?? '')
  const latest = useRef(0)

  const refresh = useCallback(async () => {
    const request = ++latest.current
    setError('')
    try {
      const state = await api.bootstrap()
      if (request === latest.current) setData(state)
    } catch (e) {
      if (request === latest.current) setError(errorMessage(e))
    }
  },[])
  useEffect(()=>{ void refresh() },[refresh])

  if (!data) return <main className="h-dvh grid place-content-center justify-items-center gap-4 p-6 text-center">
    <Mark width={32}/>
    {error ? <>
      <h1>Couldn’t load your workspace</h1>
      <p>Check that solumd is running at {endpoint}.</p>
      <p role="alert">{error}</p>
      <button className="btn" onClick={refresh}><RefreshCw/>Retry</button>
    </> : <p role="status" className="muted flex items-center gap-2"><LoaderCircle className="animate-spin"/>Loading workspace…</p>}
  </main>

  const modelId = data.models.find(m=>m.available && m.id===preferred)?.id ?? data.models.find(m=>m.available)?.id ?? ''
  function selectModel(id:string) {
    setPreferred(id)
    localStorage.setItem('solum.model',id)
  }
  const View = page==='Home' ? null : views[page]
  const props = {data,refresh}
  return <div className="flex h-dvh overflow-hidden">
    <aside className="sidebar">
      <div className="brand"><Mark width={19}/>Solum</div>
      <nav aria-label="Workspace" className="space-y-1">
        {navigation.map(([label,Icon])=><button key={label} aria-current={page===label?'page':undefined}
          onClick={()=>{ setPage(label); void refresh() }}><Icon/><span>{label}</span></button>)}
      </nav>
      <button className="mt-auto" onClick={()=>setSetup(true)}><Settings2/><span>Setup Wizard</span></button>
    </aside>
    <main className="flex min-w-0 flex-1 flex-col">
      {error && <div className="flex gap-3 items-center px-6 py-2 bg-rose-50" role="alert">
        Couldn’t refresh workspace. {error}<button className="btn ml-auto" onClick={refresh}>Retry</button>
      </div>}
      <HomeView {...props} visible={page==='Home'} modelId={modelId} selectModel={selectModel}/>
      {View && <View {...props}/>}
    </main>
    {setup && <OnboardingModal {...props} modelId={modelId} selectModel={selectModel} close={()=>setSetup(false)}/>}
  </div>
}
