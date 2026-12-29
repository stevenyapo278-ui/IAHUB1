require('express-async-errors');
const express = require('express');
const compression = require('compression');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const { ipKeyGenerator } = rateLimit;
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');

const authRoutes = require('./routes/auth.routes');
const ticketRoutes = require('./routes/ticket.routes');
const teamRoutes = require('./routes/team.routes');
const userRoutes = require('./routes/user.routes');
const permissionGroupRoutes = require('./routes/permissiongroup.routes');
const apiConfigRoutes = require('./routes/apiconfig.routes');
const dashboardRoutes = require('./routes/dashboard.routes');
const aiProviderRoutes = require('./routes/aiprovider.routes');
const emailAccountRoutes = require('./routes/emailaccount.routes');
const n8nRoutes = require('./routes/n8n.routes');
const aiEmailDraftRoutes = require('./routes/aiemaildraft.routes');
const aiTicketSuggestionRoutes = require('./routes/aiticketsuggestion.routes');
const n8nConfigRoutes = require('./routes/n8nconfig.routes');
const knowledgeRoutes = require('./routes/knowledge.routes');
const outlookOAuthRoutes = require('./routes/outlookoauth.routes');
const inboxRoutes = require('./routes/inbox.routes');
const ticketIntelligenceRoutes = require('./routes/ticketintelligence.routes');
const systemSettingsRoutes = require('./routes/systemsettings.routes');
const advancedSettingsRoutes = require('./routes/advancedsettings.routes');
const promptTemplateRoutes = require('./routes/prompttemplate.routes');
const emailTemplateRoutes = require('./routes/emailtemplate.routes');
const noteRoutes = require('./routes/notes.routes');
const skillRoutes = require('./routes/skill.routes');
const reassignmentRoutes = require('./routes/reassignment.routes');
const notificationRoutes = require('./routes/notification.routes');
const draftApprovalRoutes = require('./routes/draftapproval.routes');
const approvalsRoutes = require('./routes/approvals.routes');
const triageRuleRoutes = require('./routes/triageRule.routes');
const chatbotRoutes = require('./routes/chatbot.routes');
const voiceRoutes = require('./routes/voice.routes');
const logsRoutes = require('./routes/logs.routes');
const auditLogRoutes = require('./routes/auditLog.routes');
const locationRoutes = require('./routes/location.routes');
const categoriesRoutes = require('./routes/categories.routes');
const problemRoutes = require('./routes/problem.routes');
const graphRoutes = require('./routes/graph.routes');
const { allBreakerStatuses } = require('./utils/circuitBreaker');

const aiWeeklyReportRoutes = require('./routes/aiweeklyreport.routes');
const formRequestRoutes = require('./routes/formRequest.routes');
const formDefinitionRoutes = require('./routes/formDefinition.routes');
const accountProvisioningRoutes = require('./routes/accountprovisioning.routes');

const { requestId } = require('./middleware/requestId');
const { logger, childLogger } = require('./utils/logger');
const { apiCache } = require('./middleware/apiCache');
const { auditLogger } = require('./middleware/auditLogger');

const app = express();

// Si l'app est derrière un reverse proxy (Traefik/Nginx/Dokploy avec domaine ou IP),
// activer trust proxy par défaut pour que req.ip et req.protocol soient corrects.
if (process.env.TRUST_PROXY !== '0') {
  app.set('trust proxy', 1);
}

// Compression gzip de toutes les réponses (JSON d'API + assets du frontend).
// Le bundle JS passe de ~1,2 Mo à ~290 Ko transférés, les grosses listes JSON
// (utilisateurs, tickets) sont divisées par 5 à 10. Sans effet si l'en-tête
// Accept-Encoding du client n'accepte pas gzip (toujours le cas des navigateurs).
app.use(compression());

// ── Middleware audit (observateur, sans modifier le flux) ──────────────────────
// Inscrit un événement HTTP_REQUEST à chaque requête : IP, User-Agent,
// méthode, chemin, requestId, rôle/utilisateur, code de statut et temps de
// réponse. Il ne coupe jamais le flux et filtre les en-têtes sensibles
// (Authorization, Cookie, Set-Cookie).
app.use(auditLogger);

