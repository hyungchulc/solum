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
export function Connect({ asked, computer, link, onLink, texts: { t } }: { asked?: Asked; computer?: Computer; link?: string; onLink(link?: string): void; texts: Texts }) {
  const [way, setWay] = useState<"camera" | "paste">(), [pasted, setPasted] = useState(""), [trouble, setTrouble] = useState<PairTrouble>(), [busy, setBusy] = useState(false);
  const [permission, askPermission] = useCameraPermissions(), seen = useRef("");

  const pair = async (text: string) => {
    if (busy) return;
    setBusy(true);
    const why = await phone.pair(text, NAME);
    setBusy(false); setTrouble(why ?? undefined);
    // Another try with the same code is up to the person.
    if (why === "unreachable" || why === "later") { onLink(text); setWay(undefined); return; }
    onLink(undefined);
    if (!why) { setWay(undefined); setPasted(""); seen.current = ""; }
  };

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

  const code = link ? readCode(link) : null, problem = trouble && <Words look="bad" live>{t(WHY[trouble])}</Words>;
  if (link && code) return (
    <Box>
      <Words look="head">{t("Connect to {computer}?", { computer: hostOf(code.address) })}</Words>
      <Words look="small">{t("Go on only if you have just made this code in Solum on your own computer.")}</Words>
      {problem}
      <Row><Button main label={t("Connect")} disabled={busy} onPress={() => void pair(link)} /><Button label={t("Cancel")} onPress={() => { onLink(undefined); setTrouble(undefined); }} /></Row>
    </Box>
  );
  return (
    <Box>
      <Words look="head">{t("Connect your computer")}</Words>
      <Words look="small">{computer?.ended ? t("This computer does not let this phone in any more. Connect again, and nothing is lost.") : t("Notes wait here until this phone is connected.")}</Words>
      <Words>{t("On your computer, open Solum, go to Connections and press “Pair a device”.")}</Words>
      {way === "camera" && permission?.granted && <>
        <CameraView style={styles.camera} facing="back" barcodeScannerSettings={{ barcodeTypes: ["qr"] }} accessibilityLabel={t("Point the camera at the code on your computer.")}
          onBarcodeScanned={busy ? undefined : ({ data }) => { if (data !== seen.current) { seen.current = data; void pair(data); } }} />
        <Words look="small">{t("Point the camera at the code on your computer.")}</Words>
      </>}
      {way === "camera" && permission && !permission.granted && !permission.canAskAgain && <>
        <Words look="warning" live>{t("Solum may not use the camera. You can allow it in the settings of the phone, or paste the code.")}</Words>
        <Row><Button label={t("Open the settings")} onPress={() => void Linking.openSettings()} /></Row>
      </>}
      {way === "paste" && <Field multiline value={pasted} onChangeText={setPasted} accessibilityLabel={t("The code from your computer")} placeholder={t("The code from your computer")} autoCapitalize="none" autoCorrect={false} spellCheck={false} />}
      {problem}
      <Row>
        {way === "paste" && <Button main label={t("Connect")} disabled={busy || !pasted.trim()} onPress={() => void pair(pasted)} />}
        {way !== "camera" && <Button main={!way} label={t("Scan the code")} onPress={() => { setTrouble(undefined); seen.current = ""; setWay("camera"); if (!permission?.granted) void askPermission(); }} />}
        {way !== "paste" && <Button label={t("Paste the code")} onPress={() => { setTrouble(undefined); setWay("paste"); }} />}
        {way && <Button label={t("Cancel")} onPress={() => { setTrouble(undefined); setPasted(""); setWay(undefined); }} />}
      </Row>
    </Box>
  );
}

const styles = StyleSheet.create({
  number: { fontSize: 44, lineHeight: 56, fontWeight: "600", letterSpacing: 6, fontVariant: ["tabular-nums"] },
  camera: { height: 280, borderRadius: 7, overflow: "hidden" },
});
