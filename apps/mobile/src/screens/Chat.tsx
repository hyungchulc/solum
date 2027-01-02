import { useEffect, useRef, useState, useSyncExternalStore, type ComponentRef, type ReactNode } from "react";
import { ActivityIndicator, AppState, Keyboard, Linking, Platform, ScrollView, StyleSheet, Text, View } from "react-native";
import type { MessageKey } from "../../../desktop/src/i18n";
import type { Asks, ChatTrouble, Question, Running, Turn, Whole } from "../phone/chat";
import type { Computer } from "../phone/phone";
import { blocksOf, piecesOf } from "../phone/words";
import type { Texts } from "../system/texts";
import { phone } from "../system/world";
import { Box, Button, Field, Row, useColors, Words } from "../ui";
import { Missing, TROUBLE, useDraft } from "./Notes";

const { chat } = phone;
const WHY: Record<Exclude<ChatTrouble, "ended" | "not_allowed" | "who">, MessageKey> = {
  ...TROUBLE,
  not_now: "Not now. Try again later.",
  stays_here: "Home is set to stay on your computer, so there is no chat here.",
  nobody: "No model can answer now. Look at the models in Solum on your computer.",
  too_many: "Several of your questions wait already. This one goes when there is room.",
  day_full: "The questions for today are used up. You can change the number on your computer.",
  conflict: "Something else in Home stands in the way. Look at it on your computer.",
};
const mono = Platform.OS === "ios" ? "Menlo" : "monospace";

/** The one chat of Home. It looks for something new as long as it is on the screen. */
export function Chat({ computer, texts }: { computer: Computer; texts: Texts }) {
  const { t } = texts, state = useSyncExternalStore(chat.subscribe, () => chat.state), [text, setText] = useDraft("question", ""), page = useRef<ComponentRef<typeof ScrollView>>(null), end = useRef(true);
  const may = computer.may.includes("chat"), { who, turns, now, beside, next, mine, asks, trouble, waits, questions } = state;
  useEffect(() => {
    if (!may) return;
    chat.open();
    // The system cuts a line of an app that is not on the screen, so it begins anew when it is back.
    const app = AppState.addEventListener("change", (to) => { if (to === "active") chat.open(); else if (to === "background") chat.close(); });
    return () => { app.remove(); chat.close(); };
  }, [may, computer.id]);
  if (!may) return <ScrollView contentContainerStyle={styles.page}><Box><Words look="head">{t("Chat")}</Words>
    {(computer.knows ?? []).includes("chat") ? <Missing right="chat" texts={texts} /> : <Words>{t("Solum on your computer is too old for this. Update it there.")}</Words>}</Box></ScrollView>;

  const goes = (one: Running) => ["running", "asks", "stopping"].includes(one.state), asksOf = (one: Running) => asks.filter(({ turn, question }) => turn === undefined && (question ?? now?.id) === one.id), ask = () => { if (chat.ask(text)) { setText(""); Keyboard.dismiss(); end.current = true; } };
  return <>
    <ScrollView ref={page} style={styles.all} contentContainerStyle={styles.page} keyboardShouldPersistTaps="handled" scrollEventThrottle={100}
      onScroll={({ nativeEvent: { contentOffset, contentSize, layoutMeasurement } }) => { end.current = contentOffset.y + layoutMeasurement.height > contentSize.height - 80; }}
      onContentSizeChange={() => { if (end.current) page.current?.scrollToEnd({ animated: false }); }}>
      {trouble && trouble !== "ended" && trouble !== "not_allowed" && trouble !== "who" && <Words look="warning" live>{t(WHY[trouble])}</Words>}
      {!state.known && !trouble && <ActivityIndicator accessibilityLabel={t("Loading…")} />}
      {state.more && <Row><Button label={t("Show earlier messages")} onPress={() => void chat.older()} /></Row>}
      {state.known && !turns.length && !now && !beside.length && !mine.length && who && <Words look="small">{t("{name} answers here, through your computer. What you ask is also in Home there.", { name: who.may ?? who.name })}</Words>}
      {turns.map((turn) => <Said key={turn.number} turn={turn} texts={texts} asks={asks.filter((one) => one.turn === turn.number)} />)}
      {beside.map((one) => <View key={one.id} style={styles.turn}><Said turn={one} texts={texts} asks={asksOf(one)} />
        {goes(one) && <Row><Button label={t("Stop")} hint={one.text.slice(0, 80)} disabled={one.state === "stopping"} onPress={() => void chat.stop(one.id)} /></Row>}</View>)}
      {now && <Said turn={now} texts={texts} asks={asksOf(now)} />}
      {state.busy && <Words look="small">{t("Something else is being answered on your computer.")}</Words>}
      {next.map((one) => <View key={one.id} style={styles.turn}><Mine text={one.text} />
        <Words look="small">{one.state === "held" ? one.reason ?? t("It did not go out by itself.") : t("Waits for the answer before it.")}</Words>
        <Row><Button label={t("Do not send")} hint={one.text.slice(0, 80)} onPress={() => void chat.stop(one.id)} /></Row></View>)}
      {mine.map((one) => <Unsent key={one.key} one={one} name={who?.name} texts={texts} />)}
      {waits && waits !== "ended" && waits !== "not_allowed" && waits !== "who" && waits !== trouble && mine.length > 0 && <Words look="warning" live>{t(WHY[waits])}</Words>}
    </ScrollView>
    <Bar>
      {who && <Words look="small">{t("To {name}", { name: who.may ?? who.name })}{questions && questions.left < 10 ? ` · ${t("Questions left today: {count}", { count: questions.left })}` : ""}</Words>}
      <Field testID="question" multiline value={text} onChangeText={setText} accessibilityLabel={t("Message Solum")} placeholder={t("Message Solum")} style={styles.field} maxLength={20_000} />
      <Row>
        <Button main label={t("Send message")} disabled={!text.trim()} onPress={ask} />
        {now && goes(now) && <Button label={t("Stop")} hint={now.text.slice(0, 80)} disabled={now.state === "stopping"} onPress={() => void chat.stop(now.id)} />}
      </Row>
    </Bar>
  </>;
}

