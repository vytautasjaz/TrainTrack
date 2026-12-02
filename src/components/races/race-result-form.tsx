'use client'

import { useState, useTransition } from 'react'
import { RaceOutcome, type RaceType } from '@prisma/client'
import { Button } from '@/components/ui/button'
import { FormField } from '@/components/ui/form-field'
import { Input } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import { logRaceOutcome } from '@/app/actions/workouts'
import { RaceLegsResultFields } from '@/components/races/race-legs-fields'
import { RaceStravaLinkPicker } from '@/components/races/race-strava-link-picker'
import { PersonalBestUpdateModal } from '@/components/races/personal-best-update-modal'
import { raceUsesLegs, type RaceLegView } from '@/lib/race-legs'
import type { PersonalBestSuggestion } from '@/lib/personal-bests'

type RaceResultFormProps = {
  raceId: string
  raceType: RaceType
  outcome: RaceOutcome | null
  resultTime: string | null
  resultPlace: string | null
  resultPlaceGender: string | null
  resultPlaceAg: string | null
  resultNotes: string | null
  legs: RaceLegView[]
  allowStravaLink: boolean
  stravaActivityUrl?: string | null
  stravaActivityName?: string | null
  actualDistanceKm?: number | null
  actualDurationMin?: number | null
  averageHeartrate?: number | null
  elevationGainM?: number | null
  /** Show distance / duration / HR / elevation editors. */
  allowManualMetrics?: boolean
  onSaved?: () => void
  /** After Strava link/change/detach (defaults to onSaved). */
  onStravaChanged?: () => void
  submitLabel?: string
}

function metricDefault(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return ''
  return String(value)
}

