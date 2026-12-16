-- Adresse en copie des échanges de validation hiérarchique + fil de conversation
-- de l'e-mail de demande (pour envoyer la décision dans le même fil).

ALTER TABLE "SystemSettings" ADD COLUMN "approvalCopyEmail" TEXT;

ALTER TABLE "TicketApproval" ADD COLUMN "threadInternetMessageId" TEXT;
ALTER TABLE "TicketApproval" ADD COLUMN "threadOutlookMessageId" TEXT;
ALTER TABLE "TicketApproval" ADD COLUMN "threadConversationId" TEXT;
