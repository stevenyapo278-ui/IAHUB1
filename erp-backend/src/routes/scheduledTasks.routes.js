const express = require('express');
const { authenticate } = require('../middleware/auth');
const { hasPermission } = require('../middleware/permissions');
const { auditLog } = require('../services/auditLogService');
const {
  normalizeScheduledTaskInput,
  getUpcomingRuns,
  ValidationError,
  listScheduledTasks,
  createScheduledTask,
  updateScheduledTask,
  deleteScheduledTask,
  listTaskRuns,
  runScheduledTaskNow,
} = require('../services/scheduledTaskService');

const router = express.Router();
router.use(authenticate);
// Gestion des envois planifiés : accessible aux profils qui gèrent l'automatisation
// ou les tickets (la vue Tickets ouvre ce volet à tous ceux qui peuvent exporter).
router.use(async (req, res, next) => {
  try {
    const allowed = (await hasPermission(req.user, 'automation.manage'))
      || (await hasPermission(req.user, 'tickets.manage'));
    if (allowed) return next();
    return res.status(403).json({ error: 'Accès refusé' });
  } catch (err) {
    return next(err);
  }
});

function actorFrom(req) {
  const id = Number(req.user?.sub);
  return {
    id: Number.isInteger(id) ? id : null,
    email: req.user?.email || null,
  };
}

function handleError(res, err) {
  if (err instanceof ValidationError) {
    return res.status(400).json({ error: err.message, details: err.details || [] });
  }
  const status = Number(err?.status) || 500;
  if (status >= 500) console.error('[scheduledTasks]', err);
  return res.status(status).json({ error: err?.message || 'Erreur serveur' });
}

// Liste des tâches planifiées + les prochaines occurrences.
router.get('/', async (req, res) => {
  try {
    const tasks = await listScheduledTasks();
    return res.json(tasks.map((task) => ({
      ...task,
      upcomingRuns: getUpcomingRuns(task, new Date(), 3).map((d) => d.toISOString()),
    })));
  } catch (err) {
    return handleError(res, err);
  }
});

// Aperçu des prochaines occurrences pour une planification (avant enregistrement).
router.post('/preview', (req, res) => {
  try {
    const normalized = normalizeScheduledTaskInput({
      ...req.body,
      name: req.body?.name || 'Aperçu',
      config: req.body?.config || { recipients: ['apercu@example.com'] },
    });
    return res.json({
      nextRunAt: getUpcomingRuns(normalized, new Date(), 1)[0] || null,
      upcomingRuns: getUpcomingRuns(normalized, new Date(), 5).map((d) => d.toISOString()),
    });
  } catch (err) {
    return handleError(res, err);
  }
});

router.post('/', async (req, res) => {
  try {
    const task = await createScheduledTask(req.body, req.user);
    await auditLog('SCHEDULED_TASK_CREATED', {
      actor: actorFrom(req),
      targetType: 'ScheduledTask',
      targetId: task.id,
      targetLabel: task.name,
      metadata: { scheduleType: task.scheduleType, recurrence: task.recurrence },
    });
    return res.status(201).json({ ...task, upcomingRuns: getUpcomingRuns(task, new Date(), 3).map((d) => d.toISOString()) });
  } catch (err) {
    return handleError(res, err);
  }
});

router.put('/:id', async (req, res) => {
  try {
    const task = await updateScheduledTask(req.params.id, req.body);
    await auditLog('SCHEDULED_TASK_UPDATED', {
      actor: actorFrom(req),
      targetType: 'ScheduledTask',
      targetId: task.id,
      targetLabel: task.name,
      metadata: { isActive: task.isActive },
    });
    return res.json({ ...task, upcomingRuns: getUpcomingRuns(task, new Date(), 3).map((d) => d.toISOString()) });
  } catch (err) {
    return handleError(res, err);
  }
});

// Bascule rapide activé / désactivé.
router.patch('/:id/toggle', async (req, res) => {
  try {
    const current = await listScheduledTasks();
    const existing = current.find((task) => String(task.id) === String(req.params.id));
    if (!existing) return res.status(404).json({ error: 'Tâche introuvable' });
    const nextActive = typeof req.body?.isActive === 'boolean' ? req.body.isActive : !existing.isActive;
    const task = await updateScheduledTask(req.params.id, { isActive: nextActive });
    return res.json({ ...task, upcomingRuns: getUpcomingRuns(task, new Date(), 3).map((d) => d.toISOString()) });
  } catch (err) {
    return handleError(res, err);
  }
});

router.delete('/:id', async (req, res) => {
  try {
    const result = await deleteScheduledTask(req.params.id);
    await auditLog('SCHEDULED_TASK_DELETED', {
      actor: actorFrom(req),
      targetType: 'ScheduledTask',
      targetId: result.id,
    });
    return res.json({ ok: true, id: result.id });
  } catch (err) {
    return handleError(res, err);
  }
});

router.get('/:id/runs', async (req, res) => {
  try {
    const runs = await listTaskRuns(req.params.id, req.query.limit);
    return res.json(runs);
  } catch (err) {
    return handleError(res, err);
  }
});

// Exécution immédiate, sans attendre la planification. Ne modifie pas nextRunAt
// pour une tâche récurrente, mais désactive une tâche ponctuelle après succès.
router.post('/:id/run', async (req, res) => {
  try {
    const result = await runScheduledTaskNow(req.params.id);
    await auditLog('SCHEDULED_TASK_RUN', {
      actor: actorFrom(req),
      targetType: 'ScheduledTask',
      targetId: result.task.id,
      targetLabel: result.task.name,
      metadata: { status: result.status, ticketCount: result.ticketCount },
    });
    return res.json(result);
  } catch (err) {
    return handleError(res, err);
  }
});

module.exports = router;
