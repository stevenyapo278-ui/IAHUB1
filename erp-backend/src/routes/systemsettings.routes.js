const express = require('express');
const fs = require('fs');
const path = require('path');
const multer = require('multer');
const { body, validationResult } = require('express-validator');
const prisma = require('../prismaClient');
const { authenticate } = require('../middleware/auth');
const { requirePermission, requireSuperAdmin } = require('../middleware/permissions');
const { sendDailySummary } = require('../services/dailySummary');
const { runSolvedAutoCloseScheduler } = require('../services/solvedAutoCloseScheduler');
const { resolveBackendUrl, resolveFrontendUrl } = require('../services/systemSettings');
const {
  PROVIDER_IDS,
  isValidTileUrl,
  listMapProviders,
  normalizeProvider,
  resolveMapTiles,
} = require('../services/mapTiles');
const {
  PROVIDER_IDS: ROUTING_PROVIDER_IDS,
  listRoutingProviders,
  normalizeRoutingProvider,
  resolveRouting,
} = require('../services/routingService');
const { auditLog } = require('../services/auditLogService');
const { validateUpload } = require('../utils/security');
const cacheStore = require('../services/cacheStore');
const { EMAIL_TEMPLATE_REGISTRY } = require('../services/emailTemplateRegistry');
const { getTemplateOverride } = require('../services/emailTemplates');
const { buildTemplateSample } = require('../services/emailTemplateSamples');
const { invalidatePolicyCache } = require('../services/toolPolicy');
const { closeAllVoiceSessions } = require('./voiceLive.routes');
const { parseSlaAdvanced } = require('../services/slaService');

const router = express.Router();
router.use(authenticate);

const LOGO_UPLOAD_DIR = path.join('uploads', 'signature-logo');
fs.mkdirSync(LOGO_UPLOAD_DIR, { recursive: true });

const logoUpload = multer({
  storage: multer.diskStorage({
    destination: LOGO_UPLOAD_DIR,
    filename: (req, file, cb) => cb(null, `logo-${Date.now()}${path.extname(file.originalname)}`),
  }),
  limits: { fileSize: 2 * 1024 * 1024 }, // 2 Mo max
  fileFilter: (req, file, cb) => {
    if (!['image/png', 'image/jpeg', 'image/gif', 'image/svg+xml', 'image/webp'].includes(file.mimetype)) {
      return cb(new Error('Format d\'image non supporté'));
    }
    return cb(null, true);
  },
});

async function getOrCreateSettings() {
  try {
    let settings = await prisma.systemSettings.findUnique({ where: { id: 1 } });
    if (!settings) {
      settings = await prisma.systemSettings.create({ data: { id: 1 } });
    }
    return settings;
  } catch (err) {
    console.error('[systemsettings] Erreur lecture SystemSettings:', err.message);
    return {
      id: 1,
      autoSendAiEmails: false,
      enableFewShotTriage: true,
      emailApprovalEnabled: true,
      emailAcknowledgementEnabled: true,
    };
  }
}

router.get('/', async (req, res) => {
  const settings = await getOrCreateSettings();
  return res.json(settings);
});

// Upload du logo de signature email : sauvegarde le fichier sur disque (persistant via volume Docker)
// et stocke son URL absolue sur SystemSettings, pour qu'elle reste résolvable depuis la boîte mail
// du destinataire (pas seulement depuis le navigateur de l'admin). L'URL de base utilisée vient du
// réglage UI "URL du serveur" si configuré, sinon de BACKEND_URL, sinon localhost.
router.post(
  '/signature-logo',
  requirePermission('automation.manage', ['ADMIN']),
  logoUpload.array('logo', 10),
  async (req, res) => {
    if (!req.files?.length) return res.status(400).json({ error: 'Aucun fichier reçu' });

    // Valider que chaque fichier n'est pas dangereux
    for (const file of req.files) {
      const validation = validateUpload(file.originalname, file.mimetype, 'logo');
      if (!validation.valid) {
        return res.status(400).json({ error: validation.error });
      }
    }

    const settings = await getOrCreateSettings();
    const backendUrl = resolveBackendUrl(settings);
    // Chaîne la/les nouvelle(s) image(s) à la liste existante (max 10) au lieu de remplacer :
    // l'admin construit sa signature image par image. Même paramétrage de hauteur pour les
    // nouvelles images que le réglage global (l'ajustement fin reste possible image par image).
    const existing = Array.isArray(settings.signatureLogos) ? settings.signatureLogos : [];
    const defaultsHeight = settings.signatureLogoHeight || 60;
    const added = req.files.map((file) => ({
      url: `${backendUrl}/uploads/signature-logo/${file.filename}`,
      height: defaultsHeight,
    }));
    const signatureLogos = [...existing, ...added].slice(-10);

    const updated = await prisma.systemSettings.update({ where: { id: 1 }, data: { signatureLogos, signatureLogoUrl: signatureLogos[0]?.url || null } });
    return res.json(updated);
  }
);

// ── Favicon de l'onglet navigateur (Paramètres > Apparence, SUPERADMIN) ──────
// Le fichier est stocké sur disque (volume Docker persistant) et son URL absolue est
// enregistrée dans SystemSettings.faviconUrl : elle est ainsi servie à tous les
// utilisateurs (GET /api/system-settings) et à la page de connexion (GET /api/auth/login-theme).
const FAVICON_UPLOAD_DIR = path.join('uploads', 'favicon');
fs.mkdirSync(FAVICON_UPLOAD_DIR, { recursive: true });

const faviconUpload = multer({
  storage: multer.diskStorage({
    destination: FAVICON_UPLOAD_DIR,
    filename: (req, file, cb) => cb(null, `favicon-${Date.now()}${path.extname(file.originalname).toLowerCase()}`),
  }),
  limits: { fileSize: 1024 * 1024 }, // 1 Mo max — une favicon reste une petite image
  fileFilter: (req, file, cb) => {
    if (!['image/png', 'image/jpeg', 'image/gif', 'image/svg+xml', 'image/webp'].includes(file.mimetype)) {
      return cb(new Error('Format d\'image non supporté'));
    }
    return cb(null, true);
  },
});

// Supprime du disque l'ancienne favicon si elle a été uploadée par l'application
// (on ne touche jamais à une URL externe).
function deletePreviousFavicon(faviconUrl) {
  const previous = String(faviconUrl || '');
  if (!previous.includes('/uploads/favicon/')) return;
  const filename = path.basename(previous.split('?')[0]);
  if (!filename) return;
  // unlink asynchrone : le remplacement de la favicon ne doit pas échouer sur un fichier déjà absent
  fs.unlink(path.join(FAVICON_UPLOAD_DIR, filename), () => {});
}

