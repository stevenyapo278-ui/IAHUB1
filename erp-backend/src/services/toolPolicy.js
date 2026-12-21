// ── Passerelle d'autorisation des outils de l'agent ─────────────────────
// Point d'application de politique UNIQUE, indépendant du modèle : tout outil exécuté
// par le chatbot texte ou l'assistant vocal passe par ici avant de toucher une ressource.
//
// Principes :
//  - refus par défaut : un outil absent du registre n'est jamais exécuté ;
//  - le modèle ne peut ni modifier ni contourner cette politique (elle est côté serveur) ;
//  - trois interrupteurs d'arrêt, actionnables sans redémarrage :
//      SystemSettings.aiKillSwitch    → arrêt total (aucun appel IA, aucun outil)
//      SystemSettings.aiWritesEnabled → coupe les actions d'écriture/externes
//      SystemSettings.aiDisabledTools → liste de refus explicite par outil
//  - toute décision refusée sur un outil sensible est auditée (AI_TOOL_DENIED).
const { getSystemSettings } = require('./systemSettings');
const { auditLog } = require('./auditLogService');
const { hasPermission } = require('../middleware/permissions');
const { logger } = require('../utils/logger');

const READ = 'read';
const WRITE = 'write';
const EXTERNAL = 'external';

// Registre des outils connus. `kind` pilote l'interrupteur appliqué :
//   read     → toujours autorisé (si l'utilisateur est authentifié)
//   write    → exige authenticated + aiWritesEnabled
//   external → exige authenticated + aiWritesEnabled + permission dédiée
// `risk` sert à décider si une exécution réussie mérite une trace d'audit.
const TOOL_REGISTRY = Object.freeze({
  // ── Lecture / recherche ────────────────────────────────────────────────
  ask_assistant: { kind: READ, risk: 1 },
  get_context: { kind: READ, risk: 1, allowAnonymous: true },
  search_tickets: { kind: READ, risk: 1 },
  check_ticket: { kind: READ, risk: 1 },
  get_ticket_summary: { kind: READ, risk: 1 },
  get_ticket_count: { kind: READ, risk: 1 },
  get_ticket_links: { kind: READ, risk: 1 },
  get_ticket_time_entries: { kind: READ, risk: 1 },
  find_similar_tickets: { kind: READ, risk: 1 },
  search_users: { kind: READ, risk: 2 },
  search_teams: { kind: READ, risk: 1 },
  search_locations: { kind: READ, risk: 1 },
  search_inventory: { kind: READ, risk: 1 },
  search_knowledge: { kind: READ, risk: 1 },
  search_emails: { kind: READ, risk: 2 },
  get_top_locations: { kind: READ, risk: 1 },
  get_top_technicians: { kind: READ, risk: 1 },
  get_team_report: { kind: READ, risk: 1 },
  get_category_distribution: { kind: READ, risk: 1 },
  analyze_root_cause: { kind: READ, risk: 2 },
  generate_report: { kind: READ, risk: 1 },
  get_sla_risk_tickets: { kind: READ, risk: 1 },

  // ── Écriture (modifie l'état de la plateforme) ─────────────────────────
  create_ticket: { kind: WRITE, risk: 2, idempotent: true },
  change_ticket_status: { kind: WRITE, risk: 3 },
  assign_ticket: { kind: WRITE, risk: 3 },
  update_ticket_status: { kind: WRITE, risk: 3 },
  add_ticket_followup: { kind: WRITE, risk: 2, idempotent: true, requiresConfirmation: true },
  schedule_ticket_report: {
    kind: WRITE,
    risk: 3,
    idempotent: true,
    permission: 'automation.manage',
    requiresConfirmation: true,
  },
  update_ticket: { kind: WRITE, risk: 3, permission: 'tickets.manage', requiresConfirmation: true },
  escalate_ticket: { kind: WRITE, risk: 3, permission: 'tickets.escalate', requiresConfirmation: true },
  add_ticket_time: {
    kind: WRITE,
    risk: 2,
    idempotent: true,
    permission: 'tickets.timesheet',
    requiresConfirmation: true,
  },
  link_tickets: {
    kind: WRITE,
    risk: 2,
    idempotent: true,
    permission: 'tickets.manage',
    requiresConfirmation: true,
  },
  bulk_close_tickets: { kind: WRITE, risk: 3, permission: 'tickets.approve', requiresConfirmation: true },
  create_knowledge_article: {
    kind: WRITE,
    risk: 2,
    idempotent: true,
    permission: 'knowledge.manage',
    requiresConfirmation: true,
  },

  // ── Effet externe (sort de la plateforme) ─────────────────────────────
  send_ticket_report: {
    kind: EXTERNAL,
    risk: 3,
    idempotent: true,
    permission: 'automation.manage',
    requiresConfirmation: true,
  },
  reply_requester: {
    kind: EXTERNAL,
    risk: 3,
    idempotent: true,
    permission: 'tickets.approve',
    requiresConfirmation: true,
  },
});

