#!/usr/bin/env node
/**
 * Évaluation du RETRIEVAL du RAG (base de connaissances + corpus mails) sur un jeu
 * de questions annoté. Répond à une seule question : « les bons fragments remontent-ils
 * dans le top-k ? » — pas « la réponse est-elle jolie ».
 *
 * Usage :
 *   node scripts/evalRag.js                          # jeu par défaut (ou l'exemple)
 *   node scripts/evalRag.js --file scripts/fixtures/mon-jeu.json --k 10 --verbose
 *   node scripts/evalRag.js --corpus email --limit 20
 *   node scripts/evalRag.js --out /tmp/rag-baseline.json
 *   node scripts/evalRag.js --baseline /tmp/rag-baseline.json --tolerance 0.02
 *   node scripts/evalRag.js --seed --seed-limit 30   # propose un jeu de départ depuis la base
 *   node scripts/evalRag.js --json                    # sortie machine (CI)
 *
 * Codes de sortie :
 *   0 = tout est vert
 *   1 = régression vs baseline, cas qui ne passent plus, ou erreurs de retrieval
 *   2 = usage invalide / jeu introuvable / aucune évaluation possible (infra)
 *
 * Le retrieval a besoin de la base ET d'un fournisseur d'embedding actif : chaque
 * question coûte un appel d'embedding. Pour la CI, prévoir `--limit` et une base
 * de test, ou utiliser un enregistrement du jeu de résultats (`--out`) comme référence.
 */

require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { PrismaClient } = require('@prisma/client');

const { searchKnowledge } = require('../src/services/knowledgeSearch');
const { searchEmailRag } = require('../src/services/emailRagService');
const { evaluateCase, summarise, compareWithBaseline } = require('../src/utils/retrievalEval');

const FIXTURES_DIR = path.join(__dirname, 'fixtures');
const DEFAULT_FILE = path.join(FIXTURES_DIR, 'rag.eval.json');
const EXAMPLE_FILE = path.join(FIXTURES_DIR, 'rag.eval.example.json');
const DEFAULT_SEED_OUT = path.join(FIXTURES_DIR, 'rag.eval.draft.json');

const HELP = `
Évaluation du retrieval RAG (knowledge + mails).

Options :
  --file <chemin>        Jeu d'évaluation (défaut : scripts/fixtures/rag.eval.json)
  --corpus <cible>       knowledge | email | both (défaut : le corpus de chaque cas)
  --k <n>                Taille du top-k évalué (défaut : "k" du fichier, sinon 5)
  --limit <n>            Ne jouer que les n premiers cas
  --verbose              Affiche les 3 premiers fragments de chaque cas en échec
  --json                 Sortie JSON (machine) au lieu du rapport lisible
  --out <chemin>         Enregistre le run (summary + résultat par cas) pour servir de
                         baseline au prochain passage
  --baseline <chemin>    Compare le run à une référence et sort en code 1 si régression
  --tolerance <n>        Tolérance absolue avant de crier à la régression (défaut : 0.02)
  --seed                 Génère un brouillon de jeu depuis la base (documents READY + tickets)
  --seed-limit <n>       Nombre de documents/tickets proposés par corpus (défaut : 20)
  --seed-out <chemin>    Fichier de sortie du brouillon
  -h, --help             Affiche cette aide
`;

const VALUE_FLAGS = {
  '--file': 'file',
  '--corpus': 'corpus',
  '--mode': 'corpus',
  '--k': 'k',
  '--limit': 'limit',
  '--out': 'out',
  '--baseline': 'baseline',
  '--tolerance': 'tolerance',
  '--seed-limit': 'seedLimit',
  '--seed-out': 'seedOut',
};

