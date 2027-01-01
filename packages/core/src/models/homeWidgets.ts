/** What Home says about a widget that it was asked for. The first one only stands next to the widget. */
export const HOME_WIDGET_TEXTS = {
  proposed: "This is the widget with what is in Solum now. Nothing is saved before your yes.",
  noData: "This card can show tasks, events, notes, projects, Solum usage, a clock, a countdown or your own text. The requested data isn’t available.",
  oldNoData: "Solum has no data for this, so it made no widget and nothing else instead. A widget can show your tasks, events, notes and projects, a clock, a countdown or a text of yours.",
  failed: "The AI that you chose here could not describe a widget for this, so none was made and nothing was saved. Try it with another AI, or start from one of the ready ones under “Arrange the first screen”.",
  unclear: "No widget was made. Say in one message what it should show.",
} as const;
