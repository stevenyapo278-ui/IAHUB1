// Coordonnées GPS des lieux — saisie depuis la vue Lieux, consommées par le
// planificateur de sorties. Vérifie l'enregistrement, la conversion virgule →
// point, les bornes et le refus d'une saisie partielle (une seule coordonnée).
jest.mock('../prismaClient', () => ({
  location: {
    findFirst: jest.fn(),
    findUnique: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
    findMany: jest.fn(),
  },
  ticket: { groupBy: jest.fn(), findMany: jest.fn(), count: jest.fn(), updateMany: jest.fn() },
  requesterLocation: { findMany: jest.fn(), create: jest.fn(), delete: jest.fn(), upsert: jest.fn() },
}));
jest.mock('../middleware/auth', () => ({
  authenticate: (req, res, next) => {
    req.user = { sub: 1, id: 1, email: 'admin@prosuma.ci', role: 'ADMIN' };
    next();
  },
}));
jest.mock('../middleware/permissions', () => ({
  requirePermission: () => (req, res, next) => next(),
}));
jest.mock('../services/auditLogService', () => ({ auditLog: jest.fn(async () => {}) }));

const express = require('express');
const prisma = require('../prismaClient');
const router = require('./location.routes');

let server;
let base;

beforeAll((done) => {
  const app = express();
  app.use(express.json());
  app.use('/locations', router);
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
  prisma.location.findFirst.mockResolvedValue(null);
});

const send = async (method, path, body) => {
  const res = await fetch(`${base}/locations${path}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: res.status === 204 ? null : await res.json() };
};

describe('Coordonnées GPS des lieux', () => {
  it('enregistre latitude et longitude à la création (virgule décimale acceptée)', async () => {
    prisma.location.create.mockImplementation(async ({ data }) => ({ id: 7, ...data }));

    const res = await send('POST', '/', {
      name: 'Siège Abidjan',
      town: 'Abidjan',
      latitude: '5,359951',
      longitude: '-4.008256',
    });

    expect(res.status).toBe(201);
    const { data } = prisma.location.create.mock.calls[0][0];
    expect(data.latitude).toBeCloseTo(5.359951);
    expect(data.longitude).toBeCloseTo(-4.008256);
  });

  it('refuse des coordonnées hors bornes', async () => {
    const res = await send('POST', '/', { name: 'Ailleurs', latitude: 120, longitude: 0 });
    expect(res.status).toBe(400);
    expect(prisma.location.create).not.toHaveBeenCalled();
  });

  it('refuse une saisie partielle (latitude seule)', async () => {
    const res = await send('POST', '/', { name: 'Partiel', latitude: 5.36 });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/ensemble/i);
  });

  it('met à jour les coordonnées et accepte l’effacement', async () => {
    prisma.location.findUnique.mockResolvedValue({ id: 3, name: 'Agence' });
    prisma.location.update.mockImplementation(async ({ data }) => ({ id: 3, name: 'Agence', ...data }));

    const set = await send('PATCH', '/3', { latitude: 6.8, longitude: -5.2 });
    expect(set.status).toBe(200);
    expect(prisma.location.update.mock.calls[0][0].data).toMatchObject({ latitude: 6.8, longitude: -5.2 });

    const cleared = await send('PATCH', '/3', { latitude: '', longitude: '' });
    expect(cleared.status).toBe(200);
    expect(prisma.location.update.mock.calls[1][0].data).toMatchObject({ latitude: null, longitude: null });

    const partial = await send('PATCH', '/3', { latitude: 6.8, longitude: '' });
    expect(partial.status).toBe(400);
  });
});
