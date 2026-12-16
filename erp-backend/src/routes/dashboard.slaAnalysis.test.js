// Historique des analyses SLA d'équipe : lancement, liste, consultation et suppression.
// Le service d'analyse (requêtes tickets + appel IA) est mocké : on vérifie ici les gardes
// (rôles, bornage de la période), la persistance de l'auteur et la portée des techniciens.
jest.mock('../prismaClient', () => ({
  user: { findUnique: jest.fn() },
  slaAnalysis: {
    findMany: jest.fn(),
    count: jest.fn(),
    findUnique: jest.fn(),
    delete: jest.fn(),
  },
}));
jest.mock('../services/technicianSlaAnalysis', () => ({
  analyzeTeamSla: jest.fn(),
}));

const router = require('./dashboard.routes');
const prisma = require('../prismaClient');
const { analyzeTeamSla } = require('../services/technicianSlaAnalysis');

function findRoute(method, path) {
  return router.stack.find((l) => l.route && l.route.path === path && l.route.methods[method]);
}

function makeRes() {
  return {
    statusCode: 200,
    body: undefined,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; },
  };
}

const call = async (method, path, req) => {
  const route = findRoute(method, path);
  expect(route).toBeTruthy();
  const res = makeRes();
  req.method = method.toUpperCase();
  req.query = req.query || {};
  req.params = req.params || {};
  req.body = req.body || {};
  await route.route.stack[0].handle(req, res);
  return res;
};

const ADMIN = { sub: 1, id: 1, role: 'ADMIN', email: 'admin@x.ci' };
const TECH = { sub: 7, id: 7, role: 'TECHNICIAN', email: 'tech@x.ci' };

const ANALYSIS = {
  id: 12,
  teamId: 3,
  teamName: 'Support',
  assignedToId: null,
  createdById: 1,
  periodStart: new Date('2026-11-01T00:00:00.000Z'),
  periodEnd: new Date('2026-12-01T23:59:59.999Z'),
  createdAt: new Date('2026-12-16T09:00:00.000Z'),
  metrics: { total: 4, resolved: 3 },
  ai: { available: true, scoreGlobal: 78 },
  tickets: [{ id: 100 }],
  createdBy: { id: 1, fullName: 'Admin' },
};

beforeEach(() => {
  jest.clearAllMocks();
  prisma.slaAnalysis.findMany.mockResolvedValue([]);
  prisma.slaAnalysis.count.mockResolvedValue(0);
});

describe('POST /dashboard/technician-sla-analyses', () => {
  it('exige une période', async () => {
    const res = await call('post', '/technician-sla-analyses', { user: ADMIN });
    expect(res.statusCode).toBe(400);
    expect(analyzeTeamSla).not.toHaveBeenCalled();
  });

  it('refuse une période de plus de 12 mois', async () => {
    const res = await call('post', '/technician-sla-analyses', {
      user: ADMIN,
      body: { startDate: '2024-01-01', endDate: '2026-12-31', teamId: 3 },
    });
    expect(res.statusCode).toBe(400);
    expect(res.body.error).toMatch(/12 mois/);
  });

  it('exige une équipe', async () => {
    const res = await call('post', '/technician-sla-analyses', {
      user: ADMIN,
      body: { startDate: '2026-12-01', endDate: '2026-12-10' },
    });
    expect(res.statusCode).toBe(400);
  });

  it('transmet l’auteur et les dates au service', async () => {
    analyzeTeamSla.mockResolvedValue({ id: 12, team: { id: 3, name: 'Support' }, metrics: { total: 2 }, ai: null });
    const res = await call('post', '/technician-sla-analyses', {
      user: ADMIN,
      body: { startDate: '2026-12-01', endDate: '2026-12-10', teamId: 3, withAi: false },
    });
    expect(res.statusCode).toBe(200);
    expect(analyzeTeamSla).toHaveBeenCalledTimes(1);
    const arg = analyzeTeamSla.mock.calls[0][0];
    expect(arg.teamId).toBe(3);
    expect(arg.createdById).toBe(1);
    expect(arg.withAi).toBe(false);
    expect(arg.since.getHours()).toBe(0);
    expect(arg.until.getHours()).toBe(23);
  });

  it('force un technicien à sa propre équipe et à ses tickets', async () => {
    prisma.user.findUnique.mockResolvedValue({ teamId: 5 });
    analyzeTeamSla.mockResolvedValue({ id: 13, team: { id: 5, name: 'Terrain' }, metrics: { total: 1 }, ai: null });
    const res = await call('post', '/technician-sla-analyses', {
      user: TECH,
      body: { startDate: '2026-12-01', endDate: '2026-12-10', teamId: 99, assignedToId: 42 },
    });
    expect(res.statusCode).toBe(200);
    const arg = analyzeTeamSla.mock.calls[0][0];
    expect(arg.teamId).toBe(5);
    expect(arg.assignedToId).toBe(7);
  });
});

