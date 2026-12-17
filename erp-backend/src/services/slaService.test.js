jest.mock('../prismaClient', () => ({
  systemSettings: { findUnique: jest.fn() },
  ticket: { findUnique: jest.fn(), findMany: jest.fn(), update: jest.fn() },
}));
jest.mock('./ticketEvent', () => ({ logEvent: jest.fn() }));
jest.mock('../utils/socket', () => ({ emitSlaBreach: jest.fn() }));
jest.mock('./emailSender', () => ({ sendSlaBreachEmail: jest.fn(() => Promise.resolve()) }));
jest.mock('./escalationService', () => ({ runEscalationMonitor: jest.fn() }));

const prisma = require('../prismaClient');
const { logEvent } = require('./ticketEvent');
const { emitSlaBreach } = require('../utils/socket');
const { sendSlaBreachEmail } = require('./emailSender');
const { runEscalationMonitor } = require('./escalationService');
const {
  applySla, recordFirstResponse, runSlaMonitor, DEFAULT_SLA_HOURS,
  DEFAULT_SLA_ADVANCED_CONFIG, parseSlaHours, parseSlaAdvanced,
  computeBusinessDeadline, computeSlaDeadlines, resolveSlaStart,
  recalculateSlaForTickets,
} = require('./slaService');

describe('parseSlaHours — fusion config JSON + défauts', () => {
  it('retourne les seuils par défaut si aucune config', () => {
    expect(parseSlaHours(null)).toEqual(DEFAULT_SLA_HOURS);
  });

  it('fusionne partiellement : un champ absent retombe sur le défaut', () => {
    const parsed = parseSlaHours({ P1: { response: 2 } });
    expect(parsed.P1).toEqual({ response: 2, resolution: 4 });
    expect(parsed.P3).toEqual(DEFAULT_SLA_HOURS.P3);
  });

  it('ignore les valeurs invalides (négatives, chaînes)', () => {
    const parsed = parseSlaHours({ P1: { response: -5, resolution: 'abc' } });
    expect(parsed.P1).toEqual(DEFAULT_SLA_HOURS.P1);
  });

  it('autorise la désactivation d’un seuil avec 0', () => {
    const parsed = parseSlaHours({ P4: { response: 0 } });
    expect(parsed.P4).toEqual({ response: 0, resolution: 72 });
  });
});

describe('computeSlaDeadlines — calcul des échéances', () => {
  const createdAt = new Date('2026-08-17T08:00:00Z');

  it('calcule réponse + résolution à partir de la date de création (P1 = 1h/4h)', () => {
    const { slaResponseDueAt, slaResolutionDueAt } = computeSlaDeadlines({ createdAt, priority: 'P1', slaHours: null });
    expect(slaResponseDueAt.toISOString()).toBe('2026-08-17T09:00:00.000Z');
    expect(slaResolutionDueAt.toISOString()).toBe('2026-08-17T12:00:00.000Z');
  });

  it('retombe sur createdAt si absent', () => {
    const { slaResponseDueAt } = computeSlaDeadlines({ createdAt: null, priority: 'P3', slaHours: null });
    expect(slaResponseDueAt.getTime()).toBeGreaterThan(Date.now() - 10000);
  });

  it('retourne null quand le seuil est 0 (SLA désactivé pour cette priorité)', () => {
    const { slaResponseDueAt, slaResolutionDueAt } = computeSlaDeadlines({
      createdAt,
      priority: 'P4',
      slaHours: { P4: { response: 0, resolution: 0 } },
    });
    expect(slaResponseDueAt).toBeNull();
    expect(slaResolutionDueAt).toBeNull();
  });

  it('utilise la config personnalisée (P2 = 30 min de réponse)', () => {
    const { slaResponseDueAt } = computeSlaDeadlines({
      createdAt,
      priority: 'P2',
      slaHours: { P2: { response: 0.5, resolution: 6 } },
    });
    expect(slaResponseDueAt.toISOString()).toBe('2026-08-17T08:30:00.000Z');
  });
});

