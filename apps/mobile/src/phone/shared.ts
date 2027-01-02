export interface SharedPart { value: string; shareType: string }

/** The IANA time zone of this phone, such as `America/New_York`, which the computer reads its days on (#902). */
export const phoneZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

/**
 * The text of a note for what another app has shared: its title and its address, each on a line of its own. The title becomes the one
 * of the note. A part that is in another one already is left out, because many apps send the address twice.
 */
export function noteOf(parts: readonly SharedPart[]): string {
  const said = parts.filter(({ shareType }) => shareType === "text" || shareType === "url").map(({ value, shareType }) => ({ value: value.trim(), url: shareType === "url" })).filter(({ value }) => value);
  const left = said.filter(({ value }, at) => !said.some((other, place) => place !== at && other.value.includes(value) && (other.value !== value || place < at)));
  return [...left.filter(({ url }) => !url), ...left.filter(({ url }) => url)].map(({ value }) => value).join("\n");
}
