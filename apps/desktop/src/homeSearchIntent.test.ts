import {describe,expect,it} from "vitest"
import {makeComposerSearchAttachment,keepComposerSearchAttachment,type HomeSearchIntent} from "./homeSearchIntent"
import type {LocalSearchSnapshot} from "./api"
const snapshot:LocalSearchSnapshot={sessionId:"session-1",workspaceKey:"workspace-a",query:"nightjar fixture",filters:{type:"note"},
  records:[{recordId:"note-1",title:"Synthetic title",type:"note",at:"2030-01-01T00:00:00Z",excerpt:"Synthetic private excerpt",inText:true,score:1}],
  memory:{system:"memory-forest",instance:"example",hits:[],skipped:false},createdAt:"2030-01-01T00:00:00Z"}
const intent:HomeSearchIntent={query:snapshot.query,workspaceKey:snapshot.workspaceKey,requestId:1,sessionId:snapshot.sessionId,continueInChat:true}
describe("explicit composer search context",()=>{
  it("binds only a verified handoff, stores opaque identity/counts rather than source text",()=>{
    const attachment=makeComposerSearchAttachment(intent,snapshot,"workspace-a")
    expect(attachment).toEqual({sessionId:"session-1",workspaceKey:"workspace-a",query:"nightjar fixture",requestId:1,recordCount:1,memoryCount:0})
    expect(JSON.stringify(attachment)).not.toContain("private excerpt")
    expect(makeComposerSearchAttachment({...intent,query:"",resultQuery:snapshot.query},snapshot,"workspace-a")).toEqual(attachment)
  })
  it("rejects changed draft, applied query, unrelated session, workspace, or non-explicit handoff",()=>{
    for(const changed of [{draftQuery:"changed"},{query:"changed"},{resultQuery:"changed"},{sessionId:"other"},{workspaceKey:"other"},{continueInChat:false}])
      expect(makeComposerSearchAttachment({...intent,...changed},snapshot,"workspace-a")).toBeUndefined()
    expect(makeComposerSearchAttachment(intent,snapshot,"workspace-b")).toBeUndefined()
    expect(makeComposerSearchAttachment(intent,{...snapshot,workspaceKey:"workspace-b"},"workspace-a")).toBeUndefined()
  })
  it("invalidates on the first different edit and cannot resurrect when edited back",()=>{
    let attachment=makeComposerSearchAttachment(intent,snapshot,"workspace-a")
    expect(keepComposerSearchAttachment(attachment,"  nightjar fixture  ","workspace-a")).toBe(attachment)
    attachment=keepComposerSearchAttachment(attachment,"nightjar fixture changed","workspace-a")
    expect(attachment).toBeUndefined()
    expect(keepComposerSearchAttachment(attachment,"nightjar fixture","workspace-a")).toBeUndefined()
    expect(keepComposerSearchAttachment(makeComposerSearchAttachment(intent,snapshot,"workspace-a"),"nightjar fixture","workspace-b")).toBeUndefined()
  })
})
