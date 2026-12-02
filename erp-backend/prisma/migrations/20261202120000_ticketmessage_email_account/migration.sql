-- Boîte réceptrice d'un message entrant : permet de répondre depuis la même boîte.
-- Graph ne retrouve un message que dans la boîte qui le détient ; sans cette
-- information, la réponse partait en message neuf (nouvelle conversation Outlook)
-- dès que plusieurs boîtes sont sondées.
ALTER TABLE "TicketMessage" ADD COLUMN "emailAccountId" INTEGER;

CREATE INDEX "TicketMessage_emailAccountId_idx" ON "TicketMessage"("emailAccountId");