describe('GET /dashboard/technician-sla-analyses', () => {
  it('liste les analyses récentes sans le détail des tickets', async () => {
    prisma.slaAnalysis.findMany.mockResolvedValue([ANALYSIS]);
    prisma.slaAnalysis.count.mockResolvedValue(1);
    const res = await call('get', '/technician-sla-analyses', { user: ADMIN });
    expect(res.statusCode).toBe(200);
    expect(res.body.total).toBe(1);
    expect(res.body.items).toHaveLength(1);
    const select = prisma.slaAnalysis.findMany.mock.calls[0][0].select;
    expect(select.tickets).toBeUndefined();
  });

  it('restreint un technicien à ses propres analyses', async () => {
    const res = await call('get', '/technician-sla-analyses', { user: TECH });
    expect(res.statusCode).toBe(200);
    const where = prisma.slaAnalysis.findMany.mock.calls[0][0].where;
    expect(where.createdById).toBe(7);
  });
});

describe('GET /dashboard/technician-sla-analyses/:id', () => {
  it('renvoie 404 si l’analyse n’existe pas', async () => {
    prisma.slaAnalysis.findUnique.mockResolvedValue(null);
    const res = await call('get', '/technician-sla-analyses/:id', { user: ADMIN, params: { id: '5' } });
    expect(res.statusCode).toBe(404);
  });

  it('refuse l’analyse d’un autre technicien', async () => {
    prisma.slaAnalysis.findUnique.mockResolvedValue({ ...ANALYSIS, createdById: 99 });
    const res = await call('get', '/technician-sla-analyses/:id', { user: TECH, params: { id: '12' } });
    expect(res.statusCode).toBe(403);
  });

  it('restitue la photo figée de l’analyse', async () => {
    prisma.slaAnalysis.findUnique.mockResolvedValue(ANALYSIS);
    const res = await call('get', '/technician-sla-analyses/:id', { user: ADMIN, params: { id: '12' } });
    expect(res.statusCode).toBe(200);
    expect(res.body.team.name).toBe('Support');
    expect(res.body.tickets).toEqual([{ id: 100 }]);
    expect(res.body.period.since).toBe('2026-11-01T00:00:00.000Z');
  });
});

describe('DELETE /dashboard/technician-sla-analyses/:id', () => {
  it('refuse la suppression par un autre technicien', async () => {
    prisma.slaAnalysis.findUnique.mockResolvedValue({ id: 12, createdById: 99 });
    const res = await call('delete', '/technician-sla-analyses/:id', { user: TECH, params: { id: '12' } });
    expect(res.statusCode).toBe(403);
    expect(prisma.slaAnalysis.delete).not.toHaveBeenCalled();
  });

  it('autorise un administrateur', async () => {
    prisma.slaAnalysis.findUnique.mockResolvedValue({ id: 12, createdById: 99 });
    prisma.slaAnalysis.delete.mockResolvedValue({ id: 12 });
    const res = await call('delete', '/technician-sla-analyses/:id', { user: ADMIN, params: { id: '12' } });
    expect(res.statusCode).toBe(200);
    expect(prisma.slaAnalysis.delete).toHaveBeenCalledWith({ where: { id: 12 } });
  });
});
