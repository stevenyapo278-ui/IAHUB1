jest.mock('../prismaClient', () => ({}));

const {
  buildTicketWhereClause,
  buildTicketCursorWhere,
  formatTicketCursor,
  ticketStatusMetadata,
  TICKET_STATUS_CODES,
} = require('./ticketQueryService');

const ADMIN = { sub: 1, role: 'ADMIN' };
const REQUESTER = { sub: 42, role: 'REQUESTER' };

const flatten = (where) => {
  const list = [];
  const walk = (node) => {
    if (!node) return;
    if (Array.isArray(node)) return node.forEach(walk);
    if (Array.isArray(node.AND)) node.AND.forEach(walk);
    if (Array.isArray(node.OR)) list.push({ OR: node.OR });
    for (const [key, value] of Object.entries(node)) {
      if (key === 'AND') continue;
      if (key === 'OR') continue;
      list.push({ [key]: value });
    }
  };
  walk(where);
  return list;
};

describe('buildTicketWhereClause — filtres incrémentaux et corbeille', () => {
  it('filtre updatedFrom/updatedTo sur updatedAt à la seconde', () => {
    const where = buildTicketWhereClause(ADMIN, {
      updatedFrom: '2026-12-23T10:00:00Z',
      updatedTo: '2026-12-23T10:00:05Z',
    });
    const updated = flatten(where).find((c) => c.updatedAt);
    expect(updated.updatedAt.gte.toISOString()).toBe('2026-12-23T10:00:00.000Z');
    expect(updated.updatedAt.lte.toISOString()).toBe('2026-12-23T10:00:05.000Z');
  });

  it('dateField=updatedAt reporte dateFrom/dateTo sur updatedAt', () => {
    const where = buildTicketWhereClause(ADMIN, {
      dateFrom: '2026-12-22T08:00:00Z',
      dateTo: '2026-12-22T09:00:00Z',
      dateField: 'updatedAt',
    });
    expect(flatten(where).find((c) => c.updatedAt)).toBeTruthy();
  });

  it('exclut la corbeille par défaut, l’inclut avec includeDeleted=true', () => {
    const hasDeletedAt = (where) => flatten(where).find((c) => Object.prototype.hasOwnProperty.call(c, 'deletedAt'));
    expect(hasDeletedAt(buildTicketWhereClause(ADMIN, {}))).toEqual({ deletedAt: null });
    expect(hasDeletedAt(buildTicketWhereClause(ADMIN, { includeDeleted: 'true' }))).toBeUndefined();
    expect(hasDeletedAt(buildTicketWhereClause(ADMIN, { onlyDeleted: 'true' })))
      .toEqual({ deletedAt: { not: null } });
  });

  it('PENDING vise le statut exact « En attente », PENDING_GROUP englobe WAITING_FOR_USER', () => {
    expect(flatten(buildTicketWhereClause(ADMIN, { status: 'PENDING' }))).toContainEqual({ status: 'PENDING' });
    expect(flatten(buildTicketWhereClause(ADMIN, { status: 'PENDING_GROUP' })))
      .toContainEqual({ status: { in: ['PENDING', 'WAITING_FOR_USER'] } });
  });

  it('conserve le périmètre RBAC du demandeur', () => {
    const where = buildTicketWhereClause(REQUESTER, {});
    const rbac = where.AND.find((c) => c.OR && c.OR.some((o) => o.requesterId === 42));
    expect(rbac).toBeTruthy();
  });
});

describe('pagination par curseur stable', () => {
  it('construit la condition keyset sur updatedAt + id', () => {
    const date = new Date('2026-12-23T10:00:00.000Z');
    expect(buildTicketCursorWhere(`${date.toISOString()},17`, 'updatedAt', 'desc')).toEqual({
      OR: [
        { updatedAt: { lt: date } },
        { updatedAt: date, id: { lt: 17 } },
      ],
    });
    expect(formatTicketCursor({ id: 17, updatedAt: date }, 'updatedAt')).toBe(`${date.toISOString()},17`);
  });

  it('accepte un curseur simple pour sortBy=id', () => {
    expect(buildTicketCursorWhere('17', 'id', 'asc')).toEqual({ id: { gt: 17 } });
    expect(formatTicketCursor({ id: 17 }, 'id')).toBe('17');
  });

  it('rejette un curseur invalide ou un tri incompatible', () => {
    expect(() => buildTicketCursorWhere('nimporte-quoi', 'updatedAt')).toThrow(/format attendu/);
    expect(() => buildTicketCursorWhere('abc,17', 'createdAt')).toThrow(/format attendu/);
    expect(() => buildTicketCursorWhere('1', 'title')).toThrow(/nécessite sortBy/);
  });
});

describe('métadonnées des statuts', () => {
  it('expose les 7 codes stables dont PENDING = En attente', () => {
    expect(TICKET_STATUS_CODES).toEqual([
      'NEW', 'OPEN', 'PLANNED', 'PENDING', 'WAITING_FOR_USER', 'SOLVED', 'CLOSED',
    ]);
    const meta = ticketStatusMetadata();
    expect(meta.statuses).toContainEqual({ code: 'PENDING', label: 'En attente' });
    expect(meta.statusGroups.PENDING_GROUP).toEqual(['PENDING', 'WAITING_FOR_USER']);
    expect(meta.statusGroups.OPEN_GROUP).toContain('PENDING');
  });
});
