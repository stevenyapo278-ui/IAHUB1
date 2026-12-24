jest.mock('../prismaClient', () => ({
  scheduledTask: {
    findMany: jest.fn(async () => []),
    findUnique: jest.fn(async () => null),
    create: jest.fn(async ({ data }) => ({ id: 1, ...data })),
    update: jest.fn(async ({ where, data }) => ({ id: where.id, ...data })),
    delete: jest.fn(async ({ where }) => ({ id: where.id })),
  },
  scheduledTaskRun: {
    create: jest.fn(async ({ data }) => ({ id: 10, ...data })),
    update: jest.fn(async ({ where, data }) => ({ id: where.id, ...data })),
    findMany: jest.fn(async () => []),
    deleteMany: jest.fn(async () => ({ count: 0 })),
  },
  user: {
    findUnique: jest.fn(async () => null),
    findFirst: jest.fn(async () => null),
  },
}));

jest.mock('./ticketReportService', () => ({
  MAIL_COLUMN_KEYS: ['dernier_mail', 'deuxieme_mail', 'troisieme_mail', 'quatrieme_mail'],
  sendTicketReportEmail: jest.fn(async () => ({
    count: 3,
    sent: true,
    filename: 'rapport_tickets_2026-12-19.xlsx',
    to: ['dest@prosuma.ci'],
  })),
}));

const prisma = require('../prismaClient');
const { sendTicketReportEmail } = require('./ticketReportService');
const {
  normalizeTaskConfig,
  normalizeScheduledTaskInput,
  computeNextRunAt,
  getUpcomingRuns,
  executeScheduledTask,
  runDueScheduledTasks,
  createScheduledTask,
  updateScheduledTask,
  ValidationError,
} = require('./scheduledTaskService');

const baseInput = {
  name: 'Export hebdo',
  scheduleType: 'RECURRING',
  recurrence: 'WEEKLY',
  dayOfWeek: 1,
  timeOfDay: '08:00',
  timezone: 'Africa/Abidjan',
  config: {
    format: 'xlsx',
    recipients: ['dest@prosuma.ci'],
    period: '7d',
  },
};

beforeEach(() => {
  jest.clearAllMocks();
  prisma.user.findUnique.mockResolvedValue({
    id: 1, email: 'admin@prosuma.ci', role: 'SUPERADMIN', roles: ['SUPERADMIN'], teamId: null, isActive: true,
  });
  prisma.scheduledTaskRun.create.mockImplementation(async ({ data }) => ({ id: 10, ...data }));
  prisma.scheduledTask.update.mockImplementation(async ({ where, data }) => ({ id: where.id, ...data }));
  prisma.scheduledTaskRun.update.mockImplementation(async ({ where, data }) => ({ id: where.id, ...data }));
  sendTicketReportEmail.mockResolvedValue({
    count: 3,
    sent: true,
    filename: 'rapport_tickets_2026-12-19.xlsx',
    to: ['dest@prosuma.ci'],
  });
});

