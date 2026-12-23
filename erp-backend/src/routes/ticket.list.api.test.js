// GET /tickets (liste JSON, comptes API inclus) :
//   • catégorie racine/sous-catégorie + IDs stables ;
//   • shortDescription/description/lastMail via columns=/fields= ;
//   • filtre incrémental updatedFrom, includeDeleted ;
//   • pagination stable (tri secondaire id, curseur after, nextCursor) ;
//   • liste des codes de statut exposée (dont PENDING = En attente).
jest.mock('../prismaClient', () => ({
  ticket: {
    findMany: jest.fn(),
    count: jest.fn(),
    groupBy: jest.fn(),
  },
  ticketCategory: {
    findMany: jest.fn(async () => [
      { id: 1, name: 'Matériel', parentId: null },
      { id: 2, name: 'Système', parentId: 1 },
    ]),
  },
  senderReputation: { findMany: jest.fn(async () => []) },
  $queryRaw: jest.fn(async () => []),
}));

let mockCurrentUser = { sub: 1, id: 1, email: 'admin@prosuma.ci', fullName: 'Admin', role: 'ADMIN', teamId: 10 };
jest.mock('../middleware/auth', () => ({
  authenticate: (req, res, next) => {
    req.user = mockCurrentUser;
    next();
  },
}));
jest.mock('../middleware/permissions', () => ({
  requirePermission: () => (req, res, next) => next(),
  hasPermission: () => true,
}));
jest.mock('../middleware/apiAuth', () => ({
  authenticateApiKey: (req, res, next) => next(),
  requireApiScope: () => (req, res, next) => next(),
  isApiKeyRequest: () => false,
}));
jest.mock('../utils/socket', () => ({
  emitTicketCreated: jest.fn(),
  emitTicketUpdated: jest.fn(),
  emitTicketAssigned: jest.fn(),
}));
jest.mock('../services/emailSender', () => ({
  notifyMajorIncidentResolved: jest.fn(async () => {}),
  sendTicketStatusNotification: jest.fn(async () => {}),
  sendResolvedNotificationEmail: jest.fn(async () => {}),
  sendTicketCreationNotification: jest.fn(async () => {}),
  sendAcknowledgement: jest.fn(async () => {}),
  sendAssignmentNotificationEmail: jest.fn(async () => {}),
  sendEmail: jest.fn(async () => {}),
}));
jest.mock('../services/auditLogService', () => ({ auditLog: jest.fn(async () => {}) }));
jest.mock('../services/ticketEvent', () => ({ logEvent: jest.fn(async () => {}) }));
jest.mock('../services/ticketMergeService', () => ({ mergeTickets: jest.fn() }));
jest.mock('../services/slaService', () => ({
  applySla: jest.fn(async () => {}),
  recordFirstResponse: jest.fn(async () => {}),
}));

const express = require('express');
const prisma = require('../prismaClient');
const router = require('./ticket.routes');

let server;
let base;

function makeTicket(overrides = {}) {
  return {
    id: 1,
    title: 'ECRAN NOIR',
    content: '<p>Bonjour   &amp; <b>panne</b>  imprimante</p>',
    status: 'PENDING',
    priority: 'P2',
    category: 'Système',
    deletedAt: null,
    approvalStatus: 'NOT_REQUIRED',
    sourceEmail: 'client@prosuma.ci',
    updatedAt: new Date('2026-12-23T10:00:00.000Z'),
    createdAt: new Date('2026-12-20T10:00:00.000Z'),
    ...overrides,
  };
}

beforeAll((done) => {
  const app = express();
  app.use(express.json());
  app.use('/tickets', router);
  server = app.listen(0, () => {
    base = `http://127.0.0.1:${server.address().port}`;
    done();
  });
});

afterAll((done) => {
  if (server.closeAllConnections) server.closeAllConnections();
  server.close(done);
});

beforeEach(() => {
  jest.clearAllMocks();
  prisma.ticket.findMany.mockResolvedValue([]);
  prisma.ticket.count.mockResolvedValue(0);
  prisma.ticket.groupBy.mockResolvedValue([]);
  prisma.$queryRaw.mockResolvedValue([]);
});

const getJson = async (path) => {
  const res = await fetch(`${base}${path}`);
  return { status: res.status, body: await res.json() };
};

