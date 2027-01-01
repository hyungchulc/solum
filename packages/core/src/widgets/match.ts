import { completeDashboardLayout, type DashboardCard, type DashboardLayout } from "../settings/dashboardLayout.js";
import type { WidgetSpec } from "../types.js";
import { sameWidget } from "./description.js";
import type { MadeWidget } from "./store.js";

export interface WidgetMatch {
  saved?: MadeWidget;
  card?: DashboardCard;
}

/** The built-in Usage card includes the last seven days, with all models together. */
function builtIn(widget: WidgetSpec) {
  const [part] = widget.parts;
  return widget.parts.length === 1 && part?.kind === "usage" && part.period === "last_7_days" && part.groupBy === "total";
}

/** Changing a card's name or size does not change what it shows. */
export const sameWidgetContents = (a: WidgetSpec, b: WidgetSpec) => sameWidget({ ...a, title: b.title, size: b.size }, b);

/** A direct edit follows its id. A fresh request also finds an equivalent card that was renamed or resized. */
export function matchWidget(widget: WidgetSpec, made: MadeWidget[], layout: DashboardLayout, about?: string): WidgetMatch {
  const { cards } = completeDashboardLayout(layout);
  const own = made.find(({ id }) => id === about);
  const saved = own ?? made.find((item) => sameWidgetContents(item.widget, widget));
  if (saved) return { saved, card: cards.find((card) => card.widgetId === saved.id) };
  if (builtIn(widget)) return { card: cards.find((card) => card.kind === "usage") };
  return {};
}
