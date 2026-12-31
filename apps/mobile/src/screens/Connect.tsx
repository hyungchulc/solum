import { CameraView, useCameraPermissions } from "expo-camera";
import { useEffect, useRef, useState } from "react";
import { AppState, Linking, Platform, StyleSheet } from "react-native";
import type { MessageKey } from "../../../desktop/src/i18n";
import { hostOf, readCode } from "../phone/code";
import type { Asked, Computer, PairTrouble } from "../phone/phone";
import { phone } from "../system/world";
import type { Texts } from "../system/texts";
import { Box, Button, Field, Row, Words } from "../ui";

const WHY: Record<PairTrouble, MessageKey> = {
  no_code: "This is not a code of Solum.",
  used: "This code is used up or too old. Make a new one on your computer.",
  address: "Your computer does not know this address. Look at the address for your devices on the computer.",
  later: "Your computer asks to wait a moment. Try again soon.",
  unreachable: "Your computer cannot be reached. It may be asleep, or Tailscale may be off on one of the two.",
  refused: "Your computer has not let this phone in. Make a new code to try again.",
};
/** iOS gives an app only the kind of the phone. The person sees the name on the computer, and can end the right one there. */
const NAME = (Platform.OS === "android" ? [Platform.constants.Manufacturer, Platform.constants.Model].join(" ") : Platform.OS === "ios" && Platform.isPad ? "iPad" : "iPhone").slice(0, 60);

/** From the code to the yes at the computer. `link` is a code that another app has opened, so the person is asked before anything goes out. */
export function Connect({ asked, computer, denied, link, onLink, texts: { t } }: { /** The phone does not let the app into the network at home. */ denied?: boolean; asked?: Asked; computer?: Computer; link?: string; onLink(link?: string): void; texts: Texts }) {
  const [by, setBy] = useState<"camera" | "paste">(), [pasted, setPasted] = useState(""), [trouble, setTrouble] = useState<PairTrouble>(), [busy, setBusy] = useState(false);
  const [permission, askPermission] = useCameraPermissions(), seen = useRef("");

  const pair = async (text: string) => {
    if (busy) return;
    setBusy(true);
    const why = await phone.pair(text, NAME);
    setBusy(false); setTrouble(why ?? undefined);
    // Another try with the same code is up to the person.
    if (why === "unreachable" || why === "later") { onLink(text); setBy(undefined); return; }
    onLink(undefined);
    if (!why) { setBy(undefined); setPasted(""); seen.current = ""; }
  };

  // iOS asks about the network at home, and before that the person reads what it is for.
  const take = (text: string) => { if (Platform.OS === "ios" && readCode(text)?.key) { setTrouble(undefined); onLink(text); setBy(undefined); } else void pair(text); };

  // Whether the person at the computer has said yes. Only while somebody looks.
  const id = asked?.id;
  useEffect(() => {
    if (!id) return;
    let over = false, clock: ReturnType<typeof setTimeout> | undefined;
    const look = async () => {
      const now = AppState.currentState === "background" ? "waiting" : await phone.asks();
      if (over) return;
      if (now === "refused") setTrouble("refused");
      else if (now !== "allowed") clock = setTimeout(look, 2_000);
    };
    void look();
    return () => { over = true; clearTimeout(clock); };
  }, [id]);

  if (asked) return (
    <Box>
      <Words look="head">{t("Does your computer show the same number?")}</Words>
      <Words style={styles.number} live>{asked.check}</Words>
      <Words look="small">{t("Say yes there only if it does. This phone then connects by itself.")}</Words>
      <Row><Button label={t("Cancel")} onPress={() => void phone.giveUp()} /></Row>
    </Box>
  );

  const code = link ? readCode(link) : null, near = !!code?.key && !code.address;
  const problem = trouble && <Words look="bad" live>{t(trouble !== "unreachable" || !code?.key ? WHY[trouble] : denied ? "Solum may not look for your computer in this network. You can allow it in the settings of this phone, under Local Network." : near ? "Your computer cannot be reached. Both have to be in the same network, and your computer awake." : WHY.unreachable)}</Words>;
  if (link && code) return (
    <Box>
      <Words look="head">{t("Connect to {computer}?", { computer: hostOf(code) })}</Words>
      <Words look="small">{t("Go on only if you have just made this code in Solum on your own computer.")}</Words>
      {code.key && Platform.OS === "ios" && <Words look="small">{t("The phone may ask whether Solum may find devices in your network. Allow it, so that it finds your computer.")}</Words>}
      {problem}
      {denied && trouble === "unreachable" && <Row><Button label={t("Open the settings")} onPress={() => void Linking.openSettings()} /></Row>}
      <Row><Button main label={t("Connect")} disabled={busy} onPress={() => void pair(link)} /><Button label={t("Cancel")} onPress={() => { onLink(undefined); setTrouble(undefined); }} /></Row>
    </Box>
  );
  return (
    <Box>
      <Words look="head">{t("Connect your computer")}</Words>
      <Words look="small">{computer?.ended ? t("This computer does not let this phone in any more. Connect again, and nothing is lost.") : t("Notes wait here until this phone is connected.")}</Words>
      <Words>{t("On your computer, open Solum, go to Connections and press “Pair a device”.")}</Words>
      {by === "camera" && permission?.granted && <>
        <CameraView style={styles.camera} facing="back" barcodeScannerSettings={{ barcodeTypes: ["qr"] }} accessibilityLabel={t("Point the camera at the code on your computer.")}
          onBarcodeScanned={busy ? undefined : ({ data }) => { if (data !== seen.current) { seen.current = data; take(data); } }} />
        <Words look="small">{t("Point the camera at the code on your computer.")}</Words>
      </>}
      {by === "camera" && permission && !permission.granted && !permission.canAskAgain && <>
        <Words look="warning" live>{t("Solum may not use the camera. You can allow it in the settings of the phone, or paste the code.")}</Words>
        <Row><Button label={t("Open the settings")} onPress={() => void Linking.openSettings()} /></Row>
      </>}
      {by === "paste" && <Field multiline value={pasted} onChangeText={setPasted} accessibilityLabel={t("The code from your computer")} placeholder={t("The code from your computer")} autoCapitalize="none" autoCorrect={false} spellCheck={false} />}
      {problem}
      <Row>
        {by === "paste" && <Button main label={t("Connect")} disabled={busy || !pasted.trim()} onPress={() => take(pasted)} />}
        {by !== "camera" && <Button main={!by} label={t("Scan the code")} onPress={() => { setTrouble(undefined); seen.current = ""; setBy("camera"); if (!permission?.granted) void askPermission(); }} />}
        {by !== "paste" && <Button label={t("Paste the code")} onPress={() => { setTrouble(undefined); setBy("paste"); }} />}
        {by && <Button label={t("Cancel")} onPress={() => { setTrouble(undefined); setPasted(""); setBy(undefined); }} />}
      </Row>
    </Box>
  );
}

const styles = StyleSheet.create({
  number: { fontSize: 44, lineHeight: 56, fontWeight: "600", letterSpacing: 6, fontVariant: ["tabular-nums"] },
  camera: { height: 280, borderRadius: 7, overflow: "hidden" },
});
