const express = require('express');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const path = require('path');
const fs = require('fs');
const multer = require('multer');
const { body, validationResult } = require('express-validator');
const prisma = require('../prismaClient');
const { authenticate } = require('../middleware/auth');
const { getUserPermissions } = require('../middleware/permissions');
const { sendPasswordResetLinkEmail } = require('../services/emailSender');
const { auditLog } = require('../services/auditLogService');
const { isLdapEnabled, isLdapAdminUsername, ldapEmailFor, authenticateLdap } = require('../services/ldapAuth');
const { recordFailedLogin, clearFailedLogins, isAccountLocked, validateUpload, validatePasswordStrength } = require('../utils/security');
const { signAccessToken, getSessionMaxAgeMs } = require('../utils/authToken');
const {
  createAuthSession,
  setRefreshCookie,
  clearRefreshCookie,
  readRefreshToken,
  hashRefreshToken,
  hashOpaqueToken,
  generateRefreshToken,
  getIdleTimeoutMs,
  findSessionByRefreshToken,
  revokeSession,
  revokeAllUserSessions,
} = require('../utils/authSession');

const router = express.Router();

const PASSWORD_RESET_TOKEN_TTL_HOURS = 1; // court délai : ce token donne accès à la définition d'un nouveau mot de passe
// Fenêtre pendant laquelle l'ancien refresh token (juste tourné) est toléré : deux onglets
// peuvent appeler /auth/refresh en parallèle avec le même cookie. Au-delà, c'est un rejeu.
const REFRESH_REUSE_GRACE_MS = 20 * 1000;

// Contexte commun des événements d'authentification (audit).
function authAuditContext(req, extra = {}) {
  return {
    ipAddress: req.ip || null,
    metadata: {
      ip: req.ip || null,
      userAgent: (req.headers?.['user-agent'] || '').slice(0, 500) || null,
      ...extra,
    },
  };
}

function auditAuth(action, req, { actor, targetType, targetId, targetLabel, extra } = {}) {
  auditLog(action, {
    actor,
    targetType,
    targetId,
    targetLabel,
    ...authAuditContext(req, extra),
  }).catch((err) => {
    console.error(`[auth] Échec audit ${action}:`, err.message);
  });
}

// ── Contrôle d'origine (défense en profondeur CSRF) ──────────────────────
// Les routes qui s'appuient sur le cookie de refresh (POST /refresh, /logout) doivent
// vérifier que la requête vient bien d'une origine connue. SameSite=Lax protège déjà,
// mais ce contrôle couvre le cas AUTH_COOKIE_SAMESITE=none / les navigateurs anciens.
function allowedOriginHosts() {
  const hosts = new Set();
  for (const raw of [process.env.CORS_ORIGIN, process.env.FRONTEND_URL, process.env.BACKEND_URL]) {
    if (!raw) continue;
    for (const part of String(raw).split(',')) {
      const value = part.trim();
      if (!value || value === '*') continue;
      try {
        hosts.add(new URL(value).host);
      } catch {
        // Entrée non URL : ignorée.
      }
    }
  }
  return hosts;
}

function isTrustedOrigin(req) {
  const origin = req.get('origin');
  // Requête non navigateur (curl, health check, même origine sans Origin) : autorisée.
  if (!origin) return true;

  let originHost;
  try {
    originHost = new URL(origin).host;
  } catch {
    return false;
  }

  // Même origine que l'API (cas normal en production derrière Traefik/Dokploy).
  const requestHost = (req.get('x-forwarded-host') || req.get('host') || '').split(',')[0].trim();
  if (requestHost && originHost === requestHost) return true;

  return allowedOriginHosts().has(originHost);
}

function requireTrustedOrigin(req, res, next) {
  if (!isTrustedOrigin(req)) {
    return res.status(403).json({ error: 'Origine non autorisée.' });
  }
  return next();
}


// Domaine email optionnel : permet la connexion avec l'identifiant seul (ex. « styapo »)
// au lieu de l'adresse complète (ex. « styapo@prosuma.ci »). Vide = désactivé.
const AUTH_EMAIL_DOMAIN = process.env.AUTH_EMAIL_DOMAIN?.trim() || '';

// ── Photo de profil (self-service, tous les utilisateurs) ────────────────
// On écrit dans <WORKDIR>/uploads/avatar — le volume Docker y est monté.
// IMPORTANT : avatarUrl est renvoyée en chemin RELATIF (/uploads/avatar/x.jpg), jamais en
// URL absolue. Une absolue reconstruite depuis SystemSettings.backendUrl casse dès que l'app
// est servie via un autre hôte/port/protocole (reverse proxy HTTPS, IP, domaine…) : le
// navigateur demande une image introuvable → icône cassée. Le front résout le chemin relatif
// contre l'origine de l'API (voir resolveAvatarUrl), ce qui marche en dev (proxy Vite),
// en prod (même origine) et derrière un proxy TLS.
const AVATAR_UPLOAD_DIR = path.join(process.cwd(), 'uploads', 'avatar');
fs.mkdirSync(AVATAR_UPLOAD_DIR, { recursive: true });