describe('normalizeTaskConfig', () => {
  it('normalise destinataires, CC dédupliqués et période par défaut', () => {
    const config = normalizeTaskConfig({
      recipients: ['Dest@Prosuma.ci', 'dest@prosuma.ci'],
      cc: 'dest@prosuma.ci, cc@prosuma.ci',
    });
    expect(config.recipients).toEqual(['dest@prosuma.ci']);
    expect(config.cc).toEqual(['cc@prosuma.ci']);
    expect(config.format).toBe('xlsx');
    expect(config.period).toBe('7d');
  });

  it('rejette un email invalide et un format inconnu', () => {
    expect(() => normalizeTaskConfig({ recipients: ['pas-un-email'] })).toThrow(ValidationError);
    expect(() => normalizeTaskConfig({ recipients: ['a@b.ci'], format: 'pdf' })).toThrow(ValidationError);
  });

  it('exige une date pour une période personnalisée valide', () => {
    expect(() => normalizeTaskConfig({ recipients: ['a@b.ci'], period: 'custom' })).toThrow(ValidationError);
    expect(() => normalizeTaskConfig({
      recipients: ['a@b.ci'], period: 'custom', dateFrom: '2026-12-20', dateTo: '2026-12-10',
    })).toThrow(/précéder/);
    const config = normalizeTaskConfig({
      recipients: ['a@b.ci'], period: 'custom', dateFrom: '2026-12-01', dateTo: '2026-12-10',
    });
    expect(config.period).toBeNull();
    expect(config.dateFrom).toBe('2026-12-01');
    expect(config.dateTo).toBe('2026-12-10');
  });

  it('conserve les filtres avancés de la vue, le périmètre et les colonnes reconnues', () => {
    const config = normalizeTaskConfig({
      recipients: ['a@b.ci'],
      scope: 'filtered',
      columns: ['description', 'suivis', 'dernier_mail', 'inconnue'],
      status: 'open_group,solved',
      priority: 'p1,p2',
      teamId: '4',
      assignedToId: '7',
      source: 'email',
      origin: 'glpi',
      approvalStatus: 'APPROVED',
      aiProcessed: 'true',
      closeSuggested: 'false',
      slaBreached: 'true',
      mine: 'true',
      search: 'facture',
    });
    expect(config.scope).toBe('filtered');
    expect(config.columns).toEqual(['description', 'suivis', 'dernier_mail']);
    expect(config.status).toBe('OPEN_GROUP,SOLVED');
    expect(config.priority).toBe('P1,P2');
    expect(config.teamId).toBe('4');
    expect(config.assignedToId).toBe('7');
    expect(config.source).toBe('email');
    expect(config.origin).toBe('glpi');
    expect(config.approvalStatus).toBe('APPROVED');
    expect(config.aiProcessed).toBe('true');
    expect(config.closeSuggested).toBe('false');
    expect(config.slaBreached).toBe('true');
    expect(config.mine).toBe('true');
    expect(config.search).toBe('facture');
  });

  it('accepte une période dynamique et efface les dates fixes', () => {
    const config = normalizeTaskConfig({
      recipients: ['a@b.ci'],
      period: 'this_week',
      dateFrom: '2026-12-01',
      dateTo: '2026-12-05',
    });
    expect(config.period).toBe('this_week');
    expect(config.dateFrom).toBeNull();
    expect(config.dateTo).toBeNull();
  });

  it('accepte le périmètre « tous les tickets » et rejette un périmètre inconnu', () => {
    expect(normalizeTaskConfig({ recipients: ['a@b.ci'], scope: 'all' }).scope).toBe('all');
    expect(() => normalizeTaskConfig({ recipients: ['a@b.ci'], scope: 'other' })).toThrow(ValidationError);
  });

  it('ignore les dates explicites lorsqu\'une période prédéfinie est choisie', () => {
    const config = normalizeTaskConfig({
      recipients: ['a@b.ci'], period: '30d', dateFrom: '2026-01-01', dateTo: '2026-01-05',
    });
    expect(config.period).toBe('30d');
    expect(config.dateFrom).toBeNull();
    expect(config.dateTo).toBeNull();
  });
});

describe('normalizeScheduledTaskInput', () => {
  it('accepte une tâche récurrente hebdomadaire valide', () => {
    const result = normalizeScheduledTaskInput(baseInput);
    expect(result).toMatchObject({
      name: 'Export hebdo',
      scheduleType: 'RECURRING',
      recurrence: 'WEEKLY',
      dayOfWeek: 1,
      timeOfDay: '08:00',
      isActive: true,
    });
    expect(result.config.recipients).toEqual(['dest@prosuma.ci']);
  });

  it('valide une tâche ponctuelle avec runAt', () => {
    const result = normalizeScheduledTaskInput({
      name: 'Export unique',
      scheduleType: 'ONCE',
      runAt: '2026-12-25T10:00:00Z',
      config: { recipients: ['a@b.ci'] },
    });
    expect(result.runAt).toBeInstanceOf(Date);
    expect(result.recurrence).toBeNull();
  });

  it('rejette les planifications incomplètes ou invalides', () => {
    expect(() => normalizeScheduledTaskInput({ ...baseInput, name: '' })).toThrow(/nom/);
    expect(() => normalizeScheduledTaskInput({ ...baseInput, scheduleType: 'ONCE' })).toThrow(/Date et heure/);
    expect(() => normalizeScheduledTaskInput({ ...baseInput, recurrence: 'WEEKLY', dayOfWeek: 9 })).toThrow(/Jour de la semaine/);
    expect(() => normalizeScheduledTaskInput({ ...baseInput, recurrence: 'MONTHLY', dayOfMonth: 0 })).toThrow(/Jour du mois/);
    expect(() => normalizeScheduledTaskInput({ ...baseInput, recurrence: 'DAILY', timeOfDay: '25:00' })).toThrow(/Heure/);
    expect(() => normalizeScheduledTaskInput({ ...baseInput, recurrence: 'INTERVAL', intervalMinutes: 0 })).toThrow(/Intervalle/);
    expect(() => normalizeScheduledTaskInput({ ...baseInput, timezone: 'Mars/Olympus' })).toThrow(/Fuseau/);
  });

  it('conserve les champs existants lors d\'un patch partiel', () => {
    const existing = {
      ...baseInput,
      isActive: true,
      config: normalizeTaskConfig(baseInput.config),
    };
    const result = normalizeScheduledTaskInput({ name: 'Nouveau nom' }, existing);
    expect(result.name).toBe('Nouveau nom');
    expect(result.recurrence).toBe('WEEKLY');
    expect(result.config.recipients).toEqual(['dest@prosuma.ci']);
  });
});

