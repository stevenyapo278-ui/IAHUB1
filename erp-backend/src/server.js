require('dotenv').config();
const app = require('./app');
const http = require('http');
const https = require('https');
const fs = require('fs');
const { initSocket } = require('./utils/socket');
const { setupVoiceLive } = require('./routes/voiceLive.routes');
const { syncAllProviders } = require('./utils/modelSync');
const { runEmailPipeline } = require('./services/emailPipeline');
const { getSystemSettings } = require('./services/systemSettings');
const { runDraftReminderScheduler } = require('./services/draftReminderScheduler');
const { runReminderScheduler } = require('./services/reminderScheduler');
const { runTechnicianReminderScheduler } = require('./services/technicianReminderScheduler');
const { processApprovalReminders } = require('./services/approvalReminderScheduler');
const { checkAndSendDailySummary } = require('./services/dailySummary');
const { runSolvedAutoCloseScheduler } = require('./services/solvedAutoCloseScheduler');
const { withHealthTracking } = require('./services/schedulerHealth');
const { seedPermissionGroups } = require('./services/permissionGroupSeeder');
const { runSlaMonitor, realignSlaWithApproval } = require('./services/slaService');
const { runDueDateMonitor } = require('./services/dueDateService');
const { maybeGenerateWeeklyReport } = require('./services/aiWeeklyReportScheduler');
const { retryPendingBudibase } = require('./services/accountProvisioning');
const { logger } = require('./utils/logger');
const { cleanupExpiredAuthSessions } = require('./utils/authSession');
const { refreshSessionPolicy } = require('./services/sessionPolicy');
const prisma = require('./prismaClient');

// Validation des variables d'environnement critiques au démarrage
const REQUIRED_ENV_VARS = ['JWT_SECRET', 'DATABASE_URL'];
const missing = REQUIRED_ENV_VARS.filter((v) => !process.env[v]);
if (missing.length > 0) {
  logger.error(`Variables d'environnement manquantes : ${missing.join(', ')}`);
  logger.error('Copiez .env.example vers .env et remplissez les valeurs requises.');
  process.exit(1);
}

const PORT = process.env.PORT || 4000;

// Vérifications supplémentaires non-bloquantes
if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 16) {
  logger.warn('JWT_SECRET est court (< 16 caractères) — utilisez une chaîne longue et aléatoire en production.');
}
if (process.env.CORS_ORIGIN === '*') {
  logger.warn('CORS_ORIGIN=* — restreignez ceci en production pour des raisons de sécurité.');
}
// Chiffrement des secrets en base : sans clé valide, les secrets restent en clair.
if (!process.env.SECRETS_ENCRYPTION_KEY) {
  logger.warn('SECRETS_ENCRYPTION_KEY absent — les clés API/tokens GLPI sont stockés en clair. Définissez la variable puis lancez scripts/encryptSecrets.js.');
} else {
  try {
    require('./utils/secretsCrypto').isEncryptionEnabled();
  } catch (err) {
    logger.error(`SECRETS_ENCRYPTION_KEY invalide : ${err.message}`);
    process.exit(1);
  }
}
const FALLBACK_CHECK_DELAY_MS = 60 * 1000; // si l'intervalle configuré est 0 (désactivé), on revérifie le réglage chaque minute
const DRAFT_REMINDER_CHECK_INTERVAL_MS = 5 * 60 * 1000; // vérifie toutes les 5 min quels brouillons dépassent le délai configuré (draftReminderDelayMinutes)
const TICKET_REMINDER_CHECK_INTERVAL_MS = 60 * 60 * 1000; // vérifie toutes les heures quels tickets WAITING_FOR_USER dépassent les délais de ReminderConfig (en jours, donc pas besoin d'une fréquence plus fine)
const APPROVAL_REMINDER_CHECK_INTERVAL_MS = 5 * 60 * 1000; // vérifie toutes les 5 min quels tickets PENDING dépassent le délai d'approbation (approvalReminderMinutes, défaut 30 min)
const TECH_REMINDER_CHECK_INTERVAL_MS = 30 * 60 * 1000; // rappels techniciens : les délais configurés sont en heures (ex. 24 h), une vérification toutes les 30 min suffit
const DAILY_SUMMARY_CHECK_INTERVAL_MS = 60 * 1000; // vérifie chaque minute si l'heure configurée (dailySummaryTime, ex "18:00") est atteinte
const SOLVED_AUTO_CLOSE_CHECK_INTERVAL_MS = 60 * 60 * 1000; // vérifie chaque heure quels tickets SOLVED dépassent le délai de 3 jours