router.post('/favicon', requireSuperAdmin, faviconUpload.single('favicon'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Aucun fichier reçu' });

  const validation = validateUpload(req.file.originalname, req.file.mimetype, 'logo');
  if (!validation.valid) {
    fs.unlink(req.file.path, () => {});
    return res.status(400).json({ error: validation.error });
  }

  const settings = await getOrCreateSettings();
  const backendUrl = resolveBackendUrl(settings);
  const faviconUrl = `${backendUrl}/uploads/favicon/${req.file.filename}`;

  const updated = await prisma.systemSettings.update({ where: { id: 1 }, data: { faviconUrl } });
  deletePreviousFavicon(settings.faviconUrl);
  cacheStore.clear('GET /api/system-settings');

  auditLog('FAVICON_UPDATED', {
    actor: req.user,
    targetType: 'SystemSettings',
    targetId: 1,
    targetLabel: 'Favicon',
    metadata: { faviconUrl },
  }).catch(() => {});

  return res.json(updated);
});

// Retour à la favicon par défaut (/vite.svg)
router.delete('/favicon', requireSuperAdmin, async (req, res) => {
  const settings = await getOrCreateSettings();
  const updated = await prisma.systemSettings.update({ where: { id: 1 }, data: { faviconUrl: null } });
  deletePreviousFavicon(settings.faviconUrl);
  cacheStore.clear('GET /api/system-settings');

  auditLog('FAVICON_RESET', {
    actor: req.user,
    targetType: 'SystemSettings',
    targetId: 1,
    targetLabel: 'Favicon',
  }).catch(() => {});

  return res.json(updated);
});

// Recharge la liste complète des images de signature (PATCH / avec signatureLogos = [...]).
// Validation stricte : tableau de { url: string, height: int 16-200 }, max 10 entrées — jamais
// de confiance aveugle en un payload admin (le endpoint est réservé ADMIN, mais on reste propre).
function normalizeSignatureLogos(raw) {
  if (!Array.isArray(raw)) return null;
  const cleaned = raw
    .filter((l) => l && typeof l === 'object' && typeof l.url === 'string' && l.url.trim() !== '')
    .map((l) => ({
      url: l.url.trim(),
      height: Number.isFinite(Number(l.height)) && Number(l.height) >= 16 && Number(l.height) <= 200 ? Math.round(Number(l.height)) : 60,
    }))
    .slice(0, 10);
  return cleaned;
}

// ── Module « Création de comptes applicatifs » ─────────────────────────────
// Activation strictement réservée au SUPERADMIN (pas de délégation par permission) :
// c'est ce toggle qui décide si un technicien peut clôturer un ticket sans déclarer
// les comptes créés. Séparé du PATCH global pour ne pas l'exposer aux ADMIN.
router.patch(
  '/account-provisioning',
  requireSuperAdmin,
  [
    body('accountProvisioningEnabled').optional().isBoolean(),
    body('accountProvisioningAiPrefill').optional().isBoolean(),
    body('accountProvisioningRetrySeconds').optional().isInt({ min: 0, max: 86400 }),
  ],
  async (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ errors: errors.array() });

    await getOrCreateSettings();

    const data = {};
    if (req.body.accountProvisioningEnabled !== undefined) data.accountProvisioningEnabled = req.body.accountProvisioningEnabled;
    if (req.body.accountProvisioningAiPrefill !== undefined) data.accountProvisioningAiPrefill = req.body.accountProvisioningAiPrefill;
    if (req.body.accountProvisioningRetrySeconds !== undefined) data.accountProvisioningRetrySeconds = req.body.accountProvisioningRetrySeconds;

    if (Object.keys(data).length === 0) {
      return res.status(400).json({ error: 'Aucun réglage à mettre à jour.' });
    }

    const updated = await prisma.systemSettings.update({ where: { id: 1 }, data });
    cacheStore.clear();
    auditLog('ACCOUNT_PROVISIONING_SETTINGS_UPDATED', {
      actor: req.user,
      targetType: 'SystemSettings',
      targetId: 1,
      targetLabel: 'Module comptes applicatifs',
      metadata: { changedFields: Object.keys(data), values: data },
    }).catch(() => {});

    return res.json(updated);
  }
);

