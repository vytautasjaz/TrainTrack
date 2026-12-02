import Link from 'next/link'
import { formatRaceTime, formatPaceDisplay } from '@/lib/calculators/race-time'
import type { RacePredictionAnalyticsVm } from '@/lib/race-prediction/dashboard'
import { RacePredictionTrends } from '@/components/progress/race-prediction-trends'
import type { VdotTrainingPaces } from '@/lib/race-prediction/vdot-paces'
import { cn } from '@/lib/utils'

function formatSeedDate(dateKey: string) {
  const d = /^\d{4}-\d{2}-\d{2}$/.test(dateKey)
    ? new Date(`${dateKey}T12:00:00`)
    : new Date(dateKey)
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

function confidenceClasses(band: 'high' | 'medium' | 'low') {
  switch (band) {
    case 'high':
      return 'bg-[var(--tt-good-soft)] text-[var(--tt-good)]'
    case 'medium':
      return 'bg-[var(--color-tt-adjusted-bg)] text-[var(--color-sport-hyrox)]'
    case 'low':
      return 'bg-[var(--tt-wash)] text-[var(--tt-ink-soft)]'
  }
}

/** Horizontal range track: left = faster, right = slower; marker = realistic. */
function PredictionRangeBar({
  lowMinutes,
  highMinutes,
  predictedMinutes,
  distanceKm,
}: {
  lowMinutes: number
  highMinutes: number
  predictedMinutes: number
  distanceKm: number
}) {
  const span = Math.max(0.01, highMinutes - lowMinutes)
  const pct = Math.min(
    100,
    Math.max(0, ((predictedMinutes - lowMinutes) / span) * 100),
  )
  const lowPace = lowMinutes / distanceKm
  const highPace = highMinutes / distanceKm

  return (
    <div className="mt-3">
      <p className="mb-1.5 text-[10px] font-semibold uppercase tracking-wide text-[var(--tt-ink-faint)]">
        Prediction range
      </p>
      <div
        className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2"
        role="img"
        aria-label={`Prediction range ${formatRaceTime(lowMinutes)} to ${formatRaceTime(highMinutes)}, realistic ${formatRaceTime(predictedMinutes)}`}
      >
        <div className="min-w-0 text-left">
          <p className="text-[11px] font-semibold tabular-nums text-[var(--tt-ink)]">
            {formatRaceTime(lowMinutes)}
          </p>
          <p className="mt-0.5 text-[10px] tabular-nums text-[var(--tt-ink-soft)]">
            @ {formatPaceDisplay(lowPace)}
          </p>
        </div>
        <div className="relative h-1.5 min-w-[3.5rem] rounded-[var(--radius-xs)] bg-[var(--color-accent-light)]">
          <div
            className="absolute top-1/2 size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[var(--color-accent)] shadow-[0_0_0_2px_white]"
            style={{ left: `${pct}%` }}
            title={`Realistic ${formatRaceTime(predictedMinutes)}`}
          />
        </div>
        <div className="min-w-0 text-right">
          <p className="text-[11px] font-semibold tabular-nums text-[var(--tt-ink)]">
            {formatRaceTime(highMinutes)}
          </p>
          <p className="mt-0.5 text-[10px] tabular-nums text-[var(--tt-ink-soft)]">
            @ {formatPaceDisplay(highPace)}
          </p>
        </div>
      </div>
      <div className="mt-1 flex items-center justify-between gap-2 text-[10px] text-[var(--tt-ink-soft)]">
        <span>Optimistic</span>
        <span>Pessimistic</span>
      </div>
    </div>
  )
}

function formatPaceMinKmShort(minPerKm: number) {
  // Strip trailing /km for denser table cells; unit shown once in header.
  return formatPaceDisplay(minPerKm).replace(/\/km$/, '')
}

function VdotGuide({
  vdot,
  paces,
  raceEquivalents,
}: {
  vdot: number
  paces: VdotTrainingPaces | null
  raceEquivalents: RacePredictionAnalyticsVm['raceEquivalents']
}) {
  const paceRows = paces
    ? [
        {
          code: 'E',
          name: 'Easy',
          value: `${formatPaceMinKmShort(paces.easyMinPerKm.low)}–${formatPaceMinKmShort(paces.easyMinPerKm.high)}`,
        },
        {
          code: 'M',
          name: 'Marathon',
          value: formatPaceMinKmShort(paces.marathonMinPerKm),
        },
        {
          code: 'T',
          name: 'Threshold',
          value: formatPaceMinKmShort(paces.thresholdMinPerKm),
        },
        {
          code: 'I',
          name: 'Interval',
          value: formatPaceMinKmShort(paces.intervalMinPerKm),
        },
        {
          code: 'R',
          name: 'Repetition',
          value: formatPaceMinKmShort(paces.repetitionMinPerKm),
        },
      ]
    : []

  return (
    <div className="rounded-[var(--radius-2xl)] border border-[var(--tt-line)] bg-white px-4 py-3 sm:px-5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <p className="text-[11px] font-semibold uppercase tracking-wide text-[var(--tt-ink-soft)]">
          What is VDOT?
        </p>
        <p className="text-[12px] font-semibold tabular-nums text-[var(--tt-ink)]">
          {vdot}
        </p>
      </div>
      <p className="mt-1 text-[12px] leading-snug text-[var(--tt-ink-soft)]">
        Daniels fitness score from your hard training — training paces and pure
        race equivalents for this VDOT.
      </p>

      <div className="mt-3 grid grid-cols-1 gap-3 lg:grid-cols-2">
        {paces ? (
          <div className="overflow-hidden rounded-[var(--radius-xl)] border border-[var(--tt-line)]">
            <table className="w-full border-collapse text-left text-[12px]">
              <thead>
                <tr className="border-b border-[var(--tt-line)] bg-[var(--tt-wash)]/50 text-[10px] font-semibold uppercase tracking-wide text-[var(--tt-ink-faint)]">
                  <th className="px-3 py-1.5 font-semibold" colSpan={2}>
                    Training paces
                  </th>
                  <th className="px-3 py-1.5 text-right font-semibold">/km</th>
                </tr>
              </thead>
              <tbody>
                {paceRows.map((row) => (
                  <tr
                    key={row.code}
                    className="border-b border-[var(--tt-line)] last:border-b-0"
                  >
                    <td className="w-8 px-3 py-1.5 font-bold tabular-nums text-[var(--tt-ink)]">
                      {row.code}
                    </td>
                    <td className="px-1 py-1.5 text-[var(--tt-ink-soft)]">
                      {row.name}
                    </td>
                    <td className="px-3 py-1.5 text-right font-semibold tabular-nums text-[var(--tt-ink)]">
                      {row.value}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}

        {raceEquivalents && raceEquivalents.length > 0 ? (
          <div className="overflow-hidden rounded-[var(--radius-xl)] border border-[var(--tt-line)]">
            <table className="w-full border-collapse text-left text-[12px]">
              <thead>
                <tr className="border-b border-[var(--tt-line)] bg-[var(--tt-wash)]/50 text-[10px] font-semibold uppercase tracking-wide text-[var(--tt-ink-faint)]">
                  <th className="px-3 py-1.5 font-semibold">Race equivalents</th>
                  <th className="px-3 py-1.5 text-right font-semibold">Time</th>
                </tr>
              </thead>
              <tbody>
                {raceEquivalents.map((row) => (
                  <tr
                    key={row.key}
                    className="border-b border-[var(--tt-line)] last:border-b-0"
                  >
                    <td className="px-3 py-1.5 text-[var(--tt-ink-soft)]">
                      {row.label}
                    </td>
                    <td className="px-3 py-1.5 text-right font-semibold tabular-nums text-[var(--tt-ink)]">
                      {formatRaceTime(row.predictedMinutes)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </div>
    </div>
  )
}

export function RacePredictionsAnalytics({
  data,
}: {
  data: RacePredictionAnalyticsVm
}) {
  const prediction = data.prediction

  if (!prediction) {
    return (
      <div className="space-y-[var(--tt-space-section)]">
        <div className="rounded-[var(--radius-2xl)] border border-[var(--tt-line)] bg-white p-5">
          <p className="text-[14px] font-semibold text-[var(--tt-ink)]">
            Not enough training signal yet
          </p>
          <p className="mt-2 text-[13px] leading-relaxed text-[var(--tt-ink-soft)]">
            {data.emptyReason}
          </p>
          <p className="mt-3 text-[12px] text-[var(--tt-ink-faint)]">
            Tip: sync runs with Strava laps — we score hard segments by pace, not
            workout titles.
          </p>
        </div>
        <RacePredictionTrends trends={data.trends} />
      </div>
    )
  }

  return (
    <div className="space-y-[var(--tt-space-section)]">
      <div className="rounded-[var(--radius-2xl)] border border-[var(--tt-line)] bg-white p-4 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-[var(--tt-ink-soft)]">
                Current fitness
              </p>
              <span
                className={cn(
                  'rounded-[4px] px-1.5 py-0.5 text-[10px] font-semibold capitalize',
                  confidenceClasses(prediction.confidence),
                )}
              >
                {prediction.confidence}
              </span>
            </div>
            <p className="mt-1 text-[24px] font-bold tabular-nums tracking-tight text-[var(--tt-ink)]">
              VDOT {prediction.vdot}
            </p>
            <p className="mt-1 max-w-2xl text-[12px] leading-snug text-[var(--tt-ink-soft)]">
              {prediction.confidenceNote}
            </p>
          </div>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-px overflow-hidden rounded-[var(--radius-xl)] border border-[var(--tt-line)] bg-[var(--tt-line)] sm:grid-cols-2 lg:grid-cols-4">
          {prediction.predictions.map((row) => (
            <div
              key={row.key}
              className="bg-white px-3.5 py-3.5 sm:px-4 sm:py-4"
            >
              <p className="text-[11px] font-semibold uppercase tracking-wide text-[var(--tt-ink-faint)]">
                {row.label}
              </p>
              <div className="mt-1 flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
                <p className="text-[26px] font-bold tabular-nums tracking-tight text-[var(--tt-ink)] sm:text-[28px]">
                  {formatRaceTime(row.predictedMinutes)}
                </p>
                <p className="text-[12px] tabular-nums text-[var(--tt-ink-soft)]">
                  <span className="text-[var(--tt-ink-faint)]">@</span>{' '}
                  {formatPaceDisplay(row.paceMinPerKm)}
                </p>
              </div>
              <PredictionRangeBar
                lowMinutes={row.lowMinutes}
                highMinutes={row.highMinutes}
                predictedMinutes={row.predictedMinutes}
                distanceKm={row.distanceKm}
              />
            </div>
          ))}
        </div>
        <p className="mt-2 text-[11px] text-[var(--tt-ink-faint)]">
          Prediction range combines optimistic–conservative times with an orange
          mark for the realistic prediction
        </p>
      </div>

      <RacePredictionTrends trends={data.trends} />

      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        <div className="rounded-[var(--radius-2xl)] border border-[var(--tt-line)] bg-white p-4 sm:p-5">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-[var(--tt-ink-soft)]">
            Built from training
          </p>
          <p className="mt-0.5 text-[13px] font-semibold text-[var(--tt-ink)]">
            Primary signal
          </p>
          <div className="mt-3 rounded-[var(--radius-xl)] border border-[var(--tt-line)] bg-[var(--tt-wash)]/40 px-3 py-2.5">
            <p className="text-[13px] font-semibold text-[var(--tt-ink)]">
              {prediction.primarySeed.title}
            </p>
            <p className="mt-0.5 text-[11px] tabular-nums text-[var(--tt-ink-faint)]">
              {formatSeedDate(prediction.primarySeed.date)}
              {' · '}
              {prediction.primarySeed.distanceKm.toFixed(1)} km
              {' · '}
              {formatPaceDisplay(prediction.primarySeed.paceMinPerKm)}
              {' · '}
              {prediction.primarySeed.kind.replaceAll('_', ' ')}
            </p>
          </div>
          {prediction.supportingSeeds.length > 0 ? (
            <ul className="mt-3 space-y-2">
              {prediction.supportingSeeds.map((s) => (
                <li
                  key={`${s.date}-${s.title}-${s.kind}`}
                  className="text-[12px] text-[var(--tt-ink-soft)]"
                >
                  <span className="font-semibold text-[var(--tt-ink)]">{s.title}</span>
                  <span className="tabular-nums text-[var(--tt-ink-faint)]">
                    {' '}
                    · {formatSeedDate(s.date)} · {formatPaceDisplay(s.paceMinPerKm)}
                  </span>
                </li>
              ))}
            </ul>
          ) : null}
        </div>

        <div className="rounded-[var(--radius-2xl)] border border-[var(--tt-line)] bg-white p-4 sm:p-5">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-[var(--tt-ink-soft)]">
            How to read this
          </p>
          <ul className="mt-3 space-y-2.5">
            {prediction.assumptions.map((line) => (
              <li
                key={line}
                className="text-[12px] leading-snug text-[var(--tt-ink-soft)]"
              >
                {line}
              </li>
            ))}
          </ul>
          <p className="mt-4 text-[11px] leading-snug text-[var(--tt-ink-faint)]">
            For manual “if I ran X, what’s Y?” equivalence, use{' '}
            <Link href="/tools" className="font-semibold text-[var(--tt-ink)] underline">
              Tools → race predictor
            </Link>
            .
          </p>
        </div>
      </div>

      <VdotGuide
        vdot={prediction.vdot}
        paces={data.trainingPaces}
        raceEquivalents={data.raceEquivalents}
      />
    </div>
  )
}
