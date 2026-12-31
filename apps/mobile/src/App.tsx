import { clearSharedPayloads, useIncomingShare } from "expo-sharing";
import { StatusBar } from "expo-status-bar";
import { useEffect, useRef, useState, useSyncExternalStore, type ComponentRef } from "react";
import { AppState, BackHandler, Keyboard, KeyboardAvoidingView, Linking, RefreshControl, ScrollView, StyleSheet, View } from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { readCode } from "./phone/code";
import { noteOf } from "./phone/shared";
import { Chat } from "./screens/Chat";
import { Connect } from "./screens/Connect";
import { Ahead, Due } from "./screens/Due";
import { Editor, NewNote, Waiting } from "./screens/Notes";
import { Records } from "./screens/Records";
import { Settings } from "./screens/Settings";
import { useTexts } from "./system/texts";
import { phone, ready } from "./system/world";
import { Box, Button, Row, useColors, Words } from "./ui";

export const App = () => <SafeAreaProvider><Main /></SafeAreaProvider>;

/** One page: a note, what waits, and what is due. */
function Main() {
  const texts = useTexts(), { t } = texts, colors = useColors(), state = useSyncExternalStore(phone.subscribe, () => phone.state);
  const [now, setNow] = useState(() => Date.now()), [link, setLink] = useState<string>(), [settings, setSettings] = useState(false), /* The page moves only for a pull, not each time that it looks by itself. */ [pulled, setPulled] = useState(false), [other, setOther] = useState<"chat" | "records">();
  const { sharedPayloads, refreshSharePayloads } = useIncomingShare(), shared = noteOf(sharedPayloads);

  useEffect(() => {
    const open = () => { setNow(Date.now()); void ready.then(() => phone.open()); };
    open();
    const clock = setInterval(() => setNow(Date.now()), 30_000), app = AppState.addEventListener("change", (next) => { if (next === "active") open(); });
    return () => { clearInterval(clock); app.remove(); };
  }, []);
  // The camera of the phone and other apps can open a code. Everything else that comes by a link is not for this page.
  useEffect(() => {
    const take = (url?: string | null) => { if (url && readCode(url)) setLink(url); };
    void Linking.getInitialURL().then(take);
    const links = Linking.addEventListener("url", ({ url }) => take(url));
    return () => links.remove();
  }, []);

  // Both are for now and stand at the top, wherever the page was.
  const page = useRef<ComponentRef<typeof ScrollView>>(null);
  useEffect(() => { if (link || shared) page.current?.scrollTo({ y: 0, animated: false }); }, [link, shared]);

  // With the keyboard there is little room, and the button to save is to be seen too.
  const noteAt = useRef(0), writes = useRef(false);
  useEffect(() => {
    const shown = Keyboard.addListener("keyboardDidShow", () => { if (writes.current) page.current?.scrollTo({ y: Math.max(0, noteAt.current - 8) }); });
    return () => shown.remove();
  }, []);

  const { computer } = state, connected = !!computer && !computer.ended, inside = useSyncExternalStore(phone.records.subscribe, () => other === "records" && !!phone.records.state.open);
  // One step back, also with the button or the gesture of Android. From the first page that leads out of the app.
  const back = () => { if (inside) phone.records.close(); else if (other) setOther(undefined); else if (settings) setSettings(false); else return false; return true; };
  useEffect(() => { const button = BackHandler.addEventListener("hardwareBackPress", back); return () => button.remove(); });
  const done = () => { clearSharedPayloads(); refreshSharePayloads(); };
  return (
    <SafeAreaView style={[styles.all, { backgroundColor: colors.canvas }]}>
      <StatusBar style="auto" />
      <KeyboardAvoidingView style={styles.all} behavior="padding">
        {/* What came by a link or from another app goes before the chat. */}
        {connected && other && !link && !state.asked && shared === "" ? <>
          <View style={[styles.top, styles.head]}><Words look="title">{t(other === "chat" ? "Chat" : "Records")}</Words><Button label={t(inside ? "Back" : "Close")} onPress={() => back()} /></View>
          {other === "chat" ? <Chat computer={computer} texts={texts} /> : <Records computer={computer} texts={texts} />}
        </> : <ScrollView ref={page} contentContainerStyle={styles.page} keyboardShouldPersistTaps="handled" refreshControl={/* Always there: without it, all of the page would begin anew. */ <RefreshControl refreshing={pulled} onRefresh={() => { setPulled(true); void phone.open().finally(() => setPulled(false)); }} />}>
          <View style={styles.top}><Words look="title">Solum</Words>{connected && !settings && <Row><Button main label={t("Chat")} onPress={() => setOther("chat")} /><Button label={t("Records")} onPress={() => setOther("records")} /><Button label={t("Settings")} onPress={() => setSettings(true)} /></Row>}</View>
          {shared !== "" && <Box><Words look="head">{t("Save in Solum")}</Words><Editor key={shared} start={shared} label={t("Save in Solum")} texts={texts} onCancel={done} onSave={(text) => { phone.write(text); done(); }} /></Box>}
          {connected && settings && <Settings computer={computer} remind={state.remind} texts={texts} onClose={() => setSettings(false)} />}
          {(!connected || state.asked || link) && <Connect denied={state.denied} asked={state.asked} computer={computer} link={link} onLink={setLink} texts={texts} />}
          {shared === "" && <View onLayout={({ nativeEvent: { layout } }) => { noteAt.current = layout.y; }}><NewNote state={state} texts={texts} onWrites={(now) => { writes.current = now; }} /></View>}
          <Waiting state={state} texts={texts} />
          {connected && <Due state={state} now={now} texts={texts} />}
          {connected && <Ahead state={state} now={now} texts={texts} />}
        </ScrollView>}
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  all: { flex: 1 },
  page: { padding: 16, gap: 16, width: "100%", maxWidth: 640, alignSelf: "center" },
  head: { paddingHorizontal: 16, paddingVertical: 8, width: "100%", maxWidth: 640, alignSelf: "center" },
  top: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 8 },
});
