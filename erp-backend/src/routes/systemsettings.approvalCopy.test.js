// PATCH /api/system-settings/approval-copy — liste d'adresses en copie des
// échanges de validation hiérarchique. Réservé à la permission « tickets.assign »
// (onglet Types de demande), et non plus à « automation.manage ».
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
    json(payload) { this.body = payload; this.responded = true; return this; },
  };
}

// Exécute les couches de la route (permission, validators, handler) dans l'ordre,
// en attendant chaque middleware (requirePermission est async).
async function invoke(req) {
  const route = findRoute('patch', '/approval-copy');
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
      if (p && typeof p.then === 'function') {
        p.then(() => done(), (err) => done(err));
      }
    });
    if (res.responded) break;
  }
  return res;
}

const HOTLINE = { sub: 5, id: 5, role: 'HOTLINE', email: 'hotline@x.ci' };

beforeEach(() => {
  jest.clearAllMocks();
  prisma.systemSettings.findUnique.mockResolvedValue({ id: 1, approvalCopyEmails: [] });
  prisma.systemSettings.update.mockImplementation(async ({ data }) => ({ id: 1, ...data }));
  prisma.permissionGroup.findMany.mockResolvedValue([{ permissions: ['tickets.assign'] }]);
});

describe('PATCH /system-settings/approval-copy', () => {
  it('refuse un utilisateur sans la permission tickets.assign', async () => {
    prisma.permissionGroup.findMany.mockResolvedValue([{ permissions: ['tickets.view'] }]);
    const res = await invoke({ user: HOTLINE, body: { approvalCopyEmails: ['suivi@x.ci'] } });
    expect(res.statusCode).toBe(403);
    expect(prisma.systemSettings.update).not.toHaveBeenCalled();
  });

  it('enregistre plusieurs adresses (normalisées, dédoublonnées)', async () => {
    const res = await invoke({
      user: HOTLINE,
      body: { approvalCopyEmails: ['Suivi@X.ci', ' boite@x.ci ', 'suivi@x.ci', ''] },
    });
    expect(res.statusCode).toBe(200);
    expect(prisma.systemSettings.update).toHaveBeenCalledWith({
      where: { id: 1 },
      data: { approvalCopyEmails: ['suivi@x.ci', 'boite@x.ci'] },
    });
    expect(res.body.approvalCopyEmails).toEqual(['suivi@x.ci', 'boite@x.ci']);
    expect(cacheStore.clear).toHaveBeenCalled();
    expect(auditLog).toHaveBeenCalledWith(
      'SYSTEM_SETTINGS_UPDATED',
      expect.objectContaining({
        metadata: expect.objectContaining({ values: { approvalCopyEmails: ['suivi@x.ci', 'boite@x.ci'] } }),
      }),
    );
  });

  it('rejette une liste contenant une adresse invalide', async () => {
    const res = await invoke({
      user: HOTLINE,
      body: { approvalCopyEmails: ['ok@x.ci', 'pas-un-email'] },
    });
    expect(res.statusCode).toBe(400);
    expect(res.body.error).toContain('pas-un-email');
    expect(prisma.systemSettings.update).not.toHaveBeenCalled();
  });

  it('refuse plus de 20 adresses', async () => {
    const many = Array.from({ length: 21 }, (_, i) => `user${i}@x.ci`);
    const res = await invoke({ user: HOTLINE, body: { approvalCopyEmails: many } });
    expect(res.statusCode).toBe(400);
    expect(prisma.systemSettings.update).not.toHaveBeenCalled();
  });

  it('permet de vider la liste', async () => {
    const res = await invoke({ user: HOTLINE, body: { approvalCopyEmails: [] } });
    expect(res.statusCode).toBe(200);
    expect(prisma.systemSettings.update).toHaveBeenCalledWith({
      where: { id: 1 },
      data: { approvalCopyEmails: [] },
    });
    expect(res.body.approvalCopyEmails).toEqual([]);
  });

  it('accepte encore l’ancien champ scalaire approvalCopyEmail', async () => {
    const res = await invoke({ user: HOTLINE, body: { approvalCopyEmail: ' Ancien@X.ci ' } });
    expect(res.statusCode).toBe(200);
    expect(prisma.systemSettings.update).toHaveBeenCalledWith({
      where: { id: 1 },
      data: { approvalCopyEmails: ['ancien@x.ci'] },
    });
  });
});
