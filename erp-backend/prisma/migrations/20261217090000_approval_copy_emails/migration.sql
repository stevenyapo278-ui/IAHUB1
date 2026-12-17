-- Plusieurs adresses en copie des échanges de validation hiérarchique.
-- Remplace la colonne scalaire approvalCopyEmail par un tableau, en conservant
-- l'adresse déjà configurée si présente.
ALTER TABLE "SystemSettings" ADD COLUMN "approvalCopyEmails" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

UPDATE "SystemSettings"
SET "approvalCopyEmails" = ARRAY[LOWER(TRIM("approvalCopyEmail"))]
WHERE "approvalCopyEmail" IS NOT NULL AND TRIM("approvalCopyEmail") <> '';

ALTER TABLE "SystemSettings" DROP COLUMN "approvalCopyEmail";
