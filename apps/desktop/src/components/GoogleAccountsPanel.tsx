import {useEffect,useId,useMemo,useRef,useState} from 'react'
import {GOOGLE_HOME_SERVICES,type GoogleHomeService} from '../../../../packages/core/src/connectors/homeLooks'
import type {GoogleAccountSignInDto} from '../api'
import {useI18n} from '../i18n'
import {useApi} from '../workspace'
import {useLedHere} from '../openedConnection'
import {maskedAccountLabel} from './GoogleStatusCard'
import {DrivePickedFilesCard} from './DrivePickedFilesCard'
import {HomeLookSwitch} from './HomeLook'
import {StatusPill} from './ui'
import {COPY as PERMISSIONS,GoogleAccountPermissions} from './GoogleAccountPermissions'

/** Account panel copy is scoped locally, like the other connection cards, in each language of the app and alongside shared catalog labels. */
const COPY={
  en:{workspace:'Google Workspace',packaged:'Open the packaged Solum app to manage Google accounts.',choose:'Choose an account',selection:'Google account',add:'Add account',client:'Google OAuth client ID',secret:'Google OAuth client secret (optional)',save:'Save Google OAuth client',setup:'Use the OAuth desktop-app client from Google. The secret stays on this device.',none:'No Google accounts configured.',failed:'Google accounts could not be loaded.',actionFailed:'The action was not confirmed. Refresh to check its current state.',verified:'Identity verified',unverified:'Identity not verified',service:'Google service',scope:'Read-only scopes for this service',request:'Request read access',disable:'Disable read access',consent:'Open Google consent screen',waiting:'Waiting for Google consent',consentNote:'Finish consent in Google to connect this exact account. Closing these instructions does not cancel consent.',close:'Close consent instructions',expiry:'Consent expired or was not completed.',disconnect:'Disconnect this account',disconnectNote:'This removes local tokens, selections and agent permissions for the selected account, and requests revocation at Google.',disconnected:'The selected account was disconnected.',localOnly:'Local access was removed; Google did not confirm revocation.',saved:'Google OAuth client saved.',connected:'Read access is connected for this account.',disabled:'Read access is off for this account.',unknown:'Needs attention',selectService:'Choose a service',readOnly:'Read-only services',readAvailable:'Read allowed'},
  ko:{workspace:'Google Workspace',packaged:'Google 계정을 관리하려면 패키징된 Solum 앱을 열어 주세요.',choose:'계정을 선택하세요',selection:'Google 계정',add:'계정 추가',client:'Google OAuth 클라이언트 ID',secret:'Google OAuth 클라이언트 비밀키(선택)',save:'Google OAuth 클라이언트 저장',setup:'Google의 데스크톱 OAuth 클라이언트를 사용하세요. 비밀키는 이 기기에만 저장됩니다.',none:'설정된 Google 계정이 없습니다.',failed:'Google 계정 목록을 불러오지 못했습니다.',actionFailed:'작업이 확인되지 않았습니다. 새로고침하여 현재 상태를 확인하세요.',verified:'계정 확인됨',unverified:'계정 확인 필요',service:'Google 서비스',scope:'이 서비스의 읽기 전용 권한',request:'읽기 권한 요청',disable:'읽기 권한 끄기',consent:'Google 동의 화면 열기',waiting:'Google 동의 대기 중',consentNote:'이 계정을 연결하려면 Google에서 동의하세요. 안내를 닫아도 동의가 취소되지는 않습니다.',close:'동의 안내 닫기',expiry:'동의가 만료되었거나 완료되지 않았습니다.',disconnect:'이 계정 연결 해제',disconnectNote:'선택한 계정의 로컬 토큰, 선택 파일 및 에이전트 권한을 제거하고 Google에 권한 취소를 요청합니다.',disconnected:'선택한 계정의 연결을 해제했습니다.',localOnly:'로컬 접근을 제거했지만 Google의 권한 취소는 확인하지 못했습니다.',saved:'Google OAuth 클라이언트를 저장했습니다.',connected:'이 계정의 읽기 접근이 연결되었습니다.',disabled:'이 계정의 읽기 접근을 껐습니다.',unknown:'확인 필요',selectService:'서비스를 선택하세요',readOnly:'읽기 전용 서비스',readAvailable:'읽기 허용'},
  ja:{workspace:'Google Workspace',packaged:'Google アカウントの管理にはパッケージ版の Solum を開いてください。',choose:'アカウントを選択',selection:'Google アカウント',add:'アカウントを追加',client:'Google OAuth クライアント ID',secret:'Google OAuth クライアントシークレット（任意）',save:'Google OAuth クライアントを保存',setup:'Google のデスクトップ OAuth クライアントを使用します。シークレットはこの端末に保存されます。',none:'設定済みの Google アカウントはありません。',failed:'Google アカウントを読み込めませんでした。',actionFailed:'操作の完了を確認できませんでした。更新して現在の状態を確認してください。',verified:'アカウント確認済み',unverified:'アカウント未確認',service:'Google サービス',scope:'このサービスの読み取り専用スコープ',request:'読み取り権限をリクエスト',disable:'読み取り権限を無効にする',consent:'Google の同意画面を開く',waiting:'Google の同意を待っています',consentNote:'このアカウントを接続するには Google で同意してください。案内を閉じても同意はキャンセルされません。',close:'同意の案内を閉じる',expiry:'同意が期限切れか、完了していません。',disconnect:'このアカウントの接続を解除',disconnectNote:'選択したアカウントのローカルトークン、選択ファイル、エージェント権限を削除し、Google に権限の取り消しを要求します。',disconnected:'選択したアカウントの接続を解除しました。',localOnly:'ローカルのアクセスを削除しましたが、Google の取り消しは確認できませんでした。',saved:'Google OAuth クライアントを保存しました。',connected:'このアカウントの読み取りアクセスが接続されました。',disabled:'このアカウントの読み取りアクセスを無効にしました。',unknown:'確認が必要',selectService:'サービスを選択',readOnly:'読み取り専用サービス',readAvailable:'読み取り可能'},
  'zh-Hans':{workspace:'Google Workspace',packaged:'请打开已打包的 Solum App 来管理 Google 账户。',choose:'选择账户',selection:'Google 账户',add:'添加账户',client:'Google OAuth 客户端 ID',secret:'Google OAuth 客户端密钥（可选）',save:'保存 Google OAuth 客户端',setup:'请使用 Google 的桌面应用 OAuth 客户端。密钥只留在这台设备上。',none:'尚未配置 Google 账户。',failed:'无法加载 Google 账户。',actionFailed:'操作未得到确认。请刷新以查看当前状态。',verified:'身份已验证',unverified:'身份未验证',service:'Google 服务',scope:'此服务的只读权限范围',request:'请求读取权限',disable:'关闭读取权限',consent:'打开 Google 同意页面',waiting:'正在等待 Google 同意',consentNote:'请在 Google 完成同意，以连接这个账户。关闭此说明不会取消同意。',close:'关闭同意说明',expiry:'同意已过期或未完成。',disconnect:'断开此账户的连接',disconnectNote:'这会移除所选账户的本地令牌、选择和智能体权限，并请求 Google 撤销授权。',disconnected:'所选账户已断开连接。',localOnly:'本地访问权限已移除；Google 未确认撤销。',saved:'Google OAuth 客户端已保存。',connected:'此账户的读取权限已连接。',disabled:'此账户的读取权限已关闭。',unknown:'需要处理',selectService:'选择服务',readOnly:'只读服务',readAvailable:'允许读取'},
  'zh-Hant':{workspace:'Google Workspace',packaged:'請打開已封裝的 Solum App 來管理 Google 帳號。',choose:'選擇帳號',selection:'Google 帳號',add:'新增帳號',client:'Google OAuth 用戶端 ID',secret:'Google OAuth 用戶端密鑰（選填）',save:'儲存 Google OAuth 用戶端',setup:'請使用 Google 的桌面應用程式 OAuth 用戶端。密鑰只會留在這部裝置上。',none:'尚未設定 Google 帳號。',failed:'無法載入 Google 帳號。',actionFailed:'操作未獲確認。請重新整理以查看目前狀態。',verified:'身分已驗證',unverified:'身分未驗證',service:'Google 服務',scope:'此服務的唯讀權限範圍',request:'要求讀取權限',disable:'關閉讀取權限',consent:'打開 Google 同意畫面',waiting:'正在等待 Google 同意',consentNote:'請在 Google 完成同意，以連接這個帳號。關閉這份說明不會取消同意。',close:'關閉同意說明',expiry:'同意已過期或未完成。',disconnect:'中斷此帳號的連線',disconnectNote:'這會移除所選帳號的本機權杖、選取項目和代理程式權限，並要求 Google 撤銷授權。',disconnected:'所選帳號已中斷連線。',localOnly:'本機存取權已移除；Google 未確認撤銷。',saved:'Google OAuth 用戶端已儲存。',connected:'此帳號的讀取權限已連線。',disabled:'此帳號的讀取權限已關閉。',unknown:'需要處理',selectService:'選擇服務',readOnly:'唯讀服務',readAvailable:'允許讀取'},
  es:{workspace:'Google Workspace',packaged:'Abre la app Solum empaquetada para gestionar las cuentas de Google.',choose:'Elige una cuenta',selection:'Cuenta de Google',add:'Añadir cuenta',client:'ID de cliente OAuth de Google',secret:'Secreto de cliente OAuth de Google (opcional)',save:'Guardar el cliente OAuth de Google',setup:'Usa el cliente OAuth de Google para apps de escritorio. El secreto se queda en este dispositivo.',none:'No hay cuentas de Google configuradas.',failed:'No se pudieron cargar las cuentas de Google.',actionFailed:'La acción no se confirmó. Actualiza para ver el estado actual.',verified:'Identidad verificada',unverified:'Identidad sin verificar',service:'Servicio de Google',scope:'Permisos de solo lectura de este servicio',request:'Solicitar acceso de lectura',disable:'Desactivar el acceso de lectura',consent:'Abrir la pantalla de consentimiento de Google',waiting:'Esperando el consentimiento de Google',consentNote:'Completa el consentimiento en Google para conectar esta cuenta exacta. Cerrar estas instrucciones no cancela el consentimiento.',close:'Cerrar las instrucciones',expiry:'El consentimiento venció o no se completó.',disconnect:'Desconectar esta cuenta',disconnectNote:'Esto quita los tokens locales, las selecciones y los permisos de agentes de la cuenta elegida, y solicita la revocación a Google.',disconnected:'La cuenta elegida se desconectó.',localOnly:'Se quitó el acceso local; Google no confirmó la revocación.',saved:'Se guardó el cliente OAuth de Google.',connected:'El acceso de lectura de esta cuenta está conectado.',disabled:'El acceso de lectura de esta cuenta está desactivado.',unknown:'Requiere atención',selectService:'Elige un servicio',readOnly:'Servicios de solo lectura',readAvailable:'Lectura permitida'},
  'pt-BR':{workspace:'Google Workspace',packaged:'Abra o app Solum empacotado para gerenciar contas do Google.',choose:'Escolha uma conta',selection:'Conta do Google',add:'Adicionar conta',client:'ID do cliente OAuth do Google',secret:'Segredo do cliente OAuth do Google (opcional)',save:'Salvar cliente OAuth do Google',setup:'Use o cliente OAuth do Google para apps de computador. O segredo fica neste dispositivo.',none:'Nenhuma conta do Google configurada.',failed:'Não foi possível carregar as contas do Google.',actionFailed:'A ação não foi confirmada. Atualize para ver o estado atual.',verified:'Identidade verificada',unverified:'Identidade não verificada',service:'Serviço do Google',scope:'Permissões somente leitura deste serviço',request:'Pedir acesso de leitura',disable:'Desativar acesso de leitura',consent:'Abrir a tela de consentimento do Google',waiting:'Esperando o consentimento do Google',consentNote:'Conclua o consentimento no Google para conectar exatamente esta conta. Fechar estas instruções não cancela o consentimento.',close:'Fechar as instruções',expiry:'O consentimento expirou ou não foi concluído.',disconnect:'Desconectar esta conta',disconnectNote:'Isto remove os tokens locais, as seleções e as permissões de agentes da conta escolhida e pede a revogação ao Google.',disconnected:'A conta escolhida foi desconectada.',localOnly:'O acesso local foi removido; o Google não confirmou a revogação.',saved:'Cliente OAuth do Google salvo.',connected:'O acesso de leitura desta conta está conectado.',disabled:'O acesso de leitura desta conta está desativado.',unknown:'Precisa de atenção',selectService:'Escolha um serviço',readOnly:'Serviços somente leitura',readAvailable:'Leitura permitida'},
  fr:{workspace:'Google Workspace',packaged:'Ouvrez l’app Solum installée pour gérer les comptes Google.',choose:'Choisir un compte',selection:'Compte Google',add:'Ajouter un compte',client:'ID client OAuth Google',secret:'Secret client OAuth Google (facultatif)',save:'Enregistrer le client OAuth Google',setup:'Utilisez le client OAuth de Google pour les apps de bureau. Le secret reste sur cet appareil.',none:'Aucun compte Google configuré.',failed:'Impossible de charger les comptes Google.',actionFailed:'L’action n’a pas été confirmée. Actualisez pour voir son état actuel.',verified:'Identité vérifiée',unverified:'Identité non vérifiée',service:'Service Google',scope:'Droits en lecture seule pour ce service',request:'Demander l’accès en lecture',disable:'Désactiver l’accès en lecture',consent:'Ouvrir l’écran de consentement Google',waiting:'En attente du consentement Google',consentNote:'Terminez le consentement chez Google pour connecter précisément ce compte. Fermer ces instructions n’annule pas le consentement.',close:'Fermer les instructions',expiry:'Le consentement a expiré ou n’a pas été terminé.',disconnect:'Déconnecter ce compte',disconnectNote:'Cela retire les jetons locaux, les sélections et les autorisations d’agents du compte choisi, et demande la révocation à Google.',disconnected:'Le compte choisi a été déconnecté.',localOnly:'L’accès local a été retiré, mais Google n’a pas confirmé la révocation.',saved:'Client OAuth Google enregistré.',connected:'L’accès en lecture est connecté pour ce compte.',disabled:'L’accès en lecture est désactivé pour ce compte.',unknown:'Demande votre attention',selectService:'Choisir un service',readOnly:'Services en lecture seule',readAvailable:'Lecture autorisée'},
  de:{workspace:'Google Workspace',packaged:'Öffne die installierte Solum-App, um Google-Konten zu verwalten.',choose:'Konto wählen',selection:'Google-Konto',add:'Konto hinzufügen',client:'Google-OAuth-Client-ID',secret:'Google-OAuth-Clientschlüssel (optional)',save:'Google-OAuth-Client speichern',setup:'Nimm den OAuth-Client für Desktop-Apps von Google. Der Clientschlüssel bleibt auf diesem Gerät.',none:'Keine Google-Konten eingerichtet.',failed:'Die Google-Konten konnten nicht geladen werden.',actionFailed:'Die Aktion wurde nicht bestätigt. Aktualisiere, um den aktuellen Stand zu sehen.',verified:'Identität bestätigt',unverified:'Identität nicht bestätigt',service:'Google-Dienst',scope:'Nur-Lese-Berechtigungen für diesen Dienst',request:'Lesezugriff anfragen',disable:'Lesezugriff ausschalten',consent:'Zustimmungsseite von Google öffnen',waiting:'Warten auf die Zustimmung bei Google',consentNote:'Schließ die Zustimmung bei Google ab, um genau dieses Konto zu verbinden. Wenn du diese Anleitung schließt, bricht das die Zustimmung nicht ab.',close:'Anleitung schließen',expiry:'Die Zustimmung ist abgelaufen oder wurde nicht abgeschlossen.',disconnect:'Dieses Konto trennen',disconnectNote:'Das entfernt lokale Tokens, Auswahlen und Berechtigungen von Agenten für das gewählte Konto und bittet Google um den Widerruf.',disconnected:'Das gewählte Konto wurde getrennt.',localOnly:'Der lokale Zugriff wurde entfernt; Google hat den Widerruf nicht bestätigt.',saved:'Google-OAuth-Client gespeichert.',connected:'Der Lesezugriff für dieses Konto ist verbunden.',disabled:'Der Lesezugriff für dieses Konto ist aus.',unknown:'Braucht Aufmerksamkeit',selectService:'Dienst wählen',readOnly:'Nur-Lese-Dienste',readAvailable:'Lesen erlaubt'},
  sv:{workspace:'Google Workspace',packaged:'Öppna den installerade Solum-appen för att hantera Google-konton.',choose:'Välj ett konto',selection:'Google-konto',add:'Lägg till konto',client:'Googles OAuth-klient-ID',secret:'Googles OAuth-klienthemlighet (valfritt)',save:'Spara Googles OAuth-klient',setup:'Använd OAuth-klienten för datorprogram från Google. Hemligheten stannar på den här enheten.',none:'Inga Google-konton är konfigurerade.',failed:'Google-kontona kunde inte läsas in.',actionFailed:'Åtgärden bekräftades inte. Uppdatera för att se hur det är nu.',verified:'Identiteten är bekräftad',unverified:'Identiteten är inte bekräftad',service:'Google-tjänst',scope:'Läsrättigheter för tjänsten',request:'Begär läsåtkomst',disable:'Stäng av läsåtkomst',consent:'Öppna Googles sida för godkännande',waiting:'Väntar på godkännande hos Google',consentNote:'Slutför godkännandet hos Google för att ansluta just det här kontot. Godkännandet avbryts inte om du stänger instruktionerna.',close:'Stäng instruktionerna för godkännande',expiry:'Godkännandet gick ut eller slutfördes inte.',disconnect:'Koppla från kontot',disconnectNote:'Lokala token, val och agenters behörigheter för det valda kontot tas bort, och Google ombeds återkalla åtkomsten.',disconnected:'Det valda kontot har kopplats från.',localOnly:'Den lokala åtkomsten togs bort. Google bekräftade inte återkallandet.',saved:'Googles OAuth-klient har sparats.',connected:'Läsåtkomsten är ansluten för det här kontot.',disabled:'Läsåtkomsten är av för det här kontot.',unknown:'Behöver ses över',selectService:'Välj en tjänst',readOnly:'Skrivskyddade tjänster',readAvailable:'Läsning tillåten'},
} as const
type CopyKey=keyof typeof COPY.en
const ACCOUNT=/^(?:legacy|acct_[a-f0-9]{32})$/
const SERVICES:Record<string,string>={gmail:'Gmail',calendar:'Google Calendar',drive:'Google Drive',docs:'Google Docs',sheets:'Google Sheets',slides:'Google Slides',tasks:'Google Tasks',contacts:'Google Contacts',meet:'Google Meet',forms:'Google Forms'}
const isHomeService=(id:string):id is GoogleHomeService=>(GOOGLE_HOME_SERVICES as readonly string[]).includes(id)
const STATES=new Set(['discovered','configured','authenticated','connected','error','needs_reauth','revoked'])
const allowedId=(value:unknown):value is string=>typeof value==='string'&&ACCOUNT.test(value)
const dict=(value:unknown):Record<string,unknown>=>value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:{}
const approvedScope=(value:unknown):value is string=>typeof value==='string'&&/^https:\/\/www\.googleapis\.com\/auth\/[a-zA-Z0-9._-]{1,180}$/.test(value)
const email=(value:unknown):string|undefined=>typeof value==='string'&&value.length<=254&&/^[^@\s\p{C}]{1,64}@[a-zA-Z0-9.-]{1,189}$/u.test(value)?value:undefined
export interface AccountServiceView {id:string; name:string; state:string; readEnabled:boolean; scopes:string[]; required:string[]; /** Whether Home may look there, for a service where it can. */home?:boolean}
export interface AccountRow {id:string;verified:boolean;state?:string;email?:string;configured:boolean;services:AccountServiceView[]}
/** The UI never renders raw provider error, secret, client identifier or unknown service. Duplicate account IDs fail closed. */
export function googleAccountRows(value:unknown):AccountRow[] {
  const list=dict(value).accounts
  if(!Array.isArray(list)||list.length>33)throw Error('Invalid account response')
  const ids=new Set<string>()
  return list.map(raw=>{
    const a=dict(raw),client=dict(a.client),account=dict(a.account)
    if(!allowedId(a.accountId)||ids.has(a.accountId)||typeof a.identityVerified!=='boolean'||typeof client.configured!=='boolean'||!Array.isArray(a.services))throw Error('Invalid account response')
    ids.add(a.accountId)
    const verified=a.identityVerified===true, state=typeof account.state==='string'&&STATES.has(account.state)?account.state:undefined
    const names=new Set<string>(),services:AccountServiceView[]=[]
    for(const raw of a.services){
      const s=dict(raw)
      if(typeof s.serviceId!=='string'||!Object.hasOwn(SERVICES,s.serviceId))continue
      if(names.has(s.serviceId))throw Error('Duplicate service')
      names.add(s.serviceId)
      if(!Array.isArray(s.available)||!s.available.includes('read')||typeof s.state!=='string'||!STATES.has(s.state)||typeof dict(s.enabled).read!=='boolean')continue
      const rawRequired=dict(s.capabilityScopes).read
      const required=Array.isArray(rawRequired)?rawRequired.map(dict).filter(scope=>scope.advanced!==true).map(scope=>scope.scope).filter(approvedScope):[]
      // A partially malformed scope list is not sufficient to request consent.
      const scopeValid=Array.isArray(rawRequired)&&rawRequired.filter(x=>dict(x).advanced!==true).length===required.length&&required.length>0
      services.push({id:s.serviceId,name:SERVICES[s.serviceId]!,state:s.state,readEnabled:verified&&dict(s.enabled).read===true,scopes:Array.isArray(s.scopes)?s.scopes.filter(approvedScope):[],required:scopeValid?[...new Set(required)]:[],...(isHomeService(s.serviceId)&&typeof s.home==='boolean'&&{home:s.home})})
    }
    return {id:a.accountId,verified,state,email:email(account.account),configured:client.configured,services}
  })
}
const identityLabel=(account:AccountRow,choose:string)=>`${maskedAccountLabel(account.email)||choose} · ${account.id==='legacy'?'legacy':account.id.slice(-6)}`
function validConsent(value:unknown):value is string {
  if(typeof value!=='string')return false
  try {const url=new URL(value);return url.origin==='https://accounts.google.com'&&!url.username&&!url.password&&url.pathname==='/o/oauth2/v2/auth'&&!url.hash}catch{return false}
}
const DRIVE_FILE='https://www.googleapis.com/auth/drive.file'
/** The files of Google Drive that this account may read here, and Google's own picker in the browser for more of them. */
function AccountDriveFiles({accountId,workspaceKey}:{accountId:string;workspaceKey:string}) {
  const api=useApi(),{t,locale}=useI18n()
  const client=useMemo(()=>({
    loadPicked:(signal?:AbortSignal)=>api.googleDriveFiles(accountId,signal),
    removePicked:(fileId:string,signal?:AbortSignal)=>api.forgetGoogleDriveFile(accountId,fileId,signal),
    pick:async(signal?:AbortSignal)=>{
      const started=await api.pickInGoogleDrive(accountId,signal)
      // Only Google's own page, for the picked files alone.
      if(started.accountId!==accountId||!validConsent(started.address)||new URL(started.address).searchParams.get('scope')!==DRIVE_FILE||!Number.isFinite(Date.parse(started.until)))throw Error('Invalid pick')
      signal?.throwIfAborted()
      if(!await api.openDesktopLink(started.address,locale))throw Error('Picker not opened')
      return {until:started.until}
    },
  }),[api,accountId,locale])
  return <DrivePickedFilesCard client={client} workspaceKey={workspaceKey+':'+accountId} heading={t('Picked files of Google Drive')}/>
}
const currentService=(account:AccountRow|undefined,id:string)=>account?.services.find(service=>service.id===id)
export const readAllowed=(service:AccountServiceView|undefined)=>!!service&&service.readEnabled&&['authenticated','connected'].includes(service.state)&&service.required.length>0&&service.required.every(scope=>service.scopes.includes(scope))
type Attempt={accountId:string;serviceId:string;address:string;until:string;scopes:string[];consentScopes:string[];opened:boolean}

