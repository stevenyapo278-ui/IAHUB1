'use strict';

/**
 * Aide à la localisation des lieux : recherche web + géocodage OpenStreetMap
 * + IA pour proposer des coordonnées GPS.
 * ─────────────────────────────────────────────────────────────────────────
 * Rien n'est jamais enregistré automatiquement ici : le service renvoie une
 * proposition (coordonnées, adresse, score de confiance, explication). La vue
 * Lieux affiche les propositions aux administrateurs ; les lieux incertains
 * (confiance basse, réponses ambiguës) restent à valider par un admin.
 *
 * Sources :
 *  - recherche web : Tavily (TAVILY_API_KEY) ou Serper (SERPER_API_KEY), si
 *    une clé est configurée dans l'environnement ;
 *  - géocodage : Nominatim OpenStreetMap (sans clé) ;
 *  - IA : fournisseurs IA actifs du projet (getActiveProviders), qui compare
 *    le lieu, les résultats web et les candidats OSM pour choisir la position.
 *
 * Sans clé de recherche web ni fournisseur IA, le service renvoie quand même
 * les candidats OpenStreetMap, marqués « à vérifier ».
 */

const { getActiveProviders, callProviderWithFallback, callAiWithRetry } = require('./mailAnalyzer');

const NOMINATIM_URL = 'https://nominatim.openstreetmap.org/search';
const TAVILY_URL = 'https://api.tavily.com/search';
const SERPER_URL = 'https://google.serper.dev/search';
const USER_AGENT = 'Projet_IA_Hub/1.0 (ERP interne - aide localisation lieux)';
const REQUEST_TIMEOUT_MS = 8000;
const CERTAIN_THRESHOLD = 0.8;

function round6(value) {
  return Math.round(Number(value) * 1e6) / 1e6;
}

function isValidCoordinate(latitude, longitude) {
  const lat = Number(latitude);
  const lng = Number(longitude);
  return Number.isFinite(lat) && Number.isFinite(lng)
    && Math.abs(lat) <= 90 && Math.abs(lng) <= 180
    && !(lat === 0 && lng === 0);
}

function cleanField(value) {
  const text = String(value || '').trim();
  if (!text || /^ind[ée]termin[ée]$/i.test(text) || text === '-') return '';
  return text;
}

// Requête lisible : nom + adresse + ville + pays (sans les champs vides).
function buildLocationQuery(location = {}) {
  return [
    cleanField(location.name),
    cleanField(location.address),
    cleanField(location.town),
    cleanField(location.country),
  ].filter(Boolean).join(' ');
}

