import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agyQuota, codexQuota, refreshQuotaStatus } from "./quotaStatus.js";
import { runnable } from "../../../../scripts/testing/stand-in.mjs";

const now = new Date("2030-01-01T12:00:00Z");
const reset = now.getTime()/1000+3600;
const codex = { rateLimits:{ limitId:"codex", primary:{windowDurationMins:300,usedPercent:32,resetsAt:reset},secondary:{windowDurationMins:10080,usedPercent:71,resetsAt:reset} } };
const agy = { status:"SUCCESS", command:{ data:{groups:[{description:"Gemini models: Example",buckets:[{window:"weekly",remaining_fraction:0.45,reset_time:"2030-01-02T12:00:00Z"}]},{description:"Other Example",buckets:[{window:"5h",remaining_fraction:0.8}]}]} } };
describe("reported subscription quota",()=>{
  it("uses known durations, never assumes weekly or 5h position",()=>{
    expect(codexQuota(codex,now)).toMatchObject([{window:"five_hour",usedPct:32},{window:"seven_day",usedPct:71}]);
    expect(codexQuota({rateLimits:{primary:{windowDurationMins:10080,usedPercent:5}}},now)).toMatchObject([{window:"seven_day",usedPct:5}]);
    expect(codexQuota({rateLimits:{primary:{windowDurationMins:123,usedPercent:5}}},now)).toEqual([]);
    expect(codexQuota({rateLimits:{primary:{windowDurationMins:300,usedPercent:-1}}},now)).toEqual([]);
    expect(codexQuota({rateLimits:{limitId:"other",primary:{windowDurationMins:300,usedPercent:3}}},now)).toEqual([]);
  });
  it("takes the short name of an agy group beside its description, which stays what tells the groups apart",()=>{
    const named=(name:unknown)=>agyQuota({status:"SUCCESS",command:{data:{groups:[{name,description:"Models within this group: Example One, Example Two",buckets:[{window:"5h",remaining_fraction:0.5},{window:"weekly",remaining_fraction:0.25}]}]}}},now);
    expect(named("Example Models")).toMatchObject(["five_hour","seven_day"].map(window=>({window,group:"Models within this group: Example One, Example Two",groupName:"Example Models"})));
    for (const name of [undefined,"","  ",7,"two\nlines","<b>bold</b>"]) { const rows=named(name); expect(rows).toHaveLength(2); for (const row of rows) expect(row).not.toHaveProperty("groupName"); }
  });
  it("keeps distinct agy groups and reports remaining fraction accurately",()=>{
    expect(agyQuota(agy,now)).toMatchObject([{group:"Gemini models: Example",window:"seven_day",usedPct:55},{group:"Other Example",window:"five_hour",usedPct:20}]);
    expect(agyQuota({...agy,status:"ERROR"},now)).toEqual([]);
    expect(agyQuota({status:"SUCCESS",command:{data:{groups:[{description:"invalid\nname",buckets:[{window:"5h",remaining_fraction:0.5}]}]}}},now)).toEqual([]);
  });
  it("never invents a reached or reset state from a percentage alone",()=>{
    const [row]=codexQuota({rateLimits:{primary:{windowDurationMins:300,usedPercent:100}}},now);
    expect(row).toMatchObject({usedPct:100,reached:false,over:false});
    expect(row).not.toHaveProperty("resetsAt");
  });
  const dirs:string[]=[]; const oldPath=process.env.PATH;
  afterEach(()=>{process.env.PATH=oldPath; for(const d of dirs.splice(0))rmSync(d,{recursive:true,force:true, maxRetries: 10});});
  it("only launches fixed status/read operations, no sessions/prompts, captures no account fields",async()=>{
    const dir=mkdtempSync(join(tmpdir(),"quota-fake-"));dirs.push(dir);
    process.env.PATH=dir;
    const install=(model:string,body:string)=>{const path=join(dir,model);writeFileSync(path,"#!"+process.execPath+"\n"+body);runnable(path);};
    install("codex", `
      const args=process.argv.slice(2).join(" ");
      if(args==="login status") process.exit(0);
      if(!args.startsWith("app-server --listen stdio:// -c features.")) process.exit(9);
      require("node:readline").createInterface({input:process.stdin}).on("line",line=>{
        const m=JSON.parse(line);
        if(m.method==="initialize")console.log(JSON.stringify({id:1,result:{userAgent:"fake"}}));
        else if(m.method==="account/rateLimits/read")console.log(JSON.stringify({id:2,result:${JSON.stringify({...codex,accountId:"PRIVATE"})}}));
        else if(m.method==="account/read")console.log(JSON.stringify({id:m.id,result:{account:{type:"chatgpt",email:"PRIVATE@example.com",planType:"plus"},userId:"PRIVATE-user"}}));
        else if(m.method!=="initialized")process.exit(9);
      });`);
    install("agy", `const args=process.argv.slice(2).join(" ");if(args==="login --status")process.exit(0);if(args!=="usage --json")process.exit(9);console.log(${JSON.stringify(JSON.stringify(agy))});`);
    install("claude", `require("node:fs").appendFileSync(${JSON.stringify(join(dir,"claude-started"))},"x");process.exit(process.argv.slice(2).join(" ")==="auth status"?0:9)`);
    install("grok", 'process.exit(1)');
    const results=await refreshQuotaStatus();
    expect(results.find(x=>x.model==="codex")).toMatchObject({supported:true,signedIn:true,readings:[{window:"five_hour",usedPct:32},{window:"seven_day",usedPct:71}]});
    expect(results.find(x=>x.model==="agy")).toMatchObject({supported:true,signedIn:true,readings:[{window:"seven_day"},{window:"five_hour"}]});
    // It is signed in and does not know the question. That is a failed check, and what it reported with its answers still counts.
    expect(results.find(x=>x.model==="claude")).toMatchObject({supported:false,signedIn:true,failed:true,readings:[]});
    expect(results.find(x=>x.model==="grok")).toMatchObject({signedIn:null,failed:true,readings:[]});
    expect(JSON.stringify(results)).not.toContain("PRIVATE");
    const some=await refreshQuotaStatus(undefined,{only:["codex","agy"]});
    expect(some.map(x=>x.model)).toEqual(["codex","agy"]);
    expect(some.every(x=>x.signedIn===true&&x.supported&&x.readings.length&&x.whole)).toBe(true);
    expect(readFileSync(join(dir,"claude-started"),"utf8")).toBe("xx");
  });
});
