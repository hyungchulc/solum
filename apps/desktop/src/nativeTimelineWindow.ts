import type {HomeSearchInput} from './homeSearchIntent'
import { usesManagedDaemon } from './daemonConnection'
export const isNativeTimelineWindow=()=>usesManagedDaemon() && new URLSearchParams(location.search).get('timeline')==='window'
export type TimelineTransfer=Pick<HomeSearchInput,"query"|"filters"|"selected"|"scrollTop"> & {workspaceKey:string;sessionId:string}
export function timelineTransfer(workspaceKey:string,input?:HomeSearchInput):TimelineTransfer|undefined {
  return input?.sessionId?{workspaceKey,sessionId:input.sessionId,query:input.query,filters:input.filters,selected:input.selected,scrollTop:input.scrollTop}:undefined
}
export const nativeTimelineWindow={
  open:async(initialSearch?:TimelineTransfer)=>{const {invoke}=await import('@tauri-apps/api/core');await invoke('open_timeline_overlay',{initialSearch})},
  takeSearch:async()=>{const {invoke}=await import('@tauri-apps/api/core');return invoke<TimelineTransfer|null>('take_timeline_search')},
  handoff:async(transfer:TimelineTransfer)=>{const {invoke}=await import('@tauri-apps/api/core');await invoke('handoff_timeline_search',{transfer})},
  ready:async(theme:'light'|'dark')=>{const {invoke}=await import('@tauri-apps/api/core');await invoke('ready_timeline_overlay',{theme})},
  close:async()=>{const {invoke}=await import('@tauri-apps/api/core');await invoke('close_timeline_overlay')},
}
export function timelineInsets(search=location.search) {
  const query=new URLSearchParams(search)
  const amount=(key:string)=>{const value=Number(query.get(key));return Number.isFinite(value)?Math.min(300,Math.max(0,value)):0}
  return {top:amount('top'),right:amount('right'),bottom:amount('bottom'),left:amount('left')}
}