async function fetchWithTimeout(fetchImpl, url, options = {}) {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS) : null;
  try {
    return await fetchImpl(url, { ...options, ...(controller ? { signal: controller.signal } : {}) });
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// Géocodage OpenStreetMap (Nominatim) — sans clé, résultats candidats.
async function searchNominatim(query, { fetchImpl = null } = {}) {
  const doFetch = fetchImpl || (typeof fetch === 'function' ? fetch : null);
  if (!doFetch || !query) return [];
  const params = new URLSearchParams({
    q: query,
    format: 'jsonv2',
    limit: '5',
    addressdetails: '1',
    'accept-language': 'fr',
  });
  try {
    const response = await fetchWithTimeout(doFetch, `${NOMINATIM_URL}?${params.toString()}`, {
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
    });
    if (!response?.ok) return [];
    const payload = await response.json();
    if (!Array.isArray(payload)) return [];
    return payload
      .map((item) => ({
        source: 'OpenStreetMap',
        name: item.display_name || '',
        latitude: Number(item.lat),
        longitude: Number(item.lon),
        importance: Number(item.importance) || 0,
        type: item.type || '',
        url: `https://www.openstreetmap.org/?mlat=${Number(item.lat)}&mlon=${Number(item.lon)}#map=17/${Number(item.lat)}/${Number(item.lon)}`,
      }))
      .filter((item) => isValidCoordinate(item.latitude, item.longitude));
  } catch (err) {
    console.warn(`[locationGeocoder] Nominatim indisponible (${err.message})`);
    return [];
  }
}

// Recherche web : Tavily ou Serper selon la clé présente dans l'environnement.
function getWebSearchConfig() {
  if (process.env.TAVILY_API_KEY) return { provider: 'tavily', apiKey: process.env.TAVILY_API_KEY.trim() };
  if (process.env.SERPER_API_KEY) return { provider: 'serper', apiKey: process.env.SERPER_API_KEY.trim() };
  return null;
}

async function searchWeb(query, { fetchImpl = null } = {}) {
  const config = getWebSearchConfig();
  const doFetch = fetchImpl || (typeof fetch === 'function' ? fetch : null);
  if (!config || !doFetch || !query) return { configured: Boolean(config), provider: config?.provider || null, results: [] };

  try {
    let response;
    if (config.provider === 'tavily') {
      response = await fetchWithTimeout(doFetch, TAVILY_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ api_key: config.apiKey, query, max_results: 5, search_depth: 'basic' }),
      });
    } else {
      response = await fetchWithTimeout(doFetch, SERPER_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-API-KEY': config.apiKey },
        body: JSON.stringify({ q: query, hl: 'fr', gl: 'ci', num: 5 }),
      });
    }
    if (!response?.ok) {
      console.warn(`[locationGeocoder] Recherche web ${config.provider} : HTTP ${response?.status || 'réseau'}`);
      return { configured: true, provider: config.provider, results: [] };
    }
    const payload = await response.json();
    const rawResults = config.provider === 'tavily'
      ? (Array.isArray(payload?.results) ? payload.results : [])
      : (Array.isArray(payload?.organic) ? payload.organic : []);
    return {
      configured: true,
      provider: config.provider,
      results: rawResults.slice(0, 5).map((item) => ({
        title: item.title || '',
        url: item.url || item.link || '',
        snippet: String(item.content || item.snippet || '').slice(0, 600),
      })),
    };
  } catch (err) {
    console.warn(`[locationGeocoder] Recherche web ${config.provider} échouée (${err.message})`);
    return { configured: true, provider: config.provider, results: [] };
  }
}

function buildPrompt(location, osmCandidates, webResults) {
  const osmText = osmCandidates.length > 0
    ? osmCandidates.map((candidate, index) => `${index + 1}. ${candidate.name} (${candidate.latitude}, ${candidate.longitude}) — importance ${candidate.importance}`).join('\n')
    : 'Aucun candidat.';
  const webText = webResults.length > 0
    ? webResults.map((item, index) => `${index + 1}. ${item.title}\nURL: ${item.url}\nExtrait: ${item.snippet}`).join('\n')
    : 'Aucun résultat web.';

  return `Tu aides à localiser un lieu (magasin, agence ou bureau) pour l'ERP.
Lieu à localiser :
- Nom : ${cleanField(location.name) || '(vide)'}
- Nom complet : ${cleanField(location.completename) || '(vide)'}
- Adresse : ${cleanField(location.address) || '(vide)'}
- Ville : ${cleanField(location.town) || '(vide)'}
- Pays : ${cleanField(location.country) || '(vide)'}

Candidats de géocodage OpenStreetMap :
${osmText}

Résultats de recherche web :
${webText}

Réponds STRICTEMENT avec un objet JSON, sans texte autour :
{"latitude": number|null, "longitude": number|null, "confidence": number entre 0 et 1, "address": string|null, "town": string|null, "explanation": string, "sourceUrl": string|null}

Règles :
- N'invente jamais de coordonnées. Utilise uniquement les coordonnées des candidats OSM ou celles explicitement citées dans les résultats web.
- Si les informations sont ambiguës, incomplètes ou concernent plusieurs lieux différents, mets une confiance basse (≤ 0.5) et latitude/longitude à null.
- Une adresse précise (rue/quartier/ville) confirmée par une source (OSM ou site officiel) justifie une confiance ≥ 0.8.
- L'explication doit être courte (1 à 2 phrases) et en français.`;
}

function parseAiJson(raw) {
  if (typeof raw !== 'string') return null;
  const match = raw.match(/\{[\s\S]*\}/);
  if (!match) return null;
  try {
    return JSON.parse(match[0]);
  } catch {
    return null;
  }
}

function clampConfidence(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 0;
  return Math.min(1, Math.max(0, number));
}

/**
 * Propose des coordonnées pour un lieu.
 * Retourne { proposal, usedWebSearch, webSearchConfigured, webSearchProvider, osmCandidates, aiUsed }.
 * `proposal` est null si aucune piste exploitable n'a été trouvée.
 */
