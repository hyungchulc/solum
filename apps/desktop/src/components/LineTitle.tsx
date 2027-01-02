import { ExampleBadge } from './Examples'

/** What a line in a card is about. It takes a second line before it is cut, and the whole of it is there when the pointer rests on it. */
export function LineTitle({ title, place, example }: { title: string; place?: string; example?: boolean }) {
  return <span className="first-row-main" dir="auto"><span className="line-clamp-2" title={place ? `${title} · ${place}` : title}>{title}{place && <span className="muted"> · {place}</span>}</span>{example && <ExampleBadge/>}</span>
}
