jest.mock('./mailAnalyzer', () => ({
  getActiveProviders: jest.fn(async () => [{ name: 'openai', keys: [{}], models: [{ name: 'gpt-4o' }] }]),
  callProviderWithFallback: jest.fn(),
  callAiWithRetry: jest.fn(async (fn) => fn()),
}));

const { getActiveProviders, callProviderWithFallback } = require('./mailAnalyzer');
const {
  buildLocationQuery,
  searchNominatim,
  searchWeb,
  suggestLocationCoordinates,
  getWebSearchConfig,
} = require('./locationGeocoder');

const LOCATION = {
  id: 7,
  name: 'TOTAL Cocody',
  completename: 'Côte d\'Ivoire > Abidjan > Cocody',
  address: 'Boulevard de France',
  town: 'Abidjan',
  country: 'Côte d\'Ivoire',
};

function nominatimResponse() {
  return {
    ok: true,
    status: 200,
    json: async () => ([
      { display_name: 'TOTAL Cocody, Boulevard de France, Cocody, Abidjan', lat: '5.3510', lon: '-3.9870', importance: 0.6, type: 'fuel' },
    ]),
  };
}

function jsonResponse(payload) {
  return { ok: true, status: 200, json: async () => payload };
}

beforeEach(() => {
  jest.clearAllMocks();
  delete process.env.TAVILY_API_KEY;
  delete process.env.SERPER_API_KEY;
  callProviderWithFallback.mockResolvedValue('{}');
});

afterEach(() => {
  delete process.env.TAVILY_API_KEY;
  delete process.env.SERPER_API_KEY;
});

describe('buildLocationQuery', () => {
  it('assemble nom, adresse, ville et pays sans les champs vides', () => {
    expect(buildLocationQuery(LOCATION)).toBe('TOTAL Cocody Boulevard de France Abidjan Côte d\'Ivoire');
    expect(buildLocationQuery({ name: 'Agence', town: 'INDÉTERMINÉ', address: '  ' })).toBe('Agence');
  });
});

describe('searchNominatim', () => {
  it('convertit les résultats OSM en candidats valides', async () => {
    const fetchImpl = jest.fn(async () => nominatimResponse());
    const results = await searchNominatim('TOTAL Cocody Abidjan', { fetchImpl });
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ source: 'OpenStreetMap', latitude: 5.351, longitude: -3.987 });
    expect(fetchImpl.mock.calls[0][0]).toContain('nominatim.openstreetmap.org');
  });

  it('retourne une liste vide si le service échoue', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const fetchImpl = jest.fn(async () => { throw new Error('réseau'); });
    await expect(searchNominatim('x', { fetchImpl })).resolves.toEqual([]);
    warn.mockRestore();
  });
});

describe('recherche web', () => {
  it('sans clé configurée : non configurée et aucun appel', async () => {
    expect(getWebSearchConfig()).toBeNull();
    const fetchImpl = jest.fn();
    const result = await searchWeb('TOTAL Cocody', { fetchImpl });
    expect(result.configured).toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('Tavily : mappe les résultats titre / URL / extrait', async () => {
    process.env.TAVILY_API_KEY = 'tvly-test';
    const fetchImpl = jest.fn(async () => jsonResponse({
      results: [{ title: 'TOTAL Cocody', url: 'https://exemple.ci/total', content: 'Station au Boulevard de France, Cocody.' }],
    }));
    const result = await searchWeb('TOTAL Cocody Abidjan', { fetchImpl });
    expect(result.configured).toBe(true);
    expect(result.provider).toBe('tavily');
    expect(result.results).toEqual([{ title: 'TOTAL Cocody', url: 'https://exemple.ci/total', snippet: 'Station au Boulevard de France, Cocody.' }]);
  });

  it('Serper : mappe les résultats organiques', async () => {
    process.env.SERPER_API_KEY = 'serper-test';
    const fetchImpl = jest.fn(async () => jsonResponse({
      organic: [{ title: 'TOTAL', link: 'https://exemple.ci', snippet: 'Adresse...' }],
    }));
    const result = await searchWeb('TOTAL Cocody', { fetchImpl });
    expect(result.provider).toBe('serper');
    expect(result.results[0]).toMatchObject({ title: 'TOTAL', url: 'https://exemple.ci', snippet: 'Adresse...' });
  });
});

describe('suggestLocationCoordinates', () => {
  it('IA sûre : proposition certaine avec coordonnées validées', async () => {
    process.env.TAVILY_API_KEY = 'tvly-test';
    const fetchImpl = jest.fn(async (url) => (url.includes('nominatim')
      ? nominatimResponse()
      : jsonResponse({ results: [{ title: 'TOTAL Cocody', url: 'https://exemple.ci', content: 'Boulevard de France' }] })));
    callProviderWithFallback.mockResolvedValue(JSON.stringify({
      latitude: 5.3510123, longitude: -3.9870456, confidence: 0.9,
      address: 'Boulevard de France, Cocody', town: 'Abidjan',
      explanation: 'Adresse confirmée par OpenStreetMap et un site.', sourceUrl: 'https://exemple.ci',
    }));

    const result = await suggestLocationCoordinates(LOCATION, { fetchImpl });
    expect(result.aiUsed).toBe(true);
    expect(result.usedWebSearch).toBe(true);
    expect(result.proposal).toMatchObject({
      latitude: 5.351012, longitude: -3.987046, confidence: 0.9, certain: true,
      sourceUrl: 'https://exemple.ci',
    });
  });

  it('IA incertaine : marque la proposition « à vérifier » sans la rendre certaine', async () => {
    const fetchImpl = jest.fn(async (url) => (url.includes('nominatim') ? nominatimResponse() : jsonResponse({ results: [] })));
    callProviderWithFallback.mockResolvedValue(JSON.stringify({
      latitude: null, longitude: null, confidence: 0.3,
      address: null, town: null, explanation: 'Plusieurs lieux possibles.', sourceUrl: null,
    }));

    const result = await suggestLocationCoordinates(LOCATION, { fetchImpl });
    expect(result.proposal).toMatchObject({ certain: false, source: 'OpenStreetMap' });
    expect(result.proposal.latitude).toBe(5.351);
    expect(result.proposal.explanation).toMatch(/vérifier/i);
  });

  it('sans IA ni OSM : aucune proposition', async () => {
    getActiveProviders.mockResolvedValueOnce([]);
    const fetchImpl = jest.fn(async () => jsonResponse([]));
    const result = await suggestLocationCoordinates(LOCATION, { fetchImpl });
    expect(result.aiUsed).toBe(false);
    expect(result.proposal).toBeNull();
  });

  it('sans fournisseur IA actif : candidat OSM marqué à vérifier', async () => {
    getActiveProviders.mockResolvedValueOnce([]);
    const fetchImpl = jest.fn(async (url) => (url.includes('nominatim') ? nominatimResponse() : jsonResponse({ results: [] })));
    const result = await suggestLocationCoordinates(LOCATION, { fetchImpl });
    expect(result.proposal).toMatchObject({ latitude: 5.351, longitude: -3.987, certain: false });
  });
});
