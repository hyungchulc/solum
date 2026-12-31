import { mkdtempSync,rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach,beforeEach,describe,expect,it,vi } from "vitest";
import { AgentInbox,IncognitoChats,beginIncognito,endIncognito,OneDb,openGoogleConnection,workspaceKey,connectorCredentialName,CONNECTOR_CREDENTIALS_FOLDER } from "@solum/core";
import { Credentials } from "../../core/dist/security/credentials.js";
import { CLIENT_ID,CLIENT_SECRET,FakeGoogle,visitCallback } from "../../core/dist/connectors/google.testServer.js";
import { bindGoogleWorkspaceLifetime,closeGoogleConnections,connectGoogleAccountService,createGoogleAccount,disconnectGoogleAccount,googleConnectionOf,listGoogleAccounts,useGoogleConnection,type GoogleAccountCall } from "./connectors.js";
import { accountScopedConnectionToolsOf, connectionBrokerOf, googleAccountGrantsStatus, grantGoogleAccountConnection, grantConnection, revokeConnectionsOfInboxAgent, updateGoogleAccountGrant } from "./connectionGrants.js";
import type { SolumContext } from "./app.js";
import { GOOGLE_ACCOUNT_ROUTES } from "./googleAccountRoutes.js";

let dir:string,db:OneDb,ctx:SolumContext,fake:FakeGoogle;
const owner=(params:string[]=[],body:Record<string,unknown>={}):GoogleAccountCall=>({ctx,params,body,asked:true,taskAuthorized:true,workspaceSeen:ctx.workspaceKey});
const client={clientId:CLIENT_ID,clientSecret:CLIENT_SECRET};
beforeEach(async()=>{dir=mkdtempSync(join(tmpdir(),"solum-google-accounts-owner-"));db=new OneDb({workspaceDir:dir});ctx={db,workspaceDir:dir,workspaceKey:workspaceKey(db),recoveryOnly:false,inbox:new AgentInbox(db),incognito:new IncognitoChats(),closing:new AbortController()} as SolumContext;bindGoogleWorkspaceLifetime(ctx);fake=new FakeGoogle();fake.bindIdentityPerToken=true;await fake.listen();});
afterEach(async()=>{await closeGoogleConnections(db);await fake.close();db.close();rmSync(dir,{recursive:true,force:true});vi.restoreAllMocks();});
async function connect(id:string,subject:string,now?:()=>number){
  // Replace the unconnected local instance only in this fixture. The host uses the same account ID and private namespace.
  const connection=openGoogleConnection(db,{accountId:id,endpoints:fake.endpoints,now});useGoogleConnection(db,connection);
  const start=await connectGoogleAccountService(owner([id],{serviceId:"gmail"}));const url=new URL(start.signIn.address!);
  fake.subject=subject;fake.email=`fixture-${subject}@example.test`;const code=fake.grant(url.searchParams);
  expect((await visitCallback(url.searchParams.get("redirect_uri")!,{state:url.searchParams.get("state")!,code})).text).toContain("You are signed in");await connection.settled();
}
describe("managed account handlers and instance manager",()=>{
  it("has an exact managed route contract matching the native desktop calls; no route grants owner access by itself",async()=>{
    const root="/api/connectors/google/accounts";
    expect(GOOGLE_ACCOUNT_ROUTES.map(([method,path])=>[method,path])).toEqual([
      ["GET",root],["POST",root],["PUT",root+"/:accountId/client"],["POST",root+"/:accountId/connect"],
      ["POST",root+"/:accountId/services/:serviceId/capabilities"],["POST",root+"/:accountId/services/:serviceId/home"],
      ["GET",root+"/:accountId/drive/picked"],["POST",root+"/:accountId/drive/pick"],["DELETE",root+"/:accountId/drive/picked/:fileId"],["POST",root+"/:accountId/disconnect"],
      ["GET",root+"/:accountId/grants"],["POST",root+"/:accountId/grants"],["POST",root+"/:accountId/grants/:grantId"],
    ]);
    for(const [, , handler] of GOOGLE_ACCOUNT_ROUTES)
      await expect(Promise.resolve().then(()=>handler({...owner(),taskAuthorized:false}))).rejects.toThrow(/Authenticated/);
  });

  it("scopes the owner's consent and account choice to an actual agent, and does not let another agent discover or use that account",async()=>{
    const a=(await createGoogleAccount(owner([],client))).account,b=(await createGoogleAccount(owner([],client))).account;
    await connect(a.accountId,"111");await connect(b.accountId,"222");
    const {agent:alice}=ctx.inbox.add("other","Fixture Alice"),{agent:bob}=ctx.inbox.add("other","Fixture Bob");
    const body=(agentId:string)=>({agentId,connectorId:"google",serviceId:"gmail",capabilities:["read"]});
    const ga=(await grantGoogleAccountConnection(owner([a.accountId],body(alice.id)))).grant;
    const gb=(await grantGoogleAccountConnection(owner([b.accountId],body(bob.id)))).grant;
    expect(ga.accountId).toBe(a.accountId);expect(gb.accountId).toBe(b.accountId);
    await expect(()=>grantGoogleAccountConnection(owner([a.accountId],{...body(alice.id),accountId:b.accountId}))).rejects.toThrow(/Unexpected/);
    expect(()=>grantConnection(owner([],{...body(alice.id),accountId:b.accountId}))).toThrow(/account-specific/);
    await expect(()=>grantGoogleAccountConnection(owner([a.accountId],body("not-an-inbox-agent")))).rejects.toThrow(/active token/);
    expect(()=>googleAccountGrantsStatus({...owner([b.accountId]),taskAuthorized:false})).toThrow(/Authenticated/);
    await expect(()=>updateGoogleAccountGrant(owner([a.accountId,gb.id],{action:"revoke"}))).rejects.toThrow(/not found/);
    const tools=accountScopedConnectionToolsOf(db),list=await tools.list(alice.id) as {connections:Array<{accountId:string}>};
    expect(list.connections.map(row=>row.accountId)).toEqual([a.accountId]);expect(JSON.stringify(list)).not.toContain(b.accountId);
    const args={connectorId:"google",serviceId:"gmail",action:"search",input:{query:"fixture"}};
    const before=fake.requests.length;
    expect(await tools.call(alice.id,args)).toMatchObject({allowed:false,denial:"no_grant"});
    expect(await tools.call(alice.id,{...args,accountId:b.accountId})).toMatchObject({allowed:false,denial:"no_grant"});
    expect(await tools.request(alice.id,{...body(alice.id),accountId:b.accountId})).toMatchObject({allowed:false,denial:"no_grant"});
    expect(fake.requests.length).toBe(before);
    fake.on("/gmail/v1/users/me/messages",req=>{
      const subject=fake.accessTokens.get(req.auth?.replace(/^Bearer\s+/i,"")??"")?.subject;
      return {body:{messages:[],resultSizeEstimate:subject==="111"?1:2}};
    });
    expect(await tools.call(alice.id,{...args,accountId:a.accountId})).toMatchObject({allowed:true,accountId:a.accountId});
    const lastAuth=fake.requests.filter(row=>row.url.pathname==="/gmail/v1/users/me/messages").at(-1)?.auth;
    expect(fake.accessTokens.get(lastAuth?.replace(/^Bearer\s+/i,"")??"")?.subject).toBe("111");
    expect(await tools.call(bob.id,{...args,accountId:b.accountId})).toMatchObject({allowed:true,accountId:b.accountId});
    const nextAuth=fake.requests.filter(row=>row.url.pathname==="/gmail/v1/users/me/messages").at(-1)?.auth;
    expect(fake.accessTokens.get(nextAuth?.replace(/^Bearer\s+/i,"")??"")?.subject).toBe("222");
    await updateGoogleAccountGrant(owner([a.accountId,ga.id],{action:"disable"}));
    expect(await tools.call(alice.id,{...args,accountId:a.accountId})).toMatchObject({allowed:false,denial:"grant_disabled"});
    await updateGoogleAccountGrant(owner([a.accountId,ga.id],{action:"enable"}));
    expect(await tools.call(alice.id,{...args,accountId:a.accountId})).toMatchObject({allowed:true});
    await grantGoogleAccountConnection(owner([b.accountId],body(alice.id)));
    expect(ctx.inbox.revoke(alice.id)?.token).toBe("revoked");
    expect(revokeConnectionsOfInboxAgent(ctx,alice.id,alice.name,"token_revoked")).toBe(2);
    expect(googleAccountGrantsStatus(owner([b.accountId])).grants.find(row=>row.id===gb.id)?.revoked).toBe(false);
    expect(await tools.call(alice.id,{...args,accountId:b.accountId})).toMatchObject({allowed:false,denial:"grant_revoked"});
    await expect(()=>updateGoogleAccountGrant(owner([a.accountId,ga.id],{action:"enable"}))).rejects.toThrow(/new explicit/);
    db.setSetting("incognito.session",{id:"synthetic"});
    expect(await tools.list(bob.id)).toMatchObject({connections:[],available:[]});
    expect(await tools.call(bob.id,{...args,accountId:b.accountId})).toMatchObject({allowed:false});
  });

  it("requires authenticated current owner, rejects caller supplied account ID, creates distinct device-local accounts",async()=>{
    expect(()=>listGoogleAccounts({...owner(),taskAuthorized:false})).toThrow(/Authenticated/);
    await expect(createGoogleAccount({...owner([],client),workspaceSeen:"other"})).rejects.toThrow(/Authenticated/);
    await expect(createGoogleAccount(owner([],{...client,accountId:"caller-selected"}))).rejects.toThrow(/Unexpected/);
    expect(listGoogleAccounts(owner()).accounts).toEqual([]);
    const a=(await createGoogleAccount(owner([],client))).account,b=(await createGoogleAccount(owner([],client))).account;
    expect(a.accountId).not.toBe(b.accountId);expect(a.accountId).toMatch(/^acct_/);expect(a.identityVerified).toBe(false);expect(JSON.stringify([a,b])).not.toContain(CLIENT_SECRET);
    await expect(connectGoogleAccountService(owner(["acct_00000000000000000000000000000000"],{serviceId:"gmail"}))).rejects.toThrow(/not found/);
    await connect(a.accountId,"111");await connect(b.accountId,"222");
    const views=listGoogleAccounts(owner()).accounts;expect(views.map(row=>row.account?.account).sort()).toEqual(["fixture-111@example.test","fixture-222@example.test"]);expect(views.every(row=>row.identityVerified)).toBe(true);
    expect(JSON.stringify(views)).not.toContain("fake-access");expect(JSON.stringify(views)).not.toContain(CLIENT_SECRET);
    const aa=connectionBrokerOf(db,a.accountId),bb=connectionBrokerOf(db,b.accountId);
    expect(connectionBrokerOf(db,a.accountId)).toBe(aa);expect(aa.accountId).not.toBe(bb.accountId);
    aa.grantConnection({agentId:"fixture-agent",connectorId:"google",serviceId:"gmail",capabilities:["read"]});expect(bb.grants.list()).toEqual([]);
    await disconnectGoogleAccount(owner([a.accountId]));expect(aa.grants.list()[0]?.revokedAt).toBeTruthy();expect(googleConnectionOf(db,b.accountId).accountEvidence().bound).toBe(true);
    db.setSetting("incognito.session",{id:"synthetic-session"});expect(()=>listGoogleAccounts(owner())).toThrow(/incognito/);
  });
});


