import {useEffect,useRef,useState} from 'react'
import type {GoogleAccountGrantDto} from '../api'
import {useApi} from '../workspace'
import {formatMoment,useI18n} from '../i18n'
import {parseGrantsView,type ConnectionGrantRow} from './ConnectionGrantsCard'
import {StatusPill} from './ui'
import type {AccountRow,AccountServiceView} from './GoogleAccountsPanel'

/** Its own texts, in each language of the app. */
export const COPY={
 en:{heading:'Agent permissions',none:'No permissions for this account.',choose:'Choose an inbox agent',agent:'Agent',grant:'Grant read access',confirm:'Confirm read access',permission:'Permission duration',note:'The selected agent can read only the named Google service, on this account, until the permission expires.',unavailable:'Agent permissions could not be loaded.',agentsUnavailable:'The inbox agent list is unavailable.',confirmed:'The permission was verified.',uncertain:'The permission change is unconfirmed. Refresh before trying again.',enable:'Enable',disable:'Disable',revoke:'Revoke',confirmChange:'Confirm permission change',active:'Active',disabled:'Disabled',revoked:'Revoked',expired:'Expired',workspace_changed:'Another workspace',unknown:'Unknown',hour:'1 hour',day:'24 hours',week:'7 days'},
 ko:{heading:'에이전트 권한',none:'이 계정에 부여된 권한이 없습니다.',choose:'작업함 에이전트를 선택하세요',agent:'에이전트',grant:'읽기 권한 부여',confirm:'읽기 권한 확인',permission:'권한 유효 기간',note:'선택한 에이전트는 이 계정의 지정한 Google 서비스만 권한이 만료될 때까지 읽을 수 있습니다.',unavailable:'에이전트 권한을 불러오지 못했습니다.',agentsUnavailable:'작업함 에이전트 목록을 불러오지 못했습니다.',confirmed:'권한 변경을 확인했습니다.',uncertain:'권한 변경이 확인되지 않았습니다. 다시 시도하기 전에 새로고침하세요.',enable:'켜기',disable:'끄기',revoke:'철회',confirmChange:'권한 변경 확인',active:'활성',disabled:'비활성',revoked:'철회됨',expired:'만료됨',workspace_changed:'다른 작업 공간',unknown:'알 수 없음',hour:'1시간',day:'24시간',week:'7일'},
 ja:{heading:'エージェント権限',none:'このアカウントに付与された権限はありません。',choose:'受信箱のエージェントを選択',agent:'エージェント',grant:'読み取り権限を付与',confirm:'読み取り権限を確認',permission:'権限の有効期間',note:'選択したエージェントはこのアカウントの指定サービスのみ、有効期限まで読み取れます。',unavailable:'エージェント権限を読み込めませんでした。',agentsUnavailable:'受信箱のエージェントを読み込めませんでした。',confirmed:'権限の変更を確認しました。',uncertain:'権限の変更は確認できていません。更新してからもう一度試してください。',enable:'有効化',disable:'無効化',revoke:'取り消す',confirmChange:'権限の変更を確認',active:'有効',disabled:'無効',revoked:'取り消し済み',expired:'期限切れ',workspace_changed:'別のワークスペース',unknown:'不明',hour:'1 時間',day:'24 時間',week:'7 日間'},
 'zh-Hans':{heading:'智能体权限',none:'此账户没有任何权限。',choose:'选择收件箱智能体',agent:'智能体',grant:'授予读取权限',confirm:'确认读取权限',permission:'权限有效期',note:'在权限到期之前，所选智能体只能读取此账户上指定的 Google 服务。',unavailable:'无法加载智能体权限。',agentsUnavailable:'无法获取收件箱智能体列表。',confirmed:'权限更改已核实。',uncertain:'权限更改尚未确认。请先刷新再重试。',enable:'启用',disable:'停用',revoke:'撤销',confirmChange:'确认更改权限',active:'有效',disabled:'已停用',revoked:'已撤销',expired:'已过期',workspace_changed:'其他工作区',unknown:'未知',hour:'1 小时',day:'24 小时',week:'7 天'},
 'zh-Hant':{heading:'代理程式權限',none:'此帳號沒有任何權限。',choose:'選擇收件匣代理程式',agent:'代理程式',grant:'授予讀取權限',confirm:'確認讀取權限',permission:'權限有效期間',note:'在權限到期之前，所選代理程式只能讀取此帳號上指定的 Google 服務。',unavailable:'無法載入代理程式權限。',agentsUnavailable:'無法取得收件匣代理程式清單。',confirmed:'權限變更已確認。',uncertain:'權限變更尚未確認。請先重新整理再試一次。',enable:'啟用',disable:'停用',revoke:'撤銷',confirmChange:'確認變更權限',active:'有效',disabled:'已停用',revoked:'已撤銷',expired:'已過期',workspace_changed:'其他工作區',unknown:'未知',hour:'1 小時',day:'24 小時',week:'7 天'},
 es:{heading:'Permisos de agentes',none:'Esta cuenta no tiene permisos.',choose:'Elige un agente de la bandeja',agent:'Agente',grant:'Dar acceso de lectura',confirm:'Confirmar el acceso de lectura',permission:'Duración del permiso',note:'El agente elegido solo puede leer el servicio de Google indicado, en esta cuenta, hasta que venza el permiso.',unavailable:'No se pudieron cargar los permisos de agentes.',agentsUnavailable:'La lista de agentes de la bandeja no está disponible.',confirmed:'Se comprobó el permiso.',uncertain:'El cambio del permiso no está confirmado. Actualiza antes de volver a intentarlo.',enable:'Activar',disable:'Desactivar',revoke:'Revocar',confirmChange:'Confirmar el cambio del permiso',active:'Activo',disabled:'Desactivado',revoked:'Revocado',expired:'Vencido',workspace_changed:'Otro espacio de trabajo',unknown:'Desconocido',hour:'1 hora',day:'24 horas',week:'7 días'},
 'pt-BR':{heading:'Permissões de agentes',none:'Esta conta não tem permissões.',choose:'Escolha um agente da Caixa de entrada',agent:'Agente',grant:'Dar acesso de leitura',confirm:'Confirmar acesso de leitura',permission:'Duração da permissão',note:'O agente escolhido só pode ler o serviço do Google indicado, nesta conta, até a permissão expirar.',unavailable:'Não foi possível carregar as permissões de agentes.',agentsUnavailable:'A lista de agentes da Caixa de entrada não está disponível.',confirmed:'A permissão foi verificada.',uncertain:'A mudança da permissão não foi confirmada. Atualize antes de tentar de novo.',enable:'Ativar',disable:'Desativar',revoke:'Revogar',confirmChange:'Confirmar a mudança da permissão',active:'Ativa',disabled:'Desativada',revoked:'Revogada',expired:'Expirada',workspace_changed:'Outro espaço de trabalho',unknown:'Desconhecido',hour:'1 hora',day:'24 horas',week:'7 dias'},
 fr:{heading:'Autorisations des agents',none:'Aucune autorisation pour ce compte.',choose:'Choisir un agent de la boîte de réception',agent:'Agent',grant:'Autoriser la lecture',confirm:'Confirmer l’accès en lecture',permission:'Durée de l’autorisation',note:'L’agent choisi peut lire uniquement le service Google indiqué, sur ce compte, jusqu’à l’expiration de l’autorisation.',unavailable:'Impossible de charger les autorisations des agents.',agentsUnavailable:'La liste des agents de la boîte de réception n’est pas disponible.',confirmed:'L’autorisation a été vérifiée.',uncertain:'Le changement d’autorisation n’est pas confirmé. Actualisez avant de réessayer.',enable:'Activer',disable:'Désactiver',revoke:'Révoquer',confirmChange:'Confirmer le changement d’autorisation',active:'Active',disabled:'Désactivée',revoked:'Révoquée',expired:'Expirée',workspace_changed:'Autre espace de travail',unknown:'Inconnu',hour:'1 heure',day:'24 heures',week:'7 jours'},
 de:{heading:'Berechtigungen für Agenten',none:'Keine Berechtigungen für dieses Konto.',choose:'Agent aus dem Eingang wählen',agent:'Agent',grant:'Lesezugriff geben',confirm:'Lesezugriff bestätigen',permission:'Dauer der Berechtigung',note:'Der gewählte Agent kann nur den genannten Google-Dienst in diesem Konto lesen, bis die Berechtigung abläuft.',unavailable:'Die Berechtigungen für Agenten konnten nicht geladen werden.',agentsUnavailable:'Die Liste der Agenten im Eingang ist nicht verfügbar.',confirmed:'Die Berechtigung wurde geprüft.',uncertain:'Die Änderung der Berechtigung ist nicht bestätigt. Aktualisiere, bevor du es noch einmal versuchst.',enable:'Einschalten',disable:'Ausschalten',revoke:'Widerrufen',confirmChange:'Änderung der Berechtigung bestätigen',active:'Aktiv',disabled:'Ausgeschaltet',revoked:'Widerrufen',expired:'Abgelaufen',workspace_changed:'Anderer Arbeitsbereich',unknown:'Unbekannt',hour:'1 Stunde',day:'24 Stunden',week:'7 Tage'},
 sv:{heading:'Agenters behörigheter',none:'Kontot har inga behörigheter.',choose:'Välj en agent i inkorgen',agent:'Agent',grant:'Ge läsåtkomst',confirm:'Bekräfta läsåtkomsten',permission:'Behörighetens giltighetstid',note:'Den valda agenten kan bara läsa den angivna Google-tjänsten, i det här kontot, tills behörigheten går ut.',unavailable:'Agenters behörigheter kunde inte läsas in.',agentsUnavailable:'Listan över agenter i inkorgen är inte tillgänglig.',confirmed:'Behörigheten har kontrollerats.',uncertain:'Ändringen av behörigheten är inte bekräftad. Uppdatera innan du försöker igen.',enable:'Slå på',disable:'Stäng av',revoke:'Återkalla',confirmChange:'Bekräfta ändringen av behörigheten',active:'Aktiv',disabled:'Avstängd',revoked:'Återkallad',expired:'Har gått ut',workspace_changed:'En annan arbetsyta',unknown:'Okänt',hour:'1 timme',day:'24 timmar',week:'7 dagar'},
} as const
const hours=[3600000,86400000,604800000] as const
const object=(value:unknown):Record<string,unknown>=>value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:{}
const agentName=(value:unknown)=>typeof value==='string'&&value.length<=100&&!/[\p{C}]/u.test(value)?value:undefined
const idValid=(value:unknown):value is string=>typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
type Agent={id:string;name:string}
type ScopedGrantRow=ConnectionGrantRow&{serviceId:string;scopes:string[]}
type Operation={kind:'grant';agent:Agent;serviceId:string;scopes:string[];ttlMs:number}|{kind:'change';id:string;action:'disable'|'enable'|'revoke';agentId:string;serviceId:string;agentName?:string;serviceName?:string}
function scopedGrants(value:unknown,accountId:string):ScopedGrantRow[]{
  const answer=object(value)
  if(!Array.isArray(answer.grants)||answer.grants.some(raw=>{
    const row=object(raw)
    return row.accountId!==accountId||row.connectorId!=='google'||!idValid(row.id)||!idValid(row.agentId)
      ||typeof row.serviceId!=='string'||!/^[a-z][a-z0-9-]{0,60}$/.test(row.serviceId)
      ||!Array.isArray(row.scopes)||row.scopes.some(scope=>typeof scope!=='string'||!/^https:\/\/www\.googleapis\.com\/auth\/[a-zA-Z0-9._-]{1,180}$/.test(scope))
      ||!Array.isArray(row.capabilities)||row.capabilities.length!==1||row.capabilities[0]!=='read'
      ||row.revoked!==(row.status==='revoked')||row.active!==(row.status==='active')||row.expired!==(row.status==='expired')
      ||typeof row.enabled!=='boolean'||(row.status==='active'&&row.enabled!==true)||(['disabled','revoked'].includes(String(row.status))&&row.enabled!==false)
  }))throw Error('Unscoped grant response')
  const state=parseGrantsView(answer)
  if(!state.rows||state.duplicates||state.skipped||state.rows.some(row=>row.ambiguous||row.status==='unknown'))throw Error('Unverified grant response')
  const grants=answer.grants as GoogleAccountGrantDto[]
  return state.rows.map(row=>{const raw=grants.find(entry=>entry.id===row.id)!;return {...row,serviceId:raw.serviceId,scopes:[...raw.scopes]}})
}
const roster=(value:unknown):Agent[]=>{
  const list=object(value).agents
  if(!Array.isArray(list))throw Error('Invalid roster')
  const agents:Agent[]=[],ids=new Set<string>()
  for(const raw of list){const row=object(raw),name=agentName(row.name);if(!idValid(row.id)||!name)continue;if(ids.has(row.id))throw Error('Duplicate agent');ids.add(row.id);if(row.token==='active')agents.push({id:row.id,name})}
  return agents
}

