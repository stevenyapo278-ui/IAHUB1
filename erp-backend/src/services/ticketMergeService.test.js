jest.mock('../prismaClient', () => ({}));

const { mergeTickets } = require('./ticketMergeService');

// Jeu de tickets simulé : permet de faire varier les demandeurs/observateurs/
// fil email d'un test à l'autre sans dupliquer le mock Prisma.
const DEFAULT_TICKETS = {
  1: { id: 1, title: 'Cible', observers: [{ id: 10 }] },
  2: { id: 2, title: 'Source A' },
  3: { id: 3, title: 'Source B', observers: [{ id: 11 }, { id: 10 }] },
};

function makeTx(tickets = DEFAULT_TICKETS) {
  const calls = {
    followup: [], message: [], attachment: [], event: [],
    creates: [], deletes: [], updates: [],
  };
  const counters = {
    followup: 2, message: 1, attachment: 3, event: 4,
  };
  const makeUpdateMany = (name) => jest.fn(async ({ where, data }) => {
    calls[name].push({ where, data });
    return { count: counters[name] };
  });
  const tx = {
    ticket: {
      findUnique: jest.fn(async ({ where }) => tickets[where.id] || null),
      update: jest.fn(async ({ where, data }) => {
        calls.updates.push({ where, data });
        return {};
      }),
      delete: jest.fn(async ({ where }) => { calls.deletes.push(where.id); return {}; }),
    },
    followup: { updateMany: makeUpdateMany('followup') },
    ticketMessage: { updateMany: makeUpdateMany('message') },
    ticketAttachment: { updateMany: makeUpdateMany('attachment') },
    ticketEvent: {
      updateMany: makeUpdateMany('event'),
      create: jest.fn(async ({ data }) => { calls.creates.push(data); return {}; }),
    },
  };
  return { tx, calls };
}

// Retourne les appels updateMany d'un modèle (hors étiquetage d'origine), c.-à-d.
// les déplacements effective vers ticketId.
const moves = (list) => list.filter((c) => c.data.ticketId !== undefined);
const originTags = (list) => list.filter((c) => c.data.mergedFromTicketId !== undefined);