function parseArgs(argv) {
  const args = {
    file: DEFAULT_FILE,
    corpus: null,
    k: null,
    limit: null,
    verbose: false,
    json: false,
    out: null,
    baseline: null,
    tolerance: 0.02,
    seed: false,
    seedLimit: 20,
    seedOut: DEFAULT_SEED_OUT,
    help: false,
  };

  for (let i = 2; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--verbose') args.verbose = true;
    else if (arg === '--json') args.json = true;
    else if (arg === '--seed') args.seed = true;
    else if (arg === '-h' || arg === '--help') args.help = true;
    else if (VALUE_FLAGS[arg]) {
      if (argv[i + 1] == null || argv[i + 1].startsWith('--')) {
        throw new Error(`valeur manquante pour ${arg}`);
      }
      args[VALUE_FLAGS[arg]] = argv[i + 1];
      i += 1;
    } else {
      throw new Error(`option inconnue : ${arg}`);
    }
  }

  args.file = path.resolve(process.cwd(), args.file);
  if (args.out) args.out = path.resolve(process.cwd(), args.out);
  if (args.baseline) args.baseline = path.resolve(process.cwd(), args.baseline);
  args.seedOut = path.resolve(process.cwd(), args.seedOut);

  for (const key of ['k', 'limit', 'seedLimit']) {
    if (args[key] == null) continue;
    const value = Number(args[key]);
    if (!Number.isFinite(value) || value < 1) throw new Error(`--${key} doit être un entier positif`);
    args[key] = Math.floor(value);
  }
  const tolerance = Number(args.tolerance);
  if (!Number.isFinite(tolerance) || tolerance < 0) throw new Error('--tolerance doit être un nombre ≥ 0');
  args.tolerance = tolerance;

  if (args.corpus) {
    const corpus = String(args.corpus).toLowerCase();
    if (!['knowledge', 'email', 'both', 'mixte'].includes(corpus)) {
      throw new Error('--corpus attend knowledge, email ou both');
    }
    args.corpus = corpus === 'both' || corpus === 'mixte' ? null : corpus;
  }

  return args;
}

// ── Entrées/sorties ──────────────────────────────────────────────────────────

function loadCaseFile(file) {
  let target = file;
  if (!fs.existsSync(target) && fs.existsSync(EXAMPLE_FILE)) {
    console.warn(`⚠ Jeu introuvable : ${file}`);
    console.warn(`  → utilisation de l'exemple ${path.basename(EXAMPLE_FILE)} (créez votre jeu avec --seed)\n`);
    target = EXAMPLE_FILE;
  }
  if (!fs.existsSync(target)) {
    console.error(`Jeu d'évaluation introuvable : ${file}`);
    process.exit(2);
  }

  let dataset;
  try {
    dataset = JSON.parse(fs.readFileSync(target, 'utf8'));
  } catch (error) {
    console.error(`Jeu illisible (${target}) : ${error.message}`);
    process.exit(2);
  }

  const cases = Array.isArray(dataset) ? dataset : dataset.cases;
  if (!Array.isArray(cases) || cases.length === 0) {
    console.error(`Aucun cas dans ${target} (clé "cases" vide).`);
    process.exit(2);
  }

  return { file: target, dataset, cases };
}

function writeJson(file, payload) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(payload, null, 2)}\n`);
}

// ── Exécution ────────────────────────────────────────────────────────────────

function validateCases(cases) {
  const problems = [];
  cases.forEach((testCase, index) => {
    const label = testCase?.id || `cas #${index + 1}`;
    if (!testCase || typeof testCase !== 'object') problems.push(`${label} : entrée invalide`);
    else if (!testCase.query || !String(testCase.query).trim()) problems.push(`${label} : "query" manquante`);
    else if (testCase.corpus && !['knowledge', 'email'].includes(testCase.corpus)) {
      problems.push(`${label} : corpus inconnu "${testCase.corpus}"`);
    }
  });
  return problems;
}

async function runSearch(corpus, query, k) {
  if (corpus === 'email') return searchEmailRag(query, { topK: k });
  return searchKnowledge(query, { topK: k });
}

function format(score) {
  if (score == null || !Number.isFinite(Number(score))) return '—';
  return Number(score).toFixed(2);
}

function describeRow(row) {
  if (!row) return '?';
  const meta = typeof row.metadata === 'object' && row.metadata ? row.metadata : {};
  const score = row.rerank_score ?? row.combined_score ?? row.similarity;
  const identity = row.documentId
    ? `doc#${row.documentId}/chunk#${row.id}`
    : `${row.sourceType || row.metadata?.source || 'chunk'}#${row.sourceId ?? row.id}`;
  const label = row.title || meta.subject || meta.filename || String(row.content || '').slice(0, 70);
  return `${identity} score=${format(score)} « ${label} »`;
}

function percentile(values, p) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, index)];
}

