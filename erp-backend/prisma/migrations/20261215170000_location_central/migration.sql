-- Lieu marqué « centrale » : point de départ par défaut des sorties.
ALTER TABLE "Location" ADD COLUMN "isCentral" BOOLEAN NOT NULL DEFAULT false;