// TLS optionnel : si TLS_CERT_PATH et TLS_KEY_PATH pointent vers des fichiers existants,
// le serveur écoute en HTTPS, sinon il retombe en HTTP (développement local).
const tlsCertPath = process.env.TLS_CERT_PATH;
const tlsKeyPath = process.env.TLS_KEY_PATH;
let server;
let protocol = 'http';
if (tlsCertPath && tlsKeyPath && fs.existsSync(tlsCertPath) && fs.existsSync(tlsKeyPath)) {
  try {
    server = https.createServer(
      { cert: fs.readFileSync(tlsCertPath), key: fs.readFileSync(tlsKeyPath) },
      app
    );
    protocol = 'https';
    logger.info(`HTTPS activé — certificat : ${tlsCertPath}`);
  } catch (err) {
    logger.error(`Impossible de charger le certificat TLS, retour en HTTP : ${err.message}`);
    server = http.createServer(app);
  }
} else {
  server = http.createServer(app);
}
initSocket(server);
setupVoiceLive();

// Charge la politique de session (UI > env > défaut) avant les premières requêtes :
// évite qu'un redémarrage fasse brièvement appliquer l'environnement au lieu du réglage UI.
refreshSessionPolicy().catch((err) => logger.warn(`[Session] Politique non préchargée: ${err.message}`));

server.listen(PORT, () => {
  logger.info(`Backend ERP démarré (${protocol}) sur le port ${PORT}`);
  seedPermissionGroups().catch((err) => logger.error(`[Seeder] Error seeding permission groups: ${err.message}`));
  if (process.env.NODE_ENV === 'production') {
    logger.info(`Frontend attendu sur : ${process.env.FRONTEND_URL || 'http://localhost:' + PORT}`);
  }

  // Recalage one-shot des échéances SLA sur la date d'approbation (le SLA ne court
  // plus depuis la création). Idempotent, décalé pour ne pas ralentir le démarrage.
  setTimeout(() => {
    realignSlaWithApproval()
      .then((r) => {
        if (r.updatedCount > 0) {
          logger.info(`[SLA] ${r.updatedCount} échéance(s) recalée(s) sur la date d'approbation (${r.scannedCount} ticket(s) examiné(s))`);
        }
      })
      .catch((err) => logger.error(`[SLA] Recalage des échéances échoué: ${err.message}`));
  }, 15000);
});

// Lance périodiquement `syncFn`, en relisant à chaque cycle la fréquence configurée via
// `getIntervalSeconds(settings)` (Paramètres > Automatisation > Fréquences de synchronisation).
// Un changement dans l'UI s'applique donc au prochain cycle, sans redémarrer le serveur.
// intervalSeconds <= 0 = synchro auto désactivée pour cette tâche (les boutons manuels restent disponibles).
// Chaque exécution est suivie via withHealthTracking : 3 échecs consécutifs déclenchent un email
// d'alerte aux admins (cooldown 6h), au lieu de ne laisser la trace que dans les logs serveur.
function scheduleSync(name, syncFn, getIntervalSeconds) {
  const trackedSyncFn = withHealthTracking(name, syncFn);
  async function tick() {
    let intervalSeconds = 0;
    try {
      const settings = await getSystemSettings();
      intervalSeconds = getIntervalSeconds(settings);
      if (intervalSeconds > 0) {
        await trackedSyncFn();
      }
    } catch (err) {
      logger.error(`Erreur synchro ${name}:`, { error: err.message, stack: err.stack });
    } finally {
      const nextDelayMs = intervalSeconds > 0 ? intervalSeconds * 1000 : FALLBACK_CHECK_DELAY_MS;
      setTimeout(tick, nextDelayMs);
    }
  }
  tick();
}

