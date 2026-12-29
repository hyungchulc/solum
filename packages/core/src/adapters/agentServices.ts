import type { AgentServiceInfo } from "../types.js";
import type { InboxAgent, InboxKind } from "./agentInbox.js";

/** Where the VM of the bridge finds Solum on itself, so that it does not get in the way of a Solum there. */
export const BRIDGE_PORT = 47822;

/** The address that an agent uses: the one here, or the one on a VM where a tunnel to it ends. */
export function agentEndpoint(mcpEndpointUrl: string, bridge: boolean): string {
  const url = new URL(mcpEndpointUrl);
  if (bridge) url.port = String(BRIDGE_PORT);
  return url.href;
}

/** To run on the VM. The user puts in their own name and the address of this computer. */
export const bridgeCommand = (mcpEndpointUrl: string) => `ssh -N -L 127.0.0.1:${BRIDGE_PORT}:127.0.0.1:${new URL(mcpEndpointUrl).port} user@solum-host`;

export function generateGrokBotMcpConfig(mcpEndpointUrl: string) {
  return { mcpServers: { solum: { type: "http", url: mcpEndpointUrl } } };
}

export const AGENT_CHECK_IN_MS=15*60_000;
type AgentSight=Pick<InboxAgent,"kind"|"token"|"lastSeenAt">&Partial<Pick<InboxAgent,"tokenMadeAt">>;

/** A historical check-in is not an open session. In particular the previous token is not the current one. */
export function inboxSight(kind:InboxKind,agents:readonly AgentSight[],open:boolean,now=Date.now()){
  const rows=agents.filter(agent=>agent.kind===kind),active=rows.filter(agent=>agent.token==="active");
  const valid=active.map(agent=>{
    const last=Date.parse(agent.lastSeenAt??""),made=agent.tokenMadeAt?Date.parse(agent.tokenMadeAt):-Infinity;
    return Number.isFinite(last)&&last>=made&&last<=now?last:NaN;
  }).filter(Number.isFinite);
  const seen=valid.length>0,recent=seen&&valid.some(last=>now-last<=AGENT_CHECK_IN_MS);
  const status:NonNullable<AgentServiceInfo["status"]>=!rows.length?"not-registered":!active.length?"no-token":!open?"inbox-closed":recent?"seen-recently":seen?"seen-before":"not-seen";
  return {configured:rows.length>0,connected:open&&recent,previouslySeen:seen&&(!open||!recent),status,enabled:open&&active.length>0};
}

export function getDefaultAgentServices(_mcpEndpointUrl: string,{agents=[],inboxOpen=false,now=Date.now()}:{agents?:readonly AgentSight[];inboxOpen?:boolean;now?:number}={}): AgentServiceInfo[] {
  const defaults = { connected: false, enabled: false, provenanceRequired: true };
  const inbox=(id:"pickle"|"muse"|"generic-mcp",kind:InboxKind,name:string,description:string):AgentServiceInfo=>{
    const {connected,enabled,status}=inboxSight(kind,agents,inboxOpen,now);
    return {...defaults,id,name,kind:"inbox",route:"scoped-inbox",connected,enabled,status,description,configHint:"Register the agent in the scoped inbox below. An authenticated check-in is not proof of a live session."};
  };
  return [
    inbox("pickle","pickle","Pickle","Pickle supports scheduling; Solum provides a scoped inbox setup guide, not a verified provider API."),
    inbox("muse","muse","Meta Muse","Muse supports user-created connectors; Solum provides a scoped inbox setup guide, not a verified provider API."),
    inbox("generic-mcp","other","Custom HTTPS / MCP","Register your own HTTPS or MCP agent. It can access only its assigned inbox tasks."),
    {...defaults,id:"dots",name:"ChatGPT Dots",kind:"manual",route:"manual-email",status:"unavailable",
      description:"Dots accepts tasks by owner email. Solum has no verified direct Dots API or automatic email handoff.",configHint:"No sign-in or message is sent by Solum."},
    {...defaults,id:"grok-bot",name:"Grok Bot",kind:"mcp-client",route:"unverified",status:"unavailable",
      description:"No verified Grok Bot-specific connection. A generic MCP or SSH bridge is not a Grok account connection.",configHint:"No sign-in or message is sent by Solum."},
  ];
}