app.use(helmet({
  crossOriginResourcePolicy: { policy: 'cross-origin' },

  // Le défaut d'Helmet (no-referrer) prive les fournisseurs de tuiles du Referer :
  // OpenStreetMap bloque alors l'application (403 « Access blocked »).
  // strict-origin-when-cross-origin n'expose que l'origine, pas le chemin.
  referrerPolicy: { policy: 'strict-origin-when-cross-origin' },

  // Helmet v8 ajoute upgrade-insecure-requests par défaut dans la CSP.
  // Cela force le navigateur à charger tous les assets en HTTPS,
  // ce qui provoque ERR_CONNECTION_CLOSED quand l'app tourne en HTTP pur (IP locale).
  // On le désactive explicitement avec `null`.
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
      imgSrc: ["'self'", 'data:', 'blob:', 'http:', 'https:'],
      fontSrc: ["'self'", 'data:', "https://fonts.gstatic.com"],
      connectSrc: ["'self'", 'ws:', 'wss:'],
      frameSrc: ["'self'", 'blob:', 'data:'],
      objectSrc: ["'self'", 'blob:', 'data:'],
      mediaSrc: ["'self'", 'blob:', 'data:'],
      childSrc: ["'self'", 'blob:', 'data:'],
      frameAncestors: ["'none'"],
      upgradeInsecureRequests: null, // désactivé : obligatoire en HTTP sans TLS
    },
  },

  // HSTS dit au navigateur de forcer HTTPS pour toutes les visites futures.
  // Désactivé en HTTP pur — à réactiver uniquement si un vrai certificat TLS est en place.
  strictTransportSecurity: false,

  // COOP same-origin génère des warnings dans la console sur les origines HTTP non sécurisées.
  // On le désactive pour éviter la confusion en environnement local/IP.
  crossOriginOpenerPolicy: false,

  // Désactive Origin-Agent-Cluster pour éviter le warning console "site-keyed vs origin-keyed"
  // sur les origines HTTP en accès direct IP:port.
  originAgentCluster: false,
}));
const corsOrigin = process.env.CORS_ORIGIN
  ? process.env.CORS_ORIGIN.split(',').map(s => s.trim())
  : ['http://localhost:5173', 'http://localhost:4000', 'http://127.0.0.1:4000', 'http://127.0.0.1:5173'];
app.use(cors({ origin: corsOrigin, credentials: true }));
app.use(express.json({ limit: '10mb' }));

// ── Limiteur global de l'API — clé par UTILISATEUR authentifié, pas par IP ──
function getAuthSub(req) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return null;
  try {
    const payload = jwt.verify(token, process.env.JWT_SECRET);
    return payload?.sub ? String(payload.sub) : null;
  } catch {
    return null; // token absent/expiré/invalide → bucket anonyme par IP
  }
}

// Clé d'API : quota « authentifié » mais compteur distinct par clé (empreinte courte),
// pour qu'une application externe ne consomme pas le quota anonyme de son IP ni celui
// d'un compte utilisateur humain. Le hachage évite de garder la clé en clair en mémoire
// dans les compteurs du limiteur.
function getApiKeyBucket(req) {
  const header = req.headers['x-api-key'];
  const raw = Array.isArray(header) ? header[0] : header;
  if (!raw || !String(raw).trim()) return null;
  return `apikey:${crypto.createHash('sha256').update(String(raw).trim()).digest('hex').slice(0, 16)}`;
}

const GLOBAL_AUTH_MAX = Number.parseInt(process.env.RATE_LIMIT_MAX, 10) || 10000;
const GLOBAL_ANON_MAX = Number.parseInt(process.env.RATE_LIMIT_ANON_MAX, 10) || 1500;

const globalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  // Utilisateur authentifié : RATE_LIMIT_MAX req/15 min (défaut 10000).
  // Toutes les fenêtres/postes d'un même compte partagent le quota (clé user:<sub>),
  // d'où un plafond volontairement large : un onglet /explorer consomme déjà
  // ~60 req/15 min rien qu'en veille (refresh 45 s × 3 requêtes).
  // Anonyme / IP : 1500 req/15 min inchangé (protection anti-bots).
  max: (req) => (getAuthSub(req) || getApiKeyBucket(req) ? GLOBAL_AUTH_MAX : GLOBAL_ANON_MAX),
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Trop de requêtes. Réessayez dans quelques minutes.' },
  keyGenerator: (req) => {
    const sub = getAuthSub(req);
    if (sub) return `user:${sub}`;
    const apiBucket = getApiKeyBucket(req);
    if (apiBucket) return apiBucket;
    return `ip:${ipKeyGenerator(req.ip || req.socket.remoteAddress || '127.0.0.1')}`;
  },
  // Les routes d'authentification publiques et de santé ne consomment pas le quota global
  skip: (req) => ['/auth/login', '/auth/login-theme', '/health'].includes(req.path),
});
app.use('/api', globalLimiter);

