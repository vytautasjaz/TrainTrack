import { getPhysiologyDashboard } from '@/lib/coach-engine/physiology/dashboard'
import { getRacePredictionAnalytics } from '@/lib/race-prediction/dashboard'

/**
 * After Strava first sync / history import, persist Fitness + Predictions
 * history from already-imported workouts so Trends work without visiting those pages.
 * Best-effort — never throws to the sync caller.
 */
export async function seedAthleteAnalyticsAfterStravaSync(
  athleteId: string,
): Promise<{ physiologyOk: boolean; predictionsOk: boolean }> {
  let physiologyOk = false
  let predictionsOk = false

  try {
    await getPhysiologyDashboard(athleteId)
    physiologyOk = true
  } catch (err) {
    console.warn('Post-Strava physiology seed skipped:', err)
  }

  try {
    await getRacePredictionAnalytics(athleteId)
    predictionsOk = true
  } catch (err) {
    console.warn('Post-Strava race-prediction seed skipped:', err)
  }

  return { physiologyOk, predictionsOk }
}

/** Whether this sync should seed Fitness / Predictions history. */
export function shouldSeedAnalyticsAfterStravaSync(args: {
  wasFirstSync: boolean
  historyWindowSync: boolean
  imported: number
  matched: number
}): boolean {
  if (args.wasFirstSync) return true
  // Manual “import last 3 months” / date-range sync with new data.
  if (args.historyWindowSync && args.imported + args.matched > 0) return true
  return false
}
