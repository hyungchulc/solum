import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, afterEach, describe, expect, it } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { Credentials } from "../security/credentials.js";
import { ConnectorStore, connectorCredentialName, LEGACY_CONNECTOR_ACCOUNT_ID, newConnectorAccountId } from "./connectorStore.js";
import { ConnectionGrants } from "./connectionGrants.js";
import { PickedDriveFiles } from "./pickedDriveFiles.js";
import { DrivePickerConfigStore } from "./pickerConfig.js";
import { GoogleConnection, CONNECTOR_CREDENTIALS_FOLDER } from "./google.js";
import { GmailReader } from "./gmail.js";
import { GmailReadOnlyAdapter } from "./gmailAdapter.js";
import { DriveReader } from "./drive.js";
import { DriveReadOnlyAdapter } from "./driveAdapter.js";
import { ConnectionBroker } from "./broker.js";
import { CLIENT_ID, CLIENT_SECRET, FakeGoogle, visitCallback } from "./google.testServer.js";

let dir:string,db:OneDb,fake:FakeGoogle,credentials:Credentials,connections:GoogleConnection[];
let clock:number;
const now=()=>clock;
const client={clientId:CLIENT_ID,clientSecret:CLIENT_SECRET};
const input={agentId:"fixture-agent",connectorId:"google",serviceId:"gmail",capabilities:["read" as const]};
const request={agentId:input.agentId,connectorId:"google",serviceId:"gmail",action:"search",input:{query:"synthetic"}};
const token=async (connection:GoogleConnection)=>JSON.parse(await credentials.get(connectorCredentialName(connection.accountId,"google-tokens"))??"null") as {subject:string;access:string;refresh:string}|null;
const create=(accountId=LEGACY_CONNECTOR_ACCOUNT_ID)=>{
  const connection=new GoogleConnection(db,credentials,{endpoints:fake.endpoints,now,accountId});connections.push(connection);return connection;
};
const broker=(google:GoogleConnection)=>new ConnectionBroker({db,connectors:google.store,google,now:()=>new Date(now()),adapters:[new GmailReadOnlyAdapter(new GmailReader(google,{now}))]});
async function consent(google:GoogleConnection,subject:string,expected=true,serviceId="gmail"){
  await google.saveClient(client);
  const started=await google.beginSignIn({serviceId});
  const address=new URL(started.address!);fake.subject=subject;fake.email="display-label@example.test";
  const code=fake.grant(address.searchParams);
  const back=await visitCallback(address.searchParams.get("redirect_uri")!,{state:address.searchParams.get("state")!,code});
  await google.settled();expect(back.text).toContain(expected?"You are signed in":"did not work");
}
function subjectFor(auth?:string){return fake.accessTokens.get(auth?.replace(/^Bearer\s+/i,"")??"")?.subject;}
function gmailHandlers(beforeList?:()=>Promise<void>){
  fake.on("/gmail/v1/users/me/messages",async req=>{
    const subject=subjectFor(req.auth);if(!subject)return {status:401,body:{error:{message:"synthetic unauthorized"}}};
    await beforeList?.();return {body:{messages:[{id:`message-${subject}`,threadId:`thread-${subject}`}]}};
  });
  fake.on(/^\/gmail\/v1\/users\/me\/messages\/message-/,req=>{
    const subject=subjectFor(req.auth);if(!subject||!req.url.pathname.endsWith(subject))return {status:403,body:{error:{message:"synthetic wrong account"}}};
    return {body:{id:`message-${subject}`,threadId:`thread-${subject}`,labelIds:["INBOX"],snippet:`Synthetic account ${subject}`,payload:{mimeType:"text/plain",headers:[{name:"Subject",value:`Fixture ${subject}`}],body:{size:0}},internalDate:"1780000000000",sizeEstimate:100}};
  });
}
beforeEach(async()=>{
  dir=mkdtempSync(join(tmpdir(),"solum-google-multi-"));db=new OneDb({workspaceDir:dir});credentials=new Credentials(dir,CONNECTOR_CREDENTIALS_FOLDER);
  fake=new FakeGoogle();fake.bindIdentityPerToken=true;fake.revokeSharedGrant=true;await fake.listen();connections=[];clock=1_780_000_000_000;
});
afterEach(async()=>{await Promise.all(connections.map(connection=>connection.close()));await fake.close();db.close();rmSync(dir,{recursive:true,force:true});});

