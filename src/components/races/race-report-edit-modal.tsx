'use client'

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/dialog'
import { RaceResultForm } from '@/components/races/race-result-form'
import { raceUsesLegs } from '@/lib/race-legs'
import type { SeasonRace } from '@/lib/season-races'

type RaceReportEditModalProps = {
  race: SeasonRace | null
  open: boolean
  onOpenChange: (open: boolean) => void
  onSaved?: () => void
  allowStravaLink?: boolean
}

export function RaceReportEditModal({
  race,
  open,
  onOpenChange,
  onSaved,
  allowStravaLink = true,
}: RaceReportEditModalProps) {
  if (!race) return null

  const isTri = raceUsesLegs(race.type)

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[min(92vh,52rem)] w-[calc(100%-1.5rem)] max-w-[32rem] flex-col gap-0 overflow-hidden p-0">
        <div className="border-b border-border/60 px-5 py-4 pr-12 sm:px-6">
          <DialogTitle className="text-base font-semibold">
            {race.outcome ? 'Edit race report' : 'Add race report'}
          </DialogTitle>
          <DialogDescription className="mt-1 text-sm text-muted-foreground">
            {isTri
              ? 'Update outcome, split times, and linked Strava activities.'
              : 'Update outcome, change the linked Strava activity, or enter results manually.'}
          </DialogDescription>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4 sm:px-6">
          {open ? (
            <RaceResultForm
              key={`${race.id}-${race.stravaActivityUrl ?? 'none'}-${race.resultTime ?? ''}`}
              raceId={race.id}
              raceType={race.type}
              outcome={race.outcome ?? null}
              resultTime={race.resultTime ?? null}
              resultPlace={race.resultPlace ?? null}
              resultPlaceGender={race.resultPlaceGender ?? null}
              resultPlaceAg={race.resultPlaceAg ?? null}
              resultNotes={race.resultNotes ?? null}
              legs={race.legs ?? []}
              allowStravaLink={allowStravaLink}
              stravaActivityUrl={race.stravaActivityUrl}
              stravaActivityName={race.stravaActivityName}
              actualDistanceKm={race.actualDistanceKm}
              actualDurationMin={race.actualDurationMin}
              averageHeartrate={race.averageHeartrate}
              elevationGainM={race.elevationGainM}
              submitLabel="Save report"
              onStravaChanged={() => {
                onSaved?.()
              }}
              onSaved={() => {
                onSaved?.()
                onOpenChange(false)
              }}
            />
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  )
}
