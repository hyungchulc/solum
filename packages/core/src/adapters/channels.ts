import type { ChannelAdapterInfo } from "../types.js";

export interface ChannelAdapterConfig {
  id: ChannelAdapterInfo["id"];
  enabled: boolean;
  config: Record<string, string>;
}

export function getDefaultChannelAdapters(): ChannelAdapterInfo[] {
  const defaults = { configured: false, enabled: false };
  return [
    {
      ...defaults, id: "telegram", name: "Telegram", protocol: "Telegram Bot API",
      docsUrl: "https://core.telegram.org/bots/api", requiredConfig: ["botToken", "chatId"],
      statusNote: "Configure a bot token and destination chat.",
    },
    {
      ...defaults, id: "slack", name: "Slack", protocol: "Slack Web API / Socket Mode",
      docsUrl: "https://docs.slack.dev/apis/", requiredConfig: ["botToken", "channelId"],
      statusNote: "Socket Mode also requires an app-level token.",
    },
    {
      ...defaults, id: "whatsapp", name: "WhatsApp", protocol: "WhatsApp Cloud API",
      docsUrl: "https://developers.facebook.com/docs/whatsapp/cloud-api/",
      requiredConfig: ["accessToken", "phoneNumberId"],
      statusNote: "Connect a WhatsApp Business phone number.",
    },
    {
      ...defaults, id: "imessage", name: "iMessage", protocol: "Local macOS bridge",
      docsUrl: "https://support.apple.com/guide/messages/welcome/mac", requiredConfig: ["bridgeUrl"],
      statusNote: "Requires a separately configured local bridge with Messages access.",
    },
  ];
}
