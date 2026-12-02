const prisma = require('../prismaClient');
const { getIO } = require('../utils/socket');

const { processApprovalReminders } = require('./approvalReminderScheduler');

function daysSince(date) {
  return Math.floor((Date.now() - new Date(date).getTime()) / (1000 * 60 * 60 * 24));
}

// Corps du brouillon de relance (stocké tel quel dans AiEmailDraft.proposedContent, éditable
// dans le Centre de Validation avant envoi). La mise en forme complète (gabarit + signature)
// est appliquée à l'envoi par sendAiDraftEmail — ici on ne stocke que le contenu utile.
// Note : aucune clôture automatique n'est promise au demandeur — la seule fermeture auto
// est SOLVED → CLOSED (solvedAutoCloseScheduler), pas la perte de réponse.
function buildReminderDraftBody({ toName, ticketId, subject }) {
  return `<p>Bonjour ${toName || ''},</p>\n<p>Nous revenons vers vous concernant votre ticket <strong>#${ticketId}</strong> : ${subject}.</p>\n<p>Votre demande est toujours en attente. Pouvez-vous nous confirmer si le problème est résolu ou s'il persiste ?</p>\n<p>Répondez simplement à cet email.</p>`;
}

// Crée le brouillon de relance (draftKind REMINDER) pour le ticket, sauf si un brouillon de
// relance est déjà en attente de validation — sans cette garde, chaque passage du scheduler
// empilerait un doublon dans le Centre de Validation tant que la Hotline n'a pas tranché.
async function createReminderDraftIfMissing(ticket) {
  const hasPendingReminderDraft = await prisma.aiEmailDraft.findFirst({
    where: { ticketId: ticket.id, draftKind: 'REMINDER', status: 'PENDING' },
    orderBy: { createdAt: 'desc' },
  });
  if (hasPendingReminderDraft) return;
  // Référence de fil : la relance doit partir DANS la conversation d'origine, sinon
  // Outlook en ouvre une nouvelle chez le demandeur. Le repli de sendAiDraftEmail sur
  // le dernier message entrant ne couvre pas les brouillons générés sans référence.
  const lastInbound = await prisma.ticketMessage.findFirst({
    where: { ticketId: ticket.id, direction: 'INBOUND', outlookMessageId: { not: null } },
    orderBy: { timestamp: 'desc' },
    select: { outlookMessageId: true, conversationId: true },
  });
  const created = await prisma.aiEmailDraft.create({
    data: {
      ticketId: ticket.id,
      recipientEmail: ticket.sourceEmail,
      recipientName: ticket.sourceName || ticket.sourceEmail,
      subject: `[Ticket #${ticket.id}] ${ticket.title}`,
      proposedContent: buildReminderDraftBody({
        toName: ticket.sourceName, ticketId: ticket.id,
        subject: ticket.title,
      }),
      draftKind: 'REMINDER',
      ...(lastInbound?.outlookMessageId
        ? {
          inReplyToGraphMessageId: lastInbound.outlookMessageId,
          outlookConversationId: lastInbound.conversationId || null,
        }
        : {}),
    },
  });

  // Temps réel : le Centre de Validation n'écoute que `ai_draft_created` — sans cet événement
  // la relance n'apparaît qu'au prochain clic sur « Rafraîchir ». L'émission est best-effort :
  // une panne Socket.IO ne doit jamais faire échouer la génération des relances.
  try {
    if (!created?.id) return;
    const io = getIO();
    if (io) {
      io.emit('ai_draft_created', {
        draftId: created.id,
        ticketId: created.ticketId,
        subject: created.subject,
        draftKind: 'REMINDER',
        createdAt: created.createdAt,
      });
    }
  } catch (err) {
    console.error('[reminderScheduler] Échec émission temps réel:', err.message);
  }
}

async function runReminderScheduler() {
  const anyConfig = await prisma.reminderConfig.findFirst();
  if (anyConfig && !anyConfig.isActive) return [];
  const delays = anyConfig || { firstReminderDays: 2, secondReminderDays: 5 };

  const tickets = await prisma.ticket.findMany({
    where: { status: 'WAITING_FOR_USER', sourceEmail: { not: null }, closeSuggested: false },
    include: {
      messages: {
        orderBy: { timestamp: 'desc' },
        take: 1,
        select: { timestamp: true },
      },
    },
  });

  const results = [];

  for (const ticket of tickets) {
    const since = daysSince(ticket.lastUserReplyAt || ticket.updatedAt);
    const count = ticket.reminderCount || 0;

    const latestMsg = ticket.messages?.[0];
    if (latestMsg && daysSince(latestMsg.timestamp) < 1) continue;

    try {
      // Aucune clôture automatique ici : les tickets sans réponse restent en attente.
      // La seule fermeture auto est SOLVED → CLOSED (solvedAutoCloseScheduler).
      if (since >= delays.secondReminderDays && count < 2) {
        await createReminderDraftIfMissing(ticket);
        await prisma.ticket.update({ where: { id: ticket.id }, data: { reminderCount: 2, reminderSentAt: new Date() } });
        results.push({ ticketId: ticket.id, action: 'REMINDER_2' });
        continue;
      }

      if (since >= delays.firstReminderDays && count < 1) {
        await createReminderDraftIfMissing(ticket);
        await prisma.ticket.update({ where: { id: ticket.id }, data: { reminderCount: 1, reminderSentAt: new Date() } });
        results.push({ ticketId: ticket.id, action: 'REMINDER_1' });
      }
    } catch (err) {
      results.push({ ticketId: ticket.id, action: 'ERROR', error: err.message });
    }
  }

  try {
    await processApprovalReminders();
  } catch (err) {
    console.error('[reminderScheduler] Échec relances approbation Hotline:', err.message);
  }

  return results;
}

module.exports = { runReminderScheduler };
