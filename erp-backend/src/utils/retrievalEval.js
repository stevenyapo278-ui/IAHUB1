/**
 * Métriques d'évaluation du RETRIEVAL (premier étage d'un RAG).
 *
 * Principe : on n'évalue PAS la réponse du LLM ici (c'est du ressort d'un juge LLM,
 * cf. Ragas : faithfulness, answer relevancy), mais la capacité à faire remonter les
 * bons fragments. C'est là que se jouent les régressions : un changement de chunking,
 * de modèle d'embedding ou de fusion se voit en recall@k / MRR / nDCG, pas dans le
 * style de la réponse.
 *
 * Aucune dépendance à Prisma, au réseau ou au LLM : les fonctions sont pures, donc
 * testables et utilisables aussi bien par le script CLI que par un test Jest.
 *
 * Format d'un cas (cf. scripts/fixtures/rag.eval.example.json) :
 *   {
 *     id: 'kb-comptes',
 *     corpus: 'knowledge',              // 'knowledge' | 'email'
 *     query: 'Comment créer un compte ?',
 *     expected: {
 *       chunkIds: [12, 13],             // ids de fragments (le plus précis)
 *       documentIds: [4],               // ou ids de documents
 *       sources: [{ sourceType: 'INCOMING_EMAIL', sourceId: 42 }],
 *       ticketIds: [7],                 // mails/messages rattachés au ticket
 *       mustMatch: ['compte', 'arrivant'] // repli : toutes les chaînes dans le texte
 *     }
 *   }
 *
 * Sémantique : un fragment est pertinent s'il satisfait AU MOINS un des critères
 * renseignés. `chunkIds` / `documentIds` / `sources` sont « énumérables » et
 * alimentent le recall ; `ticketIds` / `mustMatch` sont des cibles uniques
 * (hit/miss), car plusieurs fragments d'un même ticket sont tous pertinents.
 */

/** Minuscules, sans accents, espaces normalisés — pour comparer des textes français. */
function normalizeText(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function toIdArray(value) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map(Number).filter((n) => Number.isFinite(n)))];
}

/** Les lignes brutes (`$queryRaw`) renvoient `metadata` en objet ou en chaîne JSON. */
function rowMetadata(row) {
  const meta = row?.metadata;
  if (!meta) return {};
  if (typeof meta === 'object') return meta;
  try {
    return JSON.parse(meta);
  } catch {
    return {};
  }
}

function rowIdentity(row) {
  const meta = rowMetadata(row);
  const ticketId = meta.ticketId == null ? null : Number(meta.ticketId);
  return {
    chunkId: row?.id == null ? null : Number(row.id),
    documentId: row?.documentId == null ? null : Number(row.documentId),
    sourceType: row?.sourceType == null ? null : String(row.sourceType),
    sourceId: row?.sourceId == null ? null : Number(row.sourceId),
    ticketId: Number.isFinite(ticketId) ? ticketId : null,
  };
}

/** Cibles énumérables : chaque cible manquée fait baisser le recall. */
function expectedTargets(expected = {}) {
  const chunkIds = toIdArray(expected.chunkIds);
  if (chunkIds.length) return { kind: 'chunkId', values: chunkIds };
  const documentIds = toIdArray(expected.documentIds);
  if (documentIds.length) return { kind: 'documentId', values: documentIds };
  const sources = Array.isArray(expected.sources) ? expected.sources : [];
  if (sources.length) {
    return {
      kind: 'source',
      values: sources
        .map((s) => ({ sourceType: String(s?.sourceType), sourceId: Number(s?.sourceId) }))
        .filter((s) => s.sourceType !== 'undefined' && Number.isFinite(s.sourceId)),
    };
  }
  return null;
}

function matcherForTarget(kind, value) {
  if (kind === 'chunkId') return (row) => rowIdentity(row).chunkId === value;
  if (kind === 'documentId') return (row) => rowIdentity(row).documentId === value;
  return (row) => {
    const id = rowIdentity(row);
    return id.sourceType === value.sourceType && id.sourceId === value.sourceId;
  };
}

/** Cible unique : ticket (plusieurs chunks légitimes) ou termes du texte. */
function fallbackMatcher(expected = {}) {
  const ticketIds = toIdArray(expected.ticketIds);
  if (ticketIds.length) {
    return (row) => {
      const ticketId = rowIdentity(row).ticketId;
      return ticketId != null && ticketIds.includes(ticketId);
    };
  }
  const terms = Array.isArray(expected.mustMatch)
    ? expected.mustMatch.map(normalizeText).filter(Boolean)
    : [];
  if (terms.length) {
    return (row) => {
      const haystack = normalizeText(row?.content);
      return terms.every((term) => haystack.includes(term));
    };
  }
  return null;
}

/** Un cas sans critère ne peut pas être évalué : il est compté « non vérifié ». */
function buildMatchers(expected = {}) {
  const targets = expectedTargets(expected);
  if (targets) {
    return { matchers: targets.values.map((value) => matcherForTarget(targets.kind, value)), enumerable: true };
  }
  const fallback = fallbackMatcher(expected);
  return fallback ? { matchers: [fallback], enumerable: false } : { matchers: [], enumerable: false };
}

/** Rang (1-based) du premier fragment satisfaisant le prédicat. */
function firstRank(rows, matcher) {
  const index = (rows || []).findIndex(matcher);
  return index === -1 ? null : index + 1;
}

function dcg(gains) {
  return gains.reduce((sum, gain, index) => sum + gain / Math.log2(index + 2), 0);
}

