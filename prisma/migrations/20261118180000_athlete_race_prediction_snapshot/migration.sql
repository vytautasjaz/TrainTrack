-- Append-only training-based race prediction history (Predictions trends).
CREATE TABLE IF NOT EXISTS "AthleteRacePredictionSnapshot" (
    "id" TEXT NOT NULL,
    "athleteId" TEXT NOT NULL,
    "asOf" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "source" TEXT NOT NULL,
    "vdot" DOUBLE PRECISION NOT NULL,
    "confidence" TEXT NOT NULL,
    "fiveKMin" DOUBLE PRECISION NOT NULL,
    "tenKMin" DOUBLE PRECISION NOT NULL,
    "halfMin" DOUBLE PRECISION NOT NULL,
    "marathonMin" DOUBLE PRECISION NOT NULL,
    "predictionJson" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AthleteRacePredictionSnapshot_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "AthleteRacePredictionSnapshot_athleteId_asOf_idx"
  ON "AthleteRacePredictionSnapshot"("athleteId", "asOf");

ALTER TABLE "AthleteRacePredictionSnapshot"
  ADD CONSTRAINT "AthleteRacePredictionSnapshot_athleteId_fkey"
  FOREIGN KEY ("athleteId") REFERENCES "Athlete"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