describe('computeNextRunAt', () => {
  it('retourne null pour une tâche inactive', () => {
    expect(computeNextRunAt({ ...baseInput, isActive: false }, new Date('2026-12-19T09:00:00Z'))).toBeNull();
  });

  it('retourne la date prévue pour une tâche ponctuelle', () => {
    const runAt = new Date('2026-12-25T10:00:00Z');
    const next = computeNextRunAt({ scheduleType: 'ONCE', runAt, isActive: true }, new Date('2026-12-19T09:00:00Z'));
    expect(next.toISOString()).toBe(runAt.toISOString());
  });

  it('ajoute l\'intervalle pour une récurrence INTERVAL', () => {
    const next = computeNextRunAt(
      { scheduleType: 'RECURRING', recurrence: 'INTERVAL', intervalMinutes: 90, isActive: true },
      new Date('2026-12-19T09:00:00Z'),
    );
    expect(next.toISOString()).toBe('2026-12-19T10:30:00.000Z');
  });

  it('calcule la prochaine occurrence quotidienne (aujourd\'hui si l\'heure n\'est pas passée)', () => {
    const task = { scheduleType: 'RECURRING', recurrence: 'DAILY', timeOfDay: '17:00', isActive: true };
    const early = computeNextRunAt(task, new Date('2026-12-19T08:00:00Z'));
    expect(early.toISOString()).toBe('2026-12-19T17:00:00.000Z');
    const late = computeNextRunAt(task, new Date('2026-12-19T18:00:00Z'));
    expect(late.toISOString()).toBe('2026-12-20T17:00:00.000Z');
  });

  it('calcule la prochaine occurrence hebdomadaire au bon jour', () => {
    // 19/12/2026 = samedi (6) ; lundi suivant = 21/12/2026
    const task = { scheduleType: 'RECURRING', recurrence: 'WEEKLY', dayOfWeek: 1, timeOfDay: '09:00', isActive: true };
    const next = computeNextRunAt(task, new Date('2026-12-19T10:00:00Z'));
    expect(next.toISOString()).toBe('2026-12-21T09:00:00.000Z');
  });

  it('borne le jour mensuel au dernier jour du mois (31 → 28/29 février)', () => {
    const task = { scheduleType: 'RECURRING', recurrence: 'MONTHLY', dayOfMonth: 31, timeOfDay: '08:00', isActive: true };
    const next2026 = computeNextRunAt(task, new Date('2026-02-01T00:00:00Z'));
    expect(next2026.toISOString()).toBe('2026-02-28T08:00:00.000Z');
    const next2028 = computeNextRunAt(task, new Date('2028-02-01T00:00:00Z'));
    expect(next2028.toISOString()).toBe('2028-02-29T08:00:00.000Z');
  });

  it('respecte le fuseau horaire configuré', () => {
    const task = { scheduleType: 'RECURRING', recurrence: 'DAILY', timeOfDay: '08:00', timezone: 'Europe/Paris', isActive: true };
    const next = computeNextRunAt(task, new Date('2026-01-15T00:00:00Z'));
    expect(next.toISOString()).toBe('2026-01-15T07:00:00.000Z');
  });

  it('génère les prochaines occurrences pour l\'aperçu', () => {
    const task = normalizeScheduledTaskInput({ ...baseInput, recurrence: 'DAILY', timeOfDay: '08:00' });
    const runs = getUpcomingRuns(task, new Date('2026-12-19T09:00:00Z'), 3);
    expect(runs.map((d) => d.toISOString())).toEqual([
      '2026-12-20T08:00:00.000Z',
      '2026-12-21T08:00:00.000Z',
      '2026-12-22T08:00:00.000Z',
    ]);
  });

  it('génère les occurrences d\'un intervalle sans dérive', () => {
    const task = normalizeScheduledTaskInput({
      ...baseInput, recurrence: 'INTERVAL', intervalMinutes: 15,
    });
    const runs = getUpcomingRuns(task, new Date('2026-12-19T09:00:00Z'), 3);
    expect(runs.map((d) => d.toISOString())).toEqual([
      '2026-12-19T09:15:00.000Z',
      '2026-12-19T09:30:00.000Z',
      '2026-12-19T09:45:00.000Z',
    ]);
  });
});