const avatarUpload = multer({
  storage: multer.diskStorage({
    destination: AVATAR_UPLOAD_DIR,
    filename: (req, file, cb) => cb(null, `avatar-${req.user.sub}-${Date.now()}${path.extname(file.originalname)}`),
  }),
  limits: { fileSize: 2 * 1024 * 1024 }, // 2 Mo max
  fileFilter: (req, file, cb) => {
    if (!['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(file.mimetype)) {
      return cb(new Error('Format d\'image non supporté (png, jpg, gif, webp)'));
    }
    return cb(null, true);
  },
});

// Normalise avatarUrl : null si vide. Une éventuelle URL absolue héritée (ancien modèle,
// construite depuis SystemSettings.backendUrl) est ramenée au chemin relatif /uploads/…
// pour rester portable quel que soit l'hôte/port/protocole réellement utilisé par le client.
function normalizeAvatarUrl(avatarUrl) {
  if (!avatarUrl) return null;
  const match = String(avatarUrl).match(/(\/uploads\/.+)$/);
  return match ? match[1] : avatarUrl;
}

function resolveLoginIdentifier(input) {
  const value = String(input).trim().toLowerCase();
  if (value.includes('@')) return value;
  return AUTH_EMAIL_DOMAIN ? `${value}@${AUTH_EMAIL_DOMAIN}` : value;
}

router.post(
  '/register',
  [
    body('email').trim().isEmail(),
    body('password').custom((v) => {
      const result = validatePasswordStrength(v);
      if (!result.valid) throw new Error(result.error);
      return true;
    }),
    body('fullName').notEmpty(),
  ],
  async (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const email = req.body.email.trim().toLowerCase();
    const { password, fullName, role, teamId } = req.body;

    const existing = await prisma.user.findUnique({ where: { email } });
    if (existing) {
      return res.status(409).json({ error: 'Un utilisateur avec cet email existe déjà' });
    }

    const passwordHash = await bcrypt.hash(password, 10);

    const user = await prisma.user.create({
      data: {
        email,
        passwordHash,
        fullName,
        role: role || 'REQUESTER',
        roles: [role || 'REQUESTER'], // invariant : role ∈ roles dès la création (sinon roles dérive)
        teamId: teamId || null,
      },
    });

    return res.status(201).json({
      id: user.id,
      email: user.email,
      fullName: user.fullName,
      role: user.role,
    });
    auditLog('USER_REGISTERED', { actor: { sub: user.id, email: user.email, role: user.role }, targetType: 'User', targetId: user.id, targetLabel: user.fullName || user.email }).catch(() => {});
  }
);

router.post(
  '/login',
  // « email » accepte aussi un simple identifiant (ex. «styapo ») quand AUTH_EMAIL_DOMAIN est défini
  [body('email').trim().notEmpty(), body('password').notEmpty()],
  async (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const normalizedEmail = resolveLoginIdentifier(req.body.email);
    const { password } = req.body;

    // Vérifier le lockout du compte
    if (await isAccountLocked(normalizedEmail)) {
      auditAuth('USER_LOGIN_LOCKED', req, {
        targetType: 'User',
        targetLabel: normalizedEmail,
        extra: { reason: 'account_locked' },
      });
      return res.status(429).json({ error: 'Compte temporairement verrouillé. Trop de tentatives échouées. Réessayez dans 15 minutes.' });
    }

    const user = await prisma.user.findUnique({ where: { email: normalizedEmail } });
    // Pas de filtre sur authProvider ici : un compte « local » adopté par la synchro
    // annuaire (authProvider passé à 'ldap') conserve son mot de passe d'origine et
    // doit toujours pouvoir s'en servir. Les comptes créés par JIT/synchro ont un
    // hash aléatoire inviolable — le bcrypt échouera naturellement pour eux.
    if (user && user.isActive) {
      const valid = await bcrypt.compare(password, user.passwordHash);
      if (valid) {
        await clearFailedLogins(normalizedEmail);
        const roles = user.roles && user.roles.length ? user.roles : [user.role];
        // Rôle actif = rôle principal en base (source de vérité), pas roles[0] : si le tableau
        // roles a dérivé (compte créé avant la migration roles, rôles édités en SQL…), roles[0]
        // peut ne pas correspondre au rôle réel du compte et le connecter sous un mauvais rôle.
        const activeRole = user.role;
        const { session, token: refreshToken, expiresAt } = await createAuthSession({
          userId: user.id,
          tokenVersion: user.tokenVersion,
          activeRole,
          req,
        });
        setRefreshCookie(res, refreshToken, expiresAt.getTime() - Date.now());
        const token = signAccessToken(user, {
          role: activeRole,
          roles,
          sessionId: session.id,
          sessionStart: session.sessionStart,
        });

        let permissions = null;
        if (activeRole !== 'SUPERADMIN') {
          const groupNameMap = { ADMIN: 'Administrateurs', TECHNICIAN: 'Techniciens', HOTLINE: 'Équipe Hotline', REQUESTER: 'Demandeurs' };
          const targetGroupName = groupNameMap[activeRole];
          if (targetGroupName) {
            const group = await prisma.permissionGroup.findUnique({ where: { name: targetGroupName }, include: { members: { where: { id: user.id }, select: { id: true } } } });
            if (group && group.members.length > 0) permissions = group.permissions;
          }
        }

        auditAuth('USER_LOGIN', req, {
          actor: { id: user.id, email: user.email },
          targetType: 'User',
          targetId: user.id,
          targetLabel: user.fullName || user.email,
          extra: { role: activeRole, method: 'local' },
        });

        return res.json({
          token,
          user: {
            id: user.id,
            email: user.email,
            fullName: user.fullName,
            role: activeRole,
            roles,
            teamId: user.teamId,
            permissions,
            mustChangePassword: user.mustChangePassword,
            avatarUrl: normalizeAvatarUrl(user.avatarUrl),
          },
        });
      } else {
        await recordFailedLogin(normalizedEmail);
      }
    }

    // Fallback LDAP/Active Directory (même patron que le projet GESTION_ACCESS).
    // Si LDAP_ENABLED=true, on tente le bind AD avec « username@domaine » : si un compte local
    // a échoué (mauvais mot de passe), le mot de passe AD prime si le bind réussit.
    if (isLdapEnabled()) {
      const username = normalizedEmail.split('@')[0];
      const ldapUser = await authenticateLdap(username, password);
      if (ldapUser) {
        const isAdmin = isLdapAdminUsername(ldapUser.username);
        // Cherche l'email exact (ex. styapo@prosuma.ci) ; à défaut, tout compte dont l'email
        // démarre par l'identifiant AD (le même login peut exister sous un autre suffixe email).
        let account = await prisma.user.findUnique({ where: { email: ldapUser.email } });
        if (!account) {
          account = await prisma.user.findFirst({ where: { email: { startsWith: `${ldapUser.username}@` } } });
        }

        if (!account) {
          // Auto-provisioning : tout compte AD valide obtient un compte dans l'ERP.
          // Mot de passe aléatoire : la connexion locale est impossible pour ce compte.
          account = await prisma.user.create({
            data: {
              email: ldapUser.email,
              passwordHash: bcrypt.hashSync(crypto.randomBytes(32).toString('hex'), 10),
              fullName: ldapUser.username,
              role: isAdmin ? 'ADMIN' : 'REQUESTER',
              roles: [isAdmin ? 'ADMIN' : 'REQUESTER'], // invariant : role ∈ roles
              isActive: true,
              mustChangePassword: false,
              authProvider: 'ldap',
            },
          });
        } else {
          // Un bind AD réussi prouve que le compte est valide et actif (un compte désactivé
          // dans l'AD ne peut pas s'authentifier). Un drapeau isActive=false local peut donc être
          // obsolète (décalage d'email entre synchro annuaire et login) : on le réactive plutôt
          // que de rejeter la connexion.
          if (!account.isActive) {
            account = await prisma.user.update({ where: { id: account.id }, data: { isActive: true } });
          }
          account = await prisma.user.update({
            where: { id: account.id },
            data: {
              authProvider: 'ldap',
              // Les usernames listés dans LDAP_ADMIN_USERNAMES reprennent le rôle ADMIN à
              // chaque connexion ; les autres conservent leur rôle actuel.
              role: isAdmin ? 'ADMIN' : account.role,
            },
          });
        }

        await clearFailedLogins(normalizedEmail);
        const roles2 = account.roles && account.roles.length ? account.roles : [account.role];
        // Même règle que le login local : le rôle principal en base est la source de vérité
        const activeRole2 = account.role;
        const { session, token: refreshToken, expiresAt } = await createAuthSession({
          userId: account.id,
          tokenVersion: account.tokenVersion,
          activeRole: activeRole2,
          req,
        });
        setRefreshCookie(res, refreshToken, expiresAt.getTime() - Date.now());
        const token = signAccessToken(account, {
          role: activeRole2,
          roles: roles2,
          sessionId: session.id,
          sessionStart: session.sessionStart,
        });

        let permissions = null;
        if (activeRole2 !== 'SUPERADMIN') {
          const groupNameMap = { ADMIN: 'Administrateurs', TECHNICIAN: 'Techniciens', HOTLINE: 'Équipe Hotline', REQUESTER: 'Demandeurs' };
          const targetGroupName = groupNameMap[activeRole2];
          if (targetGroupName) {
            const group = await prisma.permissionGroup.findUnique({ where: { name: targetGroupName }, include: { members: { where: { id: account.id }, select: { id: true } } } });
            if (group && group.members.length > 0) permissions = group.permissions;
          }
        }

        auditAuth('USER_LOGIN', req, {
          actor: { id: account.id, email: account.email },
          targetType: 'User',
          targetId: account.id,
          targetLabel: account.fullName || account.email,
          extra: { role: activeRole2, method: 'ldap' },
        });

        return res.json({
          token,
          user: {
            id: account.id,
            email: account.email,
            fullName: account.fullName,
            role: activeRole2,
            roles: roles2,
            teamId: account.teamId,
            permissions,
            mustChangePassword: account.mustChangePassword,
          },
        });
      }
    }

    auditAuth('USER_LOGIN_FAILED', req, {
      targetType: 'User',
      targetLabel: normalizedEmail,
      extra: { reason: 'invalid_credentials' },
    });
    return res.status(401).json({ error: 'Identifiants invalides' });
  }
);

// Déclenche l'envoi d'un lien de réinitialisation par email. Répond toujours 200 même si l'email
// n'existe pas (pas de fuite d'information sur les comptes existants).
router.post('/forgot-password', [body('email').trim().isEmail()], async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) return res.status(400).json({ errors: errors.array() });

  const email = req.body.email.trim().toLowerCase();
  const user = await prisma.user.findUnique({ where: { email } });

  if (user && user.isActive) {
    const token = crypto.randomBytes(32).toString('base64url');
    const now = new Date();
    // Purge opportuniste des anciens liens avant d'en créer un nouveau.
    await prisma.passwordResetToken.deleteMany({
      where: { userId: user.id, OR: [{ usedAt: { not: null } }, { expiresAt: { lt: now } }] },
    });
    await prisma.passwordResetToken.create({
      // Seul le hash est stocké : une fuite de la base ne permet pas de réinitialiser le compte.
      data: { tokenHash: hashOpaqueToken(token), userId: user.id, expiresAt: new Date(Date.now() + PASSWORD_RESET_TOKEN_TTL_HOURS * 60 * 60 * 1000) },
    });
    try {
      await sendPasswordResetLinkEmail({ recipientEmail: user.email, recipientName: user.fullName, resetToken: token });
    } catch (err) {
      console.error(`[auth] Échec envoi lien de réinitialisation à ${user.email}:`, err.message);
    }
  }

  return res.json({ ok: true, message: 'Si cet email existe, un lien de réinitialisation a été envoyé.' });
});

