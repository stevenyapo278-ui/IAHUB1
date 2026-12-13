const {
  DEFAULT_RRF_K,
  fuseHybridResults,
  applyRelevanceFloors,
  retrievalCandidateLimit,
} = require('./hybridFusion');

describe('fuseHybridResults (RRF)', () => {
  it('déduplique un fragment trouvé par les deux retrieveurs', () => {
    const fused = fuseHybridResults({
      vectorRows: [{ id: 1, similarity: 0.8 }],
      textRows: [{ id: 1, text_rank: 0.5 }],
    });
    expect(fused).toHaveLength(1);
    expect(fused[0].matched_by).toBe('both');
    expect(fused[0].similarity).toBe(0.8);
    expect(fused[0].text_rank).toBe(0.5);
  });

  it('classe par RRF : un fragment trouvé par les deux passe devant', () => {
    const fused = fuseHybridResults({
      vectorRows: [{ id: 1, similarity: 0.42 }, { id: 3, similarity: 0.41 }],
      textRows: [{ id: 2, text_rank: 0.9 }, { id: 1, text_rank: 0.2 }],
    });
    expect(fused.map((r) => r.id)).toEqual([1, 2, 3]);
    // rangs : 1 → (vecteur 1 + texte 2), 2 → texte 1, 3 → vecteur 2
    expect(fused[0].rrf_score).toBeGreaterThan(fused[1].rrf_score);
    expect(fused[1].rrf_score).toBeGreaterThan(fused[2].rrf_score);
  });

  it('à rang égal, un match lexical exact bat un match vecteur faible', () => {
    // Cas « TS-999 » : le vecteur renvoie un voisin sémantique mou, BM25 le bon chunk.
    const fused = fuseHybridResults({
      vectorRows: [{ id: 1, similarity: 0.4 }],
      textRows: [{ id: 2, text_rank: 0.9 }],
    });
    expect(fused[0].id).toBe(2);
    expect(fused[0].rrf_score).toBeCloseTo(fused[1].rrf_score); // même rang → départage par score
    expect(fused[0].combined_score).toBeGreaterThan(fused[1].combined_score);
  });

  it('un match lexical isolé remonte au niveau du haut du classement', () => {
    // Ancienne formule : 0.7*cos écrasait 0.3*ts_rank (~0.01) → un chunk trouvé
    // uniquement par mots-clés finissait dernier, voire sous le seuil de coupe.
    const vectorRows = Array.from({ length: 10 }, (_, i) => ({
      id: 100 + i,
      similarity: 0.9 - i * 0.01,
    }));
    const fused = fuseHybridResults({
      vectorRows,
      textRows: [{ id: 9, text_rank: 0.05 }],
    });
    const textPosition = fused.findIndex((r) => r.id === 9);
    expect(textPosition).toBeLessThan(2);
    // …et il passe devant la queue du classement vectoriel.
    expect(textPosition).toBeLessThan(fused.findIndex((r) => r.id === 104));
  });

  it('expose combined_score, rrf_score et matched_by pour l’API et l’UI', () => {
    const fused = fuseHybridResults({
      vectorRows: [{ id: 1, similarity: 1.4 }], // > 1 par sécurité : borné
      textRows: [{ id: 2, text_rank: 0.1 }, { id: 3, text_rank: 0.05 }],
    });
    for (const row of fused) {
      expect(row.combined_score).toBeGreaterThanOrEqual(0);
      expect(row.combined_score).toBeLessThanOrEqual(1);
      expect(typeof row.rrf_score).toBe('number');
      expect(['vector', 'text', 'both']).toContain(row.matched_by);
    }
    expect(fused.find((r) => r.id === 1).similarity).toBe(1);
    // Meilleur score lexical normalisé à 1, le suivant dégradé proportionnellement.
    expect(fused.find((r) => r.id === 2).text_rank).toBe(0.1);
  });

  it('normalise le lexical sur le meilleur ts_rank de la requête', () => {
    const fused = fuseHybridResults({
      vectorRows: [],
      textRows: [{ id: 2, text_rank: 0.4 }, { id: 3, text_rank: 0.2 }],
    });
    const byId = Object.fromEntries(fused.map((r) => [r.id, r]));
    expect(byId[2].combined_score).toBe(1);
    expect(byId[3].combined_score).toBeCloseTo(0.5);
    // Retriever unique : l’ordre équivaut au classement plein texte.
    expect(fused.map((r) => r.id)).toEqual([2, 3]);
  });

  it('ignore les lignes sans identifiant et tolère des entrées vides', () => {
    expect(fuseHybridResults({})).toEqual([]);
    expect(fuseHybridResults({ vectorRows: null, textRows: null })).toEqual([]);
    expect(fuseHybridResults({ vectorRows: [{ similarity: 0.9 }, { id: 2, similarity: 0.5 }] }))
      .toHaveLength(1);
  });

  it('utilise le k standard de RRF (60) et accepte un k personnalisé', () => {
    const ids = [{ id: 1, similarity: 0.9 }, { id: 2, similarity: 0.8 }];
    const [first] = fuseHybridResults({ vectorRows: ids });
    expect(first.rrf_score).toBeCloseTo(0.5 / (DEFAULT_RRF_K + 1));

    const [customFirst] = fuseHybridResults({ vectorRows: ids, rrfK: 10 });
    expect(customFirst.rrf_score).toBeCloseTo(0.5 / 11);
    // Le rangs relatifs restent identiques quel que soit k.
    expect(fuseHybridResults({ vectorRows: ids, rrfK: 10 }).map((r) => r.id)).toEqual([1, 2]);
  });

  it('supporte une clé d’identité différente de id', () => {
    const fused = fuseHybridResults({
      vectorRows: [{ chunkId: 7, similarity: 0.6 }],
      textRows: [{ chunkId: 7, text_rank: 0.3 }],
      idKey: 'chunkId',
    });
    expect(fused).toHaveLength(1);
    expect(fused[0].chunkId).toBe(7);
    expect(fused[0].matched_by).toBe('both');
  });
});

