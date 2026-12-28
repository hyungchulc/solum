import type { MemoryBackendSummary } from './api'

/** Shared registry fixtures for desktop interaction tests. */
export function memoryBackendFixtures(): MemoryBackendSummary[] {
  return [['memory-forest','Memory Forest','/memory/forest'],['llm-wiki','LLM Wiki','/memory/wiki']].map(([id,name,rootDir],index)=>({
    id, schema:{id,name,description:'',version:'1.0.0',builtIn:true,supportedLayers:[index ? 'wiki' : 'mtm'],supportsHierarchy:true,supportsBacklinks:false,supportsMigration:true},
    status:{kind:id,rootDir,fileCount:index ? 3 : 12,pendingProposals:0,currentRevision:'revision-'+(index+1)},
    health:{status:'healthy',rootDir,fileCount:index ? 3 : 12,pendingProposals:0,currentRevision:'revision-'+(index+1),writable:true,lastCheckedAt:'2026-12-28T00:00:00Z'},
  }))
}
