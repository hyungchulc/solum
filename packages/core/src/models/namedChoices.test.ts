import { expect,it } from "vitest";
import { namedChoice,parseCodexCatalog } from "./namedChoices.js";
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
 expect(namedChoice("claude/fable")).toBeUndefined();
 expect(namedChoice("codex/gpt-fixture/fast/extra")).toBeUndefined();
});
