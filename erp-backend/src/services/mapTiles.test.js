const {
  PROVIDER_IDS,
  isValidTileUrl,
  normalizeProvider,
  resolveMapTiles,
  listMapProviders,
} = require('./mapTiles');

describe('mapTiles — fond de carte des sorties', () => {
  it('utilise CARTO sans clé par défaut', () => {
    const tiles = resolveMapTiles({});
    expect(tiles.provider).toBe('carto');
    expect(tiles.light).toContain('cartocdn.com/light_all');
    expect(tiles.dark).toContain('cartocdn.com/dark_all');
    expect(tiles.keyMissing).toBe(false);
    expect(tiles.hasKey).toBe(false);
  });

  it('ignore un fournisseur inconnu et retombe sur CARTO', () => {
    expect(normalizeProvider('google-maps')).toBe('carto');
    expect(normalizeProvider('  OSM ')).toBe('osm');
    expect(resolveMapTiles({ mapTileProvider: 'inconnu' }).provider).toBe('carto');
  });

  it('sert OpenStreetMap officiel sans clé, avec le thème clair dans les deux modes', () => {
    const tiles = resolveMapTiles({ mapTileProvider: 'osm' });
    expect(tiles.provider).toBe('osm');
    expect(tiles.light).toBe('https://tile.openstreetmap.org/{z}/{x}/{y}.png');
    expect(tiles.dark).toBe(tiles.light);
    expect(tiles.maxZoom).toBe(19);
  });

  it('injecte la clé du fournisseur à la place de {key} et l’encode', () => {
    const tiles = resolveMapTiles({ mapTileProvider: 'maptiler', mapTileApiKey: 'abc 123' });
    expect(tiles.provider).toBe('maptiler');
    expect(tiles.light).toContain('key=abc%20123');
    expect(tiles.dark).toContain('key=abc%20123');
    expect(tiles.hasKey).toBe(true);
  });

  it('revient à CARTO si le fournisseur exige une clé absente', () => {
    const tiles = resolveMapTiles({ mapTileProvider: 'maptiler', mapTileApiKey: '   ' });
    expect(tiles.provider).toBe('carto');
    expect(tiles.configuredProvider).toBe('maptiler');
    expect(tiles.keyMissing).toBe(true);
    expect(tiles.issues[0]).toMatch(/aucune clé api/i);
  });

  it('accepte un fournisseur personnalisé avec ses propres URL et sa mention', () => {
    const tiles = resolveMapTiles({
      mapTileProvider: 'custom',
      mapTileUrl: 'https://tuiles.exemple.ci/{z}/{x}/{y}.png?token={key}',
      mapTileUrlDark: 'https://tuiles.exemple.ci/nuit/{z}/{x}/{y}.png?token={key}',
      mapTileApiKey: 'secret-tuile',
      mapTileAttribution: '© Mon fournisseur',
    });
    expect(tiles.provider).toBe('custom');
    expect(tiles.light).toBe('https://tuiles.exemple.ci/{z}/{x}/{y}.png?token=secret-tuile');
    expect(tiles.dark).toBe('https://tuiles.exemple.ci/nuit/{z}/{x}/{y}.png?token=secret-tuile');
    expect(tiles.attribution).toBe('© Mon fournisseur');
  });

  it('refuse une URL personnalisée incomplète et bascule sur CARTO', () => {
    const tiles = resolveMapTiles({
      mapTileProvider: 'custom',
      mapTileUrl: 'https://tuiles.exemple.ci/{z}.png',
    });
    expect(tiles.provider).toBe('carto');
    expect(tiles.issues[0]).toMatch(/aucune url de tuiles valide/i);
  });

  it('valide les modèles d’URL de tuiles', () => {
    expect(isValidTileUrl('https://a.tiles/{z}/{x}/{y}.png')).toBe(true);
    expect(isValidTileUrl('http://localhost:8080/{z}/{x}/{y}.png')).toBe(true);
    expect(isValidTileUrl('https://a.tiles/{z}.png')).toBe(false);
    expect(isValidTileUrl('ftp://a.tiles/{z}/{x}/{y}.png')).toBe(false);
    expect(isValidTileUrl('')).toBe(false);
    expect(isValidTileUrl(null)).toBe(false);
  });

  it('expose les fournisseurs disponibles pour l’écran de paramétrage', () => {
    const providers = listMapProviders();
    expect(providers.map((provider) => provider.id)).toEqual(PROVIDER_IDS);
    expect(providers.find((provider) => provider.id === 'maptiler').requiresKey).toBe(true);
    expect(providers.find((provider) => provider.id === 'carto').requiresKey).toBe(false);
  });
});
