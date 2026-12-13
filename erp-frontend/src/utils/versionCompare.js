/**
 * versionCompare.js (frontend)
 * ────────────────────────────
 * Miroir navigateur de erp-backend/src/utils/versionCompare.js : comparaison de
 * versions `MAJOR.MINOR.PATCH`, utilisée pour marquer les releases non vues.
 * Toute évolution de la règle doit être répercutée des deux côtés.
 */

const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)$/;

export function isValidVersion(version) {
  return typeof version === 'string' && SEMVER_RE.test(version.trim());
}

export function parseVersion(version) {
  const match = SEMVER_RE.exec(String(version || '').trim());
  if (!match) {
    throw new Error(`Version invalide : « ${version} » (format attendu MAJOR.MINOR.PATCH)`);
  }
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

export function compareVersions(a, b) {
  const [aMajor, aMinor, aPatch] = parseVersion(a);
  const [bMajor, bMinor, bPatch] = parseVersion(b);
  if (aMajor !== bMajor) return aMajor > bMajor ? 1 : -1;
  if (aMinor !== bMinor) return aMinor > bMinor ? 1 : -1;
  if (aPatch !== bPatch) return aPatch > bPatch ? 1 : -1;
  return 0;
}
