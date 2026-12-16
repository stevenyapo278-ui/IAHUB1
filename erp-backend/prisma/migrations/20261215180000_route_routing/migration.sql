-- Itinéraires routiers réels (OSRM / TomTom) et trafic pour la vue Sorties.
-- SystemSettings : fournisseur d'itinéraire + clé API (appel serveur, jamais exposée).
ALTER TABLE "SystemSettings" ADD COLUMN "routingProvider" TEXT NOT NULL DEFAULT 'osrm';
ALTER TABLE "SystemSettings" ADD COLUMN "routingApiKey" TEXT;
ALTER TABLE "SystemSettings" ADD COLUMN "routingBaseUrl" TEXT;

-- RoutePlan : tracé réel, fournisseur utilisé, retard de trafic et réglages
-- conservés pour recalculer la sortie (ré-optimisation, arrêt validé/sauté).
ALTER TABLE "RoutePlan" ADD COLUMN "geometry" JSONB;
ALTER TABLE "RoutePlan" ADD COLUMN "routingProvider" TEXT;
ALTER TABLE "RoutePlan" ADD COLUMN "trafficDelayMin" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "RoutePlan" ADD COLUMN "avgSpeedKmh" DOUBLE PRECISION NOT NULL DEFAULT 30;
ALTER TABLE "RoutePlan" ADD COLUMN "serviceMinutes" INTEGER NOT NULL DEFAULT 12;
