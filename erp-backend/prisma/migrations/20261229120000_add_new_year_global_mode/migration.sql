-- Décor de Nouvel An : activation/désactivation globale (SUPERADMIN uniquement)
-- "auto" = choix de chaque utilisateur, "on" = activé pour tous, "off" = désactivé pour tous
ALTER TABLE "SystemSettings" ADD COLUMN IF NOT EXISTS "newYearGlobalMode" TEXT NOT NULL DEFAULT 'auto';