router.patch(
  '/',
  requirePermission('automation.manage', ['ADMIN']),
  [
    body('draftReminderEnabled').optional().isBoolean(),
    body('draftReminderDelayMinutes').optional().isInt({ min: 1, max: 1440 }),
    body('draftReminderExcludeEmails').optional().isArray(),
    body('draftReminderExcludeEmails.*').optional().isEmail(),
    body('enableFewShotTriage').optional().isBoolean(),
    body('acknowledgementMessage').optional({ nullable: true }).isString().isLength({ max: 2000 }),
    body('acknowledgementOffHoursMessage').optional({ nullable: true }).isString().isLength({ max: 2000 }),
    body('acknowledgementBusinessHoursEnabled').optional().isBoolean(),
    body('acknowledgementBusinessDays').optional().isArray(),
    body('acknowledgementBusinessDays.*').optional().isInt({ min: 0, max: 6 }),
    body('acknowledgementBusinessStartTime').optional().matches(/^([01]\d|2[0-3]):([0-5]\d)$/),
    body('acknowledgementBusinessEndTime').optional().matches(/^([01]\d|2[0-3]):([0-5]\d)$/),
    body('emailSignature').optional({ nullable: true }).isString().isLength({ max: 2000 }),
    body('signatureLogoUrl').optional({ nullable: true }).isString(),
    body('signatureLogoHeight').optional().isInt({ min: 16, max: 200 }),
    body('signatureLogos').optional({ nullable: true }).isArray({ max: 10 }),
    body('dailySummaryEnabled').optional().isBoolean(),
    body('dailySummaryTime').optional().matches(/^([01]\d|2[0-3]):([0-5]\d)$/),
    body('dailySummaryRecipients').optional().isArray(),
    body('dailySummaryRecipients.*').optional().isEmail(),
    body('ticketCreationEmailEnabled').optional().isBoolean(),
    body('ticketCreationEmailRecipients').optional().isArray(),
    body('ticketCreationEmailRecipients.*').optional().isEmail(),
    body('notifyTechnicianOnAssignment').optional().isBoolean(),
    body('emailFailureNotificationEmail').optional({ nullable: true }).isEmail(),
    body('emailFailureNotificationRecipients').optional().isArray(),
    body('emailFailureNotificationRecipients.*').optional().isEmail(),
    body('slaHours').optional().isObject(),
    body('slaAdvancedConfig').optional({ nullable: true }).isObject(),
    body('slaMonitorIntervalSeconds').optional().isInt({ min: 0, max: 3600 }),
    body('enableAutoCreateSkills').optional().isBoolean(),
    body('emailAcknowledgementEnabled').optional().isBoolean(),
    body('emailKnownIncidentEnabled').optional().isBoolean(),
    body('emailAssignmentEnabled').optional().isBoolean(),
    body('emailSlaBreachEnabled').optional().isBoolean(),
    body('emailDueDateBreachEnabled').optional().isBoolean(),
    body('emailStatusChangeEnabled').optional().isBoolean(),
    body('emailResolvedEnabled').optional().isBoolean(),
    body('emailEscalationEnabled').optional().isBoolean(),
    body('emailMajorIncidentResolvedEnabled').optional().isBoolean(),
    body('emailApprovalEnabled').optional().isBoolean(),
    body('solvedAutoCloseDays').optional().isInt({ min: 0, max: 365 }),
    body('observerSummaryEnabled').optional().isBoolean(),
    body('observerSummaryDay').optional().isInt({ min: 0, max: 6 }),
    body('observerSummaryTime').optional().matches(/^([01]\d|2[0-3]):([0-5]\d)$/),
    body('aiEnabled').optional().isBoolean(),
    body('aiDailyTokenBudget').optional().isInt({ min: 0, max: 100000000 }),
    body('aiTokenAlertThreshold').optional().isFloat({ min: 0, max: 1 }),
    body('aiTokenAlertRecipients').optional().isArray(),
    body('aiTokenAlertRecipients.*').optional().isEmail(),
    body('aiWritesEnabled').optional().isBoolean(),
    body('aiDisabledTools').optional().isArray({ max: 100 }),
    body('aiDisabledTools.*').optional().isString().isLength({ min: 1, max: 100 }).matches(/^[a-z0-9_]+$/),
    body('voiceAiModelId').optional({ nullable: true }).isInt(),
    body('intentAiModelId').optional({ nullable: true }).isInt(),
    body('summaryAiModelId').optional({ nullable: true }).isInt(),
  ],
  async (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ errors: errors.array() });

    await getOrCreateSettings();

    const data = {};
    if (req.body.draftReminderEnabled !== undefined) data.draftReminderEnabled = req.body.draftReminderEnabled;
    if (req.body.draftReminderDelayMinutes !== undefined) data.draftReminderDelayMinutes = req.body.draftReminderDelayMinutes;
    if (req.body.draftReminderExcludeEmails !== undefined) data.draftReminderExcludeEmails = req.body.draftReminderExcludeEmails;
    if (req.body.enableFewShotTriage !== undefined) data.enableFewShotTriage = req.body.enableFewShotTriage;
    if (req.body.acknowledgementMessage !== undefined) data.acknowledgementMessage = req.body.acknowledgementMessage || null;
    if (req.body.acknowledgementOffHoursMessage !== undefined) data.acknowledgementOffHoursMessage = req.body.acknowledgementOffHoursMessage || null;
    if (req.body.acknowledgementBusinessHoursEnabled !== undefined) data.acknowledgementBusinessHoursEnabled = req.body.acknowledgementBusinessHoursEnabled;
    if (req.body.acknowledgementBusinessDays !== undefined) data.acknowledgementBusinessDays = req.body.acknowledgementBusinessDays;
    if (req.body.acknowledgementBusinessStartTime !== undefined) data.acknowledgementBusinessStartTime = req.body.acknowledgementBusinessStartTime;
    if (req.body.acknowledgementBusinessEndTime !== undefined) data.acknowledgementBusinessEndTime = req.body.acknowledgementBusinessEndTime;
    if (req.body.emailSignature !== undefined) data.emailSignature = req.body.emailSignature || null;
    if (req.body.signatureLogoUrl !== undefined) data.signatureLogoUrl = req.body.signatureLogoUrl || null;
    if (req.body.signatureLogoHeight !== undefined) data.signatureLogoHeight = req.body.signatureLogoHeight;
    if (req.body.signatureLogos !== undefined) {
      const normalized = normalizeSignatureLogos(req.body.signatureLogos);
      data.signatureLogos = normalized && normalized.length > 0 ? normalized : [];
      // Champ historique unique maintenu en cohérence (1ère image) pour les anciens lecteurs
      data.signatureLogoUrl = data.signatureLogos[0]?.url || null;
    }
    if (req.body.dailySummaryEnabled !== undefined) data.dailySummaryEnabled = req.body.dailySummaryEnabled;
    if (req.body.dailySummaryTime !== undefined) data.dailySummaryTime = req.body.dailySummaryTime;
    if (req.body.dailySummaryRecipients !== undefined) data.dailySummaryRecipients = req.body.dailySummaryRecipients;
    if (req.body.ticketCreationEmailEnabled !== undefined) data.ticketCreationEmailEnabled = req.body.ticketCreationEmailEnabled;
    if (req.body.ticketCreationEmailRecipients !== undefined) data.ticketCreationEmailRecipients = req.body.ticketCreationEmailRecipients;
    if (req.body.notifyTechnicianOnAssignment !== undefined) data.notifyTechnicianOnAssignment = req.body.notifyTechnicianOnAssignment;
    if (req.body.emailFailureNotificationEmail !== undefined) data.emailFailureNotificationEmail = req.body.emailFailureNotificationEmail || null;
    if (req.body.emailFailureNotificationRecipients !== undefined) data.emailFailureNotificationRecipients = req.body.emailFailureNotificationRecipients;
    if (req.body.enableAutoCreateSkills !== undefined) data.enableAutoCreateSkills = req.body.enableAutoCreateSkills;
    if (req.body.slaHours !== undefined) data.slaHours = req.body.slaHours;
    if (req.body.slaAdvancedConfig !== undefined) {
      data.slaAdvancedConfig = req.body.slaAdvancedConfig === null
        ? null
        : parseSlaAdvanced(req.body.slaAdvancedConfig);
    }
    if (req.body.slaMonitorIntervalSeconds !== undefined) data.slaMonitorIntervalSeconds = req.body.slaMonitorIntervalSeconds;
    if (req.body.solvedAutoCloseDays !== undefined) data.solvedAutoCloseDays = req.body.solvedAutoCloseDays;
    if (req.body.emailAcknowledgementEnabled !== undefined) data.emailAcknowledgementEnabled = req.body.emailAcknowledgementEnabled;
    if (req.body.emailKnownIncidentEnabled !== undefined) data.emailKnownIncidentEnabled = req.body.emailKnownIncidentEnabled;
    if (req.body.emailAssignmentEnabled !== undefined) data.emailAssignmentEnabled = req.body.emailAssignmentEnabled;
    if (req.body.emailSlaBreachEnabled !== undefined) data.emailSlaBreachEnabled = req.body.emailSlaBreachEnabled;
    if (req.body.emailDueDateBreachEnabled !== undefined) data.emailDueDateBreachEnabled = req.body.emailDueDateBreachEnabled;
    if (req.body.emailStatusChangeEnabled !== undefined) data.emailStatusChangeEnabled = req.body.emailStatusChangeEnabled;
    if (req.body.emailResolvedEnabled !== undefined) data.emailResolvedEnabled = req.body.emailResolvedEnabled;
    if (req.body.emailEscalationEnabled !== undefined) data.emailEscalationEnabled = req.body.emailEscalationEnabled;
    if (req.body.emailMajorIncidentResolvedEnabled !== undefined) data.emailMajorIncidentResolvedEnabled = req.body.emailMajorIncidentResolvedEnabled;
    if (req.body.emailApprovalEnabled !== undefined) data.emailApprovalEnabled = req.body.emailApprovalEnabled;
    if (req.body.observerSummaryEnabled !== undefined) data.observerSummaryEnabled = req.body.observerSummaryEnabled;
    if (req.body.observerSummaryDay !== undefined) data.observerSummaryDay = req.body.observerSummaryDay;
    if (req.body.observerSummaryTime !== undefined) data.observerSummaryTime = req.body.observerSummaryTime;
    if (req.body.aiEnabled !== undefined) data.aiEnabled = req.body.aiEnabled;
    if (req.body.aiDailyTokenBudget !== undefined) data.aiDailyTokenBudget = req.body.aiDailyTokenBudget;
    if (req.body.aiTokenAlertThreshold !== undefined) data.aiTokenAlertThreshold = req.body.aiTokenAlertThreshold;
    if (req.body.aiTokenAlertRecipients !== undefined) data.aiTokenAlertRecipients = req.body.aiTokenAlertRecipients;
    if (req.body.aiWritesEnabled !== undefined) data.aiWritesEnabled = req.body.aiWritesEnabled;
    if (req.body.aiDisabledTools !== undefined) data.aiDisabledTools = req.body.aiDisabledTools;
    if (req.body.voiceAiModelId !== undefined) data.voiceAiModelId = req.body.voiceAiModelId || null;
    if (req.body.intentAiModelId !== undefined) data.intentAiModelId = req.body.intentAiModelId || null;
    if (req.body.summaryAiModelId !== undefined) data.summaryAiModelId = req.body.summaryAiModelId || null;

    const updated = await prisma.systemSettings.update({ where: { id: 1 }, data });
    cacheStore.clear();
    // La politique d'outils est mise en cache 2 s : on la vide pour que le changement
    // (écritures coupées, outil désactivé) soit pris en compte au tour suivant.
    invalidatePolicyCache();

    auditLog('SYSTEM_SETTINGS_UPDATED', { actor: req.user, targetType: 'SystemSettings', targetId: 1, targetLabel: 'Réglages automatisation', metadata: { changedFields: Object.keys(data) } }).catch(() => {});

    return res.json(updated);
  }
);

