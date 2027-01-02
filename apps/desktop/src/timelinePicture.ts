// Adapted from Reprise MemoryImageLoader (MIT, Copyright (c) 2026 hyungchulc).
// One decode in flight, only the newest pending selection, and an explicit
// generation boundary on disposal. See docs/native-timeline.md.
import type { TimelineFrame } from '../../../packages/core/src/timeline/timeline'

export type PictureSelection={key:string;picture:string;frame:TimelineFrame}
/** A picture that is decoded, as the element that the page shows. */
export type LoadedPicture={selection:PictureSelection;image:HTMLImageElement}
export type PictureSnapshot={latest?:PictureSelection;loaded?:LoadedPicture;failed:boolean}

export function createTimelinePictureLoader(load:(picture:string,signal:AbortSignal)=>Promise<HTMLImageElement>, changed:(snapshot:PictureSnapshot)=>void){
  let latest:PictureSelection|undefined,pending:PictureSelection|undefined,loaded:LoadedPicture|undefined
  let active:{selection:PictureSelection;stop:AbortController}|undefined
  let failed=false,disposed=false
  const publish=()=>{if(!disposed)changed({latest,loaded,failed})}
  async function drain(){
    if(disposed||active||!pending)return
    const selection=pending;pending=undefined
    const work={selection,stop:new AbortController()};active=work
    try {
      const image=await load(selection.picture,work.stop.signal)
      if(disposed||active!==work||work.stop.signal.aborted)return
      if(latest?.key===selection.key || pending)loaded={selection,image}
    } catch {
      if(disposed||active!==work||work.stop.signal.aborted)return
      // A failed selected frame must not leave an old screenshot standing in for it.
      if(latest?.key===selection.key&&!pending){loaded=undefined;failed=true}
    } finally {
      if(!disposed&&active===work){active=undefined;publish();void drain()}
    }
  }
  function request(selection?:PictureSelection){
    if(disposed)return
    latest=selection;failed=false
    if(!selection){
      pending=undefined;loaded=undefined
      active?.stop.abort();active=undefined
    }
    else if(loaded?.selection.key===selection.key||active?.selection.key===selection.key)pending=undefined
    else pending=selection
    publish();void drain()
  }
  function dispose(){disposed=true;pending=undefined;latest=undefined;loaded=undefined;active?.stop.abort();active=undefined}
  return {request,dispose}
}