describe("verified multi-account Google core (synthetic, not a transport)",()=>{
  it("uses separate identities, credentials, broker grants, Drive selections and picker config; disconnect and renewal isolate accounts",async()=>{
    const a=create(),b=create(newConnectorAccountId());
    await consent(a,"1000");expect(await b.client()).toBeUndefined();expect(b.accountEvidence().bound).toBe(false);
    await consent(b,"2000");expect(a.currentAccount()?.account).toBe(b.currentAccount()?.account);expect((await token(a))?.subject).toBe("1000");expect((await token(b))?.subject).toBe("2000");
    expect((await token(a))?.access).not.toBe((await token(b))?.access);gmailHandlers();
    const ba=broker(a),bb=broker(b);ba.grantConnection(input);
    const before=fake.requests.length;expect(await bb.connectionsCall(request)).toMatchObject({allowed:false,denial:"no_grant"});expect(fake.requests.length).toBe(before);
    bb.grantConnection(input);const aa=await ba.connectionsCall(request),ab=await bb.connectionsCall(request);
    expect(aa.allowed&&JSON.stringify(aa.result)).toContain("Fixture 1000");expect(ab.allowed&&JSON.stringify(ab.result)).toContain("Fixture 2000");
    const pa=new PickedDriveFiles(db,now,a.accountId),pb=new PickedDriveFiles(db,now,b.accountId);
    pa.pick({fileId:"same-file",name:"A"});expect(pb.has("same-file")).toBe(false);pb.pick({fileId:"same-file",name:"B"});
    const ca=new DrivePickerConfigStore(db,credentials,a.accountId),cb=new DrivePickerConfigStore(db,credentials,b.accountId);
    await ca.save({appId:"10001",apiKey:"synthetic_picker_key_aaaaaaaa"});expect((await cb.view()).configured).toBe(false);await cb.save({appId:"20002",apiKey:"synthetic_picker_key_bbbbbbbb"});expect((await ca.view()).appId).toBe("10001");
    expect(()=>new ConnectionBroker({db,connectors:b.store,google:b,adapters:[new GmailReadOnlyAdapter(new GmailReader(a))]})).toThrow(/another network account/);
    expect(()=>new ConnectionBroker({db,connectors:b.store,google:b,grants:ba.grants})).toThrow(/another account/);
    expect(()=>new DriveReadOnlyAdapter(new DriveReader(b),{pickedFiles:pa})).toThrow(/another/);
    expect(()=>new DriveReadOnlyAdapter(new DriveReader(b))).toThrow(/registry/);
    const oldA=(await token(a))!,oldB=(await token(b))!;await a.disconnect();expect(pa.count()).toBe(0);expect(pb.get("same-file")?.name).toBe("B");expect(ba.grants.get(input.agentId,"google","gmail")?.revokedAt).toBeTruthy();expect(bb.grants.get(input.agentId,"google","gmail")?.revokedAt).toBeUndefined();
    expect(fake.accessTokens.has(oldA.access)).toBe(false);expect(fake.accessTokens.has(oldB.access)).toBe(true);expect(fake.refreshTokens.has(oldB.refresh)).toBe(true);
    expect((await cb.view()).appId).toBe("20002");clock+=3600_000;
    const refreshed=await bb.connectionsCall(request);expect(refreshed.allowed&&JSON.stringify(refreshed.result)).toContain("Fixture 2000");expect((await token(b))?.access).not.toBe(oldB.access);expect(await token(a)).toBeNull();
    expect((await ba.connectionsCall(request)).allowed).toBe(false);
    expect(bb.audit.list().some(row=>row.subject?.id===`google/${b.accountId}/gmail`)).toBe(true);
  });
  it("refuses duplicate verified subject without revoking either the old grant or the independent account",async()=>{
    const a=create(),b=create(newConnectorAccountId()),duplicate=create(newConnectorAccountId());
    await consent(a,"1000");await consent(b,"2000");const beforeA=(await token(a))!,beforeB=(await token(b))!;
    await consent(duplicate,"2000",false);expect(await token(duplicate)).toBeNull();expect(fake.revoked).toEqual([]);
    expect(await token(a)).toEqual(beforeA);expect(await token(b)).toEqual(beforeB);expect(fake.refreshTokens.has(beforeB.refresh)).toBe(true);
  });
  it("does not add a new account while an old unbound credential needs deliberate review",async()=>{
    const a=create();await a.saveClient(client);await credentials.add("google-tokens",JSON.stringify({access:"synthetic-unbound",refresh:"synthetic-unbound-refresh",scopes:["openid"]}));
    const b=create(newConnectorAccountId());await consent(b,"2000",false);expect(await token(b)).toBeNull();expect(await credentials.get("google-tokens")).toContain("synthetic-unbound");expect(fake.revoked).toEqual([]);
  });
  it("stops additional provider reads and discards the result after the scoped grant changes during a call",async()=>{
    const b=create(newConnectorAccountId());await consent(b,"2000");const bb=broker(b);bb.grantConnection(input);
    let enter!:()=>void,release!:()=>void;const entered=new Promise<void>(resolve=>{enter=resolve}),resume=new Promise<void>(resolve=>{release=resolve});
    gmailHandlers(async()=>{enter();await resume;});const pending=bb.connectionsCall(request);await entered;
    bb.grants.disable(input.agentId,"google","gmail");release();const result=await pending;
    expect(result).toMatchObject({allowed:false,denial:"grant_disabled"});expect(result.result).toBeUndefined();
    expect(fake.requests.filter(req=>req.url.pathname.includes("/messages/message-")).length).toBe(0);
  });
});