// ── Copies de suivi des validations hiérarchiques ───────────────────────────
// Réglage saisi dans Paramètres > Types de demande (permission « tickets.assign »,
// celle qui ouvre l'onglet) : un gestionnaire de types de demande sans la permission
// « Automatisation » voyait le champ mais recevait 403 sur le PATCH global.
// Les adresses sont ajoutées en copie de l'e-mail de demande ET de la notification
// de décision, tous deux dans le même fil de conversation. Plusieurs adresses
// possibles (plafond 20).
const COPY_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
router.patch(
  '/approval-copy',
  requirePermission('tickets.assign', ['ADMIN']),
  [
    body('approvalCopyEmails').optional().isArray({ max: 20 }),
    body('approvalCopyEmails.*').optional().isString(),
    // Ancien champ scalaire conservé en lecture pour compatibilité.
    body('approvalCopyEmail').optional({ nullable: true }).isString(),
  ],
  async (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ errors: errors.array() });

    const rawList = req.body.approvalCopyEmails !== undefined
      ? req.body.approvalCopyEmails
      : (req.body.approvalCopyEmail ? [req.body.approvalCopyEmail] : []);
    const emails = [...new Set(
      (Array.isArray(rawList) ? rawList : [])
        .map((e) => String(e || '').trim().toLowerCase())
        .filter(Boolean)
    )];
    const invalid = emails.filter((e) => !COPY_EMAIL_RE.test(e));
    if (invalid.length > 0) {
      return res.status(400).json({ error: `Adresse e-mail invalide : ${invalid.join(', ')}` });
    }

    await getOrCreateSettings();
    const updated = await prisma.systemSettings.update({
      where: { id: 1 },
      data: { approvalCopyEmails: emails },
    });
    cacheStore.clear();

    auditLog('SYSTEM_SETTINGS_UPDATED', {
      actor: req.user,
      targetType: 'SystemSettings',
      targetId: 1,
      targetLabel: 'Copies des mails de validation',
      metadata: { changedFields: ['approvalCopyEmails'], values: { approvalCopyEmails: emails } },
    }).catch(() => {});

    return res.json(updated);
  }
);

// ── Fond de carte des vues Sorties / Lieux ─────────────────────────────────
// GET ouvert à tout utilisateur authentifié : le navigateur a besoin des URL de
// tuiles pour dessiner la carte (une clé de tuilage est publique par nature).
// PATCH réservé à la permission « Paramètres : Autres intégrations ».
router.get('/map-tiles', async (req, res) => {
  const settings = await getOrCreateSettings();
  return res.json({
    ...resolveMapTiles(settings),
    settings: {
      provider: normalizeProvider(settings.mapTileProvider),
      url: settings.mapTileUrl || '',
      urlDark: settings.mapTileUrlDark || '',
      apiKey: settings.mapTileApiKey || '',
      attribution: settings.mapTileAttribution || '',
    },
    providers: listMapProviders(),
  });
});

