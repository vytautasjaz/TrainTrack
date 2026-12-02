'use client'

import { useId, useMemo, useState } from 'react'
import { Maximize2, Minimize2 } from 'lucide-react'
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { formatRaceTime } from '@/lib/calculators/race-time'
import {
  RACE_PRED_TREND_WINDOWS,
  sliceAllTrendSeriesByDays,
  type RacePredictionTrendSeriesVm,
  type RacePredictionTrendWindow,
} from '@/lib/race-prediction/trends'
import { cn } from '@/lib/utils'

type ChartRow = {
  label: string
  fullDate: string
  /** Finish time in minutes (for labels / tooltips). */
  minutes: number
  /**
   * Plot value = −minutes so faster finishes sit higher and area fill
   * still grows “up” when you improve.
   */
  value: number
}

function formatTrendDate(iso: string) {
  const d = new Date(iso)
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

function describePeriod(points: { asOf: string }[]) {
  if (points.length < 2) return null
  const startIso = points[0]!.asOf
  const endIso = points[points.length - 1]!.asOf
  const days = Math.max(
    1,
    Math.round(
      (new Date(endIso).getTime() - new Date(startIso).getTime()) /
        (24 * 60 * 60 * 1000),
    ),
  )
  const weeks = Math.round(days / 7)
  const durationLabel =
    weeks >= 2 ? `${weeks} weeks` : days >= 2 ? `${days} days` : 'Recent'
  return { startIso, endIso, durationLabel }
}

/** Negative delta (faster) is good for race times. */
function formatDelta(delta: number): string {
  const sign = delta > 0 ? '+' : delta < 0 ? '−' : ''
  return `${sign}${formatRaceTime(Math.abs(delta))}`
}

function useChartModel(series: RacePredictionTrendSeriesVm) {
  const chartData: ChartRow[] = useMemo(
    () =>
      series.points.map((p) => ({
        label: formatTrendDate(p.asOf),
        fullDate: formatTrendDate(p.asOf),
        minutes: p.value,
        value: -p.value,
      })),
    [series.points],
  )

  const yDomain = useMemo(() => {
    const vals = chartData.map((d) => d.value)
    const min = Math.min(...vals) // most negative = slowest
    const max = Math.max(...vals) // least negative = fastest
    const pad = Math.max((max - min) * 0.12, Math.abs(max) * 0.02, 0.3)
    return [min - pad, max + pad] as [number, number]
  }, [chartData])

  const last = series.points[series.points.length - 1]
  const latestLabel = last != null ? formatRaceTime(last.value) : null
  const delta = series.delta
  const deltaLabel = delta == null ? null : formatDelta(delta)

  return { chartData, yDomain, last, latestLabel, delta, deltaLabel }
}

function AreaPlot({
  series,
  chartData,
  yDomain,
  heightClass,
  showAllDots = false,
  dense = false,
}: {
  series: RacePredictionTrendSeriesVm
  chartData: ChartRow[]
  yDomain: [number, number]
  heightClass: string
  showAllDots?: boolean
  dense?: boolean
}) {
  const reactId = useId()
  const fillId = `race-pred-${series.id}-${reactId.replace(/:/g, '')}`
  const stroke = 'var(--tt-ink)'

  return (
    <div className={cn('w-full', heightClass)}>
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart
          data={chartData}
          margin={{
            top: 8,
            right: dense ? 8 : 12,
            left: 0,
            bottom: dense ? 0 : 4,
          }}
        >
          <defs>
            <linearGradient id={fillId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={stroke} stopOpacity={0.18} />
              <stop offset="100%" stopColor={stroke} stopOpacity={0} />
            </linearGradient>
          </defs>
          <CartesianGrid
            strokeDasharray="3 3"
            vertical={false}
            stroke="color-mix(in oklab, var(--tt-ink) 8%, transparent)"
          />
          <XAxis
            dataKey="label"
            tick={{ fontSize: dense ? 10 : 11, fill: 'var(--tt-ink-faint)' }}
            tickLine={false}
            axisLine={false}
            interval="preserveStartEnd"
            minTickGap={dense ? 28 : 36}
            tickMargin={6}
          />
          <YAxis
            domain={yDomain}
            width={dense ? 40 : 48}
            tick={{ fontSize: dense ? 10 : 11, fill: 'var(--tt-ink-faint)' }}
            tickLine={false}
            axisLine={false}
            tickCount={dense ? 4 : 5}
            tickFormatter={(v: number) => formatRaceTime(Math.abs(v))}
          />
          <Tooltip
            cursor={{
              stroke: 'var(--tt-ink-faint)',
              strokeWidth: 1,
              strokeDasharray: '4 4',
            }}
            content={({ active, payload }) => {
              if (!active || !payload?.[0]) return null
              const row = payload[0].payload as ChartRow
              return (
                <div className="rounded-[8px] border border-[var(--tt-line)] bg-white px-2.5 py-1.5 shadow-sm">
                  <p className="text-[12px] font-semibold tabular-nums text-[var(--tt-ink)]">
                    {formatRaceTime(row.minutes)}
                  </p>
                  <p className="text-[10px] text-[var(--tt-ink-faint)]">
                    {row.fullDate}
                  </p>
                </div>
              )
            }}
          />
          <Area
            type="monotone"
            dataKey="value"
            stroke={stroke}
            strokeWidth={dense ? 2 : 2.5}
            fill={`url(#${fillId})`}
            baseValue="dataMin"
            dot={(props) => {
              const { cx, cy, index } = props
              if (cx == null || cy == null) return null
              const isLast = index === chartData.length - 1
              if (!showAllDots && !isLast) return null
              return (
                <circle
                  key={`dot-${index}`}
                  cx={cx}
                  cy={cy}
                  r={showAllDots ? 3 : 3.5}
                  fill={stroke}
                  stroke={stroke}
                  strokeWidth={2}
                />
              )
            }}
            activeDot={{
              r: 5,
              fill: stroke,
              stroke: '#fff',
              strokeWidth: 2,
            }}
            isAnimationActive={false}
          />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  )
}

function DeltaChip({
  delta,
  deltaLabel,
}: {
  delta: number | null
  deltaLabel: string | null
}) {
  if (deltaLabel == null) return null
  // Faster (negative) = good for race predictions.
  const improved = delta != null && delta < 0
  const slower = delta != null && delta > 0
  return (
    <span
      className={cn(
        'shrink-0 rounded-[4px] px-1.5 py-0.5 text-[12px] font-semibold tabular-nums',
        improved
          ? 'bg-[var(--tt-good-soft)] text-[var(--tt-good)]'
          : slower
            ? 'bg-[var(--color-tt-skipped-bg)] text-[var(--color-destructive)]'
            : 'bg-[var(--tt-wash)] text-[var(--tt-ink-soft)]',
      )}
    >
      {deltaLabel}
    </span>
  )
}

function TrendCard({
  series,
  onExpand,
}: {
  series: RacePredictionTrendSeriesVm
  onExpand: (id: string) => void
}) {
  const { chartData, yDomain, latestLabel, delta, deltaLabel } =
    useChartModel(series)

  return (
    <div className="rounded-[var(--radius-xl)] border border-[var(--tt-line)] bg-white p-3.5 sm:p-4">
      <div className="flex items-start justify-between gap-3">
        <button
          type="button"
          onClick={() => onExpand(series.id)}
          className="min-w-0 flex-1 text-left"
        >
          <p className="text-[12px] font-semibold text-[var(--tt-ink)]">
            {series.label}
          </p>
          {latestLabel ? (
            <p className="mt-0.5 text-[18px] font-bold tabular-nums tracking-tight text-[var(--tt-ink)]">
              {latestLabel}
            </p>
          ) : null}
        </button>
        <div className="flex shrink-0 items-center gap-1.5">
          <DeltaChip delta={delta} deltaLabel={deltaLabel} />
          <button
            type="button"
            onClick={() => onExpand(series.id)}
            className="inline-flex size-8 items-center justify-center rounded-[6px] text-[var(--tt-ink-soft)] transition-colors hover:bg-[var(--tt-wash)] hover:text-[var(--tt-ink)]"
            aria-label={`Expand ${series.label} chart`}
          >
            <Maximize2 className="size-3.5" aria-hidden />
          </button>
        </div>
      </div>
      <button
        type="button"
        onClick={() => onExpand(series.id)}
        className="mt-3 block w-full text-left"
        aria-label={`Expand ${series.label} chart`}
      >
        <AreaPlot
          series={series}
          chartData={chartData}
          yDomain={yDomain}
          heightClass="h-[100px]"
          dense
        />
      </button>
    </div>
  )
}

function ExpandedTrendView({
  series,
  trends,
  onSelect,
  onCollapse,
}: {
  series: RacePredictionTrendSeriesVm
  trends: RacePredictionTrendSeriesVm[]
  onSelect: (id: string) => void
  onCollapse: () => void
}) {
  const { chartData, yDomain, latestLabel, delta, deltaLabel } =
    useChartModel(series)
  const period = describePeriod(series.points)

  return (
    <div className="rounded-[var(--radius-xl)] border border-[var(--tt-line)] bg-[var(--tt-wash)]/40 p-3.5 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-[12px] font-semibold text-[var(--tt-ink)]">
            {series.label}
          </p>
          {latestLabel ? (
            <p className="mt-1 text-[22px] font-bold tabular-nums tracking-tight text-[var(--tt-ink)] sm:text-[24px]">
              {latestLabel}
            </p>
          ) : null}
          {period ? (
            <p className="mt-1 text-[12px] text-[var(--tt-ink-soft)]">
              {formatTrendDate(period.startIso)} –{' '}
              {formatTrendDate(period.endIso)}
              <span className="text-[var(--tt-ink-faint)]">
                {' '}
                · {period.durationLabel}
              </span>
            </p>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <DeltaChip delta={delta} deltaLabel={deltaLabel} />
          <button
            type="button"
            onClick={onCollapse}
            className="inline-flex items-center gap-1.5 rounded-[6px] border border-[var(--tt-line)] bg-white px-2.5 py-1.5 text-[11px] font-semibold text-[var(--tt-ink)] transition-colors hover:bg-[var(--tt-wash)]"
          >
            <Minimize2 className="size-3.5" aria-hidden />
            Collapse
          </button>
        </div>
      </div>

      <div className="mt-3 flex gap-1.5 overflow-x-auto pb-1">
        {trends.map((t) => {
          const active = t.id === series.id
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => onSelect(t.id)}
              className={cn(
                'shrink-0 rounded-[6px] px-2.5 py-1 text-[11px] font-semibold transition-colors',
                active
                  ? 'bg-[var(--tt-ink)] text-white'
                  : 'bg-white text-[var(--tt-ink-soft)] ring-1 ring-[var(--tt-line)] hover:text-[var(--tt-ink)]',
              )}
            >
              {t.label}
            </button>
          )
        })}
      </div>

      <div className="mt-4 rounded-[var(--radius-xl)] border border-[var(--tt-line)] bg-white p-3 sm:p-4">
        <AreaPlot
          series={series}
          chartData={chartData}
          yDomain={yDomain}
          heightClass="h-[180px] sm:h-[220px]"
          showAllDots
        />
      </div>
    </div>
  )
}

function historySpanDays(trends: RacePredictionTrendSeriesVm[]): number {
  const pts = trends[0]?.points
  if (!pts || pts.length < 2) return 0
  const first = new Date(pts[0]!.asOf).getTime()
  const last = new Date(pts[pts.length - 1]!.asOf).getTime()
  if (!Number.isFinite(first) || !Number.isFinite(last)) return 0
  return Math.max(0, Math.round((last - first) / (24 * 60 * 60 * 1000)))
}

function windowHasEnoughHistory(
  days: number | null,
  spanDays: number,
): boolean {
  if (days == null) return true
  // Allow a little slack for week boundaries / live point.
  return spanDays + 7 >= days
}

function pickDefaultWindow(spanDays: number): RacePredictionTrendWindow {
  const withDays = [...RACE_PRED_TREND_WINDOWS]
    .filter((w) => w.days != null)
    .reverse()
  for (const w of withDays) {
    if (windowHasEnoughHistory(w.days, spanDays)) return w.id
  }
  return 'all'
}

export function RacePredictionTrends({
  trends,
}: {
  trends: RacePredictionTrendSeriesVm[]
}) {
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const spanDays = useMemo(() => historySpanDays(trends), [trends])
  const [windowId, setWindowId] = useState<RacePredictionTrendWindow>(() =>
    pickDefaultWindow(spanDays),
  )

  const enabledWindows = useMemo(() => {
    const set = new Set<RacePredictionTrendWindow>()
    for (const w of RACE_PRED_TREND_WINDOWS) {
      if (windowHasEnoughHistory(w.days, spanDays)) set.add(w.id)
    }
    return set
  }, [spanDays])

  // If history grows/shrinks and current pick is no longer valid, fall back.
  const effectiveWindowId = enabledWindows.has(windowId)
    ? windowId
    : pickDefaultWindow(spanDays)

  const windowDef =
    RACE_PRED_TREND_WINDOWS.find((w) => w.id === effectiveWindowId) ??
    RACE_PRED_TREND_WINDOWS[RACE_PRED_TREND_WINDOWS.length - 1]!

  const visibleTrends = useMemo(
    () => sliceAllTrendSeriesByDays(trends, windowDef.days),
    [trends, windowDef.days],
  )

  const period = useMemo(() => {
    const primary = visibleTrends[0]
    return primary ? describePeriod(primary.points) : null
  }, [visibleTrends])

  const expanded =
    expandedId != null
      ? (visibleTrends.find((t) => t.id === expandedId) ?? null)
      : null

  const historyHint =
    spanDays > 0
      ? spanDays >= 7
        ? `About ${Math.max(1, Math.round(spanDays / 7))} weeks of history so far`
        : 'Less than a week of history so far'
      : null

  if (trends.length === 0) {
    return (
      <div className="rounded-[var(--radius-2xl)] border border-[var(--tt-line)] bg-white p-4 sm:p-5">
        <p className="text-[11px] font-semibold uppercase tracking-wide text-[var(--tt-ink-soft)]">
          Trends over time
        </p>
        <p className="mt-2 text-[13px] text-[var(--tt-ink-soft)]">
          Prediction history will appear here as weekly snapshots accumulate —
          open this page again after training to grow the chart.
        </p>
      </div>
    )
  }

  return (
    <div className="rounded-[var(--radius-2xl)] border border-[var(--tt-line)] bg-white p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-[var(--tt-ink-soft)]">
            Trends over time
          </p>
          <p className="mt-0.5 text-[13px] font-semibold text-[var(--tt-ink)]">
            {period
              ? `${formatTrendDate(period.startIso)} – ${formatTrendDate(period.endIso)}`
              : 'How predicted race times are moving'}
          </p>
          <p className="mt-1 text-[11px] text-[var(--tt-ink-soft)]">
            Higher on the chart = faster finish. Green deltas mean you got
            quicker.
          </p>
          {historyHint ? (
            <p className="mt-1 text-[11px] text-[var(--tt-ink-faint)]">
              {historyHint}. Longer ranges unlock as more weeks are saved.
            </p>
          ) : null}
        </div>
        <div className="flex flex-wrap gap-1">
          {RACE_PRED_TREND_WINDOWS.map((w) => {
            const active = w.id === effectiveWindowId
            const enabled = enabledWindows.has(w.id)
            return (
              <button
                key={w.id}
                type="button"
                disabled={!enabled}
                title={
                  enabled
                    ? w.label
                    : `Not enough history yet for ${w.label.toLowerCase()}`
                }
                onClick={() => {
                  if (!enabled) return
                  setWindowId(w.id)
                  setExpandedId(null)
                }}
                className={cn(
                  'rounded-[6px] px-2.5 py-1 text-[11px] font-semibold transition-colors',
                  active
                    ? 'bg-[var(--tt-ink)] text-white'
                    : enabled
                      ? 'bg-[var(--tt-wash)] text-[var(--tt-ink-soft)] hover:text-[var(--tt-ink)]'
                      : 'cursor-not-allowed bg-[var(--tt-wash)]/60 text-[var(--tt-ink-faint)] opacity-50',
                )}
              >
                {w.label}
              </button>
            )
          })}
        </div>
      </div>

      <div className="mt-[var(--tt-space-stack)]">
        {visibleTrends.length === 0 ? (
          <p className="rounded-[var(--radius-xl)] border border-dashed border-[var(--tt-line)] bg-[var(--tt-wash)]/40 px-4 py-6 text-center text-[13px] text-[var(--tt-ink-soft)]">
            Not enough snapshots in this window yet. Pick another timeframe, or
            check back after more training weeks are saved.
          </p>
        ) : expanded ? (
          <ExpandedTrendView
            series={expanded}
            trends={visibleTrends}
            onSelect={setExpandedId}
            onCollapse={() => setExpandedId(null)}
          />
        ) : (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {visibleTrends.map((series) => (
              <TrendCard
                key={series.id}
                series={series}
                onExpand={setExpandedId}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
