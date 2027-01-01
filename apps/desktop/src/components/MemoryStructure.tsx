import {FileText,FolderOpen,GitBranch,Layers,Link2} from 'lucide-react'
import type {MemoryPage,MemoryPageList} from '../api'
import {useI18n} from '../i18n'
import {layers} from './memoryLayers'
import {ContextMenuArea,type ContextMenuItems} from '../contextMenu'

type PageInfo=MemoryPageList['pages'][number]
export type Layer=PageInfo['layer']
export const forestLayers=['xltm','ltm','mtm','stm','daily'] as const
export type ForestLayer=typeof forestLayers[number]
export const forestCodes={xltm:'XLTM',ltm:'LTM',mtm:'MTM',stm:'STM',daily:'Daily'} as const
interface Branch {name:string;path:string;count:number;children:Map<string,Branch>;pages:PageInfo[]}
function branch(name:string,path:string):Branch{return {name,path,count:0,children:new Map(),pages:[]}}
/** Structural data only: all relationships are actual listed path prefixes.
 * No semantic association is inferred from a layer or a folder name. */
export function memoryFolderTree(pages:readonly PageInfo[],visible:ReadonlySet<string>,forest=false) {
  const root=branch('','')
  const partsOf=(path:string)=>{
    const parts=path.split('/').filter(Boolean).slice(0,-1)
    if(forest&&parts.length&&/^(?:0[1-5][ -])?(?:xltm|ltm|mtm|stm|daily)$/i.test(parts[0]!))parts.shift()
    // Keep the actual suffix, but bound rendered nesting even for a custom adapter.
    return parts.length>12?[...parts.slice(0,11),parts.slice(11).join('/')]:parts
  }
  for(const page of pages){
    if(!visible.has(page.path))continue
    let current=root
    for(const part of partsOf(page.path)){
      const prior=current.children.get(part)??branch(part,current.path?current.path+'/'+part:part)
      current.children.set(part,prior);current=prior
    }
    current.pages.push(page)
  }
  // Count all matching listed pages without allocating hidden branches.
  for(const page of pages){
    let current=root;current.count++
    for(const part of partsOf(page.path)){
      const child=current.children.get(part);if(!child)break
      child.count++;current=child
    }
  }
  return root
}

export function ForestLayerMap({pages,selected,choose}:{pages:readonly PageInfo[];selected?:ForestLayer;choose:(layer?:ForestLayer)=>void}) {
  const {t}=useI18n()
  const counts=new Map<Layer,number>()
  for(const page of pages)counts.set(page.layer,(counts.get(page.layer)??0)+1)
  return <section className="memory-layer-map" aria-label={t('Forest layer hierarchy')}>
    <header className="flex items-center gap-2 flex-wrap justify-between"><h3 className="flex items-center gap-2"><Layers aria-hidden="true"/>{t('Forest layer hierarchy')}</h3><button type="button" className="btn" aria-pressed={selected===undefined} onClick={()=>choose(undefined)}>{t('All layers')}</button></header>
    <p className="muted">{t('Layer order and folder branches show how pages are stored, not inferred links between them.')}</p>
    <ol className="memory-layer-nodes">{forestLayers.map(layer=><li key={layer}>
      <button type="button" className="memory-layer-node" aria-pressed={selected===layer} aria-label={t('{layer}: {count} pages',{layer:layer==='daily'?t('Daily'):forestCodes[layer],count:counts.get(layer)??0})} onClick={()=>choose(selected===layer?undefined:layer)}>
        <span className="memory-layer-code">{layer==='daily'?t('Daily'):forestCodes[layer]}</span><span className="memory-layer-caption">{t(layer==='daily'?'Daily notes':layers[layer])}</span><strong className="memory-layer-count">{counts.get(layer)??0}</strong><span className="muted text-xs">{t('Pages')}</span>
      </button>
    </li>)}</ol>
  </section>
}

export function FolderBranches({tree,open,current,menu}:{tree:Branch;open:(path:string)=>void;current:(path:string)=>'page'|undefined;menu:(path:string)=>()=>ContextMenuItems}) {
  return <ul className="memory-folder-branches">
    {[...tree.children.values()].map(child=><li key={child.path}><details open className="memory-folder-branch"><summary><FolderOpen aria-hidden="true"/><span className="memory-folder-label" title={child.name}>{child.name}</span><span className="chip">{child.count}</span></summary><FolderBranches tree={child} open={open} current={current} menu={menu}/></details></li>)}
    {tree.pages.map(({path,title})=><ContextMenuArea as="li" key={path} items={menu(path)}><button type="button" className="memory-page-item" aria-current={current(path)} title={path} onClick={()=>open(path)}><FileText aria-hidden="true"/><span>{title}</span></button></ContextMenuArea>)}
  </ul>
}

/** Only the selected page's resolved links are visualized. Backlinks are shown
 * from the authoritative backlink receipt; no global graph guessed. */
export function PageLinkMap({page,open}:{page:MemoryPage;open:(path:string)=>void}) {
  const {t}=useI18n()
  const outgoing=[...new Map(page.links.flatMap(link=>link.path?[[link.path,link.label||link.target] as const]:[])).entries()]
  const incoming=[...new Map(page.backlinks.map(link=>[link.path,link.title] as const)).entries()]
  const unresolved=page.links.filter(link=>!link.path).length
  const count=outgoing.length
  return <section className="memory-link-map" aria-label={t('Page connections')}>
    <h3 className="flex items-center gap-2"><GitBranch aria-hidden="true"/>{t('Page connections')}</h3>
    <div className="memory-link-node memory-link-node-current"><strong>{page.title}</strong><span className="muted">{t('Current page')}</span></div>
    <div className="memory-link-branches">
      <div className="memory-link-branch"><span className="muted">{t('Links from this page')} <span className="chip">{count}</span></span>
        {outgoing.length?<ul>{outgoing.slice(0,12).map(([path,label])=><li key={path}><button type="button" className="memory-link-node" title={path} aria-label={t('Open linked page {page}',{page:label})} onClick={()=>open(path)}><Link2 aria-hidden="true"/><span>{label}</span></button></li>)}</ul>:<p className="muted">{t('No resolved links.')}</p>}
        {count>12&&<p className="muted">{t('Only the first {count} are shown.',{count:12})}</p>}
        {unresolved>0&&<p className="muted">{t('Unresolved links: {count}',{count:unresolved})}</p>}
      </div>
      <div className="memory-link-branch"><span className="muted">{t('Backlinks')} {page.listed&&<span className="chip">{page.backlinkCount}</span>}</span>
        {page.listed&&incoming.length>0?<ul>{incoming.slice(0,6).map(([path,title])=><li key={path}><button type="button" className="memory-link-node" title={path} aria-label={t('Open backlink page {page}',{page:title})} onClick={()=>open(path)}><Link2 aria-hidden="true"/><span>{title}</span></button></li>)}</ul>:<p className="muted">{t(page.listed?'No page links here yet.':'This memory does not list its pages, so backlinks are not available.')}</p>}
        {page.listed&&incoming.length>6&&<p className="muted">{t('See the backlink list for the connected pages.')}</p>}
      </div>
    </div>
    <p className="muted text-xs">{t('Page-level authors are not reported here. Dated timeline entries show the authors reported by this memory.')}</p>
  </section>
}
