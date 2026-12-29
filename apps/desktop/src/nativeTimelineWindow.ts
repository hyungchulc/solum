import { usesManagedDaemon } from './daemonConnection'
export const isNativeTimelineWindow=()=>usesManagedDaemon() && new URLSearchParams(location.search).get('timeline')==='window'
export const nativeTimelineWindow={
  open:async()=>{const {invoke}=await import('@tauri-apps/api/core');await invoke('open_timeline_overlay')},
  expandHome:async(workspaceKey:string)=>{const {invoke}=await import('@tauri-apps/api/core');await invoke('expand_timeline_home',{workspaceKey})},
  finishClose:async(ticket:number,flushed:boolean)=>{const {invoke}=await import('@tauri-apps/api/core');await invoke('finish_timeline_close',{ticket,flushed})},
  ready:async(theme:'light'|'dark')=>{const {invoke}=await import('@tauri-apps/api/core');await invoke('ready_timeline_overlay',{theme})},
  close:async()=>{const {invoke}=await import('@tauri-apps/api/core');await invoke('close_timeline_overlay')},
}
export function timelineInsets(search=location.search) {
  const query=new URLSearchParams(search)
  const amount=(key:string)=>{const value=Number(query.get(key));return Number.isFinite(value)?Math.min(300,Math.max(0,value)):0}
  return {top:amount('top'),right:amount('right'),bottom:amount('bottom'),left:amount('left')}
}
