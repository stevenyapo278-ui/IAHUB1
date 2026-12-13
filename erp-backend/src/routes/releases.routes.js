const express = require('express');
const prisma = require('../prismaClient');
const { authenticate } = require('../middleware/auth');
const { compareVersions, isValidVersion } = require('../utils/versionCompare');
const {
    getCurrentVersion,
    getReleases,
    getRelease,
    getUnseenReleases,
} = require('../services/releases');

// ═══════════════════════════════════════════════════════════════════════════════
// Journal des nouveautés (« What's new »)
//
// Objectif : informer chaque utilisateur, une seule fois, des changements livrés
// depuis sa dernière connexion. L'accusé de lecture est persisté par utilisateur
// (User.lastSeenVersion) : un utilisateur qui a déjà vu la version courante ne
// reçoit plus la fenêtre, même après reconnexion ou changement d'appareil.
// ═══════════════════════════════════════════════════════════════════════════════

const router = express.Router();

router.use(authenticate);

function currentUserId(req) {
    const id = Number(req.user?.sub);
    return Number.isInteger(id) && id > 0 ? id : null;
}

/**
 * Construit l'état du journal pour un utilisateur.
 * @param {number} userId
 */
async function buildState(userId) {
    const user = await prisma.user.findUnique({
        where: { id: userId },
        select: { lastSeenVersion: true, lastSeenVersionAt: true },
    });
    if (!user) return { missing: true };

    const currentVersion = getCurrentVersion();
    const lastSeenVersion = user.lastSeenVersion || null;
    // Une version inconnue (antérieure à la mise en place du journal, ou saisie
    // manuellement) est ignorée : on se base sur la dernière version publiée.
    const unseen = getUnseenReleases(lastSeenVersion);

    return {
        currentVersion,
        lastSeenVersion,
        lastSeenVersionAt: user.lastSeenVersionAt || null,
        hasUnseen: unseen.length > 0,
        unseen,
    };
}

// GET /api/releases — historique complet (page « Nouveautés »).
router.get('/', (req, res) => {
    res.json({ currentVersion: getCurrentVersion(), releases: getReleases() });
});

// GET /api/releases/current — état pour l'utilisateur connecté :
// version courante, dernière version vue et nouveautés non encore vues.
router.get('/current', async (req, res) => {
    const userId = currentUserId(req);
    if (!userId) return res.status(401).json({ error: 'Authentification requise' });

    const state = await buildState(userId);
    if (state.missing) return res.status(404).json({ error: 'Utilisateur introuvable' });
    res.json(state);
});

// POST /api/releases/seen — accusé de lecture. `version` est facultatif : par
// défaut, on marque la version courante comme vue. On ne régresse jamais :
// une version plus ancienne n'écrase pas une version déjà vue plus récente
// (deux onglets ouverts sur des builds différents, par exemple).
router.post('/seen', async (req, res) => {
    const userId = currentUserId(req);
    if (!userId) return res.status(401).json({ error: 'Authentification requise' });

    const currentVersion = getCurrentVersion();
    const requested = req.body?.version ? String(req.body.version).trim() : currentVersion;

    if (!isValidVersion(requested)) {
        return res.status(400).json({ error: 'Version invalide (format attendu MAJOR.MINOR.PATCH)' });
    }

    // Une version inconnue du journal (front plus récent que le back pendant un
    // déploiement partiel) : on retombe sur la version courante plutôt que d'échouer.
    const target = getRelease(requested)
        ? requested
        : (getRelease(currentVersion) ? currentVersion : null);
    if (!target) {
        return res.status(404).json({ error: 'Version inconnue' });
    }

    const user = await prisma.user.findUnique({
        where: { id: userId },
        select: { lastSeenVersion: true },
    });
    if (!user) return res.status(404).json({ error: 'Utilisateur introuvable' });

    const stored = user.lastSeenVersion || null;
    const shouldWrite = !stored || compareVersions(target, stored) > 0;

    if (shouldWrite) {
        await prisma.user.update({
            where: { id: userId },
            data: { lastSeenVersion: target, lastSeenVersionAt: new Date() },
        });
    }

    const state = await buildState(userId);
    if (state.missing) return res.status(404).json({ error: 'Utilisateur introuvable' });
    res.json(state);
});

module.exports = router;
