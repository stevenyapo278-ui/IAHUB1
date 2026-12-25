/**
 * Cache mémoire léger pour les pages à forte fréquentation.
 *
 * Stratégie « stale-while-revalidate » : la dernière réponse connue est
 * affichée immédiatement au retour sur une page (aucun écran de chargement),
 * puis le réseau rafraîchit les données en arrière-plan. Le cache est vidé au
 * rechargement complet de l'application et les clés incluent l'utilisateur,
 * pour ne jamais mélanger les données de deux comptes.
 */

const entries = new Map();
const DEFAULT_TTL_MS = 5 * 60 * 1000;
const MAX_ENTRIES = 40;

export function readPageCache(key, ttlMs = DEFAULT_TTL_MS) {
  if (!key) return null;
  const entry = entries.get(key);
  if (!entry) return null;
  if (Date.now() - entry.ts > ttlMs) {
    entries.delete(key);
    return null;
  }
  // Remet l'entrée en fin de Map (ordre d'insertion = ordre d'éviction).
  entries.delete(key);
  entries.set(key, entry);
  return entry.data;
}

export function writePageCache(key, data, ttlMs = DEFAULT_TTL_MS) {
  if (!key) return;
  entries.delete(key);
  entries.set(key, { data, ts: Date.now(), ttlMs });
  while (entries.size > MAX_ENTRIES) {
    entries.delete(entries.keys().next().value);
  }
}

export function patchPageCache(key, patch) {
  const current = readPageCache(key);
  const base = current && typeof current === 'object' ? current : {};
  writePageCache(key, { ...base, ...patch });
}

export function clearPageCache(prefix = '') {
  if (!prefix) {
    entries.clear();
    return;
  }
  for (const key of entries.keys()) {
    if (key.startsWith(prefix)) entries.delete(key);
  }
}