export function GoogleAccountsPanel({workspaceKey,managed,inline=false,initialService}:{workspaceKey:string;managed:boolean;inline?:boolean;initialService?:string}) {
  const {locale}=useI18n(),copy=COPY[locale],panel=useId(),[open,setOpen]=useState(false),[first,setFirst]=useState<string>()
  // A notice about an account opens it here.
  const led=useLedHere(initialService?'':'google',undefined,account=>{setOpen(true);setFirst(account)})
  return <section className="space-y-3" ref={led} tabIndex={-1}>
    {!inline&&<button className="btn" type="button" aria-expanded={open} aria-controls={panel} onClick={()=>setOpen(value=>!value)}>{copy.workspace}</button>}
    {(inline||open)&&<div id={panel}>{managed?<GoogleAccountManager key={workspaceKey+(first??'')} workspaceKey={workspaceKey} first={first} initialService={initialService}/>:<p role="status" className="muted">{copy.packaged}</p>}</div>}
  </section>
}

function GoogleAccountManager({workspaceKey,first,initialService=''}:{workspaceKey:string;first?:string;initialService?:string}) {
  const api=useApi(),{t,locale}=useI18n(),copy=COPY[locale]
  const [rows,setRows]=useState<AccountRow[]>(),[selectedId,setSelectedId]=useState(''),[serviceId,setServiceId]=useState('')
  const [failed,setFailed]=useState(false),[busy,setBusy]=useState(false),[loading,setLoading]=useState(true),[notice,setNotice]=useState<CopyKey>(),[problem,setProblem]=useState(false)
  const [form,setForm]=useState<'new'|string>(),[clientId,setClientId]=useState(''),[secret,setSecret]=useState('')
  const [attempt,setAttempt]=useState<Attempt>(),[confirm,setConfirm]=useState(false),[permissions,setPermissions]=useState(false)
  const generation=useRef(0),readSeq=useRef(0),lock=useRef(false),active=useRef<AbortController|undefined>(undefined)
  const takeRows=(list:AccountRow[],preferred?:string)=>{
    setRows(list);setFailed(false)
    setSelectedId(previous=>list.some(row=>row.id===(preferred??previous))?(preferred??previous):'')
  }
  const reload=async(signal:AbortSignal,current:()=>boolean,preferred?:string)=>{
    const read=++readSeq.current
    try{const list=googleAccountRows(await api.googleAccounts(signal));if(!current()||signal.aborted||read!==readSeq.current)return;takeRows(list,preferred);return list}
    catch{if(current()&&!signal.aborted&&read===readSeq.current){setRows(undefined);setFailed(true);setConfirm(false)}}
  }
  useEffect(()=>{
    const gen=++generation.current,controller=new AbortController()
    setRows(undefined);setFailed(false);setLoading(true);setSelectedId('');setServiceId(initialService);setForm(undefined);setSecret('');setClientId('');setAttempt(undefined);setConfirm(false);setPermissions(false);setBusy(false);lock.current=false
    void reload(controller.signal,()=>generation.current===gen,first).finally(()=>{if(generation.current===gen)setLoading(false)})
    return()=>{++generation.current;controller.abort();active.current?.abort();lock.current=false}
  },[api,workspaceKey,first,initialService])
  const run=async(work:(current:()=>boolean,signal:AbortSignal)=>Promise<void>)=>{
    if(lock.current||loading)return
    lock.current=true;const gen=generation.current,current=()=>generation.current===gen,controller=new AbortController();active.current=controller
    setBusy(true);setProblem(false);setNotice(undefined)
    try{await work(current,controller.signal)}catch{if(current()&&!controller.signal.aborted){setProblem(true);await reload(controller.signal,current)}}finally{if(current()){lock.current=false;setBusy(false)}}
  }
  const selected=rows?.find(row=>row.id===selectedId)
  const service=currentService(selected,serviceId)
  const choose=(id:string)=>{if(busy||attempt)return;setSelectedId(id);setServiceId(initialService);setForm(undefined);setSecret('');setClientId('');setConfirm(false);setPermissions(false);setNotice(undefined);setProblem(false)}
  const refresh=()=>void run(async(current,signal)=>{setConfirm(false);await reload(signal,current)})
  const startForm=(target:'new'|string)=>{setForm(target);setClientId('');setSecret('');setNotice(undefined)}
  const save=()=>{
    if(!form||!clientId.trim()||busy)return
    const target=form,input=clientId.trim(),value=secret.trim();setSecret('')
    void run(async(current,signal)=>{
      const response=target==='new'?await api.createGoogleAccount(input,value||undefined,signal):await api.saveGoogleAccountClient(target,input,value||undefined,signal)
      if(!current())return
      if(!allowedId(response.account?.accountId)||(target!=='new'&&response.account.accountId!==target))throw Error('Account response mismatch')
      const next=response.account.accountId
      if(target==='new'&&(next==='legacy'||rows?.some(row=>row.id===next)))throw Error('Account response mismatch')
      const list=await reload(signal,current,next);if(!current())return;if(!list?.some(row=>row.id===next&&row.configured)){setProblem(true);return}
      setForm(undefined);setClientId('');setServiceId(initialService);setNotice('saved')
    })
  }
  const startConsent=()=>{
    if(!selected?.configured||!service||!service.required.length||busy||attempt)return
    const accountId=selected.id,serviceId=service.id
    void run(async(current,signal)=>{
      const response=await api.connectGoogleAccountRead(accountId,serviceId,signal)
      if(!current())return
      if(response.account?.accountId!==accountId)throw Error('Account response mismatch')
      const signIn:GoogleAccountSignInDto=response.signIn
      if(signIn?.address===undefined){const list=await reload(signal,current,accountId);if(!current())return;if(readAllowed(currentService(list?.find(row=>row.id===accountId),serviceId)))setNotice('connected');else setProblem(true);return}
      if(!validConsent(signIn.address)||typeof signIn.until!=='string'||!Number.isFinite(Date.parse(signIn.until))||Date.parse(signIn.until)<=Date.now()||!Array.isArray(signIn.scopes))throw Error('Invalid consent')
      const consentScopes=signIn.scopes.filter(scope=>approvedScope(scope)||scope==='openid'||scope==='email'||scope==='profile')
      if(consentScopes.length!==signIn.scopes.length||!service.required.every(scope=>consentScopes.includes(scope)))throw Error('Consent scope mismatch')
      setAttempt({accountId,serviceId,address:signIn.address,until:signIn.until,scopes:[...service.required],consentScopes:[...new Set(consentScopes)],opened:false})
    })
  }
  const openConsent=()=>{
    if(!attempt||attempt.opened||attempt.accountId!==selectedId||!validConsent(attempt.address)||Date.parse(attempt.until)<=Date.now()){if(attempt&&!attempt.opened){setAttempt(undefined);setNotice('expiry')}return}
    const snapshot=attempt
    void run(async(current)=>{if(!await api.openDesktopLink(snapshot.address,locale))throw Error('Consent not opened');if(current())setAttempt(old=>old===snapshot?{...snapshot,opened:true}:old)})
  }
  useEffect(()=>{
    if(!attempt?.opened)return
    const gen=generation.current,controller=new AbortController(),current=()=>generation.current===gen&&!controller.signal.aborted
    let timer:ReturnType<typeof setTimeout>
    const check=async()=>{
      if(!current())return
      const list=await reload(controller.signal,current,attempt.accountId)
      if(!current())return
      const account=list?.find(row=>row.id===attempt.accountId),service=currentService(account,attempt.serviceId)
      if(account?.verified&&readAllowed(service)&&attempt.scopes.every(scope=>service?.scopes.includes(scope))){setAttempt(undefined);setNotice('connected');return}
      if(Date.parse(attempt.until)<=Date.now()){setAttempt(undefined);setNotice('expiry');return}
      timer=setTimeout(()=>void check(),2500)
    }
    timer=setTimeout(()=>void check(),2500)
    return()=>{clearTimeout(timer);controller.abort()}
  },[api,workspaceKey,attempt])
  const disable=()=>{
    if(!selected||!service||!service.readEnabled||busy||attempt)return
    const a=selected.id,s=service.id
    void run(async(current,signal)=>{const result=await api.disableGoogleAccountRead(a,s,signal);if(!current())return;if(result.account?.accountId!==a)throw Error('Account response mismatch');const list=await reload(signal,current,a);if(!current())return;if(currentService(list?.find(row=>row.id===a),s)?.readEnabled===false)setNotice('disabled');else setProblem(true)})
  }
  const letHome=(on:boolean)=>{
    if(!selected||!service||!isHomeService(service.id)||busy||attempt)return
    const a=selected.id,s=service.id
    void run(async(current,signal)=>{const result=await api.letHomeLookInGoogle(a,s,on,signal);if(!current())return;if(result.account?.accountId!==a)throw Error('Account response mismatch');await reload(signal,current,a)})
  }
  const disconnect=()=>{
    if(!selected||!confirm||busy)return
    const a=selected.id;setConfirm(false);setAttempt(undefined);setForm(undefined);setSecret('')
    void run(async(current,signal)=>{const result=await api.disconnectGoogleAccount(a,signal);if(!current())return;if(result.account?.accountId!==a)throw Error('Account response mismatch');const list=await reload(signal,current,a);if(!current())return;const updated=list?.find(row=>row.id===a);if(updated&&!updated.verified)setNotice(result.revoked===true?'disconnected':'localOnly');else setProblem(true)})
  }
  const blocked=busy||loading||!!attempt
  return <div className="card space-y-3">
    <div className="flex flex-wrap gap-2 items-center"><h3 className="flex-1">{copy.workspace}</h3><button type="button" className="btn" disabled={loading||busy||!!attempt} onClick={refresh}>{t('Refresh')}</button><button type="button" className="btn" disabled={blocked||!rows} onClick={()=>startForm('new')}>{copy.add}</button></div>
    {loading&&<p role="status">{t('Loading…')}</p>}
    {failed&&<p role="alert">{copy.failed}</p>}
    {rows?.length===0&&<p className="muted">{copy.none}</p>}
    {rows&&rows.length>0&&<label className="block">{copy.selection}<select className="field" value={selectedId} disabled={blocked||!!form||confirm} onChange={event=>choose(event.target.value)}><option value="">{copy.choose}</option>{rows.map(row=><option key={row.id} value={row.id}>{identityLabel(row,copy.choose)}</option>)}</select></label>}
    {form&&<div className="space-y-2">
      <p className="muted">{copy.setup}</p>
      <label className="block">{copy.client}<input className="field" value={clientId} disabled={busy} onChange={event=>setClientId(event.target.value)} autoComplete="off" spellCheck={false}/></label>
      <label className="block">{copy.secret}<input className="field" type="password" value={secret} disabled={busy} onChange={event=>setSecret(event.target.value)} autoComplete="new-password"/></label>
      <div className="flex flex-wrap gap-2"><button className="btn primary" type="button" disabled={!clientId.trim()||busy||failed} onClick={save}>{copy.save}</button><button type="button" className="btn" disabled={busy} onClick={()=>{setForm(undefined);setClientId('');setSecret('')}}>{t('Cancel')}</button></div>
    </div>}
    {selected&&!form&&<>
      <div className="flex flex-wrap items-center gap-2"><p className="min-w-0 break-all">{selected.verified&&selected.email?selected.email:identityLabel(selected,copy.choose)}</p><StatusPill tone={selected.verified?'success':'neutral'}>{selected.verified?copy.verified:copy.unverified}</StatusPill></div>
      {!selected.configured?<button className="btn" type="button" disabled={blocked} onClick={()=>startForm(selected.id)}>{copy.save}</button>:<>
        <h4>{copy.readOnly}</h4>
        <label className="block">{copy.service}<select className="field" value={serviceId} disabled={blocked||confirm} onChange={event=>setServiceId(event.target.value)}><option value="">{copy.selectService}</option>{selected.services.map(s=><option key={s.id} value={s.id}>{s.name} ({readAllowed(s)?copy.readAvailable:s.state==='needs_reauth'||s.state==='error'?copy.unknown:t('Not connected')})</option>)}</select></label>
        {service&&<><p className="muted">{copy.scope}</p><ul className="text-sm break-all">{service.required.map(scope=><li key={scope}>{scope}</li>)}</ul><div className="flex flex-wrap gap-2"><button className="btn primary" type="button" disabled={blocked||confirm||!service.required.length} onClick={startConsent}>{copy.request}</button>{service.readEnabled&&<button type="button" className="btn" disabled={blocked||confirm} onClick={disable}>{copy.disable}</button>}</div></>}
        {service&&isHomeService(service.id)&&service.home!==undefined&&(readAllowed(service)||service.home)&&<HomeLookSwitch source={service.id} on={service.home} disabled={blocked||confirm} change={letHome}/>}
        {service?.id==='drive'&&readAllowed(service)&&selected.verified&&!attempt&&!confirm&&<AccountDriveFiles key={selected.id} accountId={selected.id} workspaceKey={workspaceKey}/>}
        {attempt&&<div className="space-y-2"><p>{copy.consentNote}</p><ul aria-label={copy.scope} className="text-sm break-all">{attempt.consentScopes.map(scope=><li key={scope}>{scope}</li>)}</ul><button className="btn primary" type="button" disabled={busy||attempt.opened} onClick={openConsent}>{copy.consent}</button>{attempt.opened&&<p role="status">{copy.waiting}</p>}<button type="button" className="btn" disabled={busy} onClick={()=>{setAttempt(undefined);void run(async(current,signal)=>{await reload(signal,current)})}}>{copy.close}</button></div>}
        {!confirm?<button className="btn" type="button" disabled={busy||!!attempt} onClick={()=>setConfirm(true)}>{copy.disconnect}</button>:<div className="settings-confirm space-y-2" role="group" aria-label={copy.disconnect}><p>{copy.disconnectNote}</p><button type="button" className="btn danger" disabled={busy} onClick={disconnect}>{t('Disconnect')}</button><button type="button" className="btn" disabled={busy} onClick={()=>setConfirm(false)}>{t('Cancel')}</button></div>}
      </>}
      {!attempt&&!confirm&&<><button className="btn" type="button" aria-expanded={permissions} disabled={busy} onClick={()=>setPermissions(value=>!value)}>{PERMISSIONS[locale].heading}</button>
        {permissions&&<GoogleAccountPermissions key={selected.id+':'+serviceId} account={selected} service={service} allowCreate={selected.verified&&readAllowed(service)} workspaceKey={workspaceKey}/>}
      </>}
    </>}
    {problem&&<p role="alert">{copy.actionFailed}</p>}
    {notice&&<p role="status">{copy[notice]}</p>}
  </div>
}
