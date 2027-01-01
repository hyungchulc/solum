/** What Home says about a task or an event that it was asked to add or to change. The first two only stand next to a receipt. */
export const HOME_CHANGE_TEXTS = {
  created: "Added to One DB.",
  edited: "Changed in One DB.",
  unclear: "Nothing was changed. Say what to add, or which task or event to change and how.",
  unknown: "Nothing was changed. No task, event or project has this name.",
  several: "Nothing was changed. More than one record fits this name. Write its whole title, or open it in One DB.",
  already: "Nothing was changed. It is so already.",
  notHere: "Nothing was changed. This chat cannot change records from here.",
  touchesOff: "Personal touches are off. You can turn them on again in Settings → General.",
} as const;