async function runEvaluation(args) {
  const { file, dataset, cases: allCases } = loadCaseFile(args.file);

  const problems = validateCases(allCases);
  if (problems.length) {
    console.error('Jeu invalide :');
    for (const problem of problems) console.error(`  - ${problem}`);
    process.exit(2);
  }

  let cases = allCases;
  if (args.corpus) cases = cases.filter((testCase) => (testCase.corpus || 'knowledge') === args.corpus);
  if (args.limit) cases = cases.slice(0, args.limit);
  if (cases.length === 0) {
    console.error('Aucun cas à évaluer après filtrage.');
    process.exit(2);
  }

  const k = args.k || Number(dataset.k) || 5;
  const evaluations = [];

  if (!args.json) console.log(`RAG eval — ${cases.length} cas, k=${k} — ${file}\n`);

  for (const testCase of cases) {
    const corpus = testCase.corpus || 'knowledge';
    const startedAt = process.hrtime.bigint();

    try {
      const rows = await runSearch(corpus, testCase.query, k);
      const latencyMs = Number(process.hrtime.bigint() - startedAt) / 1e6;
      const evaluation = {
        ...evaluateCase(rows, { ...testCase, corpus }, k),
        latencyMs,
        top: (rows || []).slice(0, 3).map(describeRow),
      };
      evaluations.push(evaluation);

      if (!args.json) {
        const status = evaluation.hitAtK === 1 ? '✔' : '✘';
        const rank = evaluation.firstRank ? `#${evaluation.firstRank}` : '#-';
        const metrics = evaluation.verified
          ? `recall=${format(evaluation.recallAtK)} mrr=${format(evaluation.mrr)} ndcg=${format(evaluation.ndcgAtK)}`
          : 'non vérifié (aucun critère)';
        console.log(
          `${status} ${String(evaluation.id).padEnd(26)} ${rank.padEnd(4)} ${metrics.padEnd(44)} ${Math.round(latencyMs)}ms  « ${evaluation.query} »`
        );
        if (args.verbose && evaluation.hitAtK !== 1 && evaluation.top.length) {
          for (const row of evaluation.top) console.log(`      ↳ ${row}`);
        }
      }
    } catch (error) {
      evaluations.push({
        id: testCase.id || testCase.query,
        corpus,
        query: testCase.query,
        verified: false,
        error: error.message,
      });
      if (!args.json) console.log(`✘ ${String(testCase.id).padEnd(26)} ERREUR  ${error.message}`);
    }
  }

  const summary = summarise(evaluations, k);
  const latencies = evaluations.filter((evaluation) => !evaluation.error).map((evaluation) => evaluation.latencyMs);
  summary.latencyP50Ms = percentile(latencies, 50);
  summary.latencyP95Ms = percentile(latencies, 95);

  const caseHits = evaluations.map((evaluation) => ({
    id: evaluation.id,
    corpus: evaluation.corpus,
    hitAtK: evaluation.hitAtK,
    firstRank: evaluation.firstRank,
    error: evaluation.error || null,
  }));

  const result = {
    generatedAt: new Date().toISOString(),
    file,
    corpus: args.corpus || 'mixte',
    summary,
    caseHits,
  };

  // ── Comparaison à la référence ──
  let comparison = { regressions: [], brokenCases: [] };
  let baselineResult = null;
  if (args.baseline) {
    if (!fs.existsSync(args.baseline)) {
      console.error(`Baseline introuvable : ${args.baseline}`);
      process.exit(2);
    }
    baselineResult = JSON.parse(fs.readFileSync(args.baseline, 'utf8'));
    comparison = compareWithBaseline(
      { ...summary, caseHits },
      { ...(baselineResult.summary || {}), caseHits: baselineResult.caseHits || [] },
      args.tolerance
    );
  }

  if (args.out) {
    writeJson(args.out, result);
    if (!args.json) console.log(`\nRun enregistré : ${args.out}`);
  }

  if (args.json) {
    console.log(JSON.stringify({ ...result, comparison }, null, 2));
  } else {
    console.log('\n' + '─'.repeat(78));
    console.log(
      `Cas        : ${summary.cases} (${summary.verifiedCases} vérifiés, ${summary.unverifiedCases} non vérifiés, ${summary.errorCases} en erreur) — k=${k}`
    );
    console.log(`hit@${k}      : ${summary.hitRateAtK == null ? '—' : `${(summary.hitRateAtK * 100).toFixed(1)} %`} (${summary.hits}/${summary.verifiedCases})`);
    console.log(`recall@${k}   : ${summary.recallAtK == null ? '—' : `${(summary.recallAtK * 100).toFixed(1)} %`}`);
    console.log(`MRR        : ${format(summary.mrr)}`);
    console.log(`nDCG@${k}     : ${format(summary.ndcgAtK)}`);
    console.log(
      `Latence    : p50 ${summary.latencyP50Ms == null ? '—' : `${Math.round(summary.latencyP50Ms)} ms`} | p95 ${summary.latencyP95Ms == null ? '—' : `${Math.round(summary.latencyP95Ms)} ms`}`
    );

    if (args.baseline) {
      console.log(`Baseline   : ${path.basename(args.baseline)} (tolérance ${args.tolerance})`);
      if (comparison.regressions.length === 0 && comparison.brokenCases.length === 0) {
        console.log('             aucune régression');
      }
      for (const regression of comparison.regressions) {
        console.log(
          `⚠ RÉGRESSION ${regression.label} : ${format(regression.baseline)} → ${format(regression.current)} (${regression.delta.toFixed(3)})`
        );
      }
      if (comparison.brokenCases.length) {
        console.log(`✘ Cas qui ne passent plus : ${comparison.brokenCases.map((entry) => entry.id).join(', ')}`);
      }
    }

    if (summary.unverifiedCases > 0) {
      console.log(`\n⚠ ${summary.unverifiedCases} cas sans critère (expected.*) : ils ne comptent pas dans les métriques.`);
    }
  }

  // ── Code de sortie ──
  if (summary.errorCases > 0 && summary.errorCases === summary.cases) {
    console.error('\nAucune évaluation possible : tous les cas sont en erreur (base ou provider d\'embedding ?).');
    process.exit(2);
  }
  if (summary.errorCases > 0 || comparison.regressions.length > 0 || comparison.brokenCases.length > 0) {
    process.exit(1);
  }
  process.exit(0);
}

