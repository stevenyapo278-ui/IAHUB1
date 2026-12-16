-- Historique des analyses SLA d'équipe (vue « Analyses SLA »).
-- Le détail (métriques, lecture IA, chronologie des tickets) est figé en JSONB :
-- une analyse reste consultable même si les tickets changent ensuite.
CREATE TABLE "SlaAnalysis" (
    "id" SERIAL NOT NULL,
    "teamId" INTEGER,
    "teamName" TEXT NOT NULL,
    "assignedToId" INTEGER,
    "createdById" INTEGER,
    "periodStart" TIMESTAMP(3) NOT NULL,
    "periodEnd" TIMESTAMP(3) NOT NULL,
    "ticketCount" INTEGER NOT NULL DEFAULT 0,
    "resolvedCount" INTEGER NOT NULL DEFAULT 0,
    "score" INTEGER,
    "niveau" TEXT,
    "aiAvailable" BOOLEAN NOT NULL DEFAULT false,
    "metrics" JSONB,
    "ai" JSONB,
    "tickets" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SlaAnalysis_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "SlaAnalysis_teamId_idx" ON "SlaAnalysis"("teamId");
CREATE INDEX "SlaAnalysis_createdById_idx" ON "SlaAnalysis"("createdById");
CREATE INDEX "SlaAnalysis_createdAt_idx" ON "SlaAnalysis"("createdAt");

ALTER TABLE "SlaAnalysis" ADD CONSTRAINT "SlaAnalysis_createdById_fkey"
    FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
