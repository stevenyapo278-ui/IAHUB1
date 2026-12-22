-- Origine des éléments (suivis, emails, pièces jointes, événements) déplacés
-- lors de la fusion d'un ticket dans un autre : permet à l'interface de
-- présenter l'historique de chaque ticket d'origine.

ALTER TABLE "Followup"
  ADD COLUMN "mergedFromTicketId" INTEGER,
  ADD COLUMN "mergedFromTitle" TEXT;

ALTER TABLE "TicketMessage"
  ADD COLUMN "mergedFromTicketId" INTEGER,
  ADD COLUMN "mergedFromTitle" TEXT;

ALTER TABLE "TicketAttachment"
  ADD COLUMN "mergedFromTicketId" INTEGER,
  ADD COLUMN "mergedFromTitle" TEXT;

ALTER TABLE "TicketEvent"
  ADD COLUMN "mergedFromTicketId" INTEGER,
  ADD COLUMN "mergedFromTitle" TEXT;

CREATE INDEX "Followup_mergedFromTicketId_idx" ON "Followup"("mergedFromTicketId");
CREATE INDEX "TicketMessage_mergedFromTicketId_idx" ON "TicketMessage"("mergedFromTicketId");
CREATE INDEX "TicketAttachment_mergedFromTicketId_idx" ON "TicketAttachment"("mergedFromTicketId");
CREATE INDEX "TicketEvent_mergedFromTicketId_idx" ON "TicketEvent"("mergedFromTicketId");
