import { prepareAnswerDiagnostic, type DiagnosticOptions } from "./answerDiagnostic.js";
import { readBenchmarkJson } from "./retrievalBenchmark.js";

const USAGE = "Usage: node packages/core/dist/benchmarks/runAnswerDiagnostic.js prepare <LongMemEval.json> [--limit=N] [--mode=keyword|hybrid] [--max-context-chars=N]\n       node packages/core/dist/benchmarks/runAnswerDiagnostic.js grade <LongMemEval.json> <responses.json> [same options]";
async function main() {
  const [action, file, ...rest] = process.argv.slice(2);
  if ((action!=="prepare"&&action!=="grade")||!file||file.startsWith("--")) throw new Error(USAGE);
  const responseFile=action==="grade"?rest.shift():undefined;
  if(action==="grade"&&(!responseFile||responseFile.startsWith("--"))) throw new Error(USAGE);
  const options:DiagnosticOptions={limit:10,mode:"hybrid",maxContextChars:12_000}, seen=new Set<string>();
  for(const arg of rest) {
    const [name,value]=arg.split("=");
    if(!name||seen.has(name)) throw new Error("Duplicate option.");
    seen.add(name);
    if(name==="--limit"&&/^[1-9]\d*$/.test(value??"")) options.limit=Number(value);
    else if(name==="--max-context-chars"&&/^[1-9]\d*$/.test(value??"")) options.maxContextChars=Number(value);
    else if(name==="--mode"&&(value==="keyword"||value==="hybrid")) options.mode=value;
    else throw new Error("Unknown or invalid option.");
    if(arg!==name+"="+value) throw new Error("Invalid option.");
  }
  const {raw,sha256}=await readBenchmarkJson(file);
  const plan=await prepareAnswerDiagnostic(raw,options);
  if(action==="prepare") {
    process.stdout.write(JSON.stringify({...plan.bundle,datasetSha256:sha256},null,2)+"\n");
    return;
  }
  const responses=await readBenchmarkJson(responseFile!,8*1024*1024);
  const input=responses.raw as {schemaVersion?:unknown;datasetSha256?:unknown};
  if(input?.schemaVersion!==1||input.datasetSha256!==sha256) throw new Error("Responses must use the same dataset hash and schema version as the preparation.");
  const result=plan.grade(responses.raw);
  process.stdout.write(JSON.stringify({...result,datasetSha256:sha256,options},null,2)+"\n");
}
main().catch((error:unknown)=>{
  process.stderr.write((error instanceof Error?error.message:"Answer diagnostic failed.")+"\n");process.exitCode=1;
});
