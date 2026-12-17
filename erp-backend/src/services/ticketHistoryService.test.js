jest.mock('../prismaClient', () => ({
  ticketEvent: { findMany: jest.fn(async () => []) },
  user: { findMany: jest.fn(async () => []) },
}));

const {
  computeResolutionInfo,
  computeEscalationInfo,
  formatEscalationHistory,
} = require('./ticketHistoryService');

const directory = { byId: new Map(), byEmail: new Map() };
const at = (iso) => new Date(iso);

describe('computeResolutionInfo — qui a résolu le ticket', () => {
  it('retient l\'auteur réel du passage en SOLVED', () => {
    const ticket = {
      status: 'SOLVED',
      solvedAt: at('2026-10-01T10:00:00Z'),
      assignedTo: { id: 1, fullName: 'Tech A', email: 'a@t.ci' },
      assignees: [{ id: 1 }, { id: 2 }],
    };
    const info = computeResolutionInfo(ticket, [
      {
        type: 'STATUS_CHANGED', actor: 'b@t.ci', createdAt: at('2026-10-01T10:00:00Z'),
        payload: { from: 'OPEN', to: 'SOLVED' },
      },
    ], directory);
    expect(info).toMatchObject({ email: 'b@t.ci', label: 'b@t.ci', source: 'event', eventType: 'STATUS_CHANGED' });
  });

  it('la fermeture automatique n\'écrase pas l\'humain qui a résolu', () => {
    const ticket = { status: 'CLOSED', solvedAt: at('2026-10-01T10:00:00Z'), assignedTo: { id: 1, fullName: 'Tech A', email: 'a@t.ci' } };
    const info = computeResolutionInfo(ticket, [
      {
        type: 'STATUS_CHANGED', actor: 'a@t.ci', createdAt: at('2026-10-01T10:00:00Z'),
        payload: { from: 'OPEN', to: 'SOLVED' },
      },
      { type: 'CLOSED_AUTO', actor: 'SYSTEM', createdAt: at('2026-10-05T10:00:00Z'), payload: {} },
    ], directory);
    expect(info.email).toBe('a@t.ci');
    expect(info.source).toBe('event');
  });

  it('sans historique, un seul technicien assigné est retenu ; plusieurs restent non tracés', () => {
    const single = computeResolutionInfo({
      status: 'SOLVED', solvedAt: at('2026-10-01T10:00:00Z'),
      assignedTo: { id: 1, fullName: 'Tech A', email: 'a@t.ci' }, assignees: [],
    }, [], directory);
    expect(single).toMatchObject({ id: 1, label: 'Tech A (a@t.ci)', source: 'assignee' });

    const multi = computeResolutionInfo({
      status: 'SOLVED', solvedAt: at('2026-10-01T10:00:00Z'),
      assignedTo: { id: 1, fullName: 'Tech A', email: 'a@t.ci' }, assignees: [{ id: 2 }],
    }, [], directory);
    expect(multi.label).toBe('Non tracé (plusieurs techniciens assignés)');
    expect(multi.id).toBeNull();
  });
});

describe('computeEscalationInfo — de qui à qui, par qui, quand', () => {
  it('normalise les instantanés techniciens et l\'acteur', () => {
    const list = computeEscalationInfo({}, [
      {
        type: 'ESCALATED', actor: 'admin@t.ci', createdAt: at('2026-10-01T11:00:00Z'),
        payload: {
          reason: 'Panne réseau', escalationLevel: 1,
          fromTeam: { id: 1, name: 'Support' }, toTeam: { id: 2, name: 'Réseau' },
          fromTechnician: { id: 10, fullName: 'Tech A', email: 'a@t.ci' },
          toTechnician: { id: 20, fullName: 'Tech B', email: 'b@t.ci' },
          technicianChanged: true,
        },
      },
    ], directory);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      actorLabel: 'admin@t.ci',
      fromLabel: 'Support — Tech A (a@t.ci)',
      toLabel: 'Réseau — Tech B (b@t.ci)',
      reason: 'Panne réseau',
      escalationLevel: 1,
      technicianChanged: true,
    });
    expect(formatEscalationHistory(list)).toContain('Support — Tech A (a@t.ci) → Réseau — Tech B (b@t.ci)');
  });

  it('compatibilité anciens événements sans instantané technicien (assignedToId)', () => {
    const list = computeEscalationInfo({}, [
      {
        type: 'ESCALATED', actor: 'SYSTEM', createdAt: at('2026-10-01T11:00:00Z'),
        payload: {
          reason: 'Auto', fromTeam: { id: 1, name: 'Support' }, toTeam: { id: 2, name: 'Réseau' },
          assignedToId: 20,
        },
      },
    ], directory);
    expect(list[0]).toMatchObject({
      actorLabel: 'Système (automatique)',
      fromLabel: 'Support',
      toLabel: 'Réseau — Utilisateur #20',
      technicianChanged: null,
    });
  });
});
