import {describe,expect,it} from "vitest";
import {parseHomeReadCall} from "./homeReadTools.js";
describe("bounded LLM Home commands",()=>{
  it("accepts only known read tools and bounded valid filters",()=>{
    expect(parseHomeReadCall('{"tool":"search_records","query":"","type":"meeting","since":"2031-04-01"}')).toMatchObject({tool:"search_records",query:"",filters:{type:"event",meeting:true,since:"2031-04-01"}});
    expect(parseHomeReadCall('{"tool":"search_records","query":""}')).toBeNull();
    expect(parseHomeReadCall('{"tool":"search_memory","query":"  " }')).toBeNull();
    expect(parseHomeReadCall('{"tool":"search_records","query":"x","since":"2031-02-30"}')).toBeNull();
    expect(parseHomeReadCall('{"tool":"search_records","query":"x","type":"unknown"}')).toBeNull();
    expect(parseHomeReadCall('{"tool":"search_records","query":"x","path":"/tmp"}')).toBeNull();
    expect(parseHomeReadCall('{"tool":"search_memory","query":"x","destination":"remote"}')).toBeNull();
    expect(parseHomeReadCall('{"tool":"execute","query":"x"}')).toBeNull();
    expect(parseHomeReadCall('{"tool":"create_dashboard","title":"unsafe"}')).toBeNull();
    expect(parseHomeReadCall('{"tool":"create_dashboard"}')).toEqual({tool:"create_dashboard"});
    expect(parseHomeReadCall('{"done":true}')).toBeNull();
    expect(parseHomeReadCall('{"tool":"search_memory","query":"'+ "X".repeat(401)+'"}')).toBeNull();
  });
});
