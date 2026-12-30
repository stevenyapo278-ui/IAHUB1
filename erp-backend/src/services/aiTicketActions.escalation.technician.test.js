// Outil IA escalate_ticket — même plafond d'équipe que la route manuelle pour un TECHNICIAN.
jest.mock('../prismaClient', () => ({
  ticket: { findFirst: jest.fn() },
  team: { findFirst: jest.fn() },
  user: { findFirst: jest.fn() },
}));
jest.mock('./ticketEvent', () => ({ logEvent: jest.fn() }));
jest.mock('./slaService', () => ({ applySla: jest.fn(async () => {}) }));
jest.mock('./escalationService', () => ({
  escalateTicket: jest.fn(async () => ({ id: 1, status: 'OPEN' })),
  ESCALATABLE_STATUSES: ['NEW', 'OPEN', 'PLANNED', 'PENDING', 'WAITING_FOR_USER'],
}));
jest.mock('./emailSender', () => ({
  sendRequesterFacingEmail: jest.fn(),
  buildEmailLayout: jest.fn(),
}));
jest.mock('../utils/socket', () => ({ emitTicketUpdated: jest.fn() }));
jest.mock('../utils/ticketLinks', () => ({
  normalizeLinkType: jest.fn(),
  normalizeLinkEndpoints: jest.fn(),
}));
jest.mock('../utils/chunkContext', () => ({
  buildKnowledgeContextHeader: jest.fn(),
  buildEmbeddingText: jest.fn(),
}));
jest.mock('../utils/embeddings', () => ({
  generateEmbedding: jest.fn(),
  toVectorLiteral: jest.fn(),
}));
jest.mock('./auditLogService', () => ({ auditLog: jest.fn(async () => {}) }));

const prisma = require('../prismaClient');
const { escalateTicket } = require('./escalationService');
const { escalateTicketFromAI } = require('./aiTicketActions');

const TECHNICIAN = { sub: 1, id: 1, email: 'tech@prosuma.ci', role: 'TECHNICIAN', teamId: 10 };

function setTicket(overrides = {}) {
  prisma.ticket.findFirst.mockResolvedValue({
    id: 1,
    title: 'Panne réseau',
    status: 'OPEN',
    teamId: 10,
    team: { id: 10, name: 'Réseau' },
    ...overrides,
  });
}

beforeEach(() => {
  jest.clearAllMocks();
});

test('TECHNICIAN : escalade autorisée sur un ticket de son équipe', async () => {
  setTicket();
  const result = await escalateTicketFromAI(1, { reason: 'Besoin expertise' }, TECHNICIAN);
  expect(result.success).toBe(true);
  expect(escalateTicket).toHaveBeenCalledWith(1, expect.objectContaining({
    source: 'ai',
    targetTeamId: 10,
    actor: TECHNICIAN.email,
  }));
});

test("TECHNICIAN : escalade refusée sur un ticket hors de son équipe", async () => {
  setTicket({ teamId: 20, team: { id: 20, name: 'Système' } });
  await expect(escalateTicketFromAI(1, {}, TECHNICIAN)).rejects.toThrow(/qu'un ticket de votre équipe/);
  expect(escalateTicket).not.toHaveBeenCalled();
});

test('ADMIN : pas de plafond d\'équipe (non-régression)', async () => {
  setTicket({ teamId: 20, team: { id: 20, name: 'Système' } });
  const result = await escalateTicketFromAI(1, {}, { sub: 2, id: 2, role: 'ADMIN', teamId: 10 });
  expect(result.success).toBe(true);
  expect(escalateTicket).toHaveBeenCalledTimes(1);
});
