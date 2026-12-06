-- Existing amounts are intentionally untouched. Existing projects remain unconfirmed.
ALTER TABLE "Project"
  ADD COLUMN "profitFinalizedAt" TIMESTAMP(3),
  ADD COLUMN "taxBasisConfirmed" BOOLEAN NOT NULL DEFAULT false;