// ── Limiteurs de connexion à deux niveaux ────────────────────────────────────
const loginAccountLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  skipSuccessfulRequests: true,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Trop de tentatives pour ce compte. Réessayez dans 15 minutes.' },
  keyGenerator: (req) => {
    const id = String(req.body?.email || req.body?.username || '').toLowerCase().trim();
    return id ? `acct:${id}` : `ip:${ipKeyGenerator(req.ip || req.socket.remoteAddress || '127.0.0.1')}`;
  },
});

const loginNetworkLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 100,
  skipSuccessfulRequests: true,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: ipKeyGenerator,
  message: { error: 'Trop de tentatives depuis votre réseau. Réessayez dans 15 minutes.' },
});
app.use('/api/auth/login', loginNetworkLimiter, loginAccountLimiter);

// ── Limitation des demandes de réinitialisation de mot de passe ─────────────
// Sans ça, ces routes (publiques) ne sont couvertes que par le quota global anonyme
// (1500/15 min), ce qui permet de spammer des emails ou de brute-forcer un token.
const passwordResetIpLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => `reset-ip:${ipKeyGenerator(req.ip || req.socket.remoteAddress || '127.0.0.1')}`,
  message: { error: 'Trop de demandes de réinitialisation. Réessayez dans 15 minutes.' },
});

const passwordResetEmailLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 3,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => {
    const email = String(req.body?.email || '').toLowerCase().trim();
    return email ? `reset-email:${email}` : `reset-noemail:${ipKeyGenerator(req.ip || req.socket.remoteAddress || '127.0.0.1')}`;
  },
  message: { error: 'Trop de demandes pour ce compte. Réessayez dans 15 minutes.' },
});

const passwordResetSubmitLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => `reset-submit:${ipKeyGenerator(req.ip || req.socket.remoteAddress || '127.0.0.1')}`,
  message: { error: 'Trop de tentatives. Réessayez dans 15 minutes.' },
});

app.use('/api/auth/forgot-password', passwordResetIpLimiter, passwordResetEmailLimiter);
app.use('/api/auth/reset-password', passwordResetSubmitLimiter);


app.use(requestId);

// Middleware de logging HTTP : enregistre chaque requête avec son temps d'exécution
app.use((req, res, next) => {
  const start = Date.now();
  const log = childLogger(req.requestId);

  res.on('finish', () => {
    const duration = Date.now() - start;
    const level = res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info';
    log[level](`${req.method} ${req.originalUrl} → ${res.statusCode} (${duration}ms)`, {
      method: req.method,
      url: req.originalUrl,
      statusCode: res.statusCode,
      duration,
    });
  });

  next();
});

// Fichiers persistants servis statiquement (ex: logo de signature email, voir systemsettings.routes.js)
// Le volume Docker est monté sur <WORKDIR>/uploads — on utilise process.cwd() pour y accéder.
app.use('/uploads', express.static(path.join(process.cwd(), 'uploads'), {
  setHeaders(res, filePath) {
    const ext = (filePath.split('.').pop() || '').toLowerCase();
    const blocked = ['exe','bat','cmd','com','msi','scr','pif','vbs','vbe','js','jse',
      'ws','wsc','wsh','ps1','sh','bash','php','php3','php4','php5','phtml',
      'cgi','pl','py','rb','asp','aspx','jsp','jspx','htaccess','htpasswd',
      'env','config','ini','sql','db','dll','so','dylib','class','jar','war'];
    if (blocked.includes(ext)) {
      res.status(403).end('Type de fichier interdit');
      return;
    }
    // Forcer Content-Type pour les SVG (sanitizer côté client requis)
    if (ext === 'svg') {
      res.setHeader('Content-Type', 'image/svg+xml');
      res.setHeader('X-Content-Type-Options', 'nosniff');
    }
  },
}));