describe('GET /tickets — liste JSON enrichie', () => {
  it('expose catégorie racine/sous-catégorie + IDs, statuts et métadonnées', async () => {
    const tickets = [makeTicket({ id: 2 }), makeTicket({ id: 1 })];
    prisma.ticket.findMany.mockImplementation(async ({ take }) => tickets.slice(0, take));
    prisma.ticket.count.mockResolvedValue(2);
    prisma.ticket.groupBy.mockResolvedValue([
      { status: 'PENDING', priority: 'P2', _count: 2 },
    ]);

    const { status, body } = await getJson('/tickets?limit=2');

    expect(status).toBe(200);
    expect(body.total).toBe(2);
    expect(body.statusCodes).toContain('PENDING');
    expect(body.statuses).toContainEqual({ code: 'PENDING', label: 'En attente' });
    expect(body.statusGroups.PENDING_GROUP).toEqual(['PENDING', 'WAITING_FOR_USER']);
    expect(body.items[0]).toMatchObject({
      categoryRoot: 'Matériel',
      categorySub: 'Système',
      categoryRootId: 1,
      categorySubId: 2,
      categoryId: 2,
    });
    expect(body.items[0].categoryPath).toEqual([
      { id: 1, name: 'Matériel' },
      { id: 2, name: 'Système' },
    ]);
    // Tri stable : secondaire par id.
    expect(prisma.ticket.findMany.mock.calls[0][0].orderBy).toEqual([{ createdAt: 'desc' }, { id: 'desc' }]);
  });

  it('attache shortDescription, description et lastMail via columns=/fields=', async () => {
    const ticket = makeTicket({ id: 4 });
    prisma.ticket.findMany.mockResolvedValue([ticket]);
    prisma.ticket.count.mockResolvedValue(1);
    prisma.$queryRaw.mockResolvedValue([{
      id: 99,
      ticketId: 4,
      direction: 'INBOUND',
      sender: 'client@prosuma.ci',
      subject: 'Panne imprimante',
      body: 'Le papier est coincé',
      timestamp: new Date('2026-12-23T09:00:00.000Z'),
    }]);

    const { status, body } = await getJson('/tickets?columns=shortDescription,lastMail&fields=description');

    expect(status).toBe(200);
    expect(body.items[0].shortDescription).toBe('Bonjour & panne imprimante');
    expect(body.items[0].description).toBe('Bonjour & panne imprimante');
    expect(typeof body.items[0].lastMail).toBe('string');
    expect(body.items[0].lastMail).toContain('Panne imprimante');
    expect(body.items[0].recentMessages).toHaveLength(1);
    expect(body.items[0].recentMessages[0].body).toBe('Le papier est coincé');
  });

  it('pagine par curseur after et renvoie nextCursor quand il reste des éléments', async () => {
    const tick = (id, iso) => makeTicket({ id, updatedAt: new Date(iso) });
    prisma.ticket.findMany.mockResolvedValue([
      tick(12, '2026-12-23T10:00:02Z'),
      tick(11, '2026-12-23T10:00:01Z'),
      tick(10, '2026-12-23T10:00:00Z'),
    ]);
    prisma.ticket.count.mockResolvedValue(3);

    const { status, body } = await getJson('/tickets?sortBy=updatedAt&limit=2');

    expect(status).toBe(200);
    expect(body.items.map((t) => t.id)).toEqual([12, 11]);
    expect(body.hasMore).toBe(true);
    expect(body.nextCursor).toBe('2026-12-23T10:00:01.000Z,11');
    expect(prisma.ticket.findMany.mock.calls[0][0].orderBy).toEqual([
      { updatedAt: 'desc' }, { id: 'desc' },
    ]);

    prisma.ticket.findMany.mockClear();
    const next = await getJson(`/tickets?sortBy=updatedAt&limit=2&after=${encodeURIComponent(body.nextCursor)}`);
    expect(next.status).toBe(200);
    expect(prisma.ticket.findMany.mock.calls[0][0].skip).toBe(0);
    expect(prisma.ticket.findMany.mock.calls[0][0].where.AND).toEqual(expect.arrayContaining([
      {
        OR: [
          { updatedAt: { lt: new Date('2026-12-23T10:00:01.000Z') } },
          { updatedAt: new Date('2026-12-23T10:00:01.000Z'), id: { lt: 11 } },
        ],
      },
    ]));
  });

  it('rejette un curseur after invalide en 400', async () => {
    const { status, body } = await getJson('/tickets?sortBy=updatedAt&after=invalide');
    expect(status).toBe(400);
    expect(body.error).toMatch(/Curseur/);
  });

  it('transmet updatedFrom et includeDeleted au where Prisma', async () => {
    prisma.ticket.findMany.mockResolvedValue([]);
    const { status } = await getJson('/tickets?updatedFrom=2026-12-23T10:00:00Z&includeDeleted=true');
    expect(status).toBe(200);
    const where = prisma.ticket.findMany.mock.calls[0][0].where;
    expect(where.AND).toEqual(expect.arrayContaining([
      { updatedAt: { gte: new Date('2026-12-23T10:00:00.000Z') } },
    ]));
    expect(where.AND.some((c) => Object.prototype.hasOwnProperty.call(c, 'deletedAt'))).toBe(false);
  });
});