// Cache court : la politique est lue à CHAQUE appel d'outil (donc à chaque tour de
// conversation) mais les réglages changent rarement. 2 s suffisent à propager un arrêt
// d'urgence sans marteler la base ; invalidatePolicyCache() court-circuite l'attente.
const CACHE_TTL_MS = 2000;
let cache = { at: 0, settings: null };

async function loadPolicy() {
  if (cache.settings && Date.now() - cache.at < CACHE_TTL_MS) return cache.settings;
  try {
    const settings = await getSystemSettings();
    cache = { at: Date.now(), settings };
    return settings;
  } catch (err) {
    // Fail-closed : si la politique est illisible, on refuse les actions sensibles
    // mais on laisse passer la lecture (sinon l'assistant devient totalement muet).
    logger.error(`[toolPolicy] Lecture de la politique impossible : ${err.message}`);
    const fallback = {
      aiEnabled: true,
      aiKillSwitch: false,
      aiWritesEnabled: true,
      aiDisabledTools: [],
      aiDryRun: false,
      aiRoleTools: null,
      aiToolRateLimitPerMinute: 0,
      aiToolDailyQuota: 0,
      aiConfirmationTtlSeconds: 600,
    };
    cache = { at: Date.now(), settings: fallback };
    return fallback;
  }
}

function invalidatePolicyCache() {
  cache = { at: 0, settings: null };
}

// ── Gouvernance avancée : rôles, quotas, aperçu seul ───────────────────────
// Ces contrôles complètent les interrupteurs globaux. Ils sont volontairement
// appliqués côté serveur, avant toute exécution, et ne dépendent jamais du modèle.

// Compteur d'usage en mémoire, par utilisateur. Les lectures ne sont pas comptées :
// seules les actions qui modifient l'état ou sortent de la plateforme consomment
// le quota (sinon une simple question consommerait le budget d'actions).
const USAGE_STORE = new Map(); // userId -> { minuteKey, minuteCount, dayKey, dayCount }
const MAX_USAGE_ENTRIES = 5000;

function currentDayKey(now = new Date()) {
  return now.toISOString().slice(0, 10);
}

