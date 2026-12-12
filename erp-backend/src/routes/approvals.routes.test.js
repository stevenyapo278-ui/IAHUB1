// GET/POST /api/approvals/:token — décider de la validation hiérarchique depuis
// le lien envoyé au supérieur. Le lien ne suffit plus : le routeur exige une
// session et l'adresse connectée doit être le supérieur destinataire (ou une copie).
// Prisma et le service de décision sont mockés : on teste la résolution du token,
// les gardes (403/404/409) et le passage de décision.

jest.mock('../prismaClient', () => ({
  ticketApproval: { findUnique: jest.fn(), findMany: jest.fn() },
}));
jest.mock('../services/hierarchicalApproval', () => ({
  decideApproval: jest.fn(),
}));

const router = require('./approvals.routes');
const prisma = require('../prismaClient');
const { decideApproval } = require('../services/hierarchicalApproval');

function findRoute(method, path) {
  return router.stack.find((l) => l.route && l.route.path === path && l.route.methods[method]);
}

function makeRes() {
  return {
    statusCode: 200,
    body: undefined,
    headers: {},
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; },
  };
}

const REVIEWER = { id: 9, email: 'boss@x.ci', role: 'ADMIN' };

const call = async (method, path, req) => {
  const route = findRoute(method, path);
  expect(route).toBeTruthy();
  const res = makeRes();
  req.method = method.toUpperCase();
  req.user = req.user || REVIEWER;
  await route.route.stack[0].handle(req, res);
  return res;
};

const PENDING_RECORD = {
  id: 1, token: 'tok-abc', ticketId: 42, formId: 4,
  managerEmail: 'boss@x.ci', cc: ['a@x.ci'], status: 'PENDING',
  decidedAt: null, decisionComment: null,
  ticket: {
    id: 42, title: 'DEMANDE CYRUS', content: '<p>Contenu</p>', status: 'NEW',
    priority: 'P3', approvalStatus: 'PENDING', createdAt: new Date('2026-10-06'),
    requester: { fullName: 'Aimee Toho' },
  },
};

beforeEach(() => {
  jest.clearAllMocks();
  prisma.ticketApproval.findUnique.mockResolvedValue(PENDING_RECORD);
});

describe('protection routeur', () => {
  it('applique authenticate à toutes les routes (session obligatoire)', () => {
    const layers = router.stack.filter((l) => !l.route);
    expect(layers).toHaveLength(1);
    expect(typeof layers[0].handle).toBe('function');
  });
});

describe('GET /pending — espace de validation du supérieur', () => {
  it('liste les demandes en attente dont l’utilisateur est le destinataire', async () => {
    prisma.ticketApproval.findMany.mockResolvedValue([
      {
        id: 1, token: 'tok-abc', managerEmail: 'boss@x.ci', cc: ['a@x.ci'], status: 'PENDING',
        createdAt: new Date('2026-10-06'),
        ticket: {
          id: 42, title: 'DEMANDE CYRUS', status: 'NEW', priority: 'P2',
          approvalStatus: 'PENDING', createdAt: new Date('2026-10-06'), deletedAt: null,
          requester: { fullName: 'Aimee Toho' },
        },
      },
    ]);
    const res = await call('get', '/pending', {});
    expect(res.statusCode).toBe(200);
    expect(prisma.ticketApproval.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { managerEmail: { equals: 'boss@x.ci', mode: 'insensitive' }, status: 'PENDING' },
    }));
    expect(res.body.count).toBe(1);
    expect(res.body.pending[0]).toMatchObject({
      token: 'tok-abc', status: 'PENDING',
      ticket: { id: 42, title: 'DEMANDE CYRUS', priority: 'P2', requesterName: 'Aimee Toho' },
    });
  });

  it('ignore les tickets supprimés', async () => {
    prisma.ticketApproval.findMany.mockResolvedValue([
      {
        id: 2, token: 'tok-del', managerEmail: 'boss@x.ci', cc: [], status: 'PENDING',
        createdAt: new Date(), ticket: { id: 43, title: 'X', deletedAt: new Date() },
      },
    ]);
    const res = await call('get', '/pending', {});
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ count: 0, pending: [] });
  });

  it('aucune demande → liste vide', async () => {
    prisma.ticketApproval.findMany.mockResolvedValue([]);
    const res = await call('get', '/pending', {});
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ count: 0, pending: [] });
  });
});