export function RaceResultForm({
  raceId,
  raceType,
  outcome,
  resultTime,
  resultPlace,
  resultPlaceGender,
  resultPlaceAg,
  resultNotes,
  legs,
  allowStravaLink,
  stravaActivityUrl = null,
  stravaActivityName = null,
  actualDistanceKm = null,
  actualDurationMin = null,
  averageHeartrate = null,
  elevationGainM = null,
  allowManualMetrics = true,
  onSaved,
  onStravaChanged,
  submitLabel = 'Save result',
}: RaceResultFormProps) {
  const [pending, startTransition] = useTransition()
  const [error, setError] = useState<string | null>(null)
  const [pbSuggestion, setPbSuggestion] = useState<PersonalBestSuggestion | null>(
    null,
  )
  const [pbOpen, setPbOpen] = useState(false)
  const isTri = raceUsesLegs(raceType)

  function submit(formData: FormData) {
    setError(null)
    startTransition(async () => {
      try {
        const result = await logRaceOutcome(formData)
        onSaved?.()
        if (result?.pbSuggestion) {
          setPbSuggestion(result.pbSuggestion)
          setPbOpen(true)
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not save race report')
      }
    })
  }

  return (
    <>
      <form action={submit} className="space-y-3">
        <input type="hidden" name="raceId" value={raceId} />
        <FormField label="Outcome">
          <Select
            name="outcome"
            defaultValue={
              outcome && outcome !== RaceOutcome.DISMISSED
                ? outcome
                : RaceOutcome.FINISHED
            }
            required
          >
            <option value={RaceOutcome.FINISHED}>Finished</option>
            <option value={RaceOutcome.DID_NOT_START}>Did not start</option>
            <option value={RaceOutcome.DNF}>DNF</option>
          </Select>
        </FormField>
        <FormField label="Finish time" hint="e.g. 3:27:16">
          <Input
            name="resultTime"
            defaultValue={resultTime ?? ''}
            placeholder="3:27:16"
            autoComplete="off"
          />
        </FormField>
        <div className="grid gap-3 sm:grid-cols-3">
          <FormField label="Place overall" hint="Optional">
            <Input
              name="resultPlace"
              defaultValue={resultPlace ?? ''}
              placeholder="12th"
              autoComplete="off"
            />
          </FormField>
          <FormField label="Place by gender" hint="Optional">
            <Input
              name="resultPlaceGender"
              defaultValue={resultPlaceGender ?? ''}
              placeholder="4th"
              autoComplete="off"
            />
          </FormField>
          <FormField label="Place AG" hint="Optional">
            <Input
              name="resultPlaceAg"
              defaultValue={resultPlaceAg ?? ''}
              placeholder="2nd"
              autoComplete="off"
            />
          </FormField>
        </div>

        {!isTri ? (
          <div className="rounded-[6px] border border-border/60 bg-muted/15 px-3 py-2.5">
            <p className="mb-2 text-xs font-medium text-muted-foreground">
              Strava activity
            </p>
            {allowStravaLink ? (
              <RaceStravaLinkPicker
                raceId={raceId}
                linkedUrl={stravaActivityUrl}
                linkedName={stravaActivityName}
                onChanged={onStravaChanged ?? onSaved}
              />
            ) : stravaActivityUrl ? (
              <a
                href={stravaActivityUrl}
                target="_blank"
                rel="noreferrer"
                className="text-xs font-medium text-[#FC4C02] hover:underline"
              >
                {stravaActivityName || 'View on Strava'}
              </a>
            ) : (
              <p className="text-xs text-muted-foreground">Not linked</p>
            )}
          </div>
        ) : null}

        {allowManualMetrics && !isTri ? (
          <div className="space-y-2 rounded-[6px] border border-border/60 bg-muted/15 px-3 py-2.5">
            <p className="text-xs font-medium text-muted-foreground">
              Activity metrics
              <span className="font-normal">
                {' '}
                — edit manually, or replace by linking Strava
              </span>
            </p>
            <div className="grid gap-3 sm:grid-cols-2">
              <FormField label="Distance (km)" hint="Optional">
                <Input
                  name="actualDistanceKm"
                  type="number"
                  inputMode="decimal"
                  step="0.01"
                  min="0"
                  defaultValue={metricDefault(actualDistanceKm)}
                  placeholder="42.2"
                  autoComplete="off"
                />
              </FormField>
              <FormField label="Duration (min)" hint="Optional">
                <Input
                  name="actualDurationMin"
                  type="number"
                  inputMode="decimal"
                  step="1"
                  min="0"
                  defaultValue={metricDefault(actualDurationMin)}
                  placeholder="185"
                  autoComplete="off"
                />
              </FormField>
              <FormField label="Avg heart rate" hint="Optional">
                <Input
                  name="averageHeartrate"
                  type="number"
                  inputMode="decimal"
                  step="1"
                  min="0"
                  defaultValue={metricDefault(averageHeartrate)}
                  placeholder="155"
                  autoComplete="off"
                />
              </FormField>
              <FormField label="Elevation (m)" hint="Optional">
                <Input
                  name="elevationGainM"
                  type="number"
                  inputMode="decimal"
                  step="1"
                  min="0"
                  defaultValue={metricDefault(elevationGainM)}
                  placeholder="320"
                  autoComplete="off"
                />
              </FormField>
            </div>
          </div>
        ) : null}

        {isTri && legs.length > 0 ? (
          <RaceLegsResultFields
            raceId={raceId}
            legs={legs}
            allowStravaLink={allowStravaLink}
          />
        ) : null}
        <FormField label="Feedback" hint="Optional">
          <Input
            name="resultNotes"
            defaultValue={resultNotes ?? ''}
            placeholder="How did the race go?"
          />
        </FormField>
        {error ? <p className="text-sm text-destructive">{error}</p> : null}
        <Button type="submit" variant="secondary" size="sm" disabled={pending}>
          {pending ? 'Saving…' : submitLabel}
        </Button>
      </form>

      <PersonalBestUpdateModal
        suggestion={pbSuggestion}
        open={pbOpen}
        onOpenChange={setPbOpen}
      />
    </>
  )
}
