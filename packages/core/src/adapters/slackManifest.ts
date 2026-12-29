/**
 * What the user pastes into Slack to make the app. https://docs.slack.dev/reference/app-manifest/
 *
 * `im:history` hands over and reads direct messages with the app, `im:read` says whose chat it is, `chat:write` answers. Without
 * the messages tab nobody could write to the app. Channels, names and files stay out of reach.
 */
export const SLACK_MANIFEST = {
  display_information: { name: "Solum", description: "Answers you in direct messages, from your own computer." },
  features: {
    app_home: { home_tab_enabled: false, messages_tab_enabled: true, messages_tab_read_only_enabled: false },
    bot_user: { display_name: "Solum", always_online: false },
  },
  oauth_config: { scopes: { bot: ["chat:write", "im:history", "im:read"] } },
  settings: {
    event_subscriptions: { bot_events: ["message.im"] },
    interactivity: { is_enabled: false },
    org_deploy_enabled: false,
    socket_mode_enabled: true,
    token_rotation_enabled: false,
  },
};
