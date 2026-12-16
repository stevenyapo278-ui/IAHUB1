// Planification des sorties — API /routes.
//   1. POST /optimize ordonne les arrêts et renvoie les totaux calculés serveur ;
//   2. POST /optimize refuse les tickets dont le lieu n'a pas de GPS ;
//   3. POST / crée la sortie avec les arrêts dénormalisés (coordonnées figées) ;
//   4. GET /drivers ne renvoie que les utilisateurs actifs des rôles terrain.
// Même montage HTTP réel que location.detail.test.js (Prisma mocké).
jest.mock('../prismaClient', () => ({
  ticket: { findMany: jest.fn() },
  location: { findMany: jest.fn() },
  user: { findMany: jest.fn(), findUnique: jest.fn() },
  systemSettings: { findUnique: jest.fn() },
  routePlan: { create: jest.fn(), findMany: jest.fn(), findUnique: jest.fn(), update: jest.fn() },
  routeStop: { deleteMany: jest.fn(), createMany: jest.fn(), update: jest.fn() },
  $transaction: jest.fn(),
}));
const mockComputeRoadRoute = jest.fn();
jest.mock('../services/routingService', () => ({
  resolveRouting: jest.fn(() => ({ provider: 'osrm', apiKey: '', baseUrl: 'http://osrm.test', traffic: false })),
  computeRoadRoute: (...args) => mockComputeRoadRoute(...args),
}));
jest.mock('../middleware/auth', () => ({
  authenticate: (req, res, next) => {
    req.user = { sub: 1, id: 1, email: 'admin@prosuma.ci', role: 'ADMIN' };
    next();
  },
}));
jest.mock('../middleware/permissions', () => ({
  hasPermission: async () => true,
  requirePermission: () => (req, res, next) => next(),
}));
jest.mock('../services/auditLogService', () => ({ auditLog: jest.fn(async () => {}) }));

const express = require('express');
const prisma = require('../prismaClient');
const router = require('./route.routes');

let server;
let base;

beforeAll((done) => {
  const app = express();
  app.use(express.json());
  app.use('/routes', router);
  server = app.listen(0, () => {
    base = `http://127.0.0.1:${server.address().port}`;
    done();
  });
});

afterAll((done) => {
  if (server.closeAllConnections) server.closeAllConnections();
  server.close(done);
});

const LOCATIONS = [
  { id: 10, name: 'Siège', completename: 'Siège', address: 'Plateau', latitude: 5.36, longitude: -4.0 },
  { id: 11, name: 'Agence A', completename: 'Agence A', address: 'Cocody', latitude: 5.36, longitude: -3.99 },
  { id: 12, name: 'Agence B', completename: 'Agence B', address: 'Bingerville', latitude: 5.36, longitude: -3.9 },
];

function ticket(id, locationId, locationName) {
  return {
    id,
    title: `Ticket ${id}`,
    status: 'OPEN',
    priority: 'P3',
    locationId,
    locationName,
    requester: { id: 5, fullName: 'Demandeur' },
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  prisma.ticket.findMany.mockResolvedValue([ticket(1, 10, 'Siège'), ticket(2, 11, 'Agence A'), ticket(3, 12, 'Agence B')]);
  prisma.location.findMany.mockResolvedValue(LOCATIONS);
  prisma.systemSettings.findUnique.mockResolvedValue(null);
  // Par défaut : pas d'itinéraire routier réel → repli Haversine.
  mockComputeRoadRoute.mockResolvedValue(null);
});

