/**
 * releases.js
 * ────────────
 * Journal des nouveautés de la plateforme.
 *
 * Source de vérité : `src/data/releases.json` (versionné avec le code). Chaque
 * modification livrée doit y ajouter une entrée et incrémenter la version —
 * voir AGENTS.md § « Versionnement et nouveautés ».
 *
 * L'API n'expose que ce fichier : les utilisateurs ne voient que les versions
 * publiées depuis leur dernière visite (User.lastSeenVersion).
 */

const path = require('path');
const fs = require('fs');
const { isValidVersion, compareVersions, isNewerThan } = require('../utils/versionCompare');
const { logger } = require('../utils/logger');

const RELEASES_FILE = path.join(__dirname, '..', 'data', 'releases.json');
const HIGHLIGHT_TYPES = ['feat', 'improve', 'fix', 'security'];

let cached = null;

function readFile() {
    const raw = fs.readFileSync(RELEASES_FILE, 'utf8');
    return JSON.parse(raw);
}

/**
 * Valide la structure du journal. Lève une Error explicite : utilisée par
 * `scripts/release.js check` pour bloquer la CI en cas d'entrée incohérente.
 * @param {{currentVersion?: string, releases?: Array}} data
 */
function assertValidReleases(data) {
    if (!data || typeof data !== 'object') throw new Error('releases.json : objet attendu');
    if (!isValidVersion(data.currentVersion)) {
        throw new Error(`releases.json : currentVersion invalide (« ${data.currentVersion} »)`);
    }
    if (!Array.isArray(data.releases) || data.releases.length === 0) {
        throw new Error('releases.json : au moins une release est requise');
    }

    const seen = new Set();
    data.releases.forEach((release, index) => {
        if (!release || typeof release !== 'object') {
            throw new Error(`releases.json : release #${index} invalide`);
        }
        if (!isValidVersion(release.version)) {
            throw new Error(`releases.json : version invalide (« ${release.version} »)`);
        }
        if (seen.has(release.version)) {
            throw new Error(`releases.json : version dupliquée (« ${release.version} »)`);
        }
        seen.add(release.version);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(String(release.date || ''))) {
            throw new Error(`releases.json : date invalide pour ${release.version} (attendu AAAA-MM-JJ)`);
        }
        if (!release.title || !String(release.title).trim()) {
            throw new Error(`releases.json : titre manquant pour ${release.version}`);
        }
        if (!Array.isArray(release.highlights) || release.highlights.length === 0) {
            throw new Error(`releases.json : au moins une nouveauté requise pour ${release.version}`);
        }
        release.highlights.forEach((highlight, highlightIndex) => {
            if (!highlight || !HIGHLIGHT_TYPES.includes(highlight.type)) {
                throw new Error(
                    `releases.json : type invalide pour ${release.version} #${highlightIndex} `
                    + `(attendu : ${HIGHLIGHT_TYPES.join(', ')})`
                );
            }
            if (!highlight.text || !String(highlight.text).trim()) {
                throw new Error(`releases.json : texte manquant pour ${release.version} #${highlightIndex}`);
            }
        });
        if (index > 0 && compareVersions(data.releases[index - 1].version, release.version) <= 0) {
            throw new Error(
                'releases.json : les releases doivent être triées de la plus récente à la plus ancienne '
                + `(${data.releases[index - 1].version} avant ${release.version})`
            );
        }
    });

    if (data.releases[0].version !== data.currentVersion) {
        throw new Error(
            'releases.json : currentVersion doit correspondre à la release la plus récente '
            + `(« ${data.currentVersion} » ≠ « ${data.releases[0].version} »)`
        );
    }
}

/**
 * Charge le journal (une seule fois) et le normalise. En cas de fichier
 * invalide, on ne casse pas le démarrage du serveur : on journalise et on
 * renvoie un journal vide (l'API répond alors sans nouveauté).
 */
function load() {
    if (cached) return cached;
    try {
        const data = readFile();
        assertValidReleases(data);
        cached = {
            currentVersion: data.currentVersion,
            releases: data.releases.map((release) => ({
                version: release.version,
                date: release.date,
                title: release.title,
                summary: release.summary || '',
                highlights: release.highlights.map(({ type, text }) => ({ type, text })),
            })),
        };
    } catch (err) {
        logger.error(`Journal des nouveautés illisible : ${err.message}`);
        cached = { currentVersion: '0.0.0', releases: [] };
    }
    return cached;
}

function getCurrentVersion() {
    return load().currentVersion;
}

function getReleases() {
    return load().releases;
}

function getRelease(version) {
    return getReleases().find((release) => release.version === version) || null;
}

/**
 * Releases publiées après `lastSeenVersion`.
 * Un utilisateur qui n'a jamais vu de note (null) ne reçoit que la dernière
 * version : on ne déverse pas tout l'historique à la première connexion.
 * @param {string|null|undefined} lastSeenVersion
 * @returns {Array}
 */
function getUnseenReleases(lastSeenVersion) {
    const releases = getReleases();
    if (!lastSeenVersion || !isValidVersion(lastSeenVersion)) {
        return releases.slice(0, 1);
    }
    return releases.filter((release) => isNewerThan(release.version, lastSeenVersion));
}

module.exports = {
    RELEASES_FILE,
    HIGHLIGHT_TYPES,
    assertValidReleases,
    getCurrentVersion,
    getReleases,
    getRelease,
    getUnseenReleases,
};