// Vérifie qu'un token de réinitialisation est valide (utilisé par la page ResetPassword pour
// afficher le formulaire ou un message d'erreur, avant même que l'utilisateur tape son nouveau mot de passe).
router.get('/reset-password/:token', async (req, res) => {
  const resetToken = await prisma.passwordResetToken.findUnique({ where: { tokenHash: hashOpaqueToken(req.params.token) } });
  if (!resetToken) return res.status(410).json({ error: 'Lien invalide.' });
  if (resetToken.usedAt) return res.status(410).json({ error: 'Ce lien a déjà été utilisé.' });
  if (resetToken.expiresAt < new Date()) return res.status(410).json({ error: 'Ce lien a expiré.' });
  return res.json({ ok: true });
});

router.post('/reset-password/:token', [body('password').custom((v) => {
  const result = validatePasswordStrength(v);
  if (!result.valid) throw new Error(result.error);
  return true;
})], async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) return res.status(400).json({ error: errors.array()[0]?.msg || 'Mot de passe invalide.' });

  const resetToken = await prisma.passwordResetToken.findUnique({ where: { tokenHash: hashOpaqueToken(req.params.token) } });
  if (!resetToken) return res.status(410).json({ error: 'Lien invalide.' });
  if (resetToken.usedAt) return res.status(410).json({ error: 'Ce lien a déjà été utilisé.' });
  if (resetToken.expiresAt < new Date()) return res.status(410).json({ error: 'Ce lien a expiré.' });

  const passwordHash = await bcrypt.hash(req.body.password, 10);
  await prisma.$transaction([
    // Incrémente tokenVersion : toutes les sessions existantes de ce compte sont révoquées.
    prisma.user.update({ where: { id: resetToken.userId }, data: { passwordHash, mustChangePassword: false, tokenVersion: { increment: 1 } } }),
    prisma.passwordResetToken.update({ where: { id: resetToken.id }, data: { usedAt: new Date() } }),
  ]);
  // Révoque toutes les sessions (refresh tokens + sockets) de ce compte.
  await revokeAllUserSessions(resetToken.userId);

  return res.json({ ok: true });
});

