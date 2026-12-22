jest.mock('../prismaClient', () => ({}));

const { mergeTickets } = require('./ticketMergeService');

// Jeu de tickets simulé : permet de faire varier les demandeurs/observateurs
// d'un test à l'autre sans dupliquer le mock Prisma.
const DEFAULT_TICKETS = {
  1: { id: 1, title: 'Cible', observers: [{ id: 10 }] },
  2: { id: 2, title: 'Source A' },
  3: { id: 3, title: 'Source B', observers: [{ id: 11 }, { id: 10 }] },
};

function makeTx(tickets = DEFAULT_TICKETS) {
  const calls = { followup: [], message: [], attachment: [], events: [], deletes: [], updates: [] };
  const tx = {
    ticket: {
      findUnique: jest.fn(async ({ where }) => tickets[where.id] || null),
      update: jest.fn(async ({ where, data }) => {
        calls.updates.push({ where, data });
        return {};
      }),
      delete: jest.fn(async ({ where }) => { calls.deletes.push(where.id); return {}; }),
    },
    followup: { updateMany: jest.fn(async ({ where }) => { calls.followup.push(where.ticketId); return { count: 2 }; }) },
    ticketMessage: { updateMany: jest.fn(async ({ where }) => { calls.message.push(where.ticketId); return { count: 1 }; }) },
    ticketAttachment: { updateMany: jest.fn(async ({ where }) => { calls.attachment.push(where.ticketId); return { count: 3 }; }) },
    ticketEvent: { create: jest.fn(async ({ data }) => { calls.events.push(data); return {}; }) },
  };
  return { tx, calls };
}

