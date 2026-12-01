-- Favicon personnalisée de l'onglet navigateur (Paramètres > Apparence).
-- null = favicon par défaut du frontend (/vite.svg).
ALTER TABLE "SystemSettings" ADD COLUMN "faviconUrl" TEXT;
