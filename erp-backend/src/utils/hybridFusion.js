/**
 * Fusion des résultats de recherche hybride (vecteur + plein texte).
 *
 * Pourquoi pas une simple somme pondérée `0.7 * cos + 0.3 * ts_rank` ?
 * Parce que les deux scores ne vivent pas sur la même échelle : la similarité
 * cosinus est bornée [0, 1] alors que `ts_rank` vaut typiquement 0.01–0.1. Une somme
 * pondérée brute rend donc le lexical quasi inaudible — le « hybride » se comporte
 * comme du vectoriel pur et rate les identifiants, codes et noms propres que
 * l'embedding ne capte pas (ex. « TS-999 »).
 *
 * On ordonne donc par Reciprocal Rank Fusion (RRF) : seuls les RANGS comptent,
 * aucune normalisation de score n'est nécessaire :
 *
 *     RRF(d) = Σ_retriever  poids / (k + rang)
 *
 * `combined_score` reste exposé (API, UI, seuils) sous la forme d'un score 0..1
 * normalisé par retriever, pour que `minScore` / `relativeFloor` gardent un sens.
 */

const DEFAULT_RRF_K = 60; // valeur standard de la littérature (Cormack et al.)
// Poids ÉGAUX sur les rangs : à rang égal, un match lexical exact (« TS-999 ») doit
// peser autant qu'un match sémantique. Pondérer 0.7/0.3 sur des rangs — et non sur des
// scores — reviendrait à classer un match BM25 n°1 au niveau d'un match vecteur n°82.
const DEFAULT_VECTOR_WEIGHT = 0.5;
const DEFAULT_TEXT_WEIGHT = 0.5;

// Pool de candidats envoyé au reranker : les cross-encoders aiment un pool large
// (100–150 recommandés par Anthropic) car ils corrigent le classement du premier étage.
const RERANK_CANDIDATE_LIMIT = 100;

function toNumber(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function clamp01(value) {
  return Math.max(0, Math.min(1, value));
}

/**
 * Nombre de candidats à demander à CHAQUE retriever.
 * - avec reranker : pool large, c'est lui qui fait le tri final ;
 * - sans reranker : pool modéré, la fusion se débrouille avec ~4×topK.
 */
function retrievalCandidateLimit(topK = 5, hasReranker = false) {
  const k = Math.max(1, Number(topK) || 5);
  return hasReranker ? Math.max(RERANK_CANDIDATE_LIMIT, k) : Math.max(k * 4, 30);
}

/**
 * Fusionne deux jeux de résultats déjà triés par leur retriever respectif.
 *
 * @param {object} params
 * @param {Array} params.vectorRows - triés par similarité décroissante
 * @param {Array} params.textRows   - triés par ts_rank décroissant
 * @param {string} [params.idKey]   - clé d'identité commune (défaut: 'id')
 * @param {number} [params.rrfK]
 * @param {number} [params.vectorWeight]
 * @param {number} [params.textWeight]
 * @returns {Array} lignes fusionnées, triées par RRF, avec similarity / text_rank /
 *                  rrf_score / combined_score / matched_by
 */
function fuseHybridResults({
  vectorRows = [],
  textRows = [],
  idKey = 'id',
  rrfK = DEFAULT_RRF_K,
  vectorWeight = DEFAULT_VECTOR_WEIGHT,
  textWeight = DEFAULT_TEXT_WEIGHT,
} = {}) {
  const k = Math.max(1, toNumber(rrfK) || DEFAULT_RRF_K);
  const vectors = Array.isArray(vectorRows) ? vectorRows : [];
  const texts = Array.isArray(textRows) ? textRows : [];

  // Normalisation du lexical : ts_rank n'a pas d'échelle absolue, seul le
  // classement relatif à la requête porte de l'information.
  const maxTextRank = texts.reduce((max, row) => Math.max(max, toNumber(row?.text_rank)), 0);

  // Map conservant l'ordre d'insertion, mais le tri final se fait sur rrf_score :
  // l'ordre des retriever n'est utilisé que pour les rangs.
  const merged = new Map();

  vectors.forEach((row, index) => {
    const id = row?.[idKey];
    if (id === undefined || id === null) return;
    merged.set(id, {
      ...row,
      similarity: clamp01(toNumber(row.similarity)),
      text_rank: 0,
      rrf_score: vectorWeight / (k + index + 1),
      matched_by: 'vector',
    });
  });

  texts.forEach((row, index) => {
    const id = row?.[idKey];
    if (id === undefined || id === null) return;
    const rankScore = textWeight / (k + index + 1);
    const existing = merged.get(id);
    if (existing) {
      // Le fragment a été trouvé par les deux retrieveurs : les deux rangs comptent.
      existing.text_rank = toNumber(row.text_rank);
      existing.rrf_score += rankScore;
      existing.matched_by = 'both';
    } else {
      merged.set(id, {
        ...row,
        similarity: 0,
        text_rank: toNumber(row.text_rank),
        rrf_score: rankScore,
        matched_by: 'text',
      });
    }
  });

  const fused = [];
  for (const row of merged.values()) {
    const hasVector = row.matched_by === 'vector' || row.matched_by === 'both';
    const hasText = row.matched_by === 'text' || row.matched_by === 'both';
    const normalisedText = maxTextRank > 0 ? row.text_rank / maxTextRank : 0;
    const denominator = (hasVector ? vectorWeight : 0) + (hasText ? textWeight : 0);
    const numerator =
      (hasVector ? vectorWeight * row.similarity : 0) + (hasText ? textWeight * normalisedText : 0);

    fused.push({
      ...row,
      text_rank: row.text_rank,
      rrf_score: row.rrf_score,
      // Score 0..1 normalisé par retriever : comparable d'un mode à l'autre
      // (vectoriel pur, FTS pur, hybride) et donc utilisable dans des seuils.
      combined_score: denominator > 0 ? clamp01(numerator / denominator) : 0,
    });
  }

  fused.sort((a, b) => b.rrf_score - a.rrf_score || b.combined_score - a.combined_score);
  return fused;
}

/**
 * Applique les seuils de pertinence (plancher absolu puis coupe relative).
 * Comportement conservé de la version d'origine : le plancher absolu peut tout
 * filtrer (les appelants retombent alors sur leur repli), la coupe relative ne vide
 * jamais la liste (elle garde au moins le meilleur) — sinon une question au
 * vocabulaire décalé ne renverrait plus rien alors que le corpus contient la réponse.
 */
function applyRelevanceFloors(results, { minScore = 0, relativeFloor = 0 } = {}) {
  if (!Array.isArray(results) || results.length === 0) return [];

  let kept = results;
  if (minScore > 0) {
    kept = kept.filter((row) => toNumber(row.combined_score) >= minScore);
    if (kept.length === 0) return [];
  }

  if (kept.length > 1 && relativeFloor > 0) {
    const best = Math.max(...kept.map((row) => toNumber(row.combined_score)));
    if (best > 0) {
      const cut = best * relativeFloor;
      const filtered = kept.filter((row) => toNumber(row.combined_score) >= cut);
      kept = filtered.length > 0 ? filtered : kept.slice(0, 1);
    }
  }

  return kept;
}

module.exports = {
  DEFAULT_RRF_K,
  DEFAULT_VECTOR_WEIGHT,
  DEFAULT_TEXT_WEIGHT,
  RERANK_CANDIDATE_LIMIT,
  retrievalCandidateLimit,
  fuseHybridResults,
  applyRelevanceFloors,
};
