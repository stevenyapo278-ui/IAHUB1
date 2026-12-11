-- Type de formulaire de demande : « REPORTING » (demande de reporting, dont
-- les formulaires importés de GLPI FormCreator) ou « REQUEST » (type de
-- demande générique, affiché dans la rubrique « Demandes »).
-- Les formulaires existants restent des demandes de reporting.
ALTER TABLE "FormDefinition" ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'REPORTING';

CREATE INDEX "FormDefinition_kind_idx" ON "FormDefinition"("kind");
