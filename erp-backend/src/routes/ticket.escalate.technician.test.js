// POST /tickets/:id/escalate — ouverture de l'escalade aux TECHNICIENS :
//   1. ticket ACTIF de SON ÉQUIPE → 200 (transféré via escalationService),
//   2. ticket hors équipe (même assigné) → 403, aucun appel au service,
//   3. ticket sans équipe → 403,
//   4. technicien sans équipe → 403,
//   5. ticket introuvable / corbeille → 404,
//   6. non-TECHNICIAN (ADMIN) → passe sans contrôle d'équipe (non-régression),
//   7. la permission dédiée tickets.escalate reste exigée par la route,
//   8. statut non escaladable (erreur du service) → 400 (non-régression).
jest.mock('../prismaClient', () => ({
  ticket: {
    findUnique: jest.fn(),
    update: jest.fn(),
  },
  ticketFieldCorrection: { create: jest.fn(async () => ({ id: 1 })) },
  user: { findUnique: jest.fn(async () => null) },
  systemSettings: { findUnique: jest.fn(async () => null) },
}));

let mockCurrentUser;
jest.mock('../middleware/auth', () => ({
  authenticate: (req, res, next) => {
    req.user = mockCurrentUser;
    next();
  },
}));

jest.mock('../middleware/permissions', () => ({
  requirePermission: jest.fn(() => (req, res, next) => next()),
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

jest.mock('../services/slaService', () => ({
  applySla: jest.fn(async () => {}),
  recordFirstResponse: jest.fn(async () => {}),
}));

jest.mock('../services/similarIncidentDetector', () => ({
  updateSimilarityIndexStatus: jest.fn(async () => {}),
  refreshTicketEmbedding: jest.fn(async () => {}),
}));

jest.mock('../services/skillLearningService', () => ({
  learnFromResolution: jest.fn(async () => {}),
}));

jest.mock('../services/ticketQueryService', () => ({
  isRequesterOnly: () => false,
  buildTicketWhereClause: () => ({}),
}));

jest.mock('../services/auditLogService', () => ({ auditLog: jest.fn(async () => {}) }));
jest.mock('../services/ticketEvent', () => ({ logEvent: jest.fn(async () => {}) }));
jest.mock('../services/escalationService', () => ({
  escalateTicket: jest.fn(async () => ({ id: 1, escalationLevel: 1 })),
}));

const express = require('express');
const prisma = require('../prismaClient');
const { requirePermission } = require('../middleware/permissions');
const { escalateTicket } = require('../services/escalationService');
const router = require('./ticket.routes');

let server;
let base;
let ticketState;

const TEAM_TECHNICIAN = { sub: 1, id: 1, email: 'tech@prosuma.ci', fullName: 'Tech', role: 'TECHNICIAN', teamId: 10 };
const OTHER_TEAM_TECHNICIAN = { ...TEAM_TECHNICIAN, sub: 3, id: 3, email: 'tech2@prosuma.ci', teamId: 20 };
const ADMIN = { sub: 2, id: 2, email: 'admin@prosuma.ci', fullName: 'Admin', role: 'ADMIN', teamId: 10 };

function setTicket(overrides = {}) {
  ticketState = {
    id: 1,
    status: 'OPEN',
    teamId: 10,
    deletedAt: null,
    assignedToId: TEAM_TECHNICIAN.sub,
    ...overrides,
  };
  prisma.ticket.findUnique.mockImplementation(async () => ({ ...ticketState }));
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
  mockCurrentUser = { ...TEAM_TECHNICIAN };
  prisma.ticket.findUnique.mockReset();
  escalateTicket.mockReset();
  escalateTicket.mockResolvedValue({ id: 1, escalationLevel: 1 });
  setTicket();
});

const escalate = async (id = 1, payload = { targetTeamId: 11, reason: 'Surcharge' }) => {
  const res = await fetch(`${base}/tickets/${id}/escalate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
};

describe("POST /tickets/:id/escalate — TECHNICIAN", () => {
  test('ticket de son équipe : escalade autorisée (200) et transmise au service', async () => {
    const res = await escalate(1);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id: 1, escalationLevel: 1 });
    expect(escalateTicket).toHaveBeenCalledWith(1, expect.objectContaining({
      reason: 'Surcharge',
      actor: TEAM_TECHNICIAN.email,
      source: 'manual',
      targetTeamId: 11,
    }));
  });

  test('ticket hors équipe (même assigné) → 403, aucun appel au service', async () => {
    setTicket({ teamId: OTHER_TEAM_TECHNICIAN.teamId, assignedToId: TEAM_TECHNICIAN.sub });
    const res = await escalate(1);
    expect(res.status).toBe(403);
    expect(res.body.error).toBe("Vous ne pouvez escalader qu'un ticket de votre équipe.");
    expect(escalateTicket).not.toHaveBeenCalled();
  });

  test('ticket sans équipe → 403', async () => {
    setTicket({ teamId: null });
    const res = await escalate(1);
    expect(res.status).toBe(403);
    expect(escalateTicket).not.toHaveBeenCalled();
  });

  test('technicien sans équipe → 403 même sur un ticket sans équipe', async () => {
    mockCurrentUser = { ...TEAM_TECHNICIAN, teamId: null };
    setTicket({ teamId: null });
    const res = await escalate(1);
    expect(res.status).toBe(403);
    expect(escalateTicket).not.toHaveBeenCalled();
  });

  test('ticket introuvable ou en corbeille → 404', async () => {
    prisma.ticket.findUnique.mockResolvedValueOnce(null);
    let res = await escalate(999);
    expect(res.status).toBe(404);

    setTicket({ deletedAt: new Date() });
    res = await escalate(1);
    expect(res.status).toBe(404);
    expect(escalateTicket).not.toHaveBeenCalled();
  });

  test('statut non escaladable renvoyé par le service → 400', async () => {
    escalateTicket.mockRejectedValueOnce(new Error("Impossible d'escalader un ticket résolu, fermé ou rejeté — rouvrez-le d'abord si le problème persiste."));
    const res = await escalate(1);
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/escalader un ticket résolu/);
  });

  test('la route exige toujours la permission tickets.escalate', () => {
    const keys = requirePermission.mock.calls.map(([key]) => key);
    expect(keys).toContain('tickets.escalate');
  });
});

describe("POST /tickets/:id/escalate — hors TECHNICIAN (non-régression)", () => {
  test('ADMIN : pas de contrôle d\'équipe, escalade acceptée même hors de son équipe', async () => {
    mockCurrentUser = { ...ADMIN };
    setTicket({ teamId: 99 });
    const res = await escalate(1);
    expect(res.status).toBe(200);
    expect(prisma.ticket.findUnique).not.toHaveBeenCalled();
    expect(escalateTicket).toHaveBeenCalledTimes(1);
  });
});