describe('mergeTickets — fusion de tickets sources dans une cible', () => {
  it('déplace followups, messages et pièces jointes vers la cible puis supprime les sources', async () => {
    const { tx, calls } = makeTx();

    await mergeTickets(1, [2, 3], 'admin@prosuma.ci', tx);

    expect(tx.followup.updateMany.mock.calls).toContainEqual([{ where: { ticketId: 2 }, data: { ticketId: 1 } }]);
    expect(tx.followup.updateMany.mock.calls).toContainEqual([{ where: { ticketId: 3 }, data: { ticketId: 1 } }]);
    expect(calls.message).toEqual([2, 3]);
    expect(calls.attachment).toEqual([2, 3]);
    expect(calls.deletes).toEqual([2, 3]);
  });

  it('journalise MERGED_FROM sur la cible et MERGED_INTO sur chaque source', async () => {
    const { tx, calls } = makeTx();

    await mergeTickets(1, [2], 'admin@prosuma.ci', tx);

    const types = calls.events.map((e) => e.type);
    expect(types).toEqual(['MERGED_FROM', 'MERGED_INTO']);
    expect(calls.events[0].payload.sourceTicketId).toBe(2);
    expect(calls.events[0].payload.sourceTitle).toBe('Source A');
    expect(calls.events[0].payload.addedRequesterIds).toEqual([]);
    expect(calls.events[1].payload.targetTicketId).toBe(1);
    expect(calls.events[1].actor).toBe('admin@prosuma.ci');
  });

  it('transfère les observateurs de la source sans dupliquer ceux déjà présents sur la cible', async () => {
    const { tx, calls } = makeTx();

    await mergeTickets(1, [3], 'SYSTEM', tx);

    // Source B a {11, 10} ; la cible a déjà {10} → seul 11 doit être connecté
    expect(tx.ticket.update).toHaveBeenCalledWith({
      where: { id: 1 },
      data: { observers: { connect: [{ id: 11 }] } },
    });
    expect(calls.updates).toHaveLength(1);
  });

  it('retourne les compteurs agrégés (total déplacé, détails par catégorie)', async () => {
    const { tx } = makeTx();

    const result = await mergeTickets(1, [2, 3], 'SYSTEM', tx);

    expect(result).toEqual({
      merged: 2,
      movedItems: 12,
      followups: [2, 2],
      messages: [1, 1],
      attachments: [3, 3],
      requesters: [],
    });
  });

  it('ne connecte aucun observateur quand la source n\'en a pas', async () => {
    const { tx, calls } = makeTx();

    await mergeTickets(1, [2], 'SYSTEM', tx);

    expect(tx.ticket.update).not.toHaveBeenCalled();
    expect(calls.updates).toEqual([]);
  });

  it('reporte les demandeurs des sources sur la cible en conservant le demandeur principal', async () => {
    const { tx, calls } = makeTx({
      1: { id: 1, title: 'Cible', requesterIds: [1], requesterId: 1, observers: [] },
      2: { id: 2, title: 'Source A', requesterIds: [2], requesterId: 2 },
      3: { id: 3, title: 'Source B', requesterIds: [3], requesterId: 3 },
    });

    const result = await mergeTickets(1, [2, 3], 'SYSTEM', tx);

    expect(calls.updates).toEqual([{
      where: { id: 1 },
      data: {
        requesterIds: [1, 2, 3],
        requesterId: 1,
        secondaryRequesterId: 2,
      },
    }]);
    expect(result.requesters).toEqual([2, 3]);
    expect(calls.events[0].payload.addedRequesterIds).toEqual([2]);
    expect(calls.events[2].payload.addedRequesterIds).toEqual([3]);
  });

  it('déduplique les demandeurs déjà présents sur la cible ou dans une autre source', async () => {
    const { tx, calls } = makeTx({
      1: { id: 1, title: 'Cible', requesterIds: [1, 2], requesterId: 1, secondaryRequesterId: 2, observers: [] },
      2: { id: 2, title: 'Source A', requesterIds: [2, 3], requesterId: 2 },
      3: { id: 3, title: 'Source B', requesterIds: [3, 1], requesterId: 3 },
    });

    const result = await mergeTickets(1, [2, 3], 'SYSTEM', tx);

    expect(calls.updates).toEqual([{
      where: { id: 1 },
      data: {
        requesterIds: [1, 2, 3],
        requesterId: 1,
        secondaryRequesterId: 2,
      },
    }]);
    expect(result.requesters).toEqual([3]);
  });

  it('utilise requesterId/secondaryRequesterId quand requesterIds est vide (tickets historiques)', async () => {
    const { tx, calls } = makeTx({
      1: { id: 1, title: 'Cible', requesterIds: [], observers: [] },
      2: { id: 2, title: 'Source A', requesterId: 7, secondaryRequesterId: 8 },
    });

    const result = await mergeTickets(1, [2], 'SYSTEM', tx);

    expect(calls.updates).toEqual([{
      where: { id: 1 },
      data: {
        requesterIds: [7, 8],
        requesterId: 7,
        secondaryRequesterId: 8,
      },
    }]);
    expect(result.requesters).toEqual([7, 8]);
  });

  it('n\'écrit pas les demandeurs quand la cible les porte déjà tous', async () => {
    const { tx, calls } = makeTx({
      1: { id: 1, title: 'Cible', requesterIds: [1, 2], requesterId: 1, secondaryRequesterId: 2, observers: [] },
      2: { id: 2, title: 'Source A', requesterIds: [2], requesterId: 2 },
    });

    const result = await mergeTickets(1, [2], 'SYSTEM', tx);

    expect(tx.ticket.update).not.toHaveBeenCalled();
    expect(result.requesters).toEqual([]);
  });

  it('reprend le premier demandeur de la source quand la cible n\'en a aucun', async () => {
    const { tx, calls } = makeTx({
      1: { id: 1, title: 'Cible', requesterIds: [], observers: [] },
      2: { id: 2, title: 'Source A', requesterIds: [5], requesterId: 5 },
    });

    const result = await mergeTickets(1, [2], 'SYSTEM', tx);

    expect(calls.updates).toEqual([{
      where: { id: 1 },
      data: {
        requesterIds: [5],
        requesterId: 5,
        secondaryRequesterId: null,
      },
    }]);
    expect(result.requesters).toEqual([5]);
  });

  it('combine le report des demandeurs et des observateurs en une seule écriture', async () => {
    const { tx, calls } = makeTx({
      1: { id: 1, title: 'Cible', requesterIds: [1], requesterId: 1, observers: [{ id: 10 }] },
      2: { id: 2, title: 'Source A', requesterIds: [2], requesterId: 2, observers: [{ id: 10 }, { id: 11 }] },
    });

    await mergeTickets(1, [2], 'SYSTEM', tx);

    expect(calls.updates).toEqual([{
      where: { id: 1 },
      data: {
        requesterIds: [1, 2],
        requesterId: 1,
        secondaryRequesterId: 2,
        observers: { connect: [{ id: 11 }] },
      },
    }]);
  });
});
