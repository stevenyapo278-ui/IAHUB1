const {
  normalizeText,
  rowIdentity,
  expectedTargets,
  evaluateCase,
  summarise,
  compareWithBaseline,
} = require('./retrievalEval');

const dcg = (gains) => gains.reduce((sum, gain, index) => sum + gain / Math.log2(index + 2), 0);

describe('normalizeText', () => {
  it('ignore la casse, les accents et les espaces multiples', () => {
    expect(normalizeText('  Réseau   TÉLÉPHONIQUE ')).toBe('reseau telephonique');
    expect(normalizeText(null)).toBe('');
  });
});

describe('rowIdentity', () => {
  it('lit les métadonnées JSONB renvoyées en chaîne', () => {
    const id = rowIdentity({
      id: 10,
      sourceType: 'INCOMING_EMAIL',
      sourceId: 42,
      metadata: '{"ticketId":"7"}',
    });
    expect(id).toEqual({
      chunkId: 10,
      documentId: null,
      sourceType: 'INCOMING_EMAIL',
      sourceId: 42,
      ticketId: 7,
    });
  });

  it('tolère des métadonnées illisibles', () => {
    expect(rowIdentity({ id: 1, metadata: 'pas du json' }).ticketId).toBeNull();
  });
});

describe('expectedTargets', () => {
  it('privilégie les fragments, puis les documents, puis les sources', () => {
    expect(expectedTargets({ chunkIds: [3], documentIds: [1], sources: [{ sourceType: 'X', sourceId: 1 }] }))
      .toEqual({ kind: 'chunkId', values: [3] });
    expect(expectedTargets({ documentIds: [1], sources: [{ sourceType: 'X', sourceId: 1 }] }))
      .toEqual({ kind: 'documentId', values: [1] });
    expect(expectedTargets({ sources: [{ sourceType: 'X', sourceId: 1 }] }))
      .toEqual({ kind: 'source', values: [{ sourceType: 'X', sourceId: 1 }] });
  });

  it('renvoie null quand la cible n’est pas énumérable', () => {
    expect(expectedTargets({ mustMatch: ['caisse'] })).toBeNull();
    expect(expectedTargets({})).toBeNull();
  });
});

describe('evaluateCase', () => {
  const kbRows = [
    { id: 101, documentId: 1, content: 'Procédure réseau', similarity: 0.8 },
    { id: 102, documentId: 2, content: 'Procédure VPN', similarity: 0.7 },
    { id: 103, documentId: 3, content: 'Procédure caisse', similarity: 0.6 },
  ];

  it('cas parfait : le bon document en tête', () => {
    const result = evaluateCase(kbRows, { id: 'kb-1', query: 'réseau', expected: { documentIds: [1] } }, 5);
    expect(result).toMatchObject({
      verified: true,
      hitAtK: 1,
      recallAtK: 1,
      mrr: 1,
      ndcgAtK: 1,
      firstRank: 1,
      expectedCount: 1,
      retrieved: 3,
    });
  });

  it('calcul le recall et la nDCG quand une seule des deux cibles remonte', () => {
    const result = evaluateCase(
      kbRows.slice(0, 2), // seuls les documents 1 et 2 sont remontés
      { id: 'kb-2', query: 'vpn', expected: { documentIds: [2, 3] } },
      5
    );
    expect(result.hitAtK).toBe(1);
    expect(result.recallAtK).toBeCloseTo(0.5);
    expect(result.mrr).toBeCloseTo(0.5); // trouvé au rang 2
    expect(result.ndcgAtK).toBeCloseTo(dcg([0, 1]) / dcg([1, 1]));
    expect(result.found).toBe(1);
  });

  it('un document hors du top-k ne compte pas comme trouvé', () => {
    const result = evaluateCase(
      kbRows,
      { id: 'kb-3', query: 'caisse', expected: { documentIds: [3] } },
      2
    );
    expect(result.firstRank).toBe(3);
    expect(result.hitAtK).toBe(0);
    expect(result.mrr).toBe(0);
    expect(result.ndcgAtK).toBe(0);
  });

  it('retrouve un fragment par son ticket (mails d’un même ticket)', () => {
    const rows = [
      { id: 1, sourceType: 'TICKET_MESSAGE', sourceId: 9, metadata: { ticketId: 7 }, content: 'a' },
      { id: 2, sourceType: 'TICKET_MESSAGE', sourceId: 8, metadata: { ticketId: 3 }, content: 'b' },
    ];
    const result = evaluateCase(rows, { id: 'mail-1', corpus: 'email', query: 'caisse', expected: { ticketIds: [3] } }, 5);
    expect(result.verified).toBe(true);
    expect(result.enumerable).toBe(false);
    expect(result.firstRank).toBe(2);
    expect(result.recallAtK).toBe(1); // cible unique → hit/miss
    expect(result.mrr).toBeCloseTo(0.5);
  });

  it('repli textuel : tous les termes doivent être présents, sans tenir compte des accents', () => {
    const rows = [
      { id: 1, content: 'Panne du réseau téléphonique' },
      { id: 2, content: 'Demande d’accès au VPN, formulaire à remplir' },
    ];
    const hit = evaluateCase(rows, { id: 'm-1', query: 'vpn', expected: { mustMatch: ['acces', 'VPN'] } }, 5);
    expect(hit.firstRank).toBe(2);
    expect(hit.hitAtK).toBe(1);

    const miss = evaluateCase(rows, { id: 'm-2', query: 'vpn', expected: { mustMatch: ['vpn', 'imprimante'] } }, 5);
    expect(miss.hitAtK).toBe(0);
    expect(miss.firstRank).toBeNull();
  });

  it('un cas sans critère est « non vérifié » et ne fabrique pas de score', () => {
    const result = evaluateCase(kbRows, { id: 'kb-4', query: '?' }, 5);
    expect(result.verified).toBe(false);
    expect(result.hitAtK).toBeNull();
    expect(result.mrr).toBeNull();
    expect(result.ndcgAtK).toBeNull();
  });

  it('tolère une réponse vide du retriever', () => {
    const result = evaluateCase([], { id: 'kb-5', query: 'x', expected: { documentIds: [1] } }, 5);
    expect(result.retrieved).toBe(0);
    expect(result.hitAtK).toBe(0);
    expect(result.firstRank).toBeNull();
  });

  it('ne dépasse jamais nDCG = 1 quand plusieurs résultats satisfont le même critère', () => {
    // Cas réel : « impression » apparaît dans 5 mails → 5 gains à 1 sans déduplication
    // donneraient nDCG ≈ 2.6 pour une seule cible attendue.
    const rows = Array.from({ length: 5 }, (_, i) => ({ id: 200 + i, content: 'Impression bloquée' }));
    const result = evaluateCase(rows, { id: 'dup', query: 'impression', expected: { mustMatch: ['impression'] } }, 5);
    expect(result.ndcgAtK).toBe(1);
    expect(result.recallAtK).toBe(1);
  });

  it('compte chaque cible énumérable une seule fois dans la nDCG', () => {
    const rows = [
      { id: 1, documentId: 4, content: 'a' },
      { id: 2, documentId: 4, content: 'b' }, // même document → pas un 2ᵉ gain
      { id: 3, documentId: 5, content: 'c' },
    ];
    const result = evaluateCase(rows, { id: 'docs', query: 'x', expected: { documentIds: [4, 5] } }, 5);
    expect(result.recallAtK).toBe(1);
    // Le doublon du document 4 ne crédite qu'une fois : la 2ᵉ cible est au rang 3.
    expect(result.ndcgAtK).toBeCloseTo(dcg([1, 0, 1]) / dcg([1, 1]));
    expect(result.ndcgAtK).toBeLessThanOrEqual(1);
  });
});

