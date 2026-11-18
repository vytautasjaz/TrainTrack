import { prisma } from '@/lib/prisma'

async function main() {
  const q = process.argv[2]?.trim() ?? ''
  const rows = await prisma.athlete.findMany({
    where: q
      ? { name: { contains: q, mode: 'insensitive' } }
      : undefined,
    select: { id: true, name: true },
    take: 40,
    orderBy: { name: 'asc' },
  })
  console.log(JSON.stringify(rows, null, 2))
  console.log('count', await prisma.athlete.count())
}

main()
  .catch((e) => {
    console.error(e)
    process.exit(1)
  })
  .finally(() => prisma.$disconnect())