router.patch(
  '/map-tiles',
  requirePermission('settings.integrations', ['ADMIN']),
  [
    body('provider').optional().isIn(PROVIDER_IDS),
    body('url').optional({ nullable: true }).isString().isLength({ max: 500 }),
    body('urlDark').optional({ nullable: true }).isString().isLength({ max: 500 }),
    body('apiKey').optional({ nullable: true }).isString().isLength({ max: 300 }),
    body('attribution').optional({ nullable: true }).isString().isLength({ max: 300 }),
  ],
  async (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ errors: errors.array() });

    // Une URL de tuiles doit contenir {z}, {x} et {y} : sans ces marqueurs Leaflet
    // ne peut pas construire les requêtes et la carte reste vide.
    for (const field of ['url', 'urlDark']) {
      const value = req.body[field];
      if (value && !isValidTileUrl(value)) {
        return res.status(400).json({
          error: `URL de tuiles invalide (${field === 'url' ? 'mode clair' : 'mode sombre'}) : elle doit commencer par http(s):// et contenir {z}, {x} et {y}.`,
        });
      }
    }

    await getOrCreateSettings();
    const data = {};
    if (req.body.provider !== undefined) data.mapTileProvider = normalizeProvider(req.body.provider);
    if (req.body.url !== undefined) data.mapTileUrl = req.body.url ? String(req.body.url).trim() : null;
    if (req.body.urlDark !== undefined) data.mapTileUrlDark = req.body.urlDark ? String(req.body.urlDark).trim() : null;
    if (req.body.apiKey !== undefined) data.mapTileApiKey = req.body.apiKey ? String(req.body.apiKey).trim() : null;
    if (req.body.attribution !== undefined) data.mapTileAttribution = req.body.attribution ? String(req.body.attribution).trim() : null;

    const updated = await prisma.systemSettings.update({ where: { id: 1 }, data });
    cacheStore.clear();

    auditLog('MAP_TILES_UPDATED', {
      actor: req.user,
      targetType: 'SystemSettings',
      targetId: 1,
      targetLabel: 'Fond de carte',
      // La clé elle-même n'est jamais journalisée : seulement sa présence.
      metadata: { provider: updated.mapTileProvider, hasKey: Boolean(updated.mapTileApiKey) },
    }).catch(() => {});

    return res.json({
      ...resolveMapTiles(updated),
      settings: {
        provider: normalizeProvider(updated.mapTileProvider),
        url: updated.mapTileUrl || '',
        urlDark: updated.mapTileUrlDark || '',
        apiKey: updated.mapTileApiKey || '',
        attribution: updated.mapTileAttribution || '',
      },
      providers: listMapProviders(),
    });
  }
);

// ── Fournisseur d'itinéraires routiers (vue Sorties) ───────────────────────
// GET ouvert à tout utilisateur authentifié (le planificateur a besoin du
// fournisseur actif). La clé API n'est JAMAIS renvoyée : seulement sa présence.
// PATCH réservé à la permission « Paramètres : Autres intégrations ».
router.get('/routing', async (req, res) => {
  const settings = await getOrCreateSettings();
  const resolved = resolveRouting(settings);
  return res.json({
    ...resolved,
    apiKey: undefined,
    settings: {
      provider: normalizeRoutingProvider(settings.routingProvider),
      baseUrl: settings.routingBaseUrl || '',
      hasKey: Boolean(settings.routingApiKey),
    },
    providers: listRoutingProviders(),
  });
});

router.patch(
  '/routing',
  requirePermission('settings.integrations', ['ADMIN']),
  [
    body('provider').optional().isIn(ROUTING_PROVIDER_IDS),
    body('apiKey').optional({ nullable: true }).isString().isLength({ max: 300 }),
    body('baseUrl').optional({ nullable: true }).isString().isLength({ max: 500 }),
  ],
  async (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ errors: errors.array() });

    if (req.body.baseUrl && !/^https?:\/\//i.test(String(req.body.baseUrl).trim())) {
      return res.status(400).json({ error: 'URL de serveur OSRM invalide : elle doit commencer par http(s)://.' });
    }

    await getOrCreateSettings();
    const data = {};
    if (req.body.provider !== undefined) data.routingProvider = normalizeRoutingProvider(req.body.provider);
    if (req.body.apiKey !== undefined) data.routingApiKey = req.body.apiKey ? String(req.body.apiKey).trim() : null;
    if (req.body.baseUrl !== undefined) data.routingBaseUrl = req.body.baseUrl ? String(req.body.baseUrl).trim() : null;

    const updated = await prisma.systemSettings.update({ where: { id: 1 }, data });
    cacheStore.clear();

    auditLog('ROUTING_UPDATED', {
      actor: req.user,
      targetType: 'SystemSettings',
      targetId: 1,
      targetLabel: 'Itinéraires Sorties',
      // La clé elle-même n'est jamais journalisée : seulement sa présence.
      metadata: { provider: updated.routingProvider, hasKey: Boolean(updated.routingApiKey) },
    }).catch(() => {});

    return res.json({
      ...resolveRouting(updated),
      apiKey: undefined,
      settings: {
        provider: normalizeRoutingProvider(updated.routingProvider),
        baseUrl: updated.routingBaseUrl || '',
        hasKey: Boolean(updated.routingApiKey),
      },
      providers: listRoutingProviders(),
    });
  }
);

// ── Arrêt d'urgence de l'IA (kill switch) ──────────────────────────────────
// Actionnable sans redémarrage : coupe immédiatement tous les appels IA et toutes les
// exécutions d'outils, ferme les sessions vocales en cours et notifie les clients.
// Audité (AI_KILL_SWITCH_ENABLED/DISABLED) — l'activation est un événement de sécurité.
router.get('/ai-kill-switch', async (req, res) => {
  const settings = await getOrCreateSettings();
  return res.json({
    active: settings.aiKillSwitch === true,
    reason: settings.aiKillSwitchReason || null,
    activatedAt: settings.aiKillSwitchAt || null,
    activatedBy: settings.aiKillSwitchBy || null,
    writesEnabled: settings.aiWritesEnabled !== false,
    disabledTools: Array.isArray(settings.aiDisabledTools) ? settings.aiDisabledTools : [],
    dryRun: settings.aiDryRun === true,
    roleTools: settings.aiRoleTools && typeof settings.aiRoleTools === 'object' ? settings.aiRoleTools : null,
    rateLimitPerMinute: Number(settings.aiToolRateLimitPerMinute) || 0,
    dailyQuota: Number(settings.aiToolDailyQuota) || 0,
    confirmationTtlSeconds: Number(settings.aiConfirmationTtlSeconds) || 600,
  });
});

