import type { AgentServiceInfo } from "../types.js";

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