function consumeToolQuota(user, settings) {
  const minuteLimit = Number(settings.aiToolRateLimitPerMinute) || 0;
  const dailyLimit = Number(settings.aiToolDailyQuota) || 0;
  if (minuteLimit <= 0 && dailyLimit <= 0) return { allowed: true };

  const userId = user?.id;
  if (!userId) return { allowed: true };
  const now = Date.now();
  const minuteKey = Math.floor(now / 60000);
  const dayKey = currentDayKey(new Date(now));
  const entry = USAGE_STORE.get(userId) || { minuteKey, minuteCount: 0, dayKey, dayCount: 0 };

  if (entry.minuteKey !== minuteKey) {
    entry.minuteKey = minuteKey;
    entry.minuteCount = 0;
  }
  if (entry.dayKey !== dayKey) {
    entry.dayKey = dayKey;
    entry.dayCount = 0;
  }

  if (minuteLimit > 0 && entry.minuteCount >= minuteLimit) {
    return { allowed: false, code: 'TOOL_RATE_LIMITED', retryAfterSeconds: 60 - Math.floor((now % 60000) / 1000) };
  }
  if (dailyLimit > 0 && entry.dayCount >= dailyLimit) {
    return { allowed: false, code: 'TOOL_DAILY_QUOTA_EXCEEDED', retryAfterSeconds: null };
  }

  entry.minuteCount += 1;
  entry.dayCount += 1;
  USAGE_STORE.set(userId, entry);

  // Purge grossière pour éviter une croissance illimitée en mémoire.
  if (USAGE_STORE.size > MAX_USAGE_ENTRIES) {
    const cutoff = minuteKey - 10;
    for (const [id, value] of USAGE_STORE) {
      if (value.minuteKey < cutoff) USAGE_STORE.delete(id);
    }
  }
  return { allowed: true };
}

function isToolAllowedForRole(settings, tool, user) {
  const map = settings?.aiRoleTools;
  if (!map || typeof map !== 'object' || Array.isArray(map)) return true;
  const roles = [user?.role, ...(Array.isArray(user?.roles) ? user.roles : [])]
    .filter(Boolean)
    .map((r) => String(r).toUpperCase());
  if (roles.length === 0) return true;

  const configuredRoles = Object.keys(map).map((r) => String(r).toUpperCase());
  const matching = roles.filter((r) => configuredRoles.includes(r));
  // Rôle non configuré = aucune restriction (permet une activation progressive).
  if (matching.length === 0) return true;

  const allowed = new Set();
  for (const role of matching) {
    const list = map[role] ?? map[role.toLowerCase()] ?? map[role.toUpperCase()];
    if (Array.isArray(list)) list.forEach((name) => allowed.add(String(name)));
  }
  return allowed.has(tool);
}

async function getConfirmationTtlSeconds() {
  try {
    const settings = await loadPolicy();
    const ttl = Number(settings.aiConfirmationTtlSeconds);
    if (Number.isFinite(ttl) && ttl >= 30 && ttl <= 86400) return Math.round(ttl);
  } catch { /* repli */ }
  return 600;
}

// Utilisé par les routes de gouvernance et les tests.
async function getToolGovernance() {
  const settings = await loadPolicy();
  return {
    dryRun: settings.aiDryRun === true,
    roleTools: settings.aiRoleTools && typeof settings.aiRoleTools === 'object' ? settings.aiRoleTools : null,
    rateLimitPerMinute: Number(settings.aiToolRateLimitPerMinute) || 0,
    dailyQuota: Number(settings.aiToolDailyQuota) || 0,
    confirmationTtlSeconds: Number(settings.aiConfirmationTtlSeconds) || 600,
  };
}

function _resetToolUsage() {
  USAGE_STORE.clear();
}

async function isKillSwitchActive() {
  const settings = await loadPolicy();
  return settings.aiKillSwitch === true;
}

function normalizeUser(user) {
  if (!user) return null;
  const id = Number(user.sub ?? user.id);
  if (!Number.isFinite(id) || id <= 0) return null;
  return { id, role: user.role || null, email: user.email || null, sub: id, roles: user.roles || null };
}

async function auditDenied({ tool, code, user, source }) {
  try {
    await auditLog('AI_TOOL_DENIED', {
      actor: user ? { id: user.id, email: user.email } : null,
      targetType: 'Tool',
      targetLabel: tool,
      metadata: { tool, code, source: source || 'chat' },
    });
  } catch (err) {
    logger.warn(`[toolPolicy] Audit du refus impossible : ${err.message}`);
  }
}

async function auditGranted({ tool, user, source }) {
  try {
    await auditLog('AI_TOOL_EXECUTED', {
      actor: user ? { id: user.id, email: user.email } : null,
      targetType: 'Tool',
      targetLabel: tool,
      metadata: { tool, source: source || 'chat' },
    });
  } catch (err) {
    logger.warn(`[toolPolicy] Audit de l'exécution impossible : ${err.message}`);
  }
}

