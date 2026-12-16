// Analyse SLA réelle d'une équipe : la chronologie et les agrégats sont des fonctions pures.
// Ce test vérifie le calcul des délais (création → validation → assignation → prise en charge
// → résolution) et le respect des échéances SLA, sans base de données.
jest.mock('../prismaClient', () => ({
  systemSettings: { findUnique: jest.fn() },
  ticket: { findUnique: jest.fn(), findMany: jest.fn(), update: jest.fn(), count: jest.fn() },
  team: { findUnique: jest.fn(), findMany: jest.fn() },
  user: { findMany: jest.fn() },
  followup: { findMany: jest.fn() },
  ticketMessage: { findMany: jest.fn() },
  ticketApproval: { findMany: jest.fn() },
  ticketEvent: { findMany: jest.fn() },
  reassignmentLog: { findMany: jest.fn() },
  ticketTimeEntry: { groupBy: jest.fn() },
}));
jest.mock('./ticketEvent', () => ({ logEvent: jest.fn() }));
jest.mock('../utils/socket', () => ({ emitSlaBreach: jest.fn() }));
jest.mock('./emailSender', () => ({ sendSlaBreachEmail: jest.fn(() => Promise.resolve()) }));
jest.mock('./escalationService', () => ({ runEscalationMonitor: jest.fn() }));
jest.mock('./mailAnalyzer', () => ({
  getActiveProviders: jest.fn(async () => []),
  callProviderWithFallback: jest.fn(),
  callAiWithRetry: jest.fn(),
}));
jest.mock('./promptTemplates', () => ({ getPrompt: jest.fn(async () => 'prompt') }));

const { computeTicketTimeline, buildTeamMetrics } = require('./technicianSlaAnalysis');

const HOUR = 3600 * 1000;
const at = (base, hours) => new Date(new Date(base).getTime() + hours * HOUR);

const SLA = {
  P1: { response: 1, resolution: 4 },
  P2: { response: 2, resolution: 8 },
  P3: { response: 4, resolution: 24 },
  P4: { response: 8, resolution: 72 },
};

describe('computeTicketTimeline — chronologie réelle du ticket', () => {
  const created = new Date('2026-12-01T08:00:00Z');

  it('calcule validation, assignation, prise en charge et résolution', () => {
    const timeline = computeTicketTimeline({
      id: 1,
      title: 'Panne switch',
      status: 'SOLVED',
      priority: 'P3',
      approvalStatus: 'APPROVED',
      createdAt: created,
      approvedAt: at(created, 2),
      assignedToId: 7,
      assignedTo: { fullName: 'Awa Traoré' },
      solvedAt: at(created, 10),
      slaResolutionDueAt: null,
      firstResponseAt: null,
    }, {
      assignmentAt: at(created, 3),
      takeoverAt: at(created, 4),
      slaHours: SLA,
      now: at(created, 48),
    });

    expect(timeline.validationAt).toBe(at(created, 2).toISOString());
    expect(timeline.assignmentAt).toBe(at(created, 3).toISOString());
    expect(timeline.takeoverAt).toBe(at(created, 4).toISOString());
    expect(timeline.resolvedAt).toBe(at(created, 10).toISOString());
    expect(timeline.delays.validationHours).toBe(2);
    expect(timeline.delays.assignmentHours).toBe(3);
    expect(timeline.delays.takeoverHours).toBe(4);
    expect(timeline.delays.takeoverAfterAssignmentHours).toBe(1);
    expect(timeline.delays.resolutionHours).toBe(10);
    // SLA P3 : réponse due à approbation + 4 h (= H+6), résolution à H+26
    expect(timeline.sla.responseRespected).toBe(true);
    expect(timeline.sla.resolutionRespected).toBe(true);
  });

  it('détecte un dépassement de prise en charge et de résolution', () => {
    const timeline = computeTicketTimeline({
      id: 2,
      status: 'CLOSED',
      priority: 'P1',
      approvalStatus: 'NOT_REQUIRED',
      createdAt: created,
      assignedToId: 7,
      closedAt: at(created, 30),
    }, {
      assignmentAt: at(created, 2),
      takeoverAt: at(created, 5),
      slaHours: SLA,
      now: at(created, 48),
    });

    // P1 : réponse due à H+1, prise en charge à H+5 → dépassé.
    expect(timeline.sla.responseRespected).toBe(false);
    // P1 : résolution due à H+4, clôture à H+30 → dépassé.
    expect(timeline.sla.resolutionRespected).toBe(false);
  });

  it('considère un ticket non pris en charge comme « en cours » tant que l\'échéance court', () => {
    const timeline = computeTicketTimeline({
      id: 3,
      status: 'OPEN',
      priority: 'P4',
      approvalStatus: 'NOT_REQUIRED',
      createdAt: created,
      assignedToId: 7,
    }, {
      assignmentAt: at(created, 1),
      takeoverAt: null,
      slaHours: SLA,
      now: at(created, 3), // échéance P4 à H+8
    });

    expect(timeline.takeoverAt).toBeNull();
    expect(timeline.sla.responseRespected).toBeNull();
    expect(timeline.delays.takeoverHours).toBeNull();
  });

  it('utilise la première approbation hiérarchique quand approvedAt est vide', () => {
    const timeline = computeTicketTimeline({
      id: 4,
      status: 'OPEN',
      priority: 'P3',
      approvalStatus: 'APPROVED',
      createdAt: created,
      approvalStatusNote: null,
    }, {
      validationAt: at(created, 6),
      slaHours: SLA,
      now: at(created, 12),
    });

    expect(timeline.validationAt).toBe(at(created, 6).toISOString());
    expect(timeline.delays.validationHours).toBe(6);
    // Le SLA de réponse démarre à l'approbation (H+6), échéance H+10.
    expect(timeline.sla.responseDueAt).toBe(at(created, 10).toISOString());
  });
});

