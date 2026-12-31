import { useEffect, useState } from "react";
import { Alert, AppState, Linking } from "react-native";
import type { MessageKey } from "../../../desktop/src/i18n";
import { hostOf } from "../phone/code";
import { WISHES, type Computer, type Right } from "../phone/phone";
import { mayRemind, startReminding } from "../system/reminders";
import type { Texts } from "../system/texts";
import { phone } from "../system/world";
import { Box, Button, Row, Words } from "../ui";
import { Missing } from "./Notes";

const WHAT: Record<Right, MessageKey> = { note: "Write notes", today: "See what is due", done: "Check tasks off", ahead: "See the next two weeks", chat: "Chat with your AI", files: "Send photos and spoken notes", records: "Read the records that you choose for it", change: "Change what is written in the records that it may read" };

export function Settings({ computer, remind, onClose, texts }: { computer: Computer; remind: boolean; onClose(): void; texts: Texts }) {
  const { t } = texts;
  const leave = () => Alert.alert(t("Disconnect this phone?"), t("Notes that wait stay on this phone. Your computer keeps the phone in its list until you press “End” there."), [
    { text: t("Cancel"), style: "cancel" },
    { text: t("Disconnect"), style: "destructive", onPress: () => { void phone.forget(); onClose(); } },
  ]);
  return <>
    <Box>
      <Words look="head">{hostOf(computer.address)}</Words>
      <Words look="small">{t("Name of this phone")}: {computer.name}</Words>
      <Words look="small">{t("What this phone may do there")}</Words>
      {WISHES.filter((right) => computer.may.includes(right)).map((right) => <Words key={right}>{t(WHAT[right])}: {t("Allowed")}</Words>)}
      {/* What an older Solum does not know cannot be asked for there. */}
      {WISHES.filter((right) => !computer.may.includes(right) && (computer.knows ?? ["note", "today"]).includes(right)).map((right) => <Missing key={right} right={right} texts={texts} />)}
      <Row><Button label={t("Close")} onPress={onClose} /><Button bad label={t("Disconnect")} onPress={leave} /></Row>
    </Box>
    {(computer.may.includes("today") || computer.may.includes("ahead")) && <Reminding on={remind} days={computer.may.includes("ahead")} texts={texts} />}
  </>;
}

/** What this phone tells by itself. */
function Reminding({ on, days, texts: { t } }: { on: boolean; days: boolean; texts: Texts }) {
  const [refused, setRefused] = useState(false);
  // The person can change it in the settings of the phone and come back.
  useEffect(() => {
    if (!on && !refused) return;
    const look = () => void mayRemind().then((may) => setRefused(!may), () => {});
    look();
    const app = AppState.addEventListener("change", (next) => { if (next === "active") look(); });
    return () => app.remove();
  }, [on, refused]);
  return (
    <Box>
      <Words look="head">{t("Reminders on this phone")}</Words>
      <Words look="small">{t("This phone tells you by itself when something is due, also without a connection. The times and calendars are the ones that you have chosen for reminders in Solum on your computer.")}</Words>
      <Words look="small">{t("The lock screen shows the title too, unless the settings of this phone hide it.")}</Words>
      {on && <Words look="small">{t("Your computer tells you too, unless you switch that off in its settings.")}</Words>}
      {!days && <Words look="small">{t("Only what is due today is told, because this phone may not see the next two weeks.")}</Words>}
      {refused && <Words look="warning" live>{t("Notifications of Solum are switched off in the settings of this phone.")}</Words>}
      <Row>
        {refused && <Button label={t("Open Settings")} onPress={() => void Linking.openSettings()} />}
        {on ? <Button label={t("Turn off")} onPress={() => phone.setRemind(false)} /> : <Button label={t("Tell me on this phone")} onPress={() => void startReminding().then((may) => setRefused(!may), () => setRefused(true))} />}
      </Row>
    </Box>
  );
}
