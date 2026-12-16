'use strict';

/**
 * Calcul d'itinéraires routiers réels pour la vue Sorties.
 * ─────────────────────────────────────────────────────────────────────────
 * Remplace le calcul « à vol d'oiseau » (Haversine) par de vraies routes :
 * distance et durée par la route, tracé qui suit les rues, et — quand le
 * fournisseur le permet — durée avec le trafic à l'heure de départ prévue.
 *
 * Fournisseurs :
 *  - osrm (défaut) : serveur de démonstration public OSRM, aucune clé, pas de
 *    trafic en direct (vitesses moyennes des routes) ;
 *  - tomtom : clé API requise, trafic réel à l'heure de départ (traffic=true).
 *
 * La clé est une clé serveur (appelée par le backend) : elle n'est jamais
 * renvoyée au navigateur ni journalisée. En cas d'échec ou d'absence de clé,
 * l'appelant retombe automatiquement sur l'estimation Haversine.
 */

const DEFAULT_OSRM_BASE_URL = 'https://router.project-osrm.org';
const TOMTOM_BASE_URL = 'https://api.tomtom.com';
const REQUEST_TIMEOUT_MS = 8000;

const PROVIDERS = {
  osrm: {
    id: 'osrm',
    label: 'OSRM (routes réelles, sans trafic)',
    requiresKey: false,
    traffic: false,
    description: 'Itinéraires routiers réels et tracé sur les rues. Aucune clé, aucun trafic en direct.',
  },
  tomtom: {
    id: 'tomtom',
    label: 'TomTom (routes réelles + trafic)',
    requiresKey: true,
    traffic: true,
    description: 'Itinéraires réels avec le trafic estimé à l’heure de départ. Clé API TomTom requise.',
  },
};

const PROVIDER_IDS = Object.keys(PROVIDERS);

function normalizeRoutingProvider(value) {
  const provider = String(value || '').trim().toLowerCase();
  return PROVIDER_IDS.includes(provider) ? provider : 'osrm';
}

// Fusionne la configuration stockée en un objet exploitable. Un fournisseur
// qui exige une clé absente retombe sur OSRM (routes réelles sans trafic) :
// mieux vaut un itinéraire réel qu'une erreur bloquante.
function resolveRouting(settings = {}) {
  const provider = normalizeRoutingProvider(settings.routingProvider);
  const preset = PROVIDERS[provider];
  const apiKey = String(settings.routingApiKey || '').trim();
  const customBase = String(settings.routingBaseUrl || '').trim().replace(/\/+$/, '');
  const keyMissing = preset.requiresKey && !apiKey;

  if (keyMissing) {
    return {
      provider: 'osrm',
      configuredProvider: provider,
      label: PROVIDERS.osrm.label,
      apiKey: '',
      baseUrl: customBase || DEFAULT_OSRM_BASE_URL,
      traffic: false,
      hasKey: false,
      keyMissing: true,
      issues: [`Aucune clé API renseignée pour ${preset.label} : itinéraires réels sans trafic (OSRM) utilisés en secours.`],
    };
  }

  return {
    provider,
    configuredProvider: provider,
    label: preset.label,
    apiKey,
    baseUrl: provider === 'osrm' ? (customBase || DEFAULT_OSRM_BASE_URL) : TOMTOM_BASE_URL,
    traffic: preset.traffic,
    hasKey: apiKey.length > 0,
    keyMissing: false,
    issues: [],
  };
}

function listRoutingProviders() {
  return PROVIDER_IDS.map((id) => ({ ...PROVIDERS[id] }));
}

function round1(value) {
  return Math.round(Number(value) * 10) / 10;
}

function round2(value) {
  return Math.round(Number(value) * 100) / 100;
}

function buildOsrmUrl(points, config) {
  const coords = points
    .map((point) => `${Number(point.longitude)},${Number(point.latitude)}`)
    .join(';');
  return `${config.baseUrl}/route/v1/driving/${coords}?overview=full&geometries=geojson&steps=false`;
}

function buildTomTomUrl(points, config, departAt) {
  const locations = points
    .map((point) => `${Number(point.latitude)},${Number(point.longitude)}`)
    .join(':');
  const params = new URLSearchParams({
    key: config.apiKey,
    travelMode: 'car',
    routeType: 'fastest',
    traffic: 'true',
  });
  const depart = departAt ? new Date(departAt) : null;
  if (depart && !Number.isNaN(depart.getTime())) {
    // Format attendu par TomTom : AAAA-MM-JJThh:mm:ss (sans millisecondes ni Z).
    params.set('departAt', depart.toISOString().slice(0, 19));
  }
  return `${TOMTOM_BASE_URL}/routing/1/calculateRoute/${locations}/json?${params.toString()}`;
}