describe('applySla — persistance des échéances', () => {
  beforeEach(() => jest.clearAllMocks());

  it('calcule et persiste les échéances, et logge SLA_UPDATED quand elles changent', async () => {
    const ticket = {
      id: 5,
      createdAt: new Date('2026-08-17T08:00:00Z'),
      priority: 'P1',
      status: 'NEW',
      slaResponseDueAt: null,
      slaResolutionDueAt: null,
    };
    prisma.systemSettings.findUnique = jest.fn(async () => ({ slaHours: null }));
    prisma.ticket.update = jest.fn(async ({ data }) => ({ ...ticket, ...data }));

    const updated = await applySla(ticket);

    expect(prisma.ticket.update).toHaveBeenCalledWith({
      where: { id: 5 },
      data: {
        slaResponseDueAt: new Date('2026-08-17T09:00:00.000Z'),
        slaResolutionDueAt: new Date('2026-08-17T12:00:00.000Z'),
      },
    });
    expect(logEvent).toHaveBeenCalledWith(5, 'SLA_UPDATED', 'SYSTEM', expect.objectContaining({
      priority: 'P1',
    }));
    expect(updated.slaResponseDueAt.toISOString()).toBe('2026-08-17T09:00:00.000Z');
  });

  it('ne logge aucun événement si les échéances sont identiques', async () => {
    const due = new Date('2026-08-17T09:00:00.000Z');
    const ticket = {
      id: 5, createdAt: new Date('2026-08-17T08:00:00Z'), priority: 'P1', status: 'OPEN',
      slaResponseDueAt: due, slaResolutionDueAt: new Date('2026-08-17T12:00:00.000Z'),
    };
    prisma.systemSettings.findUnique = jest.fn(async () => ({ slaHours: null }));
    prisma.ticket.update = jest.fn(async () => ticket);

    await applySla(ticket);

    expect(logEvent).not.toHaveBeenCalled();
  });

  it('retourne le ticket sans toucher la base pour un statut clôturé', async () => {
    const ticket = { id: 5, status: 'CLOSED', priority: 'P1' };
    prisma.ticket.update = jest.fn();

    const result = await applySla(ticket);

    expect(result).toBe(ticket);
    expect(prisma.systemSettings.findUnique).not.toHaveBeenCalled();
    expect(prisma.ticket.update).not.toHaveBeenCalled();
  });
});

describe('resolveSlaStart — le SLA démarre à l’approbation', () => {
  const createdAt = new Date('2026-08-17T08:00:00Z');
  const approvedAt = new Date('2026-08-17T14:00:00Z');

  it('PENDING / REJECTED / SUPERSEDED : aucun départ (le SLA n’a pas commencé)', () => {
    expect(resolveSlaStart({ approvalStatus: 'PENDING', createdAt })).toBeNull();
    expect(resolveSlaStart({ approvalStatus: 'REJECTED', createdAt })).toBeNull();
    expect(resolveSlaStart({ approvalStatus: 'SUPERSEDED', createdAt })).toBeNull();
  });

  it('APPROVED : départ à la date d’approbation, pas à la création', () => {
    expect(resolveSlaStart({ approvalStatus: 'APPROVED', approvedAt, createdAt })).toBe(approvedAt);
  });

  it('APPROVED sans approvedAt / approbation non requise : départ à la création', () => {
    expect(resolveSlaStart({ approvalStatus: 'APPROVED', approvedAt: null, createdAt })).toBe(createdAt);
    expect(resolveSlaStart({ approvalStatus: 'NOT_REQUIRED', approvedAt: null, createdAt })).toBe(createdAt);
  });
});