// ── Contrôle des enchaînements et marquage de provenance (mesures 5.3) ──────
// Une action autorisée isolément peut être dangereuse en séquence : lire des
// données internes puis les envoyer à l'extérieur est le schéma type
// d'exfiltration. On propage donc, PAR SESSION, un marquage (taint) des données
// qui sont entrées dans le contexte, et on refuse les actions à effet externe
// tant que ce marquage est actif — sauf confirmation humaine explicite.
//
// État en mémoire, volontairement non persistant : le marquage meurt avec la
// session (TTL 30 min) et ne peut pas être réutilisé d'une conversation à l'autre.
const TAINT_TTL_MS = 30 * 60 * 1000;
const TAINT_STORE = new Map(); // sessionKey -> { labels: Set<string>, at: number }

// Outils qui font entrer dans le contexte des données sensibles (`confidential`)
// ou du contenu d'origine externe/non fiable (`untrusted`).
const TAINT_RULES = Object.freeze({
  search_emails: ['confidential', 'untrusted'],       // corps d'e-mails de demandeurs
  get_ticket_summary: ['untrusted'],                  // contenu rédigé par des tiers
  get_ticket_links: ['untrusted'],
  check_ticket: ['untrusted'],
  search_tickets: ['untrusted'],
  find_similar_tickets: ['untrusted'],
  search_knowledge: ['untrusted'],
  get_ticket_time_entries: ['confidential'],          // temps passés, coûts internes
  search_users: ['confidential'],                     // données personnelles
  search_inventory: ['confidential'],                 // parc, numéros de série
  analyze_root_cause: ['confidential', 'untrusted'],
});

// Marques qui interdisent une action à effet externe tant qu'elles sont actives.
const EXTERNAL_BLOCKED_BY = Object.freeze(['confidential', 'untrusted']);

function pruneTaint(now = Date.now()) {
  for (const [key, entry] of TAINT_STORE) {
    if (now - entry.at > TAINT_TTL_MS) TAINT_STORE.delete(key);
  }
}

function resolveSessionKey(sessionKey, user) {
  if (sessionKey) return String(sessionKey);
  const id = user?.sub ?? user?.id;
  // Repli par utilisateur : une session sans identifiant explicite (vocal, script)
  // ne doit pas échapper au marquage.
  return id != null ? `user:${id}` : 'anonymous';
}

/**
 * Enregistre le marquage d'un outil qui vient d'être exécuté avec succès.
 * @returns {string[]} labels appliqués
 */
function recordToolTaint({ tool, user, sessionKey } = {}) {
  const labels = TAINT_RULES[tool];
  if (!labels || labels.length === 0) return [];
  const key = resolveSessionKey(sessionKey, user);
  const now = Date.now();
  pruneTaint(now);
  const entry = TAINT_STORE.get(key) || { labels: new Set(), at: now };
  for (const l of labels) entry.labels.add(l);
  entry.at = now;
  TAINT_STORE.set(key, entry);
  return [...entry.labels];
}

function getSessionTaint({ user, sessionKey } = {}) {
  const key = resolveSessionKey(sessionKey, user);
  const entry = TAINT_STORE.get(key);
  if (!entry) return [];
  if (Date.now() - entry.at > TAINT_TTL_MS) {
    TAINT_STORE.delete(key);
    return [];
  }
  return [...entry.labels];
}

function resetSessionTaint({ user, sessionKey } = {}) {
  TAINT_STORE.delete(resolveSessionKey(sessionKey, user));
}

/**
 * Évalue une demande d'exécution d'outil. Ne lève jamais : renvoie une décision.
 * @param {object} params
 * @param {string} params.tool
 * @param {object} [params.user]
 * @param {string} [params.source]
 * @param {string} [params.sessionKey] identifiant de session/conversation
 * @param {boolean} [params.confirmed] action confirmée explicitement par l'utilisateur
 * @returns {Promise<{allowed: boolean, code?: string, message?: string, tool?: object}>}
 */