describe("account sign-in cannot outlive the current owner workspace/session",()=>{
  async function pendingSignIn(){
    const selected=(await createGoogleAccount(owner([],client))).account;
    const google=openGoogleConnection(db,{accountId:selected.accountId,endpoints:fake.endpoints});useGoogleConnection(db,google);
    const start=await connectGoogleAccountService(owner([selected.accountId],{serviceId:"gmail"}));
    const url=new URL(start.signIn.address!);fake.subject="333";const code=fake.grant(url.searchParams);
    return {google,url,code,callback:()=>visitCallback(url.searchParams.get("redirect_uri")!,{state:url.searchParams.get("state")!,code})};
  }
  it("does not exchange a pending consent callback during an Incognito session",async()=>{
    const pending=await pendingSignIn();const before=fake.requests.length;
    beginIncognito(db,false);
    const answer=await pending.callback();await pending.google.settled();
    expect(answer.text).not.toContain("You are signed in");
    expect(fake.requests.length).toBe(before);expect(pending.google.accountEvidence().bound).toBe(false);
    endIncognito(db);
  });
  it("will not adopt a callback from before an entered and discarded session",async()=>{
    const pending=await pendingSignIn();beginIncognito(db,false);ctx.incognito.discardAll();endIncognito(db);
    const before=fake.requests.length,answer=await pending.callback();await pending.google.settled();
    expect(answer.text).not.toContain("You are signed in");expect(fake.requests.length).toBe(before);expect(pending.google.accountEvidence().bound).toBe(false);
  });
  it("will not save a token after a live owner scope is lost while identity verification waits",async()=>{
    const pending=await pendingSignIn();let release!:()=>void,reached!:()=>void;const hold=new Promise<void>(r=>{release=r}),ready=new Promise<void>(r=>{reached=r});
    fake.beforeUserinfo=async()=>{reached();await hold;};const receiving=pending.callback();await ready;
    try{ctx.closing!.abort();}finally{release();}
    const answer=await receiving;await pending.google.settled();
    expect(answer.text).not.toContain("You are signed in");expect(pending.google.accountEvidence().bound).toBe(false);
  });
});

