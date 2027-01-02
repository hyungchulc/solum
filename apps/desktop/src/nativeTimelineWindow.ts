import { usesManagedDaemon } from './daemonConnection'
import { maxFrameGap, timelineGeneration, timelineQuery } from './timelinePresentation'
export const isNativeTimelineWindow=()=>usesManagedDaemon() && new URLSearchParams(location.search).get('timeline')==='window'
export const nativeTimelineWindow={
  open:async()=>{const {invoke}=await import('@tauri-apps/api/core');await invoke('open_timeline_overlay')},
  /** Opens the same overlay straight into the frozen screen (#954). */
  openFreeze:async()=>{const {invoke}=await import('@tauri-apps/api/core');await invoke('open_freeze_overlay')},
  expandHome:async(workspaceKey:string,opening=timelineGeneration())=>{const {invoke}=await import('@tauri-apps/api/core');await invoke('expand_timeline_home',{workspaceKey,opening,maxGapMs:maxFrameGap()})},
  finishClose:async(ticket:number,flushed:boolean)=>{const {invoke}=await import('@tauri-apps/api/core');await invoke('finish_timeline_close',{ticket,flushed,maxGapMs:maxFrameGap()})},
  ready:async(theme:'light'|'dark',opening=timelineGeneration())=>{const {invoke}=await import('@tauri-apps/api/core');await invoke('ready_timeline_overlay',{theme,opening})},
  close:async(opening=timelineGeneration())=>{const {invoke}=await import('@tauri-apps/api/core');await invoke('close_timeline_overlay',{opening,maxGapMs:maxFrameGap()})},
}
export function timelineInsets(search?:string) {
  const query=search === undefined ? timelineQuery() : new URLSearchParams(search)
  const amount=(key:string)=>{const value=Number(query.get(key));return Number.isFinite(value)?Math.min(300,Math.max(0,value)):0}
  return {top:amount('top'),right:amount('right'),bottom:amount('bottom'),left:amount('left')}
}
