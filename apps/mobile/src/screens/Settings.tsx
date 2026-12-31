import { Alert } from "react-native";
import type { MessageKey } from "../../../desktop/src/i18n";
import { hostOf } from "../phone/code";
import { WISHES, type Computer, type Right } from "../phone/phone";
import type { Texts } from "../system/texts";
import { phone } from "../system/world";
import { Box, Button, Row, Words } from "../ui";
import { Missing } from "./Notes";

const WHAT: Record<Right, MessageKey> = { note: "Write notes", today: "See what is due", done: "Check tasks off", ahead: "See the next two weeks" };

export function Settings({ computer, onClose, texts }: { computer: Computer; onClose(): void; texts: Texts }) {
  const { t } = texts;
  const leave = () => Alert.alert(t("Disconnect this phone?"), t("Notes that wait stay on this phone. Your computer keeps the phone in its list until you press “End” there."), [
    { text: t("Cancel"), style: "cancel" },
    { text: t("Disconnect"), style: "destructive", onPress: () => { void phone.forget(); onClose(); } },
  ]);
  return (
    <Box>
      <Words look="head">{hostOf(computer.address)}</Words>
      <Words look="small">{t("Name of this phone")}: {computer.name}</Words>
      <Words look="small">{t("What this phone may do there")}</Words>
      {WISHES.filter((right) => computer.may.includes(right)).map((right) => <Words key={right}>{t(WHAT[right])}: {t("Allowed")}</Words>)}
      {/* What an older Solum does not know cannot be asked for there. */}
      {WISHES.filter((right) => !computer.may.includes(right) && (computer.knows ?? ["note", "today"]).includes(right)).map((right) => <Missing key={right} right={right} texts={texts} />)}
      <Row><Button label={t("Close")} onPress={onClose} /><Button bad label={t("Disconnect")} onPress={leave} /></Row>
    </Box>
  );
}