describe('applySla — démarrage du SLA à l’approbation', () => {
  beforeEach(() => jest.clearAllMocks());

  it('un ticket PENDING n’a aucune échéance (purge de l’échéance posée à la création)', async () => {
    const ticket = {
      id: 9, createdAt: new Date('2026-08-17T08:00:00Z'), priority: 'P1', status: 'NEW',
      approvalStatus: 'PENDING', approvedAt: null,
      slaResponseDueAt: new Date('2026-08-17T09:00:00Z'),
      slaResolutionDueAt: new Date('2026-08-17T12:00:00Z'),
      slaBreachedAt: new Date('2026-08-17T09:30:00Z'),
    };
    prisma.systemSettings.findUnique = jest.fn(async () => ({ slaHours: null }));
    prisma.ticket.update = jest.fn(async ({ data }) => ({ ...ticket, ...data }));

    await applySla(ticket);

    expect(prisma.ticket.update).toHaveBeenCalledWith({
      where: { id: 9 },
      data: { slaResponseDueAt: null, slaResolutionDueAt: null, slaBreachedAt: null },
    });
    expect(logEvent).toHaveBeenCalledWith(9, 'SLA_UPDATED', 'SYSTEM', expect.objectContaining({ approvalStatus: 'PENDING' }));
  });

  it('un ticket approuvé démarre son SLA à approvedAt (et non à createdAt)', async () => {
    const ticket = {
      id: 10, createdAt: new Date('2026-08-17T08:00:00Z'), priority: 'P1', status: 'OPEN',
      approvalStatus: 'APPROVED', approvedAt: new Date('2026-08-17T14:00:00Z'),
      slaResponseDueAt: null, slaResolutionDueAt: null, slaBreachedAt: null,
    };
    prisma.systemSettings.findUnique = jest.fn(async () => ({ slaHours: null }));
    prisma.ticket.update = jest.fn(async ({ data }) => ({ ...ticket, ...data }));

    await applySla(ticket);

    expect(prisma.ticket.findUnique).not.toHaveBeenCalled();
    expect(prisma.ticket.update).toHaveBeenCalledWith({
      where: { id: 10 },
      data: {
        slaResponseDueAt: new Date('2026-08-17T15:00:00.000Z'),
        slaResolutionDueAt: new Date('2026-08-17T18:00:00.000Z'),
      },
    });
    expect(logEvent).toHaveBeenCalledWith(10, 'SLA_UPDATED', 'SYSTEM', expect.objectContaining({ approvalStatus: 'APPROVED' }));
  });

  it('relit l’approbation en base quand l’appelant passe un objet partiel', async () => {
    const ticket = { id: 11, priority: 'P1', status: 'NEW' };
    prisma.ticket.findUnique = jest.fn(async () => ({
      approvalStatus: 'PENDING', approvedAt: null, createdAt: new Date('2026-08-17T08:00:00Z'),
    }));
    prisma.systemSettings.findUnique = jest.fn(async () => ({ slaHours: null }));
    prisma.ticket.update = jest.fn(async ({ data }) => ({ ...ticket, ...data }));

    await applySla(ticket);

    expect(prisma.ticket.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 11 } }));
    expect(prisma.ticket.update).toHaveBeenCalledWith({
      where: { id: 11 },
      data: { slaResponseDueAt: null, slaResolutionDueAt: null },
    });
  });
});

describe('recordFirstResponse — temps de première réponse', () => {
  beforeEach(() => jest.clearAllMocks());

  it('fixe firstResponseAt si jamais enregistré', async () => {
    prisma.ticket.findUnique = jest.fn(async () => ({ id: 7, firstResponseAt: null }));
    prisma.ticket.update = jest.fn(async ({ data }) => data);

    await recordFirstResponse(7, 99);

    expect(prisma.ticket.update).toHaveBeenCalledWith({
      where: { id: 7 },
      data: { firstResponseAt: expect.any(Date), slaResponseDueAt: null, slaBreachedAt: null },
    });
  });

  it('ne réécrit jamais firstResponseAt s\'il existe déjà', async () => {
    const existing = new Date('2026-08-17T09:00:00Z');
    prisma.ticket.findUnique = jest.fn(async () => ({ id: 7, firstResponseAt: existing }));
    prisma.ticket.update = jest.fn();

    const result = await recordFirstResponse(7, 99);

    expect(result.firstResponseAt).toBe(existing);
    expect(prisma.ticket.update).not.toHaveBeenCalled();
  });

  it('retourne sans erreur si le ticket n\'existe pas', async () => {
    prisma.ticket.findUnique = jest.fn(async () => null);

    await expect(recordFirstResponse(999, 1)).resolves.toBeNull();
  });
});