function Bar({ children }: { children: ReactNode }) {
  const colors = useColors();
  return <View style={[styles.bar, { borderColor: colors.line, backgroundColor: colors.canvas }]}><View style={styles.inside}>{children}</View></View>;
}

function Mine({ text }: { text: string }) {
  const colors = useColors();
  return <View style={[styles.mine, { backgroundColor: colors.fill }]}><Text selectable style={[styles.words, { color: colors.label }]}>{text}</Text></View>;
}

const DOING: Record<string, MessageKey> = { web: "Searching the web…", tool: "Using a tool…", reading: "Reading…", thinking: "Thinking…" };

function Said({ turn, asks, texts }: { turn: Turn | Running; asks: Asks[]; texts: Texts }) {
  const { t, moment } = texts, { files, sources, onComputer } = turn as Turn, goes = turn.state === "running" || turn.state === "asks", { doing } = turn as Running;
  return (
    <View style={styles.turn}>
      <Mine text={turn.text} />
      {!!files?.length && <Words look="small">{files.join(", ")}</Words>}
      {turn.answer ? <Markdown text={turn.answer} /> : null}
      {goes && (!turn.answer || doing) && turn.state === "running" && <Words look="small">{t(DOING[doing ?? "thinking"] ?? "Thinking…")}</Words>}
      {turn.state === "stopped" && <Words look="small">{t("Stopped")}</Words>}
      {turn.state === "interrupted" && <Words look="small">{t("Interrupted")}</Words>}
      {asks.map((one) => <Ask key={one.id} ask={one} texts={texts} />)}
      {onComputer && <Words look="small">{t("It proposes a job at set times. You can look at it and save it on your computer.")}</Words>}
      {!!sources?.length && <Words look="small">{t("Sources ({count})", { count: sources.length })}: {sources.map(({ label, title }) => `[${label}] ${title}`).join(" · ")}</Words>}
      {!goes && <Words look="small">{turn.who.name} · {moment(Date.parse(turn.at))}</Words>}
    </View>
  );
}

const ASKED: Record<NonNullable<Question["why"]>, MessageKey> = { old: "You wrote this some time ago. Is it still to go?", unsure: "It may be on your computer already.", who: "Somebody else would answer now." };

/** A question that only this phone has. */
function Unsent({ one, name, texts: { t, moment } }: { one: Question; name?: string; texts: Texts }) {
  return (
    <View style={styles.turn}>
      <Mine text={one.text} />
      <Words look={one.why ? "warning" : "small"}>{one.why ? t(ASKED[one.why]) : t("Waits on this phone.")} {moment(one.at)}</Words>
      <Row>
        {one.why && <Button label={name && one.why === "who" ? t("Send to {name}", { name }) : t("Send anyway")} hint={one.text.slice(0, 80)} onPress={() => chat.sendAnyway(one.key)} />}
        <Button bad label={t("Delete")} hint={one.text.slice(0, 80)} onPress={() => chat.drop(one.key)} />
      </Row>
    </View>
  );
}

