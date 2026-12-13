import api from '../api/client';

/**
 * releases.js (frontend)
 * ──────────────────────
 * Accès au journal des nouveautés exposé par /api/releases.
 *
 * L'état courant (version + nouveautés non vues) est mis en cache au niveau du
 * module : la fenêtre « Quoi de neuf ? », le badge de version de la sidebar et
 * la page d'historique partagent la même requête.
 */

let cachedState = null;
let inflightState = null;

export function getCachedReleaseState() {
  return cachedState;
}

export async function fetchReleaseState({ force = false } = {}) {
  if (cachedState && !force) return cachedState;
  if (inflightState && !force) return inflightState;

  inflightState = api
    .get('/releases/current')
    .then(({ data }) => {
      cachedState = data;
      return data;
    })
    .finally(() => {
      inflightState = null;
    });

  return inflightState;
}

/**
 * Accusé de lecture : mémorise côté serveur la version vue par l'utilisateur.
 * Sans argument, marque la version courante.
 */
export async function acknowledgeReleases(version) {
  const { data } = await api.post('/releases/seen', version ? { version } : {});
  cachedState = data;
  return data;
}

export async function fetchAllReleases() {
  const { data } = await api.get('/releases');
  return data;
}

/** Réinitialise le cache (déconnexion, changement de compte). */
export function resetReleaseCache() {
  cachedState = null;
  inflightState = null;
}