/** Owner's permissions, tied to one exact Google account. No tool grants permissions or dispatches an agent here. */
export function GoogleAccountPermissions({account,service,allowCreate,workspaceKey}:{account:AccountRow;service?:AccountServiceView;allowCreate:boolean;workspaceKey:string}){
  const api=useApi(),{t,locale}=useI18n(),copy=COPY[locale],accountId=account.id
  const [rows,setRows]=useState<ScopedGrantRow[]>(),[agents,setAgents]=useState<Agent[]>(),[agentId,setAgentId]=useState(''),[ttl,setTtl]=useState<number>(86400000)
  const [failed,setFailed]=useState(false),[agentsFailed,setAgentsFailed]=useState(false),[busy,setBusy]=useState(true),[confirmation,setConfirmation]=useState<Operation>(),[notice,setNotice]=useState<'confirmed'|'uncertain'>()
  const generation=useRef(0),lock=useRef(false),active=useRef<AbortController|undefined>(undefined)
  const refresh=async(signal:AbortSignal,current:()=>boolean)=>{
    setConfirmation(undefined)
    try{
      const grants=await api.googleAccountGrants(accountId,signal)
      if(!current()||signal.aborted)return
      setRows(scopedGrants(grants,accountId));setFailed(false)
    }catch{
      if(current()&&!signal.aborted){setRows(undefined);setFailed(true);setAgents(undefined);setAgentId('')}
      return
    }
    // Do not look at the roster at all if the selected account's permission list was denied, or creation is unavailable.
    if(!allowCreate){setAgents(undefined);setAgentId('');setAgentsFailed(false);return}
    try{
      const known=roster(await api.inbox())
      if(!current()||signal.aborted)return
      setAgents(known);setAgentsFailed(false);setAgentId(old=>known.some(agent=>agent.id===old)?old:'')
    }catch{if(current()&&!signal.aborted){setAgents(undefined);setAgentsFailed(true);setAgentId('')}}
  }
  useEffect(()=>{
    const gen=++generation.current,controller=new AbortController(),current=()=>generation.current===gen
    setRows(undefined);setAgents(undefined);setConfirmation(undefined);setNotice(undefined);setBusy(true);lock.current=true
    void refresh(controller.signal,current).finally(()=>{if(current()){setBusy(false);lock.current=false}})
    return()=>{++generation.current;controller.abort();active.current?.abort();lock.current=false}
  },[api,accountId,workspaceKey,allowCreate])
  const run=async(work:(signal:AbortSignal,current:()=>boolean)=>Promise<void>)=>{
    if(lock.current)return;lock.current=true;setBusy(true);setNotice(undefined)
    const gen=generation.current,controller=new AbortController(),current=()=>generation.current===gen
    active.current=controller
    try{await work(controller.signal,current)}catch{if(current()&&!controller.signal.aborted){setNotice('uncertain');await refresh(controller.signal,current)}}finally{if(current()){lock.current=false;setBusy(false)}}
  }
  const fresh=()=>void run(async(signal,current)=>refresh(signal,current))
  const prepare=()=>{
    const agent=agents?.find(item=>item.id===agentId)
    if(!agent||!allowCreate||!service?.required.length||busy||!rows||!hours.some(value=>value===ttl))return
    setConfirmation({kind:'grant',agent,serviceId:service.id,scopes:[...service.required],ttlMs:ttl})
  }
  const apply=()=>{
    const op=confirmation;if(!op||busy||!rows)return
    setConfirmation(undefined)
    void run(async(signal,current)=>{
      if(op.kind==='grant'){
        if(!allowCreate||service?.id!==op.serviceId||!agents?.some(agent=>agent.id===op.agent.id))throw Error('Stale confirmation')
        const result=await api.grantGoogleAccountRead(accountId,{agentId:op.agent.id,serviceId:op.serviceId,scopes:op.scopes,ttlMs:op.ttlMs},signal)
        if(!current())return
        const list=scopedGrants(result,accountId),grant=result.grant as GoogleAccountGrantDto
        const row=list.find(row=>row.id===grant?.id&&row.agentId===op.agent.id&&row.serviceId===op.serviceId&&row.status==='active'&&op.scopes.length===row.scopes.length&&op.scopes.every(scope=>row.scopes.includes(scope)))
        if(grant?.accountId!==accountId||grant.serviceId!==op.serviceId||grant.connectorId!=='google'||!row||!op.scopes.every(scope=>grant.scopes?.includes(scope)))throw Error('Grant not confirmed')
        setRows(list);setNotice('confirmed')
      }else{
        const result=await api.changeGoogleAccountGrant(accountId,op.id,op.action,signal);if(!current())return
        const list=scopedGrants(result,accountId),wanted=op.action==='enable'?'active':op.action==='disable'?'disabled':'revoked'
        if(result.changed!==true||!list.some(row=>row.id===op.id&&row.agentId===op.agentId&&row.serviceId===op.serviceId&&row.status===wanted))throw Error('Change not confirmed')
        setRows(list);setNotice('confirmed')
      }
    })
  }
  return <section className="space-y-3 border-t pt-3" aria-label={copy.heading}>
    <div className="flex flex-wrap gap-2 items-center"><h4 className="flex-1">{copy.heading}</h4><button type="button" className="btn" onClick={fresh} disabled={busy}>{t('Refresh')}</button></div>
    {busy&&!rows&&<p role="status">{t('Loading…')}</p>}{failed&&<p role="alert">{copy.unavailable}</p>}
    {rows?.length===0&&<p className="muted">{copy.none}</p>}
    {rows?.map(row=><article key={row.key} className="space-y-1 border-b pb-2">
      <div className="flex flex-wrap gap-2 items-center"><strong className="min-w-0 break-all">{row.agentName||row.agentId} · {row.serviceName||copy.unknown}</strong><StatusPill tone={row.status==='active'?'success':'neutral'}>{copy[row.status]}</StatusPill></div>
      <p className="muted break-all">{row.agentId}{row.expiresAt?(' · '+formatMoment(locale,row.expiresAt)):''}</p>
      {row.scopesInWords?.length?<p className="muted break-words">{row.scopesInWords.join(' · ')}</p>:null}
      {!row.revoked&&<div className="flex flex-wrap gap-2">{row.status==='active'&&<button type="button" className="btn" disabled={busy||!!confirmation} onClick={()=>setConfirmation({kind:'change',id:row.id,action:'disable',agentId:row.agentId,serviceId:row.serviceId,agentName:row.agentName,serviceName:row.serviceName})}>{copy.disable}</button>}{row.status==='disabled'&&<button type="button" className="btn" disabled={busy||!!confirmation} onClick={()=>setConfirmation({kind:'change',id:row.id,action:'enable',agentId:row.agentId,serviceId:row.serviceId,agentName:row.agentName,serviceName:row.serviceName})}>{copy.enable}</button>}<button type="button" className="btn" disabled={busy||!!confirmation} onClick={()=>setConfirmation({kind:'change',id:row.id,action:'revoke',agentId:row.agentId,serviceId:row.serviceId,agentName:row.agentName,serviceName:row.serviceName})}>{copy.revoke}</button></div>}
    </article>)}
    {allowCreate&&service&&<div className="space-y-2">
      <p className="muted">{copy.note}</p>
      {agentsFailed&&<p role="alert">{copy.agentsUnavailable}</p>}
      <label className="block">{copy.agent}<select className="field" value={agentId} disabled={busy||!!confirmation||!agents} onChange={event=>setAgentId(event.target.value)}><option value="">{copy.choose}</option>{agents?.map(agent=><option key={agent.id} value={agent.id}>{agent.name} · {agent.id.slice(-6)}</option>)}</select></label>
      <label className="block">{copy.permission}<select className="field" value={ttl} disabled={busy||!!confirmation} onChange={event=>setTtl(Number(event.target.value))}>{hours.map((value,index)=><option key={value} value={value}>{[copy.hour,copy.day,copy.week][index]}</option>)}</select></label>
      <button type="button" className="btn primary" disabled={busy||!!confirmation||!agentId||!rows} onClick={prepare}>{copy.grant}</button>
    </div>}
    {confirmation&&<div className="settings-confirm space-y-2" role="group" aria-label={copy.confirmChange}>
      <p className="break-all">{confirmation.kind==='grant'?`${confirmation.agent.name} · ${confirmation.agent.id} · ${service?.name}`:`${confirmation.agentName||confirmation.agentId} · ${confirmation.agentId} · ${confirmation.serviceName||copy.unknown}`}</p>
      {confirmation.kind==='grant'&&<><ul className="text-sm break-all">{confirmation.scopes.map(scope=><li key={scope}>{scope}</li>)}</ul><p>{copy.permission}: {confirmation.ttlMs===hours[0]?copy.hour:confirmation.ttlMs===hours[1]?copy.day:copy.week}</p></>}
      <button type="button" className={confirmation.kind==='change'&&confirmation.action==='revoke'?'btn danger':'btn primary'} disabled={busy} onClick={apply}>{confirmation.kind==='grant'?copy.confirm:`${copy.confirmChange}: ${copy[confirmation.action]}`}</button><button type="button" className="btn" disabled={busy} onClick={()=>setConfirmation(undefined)}>{t('Cancel')}</button>
    </div>}
    {notice&&<p role={notice==='uncertain'?'alert':'status'}>{copy[notice]}</p>}
  </section>
}