scheduleSync('emails entrants', runEmailPipeline, (s) => s.emailSyncIntervalSeconds);
scheduleSync('modèles IA', syncAllProviders, (s) => s.aiModelsSyncIntervalHours * 3600);

// Rejeu des déclarations de comptes applicatifs non synchronisées avec Budibase.
// Fréquence configurable (SystemSettings.accountProvisioningRetrySeconds, 0 = désactivé).
scheduleSync('comptes applicatifs → Budibase', retryPendingBudibase, (s) => s.accountProvisioningRetrySeconds);

// ── Retry automatique des emails DEAD_LETTER (toutes les 30 minutes) ─────────
// Relance les emails en échec définitif : l'erreur initiale était peut-être temporaire
// (provider IA down, rate limit, etc.) et un nouveauessai peut aboutir.
async function retryDeadLetters() {
  try {
    const deadLetters = await require('./prismaClient').incomingEmail.findMany({
      where: { status: 'DEAD_LETTER' },
      orderBy: { receivedAt: 'asc' },
      take: 20, // max 20 par cycle pour ne pas surcharger
    });
    if (deadLetters.length === 0) return;
    console.log(`[server] Retry automatique : ${deadLetters.length} email(s) DEAD_LETTER en cours de relance...`);
    let retried = 0;
    for (const incoming of deadLetters) {
      try {
        const account = await require('./prismaClient').emailAccount.findUnique({ where: { id: incoming.emailAccountId } });
        if (!account) continue;
        const message = {
          id: incoming.graphMessageId,
          from: { emailAddress: { address: incoming.fromEmail, name: incoming.fromName || '' } },
          subject: incoming.subject,
          bodyPreview: incoming.bodyPreview,
          body: { content: incoming.bodyHtml || '' },
          receivedDateTime: incoming.receivedAt?.toISOString?.() || new Date().toISOString(),
          conversationId: incoming.conversationId,
          internetMessageId: incoming.internetMessageId,
          hasAttachments: incoming.hasAttachments,
          toRecipients: (incoming.recipients || []).map(e => ({ emailAddress: { address: e } })),
          ccRecipients: (incoming.ccRecipients || []).map(e => ({ emailAddress: { address: e } })),
          internetMessageHeaders: [],
        };
        await require('./prismaClient').incomingEmail.update({
          where: { id: incoming.id },
          data: { status: 'PROCESSING', error: null, lastError: null, retryCount: 0 },
        });
        const { processMessage } = require('./services/emailPipeline');
        await processMessage(message, account);
        retried++;
      } catch (err) {
        console.error(`[server] Retry auto échoué pour email #${incoming.id}:`, err.message);
      }
    }
    console.log(`[server] Retry DEAD_LETTER terminé : ${retried}/${deadLetters.length} relancé(s)`);
  } catch (err) {
    console.error('[server] Erreur retry DEAD_LETTER:', err.message);
  }
}
scheduleSync('retry DEAD_LETTER', retryDeadLetters, () => 30 * 60); // toutes les 30 min

// ── Backfill RAG des mails ────────────────────────────────────────────────
// Les hooks d'indexation ne couvrent que les mails À PARTIR du déploiement :
// sans ce rattrapage, l'historique Outlook resterait invisible pour MARIE.
// Incrémental (anti-join) : chaque passage prend le prochain lot manquant,
// se termine seul, et ne coûte un appel Embedding que sur du contenu neuf.
async function backfillEmailRagJob() {
  const { backfillEmailRag } = require('./services/emailRagService');
  const stats = await backfillEmailRag({ batchSize: 30 });
  if (stats.emails || stats.messages || stats.failed) {
    console.log(
      `[server] Backfill RAG mails : ${stats.emails} email(s) + ${stats.messages} message(s) indexé(s), ${stats.failed} échec(s)`
    );
  }
  if (stats.reembedded > 0) {
    console.log(`[server] Backfill RAG mails : ${stats.reembedded} chunk(s) ré-embeddé(s)`);
  }
  if (stats.chunksWithoutEmbedding > 0) {
    console.warn(
      `[server] Backfill RAG mails : ${stats.chunksWithoutEmbedding} chunk(s) encore sans embedding — recherche FTS seule (provider IA indisponible à l'indexation ?)`
    );
  }
}
scheduleSync('backfill RAG mails', backfillEmailRagJob, () => 30 * 60); // toutes les 30 min

