import { useEffect, useRef, useState, useSyncExternalStore, type ComponentRef } from "react";
import { ActivityIndicator, Alert, AppState, FlatList, Keyboard, Pressable, ScrollView, StyleSheet, View } from "react-native";
import type { MessageKey } from "../../../desktop/src/i18n";
import type { Computer } from "../phone/phone";
import type { WaitingChange } from "../phone/keep";
import { dayOn, moved } from "../phone/due";
import { differs, type Change, type Full, type Item, type Kind, type RecordTrouble } from "../phone/records";
import type { Texts } from "../system/texts";
import { phone } from "../system/world";
import { Box, Button, Field, Row, useColors, Words } from "../ui";
import { Markdown } from "./Chat";
import { Missing, TROUBLE, useDraft } from "./Notes";

const { records } = phone;
const KINDS: Record<Kind, MessageKey> = { task: "Tasks", event: "Events", note: "Notes", project: "Projects", artifact: "Artifacts", meeting: "Meetings", capture: "Screen captures" };
const ONE: Record<Kind, MessageKey> = { task: "Task", event: "Event", note: "Note", project: "Project", artifact: "Artifact", meeting: "Meetings", capture: "Capture" };
const STATUSES = { inbox: "Inbox", todo: "To Do", in_progress: "In Progress", done: "Done", archived: "Archived" } as const satisfies Record<string, MessageKey>;
const PRIORITIES = { low: "Low", medium: "Medium", high: "High" } as const satisfies Record<string, MessageKey>;
const WHY: Record<Exclude<RecordTrouble, "ended" | "not_allowed">, MessageKey> = { ...TROUBLE, not_now: "Not now. Try again later.", gone: "It is not there any more, or not for this phone." };
const isDay = (text: string) => /^\d{4}-\d{2}-\d{2}$/.test(text) && !Number.isNaN(Date.parse(text)) && new Date(text).toISOString().startsWith(text);

/** What the person has chosen for this phone: to find, to read and to change. */
export function Records({ computer, texts }: { computer: Computer; texts: Texts }) {
  const { t } = texts, state = useSyncExternalStore(records.subscribe, () => records.state), colors = useColors(), may = computer.may.includes("records");
  const [words, setWords] = useState(state.words), { kinds, kind, items, trouble, loading, open, kept, changes } = state;
  useEffect(() => { if (may) void records.look(); }, [may, computer.id]);
  useEffect(() => { if (words === records.state.words) return; const soon = setTimeout(() => void records.look(words), 300); return () => clearTimeout(soon); }, [words]);
  useEffect(() => { const app = AppState.addEventListener("change", (to) => { if (to === "active" && may) void records.look(); }); return () => app.remove(); }, [may]);
  if (!may) return <ScrollView contentContainerStyle={styles.page}><Box>{(computer.knows ?? []).includes("records") ? <Missing right="records" texts={texts} /> : <Words>{t("Solum on your computer is too old for this. Update it there.")}</Words>}</Box></ScrollView>;
  if (open) return <One key={open.id} texts={texts} computer={computer} />;

  // Without a way to the computer, there is still what was opened before.
  const away = (trouble === "unreachable" || trouble === "later") && !items.length, find = words.trim().toLowerCase().split(/\s+/);
  const shown = away ? kept.filter((item) => (!kind || item.kind === kind) && find.every((word) => `${item.title} ${item.tags.join(" ")}`.toLowerCase().includes(word))) : items;
  return (
    <FlatList data={shown} keyExtractor={({ id }) => id} style={styles.all} contentContainerStyle={styles.page} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag"
      refreshing={loading && !!items.length} onRefresh={() => void records.look()} onEndReached={() => { if (!away) void records.more(); }} onEndReachedThreshold={1}
      ListHeaderComponent={<View style={styles.top}>
        <Field testID="find" value={words} onChangeText={setWords} accessibilityLabel={t("Search records")} placeholder={t("Search records")} autoCorrect={false} returnKeyType="search" maxLength={200} />
        {kinds && kinds.length > 1 && <Row><Choice label={t("All kinds")} chosen={!kind} onPress={() => void records.look(words, undefined)} />{kinds.filter((one): one is Kind => one in KINDS).map((one) => <Choice key={one} label={t(KINDS[one])} chosen={kind === one} onPress={() => void records.look(words, one)} />)}</Row>}
        {changes.filter(({ now, why }) => now || why).map((one) => <Pressable key={one.id} accessibilityRole="button" onPress={() => void records.open(one.id)}><Words look="warning">{t(one.now ? "Changed on both sides: {title}" : "A change did not go through: {title}", { title: one.title })}</Words></Pressable>)}
        {trouble && trouble !== "ended" && trouble !== "not_allowed" && <Words look="small" live>{t(WHY[trouble])}</Words>}
        {away && kept.length > 0 && <Words look="small">{t("These were opened on this phone before.")}</Words>}
        {kinds && !kinds.length && <Words>{t("Choose on your computer what this phone may read: under Connections, at this phone.")}</Words>}
        {kinds && kinds.length > 0 && !loading && !trouble && !shown.length && <Words>{t("Nothing found.")}</Words>}
      </View>}
      ListFooterComponent={loading ? <ActivityIndicator style={styles.wait} accessibilityLabel={t("Loading…")} /> : undefined}
      renderItem={({ item }) => (
        <Pressable accessibilityRole="button" onPress={() => { Keyboard.dismiss(); void records.open(item.id); }} style={({ pressed }) => [styles.item, { borderColor: colors.line, opacity: pressed ? 0.6 : 1 }]}>
          <Words>{item.title || "…"}</Words><Words look="small">{about(item, texts)}</Words>
        </Pressable>
      )} />
  );
}

