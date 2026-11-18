/**
 * One-off: wipe and regenerate AthletePhysiologySnapshot history for an athlete
 * using current APM / completed-only collect logic.
 *
 * Usage: npx tsx scripts/regenerate-physiology-history.ts "Vytautas Jazepcikas"
 */
import { collectAthleteData } from '@/lib/coach-engine/collect'
import { buildAthleteState, parseAthleteLevel } from '@/lib/coach-engine/state'
import { buildAthletePhysiologyModel } from '@/lib/coach-engine/physiology/build-apm'
import { buildAthleteFingerprint } from '@/lib/coach-engine/physiology/fingerprint'
import { predictResponse } from '@/lib/coach-engine/physiology/predict'
import { calculateCapabilities, calculateGaps } from '@/lib/coach-engine/capability'
import { getDemandProfile } from '@/lib/coach-engine/demand'
import { resolveGoalProfile } from '@/lib/coach-engine/goal'
import {
  selectWeekEndsForBackfill,
  sliceCollectedDataAsOf,
} from '@/lib/coach-engine/physiology/backfill'
import { savePhysiologySnapshot } from '@/lib/coach-engine/physiology/store'
import { parseDateOnly } from '@/lib/dates'
import { prisma } from '@/lib/prisma'

async function main() {
  const nameQuery = process.argv[2]?.trim()
  if (!nameQuery) {
    console.error(
      'Usage: npx tsx scripts/regenerate-physiology-history.ts "Athlete Name"',
    )
    process.exit(1)
  }

  const athletes = await prisma.athlete.findMany({
    where: { name: { contains: nameQuery, mode: 'insensitive' } },
    select: { id: true, name: true },
    take: 10,
  })
  if (athletes.length === 0) {
    console.error(`No athlete matching "${nameQuery}"`)
    process.exit(1)
  }
  if (athletes.length > 1) {
    console.error('Multiple matches — pass a more specific name:')
    for (const a of athletes) console.error(`  ${a.id}  ${a.name}`)
    process.exit(1)
  }

  const athlete = athletes[0]!
  console.log(`Regenerating physiology history for ${athlete.name} (${athlete.id})`)

  const before = await prisma.athletePhysiologySnapshot.count({
    where: { athleteId: athlete.id },
  })
  const deleted = await prisma.athletePhysiologySnapshot.deleteMany({
    where: { athleteId: athlete.id },
  })
  console.log(`Deleted ${deleted.count} existing snapshots (had ${before})`)

  const data = await collectAthleteData(athlete.id, {
    lookbackWeeks: 12,
    maxSessions: 40,
  })
  const level = parseAthleteLevel('intermediate')
  const now = new Date()

  const weekEnds = selectWeekEndsForBackfill({
    now,
    existingAsOfs: [],
    lookbackWeeks: 12,
    maxInserts: 12,
  })
  console.log(`Backfilling ${weekEnds.length} week ends…`)

  let weeklySaved = 0
  for (const sundayKey of weekEnds) {
    const sliced = sliceCollectedDataAsOf(data, sundayKey)
    if (
      sliced.weekSummaries.length === 0 &&
      sliced.recentSessions.length === 0
    ) {
      console.log(`  skip ${sundayKey} (no data)`)
      continue
    }
    const state = buildAthleteState(sliced, level)
    const model = buildAthletePhysiologyModel({
      state,
      data: sliced,
      asOf: parseDateOnly(sundayKey).toISOString(),
    })
    const fingerprint = buildAthleteFingerprint(model)
    await savePhysiologySnapshot({
      athleteId: athlete.id,
      source: 'recompute',
      model,
      fingerprint,
      prediction: null,
      asOf: parseDateOnly(sundayKey),
    })
    const vol = model.aerobic.volumeTolerance.current
    console.log(
      `  ${sundayKey}  volume=${vol} km  aerobic=${Math.round(model.aerobic.aerobicStrength.value)}`,
    )
    weeklySaved += 1
  }

  // Live / today snapshot with prediction
  const state = buildAthleteState(data, level)
  const model = buildAthletePhysiologyModel({ state, data })
  const fingerprint = buildAthleteFingerprint(model)
  const goal = resolveGoalProfile({
    skillSlug: 'run-half-marathon',
    brief: { weekCount: 8, level, notes: '' },
    data,
  })
  const demand = getDemandProfile(goal.demandId)
  const caps = calculateCapabilities(state, data, goal)
  const gaps = calculateGaps(caps, demand.demands)
  const prediction = predictResponse({ gaps, fingerprint, model })
  await savePhysiologySnapshot({
    athleteId: athlete.id,
    source: 'recompute',
    model,
    fingerprint,
    prediction,
    asOf: now,
  })

  const after = await prisma.athletePhysiologySnapshot.count({
    where: { athleteId: athlete.id },
  })
  console.log(
    `Done. Weekly=${weeklySaved}, total snapshots now=${after}. Latest volume=${model.aerobic.volumeTolerance.current} km`,
  )
}

main()
  .catch((err) => {
    console.error(err)
    process.exit(1)
  })
  .finally(async () => {
    await prisma.$disconnect()
  })
