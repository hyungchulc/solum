export interface CallApp {
  id: string;
  name: string;
  /** The program itself, and with a dot behind it the helpers that it starts. */
  bundles: readonly string[];
  /** It also uses the microphone for other things, such as a search by voice, so nothing begins by itself for it. */
  browser?: true;
}
/**
 * Whose use of the microphone may be a call, in this order when there are several. Safari is not in it: its pages use the microphone in a
 * process that also serves other apps, Solum among them, so nobody can tell whose it is.
 */
export const CALL_APPS: readonly CallApp[] = [
  { id: "zoom", name: "Zoom", bundles: ["us.zoom.xos", "us.zoom.ZoomClips", "us.zoom.CptHost"] },
  { id: "teams", name: "Microsoft Teams", bundles: ["com.microsoft.teams2", "com.microsoft.teams"] },
  { id: "webex", name: "Webex", bundles: ["Cisco-Systems.Spark", "com.webex.meetingmanager"] },
  { id: "slack", name: "Slack", bundles: ["com.tinyspeck.slackmacgap"] },
  { id: "discord", name: "Discord", bundles: ["com.hnc.Discord"] },
  { id: "facetime", name: "FaceTime", bundles: ["com.apple.FaceTime", "com.apple.avconferenced"] },
  { id: "kakaotalk", name: "KakaoTalk", bundles: ["com.kakao.KakaoTalkMac"] },
  { id: "whatsapp", name: "WhatsApp", bundles: ["net.whatsapp.WhatsApp"] },
  { id: "chrome", name: "Google Chrome", bundles: ["com.google.Chrome"], browser: true },
  { id: "edge", name: "Microsoft Edge", bundles: ["com.microsoft.edgemac"], browser: true },
  { id: "arc", name: "Arc", bundles: ["company.thebrowser.Browser"], browser: true },
  { id: "brave", name: "Brave", bundles: ["com.brave.Browser"], browser: true },
  { id: "firefox", name: "Firefox", bundles: ["org.mozilla.firefox"], browser: true },
];
/** How long an app has to use the microphone before Solum says a word, and for how long it has to be gone. */
export const BEGIN_MS = 10_000, END_MS = 20_000;
/** For so long after a no, the next use of the microphone by the same app may still be the same meeting, such as after a mute. */
export const AGAIN_MS = 3600_000;
export const callAppOf = (program: string): CallApp | undefined => {
  const name = program.toLowerCase();
  return CALL_APPS.find(({ bundles }) => bundles.some((bundle) => name === bundle.toLowerCase() || name.startsWith(`${bundle.toLowerCase()}.`)));
};