/** What Solum asks before it goes on. All that the computer shows of it is shown here too, and a yes counts for exactly that. */
function Ask({ ask, texts }: { ask: Asks; texts: Texts }) {
  const { t } = texts, [whole, setWhole] = useState<Whole>(), [said, setSaid] = useState<MessageKey>(), [busy, setBusy] = useState(false);
  const look = async () => {
    const got = await chat.whole(ask.id);
    if (typeof got !== "string") setWhole(got); else setSaid(got === "answered" ? "It was answered already." : "It cannot be shown now. Look at it on your computer.");
  };
  useEffect(() => { void look(); }, [ask.id]);
  const decide = async (allow: boolean) => {
    setBusy(true); setSaid(undefined);
    const got = await chat.decide(ask.id, allow, whole?.shown);
    setBusy(false);
    if (got === "changed") { setSaid("It has changed. Read it again."); void look(); }
    else if (got !== "done") setSaid(got === "answered" ? "It was answered already." : got === "unreachable" ? TROUBLE.unreachable : "That did not work. Look at it on your computer.");
  };
  const { who, server, tool, input, description, readOnly, outside, workers, last, tokens, usd, onlyNo } = whole ?? {};
  return (
    <Box>
      {!whole ? !said && <ActivityIndicator accessibilityLabel={t("Loading…")} /> : ask.kind === "tool" ? <>
        <Words>{t("{model} wants to use {tool} of {server}. It gets exactly this:", { model: who?.name ?? "", tool: tool ?? "", server: server ?? "" })}</Words>
        <Code text={typeof input === "string" ? input : JSON.stringify(input, null, 2)} />
        {description && <Words look="small">{description}</Words>}
        <Words>{t(readOnly ? "The server says that it changes nothing. Solum cannot check that." : "It may change something. This cannot be undone by Solum.")}{readOnly && outside ? ` ${t("It also says that the tool reaches outside.")}` : ""}</Words>
      </> : ask.kind === "place" ? <Words>{t("{model} wants to know where you are, to answer this message.", { model: who?.name ?? "" })} {t("Only your computer can say where it is. Here you can only say no.")}</Words> : <>
        <Words look="head">{ask.title}</Words>
        {[...workers ?? [], ...last ? [last] : []].map((part, index) => <View key={index} style={styles.part}>
          <Words>{part.role ? `${part.role}: ` : ""}{part.who.name} · {part.place}</Words>
          <Code text={`${part.system}\n\n${part.prompt}`} />
          <Words look="small">{t("{count} tokens", { count: part.tokens })} · ${part.usd}</Words>
        </View>)}
        <Words>{t("At most: {count} tokens, ${usd}", { count: tokens ?? 0, usd: usd ?? 0 })}</Words>
      </>}
      {said && <Words look="warning" live>{t(said)}</Words>}
      <Row>
        <Button label={t("Do not allow")} hint={ask.title} disabled={busy} onPress={() => void decide(false)} />
        {whole && !onlyNo && <Button main label={t(ask.kind === "task" ? "Start" : "Allow once")} hint={ask.title} disabled={busy} onPress={() => void decide(true)} />}
      </Row>
    </Box>
  );
}

function Code({ text }: { text: string }) {
  const colors = useColors();
  return <View style={[styles.code, { backgroundColor: colors.fill }]}><Text selectable style={[styles.mono, { color: colors.label }]}>{text}</Text></View>;
}

export function Markdown({ text }: { text: string }) {
  const colors = useColors();
  const line = (words: string) => piecesOf(words).map(({ text, bold, code, link }, index) => <Text key={index} onPress={link ? () => void Linking.openURL(link) : undefined} accessibilityRole={link ? "link" : undefined}
    style={[bold && styles.bold, code && styles.mono, link ? { color: colors.accent, textDecorationLine: "underline" } : undefined]}>{text}</Text>);
  return <View style={styles.blocks}>{blocksOf(text).map((block, index) => block.kind === "code" ? <Code key={index} text={block.text} />
    : block.kind === "item" ? <View key={index} style={[styles.item, { marginLeft: 12 * block.deep }]}><Text style={[styles.words, { color: colors.second }]}>{block.mark}</Text><Text selectable style={[styles.words, styles.all, { color: colors.label }]}>{line(block.text)}</Text></View>
    : <Text key={index} selectable accessibilityRole={block.kind === "head" ? "header" : undefined} style={[styles.words, block.kind === "head" && styles.bold, { color: colors.label }]}>{line(block.text)}</Text>)}</View>;
}

const styles = StyleSheet.create({
  all: { flex: 1 },
  page: { padding: 16, gap: 24, width: "100%", maxWidth: 640, alignSelf: "center" },
  turn: { gap: 8 },
  mine: { alignSelf: "flex-end", maxWidth: "90%", borderRadius: 11, paddingHorizontal: 12, paddingVertical: 8 },
  words: { fontSize: 16, lineHeight: 23 },
  bold: { fontWeight: "600" },
  mono: { fontFamily: mono, fontSize: 14 },
  blocks: { gap: 8 },
  item: { flexDirection: "row", gap: 8 },
  code: { borderRadius: 7, padding: 12 },
  part: { gap: 8 },
  bar: { borderTopWidth: 1 },
  inside: { padding: 12, gap: 8, width: "100%", maxWidth: 640, alignSelf: "center" },
  field: { maxHeight: 140 },
});
