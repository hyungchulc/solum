import { StyleSheet, View } from "react-native";
import { dayIn, isOfToday, timeOf } from "../phone/due";
import type { PhoneState } from "../phone/phone";
import type { Texts } from "../system/texts";
import { phone } from "../system/world";
import { Box, Button, Row, useColors, Words } from "../ui";
import { Missing, TROUBLE } from "./Notes";

/** What is due today or overdue, by the day of the computer. A list of another day never stands under "Today". */
export function Due({ state: { due, dueTrouble, looking }, now, texts }: { state: PhoneState; /** So that midnight changes what is shown. */ now: number; texts: Texts }) {
  const { t, day, time, moment } = texts, colors = useColors(), today = !!due && isOfToday(due, now);
  const here = dayIn(Intl.DateTimeFormat().resolvedOptions().timeZone, now);
  return (
    <Box>
      <Words look="head">{!due || today ? t("Today") : day(due.day)}</Words>
      {due && !today && <Words look="warning">{t("This is the list of {day}. The one of today is not here yet.", { day: day(due.day) })}</Words>}
      {due && today && here !== due.day && <Words look="small">{t("Today is {day} on your computer.", { day: day(due.day) })}</Words>}
      {dueTrouble === "not_allowed" ? <Missing right="today" texts={texts} /> : (dueTrouble === "unreachable" || dueTrouble === "later") && <Words look="small" live>{t(TROUBLE[dueTrouble])}</Words>}
      {!due && !dueTrouble && !looking && <Words look="small">{t("Nothing from your computer yet.")}</Words>}
      {due && today && !due.items.length && <Words>{t("Nothing is due today.")}</Words>}
      {due?.items.map((item) => {
        const { at, another } = timeOf(item, due), when = [another && day(another), at && time(at)].filter(Boolean).join(" ");
        return (
          <View key={item.id} accessible style={[styles.one, { borderColor: colors.line }]}>
            <Words>{item.title}</Words>
            {(item.overdue || when) && <Words look={item.overdue ? "warning" : "small"}>{[item.overdue && t("Overdue"), when].filter(Boolean).join(" · ")}</Words>}
          </View>
        );
      })}
      {due?.more && <Words look="small">{t("There is more on your computer.")}</Words>}
      {due && <Words look="small">{t("As of {time}", { time: moment(due.at) })}</Words>}
      {dueTrouble !== "not_allowed" && <Row><Button label={t("Refresh")} disabled={looking} onPress={() => void phone.look()} /></Row>}
    </Box>
  );
}

const styles = StyleSheet.create({ one: { borderTopWidth: 1, paddingTop: 10, gap: 2 } });
