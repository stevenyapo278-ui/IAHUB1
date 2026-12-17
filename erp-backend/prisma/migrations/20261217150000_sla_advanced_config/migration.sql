-- Moteur SLA avancé : configuration des horaires ouvrés.
-- Structure JSON : { enabled, timezone, businessDays, startTime, endTime, holidays }
ALTER TABLE "SystemSettings" ADD COLUMN "slaAdvancedConfig" JSONB;