describe('buildTeamMetrics — agrégats et évaluation', () => {
  const created = new Date('2026-12-01T08:00:00Z');
  const row = (id, overrides = {}) => computeTicketTimeline({
    id,
    title: `Ticket ${id}`,
    status: 'SOLVED',
    priority: 'P3',
    approvalStatus: 'NOT_REQUIRED',
    createdAt: created,
    assignedToId: overrides.assignedToId ?? 7,
    assignedTo: { fullName: overrides.assignedToName || 'Awa' },
    solvedAt: at(created, overrides.resolutionHours ?? 10),
    slaBreachedAt: overrides.breached ? at(created, 2) : null,
  }, {
    assignmentAt: at(created, 1),
    takeoverAt: at(created, overrides.takeoverHours ?? 2),
    slaHours: SLA,
    now: at(created, 48),
  });

  it('agrège les délais moyens, les taux SLA et le détail par membre', () => {
    const metrics = buildTeamMetrics([
      row(1, { takeoverHours: 2, resolutionHours: 10 }),
      row(2, { takeoverHours: 8, resolutionHours: 30, breached: true }),
      row(3, { takeoverHours: 4, resolutionHours: 20, assignedToId: 9, assignedToName: 'Koffi' }),
    ]);

    expect(metrics.total).toBe(3);
    expect(metrics.resolved).toBe(3);
    expect(metrics.open).toBe(0);
    expect(metrics.notAssigned).toBe(0);
    expect(metrics.notTakenOver).toBe(0);
    expect(metrics.avgTakeoverHours).toBe(4.7);
    expect(metrics.medianTakeoverHours).toBe(4);
    expect(metrics.avgResolutionHours).toBe(20);
    // P3 : réponse due à H+4 → 2 tickets dépassent (H+8) mais pas H+4 (égalité = respecté)
    expect(metrics.responseSlaTotal).toBe(3);
    expect(metrics.responseSlaRespected).toBe(2);
    expect(metrics.byMember).toHaveLength(2);
    expect(metrics.byMember[0]).toMatchObject({ memberId: 7, tickets: 2, resolved: 2 });
    expect(metrics.byMember[1]).toMatchObject({ memberId: 9, tickets: 1 });
  });

  it('compte les tickets jamais assignés / jamais pris en charge', () => {
    const orphan = computeTicketTimeline({
      id: 10,
      status: 'NEW',
      priority: 'P2',
      approvalStatus: 'NOT_REQUIRED',
      createdAt: created,
      assignedToId: null,
    }, { slaHours: SLA, now: at(created, 1) });

    const metrics = buildTeamMetrics([orphan]);
    expect(metrics.notAssigned).toBe(1);
    expect(metrics.notTakenOver).toBe(1);
    expect(metrics.avgTakeoverHours).toBeNull();
    expect(metrics.byMember).toHaveLength(0);
  });
});