router.post(
  '/ai-kill-switch',
  requirePermission('settings.ai', ['ADMIN']),
  [
    body('enabled').isBoolean(),
    body('reason').optional({ nullable: true }).isString().isLength({ max: 500 }),
  ],
  async (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ errors: errors.array() });

    await getOrCreateSettings();
    const enabled = req.body.enabled === true;
    const reason = req.body.reason ? String(req.body.reason).trim() : null;

    const updated = await prisma.systemSettings.update({
      where: { id: 1 },
      data: {
        aiKillSwitch: enabled,
        aiKillSwitchReason: enabled ? (reason || 'Arrêt d’urgence actionné par un administrateur') : null,
        aiKillSwitchAt: enabled ? new Date() : null,
        aiKillSwitchBy: enabled ? (req.user?.email || null) : null,
      },
    });

    invalidatePolicyCache();
    cacheStore.clear();

    let closedSessions = 0;
    if (enabled) {
      // Coupe les conversations vocales en cours : l'arrêt est immédiat, pas à la fin du tour.
      try {
        closedSessions = closeAllVoiceSessions('kill-switch');
      } catch (err) {
        console.error('[systemsettings] Fermeture des sessions vocales impossible :', err.message);
      }
      try {
        const { getIO } = require('../utils/socket');
        getIO()?.emit('ai:kill-switch', { active: true, reason: updated.aiKillSwitchReason, at: updated.aiKillSwitchAt });
      } catch { /* Socket.IO non initialisé (tests) : sans conséquence */ }
    } else {
      try {
        const { getIO } = require('../utils/socket');
        getIO()?.emit('ai:kill-switch', { active: false });
      } catch { /* idem */ }
    }

    auditLog(enabled ? 'AI_KILL_SWITCH_ENABLED' : 'AI_KILL_SWITCH_DISABLED', {
      actor: req.user,
      targetType: 'SystemSettings',
      targetId: 1,
      targetLabel: 'Arrêt d’urgence IA',
      metadata: { reason: updated.aiKillSwitchReason, closedVoiceSessions: closedSessions },
    }).catch(() => {});

    return res.json({
      active: updated.aiKillSwitch,
      reason: updated.aiKillSwitchReason,
      activatedAt: updated.aiKillSwitchAt,
      activatedBy: updated.aiKillSwitchBy,
      closedVoiceSessions: closedSessions,
    });
  }
);

// Interrupteur des actions d'écriture/externes (l'agent continue d'informer sans agir).
router.post(
  '/ai-writes',
  requirePermission('settings.ai', ['ADMIN']),
  [body('enabled').isBoolean()],
  async (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ errors: errors.array() });

    await getOrCreateSettings();
    const updated = await prisma.systemSettings.update({
      where: { id: 1 },
      data: { aiWritesEnabled: req.body.enabled === true },
    });
    invalidatePolicyCache();
    cacheStore.clear();

    auditLog('AI_WRITES_TOGGLED', {
      actor: req.user,
      targetType: 'SystemSettings',
      targetId: 1,
      targetLabel: 'Actions de l’agent',
      metadata: { enabled: updated.aiWritesEnabled },
    }).catch(() => {});

    return res.json({ writesEnabled: updated.aiWritesEnabled });
  }
);

// Désactivation ciblée d'outils (liste de refus, en plus de la politique par défaut).
router.put(
  '/ai-disabled-tools',
  requirePermission('settings.ai', ['ADMIN']),
  [
    body('tools').isArray({ max: 100 }),
    body('tools.*').isString().isLength({ min: 1, max: 100 }).matches(/^[a-z0-9_]+$/),
  ],
  async (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ errors: errors.array() });

    const { isKnownTool } = require('../services/toolPolicy');
    const unknown = req.body.tools.filter((t) => !isKnownTool(t));
    if (unknown.length > 0) {
      return res.status(400).json({ error: `Outil(s) inconnu(s) : ${unknown.join(', ')}` });
    }

    await getOrCreateSettings();
    const updated = await prisma.systemSettings.update({
      where: { id: 1 },
      data: { aiDisabledTools: [...new Set(req.body.tools)] },
    });
    invalidatePolicyCache();
    cacheStore.clear();

    auditLog('AI_TOOLS_POLICY_UPDATED', {
      actor: req.user,
      targetType: 'SystemSettings',
      targetId: 1,
      targetLabel: 'Outils désactivés',
      metadata: { disabledTools: updated.aiDisabledTools },
    }).catch(() => {});

    return res.json({ disabledTools: updated.aiDisabledTools });
  }
);

// ── Gouvernance avancée des outils IA ──────────────────────────────────────
// Régit : activation des outils par rôle, mode aperçu seul (dry-run), quota
// journalier et débit par minute par utilisateur, durée de vie des confirmations.
// Les réglages sont relus à chaud par toolPolicy (invalidatePolicyCache).
const AI_ROLES = ['SUPERADMIN', 'ADMIN', 'HOTLINE', 'TECHNICIAN', 'REQUESTER'];

function serializeGovernance(settings) {
  return {
    dryRun: settings.aiDryRun === true,
    roleTools: settings.aiRoleTools && typeof settings.aiRoleTools === 'object' ? settings.aiRoleTools : null,
    rateLimitPerMinute: Number(settings.aiToolRateLimitPerMinute) || 0,
    dailyQuota: Number(settings.aiToolDailyQuota) || 0,
    confirmationTtlSeconds: Number(settings.aiConfirmationTtlSeconds) || 600,
  };
}

router.get('/ai-governance', async (req, res) => {
  const { listKnownTools } = require('../services/toolPolicy');
  const settings = await getOrCreateSettings();
  return res.json({
    ...serializeGovernance(settings),
    roles: AI_ROLES,
    tools: listKnownTools().map((t) => ({
      name: t.name,
      kind: t.kind,
      permission: t.permission,
      requiresConfirmation: t.requiresConfirmation,
    })),
  });
});