describe("account broker host lifetime",()=>{
  it.each(["private session","entered and discarded session","shutdown"])("discards an in-flight read when the host crosses %s",async boundary=>{
    const account=(await createGoogleAccount(owner([],client))).account;
    await connect(account.accountId,"444");
    const {agent}=ctx.inbox.add("other","Fixture Worker");
    await grantGoogleAccountConnection(owner([account.accountId],{agentId:agent.id,connectorId:"google",serviceId:"gmail",capabilities:["read"]}));
    let release!:()=>void,reached!:()=>void;const hold=new Promise<void>(r=>{release=r}),ready=new Promise<void>(r=>{reached=r});
    fake.on("/gmail/v1/users/me/messages",async()=>{reached();await hold;return {body:{messages:[],resultSizeEstimate:1}}});
    const tools=accountScopedConnectionToolsOf(db,ctx);
    const result=tools.call(agent.id,{accountId:account.accountId,connectorId:"google",serviceId:"gmail",action:"search",input:{query:"fixture"}});
    await ready;
    const count=connectionBrokerOf(db,account.accountId).audit.list().length;
    try {
      if(boundary==="shutdown")ctx.closing!.abort();
      else {beginIncognito(db,false);if(boundary==="entered and discarded session"){ctx.incognito.discardAll();endIncognito(db);}}
    }finally{release();}
    const answer=await result;
    expect(answer).toMatchObject({allowed:false});expect(answer).not.toHaveProperty("result");
    expect(connectionBrokerOf(db,account.accountId).audit.list().length).toBe(count);
    if(boundary==="private session")endIncognito(db);
  });
});

 it("does not persist renewed account credentials after the host enters incognito",async()=>{
   let now=Date.now();const account=(await createGoogleAccount(owner([],client))).account;
   await connect(account.accountId,"555",()=>now);now+=3_600_001;
   const {agent}=ctx.inbox.add("other","Fixture Worker");
   await grantGoogleAccountConnection(owner([account.accountId],{agentId:agent.id,connectorId:"google",serviceId:"gmail",capabilities:["read"]}));
   const credentials=new Credentials(dir,CONNECTOR_CREDENTIALS_FOLDER),key=connectorCredentialName(account.accountId,"google-tokens"),before=await credentials.get(key);
   expect(before).toBeTruthy();
   let release!:()=>void,reached!:()=>void;const hold=new Promise<void>(r=>{release=r}),ready=new Promise<void>(r=>{reached=r});
   fake.beforeUserinfo=async()=>{reached();await hold;};fake.expiresIn=3600;fake.rotateRefresh=true;
   const tools=accountScopedConnectionToolsOf(db,ctx);
   const answer=tools.call(agent.id,{accountId:account.accountId,connectorId:"google",serviceId:"gmail",action:"search"});
   await ready;try{beginIncognito(db,false);}finally{release();}
   expect(await answer).toMatchObject({allowed:false});
   expect(await credentials.get(key)===before).toBe(true);
   endIncognito(db);
 });

it("waits for the same workspace-owned Google drain on every close path",async()=>{
  const account=(await createGoogleAccount(owner([],client))).account;
  const google=googleConnectionOf(db,account.accountId);let release!:()=>void,started!:()=>void;
  const hold=new Promise<void>(r=>{release=r}),ready=new Promise<void>(r=>{started=r});
  const close=google.close.bind(google);vi.spyOn(google,"close").mockImplementation(async()=>{started();await hold;await close();});
  const first=closeGoogleConnections(db);await ready;
  let finished=false;const second=closeGoogleConnections(db).then(()=>{finished=true;});
  try{await new Promise<void>(r=>setImmediate(r));expect(finished).toBe(false);}finally{release();await Promise.all([first,second]);}
});
