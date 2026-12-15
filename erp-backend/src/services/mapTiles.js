'use strict';

/**
 * Fond de carte des vues Sorties / Lieux.
 * ─────────────────────────────────────────────────────────────────────────
 * Source de vérité unique des tuiles cartographiques : les fournisseurs connus
 * sont décrits ici, l'admin peut surcharger URL/clé/mention dans
 * Paramètres > Autres intégrations (table SystemSettings).
 *
 * Aucune clé n'est nécessaire pour CARTO (défaut) ni pour OpenStreetMap : ce
 * sont des services de tuiles libres. Les fournisseurs commerciaux (MapTiler,
 * Stadia, Thunderforest…) exigent une clé, insérée dans le champ « Clé API » et
 * substituée au marqueur {key} de l'URL.
 *
 * Les URL de tuiles sont publiques par nature (elles partent dans le navigateur
 * pour dessiner la carte) : la clé n'est donc ni chiffrée au repos ni masquée à
 * l'utilisateur connecté, contrairement aux clés d'API serveur.
 */

const PROVIDERS = {
  carto: {
    label: 'CARTO (OpenStreetMap)',
    light: 'https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png',
    dark: 'https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png',
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a> &copy; <a href="https://carto.com/attributions" target="_blank" rel="noreferrer">CARTO</a>',
    subdomains: ['a', 'b', 'c', 'd'],
    maxZoom: 20,
    requiresKey: false,
  },
  osm: {
    label: 'OpenStreetMap (tuiles officielles)',
    light: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    // OSM ne publie pas de variante sombre : le thème clair sert aux deux modes.
    dark: null,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a>',
    subdomains: [],
    maxZoom: 19,
    requiresKey: false,
  },
  maptiler: {
    label: 'MapTiler (clé requise)',
    light: 'https://api.maptiler.com/maps/streets-v2/{z}/{x}/{y}.png?key={key}',
    dark: 'https://api.maptiler.com/maps/streets-v2-dark/{z}/{x}/{y}.png?key={key}',
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a> &copy; <a href="https://www.maptiler.com/copyright/" target="_blank" rel="noreferrer">MapTiler</a>',
    subdomains: [],
    maxZoom: 20,
    requiresKey: true,
  },
  custom: {
    label: 'Fournisseur personnalisé',
    light: null,
    dark: null,
    attribution: '',
    subdomains: [],
    maxZoom: 20,
    requiresKey: false,
  },
};

const PROVIDER_IDS = Object.keys(PROVIDERS);
const TILE_PLACEHOLDER_KEYS = ['{z}', '{x}', '{y}'];

/** Vrai si l'URL est un modèle de tuiles exploitable par Leaflet. */
function isValidTileUrl(value) {
  if (typeof value !== 'string') return false;
  const url = value.trim();
  if (!/^https?:\/\//i.test(url)) return false;
  // eslint-disable-next-line no-useless-escape
  return TILE_PLACEHOLDER_KEYS.every((placeholder) => url.includes(placeholder));
}

/** Injecte la clé du fournisseur à la place du marqueur {key}. */
function applyKey(template, key) {
  if (!template) return null;
  if (!key) return template;
  return template.replace(/\{key\}/g, encodeURIComponent(key));
}

function normalizeProvider(value) {
  const provider = String(value || '').trim().toLowerCase();
  return PROVIDER_IDS.includes(provider) ? provider : 'carto';
}

/**
 * Résout la configuration stockée en un objet prêt pour Leaflet.
 * Retombe sur CARTO si le fournisseur choisi exige une clé absente : mieux vaut
 * une carte fonctionnelle qu'une carte grise.
 */
function resolveMapTiles(settings = {}) {
  const provider = normalizeProvider(settings.mapTileProvider);
  const preset = PROVIDERS[provider];
  const key = String(settings.mapTileApiKey || '').trim();

  const customLight = isValidTileUrl(settings.mapTileUrl) ? settings.mapTileUrl.trim() : null;
  const customDark = isValidTileUrl(settings.mapTileUrlDark) ? settings.mapTileUrlDark.trim() : null;

  let light = preset.light;
  let dark = preset.dark;
  if (provider === 'custom') {
    light = customLight;
    dark = customDark;
  }

  const keyMissing = preset.requiresKey && !key;
  // Un fournisseur « personnalisé » sans URL valide n'a rien à afficher non plus.
  const unusable = keyMissing || (provider === 'custom' && !light);

  if (unusable) {
    const fallback = PROVIDERS.carto;
    return {
      provider: 'carto',
      configuredProvider: provider,
      label: fallback.label,
      light: fallback.light,
      dark: fallback.dark,
      attribution: fallback.attribution,
      subdomains: fallback.subdomains,
      maxZoom: fallback.maxZoom,
      hasKey: key.length > 0,
      keyMissing,
      issues: keyMissing
        ? [`Aucune clé API renseignée pour ${preset.label} : fond de carte CARTO utilisé en secours.`]
        : ['Aucune URL de tuiles valide pour le fournisseur personnalisé : fond de carte CARTO utilisé en secours.'],
    };
  }

  const attribution = String(settings.mapTileAttribution || '').trim() || preset.attribution;

  return {
    provider,
    configuredProvider: provider,
    label: preset.label,
    light: applyKey(light, key),
    dark: applyKey(dark || light, key),
    attribution,
    subdomains: preset.subdomains,
    maxZoom: preset.maxZoom,
    hasKey: key.length > 0,
    keyMissing: false,
    issues: [],
  };
}

/** Libellé + métadonnées des fournisseurs, pour alimenter l'écran de paramétrage. */
function listMapProviders() {
  return PROVIDER_IDS.map((id) => ({
    id,
    label: PROVIDERS[id].label,
    requiresKey: PROVIDERS[id].requiresKey,
    supportsDark: Boolean(PROVIDERS[id].dark),
    maxZoom: PROVIDERS[id].maxZoom,
    // Modèles publics, utilisés par l'écran de paramétrage pour tester une
    // combinaison avant enregistrement (aucun appel serveur nécessaire).
    light: PROVIDERS[id].light,
    dark: PROVIDERS[id].dark,
    attribution: PROVIDERS[id].attribution,
  }));
}

module.exports = {
  PROVIDERS,
  PROVIDER_IDS,
  isValidTileUrl,
  normalizeProvider,
  resolveMapTiles,
  listMapProviders,
};
