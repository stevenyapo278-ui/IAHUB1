/**
 * chunkReload.js
 * ───────────────
 * Détecte les assets Vite périmés (chunks JS ou CSS préchargés) après un déploiement
 * et force un rechargement automatique de la page pour récupérer les nouveaux fichiers.
 *
 * Cas couverts :
 *  - « Failed to fetch dynamically imported module » / « Loading chunk » (import() périmé)
 *  - « Unable to preload CSS for /assets/xxx.css » (feuille de style d'un chunk supprimée
 *    par un rebuild : l'onglet ouvert référence encore l'ancien hash)
 *  - « Importing a module script failed » / MIME invalide (proxy, redémarrage serveur)
 *
 * Protection anti-boucle : au maximum 2 rechargements, espacés d'au moins 10 s. Le garde
 * est remis à zéro après 60 s de fonctionnement stable, afin qu'un déploiement ultérieur
 * dans le même onglet puisse à nouveau être récupéré automatiquement.
 */

const STORAGE_KEY = '__chunk_reload_state';
const MIN_INTERVAL_MS = 10_000;
const MAX_ATTEMPTS = 2;
const RESET_AFTER_MS = 60_000;

const CHUNK_ERROR_PATTERNS = [
    'Unable to preload CSS',
    'Failed to fetch dynamically imported module',
    'error loading dynamically imported module',
    'Importing a module script failed',
    'Loading chunk',
    'Loading CSS chunk',
    'is not a valid JavaScript MIME type',
];

/**
 * Indique si l'erreur provient d'un asset périmé / indisponible (et non d'un bug applicatif).
 * @param {unknown} error
 * @returns {boolean}
 */
export function isChunkLoadError(error) {
    const message = typeof error === 'string'
        ? error
        : String(error?.message || error || '');
    return CHUNK_ERROR_PATTERNS.some((pattern) => message.includes(pattern));
}

function readState() {
    try {
        return JSON.parse(sessionStorage.getItem(STORAGE_KEY) || '{}') || {};
    } catch {
        return {};
    }
}

function writeState(state) {
    try {
        sessionStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
        // sessionStorage indisponible (navigation privée stricte) : on continue sans garde
    }
}

function clearState() {
    try {
        sessionStorage.removeItem(STORAGE_KEY);
    } catch {
        // ignore
    }
}

/**
 * Recharge la page si le quota de rechargements le permet.
 * @param {unknown} reason
 * @returns {boolean} true si un rechargement a été déclenché
 */
export function reloadForStaleChunks(reason) {
    const now = Date.now();
    const state = readState();
    const attempts = Number(state.attempts) || 0;
    const lastAt = Number(state.at) || 0;

    if (attempts >= MAX_ATTEMPTS || now - lastAt < MIN_INTERVAL_MS) {
        return false;
    }

    writeState({ attempts: attempts + 1, at: now });
    console.warn('[chunkReload] Asset obsolète détecté — rechargement automatique…', reason);
    // Laisse le temps d'écrire l'état avant la navigation
    setTimeout(() => window.location.reload(), 50);
    return true;
}

/**
 * Installe les écouteurs globaux de récupération.
 * À appeler une seule fois, au plus tôt dans le point d'entrée.
 */
export function installChunkReloadGuard() {
    // Un onglet resté ouvert longtemps peut retomber sur un asset périmé : on libère
    // le garde après une période stable pour autoriser une nouvelle récupération.
    const state = readState();
    if (state.at && Date.now() - Number(state.at) > RESET_AFTER_MS) {
        clearState();
    }
    setTimeout(clearState, RESET_AFTER_MS);

    // Vite intercepte les erreurs de préchargement CSS/JS et émet cet événement avant
    // de rejeter la promesse : preventDefault() évite la propagation vers React.
    window.addEventListener('vite:preloadError', (event) => {
        if (isChunkLoadError(event.payload) && reloadForStaleChunks(event.payload)) {
            event.preventDefault();
        }
    });

    window.addEventListener('error', (event) => {
        const candidate = event.message || event.error;
        if (isChunkLoadError(candidate)) {
            reloadForStaleChunks(candidate);
        }
    });

    // Les import() refusés remontent souvent en promesse non gérée
    window.addEventListener('unhandledrejection', (event) => {
        if (isChunkLoadError(event.reason)) {
            reloadForStaleChunks(event.reason);
        }
    });
}