describe('executeScheduledTask', () => {
  const recurringTask = () => ({
    id: 5,
    name: 'Export hebdo',
    type: 'TICKET_EXPORT',
    isActive: true,
    scheduleType: 'RECURRING',
    recurrence: 'DAILY',
    timeOfDay: '08:00',
    timezone: 'Africa/Abidjan',
    createdById: 1,
    config: normalizeTaskConfig(baseInput.config),
  });

  it('transmet filtres, colonnes supplémentaires et périmètre au service d\'export', async () => {

    const task = recurringTask();
    task.config = normalizeTaskConfig({
      recipients: ['dest@prosuma.ci'],
      columns: ['description', 'deuxieme_mail'],
      status: 'OPEN,PENDING',
      priority: 'P1',
      teamId: '2',
      search: 'imprimante',
    });
    await executeScheduledTask(task);
    expect(sendTicketReportEmail).toHaveBeenCalledWith(expect.objectContaining({
      args: expect.objectContaining({
        status: 'OPEN,PENDING',
        priority: 'P1',
        teamId: '2',
        search: 'imprimante',
      }),
      extraColumns: ['description', 'deuxieme_mail'],
    }));

    sendTicketReportEmail.mockClear();
    const allTask = recurringTask();
    allTask.config = normalizeTaskConfig({
      recipients: ['dest@prosuma.ci'],
      scope: 'all',
      status: 'OPEN',
      search: 'ignoré',
    });
    await executeScheduledTask(allTask);
    const call = sendTicketReportEmail.mock.calls[0][0];
    expect(call.args.status).toBeUndefined();
    expect(call.args.search).toBeUndefined();
  });

  it('une tâche à période dynamique transmet la période relative sans dates figées', async () => {
    const task = recurringTask();
    task.config = normalizeTaskConfig({
      recipients: ['dest@prosuma.ci'],
      period: '7d',
      status: 'OPEN',
      dateFrom: '2026-01-01',
      dateTo: '2026-01-07',
    });
    await executeScheduledTask(task);
    const call = sendTicketReportEmail.mock.calls[0][0];
    expect(call.args.period).toBe('7d');
    expect(call.args.dateFrom).toBeUndefined();
    expect(call.args.dateTo).toBeUndefined();
    expect(call.args.status).toBe('OPEN');
  });

  it('envoie l\'extraction, journalise le run et planifie la suite', async () => {
    const result = await executeScheduledTask(recurringTask());
    expect(result.status).toBe('success');
    expect(result.ticketCount).toBe(3);
    expect(sendTicketReportEmail).toHaveBeenCalledWith(expect.objectContaining({
      to: ['dest@prosuma.ci'],
      format: 'xlsx',
    }));
    expect(prisma.scheduledTaskRun.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ taskId: 5, status: 'RUNNING', triggeredBy: 'SCHEDULER' }),
    }));
    expect(prisma.scheduledTaskRun.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: 'success', ticketCount: 3 }),
    }));
    const updateCall = prisma.scheduledTask.update.mock.calls[0][0];
    expect(updateCall.data.lastStatus).toBe('success');
    expect(updateCall.data.nextRunAt).toBeInstanceOf(Date);
    expect(updateCall.data.isActive).toBeUndefined();
  });

  it('marque "skipped" quand aucun ticket ne correspond', async () => {
    sendTicketReportEmail.mockResolvedValueOnce({ sent: false, count: 0, filtersLabel: '7 derniers jours' });
    const result = await executeScheduledTask(recurringTask());
    expect(result.status).toBe('skipped');
    expect(prisma.scheduledTaskRun.update.mock.calls[0][0].data.status).toBe('skipped');
  });

  it('capture l\'erreur sans faire échouer le scheduler', async () => {
    sendTicketReportEmail.mockRejectedValueOnce(new Error('SMTP indisponible'));
    const result = await executeScheduledTask(recurringTask());
    expect(result.status).toBe('error');
    expect(result.message).toBe('SMTP indisponible');
    const updateCall = prisma.scheduledTask.update.mock.calls[0][0];
    expect(updateCall.data.lastStatus).toBe('error');
    expect(updateCall.data.lastError).toBe('SMTP indisponible');
  });

  it('désactive une tâche ponctuelle après exécution', async () => {
    const task = {
      ...recurringTask(),
      scheduleType: 'ONCE',
      recurrence: null,
      runAt: new Date('2026-12-19T08:00:00Z'),
    };
    await executeScheduledTask(task);
    const updateCall = prisma.scheduledTask.update.mock.calls[0][0];
    expect(updateCall.data.isActive).toBe(false);
    expect(updateCall.data.nextRunAt).toBeNull();
  });

  it('utilise le premier SUPERADMIN actif si le créateur n\'existe plus', async () => {
    prisma.user.findUnique.mockResolvedValueOnce(null);
    prisma.user.findFirst.mockResolvedValueOnce({
      id: 9, email: 'super@prosuma.ci', role: 'SUPERADMIN', roles: ['SUPERADMIN'], teamId: null,
    });
    await executeScheduledTask(recurringTask());
    expect(prisma.user.findFirst).toHaveBeenCalled();
    expect(sendTicketReportEmail).toHaveBeenCalledWith(expect.objectContaining({
      user: expect.objectContaining({ email: 'super@prosuma.ci' }),
    }));
  });
});

