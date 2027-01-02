/**
 * Adapted from EvilCharts (MIT), Copyright (c) 2026 Gurbinder.
 * https://github.com/legions-developer/evilcharts
 * Dotted/hatched area and duotone bar patterns simplified for Solum's semantic tokens.
 * See EvilCharts.LICENSE for the license and original component paths.
 */
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Line, LineChart, Tooltip, XAxis, YAxis } from 'recharts'
import type { ModelUsageTotal } from '../../api'
import { formatDate, formatNumber, intlLocale, useI18n } from '../../i18n'
import { textScaleOf, useTheme } from '../../theme'

/** With `height`, index.css says how high the chart is, as in a card that somebody has made smaller, and this is only what it begins with. */
function ChartFrame({ label, table, height, children }: { label: string; table?: ReactNode; height?: number; children: (width: number, height: number) => ReactNode }) {
  const { t } = useI18n()
  const ref = useRef<HTMLDivElement>(null), fills = height !== undefined
  const [size, setSize] = useState({ width: 640, height: height ?? 0 })
  useEffect(() => {
    const element = ref.current!
    const update = ({ width, height }: { width: number; height: number }) => {
      const next = { width: Math.max(fills ? 40 : 120, Math.round(width)), height: fills ? Math.round(height) : 0 }
      if (width > 0) setSize(now => now.width === next.width && now.height === next.height ? now : next)
    }
    update(element.getBoundingClientRect())
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(entries => { if (entries[0]) update(entries[0].contentRect) })
    observer.observe(element)
    return () => observer.disconnect()
  }, [fills])
  return <div className="evil-chart" role="group" aria-label={label}>
    <div ref={ref} className={fills ? 'evil-chart-fill' : undefined} aria-hidden={table ? true : undefined}>{children(size.width, size.height)}</div>
    {table && <details className="chart-table"><summary>{t('View as table')}</summary>{table}</details>}
  </div>
}

/** The same numbers the chart draws, as a real table for keyboard and screen-reader users. */
function ChartTable({ label, columns, rows }: { label: string; columns: string[]; rows: (string | number)[][] }) {
  const { locale, t } = useI18n()
  return <div className="table-wrap" tabIndex={0} role="region" aria-label={`${label}: ${t('View as table')}`}><table>
    <thead><tr>{columns.map(column => <th key={column}>{column}</th>)}</tr></thead>
    <tbody>{rows.map((row, index) => <tr key={index}>{row.map((cell, column) => <td key={column} className={typeof cell === 'number' ? 'tabular-nums' : undefined}>{typeof cell === 'number' ? formatNumber(locale, cell) : cell}</td>)}</tr>)}</tbody>
  </table></div>
}

function ChartTooltip({ label, rows }: { label: ReactNode; rows: { name: string; value: number | string }[] }) {
  const { locale } = useI18n()
  return <div className="usage-chart-tooltip"><strong>{label}</strong>{rows.map(row => <div key={row.name}><span>{row.name}</span><b>{typeof row.value === 'number' ? formatNumber(locale, row.value) : row.value}</b></div>)}</div>
}

export function UsageTrendAreaChart({ data, metric = 'tokens' }: { data: { date: string; tokens: number; requests: number }[]; metric?: 'tokens' | 'requests' }) {
  const id = useId().replace(/:/g, '')
  const { t, locale } = useI18n()
  const scale = textScaleOf(useTheme().textSize)
  const label = t(metric === 'tokens' ? 'Tokens' : 'Requests')
  const table = <ChartTable label={t('Daily usage over time')} columns={[t('Date'), label]} rows={data.map(point => [formatDate(locale, point.date + 'T00:00:00'), point[metric]])}/>
  return <ChartFrame label={t('Daily usage over time')} table={table}>{width => <AreaChart width={width} height={240} data={data} margin={{ top: 16, right: 12, bottom: 0, left: 0 }} accessibilityLayer={false}>
    <defs>
      <linearGradient id={`${id}-fade`} x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="var(--accent)" stopOpacity={0.28}/><stop offset="100%" stopColor="var(--accent)" stopOpacity={0.02}/></linearGradient>
      <pattern id={`${id}-dots`} width="6" height="6" patternUnits="userSpaceOnUse"><circle cx="4" cy="4" r="0.6" fill="var(--accent)" fillOpacity={0.5}/></pattern>
    </defs>
    <CartesianGrid vertical={false} stroke="var(--border-subtle)" strokeDasharray="3 5"/>
    <XAxis dataKey="date" tickLine={false} axisLine={false} minTickGap={36} tick={{ fill: 'var(--label-tertiary)', fontSize: 11 * scale }} tickFormatter={value => formatDate(locale, value + 'T00:00:00')}/>
    <YAxis width={50 * scale} tickLine={false} axisLine={false} allowDecimals={false} tick={{ fill: 'var(--label-tertiary)', fontSize: 11 * scale }}/>
    <Tooltip cursor={{ stroke: 'var(--accent)', strokeDasharray: '3 3' }} content={({ active, payload, label: date }) => active && payload?.length ? <ChartTooltip label={formatDate(locale, String(date) + 'T00:00:00')} rows={[{ name: label, value: Number(payload[0].value) }]}/> : null}/>
    <Area type="monotone" dataKey={metric} name={label} stroke="var(--accent)" strokeWidth={2} fill={`url(#${id}-fade)`} isAnimationActive={false}/>
    <Area type="monotone" dataKey={metric} name={label} stroke="none" fill={`url(#${id}-dots)`} tooltipType="none" isAnimationActive={false}/>
  </AreaChart>}</ChartFrame>
}