describe('summarise', () => {
  it('moyenne uniquement les cas vérifiés et compte les autres à part', () => {
    const evaluations = [
      { verified: true, hitAtK: 1, recallAtK: 1, mrr: 1, ndcgAtK: 1 },
      { verified: true, hitAtK: 0, recallAtK: 0, mrr: 0, ndcgAtK: 0 },
      { verified: false, hitAtK: null, recallAtK: null, mrr: null, ndcgAtK: null },
      { verified: false, error: 'embedding indisponible' },
    ];
    const summary = summarise(evaluations, 5);
    expect(summary).toMatchObject({
      k: 5,
      cases: 4,
      verifiedCases: 2,
      unverifiedCases: 1,
      errorCases: 1,
      hits: 1,
      hitRateAtK: 0.5,
      mrr: 0.5,
    });
  });

  it('ne renvoie pas 100 % quand rien n’est vérifiable', () => {
    const summary = summarise([{ verified: false, hitAtK: null }], 3);
    expect(summary.verifiedCases).toBe(0);
    expect(summary.hitRateAtK).toBeNull();
    expect(summary.mrr).toBeNull();
  });
});

describe('compareWithBaseline', () => {
  const baseline = {
    k: 5,
    hitRateAtK: 0.9,
    recallAtK: 0.8,
    mrr: 0.7,
    ndcgAtK: 0.75,
    caseHits: [
      { id: 'kb-1', hitAtK: 1 },
      { id: 'kb-2', hitAtK: 1 },
    ],
  };

  it('ne signale rien dans la tolérance', () => {
    const current = { ...baseline, hitRateAtK: 0.89, caseHits: baseline.caseHits };
    const { regressions, brokenCases } = compareWithBaseline(current, baseline, 0.02);
    expect(regressions).toEqual([]);
    expect(brokenCases).toEqual([]);
  });

  it('signale une baisse au-delà de la tolérance, avec le détail par métrique', () => {
    const current = {
      ...baseline,
      hitRateAtK: 0.8,
      mrr: 0.6,
      caseHits: [{ id: 'kb-1', hitAtK: 1 }, { id: 'kb-2', hitAtK: 0 }],
    };
    const { regressions, brokenCases } = compareWithBaseline(current, baseline, 0.02);
    expect(regressions.map((r) => r.metric)).toEqual(['hitRateAtK', 'mrr']);
    expect(regressions[0].delta).toBeCloseTo(-0.1);
    expect(brokenCases.map((c) => c.id)).toEqual(['kb-2']);
  });

  it('ignore les métriques absentes du fichier de référence', () => {
    const { regressions } = compareWithBaseline({ k: 5, mrr: 0.1 }, { k: 5 }, 0);
    expect(regressions).toEqual([]);
  });
});
