const prisma = require('../prismaClient');
const { hashApiKey, looksLikeApiKey } = require('../utils/apiKey');

// Authentification machine-à-machine pour les applications externes (comptes API).
// La clé est lue dans l'en-tête `X-API-Key` (recommandé) ou en `Authorization: Bearer iah_…`.
// Aucune session, aucun cookie, aucun refresh : chaque requête est validée en base
// (clé active, non révoquée, non expirée), puis `req.user` est construit avec un profil
// de service pour que les services existants (buildTicketWhereClause, etc.) fonctionnent
// à l'identique. Les capacités réelles sont bornées par les scopes de la clé
// (voir requireApiScope), pas par ce rôle technique.

function extractApiKey(req) {
  const header = req.headers['x-api-key'];
  const raw = Array.isArray(header) ? header[0] : header;
  if (raw && String(raw).trim()) return String(raw).trim();

  const auth = req.headers.authorization || '';
  if (auth.startsWith('Bearer ')) {
    const token = auth.slice(7).trim();
    // Un Bearer qui a la forme d'une clé d'API est traité comme tel ; un JWT
    // (eyJ…) n'est jamais confondu avec une clé.
    if (looksLikeApiKey(token)) return token;
  }
  return null;
}

// Une requête est « clé d'API » dès qu'elle présente une clé (même invalide) : elle ne doit
// pas basculer silencieusement sur l'authentification JWT, sinon un client externe recevrait
// un message d'erreur trompeur sur son token de session.
function isApiKeyRequest(req) {
  return extractApiKey(req) !== null;
}

async function authenticateApiKey(req, res, next) {
  const key = extractApiKey(req);
  if (!key) {
    return res.status(401).json({ error: 'Clé d’API requise (en-tête X-API-Key)' });
  }

  try {
    const credential = await prisma.apiCredential.findUnique({ where: { keyHash: hashApiKey(key) } });
    if (!credential || !credential.isActive || credential.revokedAt) {
      return res.status(401).json({ error: 'Clé d’API invalide ou révoquée' });
    }
    if (credential.expiresAt && credential.expiresAt.getTime() <= Date.now()) {
      return res.status(401).json({ error: 'Clé d’API expirée' });
    }

    req.apiCredential = credential;
    req.user = {
      sub: credential.createdById ?? 0,
      role: 'ADMIN',
      roles: ['ADMIN'],
      email: credential.createdByEmail || null,
      fullName: `API — ${credential.name}`,
      isApiKey: true,
      apiCredentialId: credential.id,
    };

    // Trace d'usage (throttlée à 1/min) : alimente la colonne « Dernière utilisation »
    // de l'écran Paramètres > API, sans écrire en base à chaque requête.
    const stale = !credential.lastUsedAt || Date.now() - credential.lastUsedAt.getTime() > 60000;
    if (stale) {
      prisma.apiCredential
        .update({
          where: { id: credential.id },
          data: { lastUsedAt: new Date(), lastUsedIp: req.ip || null },
        })
        .catch(() => {});
    }

    return next();
  } catch (err) {
    console.error('[api auth] Erreur de validation de la clé d’API:', err.message);
    return res.status(500).json({ error: 'Erreur d’authentification API' });
  }
}

// À placer après authenticate/authenticateApiKey sur une route donnée. Sans effet pour
// un utilisateur connecté par JWT (ses permissions habituelles s'appliquent) ; pour une
// clé d'API, exige le scope demandé.
function requireApiScope(scope) {
  return (req, res, next) => {
    if (!req.apiCredential) return next();
    const scopes = Array.isArray(req.apiCredential.scopes) ? req.apiCredential.scopes : [];
    if (scopes.includes(scope)) return next();
    return res.status(403).json({ error: `Clé d’API sans le droit requis (${scope})` });
  };
}

module.exports = { authenticateApiKey, requireApiScope, isApiKeyRequest, extractApiKey };