router.patch(
  '/ai-governance',
  requirePermission('settings.ai', ['ADMIN']),
  [
    body('dryRun').optional().isBoolean(),
    body('roleTools').optional({ nullable: true }),
    body('rateLimitPerMinute').optional().isInt({ min: 0, max: 1000 }),
    body('dailyQuota').optional().isInt({ min: 0, max: 100000 }),
    body('confirmationTtlSeconds').optional().isInt({ min: 30, max: 86400 }),
  ],
  async (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ errors: errors.array() });

    const { isKnownTool } = require('../services/toolPolicy');
    const data = {};

    if (req.body.dryRun !== undefined) data.aiDryRun = req.body.dryRun === true;

    if (req.body.roleTools !== undefined) {
      if (req.body.roleTools === null) {
        data.aiRoleTools = null;
      } else {
        const raw = req.body.roleTools;
        if (typeof raw !== 'object' || Array.isArray(raw)) {
          return res.status(400).json({ error: 'Format roleTools invalide (objet rôle → liste d’outils).' });
        }
        const normalized = {};
        for (const [rawRole, list] of Object.entries(raw)) {
          const role = String(rawRole).toUpperCase();
          if (!AI_ROLES.includes(role)) {
            return res.status(400).json({ error: `Rôle inconnu : ${rawRole}` });
          }
          if (list === null) continue; // rôle retiré de la cartographie
          if (!Array.isArray(list)) {
            return res.status(400).json({ error: `Les outils du rôle ${role} doivent être une liste.` });
          }
          const tools = [...new Set(list.map((t) => String(t)))];
          const unknown = tools.filter((t) => !isKnownTool(t));
          if (unknown.length > 0) {
            return res.status(400).json({ error: `Outil(s) inconnu(s) pour ${role} : ${unknown.join(', ')}` });
          }
          normalized[role] = tools;
        }
        data.aiRoleTools = Object.keys(normalized).length > 0 ? normalized : null;
      }
    }

    if (req.body.rateLimitPerMinute !== undefined) data.aiToolRateLimitPerMinute = Number(req.body.rateLimitPerMinute);
    if (req.body.dailyQuota !== undefined) data.aiToolDailyQuota = Number(req.body.dailyQuota);
    if (req.body.confirmationTtlSeconds !== undefined) data.aiConfirmationTtlSeconds = Number(req.body.confirmationTtlSeconds);

    if (Object.keys(data).length === 0) {
      return res.status(400).json({ error: 'Aucun réglage à mettre à jour.' });
    }

    await getOrCreateSettings();
    const updated = await prisma.systemSettings.update({ where: { id: 1 }, data });
    invalidatePolicyCache();
    cacheStore.clear();

    try {
      const { _resetToolUsage } = require('../services/toolPolicy');
      _resetToolUsage();
    } catch { /* sans effet */ }

    auditLog('AI_GOVERNANCE_UPDATED', {
      actor: req.user,
      targetType: 'SystemSettings',
      targetId: 1,
      targetLabel: 'Gouvernance des outils IA',
      metadata: { changedFields: Object.keys(data), dryRun: updated.aiDryRun === true },
    }).catch(() => {});

    return res.json(serializeGovernance(updated));
  }
);

// Déclenche un envoi immédiat du récapitulatif, pour vérifier le rendu/les destinataires sans
// attendre l'heure configurée.
router.post('/daily-summary/test', requirePermission('automation.manage', ['ADMIN']), async (req, res) => {
  try {
    const result = await sendDailySummary();
    return res.json(result);
  } catch (err) {
    return res.status(502).json({ error: err.message });
  }
});

// ── Test d'envoi de templates email ─────────────────────────────────────────
// Envoie un email de test avec un template donné (prédéfini avec des données fictives)
// pour vérifier le rendu visuel sans créer de ticket réel. Chaque template réutilise
// le même builder que l'envoi réel (emailSender.js) : le test reflète exactement le rendu
// que recevront les destinataires.
const {
  sendEmail,
  buildAcknowledgementHtml, buildReminderHtml, getEmailSignature,
  pickAcknowledgementMessage,
} = require('../services/emailSender');

// Templates de test historiques (hors registre éditable) : rendus via le builder réel
// avec des données fictives. Les clés du registre (assignment, status_change, etc.)
// passent par buildTemplateSample (aperçu + sujet réel, surcharge incluse).
const EMAIL_TEST_TEMPLATES = {
  acknowledgement: {
    label: 'Accusé de réception',
    build: ({ signature, ticketLink, recipientName }) => buildAcknowledgementHtml({
      toName: recipientName, glpiTicketId: 999, ticketId: 999,
      originalSubject: 'Problème d\'impression bureau 305',
      customMessage: 'Votre demande a bien été reçue (ticket #{ticketId}).',
      signature, ticketLink,
    }),
  },
  reminder: {
    label: 'Relance demandeur',
    build: ({ signature, ticketLink, recipientName }) => buildReminderHtml({
      toName: recipientName, glpiTicketId: 999, ticketId: 999,
      subject: 'Test template email', isPreClose: false,
      signature, ticketLink,
    }),
  },
};

// Nom d'affichage du destinataire d'un email de test : si l'adresse correspond à un
// compte ERP, on utilise son nom ; sinon on dérive un libellé propre de l'adresse
// (prenom.nom@domaine → Prenom Nom). Jamais de nom fictif type « Jean Dupont ».
async function resolveTestRecipientName(rawEmail) {
  const addr = String(rawEmail || '').trim().toLowerCase();
  const m = addr.match(/<([^>]+)>/); // accepte « Nom <email> »
  const clean = m ? m[1].trim() : addr;
  try {
    const u = await prisma.user.findFirst({ where: { email: clean }, select: { fullName: true } });
    if (u?.fullName) return u.fullName;
  } catch { /* repli ci-dessous */ }
  const local = clean.split('@')[0].replace(/[._\-+]+/g, ' ').trim();
  return local ? local.split(/\s+/).filter(Boolean).map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ') : 'Test';
}