describe('runDueScheduledTasks', () => {
  it('exécute les tâches échues et purge l\'historique ancien', async () => {
    prisma.scheduledTask.findMany.mockResolvedValueOnce([{
      id: 5,
      type: 'TICKET_EXPORT',
      isActive: true,
      scheduleType: 'RECURRING',
      recurrence: 'DAILY',
      timeOfDay: '08:00',
      timezone: 'Africa/Abidjan',
      createdById: 1,
      config: normalizeTaskConfig(baseInput.config),
    }]);
    const stats = await runDueScheduledTasks();
    expect(stats).toEqual({ executedCount: 1, successCount: 1, errorCount: 0 });
    expect(prisma.scheduledTaskRun.deleteMany).toHaveBeenCalled();
  });

  it('compte les échecs sans interrompre les autres tâches', async () => {
    const task = {
      id: 6,
      type: 'TICKET_EXPORT',
      isActive: true,
      scheduleType: 'RECURRING',
      recurrence: 'DAILY',
      timeOfDay: '08:00',
      timezone: 'Africa/Abidjan',
      createdById: 1,
      config: normalizeTaskConfig(baseInput.config),
    };
    prisma.scheduledTask.findMany.mockResolvedValueOnce([task]);
    sendTicketReportEmail.mockRejectedValueOnce(new Error('boom'));
    const stats = await runDueScheduledTasks();
    expect(stats.errorCount).toBe(1);
    expect(stats.successCount).toBe(0);
  });
});

describe('CRUD', () => {
  it('crée une tâche en calculant nextRunAt', async () => {
    const task = await createScheduledTask(baseInput, { sub: 1 });
    expect(prisma.scheduledTask.create).toHaveBeenCalled();
    const data = prisma.scheduledTask.create.mock.calls[0][0].data;
    expect(data.createdById).toBe(1);
    expect(data.nextRunAt).toBeInstanceOf(Date);
    expect(task.name).toBe('Export hebdo');
  });

  it('recalcule nextRunAt uniquement quand la planification change', async () => {
    const existing = {
      id: 7,
      ...normalizeScheduledTaskInput(baseInput),
      config: normalizeTaskConfig(baseInput.config),
      nextRunAt: new Date('2026-12-21T08:00:00Z'),
    };
    prisma.scheduledTask.findUnique.mockResolvedValueOnce(existing);
    await updateScheduledTask(7, { name: 'Renommée' });
    let data = prisma.scheduledTask.update.mock.calls[0][0].data;
    expect(data.nextRunAt).toBeUndefined();

    jest.clearAllMocks();
    prisma.scheduledTask.findUnique.mockResolvedValueOnce(existing);
    prisma.scheduledTask.update.mockImplementation(async ({ where, data: d }) => ({ id: where.id, ...d }));
    await updateScheduledTask(7, { timeOfDay: '09:30' });
    data = prisma.scheduledTask.update.mock.calls[0][0].data;
    expect(data.nextRunAt).toBeInstanceOf(Date);
    expect(data.timeOfDay).toBe('09:30');
  });

  it('retourne 404 sur une tâche introuvable', async () => {
    prisma.scheduledTask.findUnique.mockResolvedValueOnce(null);
    await expect(updateScheduledTask(999, { name: 'x' })).rejects.toMatchObject({ status: 404 });
  });
});