// ── Backfill extraction / indexation des pièces jointes ────────────────
// Les PJ reçues par mail ou jointes manuellement sont extraites (texte ou OCR
// Vision) puis indexées en pgvector. Ce rattrapage couvre l'historique déjà
// stocké sur disque et les fichiers dont l'extraction a été interrompue.
// Lot volontairement petit : une image = un appel Vision, un chunk = un Embedding.
async function backfillAttachmentIndexJob() {
  const { backfillAttachmentIndex, isAttachmentIndexEnabled } = require('./services/attachmentIndexer');
  // Indexation suspendue depuis Paramètres > Automatisation : on ne consomme ni Vision ni Embedding.
  if (!(await isAttachmentIndexEnabled())) return;
  const stats = await backfillAttachmentIndex({ batchSize: 5 });
  if (stats.done || stats.skipped || stats.errors) {
    console.log(
      `[server] Backfill PJ : ${stats.done} indexée(s) (${stats.chunks} chunk(s)), ` +
      `${stats.skipped} ignorée(s), ${stats.errors} échec(s)`
    );
  }
  if (stats.waitingProvider > 0) {
    console.warn('[server] Backfill PJ : aucun fournisseur Vision actif — images en attente');
  }
}
scheduleSync('backfill indexation PJ', backfillAttachmentIndexJob, () => 10 * 60); // toutes les 10 min

// Annuaire Active Directory : reflète les utilisateurs AD dans IA Hub toutes les
// 10 minutes (création des nouveaux, maj nom complet, désactivation des partants).
// Ne démarre que si le compte de service LDAP est configuré (.env).
const { isLdapSyncConfigured, syncLdapDirectory } = require('./services/ldapDirectory');
if (isLdapSyncConfigured()) {
  scheduleSync('annuaire LDAP', syncLdapDirectory, () => 10 * 60);
} else {
  logger.info('[server] Synchro annuaire LDAP inactive (LDAP_BIND_PASSWORD/LDAP_BASE_DN non configurés)');
}

// Santé des suggestions de clôture : si le taux d'acceptation par la Hotline passe sous 50 %
// sur la fenêtre de 30 jours (3 contrôles consécutifs), alerte email aux admins — la détection
// de résolution IA dérive et chaque faux positif coûte du temps humain.
async function checkClosureSuggestionHealth() {
  const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
  const groups = await prisma.ticketEvent.groupBy({
    by: ['type'],
    where: { createdAt: { gte: since }, type: { in: ['CLOSURE_VALIDATED', 'CLOSURE_REJECTED'] } },
    _count: true,
  });
  const validated = groups.find((g) => g.type === 'CLOSURE_VALIDATED')?._count || 0;
  const rejected = groups.find((g) => g.type === 'CLOSURE_REJECTED')?._count || 0;
  const total = validated + rejected;
  if (total >= 5 && validated / total < 0.5) {
    throw new Error(
      `Taux d'acceptation des clôtures suggérées sous 50 % sur 30 j (${validated}/${total} acceptées). Vérifier la classification IA (prompt analyzeIntent, fournisseur IA).`
    );
  }
}
scheduleSync('santé suggestions de clôture', checkClosureSuggestionHealth, () => 6 * 3600);

// Moteur SLA (outil de ticketing) : détecte les dépassements de délai de réponse des tickets
// actifs et notifie (socket + notification persistée + email au technicien assigné).
// Fréquence configurable dans Paramètres > Automatisation (slaMonitorIntervalSeconds, 0 = désactivé).
scheduleSync('SLA', runSlaMonitor, (s) => s.slaMonitorIntervalSeconds);

// Échéances manuelles des tickets (dueDate) : détecte les échéances dépassées et notifie
// (socket + notification persistée + email au technicien). Fréquence configurable dans
// Paramètres > Automatisation (dueDateMonitorIntervalSeconds, 0 = désactivé).
scheduleSync('échéances tickets', runDueDateMonitor, (s) => s.dueDateMonitorIntervalSeconds);

