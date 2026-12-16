const {
  resolveRouting,
  buildOsrmUrl,
  buildTomTomUrl,
  parseOsrmResponse,
  parseTomTomResponse,
  computeRoadRoute,
} = require('./routingService');

const POINTS = [
  { latitude: 5.36, longitude: -4.01 },
  { latitude: 5.36, longitude: -4.0 },
  { latitude: 5.34, longitude: -3.99 },
];

describe('resolveRouting — configuration fournisseur', () => {
  it('OSRM par défaut, sans clé et sans trafic', () => {
    const config = resolveRouting({});
    expect(config.provider).toBe('osrm');
    expect(config.requiresKey).toBeUndefined();
    expect(config.traffic).toBe(false);
    expect(config.baseUrl).toMatch(/router\.project-osrm\.org/);
  });

  it('TomTom avec clé : trafic activé', () => {
    const config = resolveRouting({ routingProvider: 'tomtom', routingApiKey: 'abc' });
    expect(config.provider).toBe('tomtom');
    expect(config.traffic).toBe(true);
    expect(config.apiKey).toBe('abc');
  });

  it('TomTom sans clé : repli sur OSRM avec message', () => {
    const config = resolveRouting({ routingProvider: 'tomtom' });
    expect(config.provider).toBe('osrm');
    expect(config.keyMissing).toBe(true);
    expect(config.issues[0]).toMatch(/clé API/i);
  });
});

describe('construction des URL', () => {
  it('OSRM : longitude,latitude séparés par des points-virgules', () => {
    const url = buildOsrmUrl(POINTS, { baseUrl: 'https://osrm.test' });
    expect(url).toBe('https://osrm.test/route/v1/driving/-4.01,5.36;-4,5.36;-3.99,5.34?overview=full&geometries=geojson&steps=false');
  });

  it('TomTom : latitude,longitude, traffic=true et heure de départ', () => {
    const url = buildTomTomUrl(POINTS, { apiKey: 'KEY' }, '2026-12-16T08:00:00.000Z');
    expect(url).toContain('/routing/1/calculateRoute/5.36,-4.01:5.36,-4:5.34,-3.99/json?');
    expect(url).toContain('key=KEY');
    expect(url).toContain('traffic=true');
    expect(url).toContain('departAt=2026-12-16T08%3A00%3A00');
  });
});

describe('analyse des réponses', () => {
  it('OSRM : distance, durée et tracé [lat,lng]', () => {
    const result = parseOsrmResponse({
      routes: [{
        distance: 12500,
        duration: 1500,
        geometry: { coordinates: [[-4.01, 5.36], [-4.0, 5.36], [-3.99, 5.34]] },
        legs: [
          { distance: 5000, duration: 600 },
          { distance: 7500, duration: 900 },
        ],
      }],
    });
    expect(result.provider).toBe('osrm');
    expect(result.trafficIncluded).toBe(false);
    expect(result.totalDistanceKm).toBe(12.5);
    expect(result.totalDurationMin).toBe(25);
    expect(result.legs).toEqual([
      { distanceKm: 5, durationMin: 10, trafficDelayMin: 0 },
      { distanceKm: 7.5, durationMin: 15, trafficDelayMin: 0 },
    ]);
    expect(result.geometry).toEqual([[5.36, -4.01], [5.36, -4], [5.34, -3.99]]);
  });

  it('OSRM : réponse sans route → null', () => {
    expect(parseOsrmResponse({ code: 'NoRoute' })).toBeNull();
  });

  it('TomTom : durée avec trafic et retard', () => {
    const result = parseTomTomResponse({
      routes: [{
        summary: { lengthInMeters: 8000, travelTimeInSeconds: 1200, trafficDelayInSeconds: 300 },
        legs: [
          { summary: { lengthInMeters: 3000, travelTimeInSeconds: 400, trafficDelayInSeconds: 120 }, points: [{ latitude: 5.36, longitude: -4.01 }, { latitude: 5.35, longitude: -4.0 }] },
          { summary: { lengthInMeters: 5000, travelTimeInSeconds: 800, trafficDelayInSeconds: 180 }, points: [{ latitude: 5.35, longitude: -4.0 }, { latitude: 5.34, longitude: -3.99 }] },
        ],
      }],
    });
    expect(result.provider).toBe('tomtom');
    expect(result.trafficIncluded).toBe(true);
    expect(result.trafficDelayMin).toBe(5);
    expect(result.totalDistanceKm).toBe(8);
    expect(result.totalDurationMin).toBe(20);
    expect(result.legs[0].trafficDelayMin).toBe(2);
    expect(result.geometry).toHaveLength(4);
  });
});

describe('computeRoadRoute — appel réseau', () => {
  it('retourne null si moins de deux points', async () => {
    await expect(computeRoadRoute([POINTS[0]], { config: resolveRouting({}) })).resolves.toBeNull();
  });

  it('retourne null si le serveur répond en erreur', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const fetchImpl = jest.fn(async () => ({ ok: false, status: 503, json: async () => ({}) }));
    const result = await computeRoadRoute(POINTS, { config: resolveRouting({}), fetchImpl });
    expect(result).toBeNull();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it('retourne null si le réseau échoue', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const fetchImpl = jest.fn(async () => { throw new Error('timeout'); });
    const result = await computeRoadRoute(POINTS, { config: resolveRouting({}), fetchImpl });
    expect(result).toBeNull();
    warn.mockRestore();
  });

  it('retourne l’itinéraire OSRM quand le serveur répond', async () => {
    const fetchImpl = jest.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        routes: [{
          distance: 6000,
          duration: 720,
          geometry: { coordinates: [[-4.01, 5.36], [-3.99, 5.34]] },
          legs: [{ distance: 3000, duration: 360 }, { distance: 3000, duration: 360 }],
        }],
      }),
    }));
    const result = await computeRoadRoute(POINTS, { config: resolveRouting({}), fetchImpl });
    expect(result).toMatchObject({ provider: 'osrm', totalDistanceKm: 6, totalDurationMin: 12 });
    expect(result.legs).toHaveLength(2);
  });
});