router.post('/test-email', requirePermission('automation.manage', ['ADMIN']), async (req, res) => {
  try {
    const { type, recipientEmail } = req.body;
    const knownTypes = ['ack_auto', ...Object.keys(EMAIL_TEMPLATE_REGISTRY), ...Object.keys(EMAIL_TEST_TEMPLATES)];
    if (!type || !knownTypes.includes(type)) {
      return res.status(400).json({ error: `Type inconnu. Types disponibles : ${knownTypes.join(', ')}` });
    }
    if (!recipientEmail) {
      return res.status(400).json({ error: 'recipientEmail est requis' });
    }

    const settings = await getOrCreateSettings();
    const frontendUrl = resolveFrontendUrl(settings);
    const signature = await getEmailSignature();

    // Cas spécial « accusé de réception automatique » : réutilise la logique réelle de
    // sendAcknowledgement (pickAcknowledgementMessage) — message configuré courant, variante
    // horaires/hors horaires appliquée comme en production, signature + logo de l'app, sujet
    // identique à un envoi réel. Permet de tester depuis Automatisation > Signatures & Accusé.
    if (type === 'ack_auto') {
      const { message: ackMessage, offHours } = pickAcknowledgementMessage(settings);
      const originalSubject = 'Demande de test';
      const referencesTicket = Boolean(typeof ackMessage === 'string' && ackMessage.includes('{ticketId}'));
      const subject = referencesTicket ? `[Ticket #999] ${originalSubject}` : `Accusé de réception — ${originalSubject}`;
      const toName = await resolveTestRecipientName(recipientEmail);
      const bodyHtml = buildAcknowledgementHtml({
        toName, ticketId: 999,
        originalSubject,
        customMessage: ackMessage,
        signature, ticketLink: referencesTicket ? `${frontendUrl}/tickets/999` : null,
        withTicketBlock: referencesTicket,
      });
      await sendEmail({ ticketId: null, to: recipientEmail, subject, bodyHtml, saveAsMessage: false });
      return res.json({ sent: true, type, recipientEmail, offHours });
    }

    // Clés du registre éditables : envoie l'échantillon rendu avec les surcharges
    // courantes de la table EmailTemplate — même builder et même sujet que l'envoi réel.
    if (EMAIL_TEMPLATE_REGISTRY[type]) {
      const override = await getTemplateOverride(type);
      const recipientName = await resolveTestRecipientName(recipientEmail);
      const sample = await buildTemplateSample(type, { override, signature, frontendUrl, recipientName });
      if (!sample || !sample.subject) {
        return res.status(400).json({ error: `Template non rendable : ${type}` });
      }
      await sendEmail({ ticketId: null, to: recipientEmail, subject: sample.subject, bodyHtml: sample.html, saveAsMessage: false });
      return res.json({ sent: true, type, recipientEmail });
    }

    const ticketLink = `${frontendUrl}/tickets/999`;
    const recipientName = await resolveTestRecipientName(recipientEmail);
    const templateCtx = { signature, ticketLink, recipientName };

    const bodyHtml = EMAIL_TEST_TEMPLATES[type].build(templateCtx);

    const subject = `[Test] ${EMAIL_TEST_TEMPLATES[type].label} — Ticket #999`;
    await sendEmail({ ticketId: null, to: recipientEmail, subject, bodyHtml, saveAsMessage: false });
    return res.json({ sent: true, type, recipientEmail });
  } catch (err) {
    console.error('[systemsettings] Test email échoué:', err.message);
    return res.status(502).json({ error: err.message });
  }
});

// ── Lancer manuellement la fermeture auto des tickets résolus ─────────────
router.post('/solved-auto-close/run-now', requirePermission('automation.manage', ['ADMIN']), async (req, res) => {
  try {
    const results = await runSolvedAutoCloseScheduler();
    return res.json({ closed: results.length, results });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// ── Diagnostic : liste les tickets SOLVED avec leurs dates ────────────────
router.get('/solved-auto-close/debug', requirePermission('automation.manage', ['ADMIN']), async (req, res) => {
  try {
    const settings = await prisma.systemSettings.findUnique({ where: { id: 1 } });
    const autoCloseDays = settings?.solvedAutoCloseDays ?? 3;
    const threshold = new Date();
    threshold.setDate(threshold.getDate() - autoCloseDays);

    const tickets = await prisma.ticket.findMany({
      where: { status: 'SOLVED' },
      select: { id: true, title: true, solvedAt: true, updatedAt: true, createdAt: true },
      orderBy: { solvedAt: 'asc' },
    });

    return res.json({
      solvedAutoCloseDays: autoCloseDays,
      threshold: threshold.toISOString(),
      totalSolved: tickets.length,
      tickets: tickets.map((t) => ({
        id: t.id,
        title: t.title?.substring(0, 60),
        solvedAt: t.solvedAt,
        updatedAt: t.updatedAt,
        createdAt: t.createdAt,
        shouldClose: t.solvedAt ? t.solvedAt <= threshold : t.updatedAt <= threshold,
      })),
    });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// ── Décor saisonnier (Nouvel An) ───────────────────────────────────────────
// PATCH /api/system-settings/new-year — active, désactive ou laisse au choix
// de chaque utilisateur le décor de Nouvel An pour TOUS les utilisateurs.
// Réservé strictement au SUPERADMIN (pas de délégation par groupe de droits).
// L'ancien chemin `/xmas` reste accepté en alias technique.
const NEW_YEAR_GLOBAL_MODES = ['auto', 'on', 'off'];

router.patch(['/new-year', '/xmas'], requireSuperAdmin, async (req, res) => {
  const body = req.body || {};
  let mode = body.newYearGlobalMode;

  // Compatibilité avec l'ancien booléen de forçage (true = activé pour tous).
  if (mode === undefined) {
    const legacyForce = body.newYearForceEnabled !== undefined
      ? body.newYearForceEnabled
      : body.xmasForceEnabled;
    if (typeof legacyForce === 'boolean') mode = legacyForce ? 'on' : 'auto';
  }

  if (!NEW_YEAR_GLOBAL_MODES.includes(mode)) {
    return res.status(400).json({
      error: 'newYearGlobalMode doit valoir "auto", "on" ou "off"',
    });
  }

  try {
    const settings = await prisma.systemSettings.upsert({
      where: { id: 1 },
      update: { newYearGlobalMode: mode },
      create: { id: 1, newYearGlobalMode: mode },
    });
    // Journal d'audit : signature auditLog(action, options). Un échec de log ne
    // doit jamais faire échouer l'enregistrement du réglage.
    auditLog('NEW_YEAR_GLOBAL_MODE_UPDATED', {
      actor: req.user,
      targetType: 'SystemSettings',
      targetId: '1',
      targetLabel: 'Décor de Nouvel An',
      metadata: { newYearGlobalMode: mode },
    }).catch(() => {});
    return res.json({
      newYearGlobalMode: settings.newYearGlobalMode,
      newYearForceEnabled: settings.newYearGlobalMode === 'on',
    });
  } catch (err) {
    console.error('[new-year] PATCH /new-year error:', err.message);
    return res.status(500).json({ error: err.message });
  }
});

module.exports = router;