// Convertit la réponse OSRM en résultat normalisé. Retourne null si la forme
// ne correspond pas (mieux vaut l'estimation de secours qu'un plantage).
function parseOsrmResponse(payload) {
  const route = payload?.routes?.[0];
  if (!route || !Array.isArray(route.legs) || route.legs.length === 0) return null;

  const geometry = Array.isArray(route.geometry?.coordinates)
    ? route.geometry.coordinates
        .filter((coord) => Array.isArray(coord) && coord.length >= 2)
        .map(([lng, lat]) => [Number(lat), Number(lng)])
    : [];

  const legs = route.legs.map((leg) => ({
    distanceKm: round2(Number(leg.distance || 0) / 1000),
    durationMin: Math.round(Number(leg.duration || 0) / 60),
    trafficDelayMin: 0,
  }));

  return {
    provider: 'osrm',
    trafficIncluded: false,
    trafficDelayMin: 0,
    totalDistanceKm: round1(Number(route.distance || 0) / 1000),
    totalDurationMin: Math.round(Number(route.duration || 0) / 60),
    legs,
    geometry,
  };
}

// Convertit la réponse TomTom en résultat normalisé (durée avec trafic).
function parseTomTomResponse(payload) {
  const route = payload?.routes?.[0];
  const summary = route?.summary;
  if (!route || !summary || !Array.isArray(route.legs) || route.legs.length === 0) return null;

  const geometry = [];
  for (const leg of route.legs) {
    for (const point of (leg.points || [])) {
      if (point && Number.isFinite(Number(point.latitude)) && Number.isFinite(Number(point.longitude))) {
        geometry.push([Number(point.latitude), Number(point.longitude)]);
      }
    }
  }

  const legs = route.legs.map((leg) => {
    const legSummary = leg.summary || {};
    return {
      distanceKm: round2(Number(legSummary.lengthInMeters || 0) / 1000),
      durationMin: Math.round(Number(legSummary.travelTimeInSeconds || 0) / 60),
      trafficDelayMin: Math.round(Number(legSummary.trafficDelayInSeconds || 0) / 60),
    };
  });

  return {
    provider: 'tomtom',
    trafficIncluded: true,
    trafficDelayMin: Math.round(Number(summary.trafficDelayInSeconds || 0) / 60),
    totalDistanceKm: round1(Number(summary.lengthInMeters || 0) / 1000),
    totalDurationMin: Math.round(Number(summary.travelTimeInSeconds || 0) / 60),
    legs,
    geometry,
  };
}

/**
 * Calcule l'itinéraire routier réel passant par `points` dans l'ordre donné.
 * Retourne null en cas d'échec (réseau, quota, clé invalide, réponse vide) :
 * l'appelant retombe alors sur l'estimation Haversine.
 *
 * @param {Array<{latitude:number, longitude:number}>} points au moins 2 points
 * @param {object} options
 * @param {object} options.config configuration résolue (resolveRouting)
 * @param {string|Date} [options.departAt] heure de départ prévue (trafic TomTom)
 * @param {Function} [options.fetchImpl] injectable pour les tests
 */
async function computeRoadRoute(points, { config, departAt = null, fetchImpl = null } = {}) {
  if (!Array.isArray(points) || points.length < 2) return null;
  if (!config?.provider) return null;

  const doFetch = fetchImpl || (typeof fetch === 'function' ? fetch : null);
  // En test, aucun appel réseau réel n'est fait sans fetch injecté.
  if (!doFetch || (process.env.NODE_ENV === 'test' && !fetchImpl)) return null;

  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS) : null;

  try {
    const url = config.provider === 'tomtom'
      ? buildTomTomUrl(points, config, departAt)
      : buildOsrmUrl(points, config);

    const response = await doFetch(url, controller ? { signal: controller.signal } : undefined);
    if (!response || !response.ok) {
      console.warn(`[routingService] Réponse ${config.provider} invalide (${response?.status || 'réseau'}) : estimation à vol d'oiseau utilisée.`);
      return null;
    }
    const payload = await response.json();
    const parsed = config.provider === 'tomtom'
      ? parseTomTomResponse(payload)
      : parseOsrmResponse(payload);
    if (!parsed) {
      console.warn(`[routingService] Réponse ${config.provider} illisible : estimation à vol d'oiseau utilisée.`);
      return null;
    }
    return parsed;
  } catch (err) {
    console.warn(`[routingService] Calcul d'itinéraire ${config.provider} échoué (${err.message}) : estimation à vol d'oiseau utilisée.`);
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

module.exports = {
  DEFAULT_OSRM_BASE_URL,
  TOMTOM_BASE_URL,
  PROVIDERS,
  PROVIDER_IDS,
  normalizeRoutingProvider,
  resolveRouting,
  listRoutingProviders,
  buildOsrmUrl,
  buildTomTomUrl,
  parseOsrmResponse,
  parseTomTomResponse,
  computeRoadRoute,
};
