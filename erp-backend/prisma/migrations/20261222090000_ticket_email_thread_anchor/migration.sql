-- Ancre du fil de conversation email par ticket : référence du premier e-mail
-- sortant (Outlook Graph ou SMTP) permettant aux notifications suivantes de
-- partir en réponse dans la même conversation, même sans e-mail entrant
-- (ticket créé manuellement, via formulaire/portail ou chatbot).
ALTER TABLE "Ticket" ADD COLUMN "threadOutlookMessageId" TEXT;
ALTER TABLE "Ticket" ADD COLUMN "threadInternetMessageId" TEXT;
ALTER TABLE "Ticket" ADD COLUMN "threadConversationId" TEXT;
