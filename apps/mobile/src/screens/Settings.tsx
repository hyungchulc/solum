import { Alert } from "react-native";
import { hostOf } from "../phone/code";
import type { Computer } from "../phone/phone";
import type { Texts } from "../system/texts";
import { phone } from "../system/world";
import { Box, Button, Row, Words } from "../ui";

export function Settings({ computer, onClose, texts: { t } }: { computer: Computer; onClose(): void; texts: Texts }) {
  const leave = () => Alert.alert(t("Disconnect this phone?"), t("Notes that wait stay on this phone. Your computer keeps the phone in its list until you press “End” there."), [
    { text: t("Cancel"), style: "cancel" },
    { text: t("Disconnect"), style: "destructive", onPress: () => { void phone.forget(); onClose(); } },
  ]);
  return (
    <Box>
      <Words look="head">{hostOf(computer.address)}</Words>
      <Words look="small">{t("Name of this phone")}: {computer.name}</Words>
      <Words look="small">{t("What this phone may do there")}</Words>
      <Words>{t("Write notes")}: {t(computer.may.includes("note") ? "Allowed" : "Off")}</Words>
      <Words>{t("See what is due")}: {t(computer.may.includes("today") ? "Allowed" : "Off")}</Words>
      <Row><Button label={t("Close")} onPress={onClose} /><Button bad label={t("Disconnect")} onPress={leave} /></Row>
    </Box>
  );
}
