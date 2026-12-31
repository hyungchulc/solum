import * as Notifications from "expo-notifications";
import * as TaskManager from "expo-task-manager";
import { Platform } from "react-native";
import { isOver, remindersOf, type Reminder } from "../phone/reminders";
import { getTexts, type Texts } from "./texts";
import { phone, ready } from "./world";

const CHANNEL = "due", TASK = "task", DONE = "done", PRESSED = "reminder-pressed";
const ios = Platform.OS === "ios";

// Also while the app is open.
Notifications.setNotificationHandler({ handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: true, shouldSetBadge: false }) });

/** What is planned at the system is what the last lists say, after each change of them. */
let last = "", works: Promise<void> = Promise.resolve();
function plan(): Promise<void> {
  const reminders = remindersOf(phone.state, Date.now()), now = JSON.stringify([reminders, phone.state.checked]);
  if (now === last) return works;
  last = now;
  return works = works.then(async () => {
    const texts = await getTexts();
    if (reminders.length) await prepare(texts);
    const wanted = new Map(reminders.map((one) => [one.id, one]));
    for (const { identifier } of await Notifications.getAllScheduledNotificationsAsync()) if (!wanted.has(identifier)) await Notifications.cancelScheduledNotificationAsync(identifier);
    for (const one of reminders) await Notifications.scheduleNotificationAsync({ identifier: one.id, content: contentOf(one, texts), trigger: triggerOf(one) });
    for (const { request } of await Notifications.getPresentedNotificationsAsync()) if (isOver(request.identifier, phone.state)) await Notifications.dismissNotificationAsync(request.identifier);
  }).catch(() => { last = ""; /* The next change tries again. */ });
}

async function prepare({ t }: Texts) {
  if (!ios) await Notifications.setNotificationChannelAsync(CHANNEL, { name: t("Reminders on this phone"), importance: Notifications.AndroidImportance.HIGH });
  // iOS tells a closed app of a button only when the button opens it. Android lets the task below do it.
  await Notifications.setNotificationCategoryAsync(TASK, [{ identifier: DONE, buttonTitle: t("Done"), options: { opensAppToForeground: ios } }]);
}

function contentOf({ type, check, title, at, begins, known }: Reminder, { t, day, time, moment, date }: Texts): Notifications.NotificationContentInput {
  const task = type === "task", whole = begins.length === 10, same = new Date(whole ? `${begins}T12:00` : begins).toDateString() === new Date(at).toDateString();
  const when = whole ? (!same ? (task ? t("Due {date}", { date: day(begins) }) : day(begins)) : task ? t("Due today") : t("Today"))
    : t(task ? "Due at {time}" : "Begins at {time}", { time: same ? time(begins) : date(Date.parse(begins)) + " " + time(begins) });
  return { title, body: `${when}\n${t("As of {time}", { time: moment(known) })}`, sound: true, /* Before its day the computer takes no “Done” from here, and without the right never. */ ...(check && same && { categoryIdentifier: TASK }) };
}

/** A whole day follows the clock of the phone. On Android that is the clock at the time of the last contact. */
const triggerOf = ({ at, clock }: Reminder): Notifications.SchedulableNotificationTriggerInput => (clock && ios
  ? { type: Notifications.SchedulableTriggerInputTypes.CALENDAR, ...clock, repeats: false }
  : { type: Notifications.SchedulableTriggerInputTypes.DATE, date: at, channelId: CHANNEL });

async function pressed({ actionIdentifier, notification }: Notifications.NotificationResponse) {
  if (actionIdentifier !== DONE) return;
  await ready;
  phone.check(notification.request.identifier, true);
  await Notifications.dismissNotificationAsync(notification.request.identifier);
  await phone.send();
}
TaskManager.defineTask<Notifications.NotificationTaskPayload>(PRESSED, async ({ data }) => {
  if (data && "actionIdentifier" in data) await pressed(data);
  return Notifications.BackgroundNotificationTaskResult.NoData;
});
if (!ios) void Notifications.registerTaskAsync(PRESSED).catch(() => { /* The button then opens nothing, and the app still can check it off. */ });
Notifications.addNotificationResponseReceivedListener((response) => { void pressed(response); });
// The press that has started the app came before anybody listened.
const first = Notifications.getLastNotificationResponse();
if (first) { Notifications.clearLastNotificationResponse(); void pressed(first); }

phone.subscribe(() => { void plan(); });
void ready.then(plan);
/** For the work in the background, which must not end before. */
export const planned = async () => { await plan(); };

/** Turns them on after a yes to the question of the system. False when the person has said no there. */
export async function startReminding(): Promise<boolean> {
  await prepare(await getTexts());
  const { granted } = await Notifications.requestPermissionsAsync({ ios: { allowAlert: true, allowSound: true } });
  if (granted) phone.setRemind(true);
  return granted;
}
/** The person can have changed it in the settings of the phone since. */
export const mayRemind = async () => (await Notifications.getPermissionsAsync()).granted;
