jest.mock('../prismaClient', () => ({ $queryRawUnsafe: jest.fn() }));
jest.mock('../utils/embeddings', () => ({
  generateEmbedding: jest.fn().mockResolvedValue(new Array(768).fill(0.01)),
  toVectorLiteral: jest.fn(() => '[0.01]'),
}));
jest.mock('../utils/reranking', () => ({
  listRerankCandidates: jest.fn().mockResolvedValue([]),
  rerank: jest.fn(async (_query, rows) => rows),
}));

const prisma = require('../prismaClient');
const { generateEmbedding } = require('../utils/embeddings');
const { listRerankCandidates, rerank } = require('../utils/reranking');
const { searchKnowledge } = require('./knowledgeSearch');

describe('searchKnowledge (retrieval hybride RRF)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    listRerankCandidates.mockResolvedValue([]);
    generateEmbedding.mockResolvedValue(new Array(768).fill(0.01));
  });

  it('retourne un tableau vide sans requête, sans toucher à la base', async () => {
    await expect(searchKnowledge('   ')).resolves.toEqual([]);
    expect(prisma.$queryRawUnsafe).not.toHaveBeenCalled();
  });

  it('interroge DEUX retrieveurs indépendants, chacun indexable', async () => {
    prisma.$queryRawUnsafe
      .mockResolvedValueOnce([{ id: 1, similarity: 0.8 }])
      .mockResolvedValueOnce([{ id: 1, text_rank: 0.4 }]);

    await searchKnowledge('panne caisse', { topK: 3, applyReranking: false });

    expect(prisma.$queryRawUnsafe).toHaveBeenCalledTimes(2);
    const [vectorCall, textCall] = prisma.$queryRawUnsafe.mock.calls;

    // Vecteur : tri brut sur l'opérateur <=> (sinon l'index HNSW n'est pas utilisé)
    expect(vectorCall[0]).toContain('ORDER BY c.embedding <=> $1::vector');
    expect(vectorCall[0]).toContain('c.embedding IS NOT NULL');
    expect(vectorCall[1]).toBe('[0.01]');
    expect(vectorCall[2]).toBe(30); // max(3*4, 30)

    // Lexical : ts_rank_cd sur la colonne générée (en-tête contextuel inclus)
    expect(textCall[0]).toContain('ts_rank_cd(c."searchVector"');
    expect(textCall[0]).toContain('c."searchVector" @@ plainto_tsquery');
    expect(textCall[0]).not.toContain('ORDER BY c.embedding');
    expect(textCall[1]).toBe('panne caisse');
    expect(textCall[2]).toBe(30);

    // Les deux requêtes gardent le filtre de statut et une LIMIT paramétrée
    for (const call of [vectorCall, textCall]) {
      expect(call[0]).toContain("d.status = 'READY'");
      expect(call[0]).toContain('LIMIT $2');
    }
  });

  it('applique les mêmes filtres metadata aux deux retrieveurs', async () => {
    prisma.$queryRawUnsafe.mockResolvedValue([]);

    await searchKnowledge('réseau', {
      topK: 5,
      category: 'Réseau',
      tags: ['vpn'],
      applyReranking: false,
    });

    const [vectorCall, textCall] = prisma.$queryRawUnsafe.mock.calls;
    for (const call of [vectorCall, textCall]) {
      expect(call[0]).toContain('d.category = $3');
      expect(call[0]).toContain('d.tags && $4');
      expect(call.slice(1)).toEqual([expect.anything(), 30, 'Réseau', ['vpn']]);
    }
  });

  it('fusionne par RRF et déduplique les fragments trouvés par les deux', async () => {
    prisma.$queryRawUnsafe
      .mockResolvedValueOnce([{ id: 1, similarity: 0.42 }, { id: 3, similarity: 0.41 }])
      .mockResolvedValueOnce([{ id: 2, text_rank: 0.9 }, { id: 1, text_rank: 0.2 }]);

    const results = await searchKnowledge('caisse', { topK: 5, applyReranking: false });

    expect(results.map((r) => r.id)).toEqual([1, 2, 3]);
    expect(results[0].matched_by).toBe('both');
    expect(results[0].rrf_score).toBeGreaterThan(results[1].rrf_score);
  });

  it('un chunk trouvé uniquement par mots-clés n’est plus noyé dans la queue', async () => {
    prisma.$queryRawUnsafe
      .mockResolvedValueOnce(Array.from({ length: 10 }, (_, i) => ({ id: 100 + i, similarity: 0.9 - i * 0.01 })))
      .mockResolvedValueOnce([{ id: 9, text_rank: 0.05 }]);

    const results = await searchKnowledge('TS-999', { topK: 5, applyReranking: false });

    expect(results.slice(0, 2).map((r) => r.id)).toContain(9);
    expect(results).toHaveLength(5);
  });

  it('respecte le plancher absolu puis la coupe relative', async () => {
    prisma.$queryRawUnsafe
      .mockResolvedValueOnce([
        { id: 1, similarity: 0.9 },
        { id: 2, similarity: 0.5 },
        { id: 3, similarity: 0.05 },
      ])
      .mockResolvedValueOnce([]);

    const kept = await searchKnowledge('caisse', { topK: 5, minScore: 0.4, applyReranking: false });
    expect(kept.map((r) => r.id)).toEqual([1, 2]);

    prisma.$queryRawUnsafe
      .mockResolvedValueOnce([{ id: 1, similarity: 0.9 }, { id: 2, similarity: 0.1 }])
      .mockResolvedValueOnce([]);
    const floored = await searchKnowledge('caisse', { topK: 5, minScore: 0, relativeFloor: 0.3, applyReranking: false });
    expect(floored.map((r) => r.id)).toEqual([1]);
  });

  it('écarte la queue vectorielle sous minVectorScore avant la fusion', async () => {
    prisma.$queryRawUnsafe
      .mockResolvedValueOnce([{ id: 1, similarity: 0.7 }, { id: 2, similarity: 0.1 }])
      .mockResolvedValueOnce([]);

    const results = await searchKnowledge('caisse', { topK: 5, minVectorScore: 0.2, applyReranking: false });
    expect(results.map((r) => r.id)).toEqual([1]);
  });

  it('mode vectoriel pur : un seul retriever, aucune requête plein texte', async () => {
    prisma.$queryRawUnsafe.mockResolvedValueOnce([{ id: 1, similarity: 0.6 }, { id: 2, similarity: 0.5 }]);

    const results = await searchKnowledge('caisse', { topK: 2, useHybrid: false, applyReranking: false });

    expect(prisma.$queryRawUnsafe).toHaveBeenCalledTimes(1);
    expect(prisma.$queryRawUnsafe.mock.calls[0][0]).not.toContain('searchVector');
    expect(results.map((r) => r.id)).toEqual([1, 2]);
    expect(results[0].text_rank).toBe(0);
    expect(results[0].combined_score).toBeCloseTo(0.6);
  });

  it('élargit le pool de candidats quand un reranker est actif, puis reranke', async () => {
    listRerankCandidates.mockResolvedValue([{ providerName: 'cohere' }]);
    rerank.mockImplementation(async (_q, rows) => [...rows].reverse());
    prisma.$queryRawUnsafe
      .mockResolvedValueOnce([{ id: 1, similarity: 0.9 }, { id: 2, similarity: 0.8 }])
      .mockResolvedValueOnce([]);

    const results = await searchKnowledge('caisse', { topK: 2 });

    // Pool de 100 candidats par retriever (recommandation cross-encoder), pas topK×3.
    expect(prisma.$queryRawUnsafe.mock.calls[0][2]).toBe(100);
    expect(rerank).toHaveBeenCalledTimes(1);
    expect(results.map((r) => r.id)).toEqual([2, 1]);
  });

  it('n’appelle pas le reranker quand applyReranking est désactivé', async () => {
    listRerankCandidates.mockResolvedValue([{ providerName: 'cohere' }]);
    prisma.$queryRawUnsafe
      .mockResolvedValueOnce([{ id: 1, similarity: 0.9 }])
      .mockResolvedValueOnce([]);

    await searchKnowledge('caisse', { topK: 1, applyReranking: false });

    expect(listRerankCandidates).not.toHaveBeenCalled();
    expect(rerank).not.toHaveBeenCalled();
  });

  it('propage l’erreur d’embedding (l’appelant décide du repli)', async () => {
    generateEmbedding.mockRejectedValueOnce(new Error('aucun fournisseur'));
    await expect(searchKnowledge('caisse')).rejects.toThrow('aucun fournisseur');
  });
});