/** The line below a title. */
function about(item: Item, { t, day, moment }: Texts): string {
  const when = item.startAt ?? item.dueAt;
  return [t(ONE[item.kind] ?? "Note"), item.kind === "task" && t(STATUSES[item.status as keyof typeof STATUSES] ?? "To Do"), when && (when.includes("T") ? moment(Date.parse(when)) : day(when)), item.tags.length > 0 && item.tags.map((tag) => `#${tag}`).join(" ")].filter(Boolean).join(" · ");
}

function Choice({ label, chosen, onPress }: { label: string; chosen: boolean; onPress(): void }) {
  const colors = useColors();
  return <Pressable accessibilityRole="radio" accessibilityState={{ checked: chosen }} accessibilityLabel={label} onPress={onPress} style={[styles.choice, { borderColor: chosen ? colors.accent : colors.line, backgroundColor: chosen ? colors.fill : "transparent" }]}><Words look="small" style={chosen && { color: colors.label }}>{label}</Words></Pressable>;
}

function One({ computer, texts }: { computer: Computer; texts: Texts }) {
  const { t, moment } = texts, { open, changes } = useSyncExternalStore(records.subscribe, () => records.state), page = useRef<ComponentRef<typeof ScrollView>>(null);
  const [edits, setEdits] = useState(() => !!open && !!phone.draft(`record.${open.id}`));
  if (!open) return null;
  const { record, trouble, at, loading } = open, waits = changes.find(({ id }) => id === open.id), may = computer.may.includes("change") && !!record?.canChange.length && !waits?.now && !waits?.why;
  // What waits is what the person sees, because it is what they wrote.
  const shown = record && waits && !waits.now ? { ...record, ...waits.change, dueAt: waits.change.dueAt === null ? undefined : waits.change.dueAt ?? record.dueAt } : record;
  if (edits && record && shown && may) return <ScrollView contentContainerStyle={styles.page} keyboardShouldPersistTaps="handled"><Edit record={record} shown={shown} texts={texts} onClose={() => { phone.keepDraft(`record.${record.id}`, ""); setEdits(false); }} /></ScrollView>;
  return (
    <ScrollView ref={page} contentContainerStyle={styles.page}>
      {waits && (waits.now || waits.why) && <Conflict waits={waits} texts={texts} />}
      {shown && <Box>
        <Words look="head">{shown.title}</Words>
        <Words look="small">{about(shown, texts)}</Words>
        {waits && !waits.now && !waits.why && <Words look="small" live>{t("Your change goes to your computer when that can be reached.")}</Words>}
        {shown.body ? <Markdown text={shown.body} /> : null}
        {!shown.whole && <Words look="small">{t("Some of it can only be seen on your computer.")}</Words>}
        {shown.files.length > 0 && <Words look="small">{t("Files")}: {shown.files.map(({ name }) => name).join(", ")}</Words>}
        {may && <Row><Button label={t("Edit")} hint={shown.title} onPress={() => setEdits(true)} /></Row>}
      </Box>}
      {!!record?.links.length && <Box><Words look="head">{t("Linked records")}</Words>
        {record.links.map((link) => <Pressable key={link.how + link.id} accessibilityRole="link" onPress={() => { page.current?.scrollTo({ y: 0, animated: false }); void records.open(link.id); }} style={styles.link}><Words>{link.title || "…"}</Words><Words look="small">{t(ONE[link.kind] ?? "Note")}</Words></Pressable>)}
      </Box>}
      {loading && !record && <ActivityIndicator accessibilityLabel={t("Loading…")} />}
      {trouble && trouble !== "ended" && trouble !== "not_allowed" && <Words look="small" live>{t(WHY[trouble])}</Words>}
      {at !== undefined && record && <Words look="small">{t("As of {time}", { time: moment(at) })}</Words>}
    </ScrollView>
  );
}

