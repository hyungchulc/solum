import { createHash, randomBytes } from "node:crypto";
import http from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { openGoogleConnection, updateSettings } from "@solum/core";
import { CLIENT_ID, CLIENT_SECRET, FakeGoogle, visitCallback } from "../../core/dist/connectors/google.testServer.js";
import { createSolumContext, createSolumServer } from "./app.js";
import { closeGoogleConnections, useGoogleConnection } from "./connectors.js";
import { MANAGED_HTTP_HEADER, MANAGED_NONCE_HEADER, managedHttpVerifier } from "./managedLaunch.js";

it("connects two independent accounts through the real managed owner and token-scoped inbox routes", async()=>{
  const dir=mkdtempSync(join(tmpdir(),"solum-account-http-")),ctx=await createSolumContext({workspaceDir:dir,port:0});
  const challenge=randomBytes(32).toString("hex"),token=createHash("sha256").update("solum-managed-http-v1\0").update(challenge).digest("hex");
  const server=createSolumServer(ctx,http.createServer(),managedHttpVerifier(Buffer.from(challenge)));
  const fake=new FakeGoogle(); fake.bindIdentityPerToken=true;
  await fake.listen(); await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
  const root="/api/connectors/google/accounts",client={clientId:CLIENT_ID,clientSecret:CLIENT_SECRET};
  const owner=async(method:string,path:string,body?:unknown,headers:Record<string,string|undefined>={})=>{
    const fields:Record<string,string|undefined>={"Content-Type":"application/json","X-Solum-Request":"1","X-Solum-Workspace":ctx.workspaceKey,[MANAGED_HTTP_HEADER]:token,...headers};
    const socket=new http.Agent({keepAlive:true,maxSockets:1});
    const send=(method:string,path:string,headers:Record<string,string>,text?:string)=>new Promise<{status:number;text:string}>((resolve,reject)=>{
      const req=http.request({host:"127.0.0.1",port:ctx.port,method,path,agent:socket,headers:{...headers,...(text!==undefined&&{"Content-Length":String(Buffer.byteLength(text))})}},res=>{
        let text="";res.on("data",chunk=>text+=chunk);res.on("end",()=>resolve({status:res.statusCode!,text}));});req.on("error",reject);req.end(text);
    });
    try{expect((await send("GET","/api/managed-proof",{[MANAGED_NONCE_HEADER]:randomBytes(32).toString("hex")})).status).toBe(204);
      const answer=await send(method,path,Object.fromEntries(Object.entries(fields).filter(([,v])=>v!==undefined)) as Record<string,string>,body===undefined?undefined:JSON.stringify(body));
      return {status:answer.status,data:answer.text?JSON.parse(answer.text):undefined};
    }finally{socket.destroy();}
  };
  const ok=async(method:string,path:string,body?:unknown)=>{const r=await owner(method,path,body);expect(r.status,JSON.stringify(r.data)).toBe(200);return r.data;};
  try {
    // A generic loopback or stale/omitted workspace proof cannot read or create an account.
    expect((await owner("GET",root,undefined,{[MANAGED_HTTP_HEADER]:undefined})).status).toBe(401);
    expect((await owner("POST",root,client,{"X-Solum-Workspace":"stale"})).status).toBe(409);
    expect((await owner("POST",root,client,{"X-Solum-Request":undefined})).status).toBe(403);
    expect((await owner("POST",root,client,{"X-Solum-Workspace":undefined})).status).toBe(403);
    expect((await ok("GET",root)).accounts).toEqual([]);
    const a=(await ok("POST",root,client)).account,b=(await ok("POST",root,client)).account;
    expect(a.accountId).not.toBe(b.accountId);
    async function signIn(id:string,subject:string){
      const google=openGoogleConnection(ctx.db,{accountId:id,endpoints:fake.endpoints});useGoogleConnection(ctx.db,google);
      const result=await ok("POST",`${root}/${id}/connect`,{serviceId:"gmail",capabilities:["read"]});
      const url=new URL(result.signIn.address);fake.subject=subject;fake.email=`fixture-${subject}@example.test`;
      const code=fake.grant(url.searchParams);expect((await visitCallback(url.searchParams.get("redirect_uri")!,{state:url.searchParams.get("state")!,code})).text).toContain("You are signed in");await google.settled();
    }
    await signIn(a.accountId,"111");await signIn(b.accountId,"222");
    const listed=await ok("GET",root);expect(listed.accounts.map((row:any)=>row.accountId).sort()).toEqual([a.accountId,b.accountId].sort());expect(listed.accounts.every((row:any)=>row.identityVerified)).toBe(true);expect(JSON.stringify(listed)).not.toContain(CLIENT_SECRET);
    updateSettings(ctx.db,{general:{onboardingCompleted:true}});
    const alice=ctx.inbox.add("other","Fixture Alice"),bob=ctx.inbox.add("other","Fixture Bob");
    const grant=(id:string)=>({agentId:id,connectorId:"google",serviceId:"gmail",capabilities:["read"]});
    await ok("POST",`${root}/${a.accountId}/grants`,grant(alice.agent.id));
    await ok("POST",`${root}/${b.accountId}/grants`,grant(bob.agent.id));
    const probe=http.createServer();await new Promise<void>(r=>probe.listen(0,"127.0.0.1",r));const port=(probe.address() as {port:number}).port;await new Promise<void>(r=>probe.close(()=>r()));
    await ok("PATCH","/api/inbox",{enabled:true,port,url:""});
    const agentCall=async(agentToken:string,method:string,path:string,body?:unknown)=>{
      const response=await fetch(`http://127.0.0.1:${port}${path}`,{method,headers:{Authorization:`Bearer ${agentToken}`,"Content-Type":"application/json"},...(body!==undefined&&{body:JSON.stringify(body)})});
      return {status:response.status,data:await response.json() as any};
    };
    const args={connectorId:"google",serviceId:"gmail",action:"search",input:{query:"fixture"}};
    let holdDoor:Promise<void>|undefined,doorReached:(()=>void)|undefined;
    fake.on("/gmail/v1/users/me/messages",async req=>{if(req.url.searchParams.get("q")==="held"){doorReached?.();await holdDoor;}return {body:{messages:[],resultSizeEstimate:0}}});
    const list=await agentCall(alice.token,"GET","/v1/connections");expect(list.data.connections.map((row:any)=>row.accountId)).toEqual([a.accountId]);expect(JSON.stringify(list)).not.toContain(b.accountId);
    const before=fake.requests.length;
    expect((await agentCall(alice.token,"POST","/v1/connections/call",{...args,accountId:b.accountId})).data).toMatchObject({allowed:false});expect(fake.requests.length).toBe(before);
    expect((await agentCall(alice.token,"POST","/v1/connections/call",{...args,accountId:a.accountId})).data).toMatchObject({allowed:true,accountId:a.accountId});
    const last=fake.requests.filter(row=>row.url.pathname==="/gmail/v1/users/me/messages").at(-1);expect(fake.accessTokens.get(last?.auth?.replace(/^Bearer\s+/i,"")??"")?.subject).toBe("111");
    const rpc=await agentCall(bob.token,"POST","/mcp",{jsonrpc:"2.0",id:1,method:"tools/call",params:{name:"connections_call",arguments:{...args,accountId:b.accountId}}});
    expect(rpc.data.result.structuredContent).toMatchObject({allowed:true,accountId:b.accountId});
    const other=fake.requests.filter(row=>row.url.pathname==="/gmail/v1/users/me/messages").at(-1);expect(fake.accessTokens.get(other?.auth?.replace(/^Bearer\s+/i,"")??"")?.subject).toBe("222");
    let releaseDoor!:()=>void;holdDoor=new Promise<void>(r=>{releaseDoor=r});const doorReady=new Promise<void>(r=>{doorReached=r});
    const pending=agentCall(alice.token,"POST","/v1/connections/call",{...args,accountId:a.accountId,input:{query:"held"}});
    await doorReady;
    try {
      // Supersede the exact accepted intent while the provider is still waiting, even though the port/address stay the same.
      const newer=ctx.inboxServer.change({enabled:true,port,url:""});releaseDoor();await newer;
      const result=await pending;expect(result.data).toMatchObject({allowed:false});expect(result.data).not.toHaveProperty("result");
    }finally{releaseDoor();}
    expect((await agentCall(alice.token,"POST","/v1/connections/call",{...args,accountId:a.accountId})).data).toMatchObject({allowed:true});
    // Drive (#521): the picker of Google is a stand-in here. Only what was picked for this account can be read, until it is removed.
    const drive=`${root}/${a.accountId}/drive`;
    expect((await owner("POST",`${drive}/pick`,{})).status).toBe(409);
    const google=openGoogleConnection(ctx.db,{accountId:a.accountId,endpoints:fake.endpoints});useGoogleConnection(ctx.db,google);
    const comeBack=async(address:string,more:Record<string,string>={})=>{const url=new URL(address);const page=await visitCallback(url.searchParams.get("redirect_uri")!,{state:url.searchParams.get("state")!,code:fake.grant(url.searchParams),...more});await google.settled();return page.text;};
    fake.subject="111";fake.email="fixture-111@example.test";
    await comeBack((await ok("POST",`${root}/${a.accountId}/connect`,{serviceId:"drive",capabilities:["read"]})).signIn.address);
    fake.on(/^\/drive\/v3\/files\/file-(plan|secret)$/,req=>{const id=req.url.pathname.split("/").at(-1)!;return req.url.searchParams.get("alt")==="media"?{text:"The fixture plan"}:{body:{id,name:`Name of ${id}`,mimeType:"text/plain",size:"16"}};});
    expect(await ok("GET",`${drive}/picked`)).toEqual({files:[],count:0,max:200});
    expect((await owner("GET",`${drive}/picked`,undefined,{[MANAGED_HTTP_HEADER]:undefined})).status).toBe(401);
    expect((await owner("POST",`${drive}/pick`,{fileId:"file-secret"})).status).toBe(400);
    const pick=await ok("POST",`${drive}/pick`,{});
    expect(pick).toMatchObject({accountId:a.accountId});expect(Object.keys(pick).sort()).toEqual(["accountId","address","until"]);
    expect((await ok("GET",`${drive}/picked`)).pick).toMatchObject({state:"waiting"});
    expect(await comeBack(pick.address,{picked_file_ids:"file-plan,file-gone"})).toContain("Your files are in Solum");
    const seen=await ok("GET",`${drive}/picked`);
    expect(seen).toMatchObject({count:1,files:[{fileId:"file-plan",name:"Name of file-plan"}],pick:{state:"done",added:1,unread:1}});
    expect((await ok("GET",`${root}/${b.accountId}/drive/picked`)).count).toBe(0);
    await ok("POST",`${root}/${a.accountId}/grants`,{...grant(alice.agent.id),serviceId:"drive"});
    const readFile=async(fileId:string)=>(await agentCall(alice.token,"POST","/v1/connections/call",{connectorId:"google",serviceId:"drive",action:"readTextExport",input:{fileId},accountId:a.accountId})).data;
    expect(await readFile("file-plan")).toMatchObject({allowed:true,result:{text:"The fixture plan"}});
    expect(await readFile("file-secret")).toMatchObject({allowed:false,denial:"file_not_picked"});
    expect(await ok("DELETE",`${drive}/picked/file-plan`)).toMatchObject({removed:true,count:0});
    expect(await ok("DELETE",`${drive}/picked/file-plan`)).toMatchObject({removed:false});
    expect(await readFile("file-plan")).toMatchObject({allowed:false,denial:"file_not_picked"});
    const audit=JSON.stringify(ctx.db.sqlite.prepare("SELECT * FROM security_audit").all());
    expect(audit).toContain("choose files in the Google Drive picker");expect(audit).not.toMatch(/file-plan|Name of|fixture-111/);
    await ok("POST",`${root}/${a.accountId}/disconnect`,{});
    expect((await agentCall(alice.token,"POST","/v1/connections/call",{...args,accountId:a.accountId})).data).toMatchObject({allowed:false});
    expect((await agentCall(bob.token,"POST","/v1/connections/call",{...args,accountId:b.accountId})).data).toMatchObject({allowed:true});
  }finally{server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));await ctx.inboxServer.close();await closeGoogleConnections(ctx.db);await fake.close();ctx.db.close();rmSync(dir,{recursive:true,force:true});}
});
