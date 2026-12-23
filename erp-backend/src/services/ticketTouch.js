const prisma = require('../prismaClient');

// Marque explicitement un ticket comme modifié pour que `Ticket.updatedAt` bouge
// même quand la modification porte sur un élément lié (commentaire, message email,
// pièce jointe, fusion...) et non sur une colonne directe du ticket.
// Prisma met déjà `updatedAt` à jour sur tout `ticket.update` ; ce helper couvre
// les flux qui ne faisaient qu'insérer/mettre à jour un élément lié.
async function touchTicket(ticketId, db = prisma, actorId = null) {
  const id = Number(ticketId);
  if (!Number.isInteger(id) || id <= 0) return null;
  if (!db || !db.ticket || typeof db.ticket.update !== 'function') return null;
  const data = { updatedAt: new Date() };
  if (actorId !== null && actorId !== undefined) {
    const numericActor = Number(actorId);
    if (Number.isInteger(numericActor) && numericActor > 0) data.lastModifiedById = numericActor;
  }
  try {
    return await db.ticket.update({ where: { id }, data, select: { id: true, updatedAt: true } });
  } catch (err) {
    console.warn(`[ticketTouch] Impossible de marquer le ticket #${id} modifié:`, err.message);
    return null;
  }
}

module.exports = { touchTicket };
