import { useState, useSyncExternalStore, type ReactNode } from "react";
import { Alert, Keyboard, StyleSheet, View } from "react-native";
import type { MessageKey } from "../../../desktop/src/i18n";
import { canSave, NOTE_LIMIT, titleOf, type Note, type PhoneState, type Right, type Trouble } from "../phone/phone";
import { files, pick, type Picked } from "../system/files";
import { LONGEST_MS, sound } from "../system/sound";
import type { Texts } from "../system/texts";
import { phone } from "../system/world";
import { Box, Button, Field, Row, useColors, Words } from "../ui";

export const TROUBLE: Record<Exclude<Trouble, "not_allowed" | "ended">, MessageKey> = {
  unreachable: "Your computer cannot be reached. It may be asleep, or Tailscale may be off on one of the two.",
  later: "Your computer asks to wait a moment. Try again soon.",
};

/** A note that is written here, comes from another app, or is changed while it waits. */
export function Editor({ start = "", label, save, onSave, onCancel, texts: { t }, focus, more, children }: { start?: string; /** What the button says. */ save?: string; /** There is something besides the words, so they can be missing. */ more?: boolean; children?: ReactNode; label: string; onSave(text: string): void; onCancel?(): void; texts: Texts; focus?: boolean }) {
  const [text, setText] = useState(start), long = text.length > NOTE_LIMIT;
  return <>
    <Field testID="note" multiline value={text} onChangeText={setText} autoFocus={focus} accessibilityLabel={label} placeholder={label} style={styles.note} />
    {long ? <Words look="bad" live>{t("A note can have at most {count} characters.", { count: NOTE_LIMIT })}</Words> : <Words look="small">{t("#tags work here too.")}</Words>}
    {children}
    <Row>
      <Button main label={save ?? t("Save")} disabled={long || !more && !canSave(text)} onPress={() => { Keyboard.dismiss(); onSave(text); setText(""); }} />
      {onCancel && <Button label={t("Cancel")} onPress={onCancel} />}
    </Row>
  </>;
}

export function NewNote({ state, texts }: { state: PhoneState; texts: Texts }) {
  const { t } = texts, [last, setLast] = useState<string>(), [photos, setPhotos] = useState<Picked[]>([]), [said, setSaid] = useState<MessageKey>(), speaks = useSyncExternalStore(sound.subscribe, () => sound.state), waits = last !== undefined && state.notes.some(({ key }) => key === last);
  // An older Solum on the computer takes no files.
  const { computer } = state, may = !computer || computer.ended || (computer.knows ?? []).includes("files");
  const add = async (from: "library" | "camera") => {
    setSaid(undefined);
    try { const got = await pick(from); if (got === "refused") setSaid("The camera is switched off for Solum in the settings of this phone."); else setPhotos((all) => [...all, ...got]); } catch { setSaid("That photo could not be read."); }
  };
  const speak = async () => {
    setSaid(undefined);
    try { if (await sound.start() === "refused") setSaid("The microphone is switched off for Solum in the settings of this phone."); } catch { setSaid("The recording did not work."); }
  };
  const save = async (text: string) => {
    let all = photos;
    setPhotos([]); setSaid(undefined);
    if (speaks.on) try { const spoken = await sound.stop(t("Spoken note")); if (spoken) all = [...photos, spoken]; else setSaid("The recording did not work."); } catch { setSaid("The recording did not work."); }
    // What was written stays, also when the recording is lost.
    setLast(phone.write(text, all) ?? undefined);
  };
  return (
    <Box>
      <Words look="head">{t("Write a note")}</Words>
      <Editor label={t("Write a note")} save={speaks.on ? t("Stop and save") : undefined} texts={texts} more={photos.length > 0 || speaks.on} onSave={(text) => void save(text)}>
        {photos.map((photo) => <Row key={photo.place}><Words look="small" style={styles.name}>{photo.name}</Words><Button label={t("Remove")} hint={photo.name} onPress={() => { files.delete(photo.place); setPhotos((all) => all.filter((one) => one !== photo)); }} /></Row>)}
        {said && <Words look="warning" live>{t(said)}</Words>}
        {speaks.on && <>
          <Words style={styles.time}>{t("Recording: {time}", { time: clock(speaks.ms) })}</Words>
          <Words look="small" live>{t(speaks.ms >= LONGEST_MS ? "A spoken note can have 30 minutes. What you said until now is kept." : speaks.rests ? "The recording rests." : "It rests while Solum is not on the screen.")}</Words>
          <Row><Button bad label={t("Discard the recording")} onPress={() => void sound.discard()} /></Row>
        </>}
        {may && <Row>{!speaks.on && <Button label={t("Speak")} hint={t("Write a note")} onPress={() => void speak()} />}<Button label={t("Add photos")} onPress={() => void add("library")} /><Button label={t("Take a photo")} onPress={() => void add("camera")} /></Row>}
      </Editor>
      {last !== undefined && !(waits && state.sending) && <Words look="small" live>{waits ? t("Saved on this phone. It goes to your computer when that can be reached.") : t("Saved on your computer.")}</Words>}
    </Box>
  );
}

const OFF: Record<Right, MessageKey> = {
  note: "Writing notes is switched off for this phone on your computer.",
  today: "Seeing what is due is switched off for this phone on your computer.",
  done: "Checking tasks off is switched off for this phone on your computer.",
  ahead: "Seeing the next two weeks is switched off for this phone on your computer.",
  chat: "Chatting is switched off for this phone on your computer.",
  files: "Sending photos and spoken notes is switched off for this phone on your computer.",
};

