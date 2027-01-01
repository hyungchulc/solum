import {describe,expect,it} from "vitest";
import {parseHomeReadCall,parseHomeAnswer,requestsTaskConsideration} from "./homeReadTools.js";
describe("bounded LLM Home commands",()=>{
  it("accepts inert direct reply and only exact parameterless separate Task consideration",()=>{
    expect(parseHomeAnswer('{"answer":"Fixture answer"}')).toBe("Fixture answer");
    expect(parseHomeAnswer('{"answer":"answer","tool":"plan_task"}')).toBeUndefined();
    expect(parseHomeAnswer('{"answer":" "}')).toBeUndefined();
    expect(parseHomeAnswer('not JSON')).toBeUndefined();
    expect(requestsTaskConsideration('{"tool":"consider_task"}')).toBe(true);
    expect(requestsTaskConsideration('{"tool":"consider_task","workers":[]}')).toBe(false);
    expect(requestsTaskConsideration('{"tool":"plan_task"}')).toBe(false);
  });
  it("accepts only known read tools and bounded valid filters",()=>{
    expect(parseHomeReadCall('{"tool":"search_records","query":"","type":"meeting","since":"2031-04-01"}')).toMatchObject({tool:"search_records",query:"",filters:{type:"event",meeting:true,since:"2031-04-01"}});
    expect(parseHomeReadCall('{"tool":"search_records","query":""}')).toBeNull();
    expect(parseHomeReadCall('{"tool":"search_memory","query":"  " }')).toBeNull();
    expect(parseHomeReadCall('{"tool":"search_memory","query":"Welcome","layer":"daily"}')).toEqual({tool:"search_memory",query:"Welcome",layer:"daily"});
    expect(parseHomeReadCall('{"tool":"search_memory","query":"Welcome","layer":"private"}')).toBeNull();
    expect(parseHomeReadCall('{"tool":"read_memory","source":"M1"}')).toEqual({tool:"read_memory",source:"M1"});
    for(const source of ["R1","M0","M6","../secret.md","/etc/passwd"])expect(parseHomeReadCall(JSON.stringify({tool:"read_memory",source}))).toBeNull();
    expect(parseHomeReadCall('{"tool":"read_memory","source":"M1","path":"../secret.md"}')).toBeNull();
    expect(parseHomeReadCall('{"tool":"search_records","query":"x","since":"2031-02-30"}')).toBeNull();
    expect(parseHomeReadCall('{"tool":"search_records","query":"x","type":"unknown"}')).toBeNull();
    expect(parseHomeReadCall('{"tool":"search_records","query":"x","path":"/tmp"}')).toBeNull();
    expect(parseHomeReadCall('{"tool":"search_memory","query":"x","destination":"remote"}')).toBeNull();
    expect(parseHomeReadCall('{"tool":"execute","query":"x"}')).toBeNull();
    expect(parseHomeReadCall('{"tool":"create_dashboard","title":"unsafe"}')).toBeNull();
    expect(parseHomeReadCall('{"tool":"create_dashboard"}')).toEqual({tool:"create_dashboard"});
    expect(parseHomeReadCall('{"needsWeb":true}')).toEqual({tool:"needs_web"});
    expect(parseHomeReadCall('{"needsWeb":true,"query":"do not send"}')).toBeNull();
    expect(parseHomeReadCall('{"done":true}')).toBeNull();
    expect(parseHomeReadCall('{"tool":"search_memory","query":"'+ "X".repeat(401)+'"}')).toBeNull();
  });
});