/** One dot per run, evenly spaced. The scale is always the whole one, so a small change does not look like a large one. */
export function ScoreTrendChart({ label, points }: { label: string; points: { id: string; at: string; score: number; rows: { name: string; value: string }[] }[] }) {
  const byId = new Map(points.map(point => [point.id, point]))
  const scale = textScaleOf(useTheme().textSize)
  return <ChartFrame label={label}>{width => <LineChart width={width} height={180} data={points} margin={{ top: 12, right: 16, bottom: 0, left: 0 }}>
    <CartesianGrid vertical={false} stroke="var(--border-subtle)" strokeDasharray="3 5"/>
    <XAxis dataKey="id" tickLine={false} axisLine={false} minTickGap={48} tick={{ fill: 'var(--label-tertiary)', fontSize: 11 * scale }} tickFormatter={id => byId.get(String(id))?.at ?? ''}/>
    <YAxis width={44 * scale} domain={[0, 100]} ticks={[0, 50, 100]} tickLine={false} axisLine={false} tick={{ fill: 'var(--label-tertiary)', fontSize: 11 * scale }} tickFormatter={value => value + '%'}/>
    <Tooltip cursor={{ stroke: 'var(--accent)', strokeDasharray: '3 3' }} content={({ active, label: id }) => { const point = active && byId.get(String(id)); return point ? <ChartTooltip label={point.at} rows={point.rows}/> : null }}/>
    <Line type="linear" dataKey="score" stroke="var(--accent)" strokeWidth={2} dot={{ r: 3, fill: 'var(--accent)', stroke: 'none' }} activeDot={{ r: 5 }} isAnimationActive={false}/>
  </LineChart>}</ChartFrame>
}

export function ModelBreakdownBarChart({ totals }: { totals: (ModelUsageTotal & { name: string })[] }) {
  const id = useId().replace(/:/g, '')
  const { t } = useI18n()
  const scale = textScaleOf(useTheme().textSize)
  const table = <ChartTable label={t('Usage by model')} columns={[t('Model'), t('Input tokens'), t('Output tokens')]} rows={totals.map(total => [total.name, total.inputTokens, total.outputTokens])}/>
  return <ChartFrame label={t('Usage by model')} table={table}>{width => <BarChart width={width} height={248} data={totals} margin={{ top: 16, right: 12, bottom: 8, left: 0 }} accessibilityLayer={false}>
    <defs><linearGradient id={`${id}-duotone`} x1="0" y1="0" x2="1" y2="0"><stop offset="50%" stopColor="var(--accent)" stopOpacity={0.45}/><stop offset="50%" stopColor="var(--accent)"/></linearGradient></defs>
    <CartesianGrid vertical={false} stroke="var(--border-subtle)" strokeDasharray="3 5"/>
    <XAxis dataKey="name" interval={0} height={36 * scale} tickLine={false} axisLine={false} padding={{ left: 6, right: 6 }} tick={(props: { x?: string | number; y?: string | number; payload?: { value?: string | number } }) => {
      const parts = String(props.payload?.value ?? '').split(' ')
      return <g transform={`translate(${Number(props.x ?? 0)},${Number(props.y ?? 0) + 10 * scale})`}>
        <text textAnchor="middle" fill="var(--label-secondary)" fontSize={10.5 * scale}>
          {parts.map((part, index) => <tspan key={index} x={0} dy={index === 0 ? 0 : 12 * scale}>{part}</tspan>)}
        </text>
      </g>
    }}/>
    <YAxis width={50 * scale} tickLine={false} axisLine={false} allowDecimals={false} tick={{ fill: 'var(--label-tertiary)', fontSize: 11 * scale }}/>
    <Tooltip cursor={{ fill: 'var(--border-subtle)' }} content={({ active, payload, label }) => active && payload?.length ? <ChartTooltip label={String(label)} rows={payload.map(p => ({ name: String(p.name), value: Number(p.value) }))}/> : null}/>
    <Bar dataKey="inputTokens" name={t('Input tokens')} stackId="tokens" fill={`url(#${id}-duotone)`} maxBarSize={40} isAnimationActive={false}/>
    <Bar dataKey="outputTokens" name={t('Output tokens')} stackId="tokens" fill="var(--label-secondary)" radius={[5, 5, 0, 0]} maxBarSize={40} isAnimationActive={false}/>
  </BarChart>}</ChartFrame>
}