// ── Génération d'un brouillon de jeu ────────────────────────────────────────

async function runSeed(args) {
  const prisma = new PrismaClient();
  try {
    // On ne propose que des cibles RÉELLEMENT indexées : un cas construit sur un
    // document sans chunks (ou un ticket sans mail indexé) ne peut jamais réussir
    // et vient polluer les métriques.
    const documents = await prisma.knowledgeDocument.findMany({
      where: { status: 'READY', chunks: { some: {} } },
      select: { id: true, title: true, category: true },
      orderBy: { createdAt: 'desc' },
      take: args.seedLimit,
    });
    const indexedTickets = await prisma.$queryRawUnsafe(
      `SELECT DISTINCT ON ((metadata->>'ticketId')::int)
              (metadata->>'ticketId')::int AS id,
              COALESCE(NULLIF(metadata->>'subject', ''), content) AS subject
         FROM "EmailRagChunk"
        WHERE metadata->>'ticketId' IS NOT NULL
        ORDER BY (metadata->>'ticketId')::int,
                 COALESCE((metadata->>'receivedAt')::timestamp, "createdAt") DESC
        LIMIT $1`,
      args.seedLimit
    );

    const cases = [];
    for (const document of documents) {
      const title = String(document.title || '').trim();
      if (title.length < 8) continue;
      cases.push({
        id: `kb-${document.id}`,
        corpus: 'knowledge',
        query: title,
        expected: { documentIds: [document.id] },
        note: 'auto — requête = titre du document (facile, donc peu informatif) ; à reformuler en question utilisateur',
      });
    }
    for (const row of indexedTickets || []) {
      // On part de l'objet du mail indexé et NON du titre du ticket GLPI : les deux
      // divergent souvent (titre GLPI « Test historique » vs objet « Impression
      // bloquée »), et un cas bâti sur le titre serait alors invérifiable.
      const query = String(row.subject || '').replace(/^(re|ref|tr)\s*:\s*/i, '').replace(/\s+/g, ' ').trim();
      if (query.length < 8) continue;
      cases.push({
        id: `ticket-${row.id}`,
        corpus: 'email',
        query: query.slice(0, 140),
        expected: { ticketIds: [Number(row.id)] },
        note: 'auto — requête = objet du mail indexé (circulaire) ; à reformuler en question utilisateur',
      });
    }

    const payload = {
      version: 1,
      generatedAt: new Date().toISOString(),
      description:
        'Brouillon généré automatiquement : requêtes = titres de documents et objets de mails indexés. '
        + 'Ces requêtes sont CIRCULAIRES (elles reprennent le texte indexé) : elles valident la '
        + 'plomberie, pas la qualité. À RELIRE ET REFORMULER en vraies questions utilisateurs avant '
        + 'de servir de référence (sinon le jeu mesure la recherche de titres, pas le besoin réel).',
      k: args.k || 5,
      cases,
    };

    writeJson(args.seedOut, payload);
    console.log(`Brouillon de ${cases.length} cas écrit dans ${args.seedOut}`);
    console.log('Prochaine étape : relire/reformuler les requêtes, puis');
    console.log(`  node scripts/evalRag.js --file ${path.relative(process.cwd(), args.seedOut)} --out scripts/fixtures/rag.eval.baseline.json`);
  } finally {
    await prisma.$disconnect();
  }
}

// ── Point d'entrée ──────────────────────────────────────────────────────────

async function main() {
  let args;
  try {
    args = parseArgs(process.argv);
  } catch (error) {
    console.error(error.message);
    console.error(HELP);
    process.exit(2);
  }

  if (args.help) {
    console.log(HELP.trim());
    process.exit(0);
  }

  if (args.seed) {
    await runSeed(args);
    return;
  }

  await runEvaluation(args);
}

main().catch((error) => {
  console.error(`Échec de l'évaluation : ${error.message}`);
  process.exit(2);
});
