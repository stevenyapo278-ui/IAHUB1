-- Suivi « Rapport d'intervention » (Constat / Cause / Action / Résultat).
-- Marque explicitement les suivis créés depuis le bouton dédié de la vue ticket,
-- pour que les extractions indiquent si un technicien a rempli un rapport.
ALTER TABLE "Followup" ADD COLUMN "isInterventionReport" BOOLEAN NOT NULL DEFAULT false;