// Permet à un utilisateur déjà connecté (typiquement après mustChangePassword: true) de définir
// son nouveau mot de passe en confirmant l'ancien.
router.post(
  '/change-password',
  authenticate,
  [body('currentPassword').notEmpty(), body('newPassword').custom((v) => {
    const result = validatePasswordStrength(v);
    if (!result.valid) throw new Error(result.error);
    return true;
  })],
  async (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ error: errors.array()[0]?.msg || 'Mot de passe invalide.' });

    const user = await prisma.user.findUnique({ where: { id: req.user.sub } });
    if (!user) return res.status(404).json({ error: 'Utilisateur introuvable' });

    const valid = await bcrypt.compare(req.body.currentPassword, user.passwordHash);
    if (!valid) return res.status(401).json({ error: 'Mot de passe actuel incorrect' });

    const passwordHash = await bcrypt.hash(req.body.newPassword, 10);
    // Révocation de toutes les sessions existantes, puis émission d'un nouveau jeton pour
    // la session courante (l'utilisateur vient de prouver son mot de passe actuel).
    const updated = await prisma.user.update({
      where: { id: user.id },
      data: { passwordHash, mustChangePassword: false, tokenVersion: { increment: 1 } },
      select: { id: true, email: true, role: true, roles: true, teamId: true, tokenVersion: true },
    });
    // Toutes les anciennes sessions sont révoquées ; on en recrée une pour la session courante
    // (l'utilisateur vient de prouver son mot de passe actuel) et on tourne le cookie.
    await revokeAllUserSessions(user.id);
    const { session, token: refreshToken, expiresAt } = await createAuthSession({
      userId: updated.id,
      tokenVersion: updated.tokenVersion,
      activeRole: req.user.role,
      req,
    });
    setRefreshCookie(res, refreshToken, expiresAt.getTime() - Date.now());
    const token = signAccessToken(updated, {
      role: req.user.role,
      roles: req.user.roles,
      sessionId: session.id,
      sessionStart: session.sessionStart,
    });

    return res.json({ ok: true, token });
  }
);

