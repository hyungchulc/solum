import * as BackgroundTask from "expo-background-task";
import * as TaskManager from "expo-task-manager";
import { planned } from "./reminders";
import { phone, ready } from "./world";

const NAME = "send-notes";

// An extra. The system decides when it runs, if at all, so the notes also go when one is written and when the app is opened.
TaskManager.defineTask(NAME, async () => {
  await ready;
  // The lists too, so that this phone does not tell what was done elsewhere.
  await (phone.state.remind ? phone.open() : phone.send());
  await planned();
  return phone.state.trouble ? BackgroundTask.BackgroundTaskResult.Failed : BackgroundTask.BackgroundTaskResult.Success;
});
void BackgroundTask.registerTaskAsync(NAME, { minimumInterval: 15 }).catch(() => { /* Where the system allows none, all else goes on. */ });
