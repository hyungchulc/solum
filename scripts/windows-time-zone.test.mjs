// Sets the computer to another time zone and back, and looks whether a running Solum follows it (#830). Only on the Windows of CI, which
// nobody else uses: a test changes no computer of a user.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { test } from "node:test";

const skip = process.platform !== "win32" ? "Only Windows needs this." : !process.env.GITHUB_ACTIONS && "It would change the time zone of this computer.";

test("a new time zone of Windows counts without a restart", { skip }, async () => {
  delete process.env.TZ;
  const here = () => Intl.DateTimeFormat().resolvedOptions().timeZone, at8 = (timeZone) => nextSlot("0 8 * * *", new Date("2030-01-10T00:00:00Z"), timeZone).toISOString();
  const before = here(), built = (name) => import(new URL(`../packages/core/dist/scheduler/${name}.js`, import.meta.url).href);
  const { nextSlot } = await built("cron"), { followTimeZone } = await built("windowsZone");
  const tzutil = (...args) => execFileSync(join(process.env.SystemRoot, "System32", "tzutil.exe"), args, { encoding: "utf8", windowsHide: true }).trim();
  const saved = tzutil("/g"), away = saved.startsWith("Korea") ? ["Line Islands Standard Time", "Pacific/Kiritimati"] : ["Korea Standard Time", "Asia/Seoul"];
  await followTimeZone();
  assert.equal(here(), before);
  try {
    tzutil("/s", away[0]);
    assert.equal(here(), before, "Node does not see it by itself");
    const from = performance.now();
    await followTimeZone();
    console.log(`Asked Windows in ${Math.round(performance.now() - from)} ms.`);
    assert.deepEqual([here(), at8(), process.env.TZ], [away[1], at8(away[1]), undefined]);
    tzutil("/s", "Eastern Standard Time_dstoff");
    await followTimeZone();
    assert.equal(here(), "Etc/GMT+5");
  } finally {
    tzutil("/s", saved);
  }
  await followTimeZone();
  assert.deepEqual([here(), at8()], [before, at8(before)]);
});