// Renouvelle le jeton d'accès à partir du refresh token HttpOnly. Le refresh token est
// tourné à chaque appel (rotation) et la session est vérifiée en base : révocation,
// plafond absolu et timeout d'inactivité.
router.post('/refresh', requireTrustedOrigin, async (req, res) => {
  const rawToken = readRefreshToken(req);
  if (!rawToken) return res.status(401).json({ error: 'Session absente, veuillez vous reconnecter' });

  const now = new Date();
  const presentedHash = hashRefreshToken(rawToken);
  // Recherche par token courant OU précédent : un rejeu de l'ancien token doit être détecté,
  // pas silencieusement traité comme « session inconnue ».
  const session = await prisma.authSession.findFirst({
    where: { OR: [{ tokenHash: presentedHash }, { previousTokenHash: presentedHash }] },
    include: {
      user: { select: { id: true, email: true, fullName: true, role: true, roles: true, teamId: true, isActive: true, tokenVersion: true } },
    },
  });

  if (!session) {
    clearRefreshCookie(res);
    return res.status(401).json({ error: 'Session invalide, veuillez vous reconnecter' });
  }
  if (session.revokedAt || session.expiresAt <= now) {
    clearRefreshCookie(res);
    return res.status(401).json({ error: 'Session expirée ou révoquée, veuillez vous reconnecter' });
  }
  if (now.getTime() - session.lastActivityAt.getTime() > getIdleTimeoutMs()) {
    await revokeSession(session.id);
    clearRefreshCookie(res);
    return res.status(401).json({ error: 'Session inactive, veuillez vous reconnecter' });
  }
  if (!session.user?.isActive || Number(session.tokenVersion) !== Number(session.user.tokenVersion ?? 0)) {
    await revokeSession(session.id);
    clearRefreshCookie(res);
    return res.status(401).json({ error: 'Session révoquée, veuillez vous reconnecter' });
  }

  const isCurrentToken = session.tokenHash === presentedHash;
  if (!isCurrentToken) {
    const withinGrace = session.rotatedAt
      && now.getTime() - session.rotatedAt.getTime() <= REFRESH_REUSE_GRACE_MS;
    if (!withinGrace) {
      // Rejeu d'un refresh token déjà tourné hors fenêtre de course : on révoque toute la
      // session (l'attaquant et la victime sont déconnectés) et on trace l'incident.
      await revokeSession(session.id);
      auditAuth('AUTH_REFRESH_REUSED', req, {
        actor: { id: session.user.id, email: session.user.email },
        targetType: 'User',
        targetId: session.user.id,
        targetLabel: session.user.fullName || session.user.email,
        extra: { reason: 'rotated_token_replayed' },
      });
      clearRefreshCookie(res);
      return res.status(401).json({ error: 'Session révoquée : jeton de renouvellement réutilisé' });
    }
  }

  let roles = session.user.roles && session.user.roles.length ? session.user.roles : [session.user.role];
  if (roles.includes('SUPERADMIN') || session.user.role === 'SUPERADMIN') {
    roles = ['SUPERADMIN', 'ADMIN', 'HOTLINE', 'TECHNICIAN', 'REQUESTER'];
  }
  // Conserve le rôle actif choisi via /auth/switch-role, s'il est toujours détenu.
  const activeRole = session.activeRole && roles.includes(session.activeRole)
    ? session.activeRole
    : session.user.role;

  const newRefreshToken = generateRefreshToken();
  // Le renouvellement d'un jeton n'est PAS une activité utilisateur : un onglet laissé
  // ouvert ne doit pas repousser indéfiniment le timeout d'inactivité. Seul le front,
  // sur action réelle, envoie X-User-Activity.
  const countsAsActivity = req.headers['x-user-activity'] === '1';

  // La politique de session a pu changer depuis le login (Paramètres > Avancé > Sessions).
  // On étend l'échéance absolue si le plafond a été augmenté ou désactivé ; on ne la
  // raccourcit pas ici car verifyAccessToken applique déjà le plafond courant via `sst`.
  const policyExpiresAt = new Date(session.sessionStart.getTime() + getSessionMaxAgeMs());
  const expiresAt = policyExpiresAt > session.expiresAt ? policyExpiresAt : session.expiresAt;

  await prisma.authSession.update({
    where: { id: session.id },
    data: {
      tokenHash: hashRefreshToken(newRefreshToken),
      previousTokenHash: presentedHash,
      rotatedAt: now,
      activeRole,
      expiresAt,
      ...(countsAsActivity ? { lastActivityAt: now } : {}),
    },
  });
  setRefreshCookie(res, newRefreshToken, expiresAt.getTime() - now.getTime());

  const token = signAccessToken(session.user, {
    role: activeRole,
    roles,
    sessionId: session.id,
    sessionStart: session.sessionStart,
  });
  return res.json({ token });
});

