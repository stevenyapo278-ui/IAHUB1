-- Gouvernance avancée des outils de l'agent IA.
-- Ces réglages sont appliqués sans redémarrage (toolPolicy relit la politique à chaud).
ALTER TABLE "SystemSettings"
  ADD COLUMN "aiDryRun" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "aiRoleTools" JSONB,
  ADD COLUMN "aiToolRateLimitPerMinute" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "aiToolDailyQuota" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "aiConfirmationTtlSeconds" INTEGER NOT NULL DEFAULT 600;
