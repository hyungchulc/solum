import { StyleSheet, View } from "react-native";
import { dayIn, daysAhead, isOfToday, timeOf } from "../phone/due";
import type { PhoneState } from "../phone/phone";
import type { Texts } from "../system/texts";
import { phone } from "../system/world";
import { Box, Button, Check, Row, useColors, Words } from "../ui";
import { Missing, TROUBLE, way } from "./Notes";

type Shown = { state: PhoneState; /** So that midnight changes what is shown. */ now: number; texts: Texts };
const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** What is due today or overdue, by the day of the computer. A list of another day never stands under "Today". */
export function Due({ state: { due, dueTrouble, looking, checked, checkTrouble, computer }, now, texts }: Shown) {
  const { t, day, time, moment } = texts, colors = useColors(), today = !!due && isOfToday(due, now), checks = !!computer?.may.includes("done");
  return (
    <Box>
      <Words look="head">{!due || today ? t("Today") : day(due.day)}</Words>
      {due && !today && <Words look="warning">{t("This is the list of {day}. The one of today is not here yet.", { day: day(due.day) })}</Words>}
      {due && today && dayIn(zone(), now) !== due.day && <Words look="small">{t("Today is {day} on your computer.", { day: day(due.day) })}</Words>}
      {dueTrouble === "not_allowed" ? <Missing right="today" texts={texts} /> : (dueTrouble === "unreachable" || dueTrouble === "later") && <Words look="small" live>{t(way(TROUBLE[dueTrouble]))}</Words>}
      {!due && !dueTrouble && !looking && <Words look="small">{t("Nothing from your computer yet.")}</Words>}
      {due && today && !due.items.length && <Words>{t("Nothing is due today.")}</Words>}
      {due?.items.map((item) => {
        const { at, another } = timeOf(item, due), when = [another && day(another), at && time(at)].filter(Boolean).join(" "), mine = checked[item.id];
        const words = <>
          <Words style={mine?.done && styles.done}>{item.title}</Words>
          {(item.overdue || when) && <Words look={item.overdue && !mine?.done ? "warning" : "small"}>{[item.overdue && t("Overdue"), when].filter(Boolean).join(" · ")}</Words>}
          {mine?.waits && checkTrouble && checkTrouble !== "ended" && <Words look="small">{t("It goes to your computer when that can be reached.")}</Words>}
        </>;
        return (
          <View key={item.id} style={[styles.one, { borderColor: colors.line }]}>
            {checks && item.type === "task" ? <Check label={[item.title, item.overdue && t("Overdue"), when].filter(Boolean).join(", ")} checked={!!mine?.done} onPress={() => phone.check(item.id, !mine?.done)}>{words}</Check> : <View accessible>{words}</View>}
          </View>
        );
      })}
      {due?.more && <Words look="small">{t("There is more on your computer.")}</Words>}
      {due && <Words look="small">{t("As of {time}", { time: moment(due.at) })}</Words>}
      {dueTrouble !== "not_allowed" && <Row><Button label={t("Refresh")} disabled={looking} onPress={() => void phone.look()} /></Row>}
    </Box>
  );
}

/** The next two weeks without today, which has its own list. */
export function Ahead({ state: { ahead }, now, texts }: Shown) {
  const { t, day, time, moment } = texts, colors = useColors();
  if (!ahead) return null;
  const days = daysAhead(ahead, zone(), now);
  return (
    <Box>
      <Words look="head">{t("The next two weeks")}</Words>
      {!days.length && <Words>{t("Nothing is planned.")}</Words>}
      {days.map((one) => (
        <View key={one.day} style={[styles.one, { borderColor: colors.line }]}>
          <Words look="small">{day(one.day)}</Words>
          {one.items.map(({ id, title, at }) => <View key={id} accessible><Words>{at ? `${time(at)}  ${title}` : title}</Words></View>)}
        </View>
      ))}
      {ahead.more && <Words look="small">{t("There is more on your computer.")}</Words>}
      <Words look="small">{t("As of {time}", { time: moment(ahead.at) })}</Words>
    </Box>
  );
}

const styles = StyleSheet.create({ one: { borderTopWidth: 1, paddingTop: 10, gap: 2 }, done: { textDecorationLine: "line-through", opacity: 0.6 } });
