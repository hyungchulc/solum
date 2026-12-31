// When an event ends that a person makes here. The desktop app imports this file too, so nothing here may need Node at run time.

const HOUR = 3_600_000, DAY = 86_400_000;

/**
 * The end of a new event of which only the start was said: an hour later, as calendars do it. A day has none, because it is the whole day.
 * Without an end nothing knows when it is over, such as a job that waits for that.
 */
export const usualEnd = (start: string | undefined): string | undefined => (start && start.length > 10 ? new Date(Date.parse(start) + HOUR).toISOString() : undefined);

/** The end as it is meant. "From 23:00 to 1:00" ends on the next day. More than half a day away it is a slip and no night, and stays as it was said. */
export function nightEnd(start: string | undefined, end: string | undefined): string | undefined {
  if (!start || !end || start.length === 10 || end.length === 10) return end;
  const next = new Date(end);
  next.setDate(next.getDate() + 1);
  const long = next.getTime() - Date.parse(start);
  return Date.parse(end) < Date.parse(start) && long > 0 && long < DAY / 2 ? next.toISOString() : end;
}