// Rapport hebdomadaire d'apprentissage IA (page /ai-weekly-reports). Tick toutes les
// 30 min : le service ne génère que si la config l'active (aiWeeklyAutoEnabled) et si le
// jour/heure configurés sont atteints ; le dédoublonnage de fenêtre évite les doublons
// quand plusieurs ticks tombent dans la même heure.
scheduleSync('rapport apprentissage IA', maybeGenerateWeeklyReport, () => 30 * 60);

// Relance des brouillons AiEmailDraft en attente (Paramètres > Automatisation > Relance des
// brouillons) — le délai d'attente avant relance est configurable, mais la vérification elle-même
// tourne à fréquence fixe (5 min) : c'est runDraftReminderScheduler qui décide, par brouillon,
// si le délai configuré est dépassé.
const trackedDraftReminder = withHealthTracking('relance brouillons IA', runDraftReminderScheduler);
trackedDraftReminder().catch((err) => logger.error('Erreur relance brouillons IA:', { error: err.message, stack: err.stack }));
setInterval(() => {
  trackedDraftReminder().catch((err) => logger.error('Erreur relance brouillons IA:', { error: err.message, stack: err.stack }));
}, DRAFT_REMINDER_CHECK_INTERVAL_MS);

// Relance des tickets WAITING_FOR_USER selon ReminderConfig (J+2/J+5/J+10/J+15) — moteur déjà
// existant et complet (relance, pré-clôture, clôture auto), mais jusqu'ici jamais déclenché
// automatiquement : seulement via le bouton manuel "Lancer le scheduler" (Paramètres > Automatisation).
const trackedTicketReminder = withHealthTracking('relance tickets en attente', runReminderScheduler);
trackedTicketReminder().catch((err) => logger.error('Erreur relance tickets en attente:', { error: err.message, stack: err.stack }));
setInterval(() => {
  trackedTicketReminder().catch((err) => logger.error('Erreur relance tickets en attente:', { error: err.message, stack: err.stack }));
}, TICKET_REMINDER_CHECK_INTERVAL_MS);

// Rappels techniciens (Paramètres > Automatisation > Rappels techniciens) — email direct
// au technicien assigné (ou à son équipe si le ticket est non assigné) quand un ticket
// ouvert dépasse le délai configuré (ex. 24 h) sans prise en charge. Désactivé par défaut :
// le scheduler se coupe tout seul tant que l'admin n'a pas coché « activé ».
const trackedTechReminder = withHealthTracking('rappel techniciens', runTechnicianReminderScheduler);
trackedTechReminder().catch((err) => logger.error('Erreur rappel techniciens:', { error: err.message, stack: err.stack }));
setInterval(() => {
  trackedTechReminder().catch((err) => logger.error('Erreur rappel techniciens:', { error: err.message, stack: err.stack }));
}, TECH_REMINDER_CHECK_INTERVAL_MS);

// Relance Hotline pour tickets en attente d'approbation (PENDING). La 1re notification part
// IMMÉDIATEMENT à la création du ticket (emailPipeline → notifyNewPendingTicket) ; ce scheduler
// n'envoie que la relance suivante après approvalReminderMinutes (défaut 30 min, réglage avancé).
const trackedApprovalReminder = withHealthTracking('relance approbation Hotline', processApprovalReminders);
setInterval(() => {
  trackedApprovalReminder().catch((err) => logger.error('Erreur relance approbation Hotline:', { error: err.message, stack: err.stack }));
}, APPROVAL_REMINDER_CHECK_INTERVAL_MS);

// Récapitulatif quotidien des tickets ouverts (Paramètres > Automatisation > Récapitulatif
// quotidien) — vérifie chaque minute si l'heure configurée est atteinte, ne déclenche l'envoi
// qu'une fois par jour (dailySummaryLastSentDate empêche les renvois si le serveur tourne plus
// d'une minute pendant l'heure cible, ou redémarre le même jour après l'heure prévue).
const trackedDailySummary = withHealthTracking('récapitulatif quotidien', checkAndSendDailySummary);
setInterval(() => {
  trackedDailySummary().catch((err) => logger.error('Erreur récapitulatif quotidien:', { error: err.message, stack: err.stack }));
}, DAILY_SUMMARY_CHECK_INTERVAL_MS);

