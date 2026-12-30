import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { workspaceKey } from "../db/workspaceKey.js";
import { PickedDriveFiles, clearRestoredPickedDriveFiles } from "./pickedDriveFiles.js";
import { ConnectionGrants, clearRestoredConnectionGrants } from "./connectionGrants.js";
import { clearRestoredConnectors, ConnectorStore, LEGACY_CONNECTOR_ACCOUNT_ID, newConnectorAccountId } from "./connectorStore.js";

let dir:string,db:OneDb;
const now=()=>Date.parse("2026-12-30T00:00:00Z");
const scope="https://www.googleapis.com/auth/gmail.readonly";
beforeEach(()=>{dir=mkdtempSync(join(tmpdir(),"solum-scoped-connector-"));db=new OneDb({workspaceDir:dir});});
afterEach(()=>{db.close();rmSync(dir,{recursive:true,force:true});});
function connect(store:ConnectorStore,label:string){
  store.markConfigured("google");store.markServiceRequested("google","gmail");
  store.markAuthenticated("google",{serviceId:"gmail",scopes:[scope],capabilities:["read"],account:label});store.markConnected("google","gmail");
}
function legacyTables(){
  db.sqlite.exec(`CREATE TABLE connector_accounts (connector_id TEXT PRIMARY KEY, account TEXT, state TEXT NOT NULL, updated_at TEXT NOT NULL, authenticated_at TEXT, last_error TEXT);
  CREATE TABLE connector_services (connector_id TEXT NOT NULL,service_id TEXT NOT NULL,state TEXT NOT NULL,scopes TEXT NOT NULL DEFAULT '[]',enabled_read INTEGER NOT NULL DEFAULT 0,enabled_write INTEGER NOT NULL DEFAULT 0,enabled_send INTEGER NOT NULL DEFAULT 0,updated_at TEXT NOT NULL,connected_at TEXT,last_error TEXT,PRIMARY KEY(connector_id,service_id));`);
  const at=new Date(now()).toISOString();
  db.sqlite.prepare("INSERT INTO connector_accounts VALUES(?,?,?,?,?,?)").run("google","legacy@example.test","connected",at,at,null);
  db.sqlite.prepare("INSERT INTO connector_services VALUES(?,?,?,?,?,?,?,?,?,?)").run("google","gmail","connected",JSON.stringify([scope]),1,0,0,at,at,null);
}
describe("account-scoped connector metadata",()=>{
  it("separates two instances' scopes, enable switches, errors and revoke; no fallback to legacy",()=>{
    const legacy=new ConnectorStore(db,now),a=new ConnectorStore(db,now,newConnectorAccountId()),b=new ConnectorStore(db,now,newConnectorAccountId());
    connect(legacy,"legacy@example.test");connect(a,"a@example.test");
    expect(b.account("google")).toBeUndefined();expect(b.service("google","gmail")?.state).toBe("discovered");
    connect(b,"b@example.test");
    a.setEnabled("google","gmail","read",false);a.retainGrantedScopes("google",[]);a.markNeedsReauth("google","reconnect");
    expect(b.account("google")).toMatchObject({account:"b@example.test",state:"connected"});
    expect(b.service("google","gmail")).toMatchObject({scopes:[scope],enabled:{read:true,write:false,send:false},state:"connected"});
    a.markRevoked("google");expect(a.account("google")?.state).toBe("revoked");
    expect(legacy.account("google")?.state).toBe("connected");expect(b.service("google","gmail")?.enabled.read).toBe(true);
    expect(new ConnectorStore(db,now,b.accountId).account("google")?.account).toBe("b@example.test");
    expect(legacy.accounts("google").map(row=>row.accountId).sort()).toEqual([LEGACY_CONNECTOR_ACCOUNT_ID,a.accountId,b.accountId].sort());
    expect(()=>new ConnectorStore(db,now,"../../other")).toThrow(/identifier/);
    clearRestoredConnectors(db.sqlite);expect(legacy.accounts("google")).toEqual([]);expect(b.service("google","gmail")?.state).toBe("discovered");
  });
  it("migrates the existing connector rows transactionally with no copying to a new account",()=>{
    legacyTables();const legacy=new ConnectorStore(db,now),fresh=new ConnectorStore(db,now,newConnectorAccountId());
    expect(legacy.account("google")).toMatchObject({account:"legacy@example.test",state:"connected",authenticatedAt:new Date(now()).toISOString()});
    expect(legacy.service("google","gmail")).toMatchObject({state:"connected",connectedAt:new Date(now()).toISOString(),scopes:[scope],enabled:{read:true,write:false,send:false}});
    expect(legacy.accounts("google").map(row=>row.accountId)).toEqual([LEGACY_CONNECTOR_ACCOUNT_ID]);
    expect(fresh.service("google","gmail")?.state).toBe("discovered");expect(fresh.account("google")).toBeUndefined();
    expect(db.sqlite.prepare("SELECT name FROM sqlite_schema WHERE name LIKE 'connector_%_single_account'").all()).toEqual([]);
    expect(new ConnectorStore(db,now).account("google")?.account).toBe("legacy@example.test");
  });
  it("rolls back both tables if legacy migration cannot preserve a row",()=>{
    legacyTables();db.sqlite.exec("UPDATE connector_services SET state='unrecognized'");
    expect(()=>new ConnectorStore(db,now)).toThrow();
    expect(db.sqlite.prepare("SELECT account FROM connector_accounts").get()).toMatchObject({account:"legacy@example.test"});
    expect(db.sqlite.prepare("SELECT state FROM connector_services").get()).toMatchObject({state:"unrecognized"});
    expect(db.sqlite.prepare("PRAGMA table_info(connector_accounts)").all().some(row=>row.name==="account_id")).toBe(false);
    expect(db.sqlite.prepare("SELECT name FROM sqlite_schema WHERE name LIKE 'connector_%_single_account'").all()).toEqual([]);
  });
});