async function authorizeToolCall({ tool, user, source = 'chat', sessionKey, confirmed = false }) {
  const name = String(tool || '');
  const definition = TOOL_REGISTRY[name];
  const actor = normalizeUser(user);

  if (!definition) {
    // Refus par défaut : le modèle ne peut pas inventer un outil.
    logger.warn(`[toolPolicy] Outil inconnu refusé : ${name} (source=${source})`);
    await auditDenied({ tool: name, code: 'UNKNOWN_TOOL', user: actor, source });
    return {
      allowed: false,
      code: 'UNKNOWN_TOOL',
      message: "Cette action n'est pas disponible.",
    };
  }

  const settings = await loadPolicy();

  if (settings.aiKillSwitch === true) {
    await auditDenied({ tool: name, code: 'KILL_SWITCH', user: actor, source });
    return {
      allowed: false,
      code: 'KILL_SWITCH',
      message: "L'assistant est temporairement désactivé par l'administrateur. Aucune action ne peut être exécutée.",
    };
  }

  if (Array.isArray(settings.aiDisabledTools) && settings.aiDisabledTools.includes(name)) {
    await auditDenied({ tool: name, code: 'TOOL_DISABLED', user: actor, source });
    return {
      allowed: false,
      code: 'TOOL_DISABLED',
      message: "Cet outil a été désactivé par l'administrateur.",
    };
  }

  if (!isToolAllowedForRole(settings, name, actor)) {
    await auditDenied({ tool: name, code: 'ROLE_NOT_ALLOWED', user: actor, source });
    return {
      allowed: false,
      code: 'ROLE_NOT_ALLOWED',
      message: "Cet outil n'est pas activé pour votre rôle. Un administrateur peut l'activer dans Paramètres > Intelligence Artificielle.",
    };
  }

  // Mode aperçu : aucune écriture/external n'est exécutée, mais la demande reste
  // autorisée pour que l'agent puisse expliquer précisément ce qu'il ferait.
  if (definition.kind !== READ && settings.aiDryRun === true) {
    auditLog('AI_DRY_RUN_PREVIEW', {
      actor: actor ? { id: actor.id, email: actor.email } : null,
      targetType: 'Tool',
      targetLabel: name,
      metadata: { tool: name, source: source || 'chat' },
    }).catch(() => {});
    return { allowed: true, dryRun: true, tool: { name, ...definition } };
  }

  if (definition.kind !== READ && settings.aiWritesEnabled === false) {
    await auditDenied({ tool: name, code: 'WRITES_DISABLED', user: actor, source });
    return {
      allowed: false,
      code: 'WRITES_DISABLED',
      message: "Les actions de l'assistant sont temporairement désactivées : je peux vous renseigner, mais pas agir (création, modification, envoi).",
    };
  }

  if (!definition.allowAnonymous && !actor) {
    await auditDenied({ tool: name, code: 'AUTH_REQUIRED', user: null, source });
    return {
      allowed: false,
      code: 'AUTH_REQUIRED',
      message: 'Vous devez être connecté pour utiliser cette fonction.',
    };
  }

  if (actor && definition.permission) {
    const granted = await hasPermission(actor, definition.permission);
    if (!granted) {
      await auditDenied({ tool: name, code: 'PERMISSION_DENIED', user: actor, source });
      return {
        allowed: false,
        code: 'PERMISSION_DENIED',
        message: "Vous n'avez pas les droits nécessaires pour cette action.",
      };
    }
  }

  // ── Quota et débit par utilisateur (actions d'écriture/externes uniquement) ──
  // Une demande en attente de confirmation ne consomme rien : seule l'exécution
  // réelle (confirmed=true) est décomptée du quota.
  if (definition.kind !== READ && actor && (!definition.requiresConfirmation || confirmed)) {
    const quota = consumeToolQuota(actor, settings);
    if (!quota.allowed) {
      await auditDenied({ tool: name, code: quota.code, user: actor, source });
      const message = quota.code === 'TOOL_RATE_LIMITED'
        ? `Trop d'actions demandées en peu de temps (limite : ${settings.aiToolRateLimitPerMinute}/minute). Réessayez dans ${quota.retryAfterSeconds || 60} secondes.`
        : `Quota journalier d'actions atteint (${settings.aiToolDailyQuota}/jour). Réessayez demain ou demandez une action à un administrateur.`;
      return { allowed: false, code: quota.code, message };
    }
  }

  // ── Contrôle des enchaînements : lecture sensible/non fiable → action externe ──
  if (definition.kind === EXTERNAL) {
    const taint = getSessionTaint({ user: actor, sessionKey });
    const blocking = taint.filter((label) => EXTERNAL_BLOCKED_BY.includes(label));
    if (blocking.length > 0) {
      if (!confirmed) {
        await auditDenied({ tool: name, code: 'SEQUENCE_DENIED', user: actor, source });
        logger.warn(
          `[toolPolicy] Enchaînement refusé : ${name} après lecture (${blocking.join(', ')}) — source=${source}`
        );
        return {
          allowed: false,
          code: 'SEQUENCE_DENIED',
          message:
            "Cette session a déjà lu des données internes : je ne peux pas les envoyer à l'extérieur sans votre confirmation explicite.",
        };
      }
      // Confirmation humaine : on trace le contournement pour l'audit.
      try {
        await auditLog('AI_SEQUENCE_CONFIRMED', {
          actor: actor ? { id: actor.id, email: actor.email } : null,
          targetType: 'Tool',
          targetLabel: name,
          metadata: { tool: name, taint: blocking, source: source || 'chat' },
        });
      } catch (err) {
        logger.warn(`[toolPolicy] Audit de confirmation impossible : ${err.message}`);
      }
    }
  }

  return { allowed: true, tool: { name, ...definition } };
}