const post = async (path, body) => {
  const res = await fetch(`${base}/routes${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
};

const get = async (path) => {
  const res = await fetch(`${base}/routes${path}`);
  return { status: res.status, body: await res.json() };
};

describe('POST /routes/optimize', () => {
  it('ordonne les arrêts depuis le point de départ et calcule les totaux', async () => {
    const res = await post('/optimize', {
      ticketIds: [3, 1, 2],
      start: { latitude: 5.36, longitude: -4.01, label: 'Dépôt' },
      roundTrip: false,
      avgSpeedKmh: 30,
      serviceMinutes: 10,
    });

    expect(res.status).toBe(200);
    expect(res.body.stops.map((stop) => stop.id)).toEqual([1, 2, 3]);
    expect(res.body.stops.map((stop) => stop.position)).toEqual([1, 2, 3]);
    expect(res.body.stops[0].arrivalMin).toBeGreaterThan(0);
    expect(res.body.legs).toHaveLength(3);
    expect(res.body.totals.distanceKm).toBeGreaterThan(0);
    expect(res.body.totals.serviceDurationMin).toBe(30);
    expect(res.body.totals.totalDurationMin)
      .toBe(res.body.totals.driveDurationMin + res.body.totals.serviceDurationMin);
    // Les temps d'arrivée sont croissants : on ne revient jamais en arrière.
    expect(res.body.stops[2].arrivalMin).toBeGreaterThan(res.body.stops[0].arrivalMin);
  });

  it('refuse les lieux sans coordonnées GPS', async () => {
    prisma.ticket.findMany.mockResolvedValue([
      ticket(1, 10, 'Siège'),
      ticket(2, null, 'Lieu inconnu'),
    ]);
    prisma.location.findMany.mockResolvedValue([LOCATIONS[0]]);

    const res = await post('/optimize', { ticketIds: [1, 2] });

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/coordonnées GPS/i);
    expect(res.body.missing.map((item) => item.id)).toEqual([2]);
  });

  it('valide la sélection', async () => {
    const empty = await post('/optimize', { ticketIds: [] });
    expect(empty.status).toBe(400);

    const tooMany = await post('/optimize', { ticketIds: Array.from({ length: 51 }, (_, i) => i + 1) });
    expect(tooMany.status).toBe(400);
  });

  it('utilise l’itinéraire routier réel et son tracé quand le service répond', async () => {
    mockComputeRoadRoute.mockResolvedValue({
      provider: 'tomtom',
      trafficIncluded: true,
      trafficDelayMin: 7,
      totalDistanceKm: 12.5,
      totalDurationMin: 34,
      legs: [
        { distanceKm: 4.1, durationMin: 11, trafficDelayMin: 2 },
        { distanceKm: 4.2, durationMin: 12, trafficDelayMin: 3 },
        { distanceKm: 4.2, durationMin: 11, trafficDelayMin: 2 },
      ],
      geometry: [[5.36, -4.01], [5.36, -4.0], [5.36, -3.99], [5.36, -3.9]],
    });

    const res = await post('/optimize', {
      ticketIds: [3, 1, 2],
      start: { latitude: 5.36, longitude: -4.01, label: 'Dépôt' },
      serviceMinutes: 10,
      departAt: '2026-12-16T08:00:00.000Z',
    });

    expect(res.status).toBe(200);
    expect(res.body.routing).toMatchObject({ provider: 'tomtom', trafficIncluded: true, trafficDelayMin: 7, fallback: false });
    expect(res.body.geometry).toHaveLength(4);
    expect(res.body.totals.distanceKm).toBe(12.5);
    expect(res.body.totals.driveDurationMin).toBe(34);
    expect(res.body.totals.totalDurationMin).toBe(64);
    expect(res.body.legs[0].trafficDelayMin).toBe(2);
  });

  it('prioriteFirst : place les P1 avant les P4', async () => {
    prisma.ticket.findMany.mockResolvedValue([
      { ...ticket(1, 10, 'Siège'), priority: 'P4' },
      { ...ticket(2, 11, 'Agence A'), priority: 'P1' },
      { ...ticket(3, 12, 'Agence B'), priority: 'P4' },
    ]);

    const res = await post('/optimize', {
      ticketIds: [1, 2, 3],
      start: { latitude: 5.36, longitude: -4.01, label: 'Dépôt' },
      priorityFirst: true,
    });

    expect(res.status).toBe(200);
    // Le P1 (ticket 2) est visité en premier, avant les P4.
    expect(res.body.stops[0].id).toBe(2);
  });
});

describe('POST /routes/preview', () => {
  it('conserve l’ordre envoyé par le client', async () => {
    const res = await post('/preview', {
      ticketIds: [3, 1, 2],
      start: { latitude: 5.36, longitude: -4.01, label: 'Dépôt' },
    });
    expect(res.status).toBe(200);
    expect(res.body.stops.map((stop) => stop.id)).toEqual([3, 1, 2]);
  });
});

describe('POST /routes', () => {
  it('enregistre la sortie avec les arrêts dénormalisés', async () => {
    prisma.routePlan.create.mockImplementation(async ({ data }) => ({
      id: 99,
      ...data,
      stops: data.stops.create.map((stop, index) => ({ id: index + 1, routeId: 99, ...stop })),
    }));

    const res = await post('/', {
      title: 'Tournée test',
      scheduledFor: '2026-12-16T08:00:00.000Z',
      start: { latitude: 5.36, longitude: -4.01, label: 'Dépôt' },
      avgSpeedKmh: 30,
      serviceMinutes: 10,
      stops: [{ ticketId: 1 }, { ticketId: 2 }, { ticketId: 3 }],
    });

    expect(res.status).toBe(201);
    expect(res.body.title).toBe('Tournée test');

    const { data } = prisma.routePlan.create.mock.calls[0][0];
    expect(data.stops.create).toHaveLength(3);
    expect(data.stops.create.map((stop) => stop.position)).toEqual([1, 2, 3]);
    expect(data.stops.create[0]).toMatchObject({ ticketId: 1, latitude: 5.36, longitude: -4.0 });
    expect(data.totalDistanceKm).toBeGreaterThan(0);
    expect(data.totalDurationMin).toBeGreaterThan(0);
    expect(data.startLabel).toBe('Dépôt');
  });

  it('refuse une sortie sans arrêt', async () => {
    const res = await post('/', { title: 'Vide', scheduledFor: '2026-12-16T08:00:00.000Z', stops: [] });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/arrêt/i);
  });

  it('refuse un ticket supprimé entre-temps', async () => {
    prisma.ticket.findMany.mockResolvedValue([ticket(1, 10, 'Siège')]);
    const res = await post('/', {
      title: 'Tournée',
      scheduledFor: '2026-12-16T08:00:00.000Z',
      stops: [{ ticketId: 1 }, { ticketId: 2 }],
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/n’existe plus|n'existe plus/);
  });
});

describe('GET /routes/candidates', () => {
  it('renvoie le nombre de tickets ouverts par lieu', async () => {
    prisma.ticket.findMany.mockResolvedValue([
      ticket(1, 10, 'Siège'),
      ticket(2, 11, 'Agence A'),
      ticket(3, 10, 'Siège'),
    ]);
    const res = await get('/candidates');
    expect(res.status).toBe(200);
    const counts = Object.fromEntries(res.body.locations.map((location) => [location.id, location.ticketCount]));
    expect(counts[10]).toBe(2);
    expect(counts[11]).toBe(1);
    expect(counts[12]).toBe(0);
  });
});

describe('GET /routes/drivers', () => {
  it('propose les utilisateurs actifs des rôles terrain', async () => {
    prisma.user.findMany.mockResolvedValue([
      { id: 1, fullName: 'Alice', email: 'a@x.ci', role: 'TECHNICIAN', avatarUrl: null },
    ]);
    const res = await get('/drivers');
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(prisma.user.findMany.mock.calls[0][0].where.isActive).toBe(true);
    expect(prisma.user.findMany.mock.calls[0][0].where.role.in).toContain('TECHNICIAN');
  });
});