async function suggestLocationCoordinates(location, { fetchImpl = null, skipAi = false } = {}) {
  const query = buildLocationQuery(location);
  const town = cleanField(location.town);
  const country = cleanField(location.country);

  // 1. Géocodage OpenStreetMap : requête complète, puis nom + ville si vide.
  let osmCandidates = await searchNominatim(query, { fetchImpl });
  if (osmCandidates.length === 0 && town && cleanField(location.name)) {
    osmCandidates = await searchNominatim(`${cleanField(location.name)} ${town} ${country}`.trim(), { fetchImpl });
  }

  // 2. Recherche web (si une clé est configurée).
  const webQuery = [cleanField(location.name), town, country, 'adresse coordonnées GPS'].filter(Boolean).join(' ');
  const web = await searchWeb(webQuery, { fetchImpl });
  const webResults = web.results;

  // 3. Analyse IA : compare lieu + résultats web + candidats OSM.
  let aiUsed = false;
  let aiAnswer = null;
  if (!skipAi) {
    try {
      const providers = await getActiveProviders();
      if (Array.isArray(providers) && providers.length > 0) {
        const prompt = buildPrompt(location, osmCandidates, webResults);
        const raw = await callAiWithRetry(
          () => callProviderWithFallback(providers, prompt, 'background', { source: 'locationGeocoding' }),
          { maxRetries: 2, baseDelay: 800 }
        );
        aiAnswer = parseAiJson(raw);
        aiUsed = Boolean(aiAnswer);
      }
    } catch (err) {
      console.warn(`[locationGeocoder] Analyse IA échouée (${err.message})`);
    }
  }

  const base = {
    usedWebSearch: webResults.length > 0,
    webSearchConfigured: web.configured,
    webSearchProvider: web.provider,
    webResultCount: webResults.length,
    osmCandidates: osmCandidates.slice(0, 3),
    aiUsed,
  };

  // 4. Proposition IA si coordonnées valides.
  if (aiAnswer && isValidCoordinate(aiAnswer.latitude, aiAnswer.longitude)) {
    const confidence = clampConfidence(aiAnswer.confidence);
    return {
      ...base,
      proposal: {
        latitude: round6(aiAnswer.latitude),
        longitude: round6(aiAnswer.longitude),
        confidence,
        certain: confidence >= CERTAIN_THRESHOLD,
        address: cleanField(aiAnswer.address) || null,
        town: cleanField(aiAnswer.town) || null,
        explanation: String(aiAnswer.explanation || '').slice(0, 500),
        sourceUrl: aiAnswer.sourceUrl || null,
        source: aiUsed ? 'IA + recherche' : 'OpenStreetMap',
      },
    };
  }

  // 5. Sans coordonnées IA : on propose le meilleur candidat OSM, marqué à vérifier.
  if (osmCandidates.length > 0) {
    const best = osmCandidates[0];
    const ambiguous = osmCandidates.length > 1 && osmCandidates[1].name !== best.name ? 0.35 : 0.45;
    return {
      ...base,
      proposal: {
        latitude: round6(best.latitude),
        longitude: round6(best.longitude),
        confidence: ambiguous,
        certain: false,
        address: best.name || null,
        town: town || null,
        explanation: osmCandidates.length > 1
          ? 'Plusieurs lieux correspondent dans OpenStreetMap : à vérifier par un administrateur.'
          : 'Candidat unique trouvé dans OpenStreetMap, non confirmé par l’IA : à vérifier par un administrateur.',
        sourceUrl: best.url || null,
        source: 'OpenStreetMap',
      },
    };
  }

  return {
    ...base,
    proposal: aiAnswer && aiAnswer.explanation
      ? {
          latitude: null,
          longitude: null,
          confidence: clampConfidence(aiAnswer.confidence),
          certain: false,
          address: cleanField(aiAnswer.address) || null,
          town: cleanField(aiAnswer.town) || null,
          explanation: String(aiAnswer.explanation).slice(0, 500),
          sourceUrl: aiAnswer.sourceUrl || null,
          source: 'IA',
        }
      : null,
  };
}

module.exports = {
  NOMINATIM_URL,
  TAVILY_URL,
  SERPER_URL,
  CERTAIN_THRESHOLD,
  isValidCoordinate,
  buildLocationQuery,
  getWebSearchConfig,
  searchNominatim,
  searchWeb,
  suggestLocationCoordinates,
};