const FIELDS = { title: "Title", body: "Text", status: "Status", priority: "Priority", dueAt: "Due date", tags: "Tags" } as const satisfies Record<string, MessageKey>;
const NOT = { gone: "It is not there any more, or not for this phone.", read_only: "This can only be changed on your computer.", not_whole: "This phone does not have all of the text, so change it on your computer.", tag: "A tag of it decides what a phone may see. Change it on your computer.", refused: "Your computer does not take this change." } as const satisfies Record<string, MessageKey>;

/** Somebody has changed it on the computer too, or it cannot be done. Nothing is thrown away before the person has seen it. */
function Conflict({ waits, texts }: { waits: WaitingChange; texts: Texts }) {
  const { t, day, moment } = texts, { now, change, why } = waits;
  const say = (field: string, value: unknown) => (value === undefined || value === null || value === "" ? t("None") : Array.isArray(value) ? value.map((tag) => `#${tag}`).join(" ") || t("None") : field === "status" ? t(STATUSES[value as "done"]) : field === "priority" ? t(PRIORITIES[value as "low"]) : field === "dueAt" ? (String(value).includes("T") ? moment(Date.parse(String(value))) : day(String(value))) : String(value));
  const drop = () => Alert.alert(t("Discard your change?"), waits.title, [{ text: t("Cancel"), style: "cancel" }, { text: t("Discard"), style: "destructive", onPress: () => records.choose(waits.id, false) }]);
  return (
    <Box>
      <Words look="warning" live>{now ? t("This was changed on your computer too, after you had read it. Which one is right?") : t(NOT[why as "gone"] ?? NOT.refused)}</Words>
      {Object.entries(change).map(([field, value]) => <View key={field} style={styles.both}>
        <Words look="small">{t(FIELDS[field as "title"])}</Words>
        <Words look="small">{t("On this phone")}</Words><Words selectable>{say(field, value)}</Words>
        {now && <><Words look="small">{t("On your computer")}</Words><Words selectable>{say(field, now[field as "title"])}</Words></>}
      </View>)}
      <Row>
        {now && <Button main label={t("Take the one of this phone")} onPress={() => records.choose(waits.id, true)} />}
        <Button bad={!now} label={t(now ? "Take the one of the computer" : "Discard")} onPress={drop} />
      </Row>
    </Box>
  );
}

interface Form { version: string; from: Pick<Full, "title" | "body" | "status" | "priority" | "dueAt" | "tags">; title: string; body: string; status: string; priority: string; due: string; tags: string }