describe("account-scoped selections and grants",()=>{
  const date=()=>new Date(now());
  const input={agentId:"agent-fixture",connectorId:"google",serviceId:"gmail",capabilities:["read" as const]};
  it("keeps the same Drive file and agent grant independent across account instances",()=>{
    const a=newConnectorAccountId(),b=newConnectorAccountId();
    const pickedA=new PickedDriveFiles(db,now,a),pickedB=new PickedDriveFiles(db,now,b);
    const grantsA=new ConnectionGrants(db,date,undefined,a),grantsB=new ConnectionGrants(db,date,undefined,b);
    pickedA.pick({fileId:"shared-file",name:"A label"});
    const grantA=grantsA.grant(input);
    expect(pickedB.has("shared-file")).toBe(false);expect(grantsB.get(input.agentId,"google","gmail")).toBeUndefined();
    pickedB.pick({fileId:"shared-file",name:"B label"});const grantB=grantsB.grant(input);expect(grantB.id).not.toBe(grantA.id);
    expect(pickedA.get("shared-file")?.name).toBe("A label");expect(pickedB.get("shared-file")?.name).toBe("B label");
    grantsA.disable(input.agentId,"google","gmail");expect(grantsB.get(input.agentId,"google","gmail")?.enabled).toBe(true);
    expect(pickedA.clear()).toBe(1);expect(grantsA.revokeConnector("google")).toBe(1);
    expect(pickedB.has("shared-file")).toBe(true);expect(grantsB.get(input.agentId,"google","gmail")?.revokedAt).toBeUndefined();
    expect(grantsA.revokeAgent(input.agentId)).toBe(1);expect(grantsB.get(input.agentId,"google","gmail")?.revokedAt).toBeDefined();
    clearRestoredConnectionGrants(db.sqlite);clearRestoredPickedDriveFiles(db.sqlite);expect(grantsB.list()).toEqual([]);expect(pickedB.count()).toBe(0);
  });
  it("preserves legacy selections and grants only under the legacy account",()=>{
    db.sqlite.exec(`CREATE TABLE drive_picked_files (file_id TEXT PRIMARY KEY,name TEXT,mime_type TEXT,picked_at TEXT NOT NULL);
    CREATE TABLE connection_grants (id TEXT PRIMARY KEY,agent_id TEXT NOT NULL,agent_name TEXT,connector_id TEXT NOT NULL,service_id TEXT NOT NULL,capabilities TEXT NOT NULL,scopes TEXT NOT NULL,enabled INTEGER NOT NULL,workspace_key TEXT NOT NULL,created_at TEXT NOT NULL,updated_at TEXT NOT NULL,expires_at TEXT,revoked_at TEXT,UNIQUE(agent_id,connector_id,service_id));`);
    const at=date().toISOString();
    db.sqlite.prepare("INSERT INTO drive_picked_files VALUES(?,?,?,?)").run("legacy-file","Legacy label","text/plain",at);
    db.sqlite.prepare("INSERT INTO connection_grants VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)").run("legacy-grant",input.agentId,null,"google","gmail",'["read"]',JSON.stringify([scope]),1,workspaceKey(db),at,at,null,null);
    const id=newConnectorAccountId();
    expect(new PickedDriveFiles(db,now,id).has("legacy-file")).toBe(false);
    expect(new ConnectionGrants(db,date,undefined,id).get(input.agentId,"google","gmail")).toBeUndefined();
    expect(new PickedDriveFiles(db,now).get("legacy-file")).toEqual({fileId:"legacy-file",name:"Legacy label",mimeType:"text/plain",pickedAt:at});
    expect(new ConnectionGrants(db,date).get(input.agentId,"google","gmail")).toMatchObject({id:"legacy-grant",scopes:[scope],enabled:true});
  });
});