describe('applyRelevanceFloors', () => {
  const rows = [
    { id: 1, combined_score: 0.6 },
    { id: 2, combined_score: 0.2 },
    { id: 3, combined_score: 0.05 },
  ];

  it('applique le plancher absolu', () => {
    expect(applyRelevanceFloors(rows, { minScore: 0.15 }).map((r) => r.id)).toEqual([1, 2]);
  });

  it('le plancher absolu peut tout filtrer (les appelants ont un repli)', () => {
    expect(applyRelevanceFloors(rows, { minScore: 0.9 })).toEqual([]);
  });

  it('applique la coupe relative mais garde toujours le meilleur', () => {
    // 0.2 vaut 33 % du meilleur : écarté à 40 %, conservé à 30 %.
    expect(applyRelevanceFloors(rows, { relativeFloor: 0.4 }).map((r) => r.id)).toEqual([1]);
    expect(applyRelevanceFloors(rows, { relativeFloor: 0.3 }).map((r) => r.id)).toEqual([1, 2]);
    expect(applyRelevanceFloors([{ id: 9, combined_score: 0.13 }], { relativeFloor: 0.3 }))
      .toHaveLength(1);
  });

  it('ne filtre rien quand les seuils sont désactivés', () => {
    expect(applyRelevanceFloors(rows, {})).toHaveLength(3);
    expect(applyRelevanceFloors(null)).toEqual([]);
  });
});

describe('retrievalCandidateLimit', () => {
  it('demande un large pool quand un reranker affine ensuite', () => {
    expect(retrievalCandidateLimit(5, true)).toBe(100);
  });

  it('reste modéré sans reranker', () => {
    expect(retrievalCandidateLimit(5, false)).toBe(30);
    expect(retrievalCandidateLimit(20, false)).toBe(80);
  });
});