export function BudgetGauge({ percent, label, warning = false }: { percent: number; label: string; warning?: boolean }) {
  const safe = Math.max(0, Math.min(100, percent))
  const scale = textScaleOf(useTheme().textSize)
  const color = percent >= 100 ? 'var(--status-destructive)' : warning ? 'var(--status-warning)' : 'var(--accent)'
  return <svg className="quota-radial" width="56" height="56" viewBox="0 0 56 56" role="img" aria-label={`${label}: ${Math.round(percent)}%`}>
    <circle cx="28" cy="28" r="22" fill="none" stroke="var(--border-subtle)" strokeWidth="5"/>
    <circle cx="28" cy="28" r="22" fill="none" stroke={color} strokeWidth="5" pathLength="100" strokeDasharray={`${safe} 100`} strokeLinecap={safe ? 'round' : 'butt'} transform="rotate(-90 28 28)"/>
    <text x="28" y={32 + 2 * (scale - 1)} textAnchor="middle" fill="var(--label-primary)" fontSize={11 * scale}>{Math.round(percent)}%</text>
  </svg>
}

/** Below this height there is only room for the bars or the line themselves. */
const BARE = 72
/** A count for each day, for a widget. Its color is the one of the state around it, or else the accent. */
export function DayCountChart({ label, days, line = false }: { label: string; days: { day: string; count: number }[]; line?: boolean }) {
  const { t, locale } = useI18n()
  const scale = textScaleOf(useTheme().textSize), color = 'var(--status-color, var(--accent))'
  const date = (day: unknown) => formatDate(locale, String(day) + 'T00:00:00'), short = (day: unknown) => new Date(String(day) + 'T00:00:00').toLocaleDateString(intlLocale(locale), days.length > 7 ? { month: 'numeric', day: 'numeric' } : { weekday: 'short' })
  const table = <ChartTable label={label} columns={[t('Date'), t('Count')]} rows={days.map(({ day, count }) => [date(day), count])}/>
  const tip = <Tooltip key="tip" cursor={{ fill: 'var(--border-subtle)', stroke: 'none' }} content={({ active, payload, label: day }) => active && payload?.length ? <ChartTooltip label={date(day)} rows={[{ name: label, value: Number(payload[0].value) }]}/> : null}/>
  const axes = (height: number) => [
    <CartesianGrid key="grid" vertical={false} stroke="var(--border-subtle)" strokeDasharray="3 5"/>,
    <XAxis key="x" dataKey="day" tickLine={false} axisLine={false} minTickGap={8} tick={{ fill: 'var(--label-tertiary)', fontSize: 11 * scale }} tickFormatter={short}/>,
    <YAxis key="y" width={28 * scale} tickLine={false} axisLine={false} allowDecimals={false} tickCount={Math.min(5, Math.max(2, Math.floor((height - 38) / 20 / scale)))} tick={{ fill: 'var(--label-tertiary)', fontSize: 11 * scale }}/>,
  ]
  return <ChartFrame label={label} table={table} height={140}>{(width, height) => {
    const bare = height < BARE, parts = bare ? tip : [...axes(height), tip], shape = { width, height, data: days, margin: bare ? { top: 3, right: 3, bottom: 1, left: 3 } : { top: 8, right: 8, bottom: 0, left: 0 }, accessibilityLayer: false }
    return line
      ? <LineChart {...shape}>{parts}<Line type="linear" dataKey="count" stroke={color} strokeWidth={2} dot={bare ? false : { r: 2, fill: color, stroke: 'none' }} isAnimationActive={false}/></LineChart>
      : <BarChart {...shape}>{parts}<Bar dataKey="count" fill={color} radius={bare ? 1 : [3, 3, 0, 0]} maxBarSize={28} isAnimationActive={false}/></BarChart>
  }}</ChartFrame>
}
