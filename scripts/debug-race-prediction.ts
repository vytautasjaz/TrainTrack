import { prisma } from '@/lib/prisma'
import { formatRaceTime } from '@/lib/calculators/race-time'
import { getRacePredictionAnalytics } from '@/lib/race-prediction/dashboard'

async function main() {
  const q = process.argv[2] ?? 'Vytautas Jazep'
  const athlete = await prisma.athlete.findFirst({
    where: { name: { contains: q, mode: 'insensitive' } },
    select: { id: true, name: true },
  })
  if (!athlete) {
    console.log('no athlete for', q)
    return
  }
  console.log('athlete', athlete)

  const vm = await getRacePredictionAnalytics(athlete.id)
  const pred = vm.prediction
  if (!pred) {
    console.log('empty', vm.emptyReason)
    return
  }
  console.log({
    vdot: pred.vdot,
    conf: pred.confidence,
    note: pred.confidenceNote,
    maraAdj: pred.marathonAdjustmentPct,
    primary: pred.primarySeed,
    supporting: pred.supportingSeeds,
  })
  console.log(
    pred.predictions.map((p) => ({
      k: p.key,
      realistic: formatRaceTime(p.predictedMinutes),
      range: `${formatRaceTime(p.lowMinutes)} – ${formatRaceTime(p.highMinutes)}`,
      pace: p.paceMinPerKm,
    })),
  )
}

main()
  .catch((e) => {
    console.error(e)
    process.exit(1)
  })
  .finally(() => prisma.$disconnect())
