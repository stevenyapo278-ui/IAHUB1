const express = require('express');
const prisma = require('../prismaClient');
const { authenticate } = require('../middleware/auth');
const { requireSuperAdmin } = require('../middleware/permissions');
const { auditLog } = require('../services/auditLogService');
const { generateApiKey, API_KEY_PREFIX } = require('../utils/apiKey');
const { API_SCOPES, API_SCOPE_KEYS } = require('../config/apiScopes');

const router = express.Router();

// Gestion des comptes API : création, liste et révocation de clés machine-à-machine.
// Réservé au SUPERADMIN (comme la configuration système) : une clé donne accès aux
// données de tickets depuis l'extérieur, ce n'est pas une permission déléguable.
router.use(authenticate, requireSuperAdmin);

const PUBLIC_FIELDS = {
  id: true,
  name: true,
  keyPrefix: true,
  scopes: true,
  isActive: true,
  createdByEmail: true,
  lastUsedAt: true,
  lastUsedIp: true,
  expiresAt: true,
  revokedAt: true,
  createdAt: true,
};

function serialize(credential) {
  const now = Date.now();
  const expired = !!credential.expiresAt && credential.expiresAt.getTime() <= now;
  return {
    ...credential,
    status: !credential.isActive || credential.revokedAt ? 'REVOKED' : expired ? 'EXPIRED' : 'ACTIVE',
  };
}

// GET /api/api-keys — liste des clés (jamais le secret) + catalogue des scopes.
router.get('/', async (req, res) => {
  const credentials = await prisma.apiCredential.findMany({
    orderBy: [{ createdAt: 'desc' }],
    select: PUBLIC_FIELDS,
  });
  return res.json({ credentials: credentials.map(serialize), scopes: API_SCOPES, keyPrefix: API_KEY_PREFIX });
});

// POST /api/api-keys — crée une clé. Le secret n'est renvoyé QUE dans cette réponse.
router.post('/', async (req, res) => {
  const name = String(req.body?.name || '').trim();
  if (name.length < 2 || name.length > 80) {
    return res.status(400).json({ error: 'Nom requis (2 à 80 caractères)' });
  }

  const requested = Array.isArray(req.body?.scopes) ? req.body.scopes.map(String) : [];
  const scopes = requested.length ? [...new Set(requested)] : [...API_SCOPE_KEYS];
  const unknown = scopes.filter((s) => !API_SCOPE_KEYS.includes(s));
  if (unknown.length) {
    return res.status(400).json({ error: `Scope inconnu : ${unknown.join(', ')}` });
  }

  // Expiration optionnelle, exprimée en jours (0/null = pas d'expiration). Une clé
  // destinée à un serveur tourne en général sans date de fin ; on laisse le choix.
  const days = Number(req.body?.expiresInDays);
  let expiresAt = null;
  if (Number.isFinite(days) && days > 0) {
    if (days > 3650) return res.status(400).json({ error: 'Expiration maximale : 3650 jours' });
    expiresAt = new Date(Date.now() + days * 24 * 60 * 60 * 1000);
  }

  const { key, keyHash, keyPrefix } = generateApiKey();
  const credential = await prisma.apiCredential.create({
    data: {
      name,
      keyPrefix,
      keyHash,
      scopes,
      expiresAt,
      createdById: req.user?.sub ?? null,
      createdByEmail: req.user?.email ?? null,
    },
    select: PUBLIC_FIELDS,
  });

  auditLog('API_KEY_CREATED', {
    actor: req.user,
    targetType: 'ApiCredential',
    targetId: credential.id,
    targetLabel: name,
    metadata: { scopes, expiresAt },
  }).catch(() => {});

  return res.status(201).json({
    credential: serialize(credential),
    // Affiché une seule fois : il n'est stocké que sous forme de hash.
    key,
    warning: 'Copiez cette clé maintenant : elle ne sera plus jamais affichée.',
  });
});

// POST /api/api-keys/:id/revoke — révocation immédiate (la clé cesse de fonctionner).
router.post('/:id/revoke', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'Identifiant invalide' });

  const existing = await prisma.apiCredential.findUnique({ where: { id }, select: { id: true, name: true, isActive: true } });
  if (!existing) return res.status(404).json({ error: 'Clé d’API introuvable' });
  if (!existing.isActive) return res.status(400).json({ error: 'Clé déjà révoquée' });

  const credential = await prisma.apiCredential.update({
    where: { id },
    data: { isActive: false, revokedAt: new Date() },
    select: PUBLIC_FIELDS,
  });

  auditLog('API_KEY_REVOKED', {
    actor: req.user,
    targetType: 'ApiCredential',
    targetId: id,
    targetLabel: existing.name,
  }).catch(() => {});

  return res.json(serialize(credential));
});

// DELETE /api/api-keys/:id — suppression définitive (nettoyage d'une clé révoquée).
router.delete('/:id', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'Identifiant invalide' });

  const existing = await prisma.apiCredential.findUnique({ where: { id }, select: { id: true, name: true } });
  if (!existing) return res.status(404).json({ error: 'Clé d’API introuvable' });

  await prisma.apiCredential.delete({ where: { id } });

  auditLog('API_KEY_DELETED', {
    actor: req.user,
    targetType: 'ApiCredential',
    targetId: id,
    targetLabel: existing.name,
  }).catch(() => {});

  return res.json({ success: true, id });
});

module.exports = router;
