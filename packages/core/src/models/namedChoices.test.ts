import { expect,it,vi } from "vitest";
import {chmodSync,mkdirSync,mkdtempSync,readFileSync,symlinkSync,writeFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import { askModel } from "./providers.js";
import { namedChoice,parseCodexCatalog,parseClaudeHelp,parseAgyModels,agyCatalogSupported,namedModelRows,providerCatalog } from "./namedChoices.js";
import { removeProgram, runnable } from "../../../../scripts/testing/stand-in.mjs";
it("selects only uniquely listed safe catalog slugs and known advertised levels and modes",()=>{
 const base={visibility:"list",supported_reasoning_levels:[{effort:"low"},{effort:"high"},{effort:"arbitrary"}]};
 expect(parseCodexCatalog({models:[
   {...base,slug:"gpt-fixture",service_tiers:[{id:"priority"}]},
   {...base,slug:"foreign/fixture",service_tiers:[{id:"priority"}]},
   {...base,slug:"--bad"},{...base,slug:"hidden",visibility:"hide"},
   {...base,slug:"duplicate"},{...base,slug:"duplicate"},
   {...base,slug:"normal",service_tiers:[{id:"not-a-tier",name:"Fast"}]},
 ]})).toEqual([
   {provider:"codex",model:"gpt-fixture",efforts:["low","high"]},
   {provider:"codex",model:"gpt-fixture",efforts:["low","high"],serviceTier:"fast"},
   {provider:"codex",model:"normal",efforts:["low","high"]},
 ]);
 expect(namedChoice("claude/fable")).toEqual({provider:"claude",model:"fable"});
 expect(namedChoice("claude/not-documented")).toBeUndefined();
 expect(namedChoice("codex/gpt-fixture/fast/extra")).toBeUndefined();
});


const CLAUDE_HELP="  --effort <level>                      Effort level for the current session\n                                        (low, medium, high, xhigh, max)\n  --model <model>                       Model for the current session. Use an\n                                        alias for the latest model (e.g.\n                                        'fable', 'opus', or 'sonnet') or a\n                                        model's full name.\n  --other                               Example: 'haiku'";
const AGY_HELP="  --effort                        Reasoning effort (none|low|medium|high|xhigh|max)\n  --model                         Model for the current CLI session\n  models          List available models";
it("reads advertised Claude aliases from their own help declaration, no invented generations or aliases",()=>{
  expect(parseClaudeHelp(CLAUDE_HELP).map(row=>[row.model,row.efforts])).toEqual([
    ["fable",["low","medium","high","xhigh","max"]],["opus",["low","medium","high","xhigh","max"]],["sonnet",["low","medium","high","xhigh","max"]],
  ]);
  expect(parseClaudeHelp("Examples for --model: 'fable'")).toEqual([]);
  expect(parseClaudeHelp(CLAUDE_HELP.replace("'sonnet'","'sonnet', 'haiku'")).map(row=>row.model)).toContain("haiku");
});
it("advertises AGY only with its own model flag and read-only catalog command, preserving exact listed effort slugs",()=>{
  expect(agyCatalogSupported(AGY_HELP)).toBe(true);
  expect(agyCatalogSupported("  --model   Model\n  Examples: models")).toBe(false);
  expect(parseAgyModels("gemini-fixture-low\tGemini Fixture (Low)\nclaude-fixture-high\tClaude Fixture (High)\n--unsafe\tBad\nforeign/model\tBad\ndup\tOne\ndup\tTwo\nname\t<script>\n")).toEqual([
    {provider:"agy",model:"gemini-fixture-low",label:"Gemini Fixture (Low)",efforts:[]},
    {provider:"agy",model:"claude-fixture-high",label:"Claude Fixture (High)",efforts:[]},
  ]);
});
it("uses fixed synthetic metadata commands, gates AGY before onboarding and invalidates changed executables",async()=>{
 const dir=mkdtempSync(join(tmpdir(),"solum-catalog-fixture-"));const calls=join(dir,"calls");
 const install=(id:string,body:string)=>{const path=join(dir,id);writeFileSync(path,`#!${process.execPath}\nconst fs=require("node:fs");const args=process.argv.slice(2);fs.appendFileSync(${JSON.stringify(calls)},JSON.stringify([process.argv[1],args])+"\\n");${body}`);runnable(path);};
 vi.stubEnv("PATH",dir);
 try{
   install("claude",`if(args.join(" ")==="--help")console.log(${JSON.stringify(CLAUDE_HELP)});else process.exit(2);`);
   install("agy",`if(args.join(" ")==="--help")console.error(${JSON.stringify(AGY_HELP)});else if(args.join(" ")==="models")console.log("gemini-fixture-low\\tGemini Fixture (Low)");else process.exit(2);`);
   const models=[{id:"claude",name:"Claude",kind:"cli" as const,available:true,note:"",takesModel:true},{id:"agy",name:"Gemini",kind:"cli" as const,available:true,note:"",takesModel:true}];
   expect((await namedModelRows(models)).map(row=>row.id)).toEqual(["claude/fable","claude/opus","claude/sonnet"]);
   expect(readFileSync(calls,"utf8")).not.toContain("/agy");
   expect((await namedModelRows(models,{includeAccountCatalogs:true})).map(row=>row.id)).toEqual(["claude/fable","claude/opus","claude/sonnet","agy/gemini-fixture-low"]);
   const first=readFileSync(calls,"utf8");expect(first).toContain('["models"]');
   await namedModelRows(models,{includeAccountCatalogs:true});
   expect(readFileSync(calls,"utf8")).toBe(first); // fresh metadata cached, no repeated CLI
   install("agy",`if(args.join(" ")==="--help")console.error(${JSON.stringify(AGY_HELP)});else if(args.join(" ")==="models")console.log("gemini-fixture-high\\tGemini Fixture (High)");else process.exit(2);`);
   expect((await providerCatalog("agy",true)).map(row=>row.model)).toEqual(["gemini-fixture-high"]);
 }finally{vi.unstubAllEnvs();rmSync(dir,{recursive:true,force:true, maxRetries: 10});}
});

it.skipIf(process.platform==="win32")("starts a program of Volta or mise by its own name, because all of them are links to one file that looks at the name",async()=>{
 const dir=mkdtempSync(join(tmpdir(),"solum-shim-fixture-")),bin=join(dir,"bin"),tools=join(dir,"tools");
 mkdirSync(bin);mkdirSync(tools);
 const put=(path:string,text:string)=>{writeFileSync(path,text);chmodSync(path,0o755);};
 put(join(bin,"volta-shim"),`#!/bin/sh\nname=\${0##*/}\n[ "$name" = volta-shim ] && { echo "Volta error: 'volta-shim' should not be called directly." >&2; exit 126; }\nexec "${tools}/$name" "$@"\n`);
 symlinkSync("volta-shim",join(bin,"claude"));
 put(join(tools,"claude"),`#!${process.execPath}\nconst args=process.argv.slice(2);if(args.join(" ")==="--help")console.log(${JSON.stringify(CLAUDE_HELP)});else{require("node:fs").readFileSync(0);console.log(JSON.stringify({type:"result",is_error:false,result:"from "+args[args.indexOf("--model")+1]}));}`);
 vi.stubEnv("PATH",[bin,"/usr/bin","/bin"].join(":"));
 try{
   expect((await providerCatalog("claude")).map(row=>row.model)).toEqual(["fable","opus","sonnet"]);
   expect((await askModel("claude/opus",{system:"",prompt:"hello"})).text).toBe("from opus");
 }finally{vi.unstubAllEnvs();rmSync(dir,{recursive:true,force:true});}
});

it("keeps names through a failed metadata read only for the same display and executable",async()=>{
  const dir=mkdtempSync(join(tmpdir(),"solum-quiet-catalog-")), program=join(dir,"claude");
  const fixture=(body:string)=>runnable(program,`#!${process.execPath}\n${body}`);
  const clock=vi.spyOn(performance,"now").mockReturnValue(1000);
  const displayScope={};
  vi.stubEnv("HOME",dir);vi.stubEnv("USERPROFILE",dir);vi.stubEnv("PATH",dir);
  try {
    fixture(`if(require("node:fs").existsSync(${JSON.stringify(join(dir,"offline"))}))process.exit(1);console.log(${JSON.stringify(CLAUDE_HELP)});`);
    const list=()=>providerCatalog("claude",true,"claude",displayScope);
    const initial=await list();
    expect(initial.map(row=>row.model)).toContain("opus");
    writeFileSync(join(dir,"offline"),"");
    clock.mockReturnValue(301_001);
    expect(await list()).toEqual(initial);
    expect(await providerCatalog("claude",true,"claude",{})).toEqual([]);
    expect(await providerCatalog("claude",true)).toEqual([]);
    expect(await list()).toEqual(initial);
    const replacement=fixture("process.exit(1);");
    expect(await list()).toEqual([]);
    removeProgram(replacement);
    expect(await list()).toEqual([]);
  } finally {
    clock.mockRestore();vi.unstubAllEnvs();rmSync(dir,{recursive:true,force:true,maxRetries:10});
  }
});