app.get('/health', (req, res) => res.json({ status: 'ok' }));
app.get('/api/system/circuit-breakers', (req, res) => res.json(allBreakerStatuses()));

// ── Endpoint public (sans auth) — expose uniquement les réglages visibles par tous ──
// Utilisé au boot du frontend pour connaître le mode global du décor de Nouvel An
// ("auto", "on" ou "off").
app.get('/api/system-settings/public', async (req, res) => {
  try {
    const settings = await prisma.systemSettings.findUnique({ where: { id: 1 } });
    return res.json({
      newYearGlobalMode: settings?.newYearGlobalMode ?? 'auto',
    });
  } catch {
    return res.json({ newYearGlobalMode: 'auto' });
  }
});

// Monté avec app.use ET non app.get : le fichier exporte un express.Router()
// dont la route est définie sur '/'. Passé en handler à app.get(), le router
// reçoit l'URL complète ('/api/system/ai-usage') qui ne matche jamais '/', d'où
// un 404 « Route introuvable » affiché par la vue /ai-monitor.
app.use('/api/system/ai-usage', require('./routes/aiUsage.routes'));

app.use('/api/auth', authRoutes);
app.use('/api/tickets', ticketRoutes);
// Cache TTL pour les lectures lourdes et peu changeantes : utilisateurs (listes de 1000+ entrées
// dans le modal de création de ticket), équipes, référentiels GLPI, templates, assets, réglages.
// Les écritures traversent le cache sans être interceptées. TTL courts = fraîcheur garantie.
app.use('/api/ticket-templates', apiCache(60), require('./routes/ticketTemplate.routes'));
app.use('/api/teams', apiCache(30), teamRoutes);
app.use('/api/users', apiCache(30), userRoutes);
app.use('/api/permission-groups', apiCache(30), permissionGroupRoutes);
app.use('/api/api-configs', apiConfigRoutes);
app.use('/api/dashboard', dashboardRoutes);
app.use('/api/ai-providers', apiCache(5), aiProviderRoutes);
app.use('/api/email-accounts', emailAccountRoutes);
app.use('/api/n8n-workflows', n8nRoutes);
app.use('/api/ai-email-drafts', aiEmailDraftRoutes);
app.use('/api/ai-ticket-suggestions', aiTicketSuggestionRoutes);
app.use('/api/n8n-config', n8nConfigRoutes);
app.use('/api/knowledge', knowledgeRoutes);
// Ticket d'authentification de la WebSocket vocale (port 4001) : le front échange son
// jeton d'accès contre un ticket à usage unique au lieu de passer le JWT en query string.
app.use('/api/voice-live', require('./routes/voiceLive.routes').router);
app.use('/api/draft-approval', draftApprovalRoutes); // doit être monté avant les routers génériques /api (ligne suivante), qui appliquent authenticate à toute requête entrante peu importe si une de leurs routes internes matche
app.use('/api/approvals', approvalsRoutes); // validation hiérarchique : lien e-mail token + session du supérieur (authenticate appliqué dans le router)
app.use('/api', outlookOAuthRoutes);
app.use('/api/inbox', inboxRoutes);
app.use('/api', ticketIntelligenceRoutes);
app.use('/api/system-settings', apiCache(30), systemSettingsRoutes);
// Pilotage de l'indexation des pièces jointes : pas de cache (compteurs + déclenchement manuel).
app.use('/api/attachment-indexing', require('./routes/attachmentindexing.routes'));
app.use('/api/advanced-settings', advancedSettingsRoutes);
app.use('/api/prompt-templates', promptTemplateRoutes);
app.use('/api/email-templates', emailTemplateRoutes);
app.use('/api/notes', noteRoutes);
app.use('/api/skills', apiCache(30), skillRoutes);
app.use('/api/reassignments', reassignmentRoutes);
// Comptes API (clés machine-à-machine pour les applications externes) : gestion
// réservée au SUPERADMIN. L'authentification par clé se fait route par route
// (voir middleware/apiAuth.js) — il n'y a pas de session API globale.
app.use('/api/api-keys', require('./routes/apikeys.routes'));