// Récapitulatif tickets ouverts pour les observateurs — vérifie chaque minute
const { sendObserverSummary } = require('./services/observerSummary');
const trackedObserverSummary = withHealthTracking('récapitulatif observateurs', sendObserverSummary);
setInterval(() => {
  trackedObserverSummary().catch((err) => logger.error('Erreur récapitulatif observateurs:', { error: err.message, stack: err.stack }));
}, DAILY_SUMMARY_CHECK_INTERVAL_MS);

// Fermeture automatique des tickets SOLVED depuis 3 jours → CLOSED
const trackedSolvedAutoClose = withHealthTracking('fermeture auto tickets résolus', runSolvedAutoCloseScheduler);
trackedSolvedAutoClose().catch((err) => logger.error('Erreur fermeture auto tickets résolus:', { error: err.message, stack: err.stack }));
setInterval(() => {
  trackedSolvedAutoClose().catch((err) => logger.error('Erreur fermeture auto tickets résolus:', { error: err.message, stack: err.stack }));
}, SOLVED_AUTO_CLOSE_CHECK_INTERVAL_MS);

// Purge des sessions expirées/révoquées et des tokens de reset utilisés/expirés.
// Sans ça, AuthSession et PasswordResetToken grossissent indéfiniment.
const AUTH_CLEANUP_INTERVAL_MS = 6 * 60 * 60 * 1000; // toutes les 6 h
const trackedAuthCleanup = withHealthTracking('purge sessions expirées', cleanupExpiredAuthSessions);
trackedAuthCleanup().catch((err) => logger.error('Erreur purge sessions expirées:', { error: err.message, stack: err.stack }));
setInterval(() => {
  trackedAuthCleanup().catch((err) => logger.error('Erreur purge sessions expirées:', { error: err.message, stack: err.stack }));
}, AUTH_CLEANUP_INTERVAL_MS);

// Purge du journal d'idempotence (clés d'actions externes expirées). Même cadence que
// la purge d'authentification : les enregistrements vivent 7 jours par défaut.
const { cleanupExpiredIdempotency } = require('./services/idempotency');
const trackedIdempotencyCleanup = withHealthTracking('purge journal idempotence', cleanupExpiredIdempotency);
trackedIdempotencyCleanup().catch((err) => logger.error('Erreur purge idempotence:', { error: err.message, stack: err.stack }));
setInterval(() => {
  trackedIdempotencyCleanup().catch((err) => logger.error('Erreur purge idempotence:', { error: err.message, stack: err.stack }));
}, AUTH_CLEANUP_INTERVAL_MS);

// ── Tâches planifiées (Paramètres > Tâches planifiées) ───────────────────────
// Envoi récurrent ou ponctuel d'extractions de tickets (et futurs types de tâches).
// Vérification toutes les 30 s : chaque tâche porte son propre nextRunAt calculé
// dans son fuseau horaire ; une tâche n'est exécutée que si nextRunAt <= maintenant.
const { runDueScheduledTasks } = require('./services/scheduledTaskService');
const SCHEDULED_TASKS_CHECK_INTERVAL_MS = 30 * 1000;
let scheduledTasksRunning = false;
const trackedScheduledTasks = withHealthTracking('tâches planifiées', async () => {
  if (scheduledTasksRunning) return;
  scheduledTasksRunning = true;
  try {
    await runDueScheduledTasks();
  } finally {
    scheduledTasksRunning = false;
  }
});
trackedScheduledTasks().catch((err) => logger.error('Erreur tâches planifiées:', { error: err.message, stack: err.stack }));
setInterval(() => {
  trackedScheduledTasks().catch((err) => logger.error('Erreur tâches planifiées:', { error: err.message, stack: err.stack }));
}, SCHEDULED_TASKS_CHECK_INTERVAL_MS);
