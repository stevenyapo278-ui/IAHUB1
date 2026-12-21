-- Valeurs de TicketEventType utilisées par emailPipeline.js (nouvelle demande
-- issue d'un ticket fermé ou d'un incident similaire) mais absentes de l'enum
-- en production : le logEvent dans la transaction faisait échouer le traitement
-- complet de l'email entrant (rollback du ticket créé).
ALTER TYPE "TicketEventType" ADD VALUE IF NOT EXISTS 'CREATED_FROM_CLOSED_TICKET';
ALTER TYPE "TicketEventType" ADD VALUE IF NOT EXISTS 'NEW_REQUEST_CREATED';
ALTER TYPE "TicketEventType" ADD VALUE IF NOT EXISTS 'CREATED_FROM_SIMILAR_INCIDENT';
ALTER TYPE "TicketEventType" ADD VALUE IF NOT EXISTS 'SIMILAR_REQUEST_NEW_TICKET';
