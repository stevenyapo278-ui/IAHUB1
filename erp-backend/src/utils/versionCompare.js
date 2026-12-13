/**
 * versionCompare.js
 * ──────────────────
 * Comparaison de versions SemVer simplifiées (MAJOR.MINOR.PATCH, sans pré-release).
 * Utilisé par le journal des nouveautés : on doit savoir si un utilisateur a déjà vu
 * la version courante, et lui présenter uniquement les versions publiées depuis sa
 * dernière visite.
 */

const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)$/;

/**
 * Vérifie qu'une chaîne est une version `MAJOR.MINOR.PATCH` valide.
 * @param {unknown} version
 * @returns {boolean}
 */
function isValidVersion(version) {
    return typeof version === 'string' && SEMVER_RE.test(version.trim());
}

/**
 * Découpe une version en triplet numérique.
 * @param {string} version
 * @returns {[number, number, number]}
 */
function parseVersion(version) {
    const match = SEMVER_RE.exec(String(version || '').trim());
    if (!match) {
        throw new Error(`Version invalide : « ${version} » (format attendu MAJOR.MINOR.PATCH)`);
    }
    return [Number(match[1]), Number(match[2]), Number(match[3])];
}

/**
 * Compare deux versions : -1 si a < b, 0 si égales, 1 si a > b.
 * @param {string} a
 * @param {string} b
 * @returns {-1|0|1}
 */
function compareVersions(a, b) {
    const [aMajor, aMinor, aPatch] = parseVersion(a);
    const [bMajor, bMinor, bPatch] = parseVersion(b);
    if (aMajor !== bMajor) return aMajor > bMajor ? 1 : -1;
    if (aMinor !== bMinor) return aMinor > bMinor ? 1 : -1;
    if (aPatch !== bPatch) return aPatch > bPatch ? 1 : -1;
    return 0;
}

/**
 * Vrai si `version` est strictement postérieure à `reference`.
 * Une référence absente (utilisateur n'ayant jamais vu de note de version)
 * est traitée comme « avant toutes les versions ».
 * @param {string} version
 * @param {string|null|undefined} reference
 * @returns {boolean}
 */
function isNewerThan(version, reference) {
    if (!reference) return true;
    return compareVersions(version, reference) > 0;
}

/**
 * Renvoie la version la plus récente d'une liste.
 * @param {string[]} versions
 * @returns {string|null}
 */
function maxVersion(versions) {
    return (versions || [])
        .filter(isValidVersion)
        .reduce((max, current) => (max === null || compareVersions(current, max) > 0 ? current : max), null);
}

module.exports = {
    isValidVersion,
    parseVersion,
    compareVersions,
    isNewerThan,
    maxVersion,
};
