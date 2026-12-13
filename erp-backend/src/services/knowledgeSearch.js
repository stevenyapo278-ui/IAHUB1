const prisma = require('../prismaClient');
const { generateEmbedding, toVectorLiteral } = require('../utils/embeddings');
const { rerank, listRerankCandidates } = require('../utils/reranking');
const {
  fuseHybridResults,
  applyRelevanceFloors,
  retrievalCandidateLimit,
} = require('../utils/hybridFusion');

const SELECT_COLUMNS = `c.id, c."documentId", c."chunkIndex", c.content, d.title, d."sourceType", d.category, d.tags`;

/**
 * Recherche hybride unifiée : deux retrieveurs indépendants (ANN pgvector + plein texte
 * PostgreSQL), fusion par RRF, puis reranking optionnel.
 *
 * L'ancienne version calculait un `ORDER BY (0.7 * cosine + 0.3 * ts_rank)` :
 *  - `ts_rank` (~0.01–0.1) était écrasé par la similarité (~0–1) → le lexical ne
 *    pesait quasiment rien, malgré le commentaire « hybride » ;
 *  - un ORDER BY sur une expression calculée empêche PostgreSQL d'utiliser l'index
 *    HNSW : toute la table était scannée à chaque requête.
 * Désormais chaque retriever fait SA requête indexable et la fusion se fait en
 * mémoire (cf. utils/hybridFusion.js).
 *
 * Utilisé par le chatbot, le générateur de réponses de suivi, la recherche vocale
 * et la route /api/knowledge/search.
 *
 * @param {string} query - Requête de recherche
 * @param {object} options
 * @param {number} options.topK - Nombre de résultats souhaités (défaut: 5)
 * @param {boolean} options.useHybrid - Activer la recherche hybride (défaut: true)
 * @param {string} options.category - Filtre par catégorie (optionnel)
 * @param {string[]} options.tags - Filtre par tags (optionnel)
 * @param {boolean} options.applyReranking - Appliquer le reranking si disponible (défaut: true)
 * @param {number} options.minScore - Plancher absolu sur combined_score (défaut: 0.12, hybride seulement)
 * @param {number} options.minVectorScore - Plancher sur la similarité cosinus du retriever vecteur (défaut: 0)
 * @param {number} options.relativeFloor - Garde les résultats ≥ ce % du meilleur score (défaut: 0.3)
 * @returns {Promise<Array>} Résultats avec similarity, text_rank, rrf_score, combined_score, matched_by
 */
async function searchKnowledge(query, options = {}) {
  const {
    topK = 5,
    useHybrid = true,
    category = null,
    tags = null,
    applyReranking = true,
    minScore = 0.12,
    minVectorScore = 0,
    relativeFloor = 0.3,
  } = typeof options === 'number' ? { topK: options } : options;

  if (!query || !String(query).trim()) return [];

  const embedding = await generateEmbedding(query, 'RETRIEVAL_QUERY');

  // Si un Reranker est actif, on récupère un pool large (100) : c'est lui qui fait
  // le tri final, il a besoin de matière. Sinon ~4×topK suffit à la fusion RRF.
  const rerankCandidates = applyReranking ? await listRerankCandidates() : [];
  const hasActiveReranker = rerankCandidates.length > 0;
  const candidateLimit = retrievalCandidateLimit(topK, hasActiveReranker);

  // Filtres metadata : construits une seule fois et rejoués sur les DEUX requêtes
  // (mêmes colonnes, mêmes valeurs) — le premier placeholder libre est $3 dans les
  // deux branches : $1 = vecteur|requête, $2 = LIMIT.
  const buildFilters = (startIndex) => {
    const conditions = [];
    const values = [];
    let index = startIndex;
    if (category) {
      conditions.push(`d.category = $${index}`);
      values.push(category);
      index += 1;
    }
    if (tags && tags.length > 0) {
      conditions.push(`d.tags && $${index}`);
      values.push(tags);
      index += 1;
    }
    return { where: conditions.length ? ` AND ${conditions.join(' AND ')}` : '', values };
  };

  // ── Retriever vecteur : ORDER BY brut sur l'opérateur <=> pour que l'index HNSW
  // soit réellement utilisé (aucune expression calculée dans le tri).
  const vectorSql = `
    SELECT ${SELECT_COLUMNS},
           1 - (c.embedding <=> $1::vector) AS similarity
      FROM "KnowledgeChunk" c
      JOIN "KnowledgeDocument" d ON d.id = c."documentId"
     WHERE d.status = 'READY'
       AND c.embedding IS NOT NULL`;

  // ── Retriever lexical : BM25/tsvector sur la colonne GÉNÉRÉE, qui inclut
  // l'en-tête contextuel (titre, catégorie, tags) en plus du texte du chunk.
  const textSql = `
    SELECT ${SELECT_COLUMNS},
           ts_rank_cd(c."searchVector", plainto_tsquery('french', $1)) AS text_rank
      FROM "KnowledgeChunk" c
      JOIN "KnowledgeDocument" d ON d.id = c."documentId"
     WHERE d.status = 'READY'
       AND c."searchVector" @@ plainto_tsquery('french', $1)`;

  const { where, values } = buildFilters(3);

  let results;
  if (useHybrid) {
    const [vectorRows, textRows] = await Promise.all([
      prisma.$queryRawUnsafe(`${vectorSql}${where} ORDER BY c.embedding <=> $1::vector LIMIT $2`, toVectorLiteral(embedding), candidateLimit, ...values),
      prisma.$queryRawUnsafe(`${textSql}${where} ORDER BY text_rank DESC LIMIT $2`, query, candidateLimit, ...values),
    ]);

    const keptVectorRows = minVectorScore > 0
      ? (vectorRows || []).filter((row) => Number(row.similarity) >= minVectorScore)
      : (vectorRows || []);

    results = fuseHybridResults({ vectorRows: keptVectorRows, textRows: textRows || [] });
  } else {
    // Vectoriel pur : un seul retriever, donc l'ordre RRF équivaut à l'ordre de
    // similarité. Pas de plancher absolu (la similarité est déjà bornée, la coupe
    // relative suffit) — comportement historique conservé.
    const vectorRows = await prisma.$queryRawUnsafe(
      `${vectorSql}${where} ORDER BY c.embedding <=> $1::vector LIMIT $2`,
      toVectorLiteral(embedding),
      candidateLimit,
      ...values
    );
    const keptVectorRows = minVectorScore > 0
      ? (vectorRows || []).filter((row) => Number(row.similarity) >= minVectorScore)
      : (vectorRows || []);
    results = fuseHybridResults({ vectorRows: keptVectorRows });
  }

  // Seuils : plancher absolu (hybride uniquement) puis coupe relative.
  let finalResults = applyRelevanceFloors(results, {
    minScore: useHybrid ? minScore : 0,
    relativeFloor,
  });

  // Reranking si disponible
  if (hasActiveReranker && finalResults.length > 0) {
    try {
      finalResults = await rerank(query, finalResults);
    } catch {
      // rerank() gère déjà ses erreurs et retombe sur l'ordre initial
    }
  }

  return finalResults.slice(0, topK);
}

module.exports = { searchKnowledge };