describe('runSlaMonitor — détection des dépassements', () => {
  beforeEach(() => jest.clearAllMocks());

  it('marque, journalise, notifie socket/email pour chaque ticket en retard et compte les escalades', async () => {
    const due = new Date(Date.now() - 30 * 60000);
    prisma.systemSettings.findUnique = jest.fn(async () => ({ slaHours: null }));
    prisma.ticket.findMany = jest.fn(async () => [
      {
        id: 1, title: 'A', priority: 'P1', slaResponseDueAt: due,
        assignedTo: { email: 'tech@prosuma.ci', fullName: 'Tech' },
      },
      {
        id: 2, title: 'B', priority: 'P2', slaResponseDueAt: due,
        assignedTo: null,
      },
    ]);
    prisma.ticket.update = jest.fn(async () => ({}));
    runEscalationMonitor.mockResolvedValue({ escalatedCount: 1 });

    const result = await runSlaMonitor();

    expect(prisma.ticket.update).toHaveBeenCalledTimes(2);
    expect(logEvent).toHaveBeenCalledTimes(2);
    expect(logEvent.mock.calls[0][1]).toBe('SLA_BREACHED');
    expect(logEvent.mock.calls[0][2]).toBe('SYSTEM');
    expect(emitSlaBreach).toHaveBeenCalledTimes(2);
    expect(sendSlaBreachEmail).toHaveBeenCalledTimes(1);
    expect(runEscalationMonitor).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ breachedCount: 2, escalatedCount: 1 });
  });

  it('n\'escalade les tickets déjà marqués en dépassement (slaBreachedAt non nul)', async () => {
    prisma.systemSettings.findUnique = jest.fn(async () => ({ slaHours: null }));
    prisma.ticket.findMany = jest.fn(async () => []);
    runEscalationMonitor.mockResolvedValue({ escalatedCount: 0 });

    const result = await runSlaMonitor();

    expect(prisma.ticket.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        status: { in: ['NEW', 'OPEN', 'PLANNED', 'PENDING'] },
        approvalStatus: { notIn: ['PENDING', 'REJECTED', 'SUPERSEDED'] },
        firstResponseAt: null,
        slaResponseDueAt: { not: null, lt: expect.any(Date) },
        slaBreachedAt: null,
      },
    }));
    expect(result.breachedCount).toBe(0);
    expect(DEFAULT_SLA_HOURS.P1).toEqual({ response: 1, resolution: 4 });
  });
});

describe('parseSlaAdvanced — configuration du moteur avancé', () => {
  it('retourne les valeurs par défaut (lundi-vendredi 08:00-17:00, Abidjan) sans config', () => {
    expect(parseSlaAdvanced(null)).toEqual(DEFAULT_SLA_ADVANCED_CONFIG);
  });

  it('normalise les jours, les heures et les jours fériés', () => {
    const parsed = parseSlaAdvanced({
      enabled: true,
      timezone: 'Europe/Paris',
      businessDays: [5, 1, 1, 3],
      startTime: '09:30',
      endTime: '18:00',
      holidays: ['2027-01-01', '2027-01-01', 'invalide'],
    });
    expect(parsed).toEqual({
      enabled: true,
      timezone: 'Europe/Paris',
      businessDays: [1, 3, 5],
      startTime: '09:30',
      endTime: '18:00',
      daySchedules: {},
      holidays: ['2027-01-01'],
    });
  });

  it('retombe sur les défauts pour un fuseau ou une plage invalide', () => {
    const parsed = parseSlaAdvanced({ timezone: 'Mars/Olympus', startTime: '18:00', endTime: '08:00' });
    expect(parsed.timezone).toBe('Africa/Abidjan');
    expect(parsed.startTime).toBe('08:00');
    expect(parsed.endTime).toBe('17:00');
    expect(parsed.businessDays).toEqual([1, 2, 3, 4, 5]);
  });

  it('accepte des horaires différents par jour et ignore les entrées invalides', () => {
    const parsed = parseSlaAdvanced({
      enabled: true,
      daySchedules: {
        1: { startTime: '07:30', endTime: '12:00' },
        6: { startTime: '09:00', endTime: '13:00' },
        9: { startTime: '08:00', endTime: '17:00' },
        2: { startTime: '18:00', endTime: '08:00' },
      },
    });
    expect(parsed.daySchedules).toEqual({
      1: { startTime: '07:30', endTime: '12:00' },
      6: { startTime: '09:00', endTime: '13:00' },
    });
  });
});

