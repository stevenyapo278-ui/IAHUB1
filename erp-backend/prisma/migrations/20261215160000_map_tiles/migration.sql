-- Fond de carte configurable pour les vues Sorties et Lieux.
-- Les fournisseurs "carto" (défaut) et "osm" ne nécessitent aucune clé ; les
-- fournisseurs commerciaux (MapTiler, Stadia…) utilisent mapTileApiKey, substituée
-- au marqueur {key} présent dans les modèles d'URL.
ALTER TABLE "SystemSettings" ADD COLUMN "mapTileProvider" TEXT NOT NULL DEFAULT 'carto';
ALTER TABLE "SystemSettings" ADD COLUMN "mapTileUrl" TEXT;
ALTER TABLE "SystemSettings" ADD COLUMN "mapTileUrlDark" TEXT;
ALTER TABLE "SystemSettings" ADD COLUMN "mapTileApiKey" TEXT;
ALTER TABLE "SystemSettings" ADD COLUMN "mapTileAttribution" TEXT;
