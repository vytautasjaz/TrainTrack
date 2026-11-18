import { requireProgressAthlete } from '@/lib/progress-access'
import { getRacePredictionAnalytics } from '@/lib/race-prediction/dashboard'
import { StatsPageHeader } from '@/components/progress/stats-page-header'
import { RacePredictionsAnalytics } from '@/components/progress/race-predictions-analytics'
import { Caption } from '@/components/ui/typography'

export default async function ProgressPredictionsPage() {
  const { athleteId } = await requireProgressAthlete()
  const data = await getRacePredictionAnalytics(athleteId).catch(() => null)

  return (
    <>
      <StatsPageHeader
        title="Predictions."
        description="Automatic running race-time estimates from your completed training — quality sessions, solid efforts, and fitness paces — not from typing a previous race result. Assumes a flat course in good conditions; confidence rises as recent hard sessions accumulate."
      />
      {data ? (
        <RacePredictionsAnalytics data={data} />
      ) : (
        <Caption>
          Race predictions are unavailable right now. Try again after your next
          training sync.
        </Caption>
      )}
    </>
  )
}
