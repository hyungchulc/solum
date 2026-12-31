import {describe,expect,it,vi} from "vitest";
import {snapshotChatMemory,checkedChatMemoryContext,decodeChatMemoryContext,ChatMemoryChanged} from "./chatMemory.js";
import {localContextIndices,generateAssistantReply} from "./modelRouter.js";
import type {MemoryHub} from "../memory/memoryHub.js";
import type {MemorySystemKind,MemorySearchHit} from "../types.js";

const instance="aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const hit=(path:string,overrides:Partial<MemorySearchHit>={}):MemorySearchHit=>({path,title:"Fixture",system:"memory-forest",layer:"stm",line:3,excerpt:"fixture memory",score:1,...overrides});
function fixture(found:MemorySearchHit[],kind:MemorySystemKind="memory-forest"){
 const status=vi.fn(async()=>({kind,currentRevision:"1"}));
 const search=vi.fn(async()=>found);
 const read=vi.fn(async(path:string,_start?:number,_end?:number)=>({path,content:"# Fixture\n\nActual local memory sentence.",totalLines:3,revision:"1"}));
 const hub={activeKind:kind,instance:()=>instance,changes:0,unavailableDir:()=>undefined,active:{status,search,read}};
 return {hub,typed:hub as unknown as MemoryHub,status,search,read};
}
describe("Home memory source snapshot",()=>{
 it("keeps validated logical sources from the same adapter; no embedding/model call",async()=>{
  const f=fixture([hit("04-stm/note.md"),hit("../secret.md"),hit("04-stm/other.md",{system:"llm-wiki"}),hit("04-stm/empty.md",{excerpt:" "}),hit("04-stm/invalid.md",{line:0})]);
  const got=await snapshotChatMemory(f.typed,"fixture",()=>false);
  expect(f.search).toHaveBeenCalledExactlyOnceWith("fixture",{limit:5});
  expect(got?.hits).toEqual([hit("04-stm/note.md")]);
  expect(got?.citations).toEqual([{system:"memory-forest",instance,path:"04-stm/note.md",line:3,title:"Fixture"}]);
  expect(got?.revision).toBe("1");
  expect(got?.current()).toBe(true);
  f.hub.changes++;
  expect(got?.current()).toBe(false);
 });
 it("reads only bounded neighboring lines of a returned source and nothing of another memory or of a page that is gone",async()=>{
  const f=fixture([hit("05-daily/2031-04-15.md",{layer:"daily",line:1}),hit("04-stm/decoy.md")]);
  const snapshot=await snapshotChatMemory(f.typed,"Fixture",()=>false,{layer:"daily"});
  expect(f.search).toHaveBeenCalledExactlyOnceWith("Fixture",{limit:5,layer:"daily"});
  expect(snapshot?.citations).toHaveLength(1);
  const source=snapshot!.citations[0]!;
  expect(await snapshot!.readSource({...source,path:"04-stm/decoy.md"})).toBeUndefined();
  expect(f.read).not.toHaveBeenCalled();
  expect(await snapshot!.readSource(source)).toEqual({startLine:1,endLine:3,text:"# Fixture\n\nActual local memory sentence."});
  expect(f.read).toHaveBeenCalledExactlyOnceWith("05-daily/2031-04-15.md",1,10);
  // Another page of the memory can have changed since. That is no reason not to read this one.
  f.read.mockResolvedValueOnce({path:source.path,content:"new",revision:"2",totalLines:1});
  expect(await snapshot!.readSource(source)).toEqual({startLine:1,endLine:1,text:"new"});
  f.read.mockRejectedValueOnce(Object.assign(new Error("gone"),{code:"ENOENT"}));
  expect(await snapshot!.readSource(source)).toBeUndefined();
  f.read.mockResolvedValueOnce({path:"04-stm/decoy.md",content:"other",revision:"1",totalLines:1});
  await expect(snapshot!.readSource(source)).rejects.toThrow("another page");
  f.hub.changes++;
  await expect(snapshot!.readSource(source)).rejects.toBeInstanceOf(ChatMemoryChanged);
 });
 it("never runs unapproved custom adapter; detects another registration, and goes on when only a page has changed",async()=>{
  const custom=fixture([], "custom:dummy");
  expect(await snapshotChatMemory(custom.typed,"fixture",()=>false)).toBeUndefined();
  expect(custom.status).not.toHaveBeenCalled();
  expect(custom.search).not.toHaveBeenCalled();
  const f=fixture([hit("04-stm/note.md")]);
  f.search.mockImplementationOnce(async()=>{f.hub.changes++;return [hit("04-stm/note.md")]});
  await expect(snapshotChatMemory(f.typed,"fixture",()=>false)).rejects.toBeInstanceOf(ChatMemoryChanged);
  const changed=fixture([hit("04-stm/note.md")]);
  changed.status.mockResolvedValueOnce({kind:"memory-forest",currentRevision:"1"}).mockResolvedValueOnce({kind:"memory-forest",currentRevision:"2"});
  expect((await snapshotChatMemory(changed.typed,"fixture",()=>false))?.hits).toHaveLength(1);
  // A search that fails while the memory is switched is the switch.
  f.search.mockImplementationOnce(async()=>{f.hub.changes++;throw new Error("closed")});
  await expect(snapshotChatMemory(f.typed,"fixture",()=>false)).rejects.toBeInstanceOf(ChatMemoryChanged);
 });
 it("validates saved metadata and refuses foreign/malformed refs",()=>{
  const first={system:"memory-forest",instance,path:"04-stm/note.md",line:3,title:"Fixture"};
  const valid={revision:"1",sources:[first]};
  expect(decodeChatMemoryContext(JSON.stringify(valid))).toEqual(valid);
  expect(checkedChatMemoryContext({...valid,sources:[{...first,path:"file:///private/file.md"}]})).toBeUndefined();
  expect(checkedChatMemoryContext({...valid,sources:[first,{...first,instance:"bbbbbbbb-bbbb-cccc-dddd-eeeeeeeeeeee"}]})).toBeUndefined();
  expect(decodeChatMemoryContext("broken")).toBeUndefined();
 });
 it("matches local answer top four, trimming and deduplicating first occurrence",async()=>{
  const context=["same fixture"," same fixture ","unrelated","fixture 2","fixture 3","fixture 4","fixture 5"];
  const indices=localContextIndices("fixture",context);
  expect(indices).toEqual([0,3,4,5]);
  const answer=await generateAssistantReply({modelId:"solum-local",message:"fixture",contextSnippets:context,recordStats:{total:0,tasks:0,projects:0,events:0}});
  expect(answer.reply).toBe(["From your workspace","",...indices.map(i=>"- "+context[i]!.trim())].join("\n"));
 });
});