describe('GET /:token', () => {
  it('récapitulatif de la demande pour le supérieur connecté', async () => {
    const res = await call('get', '/:token', { params: { token: 'tok-abc' } });
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({
      token: 'tok-abc', status: 'PENDING', managerEmail: 'boss@x.ci',
      connectedAs: 'boss@x.ci', decisionComment: null,
    });
    expect(res.body.ticket).toMatchObject({
      id: 42, title: 'DEMANDE CYRUS', approvalStatus: 'PENDING', requesterName: 'Aimee Toho',
    });
    expect(res.body.cc).toEqual(['a@x.ci']);
  });

  it('une personne en copie ne peut pas consulter ni décider', async () => {
    const getRes = await call('get', '/:token', { params: { token: 'tok-abc' }, user: { email: 'a@x.ci' } });
    expect(getRes.statusCode).toBe(403);
    const postRes = await call('post', '/:token/approve', {
      params: { token: 'tok-abc' }, body: {}, user: { email: 'a@x.ci' },
    });
    expect(postRes.statusCode).toBe(403);
    expect(decideApproval).not.toHaveBeenCalled();
  });

  it('utilisateur connecté non destinataire → 403', async () => {
    const res = await call('get', '/:token', { params: { token: 'tok-abc' }, user: { email: 'tiers@x.ci' } });
    expect(res.statusCode).toBe(403);
    expect(res.body.error).toContain('réservé');
  });

  it('token inconnu → 404', async () => {
    prisma.ticketApproval.findUnique.mockResolvedValue(null);
    const res = await call('get', '/:token', { params: { token: 'inconnu' } });
    expect(res.statusCode).toBe(404);
    expect(res.body.error).toContain('introuvable');
  });
});

describe('POST /:token/approve', () => {
  it('décision transmise au service (ticket APPROVED)', async () => {
    decideApproval.mockResolvedValue({ id: 42, approvalStatus: 'APPROVED' });
    const res = await call('post', '/:token/approve', {
      params: { token: 'tok-abc' }, body: { comment: 'OK' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ status: 'APPROVED', ticketId: 42 });
    expect(decideApproval).toHaveBeenCalledWith({
      record: PENDING_RECORD, decision: 'APPROVED', comment: 'OK', actorEmail: 'boss@x.ci',
    });
  });

  it('utilisateur connecté non destinataire → 403, aucune décision', async () => {
    const res = await call('post', '/:token/approve', {
      params: { token: 'tok-abc' }, body: {}, user: { email: 'tiers@x.ci' },
    });
    expect(res.statusCode).toBe(403);
    expect(decideApproval).not.toHaveBeenCalled();
  });

  it('déjà décidé → 409 avec la décision existante', async () => {
    prisma.ticketApproval.findUnique.mockResolvedValue({
      ...PENDING_RECORD, status: 'REJECTED', decidedAt: new Date('2026-10-06'), decisionComment: 'Non',
    });
    const res = await call('post', '/:token/approve', { params: { token: 'tok-abc' }, body: {} });
    expect(res.statusCode).toBe(409);
    expect(res.body).toMatchObject({ status: 'REJECTED' });
    expect(decideApproval).not.toHaveBeenCalled();
  });

  it('refus sans commentaire → 400 propagé par le service', async () => {
    const err = new Error('Une raison de refus est obligatoire.');
    err.status = 400;
    decideApproval.mockRejectedValue(err);
    const res = await call('post', '/:token/reject', { params: { token: 'tok-abc' }, body: {} });
    expect(res.statusCode).toBe(400);
    expect(res.body.error).toContain('raison de refus');
  });

  it('décision concurrente (service 409) → 409 renvoyé au client', async () => {
    const err = new Error('Cette demande a déjà fait l\'objet d\'une décision.');
    err.status = 409;
    decideApproval.mockRejectedValue(err);
    const res = await call('post', '/:token/approve', { params: { token: 'tok-abc' }, body: {} });
    expect(res.statusCode).toBe(409);
    expect(res.body.error).toContain('déjà');
  });

  it('token inconnu → 404, aucune décision', async () => {
    prisma.ticketApproval.findUnique.mockResolvedValue(null);
    const res = await call('post', '/:token/approve', { params: { token: 'x' }, body: {} });
    expect(res.statusCode).toBe(404);
    expect(decideApproval).not.toHaveBeenCalled();
  });
});

describe('POST /:token/reject', () => {
  it('refus validé → transmis REJECTED', async () => {
    decideApproval.mockResolvedValue({ id: 42, approvalStatus: 'REJECTED', status: 'CLOSED' });
    const res = await call('post', '/:token/reject', {
      params: { token: 'tok-abc' }, body: { comment: 'Hors périmètre' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ status: 'REJECTED', ticketId: 42, ticketStatus: 'CLOSED' });
    expect(decideApproval).toHaveBeenCalledWith(expect.objectContaining({
      decision: 'REJECTED', comment: 'Hors périmètre',
    }));
  });
});