describe('computeSlaDeadlines — moteur avancé (heures ouvrées)', () => {
  const advanced = {
    enabled: true,
    timezone: 'Africa/Abidjan',
    businessDays: [1, 2, 3, 4, 5],
    startTime: '08:00',
    endTime: '17:00',
    holidays: [],
  };

  it('reste identique au mode simple quand tout tient dans la journée ouvrée', () => {
    const start = new Date('2026-08-17T08:00:00Z'); // lundi
    const { slaResponseDueAt, slaResolutionDueAt } = computeSlaDeadlines({
      start, priority: 'P1', slaHours: null, slaAdvanced: advanced,
    });
    expect(slaResponseDueAt.toISOString()).toBe('2026-08-17T09:00:00.000Z');
    expect(slaResolutionDueAt.toISOString()).toBe('2026-08-17T12:00:00.000Z');
  });

  it('reporte au lendemain ouvré quand la journée se termine', () => {
    const start = new Date('2026-08-17T16:00:00Z'); // lundi 16:00
    const { slaResponseDueAt, slaResolutionDueAt } = computeSlaDeadlines({
      start, priority: 'P2', slaHours: null, slaAdvanced: advanced,
    });
    expect(slaResponseDueAt.toISOString()).toBe('2026-08-18T09:00:00.000Z');
    expect(slaResolutionDueAt.toISOString()).toBe('2026-08-18T15:00:00.000Z');
  });

  it('saute le week-end (vendredi 16:30 → lundi)', () => {
    const start = new Date('2026-08-21T16:30:00Z'); // vendredi
    const { slaResponseDueAt, slaResolutionDueAt } = computeSlaDeadlines({
      start, priority: 'P1', slaHours: null, slaAdvanced: advanced,
    });
    expect(slaResponseDueAt.toISOString()).toBe('2026-08-24T08:30:00.000Z');
    expect(slaResolutionDueAt.toISOString()).toBe('2026-08-24T11:30:00.000Z');
  });

  it('un ticket créé le week-end démarre à la prochaine ouverture', () => {
    const start = new Date('2026-08-15T10:00:00Z'); // samedi
    const { slaResponseDueAt } = computeSlaDeadlines({
      start, priority: 'P1', slaHours: null, slaAdvanced: advanced,
    });
    expect(slaResponseDueAt.toISOString()).toBe('2026-08-17T09:00:00.000Z');
  });

  it('ignore les jours fériés configurés', () => {
    const start = new Date('2026-08-21T16:30:00Z'); // vendredi
    const { slaResponseDueAt } = computeSlaDeadlines({
      start,
      priority: 'P1',
      slaHours: null,
      slaAdvanced: { ...advanced, holidays: ['2026-08-24'] }, // lundi férié
    });
    expect(slaResponseDueAt.toISOString()).toBe('2026-08-25T08:30:00.000Z');
  });

  it('calcule dans le fuseau configuré (Europe/Paris)', () => {
    const start = new Date('2026-08-17T06:00:00Z'); // 08:00 à Paris (UTC+2)
    const { slaResponseDueAt, slaResolutionDueAt } = computeSlaDeadlines({
      start, priority: 'P1', slaHours: null,
      slaAdvanced: { ...advanced, timezone: 'Europe/Paris' },
    });
    expect(slaResponseDueAt.toISOString()).toBe('2026-08-17T07:00:00.000Z');
    expect(slaResolutionDueAt.toISOString()).toBe('2026-08-17T10:00:00.000Z');
  });

  it('utilise les horaires propres à chaque jour quand ils sont définis', () => {
    const start = new Date('2026-08-17T11:00:00Z'); // lundi
    const { slaResponseDueAt } = computeSlaDeadlines({
      start,
      priority: 'P2', // 2 h de réponse
      slaHours: null,
      slaAdvanced: {
        ...advanced,
        daySchedules: {
          1: { startTime: '08:00', endTime: '12:00' }, // lundi : 4 h
          2: { startTime: '08:00', endTime: '17:00' }, // mardi : 9 h
        },
      },
    });
    // lundi 11:00 → 12:00 (1 h), puis mardi 08:00 → 09:00 (1 h)
    expect(slaResponseDueAt.toISOString()).toBe('2026-08-18T09:00:00.000Z');
  });

  it('conserve le calcul calendaire quand le moteur avancé est désactivé', () => {
    const start = new Date('2026-08-21T16:00:00Z'); // vendredi
    const { slaResponseDueAt } = computeSlaDeadlines({
      start, priority: 'P1', slaHours: null, slaAdvanced: { ...advanced, enabled: false },
    });
    expect(slaResponseDueAt.toISOString()).toBe('2026-08-21T17:00:00.000Z');
  });

  it('retourne null quand le seuil est nul, même en mode avancé', () => {
    expect(computeBusinessDeadline(new Date('2026-08-17T08:00:00Z'), 0, advanced)).toBeNull();
  });
});

