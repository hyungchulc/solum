import type { AgentServiceInfo } from "../types.js";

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

export function getDefaultAgentServices(mcpEndpointUrl: string): AgentServiceInfo[] {
  const defaults = { connected: false, enabled: false, provenanceRequired: true };
  return [
    {
      ...defaults, id: "grok-bot", name: "Grok Bot", kind: "mcp-client",
      description: "Connect to Solum over MCP. An optional Tailscale SSH bridge supports a remote VM.",
      configHint: JSON.stringify(generateGrokBotMcpConfig(mcpEndpointUrl), null, 2),
    },
    {
      ...defaults, id: "meta-muse", name: "Meta Muse", kind: "webhook",
      description: "Relay approved requests to a Muse agent.",
      configHint: "Provide the agent bridge webhook URL and authentication settings.",
    },
    {
      ...defaults, id: "pickle", name: "Pickle", kind: "phone-agent",
      description: "Delegate phone calls and errands with direct user authorization.",
      configHint: "Connect the phone agent and require user_direct provenance for each request.",
    },
    {
      ...defaults, id: "generic-mcp", name: "Generic MCP / Webhook", kind: "generic",
      description: "Connect an external agent through MCP or an HTTP webhook.",
      configHint: "Provide the endpoint URL and authentication settings.",
    },
  ];
}