// Routes GLPI stubs — compatibilité avec l'ancien frontend qui les appelle encore
app.get('/api/glpi/users', (req, res) => res.json([]));
app.get('/api/glpi/locations', (req, res) => res.json([]));
app.get('/api/glpi/categories', (req, res) => res.json([]));
app.use('/api/notifications', notificationRoutes);
app.use('/api/triage-rules', apiCache(30), triageRuleRoutes);
app.use('/api/locations', apiCache(60), locationRoutes);
// Planification des sorties : aucune mise en cache — les statuts d'arrêt changent
// pendant la tournée et la page est rafraîchie en direct.
app.use('/api/routes', require('./routes/route.routes'));
app.use('/api/categories', apiCache(30), categoriesRoutes);
app.use('/api/problems', problemRoutes);
app.use('/api/graph', graphRoutes);
app.use('/api/ai-weekly-reports', aiWeeklyReportRoutes);
app.use('/api/form-requests', formRequestRoutes);
app.use('/api/form-definitions', formDefinitionRoutes);
app.use('/api/account-provisioning', accountProvisioningRoutes);
app.use('/api/chat', chatbotRoutes);
app.use('/api/voice', voiceRoutes);
app.use('/api/logs', logsRoutes);
app.use('/api/audit-logs', auditLogRoutes);
app.use('/api/timesheet', require('./routes/timesheet.routes'));
app.use('/api/custom-fields', apiCache(30), require('./routes/customfields.routes'));
app.use('/api/assets', apiCache(30), require('./routes/asset.routes'));
app.use('/api/cache', require('./routes/cache.routes'));
app.use('/api/dashboards', require('./routes/dashboardConfigs.routes'));
app.use('/api/releases', require('./routes/releases.routes'));
app.use('/api/scheduled-tasks', require('./routes/scheduledTasks.routes'));

// Serve frontend static files in production
const isProduction = process.env.NODE_ENV === 'production';
if (isProduction) {
    const distPath = process.env.FRONTEND_DIST_PATH || path.join(__dirname, '..', '..', 'erp-frontend', 'dist');

    if (fs.existsSync(distPath)) {
        // Les assets Vite (/assets/*.js|css) ont un hash dans leur nom → cache long
        // "immutable" : le navigateur ne les re-télécharge plus jamais. index.html et
        // les autres fichiers restent en no-cache pour toujours servir la dernière version.
        app.use(express.static(distPath, {
            index: false,
            setHeaders(res, filePath) {
                if (filePath.includes(`${path.sep}assets${path.sep}`)) {
                    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
                } else {
                    res.setHeader('Cache-Control', 'no-cache');
                }
            },
        }));

        // Un asset haché absent (build remplacé par un déploiement) doit répondre un 404
        // franc et non caché : servir du HTML ou du JSON à la place d'un .css fait échouer
        // le préchargement Vite (« Unable to preload CSS ») et bloque l'application.
        app.get('/assets/*', (req, res) => {
            res.setHeader('Cache-Control', 'no-store');
            res.status(404).type('text/plain').send('Asset introuvable');
        });

        // Support React Router (SPA) by serving index.html for unknown routes
        app.get('*', (req, res, next) => {
            if (req.url.startsWith('/api') || req.url.includes('.')) {
                return next();
            }
            res.setHeader('Cache-Control', 'no-cache');
            res.sendFile(path.join(distPath, 'index.html'));
        });
        logger.info(`Frontend servis depuis : ${distPath}`);
    } else {
        logger.warn(`Dossier frontend introuvable : ${distPath}`);
    }
}

app.use((req, res) => {
  const log = childLogger(req.requestId);
  log.warn(`Route introuvable : ${req.method} ${req.originalUrl}`);
  res.status(404).json({ error: 'Route introuvable' });
});

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  const log = childLogger(req.requestId);
  // multer : dépassement de la limite de taille (LIMIT_FILE_SIZE) → 413 propre
  // au lieu d'une erreur 500 générique
  if (err && err.code === 'LIMIT_FILE_SIZE') {
    log.warn('Fichier trop volumineux refusé par multer', { limit: '200 Mo' });
    return res.status(413).json({ error: 'Fichier trop volumineux — 200 Mo maximum par pièce jointe' });
  }
  log.error('Erreur non gérée', { error: err.message, stack: err.stack });
  res.status(500).json({ error: 'Erreur interne du serveur' });
});

module.exports = app;