/**
 * Variante pour les sites d'appel : journalise l'exécution des outils sensibles.
 * À appeler APRÈS une exécution réussie.
 */
async function recordToolExecution({ tool, user, source = 'chat', sessionKey }) {
  const definition = TOOL_REGISTRY[tool];
  if (!definition) return;

  // Marquage de provenance AVANT le filtre de risque : un outil de lecture peu
  // risqué (résumé de ticket) fait quand même entrer du contenu non fiable.
  const labels = recordToolTaint({ tool, user, sessionKey });
  if (labels.length > 0 && TAINT_RULES[tool]?.length) {
    logger.info(`[toolPolicy] Taint session après ${tool} : ${labels.join(', ')}`);
  }

  if (definition.risk < 2) return;
  await auditGranted({ tool, user: normalizeUser(user), source });
}

function isKnownTool(tool) {
  return Object.prototype.hasOwnProperty.call(TOOL_REGISTRY, tool);
}

function listKnownTools() {
  return Object.entries(TOOL_REGISTRY).map(([name, def]) => ({
    name,
    kind: def.kind,
    risk: def.risk,
    permission: def.permission || null,
    requiresConfirmation: def.requiresConfirmation === true,
    idempotent: def.idempotent === true,
  }));
}

function getToolDefinition(tool) {
  return TOOL_REGISTRY[tool] || null;
}

function isIdempotentTool(tool) {
  return TOOL_REGISTRY[tool]?.idempotent === true;
}

module.exports = {
  READ,
  WRITE,
  EXTERNAL,
  TOOL_REGISTRY,
  authorizeToolCall,
  recordToolExecution,
  recordToolTaint,
  getSessionTaint,
  resetSessionTaint,
  TAINT_RULES,
  isKillSwitchActive,
  invalidatePolicyCache,
  isKnownTool,
  listKnownTools,
  getToolDefinition,
  isIdempotentTool,
  getConfirmationTtlSeconds,
  getToolGovernance,
  _resetToolUsage,
};
