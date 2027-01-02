import { usesManagedDaemon } from './daemonConnection'
import type { Edges } from './drawAsk'
import { isNativeQuickCapture } from './nativeQuickCapture'
import { isApplePlatform } from './shortcuts'
import { maxFrameGap, timelineGeneration, timelineQuery } from './timelinePresentation'
export const isNativeTimelineWindow=()=>usesManagedDaemon() && new URLSearchParams(location.search).get('timeline')==='window'
/** To draw on the screen and ask (#954) needs the picture and the window of the Mac app. */
export const canDrawAndAsk=()=>isNativeQuickCapture()&&isApplePlatform()
export const nativeTimelineWindow={
  open:async()=>{const {invoke}=await import('@tauri-apps/api/core');await invoke('open_timeline_overlay')},
  /** The same window over the screen as it is, to draw on it and ask. */
  openFreeze:async()=>{const {invoke}=await import('@tauri-apps/api/core');await invoke('open_freeze_overlay')},
  expandHome:async(workspaceKey:string,opening=timelineGeneration())=>{const {invoke}=await import('@tauri-apps/api/core');await invoke('expand_timeline_home',{workspaceKey,opening,maxGapMs:maxFrameGap()})},
  finishClose:async(ticket:number,flushed:boolean)=>{const {invoke}=await import('@tauri-apps/api/core');await invoke('finish_timeline_close',{ticket,flushed,maxGapMs:maxFrameGap()})},
  ready:async(theme:'light'|'dark',opening=timelineGeneration())=>{const {invoke}=await import('@tauri-apps/api/core');await invoke('ready_timeline_overlay',{theme,opening})},
  close:async(opening=timelineGeneration())=>{const {invoke}=await import('@tauri-apps/api/core');await invoke('close_timeline_overlay',{opening,maxGapMs:maxFrameGap()})},
}
/** The strip at an edge of the display that the menu bar or the Dock takes, which both lie over the window. */
export function overlayEdge(side:keyof Edges,search?:string) {
  const value=Number((search === undefined ? timelineQuery() : new URLSearchParams(search)).get(side))
  return Number.isFinite(value)?Math.min(300,Math.max(0,value)):0
}
export const overlayEdges=():Edges=>({top:overlayEdge('top'),right:overlayEdge('right'),bottom:overlayEdge('bottom'),left:overlayEdge('left')})
/** The middle of the display that the window is on, in the points of macOS, so that the picture is of that display. */
export function overlayDisplay() {
  const [x,y]=(timelineQuery().get('at')??'').split(',').map(part=>part?Number(part):NaN)
  return Number.isFinite(x)&&Number.isFinite(y)?{x:x!,y:y!}:undefined
}