/** What is half written is kept with what the person saw when they began, so that a change of somebody else is noticed. */
function Edit({ record, shown, texts: { t, day, time }, onClose }: { record: Full; shown: Full; texts: Texts; onClose(): void }) {
  const [raw, setRaw] = useDraft(`record.${record.id}`, JSON.stringify({ version: record.version, from: (({ title, body, status, priority, dueAt, tags }) => ({ title, body, status, priority, dueAt, tags }))(record), title: shown.title, body: shown.body, status: shown.status, priority: shown.priority, due: shown.dueAt ? dayOn(shown.dueAt) : "", tags: shown.tags.join(", ") } satisfies Form));
  const form = JSON.parse(raw) as Form, set = (change: Partial<Form>) => setRaw(JSON.stringify({ ...form, ...change })), can = (field: string) => record.canChange.includes(field), task = record.kind === "task";
  const wrong = task && !!form.due && !isDay(form.due), tags = form.tags.split(",").map((tag) => tag.trim().replace(/^#/, "")).filter(Boolean);
  const save = () => {
    const { title, body, status, priority, due, from } = form, all: Change = {
      ...(can("title") && { title: title.trim() }), ...(can("body") && { body }), ...(can("status") && { status }), ...(can("priority") && { priority }), ...(can("tags") && { tags }),
      // A time of the day stays, also when the day moves.
      ...(task && can("dueAt") && due !== (from.dueAt ? dayOn(from.dueAt) : "") && { dueAt: due ? moved(due, from.dueAt) : null }),
    };
    Keyboard.dismiss();
    records.change({ id: record.id, title: record.title, version: form.version }, differs(all, { ...record, ...from }));
    onClose();
  };
  return (
    <Box>
      {can("title") && <><Words look="small">{t("Title")}</Words><Field testID="title" value={form.title} onChangeText={(title) => set({ title })} accessibilityLabel={t("Title")} maxLength={500} /></>}
      {can("body") && <><Words look="small">{t("Text")}</Words><Field testID="body" multiline value={form.body} onChangeText={(body) => set({ body })} accessibilityLabel={t("Text")} style={styles.body} /></>}
      {task && can("status") && <><Words look="small">{t("Status")}</Words><Row>{Object.entries(STATUSES).map(([status, label]) => <Choice key={status} label={t(label)} chosen={form.status === status} onPress={() => set({ status })} />)}</Row></>}
      {task && can("priority") && <><Words look="small">{t("Priority")}</Words><Row>{Object.entries(PRIORITIES).map(([priority, label]) => <Choice key={priority} label={t(label)} chosen={form.priority === priority} onPress={() => set({ priority })} />)}</Row></>}
      {task && can("dueAt") && <><Words look="small">{t("Due date")}{form.due && !wrong ? `: ${day(form.due)}${form.from.dueAt?.includes("T") ? `, ${time(form.from.dueAt)}` : ""}` : ""}</Words><Field value={form.due} onChangeText={(due) => set({ due: due.trim() })} accessibilityLabel={t("Due date")} placeholder="2030-12-31" autoCorrect={false} keyboardType="numbers-and-punctuation" maxLength={10} />
        {wrong && <Words look="bad" live>{t("Write the day like this: {example}", { example: "2030-12-31" })}</Words>}</>}
      {can("tags") && <><Words look="small">{t("Tags, separated by commas")}</Words><Field value={form.tags} onChangeText={(tags) => set({ tags })} accessibilityLabel={t("Tags, separated by commas")} autoCapitalize="none" /></>}
      <Row><Button main label={t("Save")} disabled={wrong || can("title") && !form.title.trim()} onPress={save} /><Button label={t("Cancel")} onPress={onClose} /></Row>
    </Box>
  );
}

const styles = StyleSheet.create({
  all: { flex: 1 },
  page: { padding: 16, width: "100%", maxWidth: 640, alignSelf: "center", gap: 16 },
  top: { gap: 12 },
  item: { borderBottomWidth: 1, paddingBottom: 12, gap: 2, minHeight: 44 },
  choice: { minHeight: 44, minWidth: 44, borderWidth: 1, borderRadius: 7, paddingHorizontal: 12, alignItems: "center", justifyContent: "center" },
  link: { minHeight: 44, justifyContent: "center" },
  both: { gap: 4 },
  body: { minHeight: 160, maxHeight: 420 },
  wait: { padding: 16 },
});