// Déconnexion : révoque la session courante et efface le cookie HttpOnly.
// Pas d'authenticate requis : le jeton d'accès peut déjà être expiré.
router.post('/logout', requireTrustedOrigin, async (req, res) => {
  const rawToken = readRefreshToken(req);
  if (rawToken) {
    const session = await findSessionByRefreshToken(rawToken);
    if (session) {
      await revokeSession(session.id);
      auditAuth('USER_LOGOUT', req, {
        actor: { id: session.user?.id, email: session.user?.email },
        targetType: 'User',
        targetId: session.user?.id,
        targetLabel: session.user?.email,
      });
    }
  }
  clearRefreshCookie(res);
  return res.json({ ok: true });
});

// "permissions" : liste effective des clés de permission de l'utilisateur, calculée selon la même
// règle que requirePermission() — seul SUPERADMIN a accès à tout sans condition ; pour tous les
// autres rôles (ADMIN inclus), si l'utilisateur appartient à au moins un groupe de droits, ce sont
// ces permissions qui s'appliquent (null = pas de groupe, le frontend retombe alors sur les règles
// par rôle classiques pour ne jamais casser l'accès d'un compte existant sans groupe assigné).
router.get('/me', authenticate, async (req, res) => {
  try {
    const userId = Number(req.user?.sub);
    if (!userId || Number.isNaN(userId)) {
      return res.status(401).json({ error: 'Identifiant utilisateur invalide' });
    }

    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, email: true, fullName: true, role: true, roles: true, teamId: true, isActive: true, mustChangePassword: true, avatarUrl: true, tokenVersion: true },
    });

    if (!user) {
      return res.status(404).json({ error: 'Utilisateur introuvable' });
    }

    let roles = user.roles && user.roles.length ? user.roles : [user.role];
    // Un SUPERADMIN possède implicitement tous les rôles (cf. middleware authenticate) — on
    // l'expose aussi au frontend pour que le menu « Changer de rôle » reste complet.
    if (roles.includes('SUPERADMIN') || user.role === 'SUPERADMIN') {
      roles = ['SUPERADMIN', 'ADMIN', 'HOTLINE', 'TECHNICIAN', 'REQUESTER'];
    }
    const activeRole = req.user.role; // garde le rôle actif du token, pas le rôle principal
    let permissions = null;
    if (activeRole !== 'SUPERADMIN') {
      try {
        const groupNameMap = { ADMIN: 'Administrateurs', TECHNICIAN: 'Techniciens', HOTLINE: 'Équipe Hotline', REQUESTER: 'Demandeurs' };
        const targetGroupName = groupNameMap[activeRole];
        if (targetGroupName) {
          const group = await prisma.permissionGroup.findUnique({ where: { name: targetGroupName } });
          // Le groupe par défaut du rôle ACTIF fait foi (même règle que /auth/switch-role) — sans
          // ça, le refresh /auth/me d'une session switchée réécrivait permissions avec celles des
          // groupes en base (rôle principal) ou null, et les pages re-devenaient inaccessibles.
          if (group) permissions = group.permissions;
        }
      } catch (permErr) {
        console.error('[auth.me] Erreur permissions:', permErr.message);
      }
    }

    // Renouvelle le jeton d'accès SANS dépasser le plafond absolu de session : sst est
    // conservé tel quel depuis le jeton courant. Passé AUTH_SESSION_MAX_HOURS, le middleware
    // rejette déjà la requête et l'utilisateur doit se reconnecter.
    const freshToken = signAccessToken(user, {
      role: activeRole,
      roles,
      sessionId: req.auth?.sessionId,
      sessionStart: req.auth?.sessionStart,
    });

    const { avatarUrl, tokenVersion: _tokenVersion, ...rest } = user;
    // Le rôle exposé au front est le rôle ACTIF (celui du token), pas le rôle principal en base —
    // sinon le refresh /auth/me réécrivait user.role avec le rôle principal et re-basculait
    // l'interface sur l'ancien rôle juste après un /auth/switch-role.
    return res.json({ ...rest, role: activeRole, roles, avatarUrl: normalizeAvatarUrl(avatarUrl), permissions, token: freshToken });
  } catch (err) {
    console.error('[auth.me] Erreur lors de la lecture utilisateur:', err.message);
    return res.status(500).json({ error: 'Erreur serveur lors du chargement du profil' });
  }
});