/** The question for a right that was switched off at the computer. */
export function Missing({ right, texts: { t } }: { right: Right; texts: Texts }) {
  const [said, setSaid] = useState<MessageKey>(), [busy, setBusy] = useState(false);
  const ask = async () => {
    setBusy(true);
    const answer = await phone.askFor(right);
    setBusy(false);
    setSaid(answer === "asked" ? "Now say yes on your computer." : answer === "lately" ? "You were asked about this on your computer less than an hour ago. You can switch it on there yourself." : answer === "unreachable" || answer === "later" ? TROUBLE[answer] : undefined);
  };
  return <>
    <Words look="warning">{t(OFF[right])}</Words>
    {said && <Words look="small" live>{t(said)}</Words>}
    <Row><Button label={t("Ask for it")} disabled={busy} onPress={() => void ask()} /></Row>
  </>;
}

const FULL = { day_full: "Your devices have sent as much as they may for today. The rest goes later by itself.", too_many: "Other files are still on their way. These go after them.", no_room: "Your computer has too little free space for this." } as const satisfies Record<string, MessageKey>;
const NOT = { too_large: "{name} has more than 100 MB, so your computer does not take it.", place: "Your computer cannot take the place where it was taken out of {name}. Send it with the place?", refused: "Your computer does not take {name}." } as const satisfies Record<string, MessageKey>;

/** Everything that is not on the computer yet, and why. */
export function Waiting({ state: { notes, trouble, fileTrouble, computer, sending }, texts }: { state: PhoneState; texts: Texts }) {
  const { t } = texts, colors = useColors();
  if (!notes.length) return null;
  return (
    <Box>
      <Words look="head">{t("Waiting on this phone: {count}", { count: notes.length })}</Words>
      {computer && !computer.ended && trouble === "not_allowed" ? <Missing right="note" texts={texts} />
        : (trouble === "unreachable" || trouble === "later") && <>
          <Words look="small" live>{t(TROUBLE[trouble])} {t("The notes stay here until then.")}</Words>
          <Row><Button label={t("Try again")} disabled={sending} onPress={() => void phone.send()} /></Row>
        </>}
      {notes.some(({ files }) => files.length) && computer && !computer.ended && (fileTrouble === "not_allowed" ? <Missing right="files" texts={texts} /> : fileTrouble && fileTrouble in FULL && <Words look="small" live>{t(FULL[fileTrouble as keyof typeof FULL])}</Words>)}
      {notes.map((note) => <View key={note.key} style={[styles.one, { borderColor: colors.line }]}><One note={note} texts={texts} /></View>)}
    </Box>
  );
}

function One({ note, texts }: { note: Note; texts: Texts }) {
  const { t, moment } = texts, [edits, setEdits] = useState(false), photos = note.files.filter(({ spoken }) => !spoken).length, title = titleOf(note.text) || note.text.trim() || note.files[0]?.name || "…";
  // Once it was sent, another text would be another note there.
  if (edits && !note.sentAs) return <Editor focus start={note.text} label={t("Edit")} texts={texts} more={note.files.length > 0} onCancel={() => setEdits(false)} onSave={(text) => { phone.rewrite(note.key, text); setEdits(false); }} />;
  const remove = () => Alert.alert(t("Delete this note?"), title, [{ text: t("Cancel"), style: "cancel" }, { text: t("Delete"), style: "destructive", onPress: () => phone.drop(note.key) }]);
  return <>
    <Words>{title}</Words>
    <Words look="small">{moment(note.writtenAt)}{photos ? ` · ${t("Photos: {count}", { count: photos })}` : ""}{photos < note.files.length ? ` · ${t("Spoken note")}` : ""}</Words>
    {note.files.filter(({ why }) => why).map(({ key, name, why }) => <View key={key} style={styles.ask}><Words look="warning">{t(NOT[why as keyof typeof NOT] ?? NOT.refused, { name })}</Words>
      <Row>{why === "place" && <Button label={t("Send it with the place")} hint={name} onPress={() => phone.decideFile(key, true)} />}<Button label={t("Do not send it")} hint={name} onPress={() => phone.decideFile(key, false)} /></Row></View>)}
    {note.unsure && <Words look="warning">{t("It may be on your computer already.")}</Words>}
    {note.refused && <Words look="bad">{t("Your computer does not take this note.")}</Words>}
    <Row>
      {note.unsure && <Button label={t("Send anyway")} hint={title} onPress={() => phone.sendAgain(note.key)} />}
      {!note.sentAs && <Button label={t("Edit")} hint={title} onPress={() => setEdits(true)} />}
      <Button bad label={t("Delete")} hint={title} onPress={remove} />
    </Row>
  </>;
}

/** As 0:07 and 12:30. */
const clock = (ms: number) => `${Math.floor(ms / 60_000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}`;

const styles = StyleSheet.create({
  time: { fontVariant: ["tabular-nums"] },
  name: { flexShrink: 1, alignSelf: "center" },
  ask: { gap: 8 },
  note: { minHeight: 96, maxHeight: 320 },
  one: { borderTopWidth: 1, paddingTop: 12, gap: 8 },
});