describe('mergeTickets — fusion de tickets sources dans une cible', () => {
  it('déplace followups, messages, pièces jointes et événements vers la cible puis supprime les sources', async () => {
    const { tx, calls } = makeTx();

    await mergeTickets(1, [2, 3], 'admin@prosuma.ci', tx);

    expect(moves(calls.followup)).toEqual([
      { where: { ticketId: 2 }, data: { ticketId: 1 } },
      { where: { ticketId: 3 }, data: { ticketId: 1 } },
    ]);
    expect(moves(calls.message).map((c) => c.where.ticketId)).toEqual([2, 3]);
    expect(moves(calls.attachment).map((c) => c.where.ticketId)).toEqual([2, 3]);
    expect(moves(calls.event).map((c) => c.where.ticketId)).toEqual([2, 3]);
    expect(calls.deletes).toEqual([2, 3]);
  });

  it('étiquette chaque élément source avec son ticket d\'origine avant de le déplacer', async () => {
    const { tx, calls } = makeTx({
      1: { id: 1, title: 'Cible', observers: [] },
      2: { id: 2, title: 'Panne imprimante', observers: [] },
    });

    await mergeTickets(1, [2], 'SYSTEM', tx);

    for (const model of ['followup', 'message', 'attachment', 'event']) {
      const tags = originTags(calls[model]);
      expect(tags).toEqual([{
        where: { ticketId: 2, mergedFromTicketId: null },
        data: { mergedFromTicketId: 2, mergedFromTitle: 'Panne imprimante' },
      }]);
    }
  });

  it('conserve l\'origine initiale d\'éléments déjà issus d\'une fusion antérieure', async () => {
    const { tx, calls } = makeTx({
      1: { id: 1, title: 'Cible', observers: [] },
      2: { id: 2, title: 'Ticket déjà fusionné', observers: [] },
    });

    await mergeTickets(1, [2], 'SYSTEM', tx);

    // L'étiquetage ne cible que les lignes sans origine (mergedFromTicketId null)
    expect(originTags(calls.followup)[0].where).toEqual({ ticketId: 2, mergedFromTicketId: null });
    // Et le déplacement, lui, embarque tout le ticket (y compris les lignes déjà étiquetées)
    expect(moves(calls.followup)[0]).toEqual({ where: { ticketId: 2 }, data: { ticketId: 1 } });
  });

  it('journalise MERGED_FROM sur la cible et MERGED_INTO sur chaque source', async () => {
    const { tx, calls } = makeTx();

    await mergeTickets(1, [2], 'admin@prosuma.ci', tx);

    const types = calls.creates.map((e) => e.type);
    expect(types).toEqual(['MERGED_FROM', 'MERGED_INTO']);
    expect(calls.creates[0].payload.sourceTicketId).toBe(2);
    expect(calls.creates[0].payload.sourceTitle).toBe('Source A');
    expect(calls.creates[0].payload.addedRequesterIds).toEqual([]);
    expect(calls.creates[0].payload.counts).toEqual({
      followups: 2, messages: 1, attachments: 3, events: 4,
    });
    expect(calls.creates[1].payload.targetTicketId).toBe(1);
    expect(calls.creates[1].actor).toBe('admin@prosuma.ci');
  });

  it('conserve un instantané du ticket source dans MERGED_FROM (description, statut, expéditeur)', async () => {
    const { tx, calls } = makeTx({
      1: { id: 1, title: 'Cible', observers: [] },
      2: {
        id: 2,
        title: 'Source A',
        content: 'Description initiale du ticket source',
        status: 'OPEN',
        sourceName: 'Alice',
        sourceEmail: 'alice@prosuma.ci',
        createdAt: new Date('2026-12-01T08:00:00Z'),
        observers: [],
      },
    });

    await mergeTickets(1, [2], 'SYSTEM', tx);

    expect(calls.creates[0].payload).toMatchObject({
      sourceTicketId: 2,
      sourceTitle: 'Source A',
      sourceContent: 'Description initiale du ticket source',
      sourceStatus: 'OPEN',
      sourceName: 'Alice',
      sourceEmail: 'alice@prosuma.ci',
    });
  });

  it('tronque une description source démesurée dans le payload (2000 caractères)', async () => {
    const { tx, calls } = makeTx({
      1: { id: 1, title: 'Cible', observers: [] },
      2: { id: 2, title: 'Source A', content: 'x'.repeat(5000), observers: [] },
    });

    await mergeTickets(1, [2], 'SYSTEM', tx);

    expect(calls.creates[0].payload.sourceContent).toHaveLength(2001);
    expect(calls.creates[0].payload.sourceContent.endsWith('…')).toBe(true);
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
      movedItems: 20,
      followups: [2, 2],
      messages: [1, 1],
      attachments: [3, 3],
      events: [4, 4],
      requesters: [],
      sources: [
        { id: 2, title: 'Source A', followups: 2, messages: 1, attachments: 3, events: 4, addedRequesterIds: [] },
        { id: 3, title: 'Source B', followups: 2, messages: 1, attachments: 3, events: 4, addedRequesterIds: [] },
      ],
    });
  });

  it('ne connecte aucun observateur quand la source n\'en a pas et marque quand même la cible modifiée', async () => {
    const { tx, calls } = makeTx();

    await mergeTickets(1, [2], 'SYSTEM', tx);

    expect(calls.updates).toEqual([{ where: { id: 1 }, data: { updatedAt: expect.any(Date) } }]);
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
    expect(calls.creates[0].payload.addedRequesterIds).toEqual([2]);
    expect(calls.creates[2].payload.addedRequesterIds).toEqual([3]);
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

  it('n\'écrit pas les demandeurs quand la cible les porte déjà tous, mais rafraîchit updatedAt', async () => {
    const { tx, calls } = makeTx({
      1: { id: 1, title: 'Cible', requesterIds: [1, 2], requesterId: 1, secondaryRequesterId: 2, observers: [] },
      2: { id: 2, title: 'Source A', requesterIds: [2], requesterId: 2 },
    });

    const result = await mergeTickets(1, [2], 'SYSTEM', tx);

    expect(calls.updates).toEqual([{ where: { id: 1 }, data: { updatedAt: expect.any(Date) } }]);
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

  describe('continuité du fil email après fusion', () => {
    it('reprend l\'ancre de fil et la conversation de la source quand la cible n\'en a pas', async () => {
      const { tx, calls } = makeTx({
        1: { id: 1, title: 'Cible', requesterIds: [], observers: [] },
        2: {
          id: 2,
          title: 'Source A',
          observers: [],
          outlookConversationId: 'conv-source',
          threadOutlookMessageId: 'graph-anchor',
          threadInternetMessageId: '<rfc-anchor@prosuma.ci>',
          threadConversationId: 'conv-thread',
        },
      });

      await mergeTickets(1, [2], 'SYSTEM', tx);

      expect(calls.updates).toEqual([{
        where: { id: 1 },
        data: {
          outlookConversationId: 'conv-source',
          threadOutlookMessageId: 'graph-anchor',
          threadInternetMessageId: '<rfc-anchor@prosuma.ci>',
          threadConversationId: 'conv-thread',
        },
      }]);
    });

    it('ne remplace jamais le fil existant de la cible', async () => {
      const { tx, calls } = makeTx({
        1: {
          id: 1,
          title: 'Cible',
          observers: [],
          outlookConversationId: 'conv-cible',
          threadOutlookMessageId: 'graph-cible',
          threadInternetMessageId: '<rfc-cible@prosuma.ci>',
          threadConversationId: 'conv-thread-cible',
        },
        2: {
          id: 2,
          title: 'Source A',
          observers: [],
          outlookConversationId: 'conv-source',
          threadOutlookMessageId: 'graph-source',
          threadInternetMessageId: '<rfc-source@prosuma.ci>',
          threadConversationId: 'conv-thread-source',
        },
      });

      await mergeTickets(1, [2], 'SYSTEM', tx);

      // Fil de la cible conservé intact ; la cible est seulement marquée modifiée.
      expect(calls.updates).toEqual([{ where: { id: 1 }, data: { updatedAt: expect.any(Date) } }]);
    });

    it('complète uniquement les champs de fil manquants de la cible', async () => {
      const { tx, calls } = makeTx({
        1: {
          id: 1,
          title: 'Cible',
          observers: [],
          outlookConversationId: null,
          threadOutlookMessageId: null,
          threadInternetMessageId: '<rfc-cible@prosuma.ci>',
          threadConversationId: null,
        },
        2: {
          id: 2,
          title: 'Source A',
          observers: [],
          outlookConversationId: 'conv-source',
          threadOutlookMessageId: 'graph-source',
          threadInternetMessageId: '<rfc-source@prosuma.ci>',
          threadConversationId: 'conv-thread-source',
        },
      });

      await mergeTickets(1, [2], 'SYSTEM', tx);

      expect(calls.updates).toEqual([{
        where: { id: 1 },
        data: {
          outlookConversationId: 'conv-source',
          threadOutlookMessageId: 'graph-source',
          threadConversationId: 'conv-thread-source',
        },
      }]);
      // L'ancre RFC déjà présente sur la cible n'est pas écrasée
      expect(calls.updates[0].data.threadInternetMessageId).toBeUndefined();
    });
  });
});