/**
 * Évalue un cas sur les fragments retournés par le retriever.
 * @param {Array} rows - résultats triés du retriever (déjà limités à topK)
 * @param {object} testCase
 * @param {number} k
 */
function evaluateCase(rows, testCase = {}, k = 5) {
  const topK = Math.max(1, Number(k) || 5);
  const retrieved = Array.isArray(rows) ? rows : [];
  const { matchers, enumerable } = buildMatchers(testCase.expected || {});

  const base = {
    id: testCase.id || testCase.query || 'sans-id',
    corpus: testCase.corpus || null,
    query: testCase.query || '',
    k: topK,
    retrieved: retrieved.length,
  };

  if (matchers.length === 0) {
    return {
      ...base,
      verified: false,
      hitAtK: null,
      recallAtK: null,
      mrr: null,
      ndcgAtK: null,
      firstRank: null,
      found: 0,
      expectedCount: 0,
    };
  }

  const ranks = matchers.map((matcher) => firstRank(retrieved, matcher));
  const ranksWithinK = ranks.filter((rank) => rank != null && rank <= topK);
  const bestRank = ranksWithinK.length ? Math.min(...ranksWithinK) : null;

  const gains = [];
  const credited = new Set();
  for (const row of retrieved.slice(0, topK)) {
    let gain = 0;
    // Un même critère ne compte qu'UNE fois : plusieurs fragments peuvent le satisfaire
    // (tous les mails contenant le mot cherché), et sans déduplication la nDCG dépasse 1
    // — un retour de 5 résultats bruyants gonflerait alors le score.
    matchers.forEach((matcher, index) => {
      if (credited.has(index) || !matcher(row)) return;
      credited.add(index);
      gain = 1;
    });
    gains.push(gain);
  }
  const idealCount = Math.min(matchers.length, topK);
  const ideal = Array.from({ length: idealCount }, () => 1);

  return {
    ...base,
    verified: true,
    enumerable,
    hitAtK: ranksWithinK.length > 0 ? 1 : 0,
    // Cible unique (ticket / mustMatch) : le recall se confond avec le hit.
    recallAtK: enumerable ? ranksWithinK.length / matchers.length : (ranksWithinK.length ? 1 : 0),
    mrr: bestRank ? 1 / bestRank : 0,
    ndcgAtK: idealCount > 0 ? dcg(gains) / dcg(ideal) : 0,
    firstRank: ranks.find((rank) => rank != null) || null,
    found: ranks.filter((rank) => rank != null).length,
    expectedCount: matchers.length,
  };
}

function mean(values) {
  const usable = values.filter((value) => typeof value === 'number' && Number.isFinite(value));
  if (usable.length === 0) return null;
  return usable.reduce((sum, value) => sum + value, 0) / usable.length;
}

/**
 * Agrège une liste d'évaluations.
 * `verified` ne compte que les cas réellement annotés : un jeu vide ou mal rempli
 * ne doit PAS produire un « 100 % » trompeur.
 */
function summarise(evaluations, k = 5) {
  const list = Array.isArray(evaluations) ? evaluations : [];
  const verified = list.filter((evaluation) => evaluation.verified);
  const errors = list.filter((evaluation) => evaluation.error);

  return {
    k: Math.max(1, Number(k) || 5),
    cases: list.length,
    verifiedCases: verified.length,
    unverifiedCases: list.length - verified.length - errors.length,
    errorCases: errors.length,
    hits: verified.filter((evaluation) => evaluation.hitAtK === 1).length,
    hitRateAtK: mean(verified.map((evaluation) => evaluation.hitAtK)),
    recallAtK: mean(verified.map((evaluation) => evaluation.recallAtK)),
    mrr: mean(verified.map((evaluation) => evaluation.mrr)),
    ndcgAtK: mean(verified.map((evaluation) => evaluation.ndcgAtK)),
  };
}

/**
 * Compare un run au précédent et renvoie les régressions au-delà de la tolérance.
 * Seuils en valeur absolue (0.02 = 2 points de MRR/recall), volontairement petits :
 * un passage de 0.92 à 0.88 doit alerter, un bruit de 1 cas sur 60 non.
 */
function compareWithBaseline(current, baseline, tolerance = 0.02) {
  const metrics = [
    { key: 'hitRateAtK', label: `hit@${current?.k ?? baseline?.k ?? 'k'}` },
    { key: 'recallAtK', label: `recall@${current?.k ?? baseline?.k ?? 'k'}` },
    { key: 'mrr', label: 'MRR' },
    { key: 'ndcgAtK', label: 'nDCG' },
  ];

  const regressions = [];
  for (const { key, label } of metrics) {
    const before = baseline?.[key];
    const after = current?.[key];
    if (typeof before !== 'number' || typeof after !== 'number') continue;
    if (after + tolerance < before) {
      regressions.push({ metric: key, label, baseline: before, current: after, delta: after - before });
    }
  }

  const beforeById = new Map((baseline?.caseHits || []).map((entry) => [entry.id, entry]));
  const brokenCases = (current?.caseHits || []).filter((entry) => {
    const previous = beforeById.get(entry.id);
    return previous && previous.hitAtK === 1 && entry.hitAtK !== 1;
  });

  return { regressions, brokenCases };
}

module.exports = {
  normalizeText,
  rowIdentity,
  rowMetadata,
  expectedTargets,
  buildMatchers,
  evaluateCase,
  summarise,
  compareWithBaseline,
};
