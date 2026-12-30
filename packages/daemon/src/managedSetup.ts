import type { OneDb } from "@solum/core";

/** Only an explicitly saved successful Setup completion can arm automatic
 * packaged work. A missing or malformed flag is not consent. */
export function managedSetupReady(db:OneDb):boolean {
 return db.sqlite.prepare("SELECT value FROM settings WHERE key='general.onboardingCompleted'").get()?.value==="true";
}

/** Single startup admission, with cancellation before dispatch and no replay
 * after an activation failure. Handles already-complete upgrades immediately. */
export function afterManagedSetup(ready:()=>boolean,activate:(signal:AbortSignal)=>Promise<void>|void,
 {intervalMs=1_000,onError=console.error}:{intervalMs?:number;onError?:(error:unknown)=>void}={}):()=>Promise<void> {
 const controller=new AbortController();
 let admitted=false,attempt:Promise<void>|undefined;
 const check=()=>{
  if(admitted||controller.signal.aborted)return;
  let allowed=false;try{allowed=ready()}catch{return}
  if(!allowed)return;
  admitted=true;clearInterval(timer);
  attempt=Promise.resolve().then(()=>{if(!controller.signal.aborted)return activate(controller.signal)}).catch(onError);
 };
 const timer=setInterval(check,intervalMs);timer.unref();
 check();
 return async()=>{clearInterval(timer);controller.abort();await attempt};
}
