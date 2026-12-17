// PATCH /api/system-settings/approval-copy — adresse en copie des échanges de
// validation hiérarchique. Réservé à la permission « tickets.assign » (onglet
// Types de demande), et non plus à « automation.manage ».
jest.mock('../prismaClient', () => ({
  systemSettings: { findUnique: jest.fn(), create: jest.fn(), update: jest.fn() },
  permissionGroup: { findMany: jest.fn() },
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
const cacheStore = require('../services/cacheStore');
const { auditLog } = require('../services/auditLogService');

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

// Exécute toutes les couches de la route (permission, validators, handler).
async function invoke(req) {
  const route = findRoute('patch', '/approval-copy');
  expect(route).toBeTruthy();
  const res = makeRes();
  req.method = 'PATCH';
  req.body = req.body || {};
  const layers = route.route.stack;
  let index = 0;
  const next = async (err) => {
    if (err) throw err;
    const layer = layers[index++];
    if (!layer) return;
    const result = layer.handle(req, res, next);
    if (layer.handle.length < 3) {
      res.finished = true;
      return result;
    }
    await result;
  };
  await next();
  return res;
}

const HOTLINE = { sub: 5, id: 5, role: 'HOTLINE', email: 'hotline@x.ci' };

beforeEach(() => {
  jest.clearAllMocks();
  prisma.systemSettings.findUnique.mockResolvedValue({ id: 1, approvalCopyEmail: null });
  prisma.systemSettings.update.mockImplementation(async ({ data }) => ({ id: 1, ...data }));
  prisma.permissionGroup.findMany.mockResolvedValue([{ permissions: ['tickets.assign'] }]);
});

describe('PATCH /system-settings/approval-copy', () => {
  it('refuse un utilisateur sans la permission tickets.assign', async () => {
    prisma.permissionGroup.findMany.mockResolvedValue([{ permissions: ['tickets.view'] }]);
    const res = await invoke({ user: HOTLINE, body: { approvalCopyEmail: 'suivi@x.ci' } });
    expect(res.statusCode).toBe(403);
    expect(prisma.systemSettings.update).not.toHaveBeenCalled();
  });

  it('accepte un HOTLINE porteur de tickets.assign (sans automation.manage)', async () => {
    const res = await invoke({ user: HOTLINE, body: { approvalCopyEmail: ' Suivi@X.ci ' } });
    expect(res.statusCode).toBe(200);
    expect(prisma.systemSettings.update).toHaveBeenCalledWith({
      where: { id: 1 },
      data: { approvalCopyEmail: 'suivi@x.ci' },
    });
    expect(res.body.approvalCopyEmail).toBe('suivi@x.ci');
    expect(cacheStore.clear).toHaveBeenCalled();
    expect(auditLog).toHaveBeenCalledWith(
      'SYSTEM_SETTINGS_UPDATED',
      expect.objectContaining({ metadata: expect.objectContaining({ values: { approvalCopyEmail: 'suivi@x.ci' } }) }),
    );
  });

  it('rejette une adresse invalide sans toucher au réglage', async () => {
    const res = await invoke({ user: HOTLINE, body: { approvalCopyEmail: 'pas-un-email' } });
    expect(res.statusCode).toBe(400);
    expect(prisma.systemSettings.update).not.toHaveBeenCalled();
  });

  it('permet de retirer l’adresse (null)', async () => {
    const res = await invoke({ user: HOTLINE, body: { approvalCopyEmail: null } });
    expect(res.statusCode).toBe(200);
    expect(prisma.systemSettings.update).toHaveBeenCalledWith({
      where: { id: 1 },
      data: { approvalCopyEmail: null },
    });
    expect(res.body.approvalCopyEmail).toBeNull();
  });
});