// ── Photo de profil — upload self-service (tous les utilisateurs authentifiés) ──────────
router.post('/avatar', authenticate, avatarUpload.single('avatar'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Aucun fichier reçu' });

  // Valider que le fichier n'est pas dangereux (extension/MIME)
  const validation = validateUpload(req.file.originalname, req.file.mimetype, 'logo');
  if (!validation.valid) {
    fs.unlink(req.file.path, () => {});
    return res.status(400).json({ error: validation.error });
  }

  const previous = await prisma.user.findUnique({ where: { id: req.user.sub }, select: { avatarUrl: true } });

  // Stockage en chemin relatif (portable), résolu en URL absolue à la lecture
  const relativePath = `/uploads/avatar/${req.file.filename}`;
  await prisma.user.update({ where: { id: req.user.sub }, data: { avatarUrl: relativePath } });

  // Supprimer l'ancienne photo pour éviter l'accumulation de fichiers orphelins
  if (previous?.avatarUrl?.startsWith('/uploads/avatar/')) {
    fs.unlink(path.join(AVATAR_UPLOAD_DIR, path.basename(previous.avatarUrl)), () => {});
  }

  auditLog('USER_AVATAR_UPDATED', {
    actor: req.user,
    targetType: 'User',
    targetId: req.user.sub,
    targetLabel: req.user.email,
    metadata: { filename: req.file.filename },
  }).catch(() => {});

  return res.json({ avatarUrl: relativePath });
});

// Switch de rôle actif — l'utilisateur doit posséder le rôle demandé
router.post('/switch-role', authenticate, async (req, res) => {
  const { role } = req.body;
  const validRoles = ['SUPERADMIN', 'ADMIN', 'HOTLINE', 'TECHNICIAN', 'REQUESTER'];
  if (!validRoles.includes(role)) return res.status(400).json({ error: 'Rôle invalide' });

  const user = await prisma.user.findUnique({ where: { id: req.user.sub }, select: { id: true, email: true, fullName: true, role: true, roles: true, teamId: true, avatarUrl: true, mustChangePassword: true, tokenVersion: true } });
  if (!user) return res.status(404).json({ error: 'Utilisateur introuvable' });

  let ownedRoles = user.roles && user.roles.length ? user.roles : [user.role];
  // Un SUPERADMIN peut endosser n'importe quel rôle (il les possède implicitement) — le middleware
  // authenticate applique la même règle, sinon le rôle demandé serait rejeté à chaque requête.
  const isSuperAdmin = ownedRoles.includes('SUPERADMIN') || user.role === 'SUPERADMIN';
  if (isSuperAdmin) ownedRoles = ['SUPERADMIN', 'ADMIN', 'HOTLINE', 'TECHNICIAN', 'REQUESTER'];
  if (!ownedRoles.includes(role)) return res.status(403).json({ error: 'Vous ne possédez pas ce rôle' });

  const token = signAccessToken(user, {
    role,
    roles: ownedRoles,
    sessionId: req.auth?.sessionId,
    sessionStart: req.auth?.sessionStart,
  });
  // Le rôle actif est persisté dans la session : un /auth/refresh ne doit pas le réinitialiser.
  if (req.auth?.sessionId) {
    await prisma.authSession.update({
      where: { id: req.auth.sessionId },
      data: { activeRole: role },
    }).catch(() => {});
  }

  let permissions = null;
  if (role !== 'SUPERADMIN') {
    try {
      // Permissions = celles du groupe correspondant au rôle ACTIF choisi, pas celui du rôle principal.
      const groupNameMap = { ADMIN: 'Administrateurs', TECHNICIAN: 'Techniciens', HOTLINE: 'Équipe Hotline', REQUESTER: 'Demandeurs' };
      const targetGroupName = groupNameMap[role];
      if (targetGroupName) {
        const group = await prisma.permissionGroup.findUnique({ where: { name: targetGroupName }, include: { members: { where: { id: user.id }, select: { id: true } } } });
        // Le groupe par défaut du rôle ACTIF fait foi pour la session switchée, même sans
        // membership en base : sinon un compte multi-rôles non membre du groupe du rôle endossé
        // repartait avec permissions=null — la sidebar affichait les liens (config par rôle) mais
        // ProtectedRoute renvoyait silencieusement au Dashboard à chaque clic.
        if (group) {
          permissions = group.permissions;
        } else {
          // Pas de groupe pour ce rôle -> null : le front n'affiche que les pages toujours visibles
          permissions = null;
        }
      } else {
        const groupCount = await prisma.permissionGroup.count({ where: { members: { some: { id: user.id } } } });
        if (groupCount > 0) permissions = Array.from(await getUserPermissions(user.id));
      }
    } catch {}
  }

  return res.json({ token, user: { id: user.id, email: user.email, fullName: user.fullName, role, roles: ownedRoles, teamId: user.teamId, avatarUrl: normalizeAvatarUrl(user.avatarUrl), mustChangePassword: user.mustChangePassword, permissions } });
});

