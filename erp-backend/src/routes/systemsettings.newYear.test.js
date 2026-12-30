// PATCH /api/system-settings/new-year — réglage global du décor de Nouvel An.
// Strictement réservé au SUPERADMIN ; journalisé via auditLog(action, options).
jest.mock('../prismaClient', () => ({
  systemSettings: { upsert: jest.fn(), findUnique: jest.fn(), create: jest.fn(), update: jest.fn() },
  permissionGroup: { findMany: jest.fn(), findUnique: jest.fn() },
}));
jest.mock('../services/auditLogService', () => ({ auditLog: jest.fn(async () => {}) }));
jest.mock('../services/cacheStore', () => ({ clear: jest.fn() }));
jest.mock('../services/systemSettings', () => ({
  getSystemSettings: jest.fn(async () => ({})),
  resolveBackendUrl: jest.fn(() => 'http://x'),
  resolveFrontendUrl: jest.fn(() => 'http://x'),
}));
jest.mock('../services/dailySummary', () => ({ sendDailySummary: jest.fn() }));
jest.mock('../services/solvedAutoCloseScheduler', () => ({ runSolvedAutoCloseScheduler: jest.fn() }));
jest.mock('./voiceLive.routes', () => ({ closeAllVoiceSessions: jest.fn() }));
jest.mock('../services/toolPolicy', () => ({ invalidatePolicyCache: jest.fn() }));

const router = require('./systemsettings.routes');
const prisma = require('../prismaClient');
const { auditLog } = require('../services/auditLogService');

function findRoute(method, path) {
  return router.stack.find((l) => l.route
    && l.route.methods[method]
    && (Array.isArray(l.route.path) ? l.route.path.includes(path) : l.route.path === path));
}

function makeRes() {
  return {
    statusCode: 200,
    body: undefined,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; this.responded = true; return this; },
  };
}

async function invoke(req) {
  const route = findRoute('patch', '/new-year');
  expect(route).toBeTruthy();
  const res = makeRes();
  req.method = 'PATCH';
  req.body = req.body || {};
  const layers = route.route.stack;
  for (let i = 0; i < layers.length; i += 1) {
    const layer = layers[i];
    const isLast = i === layers.length - 1;
    if (isLast) {
      await layer.handle(req, res, () => {});
      break;
    }
    await new Promise((resolve, reject) => {
      let settled = false;
      const done = (err) => {
        if (settled) return;
        settled = true;
        if (err) reject(err);
        else resolve();
      };
      const p = layer.handle(req, res, done);
      // Un middleware synchronique qui répond sans appeler next() (ex. 403
      // requireSuperAdmin) laisse la promesse en attente : on la résout dès
      // que la réponse a été émise.
      if (res.responded) {
        done();
      } else if (p && typeof p.then === 'function') {
        p.then(() => done(), (err) => done(err));
      }
    });
    if (res.responded) break;
  }
  return res;
}

const SUPERADMIN = { sub: 1, id: 1, role: 'SUPERADMIN', email: 'super@x.ci' };
const ADMIN = { sub: 2, id: 2, role: 'ADMIN', email: 'admin@x.ci' };

beforeEach(() => {
  jest.clearAllMocks();
  prisma.systemSettings.upsert.mockImplementation(async ({ update, create }) => ({
    id: 1,
    ...(update || create),
  }));
});

describe('PATCH /system-settings/new-year', () => {
  it('enregistre le mode global pour un SUPERADMIN et journalise correctement', async () => {
    const res = await invoke({ user: SUPERADMIN, body: { newYearGlobalMode: 'on' } });
    expect(res.statusCode).toBe(200);
    expect(res.body.newYearGlobalMode).toBe('on');
    expect(res.body.newYearForceEnabled).toBe(true);
    expect(prisma.systemSettings.upsert).toHaveBeenCalledWith({
      where: { id: 1 },
      update: { newYearGlobalMode: 'on' },
      create: { id: 1, newYearGlobalMode: 'on' },
    });
    expect(auditLog).toHaveBeenCalledWith(
      'NEW_YEAR_GLOBAL_MODE_UPDATED',
      expect.objectContaining({
        actor: SUPERADMIN,
        targetType: 'SystemSettings',
        metadata: { newYearGlobalMode: 'on' },
      })
    );
  });

  it('refuse un ADMIN', async () => {
    const res = await invoke({ user: ADMIN, body: { newYearGlobalMode: 'on' } });
    expect(res.statusCode).toBe(403);
    expect(prisma.systemSettings.upsert).not.toHaveBeenCalled();
  });

  it('refuse un mode inconnu', async () => {
    const res = await invoke({ user: SUPERADMIN, body: { newYearGlobalMode: 'maybe' } });
    expect(res.statusCode).toBe(400);
    expect(prisma.systemSettings.upsert).not.toHaveBeenCalled();
  });
});