describe('recalculateSlaForTickets — application aux tickets existants', () => {
  beforeEach(() => jest.clearAllMocks());

  it('recalcule les échéances des tickets en cours avec le moteur avancé', async () => {
    prisma.systemSettings.findUnique = jest.fn(async () => ({
      slaHours: null,
      slaAdvancedConfig: {
        enabled: true,
        timezone: 'Africa/Abidjan',
        businessDays: [1, 2, 3, 4, 5],
        startTime: '08:00',
        endTime: '17:00',
        holidays: [],
      },
    }));
    prisma.ticket.findMany = jest.fn(async () => [{
      id: 42,
      status: 'OPEN',
      priority: 'P1',
      approvalStatus: 'NOT_REQUIRED',
      approvedAt: null,
      createdAt: new Date('2026-08-21T16:30:00Z'),
      slaResponseDueAt: null,
      slaResolutionDueAt: null,
      slaBreachedAt: null,
      firstResponseAt: null,
    }]);
    prisma.ticket.update = jest.fn(async ({ data }) => data);

    const result = await recalculateSlaForTickets();

    expect(prisma.ticket.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { deletedAt: null, status: { notIn: ['SOLVED', 'CLOSED'] } },
    }));
    expect(prisma.ticket.update).toHaveBeenCalledWith({
      where: { id: 42 },
      data: {
        slaResponseDueAt: new Date('2026-08-24T08:30:00.000Z'),
        slaResolutionDueAt: new Date('2026-08-24T11:30:00.000Z'),
      },
    });
    expect(result).toEqual({ scannedCount: 1, updatedCount: 1, advancedEnabled: true });
  });

  it('ne met rien à jour quand les échéances sont déjà correctes', async () => {
    prisma.systemSettings.findUnique = jest.fn(async () => ({ slaHours: null, slaAdvancedConfig: null }));
    prisma.ticket.findMany = jest.fn(async () => [{
      id: 43,
      status: 'OPEN',
      priority: 'P1',
      approvalStatus: 'NOT_REQUIRED',
      approvedAt: null,
      createdAt: new Date('2026-08-17T08:00:00Z'),
      slaResponseDueAt: new Date('2026-08-17T09:00:00Z'),
      slaResolutionDueAt: new Date('2026-08-17T12:00:00Z'),
      slaBreachedAt: null,
      firstResponseAt: null,
    }]);
    prisma.ticket.update = jest.fn();

    const result = await recalculateSlaForTickets();

    expect(prisma.ticket.update).not.toHaveBeenCalled();
    expect(result).toEqual({ scannedCount: 1, updatedCount: 0, advancedEnabled: false });
  });
});