// ── Thème de la page de connexion — public (sans auth) ──────────────────────────
// Utilisé par Login.jsx pour savoir quelle variante afficher selon la config SUPERADMIN.
// Réponse mise en cache côté client (60s) pour éviter de spammer la DB à chaque refresh.
const VALID_LOGIN_VARIANTS = ['hero', 'minimal', 'particles', 'newyear'];
const VALID_LOGIN_MODES = ['daily_rotation', 'fixed', 'random'];

// Migration douce des réglages enregistrés : l'ancienne variante de Noël est
// remplacée par la variante de Nouvel An (le décor de Noël n'est plus proposé).
function migrateLegacyLoginVariant(variant) {
  return variant === 'noel' ? 'newyear' : variant;
}

function getLoginDayOfYear(date) {
  const start = new Date(date.getFullYear(), 0, 0);
  return Math.floor((date - start) / 86400000);
}

function resolveLoginVariant(settings, now = new Date()) {
  const enabled = Array.isArray(settings.loginThemeEnabledVariants) && settings.loginThemeEnabledVariants.length > 0
    ? settings.loginThemeEnabledVariants
      .map(migrateLegacyLoginVariant)
      .filter((v) => VALID_LOGIN_VARIANTS.includes(v))
    : [...VALID_LOGIN_VARIANTS];
  const pool = enabled.length > 0 ? enabled : [...VALID_LOGIN_VARIANTS];
  if (settings.loginThemeMode === 'fixed') {
    const fv = migrateLegacyLoginVariant(settings.loginThemeFixedVariant);
    if (VALID_LOGIN_VARIANTS.includes(fv)) return fv;
    return pool[0];
  }
  if (settings.loginThemeMode === 'random') {
    return pool[Math.floor(Math.random() * pool.length)];
  }
  // daily_rotation (défaut) — déterministe par jour de l'année
  const seed = getLoginDayOfYear(now) + now.getFullYear() * 366;
  return pool[seed % pool.length];
}

router.get('/login-theme', async (req, res) => {
  let settings = null;
  try {
    settings = await prisma.systemSettings.findUnique({ where: { id: 1 } });
  } catch (_) {
    // fallback si DB indisponible — on laisse le frontend utiliser sa rotation locale
  }
  if (!settings) {
    settings = {
      loginThemeMode: 'daily_rotation',
      loginThemeFixedVariant: 'hero',
      loginThemeEnabledVariants: [...VALID_LOGIN_VARIANTS],
    };
  }
  // Normalisation défensive (valeurs legacy / null)
  const mode = VALID_LOGIN_MODES.includes(settings.loginThemeMode) ? settings.loginThemeMode : 'daily_rotation';
  const migratedFixed = migrateLegacyLoginVariant(settings.loginThemeFixedVariant);
  const fixedVariant = VALID_LOGIN_VARIANTS.includes(migratedFixed) ? migratedFixed : 'hero';
  const enabledVariants = Array.isArray(settings.loginThemeEnabledVariants) && settings.loginThemeEnabledVariants.length > 0
    ? [...new Set(settings.loginThemeEnabledVariants
      .map(migrateLegacyLoginVariant)
      .filter((v) => VALID_LOGIN_VARIANTS.includes(v)))]
    : [...VALID_LOGIN_VARIANTS];
  const pool = enabledVariants.length > 0 ? enabledVariants : [...VALID_LOGIN_VARIANTS];

  const normalizedSettings = { loginThemeMode: mode, loginThemeFixedVariant: fixedVariant, loginThemeEnabledVariants: pool };
  const resolvedVariant = resolveLoginVariant(normalizedSettings);

  let previewNext7Days = null;
  if (mode === 'daily_rotation') {
    previewNext7Days = [];
    for (let i = 0; i < 7; i++) {
      const d = new Date();
      d.setDate(d.getDate() + i);
      const v = resolveLoginVariant(normalizedSettings, d);
      previewNext7Days.push({
        date: d.toISOString().slice(0, 10),
        variant: v,
        dayLabel: d.toLocaleDateString('fr-FR', { weekday: 'long', day: '2-digit', month: 'short' }),
      });
    }
  }

  res.set('Cache-Control', 'public, max-age=5, must-revalidate');
  return res.json({
    mode,
    fixedVariant,
    enabledVariants: pool,
    resolvedVariant,
    previewNext7Days,
    // Favicon personnalisée (Paramètres > Apparence) — null = favicon par défaut du frontend.
    faviconUrl: settings.faviconUrl || null,
  });
});

// ── Photo de profil — suppression (revenir à l'initiale) ────────────────────────────────
router.delete('/avatar', authenticate, async (req, res) => {
  const previous = await prisma.user.findUnique({ where: { id: req.user.sub }, select: { avatarUrl: true } });
  await prisma.user.update({ where: { id: req.user.sub }, data: { avatarUrl: null } });

  if (previous?.avatarUrl?.startsWith('/uploads/avatar/')) {
    fs.unlink(path.join(AVATAR_UPLOAD_DIR, path.basename(previous.avatarUrl)), () => {});
  }

  return res.json({ avatarUrl: null });
});

module.exports = router;
