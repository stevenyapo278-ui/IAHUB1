const prisma = require('../prismaClient');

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

// Fusionne des tickets sources dans un ticket cible, en transaction :
// déplacement des followups/messages/pièces jointes, journal d'événements,
// transfert des observateurs ET des demandeurs, puis suppression des sources.
// Le demandeur principal de la cible (requesterIds[0]) reste principal.
// Retourne les compteurs d'éléments déplacés et les demandeurs ajoutés.
async function mergeTickets(targetId, sourceIds, actorEmail = 'SYSTEM', tx = null) {
  const db = tx || prisma;
  const mergedFollowups = [];
  const mergedMessages = [];
  const mergedAttachments = [];

  // État de la cible lu une seule fois : observateurs déjà présents et demandeurs.
  const targetTicket = await db.ticket.findUnique({
    where: { id: targetId },
    select: {
      observers: { select: { id: true } },
      requesterId: true,
      secondaryRequesterId: true,
      requesterIds: true,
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

  for (const sourceId of sourceIds) {
    const source = await db.ticket.findUnique({
      where: { id: sourceId },
      select: {
        id: true,
        title: true,
        requesterId: true,
        secondaryRequesterId: true,
        requesterIds: true,
        observers: { select: { id: true } },
      },
    });

    const [fups, msgs, atts] = await Promise.all([
      db.followup.updateMany({ where: { ticketId: sourceId }, data: { ticketId: targetId } }),
      db.ticketMessage.updateMany({ where: { ticketId: sourceId }, data: { ticketId: targetId } }),
      db.ticketAttachment.updateMany({ where: { ticketId: sourceId }, data: { ticketId: targetId } }),
    ]);
    mergedFollowups.push(fups.count);
    mergedMessages.push(msgs.count);
    mergedAttachments.push(atts.count);

    // Demandeurs : union en conservant l'ordre de la cible (le demandeur principal
    // de la cible reste le premier). `requesterIds` fait foi, complété par les
    // colonnes requesterId/secondaryRequesterId des tickets plus anciens.
    const sourceRequesterIds = normalizeRequesterIds([
      ...(source?.requesterIds || []),
      source?.requesterId,
      source?.secondaryRequesterId,
    ]);
    const sourceAddedRequesterIds = sourceRequesterIds.filter((id) => !requesterIds.includes(id));
    requesterIds.push(...sourceAddedRequesterIds);
    addedRequesterIds.push(...sourceAddedRequesterIds);

    // Journal : fusion dans la cible ET dans la source
    await db.ticketEvent.create({
      data: {
        ticketId: targetId,
        type: 'MERGED_FROM',
        actor: actorEmail,
        payload: {
          sourceTicketId: sourceId,
          sourceTitle: source?.title || null,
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
    for (const observer of source?.observers || []) {
      if (!observerIds.has(observer.id)) {
        observerIds.add(observer.id);
        observersToConnect.push({ id: observer.id });
      }
    }

    await db.ticket.delete({ where: { id: sourceId } });
  }

  // Report des demandeurs et des observateurs sur la cible en une seule écriture.
  const requestersChanged = !sameIds(storedRequesterIds, requesterIds);
  if (requestersChanged || observersToConnect.length > 0) {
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
      },
    });
  }

  const total = mergedFollowups.reduce((a, b) => a + b, 0)
    + mergedMessages.reduce((a, b) => a + b, 0)
    + mergedAttachments.reduce((a, b) => a + b, 0);

  return {
    merged: sourceIds.length,
    movedItems: total,
    followups: mergedFollowups,
    messages: mergedMessages,
    attachments: mergedAttachments,
    requesters: addedRequesterIds,
  };
}

module.exports = { mergeTickets };
