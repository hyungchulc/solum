import {describe,expect,it} from "vitest";
import {AGENT_CHECK_IN_MS,getDefaultAgentServices,inboxSight,inboxStage} from "./agentServices.js";
const now=Date.parse("2030-01-02T03:04:05Z");
const time=(delta:number)=>new Date(now+delta).toISOString();
describe("cloud agent registry",()=>{
  it("distinguishes supported scoped registration from unsupported provider-signed connections",()=>{
    const rows=getDefaultAgentServices("http://127.0.0.1:47821/mcp",{now});
    expect(rows.map(({id,route,status,connected,enabled})=>[id,route,status,connected,enabled])).toEqual([
      ["pickle","scoped-inbox","not-registered",false,false],["muse","scoped-inbox","not-registered",false,false],
      ["generic-mcp","scoped-inbox","not-registered",false,false],["dots","manual-email","unavailable",false,false],
      ["grok-bot","unverified","unavailable",false,false],
    ]);
    expect(JSON.stringify(rows)).not.toContain("127.0.0.1");
  });
  it("separates observed current-token check-in, old or future evidence, and closed or revoked tokens",()=>{
    const current={kind:"pickle" as const,token:"active" as const,tokenMadeAt:time(-2*AGENT_CHECK_IN_MS),lastSeenAt:time(-1)};
    expect(inboxSight("pickle",[current],true,now)).toMatchObject({status:"seen-recently",connected:true,enabled:true});
    expect(inboxSight("pickle",[current],false,now)).toMatchObject({status:"inbox-closed",connected:false,previouslySeen:true});
    expect(inboxSight("pickle",[{...current,lastSeenAt:time(-AGENT_CHECK_IN_MS-1)}],true,now)).toMatchObject({status:"seen-before",connected:false,previouslySeen:true});
    expect(inboxSight("pickle",[{...current,tokenMadeAt:time(0)}],true,now)).toMatchObject({status:"not-seen",connected:false,previouslySeen:false});
    expect(inboxSight("pickle",[{...current,lastSeenAt:time(1)}],true,now)).toMatchObject({status:"not-seen",connected:false});
    expect(inboxSight("pickle",[{...current,token:"revoked"}],true,now)).toMatchObject({status:"no-token",connected:false,enabled:false});
    expect(inboxSight("muse",[current],true,now)).toMatchObject({status:"not-registered",connected:false});
  });
  it("says how far an agent has got only from what it did with the token of now (#487)",()=>{
    const made={token:"active" as const,tokenMadeAt:time(-10*AGENT_CHECK_IN_MS)},seen={...made,lastSeenAt:time(-1)},took={...seen,lastClaimAt:time(-2)},answered={...took,lastDoneAt:time(-1)};
    expect([made,seen,took,answered].map(agent=>inboxStage(agent,now))).toEqual(["token","seen","took","answered"].map(stage=>({stage,quiet:false})));
    // Quiet is no step back, and nobody who has never come is quiet.
    expect(inboxStage({...answered,lastSeenAt:time(-AGENT_CHECK_IN_MS-1)},now)).toEqual({stage:"answered",quiet:true});
    expect(inboxStage({...answered,tokenMadeAt:time(0)},now)).toEqual({stage:"token",quiet:false});
    expect(inboxStage({...seen,lastClaimAt:time(1),lastDoneAt:"broken"},now)).toEqual({stage:"seen",quiet:false});
    for(const token of ["revoked","restored"] as const) expect(inboxStage({...answered,token},now)).toEqual({stage:"no-token",quiet:false});
  });
});
