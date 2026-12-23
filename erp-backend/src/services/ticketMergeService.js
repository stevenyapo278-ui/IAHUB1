const prisma = require('../prismaClient');
const { touchTicket } = require('./ticketTouch');

// Normalise une liste d'identifiants de demandeurs : entiers positifs, sans doublon,
// ordre conservé. Tolère les valeurs null/undefined/chaînes (colonnes historiques).
function normalizeRequesterIds(values) {
  const ids = [];
  for (const value of values || []) {
    const id = Number(value);
    if (Number.isInteger(id) && id > 0 && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

function sameIds(a, b) {
  return a.length === b.length && a.every((id, index) => id === b[index]);
}

function truncate(value, max) {
  if (typeof value !== 'string') return null;
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

// Fusionne des tickets sources dans un ticket cible, en transaction :
// • étiquette chaque élément de la source avec son ticket d'origine
//   (mergedFromTicketId/mergedFromTitle) pour que l'interface présente
//   l'historique de chaque ticket fusionné ;
// • déplace followups, messages, pièces jointes ET événements vers la cible ;
// • reporte demandeurs, observateurs et continuité du fil email (ancres de
//   conversation/threading) quand la cible n'en a pas ;
// • journalise MERGED_FROM (cible) et MERGED_INTO (source), puis supprime la source.
// Retourne les compteurs d'éléments déplacés, les demandeurs ajoutés et le
// détail par ticket source.
async function mergeTickets(targetId, sourceIds, actorEmail = 'SYSTEM', tx = null) {
  const db = tx || prisma;
  const mergedFollowups = [];
  const mergedMessages = [];
  const mergedAttachments = [];
  const mergedEvents = [];
  const sourcesSummary = [];

  // État de la cible lu une seule fois : observateurs déjà présents, demandeurs et
  // continuité du fil email (conversation + ancres du premier email sortant).
  const targetTicket = await db.ticket.findUnique({
    where: { id: targetId },
    select: {
      observers: { select: { id: true } },
      requesterId: true,
      secondaryRequesterId: true,
      requesterIds: true,
      outlookConversationId: true,
      threadOutlookMessageId: true,
      threadInternetMessageId: true,
      threadConversationId: true,
    },
  });
  const observerIds = new Set((targetTicket?.observers || []).map((o) => o.id));
  const storedRequesterIds = normalizeRequesterIds(targetTicket?.requesterIds);
  const requesterIds = normalizeRequesterIds([
    ...storedRequesterIds,
    targetTicket?.requesterId,
    targetTicket?.secondaryRequesterId,
  ]);
  const addedRequesterIds = [];
  const observersToConnect = [];

  // Fil email : on complète chaque champ manquant de la cible avec celui de la
  // première source qui en porte un. Les messages déplacés conservent leurs
  // identifiants Outlook/RFC, donc les réponses entrantes sont rattachées à la cible.
  const targetThread = {
    outlookConversationId: targetTicket?.outlookConversationId || null,
    threadOutlookMessageId: targetTicket?.threadOutlookMessageId || null,
    threadInternetMessageId: targetTicket?.threadInternetMessageId || null,
    threadConversationId: targetTicket?.threadConversationId || null,
  };
  const carriedThread = { ...targetThread };

  for (const sourceId of sourceIds) {
    const source = await db.ticket.findUnique({
      where: { id: sourceId },
      select: {
        id: true,
        title: true,
        content: true,
        status: true,
        sourceName: true,
        sourceEmail: true,
        createdAt: true,
        requesterId: true,
        secondaryRequesterId: true,
        requesterIds: true,
        outlookConversationId: true,
        threadOutlookMessageId: true,
        threadInternetMessageId: true,
        threadConversationId: true,
        observers: { select: { id: true } },
      },
    });
    if (!source) continue;

    // 1) Étiquette d'origine — les éléments déjà étiquetés (fusion antérieure)
    //    conservent leur ticket d'origine initial.
    const originData = { mergedFromTicketId: sourceId, mergedFromTitle: source.title || null };
    await Promise.all([
      db.followup.updateMany({ where: { ticketId: sourceId, mergedFromTicketId: null }, data: originData }),
      db.ticketMessage.updateMany({ where: { ticketId: sourceId, mergedFromTicketId: null }, data: originData }),
      db.ticketAttachment.updateMany({ where: { ticketId: sourceId, mergedFromTicketId: null }, data: originData }),
      db.ticketEvent.updateMany({ where: { ticketId: sourceId, mergedFromTicketId: null }, data: originData }),
    ]);

    // 2) Déplacement vers la cible
    const [fups, msgs, atts, evts] = await Promise.all([
      db.followup.updateMany({ where: { ticketId: sourceId }, data: { ticketId: targetId } }),
      db.ticketMessage.updateMany({ where: { ticketId: sourceId }, data: { ticketId: targetId } }),
      db.ticketAttachment.updateMany({ where: { ticketId: sourceId }, data: { ticketId: targetId } }),
      db.ticketEvent.updateMany({ where: { ticketId: sourceId }, data: { ticketId: targetId } }),
    ]);
    mergedFollowups.push(fups.count);
    mergedMessages.push(msgs.count);
    mergedAttachments.push(atts.count);
    mergedEvents.push(evts.count);

    // Continuité du fil email
    if (!carriedThread.outlookConversationId && source.outlookConversationId) {
      carriedThread.outlookConversationId = source.outlookConversationId;
    }
    if (!carriedThread.threadOutlookMessageId && source.threadOutlookMessageId) {
      carriedThread.threadOutlookMessageId = source.threadOutlookMessageId;
    }
    if (!carriedThread.threadInternetMessageId && source.threadInternetMessageId) {
      carriedThread.threadInternetMessageId = source.threadInternetMessageId;
    }
    if (!carriedThread.threadConversationId && source.threadConversationId) {
      carriedThread.threadConversationId = source.threadConversationId;
    }

    // Demandeurs : union en conservant l'ordre de la cible (le demandeur principal
    // de la cible reste le premier). `requesterIds` fait foi, complété par les
    // colonnes requesterId/secondaryRequesterId des tickets plus anciens.
    const sourceRequesterIds = normalizeRequesterIds([
      ...(source.requesterIds || []),
      source.requesterId,
      source.secondaryRequesterId,
    ]);
    const sourceAddedRequesterIds = sourceRequesterIds.filter((id) => !requesterIds.includes(id));
    requesterIds.push(...sourceAddedRequesterIds);
    addedRequesterIds.push(...sourceAddedRequesterIds);

    // Journal : fusion dans la cible ET dans la source. Le payload conserve un
    // instantané lisible du ticket source (titre, description, statut, compteurs)
    // puisque la source est ensuite supprimée.
    await db.ticketEvent.create({
      data: {
        ticketId: targetId,
        type: 'MERGED_FROM',
        actor: actorEmail,
        payload: {
          sourceTicketId: sourceId,
          sourceTitle: source.title || null,
          sourceContent: truncate(source.content, 2000),
          sourceStatus: source.status || null,
          sourceCreatedAt: source.createdAt || null,
          sourceName: source.sourceName || null,
          sourceEmail: source.sourceEmail || null,
          counts: {
            followups: fups.count,
            messages: msgs.count,
            attachments: atts.count,
            events: evts.count,
          },
          addedRequesterIds: sourceAddedRequesterIds,
        },
      },
    });
    await db.ticketEvent.create({
      data: {
        ticketId: sourceId,
        type: 'MERGED_INTO',
        actor: actorEmail,
        payload: { targetTicketId: targetId },
      },
    });

    // Les observateurs de la source suivent désormais la cible, sans doublon.
    for (const observer of source.observers || []) {
      if (!observerIds.has(observer.id)) {
        observerIds.add(observer.id);
        observersToConnect.push({ id: observer.id });
      }
    }

    sourcesSummary.push({
      id: sourceId,
      title: source.title || null,
      followups: fups.count,
      messages: msgs.count,
      attachments: atts.count,
      events: evts.count,
      addedRequesterIds: sourceAddedRequesterIds,
    });

    await db.ticket.delete({ where: { id: sourceId } });
  }

  // Report des demandeurs, observateurs et de la continuité du fil sur la cible
  // en une seule écriture.
  const requestersChanged = !sameIds(storedRequesterIds, requesterIds);
  const threadPatch = {};
  for (const key of Object.keys(targetThread)) {
    if (carriedThread[key] !== targetThread[key]) threadPatch[key] = carriedThread[key];
  }
  const hasThreadPatch = Object.keys(threadPatch).length > 0;
  if (requestersChanged || observersToConnect.length > 0 || hasThreadPatch) {
    await db.ticket.update({
      where: { id: targetId },
      data: {
        ...(requestersChanged
          ? {
              requesterIds,
              requesterId: requesterIds[0] ?? null,
              secondaryRequesterId: requesterIds[1] ?? null,
            }
          : {}),
        ...(observersToConnect.length > 0 ? { observers: { connect: observersToConnect } } : {}),
        ...threadPatch,
      },
    });
  } else {
    // Même sans changement de demandeurs/observateurs/fil, la fusion déplace
    // l'historique sur la cible : son `updatedAt` doit avancer.
    await touchTicket(targetId, db);
  }

  const sum = (list) => list.reduce((a, b) => a + b, 0);
  return {
    merged: sourceIds.length,
    movedItems: sum(mergedFollowups) + sum(mergedMessages) + sum(mergedAttachments) + sum(mergedEvents),
    followups: mergedFollowups,
    messages: mergedMessages,
    attachments: mergedAttachments,
    events: mergedEvents,
    requesters: addedRequesterIds,
    sources: sourcesSummary,
  };
}

module.exports = { mergeTickets };
