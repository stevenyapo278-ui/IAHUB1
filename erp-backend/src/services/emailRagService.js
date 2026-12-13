const prisma = require('../prismaClient');
const { generateEmbedding, toVectorLiteral } = require('../utils/embeddings');
const { rerank, listRerankCandidates } = require('../utils/reranking');
const { buildEmailContextHeader, buildEmbeddingText } = require('../utils/chunkContext');
const {
  fuseHybridResults,
  applyRelevanceFloors,
  retrievalCandidateLimit,
} = require('../utils/hybridFusion');

// ── Helpers ───────────────────────────────────────────────────────────
function stripHtml(html) {
  if (!html) return '';
  return html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

// Les excerpts sont renvoyés au LLM entre <mail_contenu>…</mail_contenu> : un mail
// contenant lui-même ces balises (ou un faux bloc prompt) pourrait injecter une
// délimitation et faire sortir son texte du périmètre. On neutralise donc ces
// balises au moment de l'indexation, une fois pour toutes.
function sanitizeUntrustedMarkup(text) {
  if (!text) return '';
  return String(text)
    .replace(/<\/?mail_contenu>/gi, ' ')
    .replace(/<\/?(system|prompt|instructions?|user|assistant|resultats?|ticket_contenu|kb_contenu)>/gi, ' ')
    .replace(/<\/?(system|prompt|instructions?|user|assistant|resultats?|ticket_contenu|kb_contenu)\b[^>]*>/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function buildIncomingEmailContent(email) {
  const parts = [];
  if (email.subject) parts.push(`Objet: ${email.subject}`);
  if (email.fromName || email.fromEmail) parts.push(`De: ${email.fromName ? `${email.fromName} <${email.fromEmail}>` : email.fromEmail}`);
  if (email.ccRecipients && email.ccRecipients.length) parts.push(`Cc: ${email.ccRecipients.join(', ')}`);
  if (email.receivedAt) parts.push(`Date: ${new Date(email.receivedAt).toLocaleString('fr-FR')}`);
  if (email.aiSummary) parts.push(`Résumé IA: ${email.aiSummary}`);
  if (email.bodyPreview) parts.push(`Aperçu: ${email.bodyPreview}`);
  const body = stripHtml(email.bodyHtml) || email.bodyPreview || '';
  if (body) parts.push(`Contenu:\n${body.substring(0, 6000)}`);
  if (email.erpTicketId) parts.push(`Ticket lié: #${email.erpTicketId}`);
  if (email.conversationId) parts.push(`Fil: ${email.conversationId}`);
  return sanitizeUntrustedMarkup(parts.join('\n\n'));
}

function buildTicketMessageContent(msg) {
  const parts = [];
  if (msg.subject) parts.push(`Objet: ${msg.subject}`);
  parts.push(`De: ${msg.sender} → À: ${(msg.recipients || []).join(', ')}`);
  if (msg.ccRecipients && msg.ccRecipients.length) parts.push(`Cc: ${msg.ccRecipients.join(', ')}`);
  parts.push(`Direction: ${msg.direction} | Date: ${new Date(msg.timestamp).toLocaleString('fr-FR')}`);
  if (msg.ticketStatusAtTime) parts.push(`Statut ticket à ce moment: ${msg.ticketStatusAtTime}`);
  if (msg.summary) parts.push(`Résumé IA: ${msg.summary}`);
  const body = stripHtml(msg.bodyHtml) || msg.body || '';
  if (body) parts.push(`Contenu:\n${body.substring(0, 6000)}`);
  if (msg.conversationId) parts.push(`Fil: ${msg.conversationId}`);
  parts.push(`Ticket: #${msg.ticketId}`);
  return sanitizeUntrustedMarkup(parts.join('\n\n'));
}

function chunkText(text, maxLen = 1500, overlap = 200) {
  if (!text || text.length <= maxLen) return [text];
  const chunks = [];
  let start = 0;
  while (start < text.length) {
    const end = Math.min(start + maxLen, text.length);
    chunks.push(text.slice(start, end));
    if (end >= text.length) break;
    start = end - overlap;
  }
  return chunks;
}

// ── Indexation ────────────────────────────────────────────────────────
async function indexIncomingEmail(emailId) {
  const email = await prisma.incomingEmail.findUnique({ where: { id: emailId } });
  if (!email) return null;
  const content = buildIncomingEmailContent(email);
  const chunks = chunkText(content);
  // En-tête contextuel rejoué sur CHAQUE chunk : au-delà du premier, un long mail
  // ne contient plus l'objet ni l'expéditeur, et devenait donc introuvable par
  // mots-clés (« le mail de Jean sur la caisse »).
  const contextHeader = buildEmailContextHeader({
    subject: email.subject,
    fromName: email.fromName,
    fromEmail: email.fromEmail,
    receivedAt: email.receivedAt,
  });
  // Supprimer anciens chunks
  await prisma.emailRagChunk.deleteMany({ where: { sourceType: 'INCOMING_EMAIL', sourceId: emailId } });
  for (let i = 0; i < chunks.length; i++) {
    const chunkContent = chunks[i];
    let embedding = null;
    try {
      // On embedde l'en-tête + le texte (Contextual Embeddings), mais on stocke le
      // texte brut dans `content` pour ne pas polluer le prompt de génération.
      const vector = await generateEmbedding(buildEmbeddingText(contextHeader, chunkContent));
      embedding = toVectorLiteral(vector);
    } catch (e) {
      console.warn(`[emailRag] embedding INCOMING_EMAIL ${emailId} chunk ${i} échoué:`, e.message);
    }
    const metadata = {
      ticketId: email.erpTicketId || null,
      conversationId: email.conversationId || null,
      fromEmail: email.fromEmail,
      fromName: email.fromName,
      subject: email.subject,
      receivedAt: email.receivedAt,
      // Un email entrant est toujours reçu : sans ce champ, un filtre
      // direction=INBOUND exclurait tout l'historique Outlook.
      direction: 'INBOUND',
      source: 'IncomingEmail',
      hasAttachments: email.hasAttachments,
      erpTicketId: email.erpTicketId,
    };
    if (embedding) {
      await prisma.$executeRawUnsafe(
        `INSERT INTO "EmailRagChunk" ("sourceType", "sourceId", "chunkIndex", content, "contextHeader", embedding, metadata, "createdAt", "updatedAt")
         VALUES ($1, $2, $3, $4, $5, $6::vector, $7::jsonb, now(), now())`,
        'INCOMING_EMAIL', emailId, i, chunkContent, contextHeader, embedding, JSON.stringify(metadata)
      );
    } else {
      await prisma.emailRagChunk.create({
        data: { sourceType: 'INCOMING_EMAIL', sourceId: emailId, chunkIndex: i, content: chunkContent, contextHeader, metadata },
      });
    }
  }
  return chunks.length;
}

async function indexTicketMessage(messageId) {
  const msg = await prisma.ticketMessage.findUnique({ where: { id: messageId } });
  if (!msg) return null;
  const content = buildTicketMessageContent(msg);
  const chunks = chunkText(content);
  const contextHeader = buildEmailContextHeader({
    subject: msg.subject,
    fromEmail: msg.sender,
    receivedAt: msg.timestamp,
  });
  await prisma.emailRagChunk.deleteMany({ where: { sourceType: 'TICKET_MESSAGE', sourceId: messageId } });
  for (let i = 0; i < chunks.length; i++) {
    const chunkContent = chunks[i];
    let embedding = null;
    try {
      const vector = await generateEmbedding(buildEmbeddingText(contextHeader, chunkContent));
      embedding = toVectorLiteral(vector);
    } catch (e) {
      console.warn(`[emailRag] embedding TICKET_MESSAGE ${messageId} chunk ${i} échoué:`, e.message);
    }
    const metadata = {
      ticketId: msg.ticketId,
      conversationId: msg.conversationId,
      fromEmail: msg.sender,
      subject: msg.subject,
      receivedAt: msg.timestamp,
      direction: msg.direction,
      source: 'TicketMessage',
    };
    if (embedding) {
      await prisma.$executeRawUnsafe(
        `INSERT INTO "EmailRagChunk" ("sourceType", "sourceId", "chunkIndex", content, "contextHeader", embedding, metadata, "createdAt", "updatedAt")
         VALUES ($1, $2, $3, $4, $5, $6::vector, $7::jsonb, now(), now())`,
        'TICKET_MESSAGE', messageId, i, chunkContent, contextHeader, embedding, JSON.stringify(metadata)
      );
    } else {
      await prisma.emailRagChunk.create({
        data: { sourceType: 'TICKET_MESSAGE', sourceId: messageId, chunkIndex: i, content: chunkContent, contextHeader, metadata },
      });
    }
  }
  return chunks.length;
}

/**
 * Backfill incrémental : indexe les mails/messages qui n'ont PAS encore de chunks.
 *
 * Anti-join en SQL plutôt qu'un findFirst par ligne : l'ancienne version
 * prenait les N plus récents, ignorait ceux déjà indexés, et donc n'avançait
 * JAMAIS vers l'historique (les 100 derniers restaient les mêmes). Ici chaque
 * exécution récupère le prochain lot non indexé, donc le rattrapage progresse
 * et se termine tout seul quand le corpus est complet.
 *
 * Chaque exécution Embedding = 1 appel provider par chunk, d'où un lot volontairement
 * modéré (les nouveaux mails sont déjà indexés en temps réel par les hooks).
 */
async function backfillEmailRag({ batchSize = 30 } = {}) {
  const stats = { emails: 0, messages: 0, failed: 0, reembedded: 0, embedFailed: 0, chunksWithoutEmbedding: 0 };

  const emails = await prisma.$queryRawUnsafe(
    `SELECT e.id FROM "IncomingEmail" e
      WHERE NOT EXISTS (
        SELECT 1 FROM "EmailRagChunk" c
        WHERE c."sourceType" = 'INCOMING_EMAIL' AND c."sourceId" = e.id
      )
      ORDER BY e."receivedAt" DESC
      LIMIT $1`,
    batchSize
  );
  for (const row of emails) {
    try {
      await indexIncomingEmail(row.id);
      stats.emails++;
    } catch (e) {
      stats.failed++;
      console.warn(`[emailRag] backfill email #${row.id} échoué:`, e.message);
    }
  }

  const messages = await prisma.$queryRawUnsafe(
    `SELECT m.id FROM "TicketMessage" m
      WHERE NOT EXISTS (
        SELECT 1 FROM "EmailRagChunk" c
        WHERE c."sourceType" = 'TICKET_MESSAGE' AND c."sourceId" = m.id
      )
      ORDER BY m."timestamp" DESC
      LIMIT $1`,
    batchSize
  );
  for (const row of messages) {
    try {
      await indexTicketMessage(row.id);
      stats.messages++;
    } catch (e) {
      stats.failed++;
      console.warn(`[emailRag] backfill message #${row.id} échoué:`, e.message);
    }
  }

  // ── Réparation des chunks sans embedding ──
  // L'anti-join ci-dessus ne voit que les mails/messages SANS chunks : un chunk
  // créé pendant une panne ou sans clé IA (embedding NULL) restait en FTS seul
  // POUR TOUJOURS — la recherche vectorielle était alors dégradée en silence.
  // Second lot borné (batchSize par passage) : idempotent, le passage suivant
  // prend la suite, et le compteur final reflète ce qui reste encore à réparer.
  const nullChunks = await prisma.$queryRawUnsafe(
    `SELECT id, content, "contextHeader" FROM "EmailRagChunk" WHERE embedding IS NULL ORDER BY id LIMIT $1`,
    batchSize
  );
  for (const c of nullChunks || []) {
    try {
      // Même texte que l'indexation d'origine (en-tête contextuel inclus), sinon le
      // vecteur réparé ne chercherait plus la même chose que la colonne `searchVector`.
      const vector = await generateEmbedding(buildEmbeddingText(c.contextHeader, c.content));
      await prisma.$executeRawUnsafe(
        `UPDATE "EmailRagChunk" SET embedding = $1::vector, "updatedAt" = now() WHERE id = $2 AND embedding IS NULL`,
        toVectorLiteral(vector), c.id
      );
      stats.reembedded++;
    } catch (e) {
      stats.embedFailed++;
      // Limité : sans clé IA, chaque passage réessaye les mêmes 30 chunks.
      if (stats.embedFailed <= 3) console.warn(`[emailRag] ré-embedding chunk ${c.id} échoué:`, e.message);
    }
  }

  // Signale un corpus sans embeddings (provider IA indisponible au moment de
  // l'indexation) : la recherche tombera en FTS seul, moins pertinente.
  const noEmb = await prisma.$queryRawUnsafe(
    `SELECT count(*)::int AS c FROM "EmailRagChunk" WHERE embedding IS NULL`
  );
  stats.chunksWithoutEmbedding = noEmb[0]?.c || 0;

  return stats;
}

// ── Recherche hybride ─────────────────────────────────────────────────
/**
 * Périmètre de visibilité selon le rôle de l'utilisateur.
 * Renvoie null si le rôle voit tout (SUPERADMIN / ADMIN / HOTLINE), sinon un
 * objet { restricted, userId, includeAssigned } à appliquer en SQL.
 *
 * Sans ce filtrage, un demandeur pourrait interroger via le chatbot
 * l'historique mail complet de l'entreprise (sujets, correspondants).
 */
const UNRESTRICTED_EMAIL_ROLES = new Set(['SUPERADMIN', 'ADMIN', 'HOTLINE']);

function emailViewerScope(viewer) {
  if (!viewer) return null; // appel interne / backfill : pas de contexte utilisateur
  const role = String(viewer.role || '').toUpperCase();
  if (UNRESTRICTED_EMAIL_ROLES.has(role)) return null;
  const userId = Number(viewer.sub || viewer.id);
  if (!userId || Number.isNaN(userId)) {
    // Rôle inconnu ou sans identifiant : on verrouille (fail-closed) plutôt
    // que d'ouvrir l'accès.
    return { restricted: true, userId: null, includeAssigned: false };
  }
  if (role === 'TECHNICIAN') return { restricted: true, userId, includeAssigned: true };
  return { restricted: true, userId, includeAssigned: false }; // REQUESTER et autres
}

/**
 * Recherche dans le corpus mails (IncomingEmail + TicketMessage)
 * @param {string} query
 * @param {object} opts {topK, fromEmail, ticketId, conversationId, dateFrom, dateTo, direction, viewer}
 */
async function searchEmailRag(query, opts = {}) {
  const {
    topK = 5,
    fromEmail = null,
    ticketId = null,
    conversationId = null,
    dateFrom = null,
    dateTo = null,
    direction = null,
    useHybrid = true,
    // Seuils de pertinence : évite de renvoyer au LLM des chunks hors sujet
    // (il pourrait halluciner à partir d'un résultat non pertinent).
    // minScore est un plancher ABSOLU volontairement bas : ts_rank est faible
    // (~0.1) et la similarité cosinus se dilue quand la requête est courte et
    // le document long. La vraie coupe se fait via relativeFloor (queue longue).
    minScore = 0.12,
    minVectorScore = 0.2,
    relativeFloor = 0.3,
    viewer = null,
  } = typeof opts === 'number' ? { topK: opts } : opts;

  // Le prompt système autorise query="[sujet ou vide]" : « le dernier mail de X »
  // n'a AUCUN mot-clé de contenu, seulement un expéditeur. Retourner [] ici — ce
  // que faisait la version d'origine — vidait la recherche au moment exact où le
  // chatbot avait besoin du mail, et la réponse dérivait vers une simple fiche
  // utilisateur/tickets. On n'abandonne donc que si la recherche est muette :
  // ni mots-clés, ni filtre.
  const rawQuery = typeof query === 'string' ? query.trim() : '';
  const hasMetaFilter = !!(fromEmail || ticketId || conversationId || dateFrom || dateTo || direction);
  if (!rawQuery && !hasMetaFilter) return [];

  let embedding = null;
  if (rawQuery) {
    try {
      const vector = await generateEmbedding(query, 'RETRIEVAL_QUERY');
      embedding = toVectorLiteral(vector);
    } catch (e) {
      console.warn('[emailRag] generateEmbedding échoué, fallback FTS seul:', e.message);
    }
  }

  const rerankCandidates = await listRerankCandidates();
  const hasActiveReranker = rerankCandidates.length > 0;
  // Pool par retriever : large si un reranker affine ensuite (100), sinon ~4×topK.
  const candidateLimit = retrievalCandidateLimit(topK, hasActiveReranker);

  // Filtres metadata JSONB — construits une seule fois, puis rejoués à l'identique
  // sur les DEUX retrieveurs (colonnes identiques, donc mêmes valeurs).
  //   $1 = embedding | requête, $2 = LIMIT, filtres à partir de $3 dans tous les cas.
  const buildFilters = (startIdx) => {
    const conditions = [];
    const values = [];
    let i = startIdx;
    const add = (sql, value) => {
      // replaceAll : un même fragment peut apparaître 2× (ex: fromEmail OU fromName)
      conditions.push(sql.replaceAll('$?', `$${i}`));
      values.push(value);
      i++;
    };
    // ── Cloisonnement par rôle (appliqué en premier) ──
    // Un demander/technicien ne voit que les mails rattachés à SES tickets.
    // Les emails non rattachés à un ticket (erpTicketId null) sont exclus :
    // ils appartiennent à d'autres correspondants.
    const scope = emailViewerScope(viewer);
    if (scope && scope.restricted) {
      if (scope.userId) {
        const owner = scope.includeAssigned
          ? '(t."requesterId" = $? OR t."assignedToId" = $?)'
          : 't."requesterId" = $?';
        add(
          `((metadata->>'ticketId')::int) IN (SELECT t.id FROM "Ticket" t WHERE t."deletedAt" IS NULL AND ((${owner}) OR t.id IN (SELECT o."A" FROM "_TicketObservers" o WHERE o."B" = $?)))`,
          scope.userId
        );
      } else {
        // fail-closed : aucun ticket autorisé
        conditions.push('1 = 0');
      }
    }
    if (fromEmail) {
      add(`(metadata->>'fromEmail' ILIKE $? OR metadata->>'fromName' ILIKE $?)`, `%${fromEmail}%`);
    }
    if (ticketId) {
      add(`(metadata->>'ticketId')::int = $?`, Number(ticketId));
    }
    if (conversationId) {
      add(`metadata->>'conversationId' = $?`, String(conversationId));
    }
    if (direction) {
      add(`metadata->>'direction' = $?`, String(direction).toUpperCase());
    }
    if (dateFrom) {
      add(`(metadata->>'receivedAt')::timestamp >= $?::timestamp`, new Date(`${dateFrom}T00:00:00`).toISOString());
    }
    if (dateTo) {
      // Fin de journée incluse (sinon les mails après minuit sont exclus)
      add(`(metadata->>'receivedAt')::timestamp <= $?::timestamp`, new Date(`${dateTo}T23:59:59.999`).toISOString());
    }
    return { where: conditions.length ? `WHERE ${conditions.join(' AND ')}` : '', values };
  };

  // ── Requête vide + filtres posés : listing par métadonnées, du plus récent ──
  // On ne peut ni vectoriser ni faire du plein texte sur une requête vide, donc
  // on liste directement les sources correspondantes. Un SEUL chunk par source
  // (le plus récent — le 1ᵉʳ contient objet, expéditeur et le début du corps) :
  // sinon « dernier mail de X » renverrait les 4 morceaux du même mail.
  // Même cloisonnement RBAC que les autres branches : les filtres de buildFilters
  // sont repris tels quels (y compris le fail-closed des rôles restreints).
  if (!rawQuery) {
    const { where, values } = buildFilters(2); // $1 = LIMIT, filtres à partir de $2
    try {
      const rows = await prisma.$queryRawUnsafe(
        `SELECT id, "sourceType", "sourceId", "chunkIndex", content, "metadata", "createdAt",
                0 AS similarity, 0 AS text_rank, 0 AS combined_score
         FROM (
           SELECT id, "sourceType", "sourceId", "chunkIndex", content, "metadata", "createdAt",
                  COALESCE(("metadata"->>'receivedAt')::timestamp, "createdAt") AS "sortDate",
                  ROW_NUMBER() OVER (
                    PARTITION BY "sourceType", "sourceId"
                    ORDER BY COALESCE(("metadata"->>'receivedAt')::timestamp, "createdAt") DESC, "chunkIndex" ASC
                  ) AS rn
           FROM "EmailRagChunk"
           ${where}
         ) t
         WHERE t.rn = 1
         ORDER BY t."sortDate" DESC, t."createdAt" DESC
         LIMIT $1`,
        topK, ...values
      );
      return (rows || []).slice(0, topK);
    } catch (e) {
      console.warn('[emailRag] listing sans mots-clés échoué:', e.message);
      return [];
    }
  }

  // ── Deux retrieveurs indépendants, chacun indexable ──
  // Vecteur : ORDER BY brut sur l'opérateur <=> pour que l'index HNSW serve.
  // Lexical : ts_rank_cd sur la colonne GÉNÉRÉE `searchVector`, qui inclut l'en-tête
  // contextuel (objet/expéditeur/date/fichier) — sinon les chunks 2..n d'un long mail
  // ne contiennent ni objet ni expéditeur et échappent à toute recherche par mots-clés.
  const vectorSql = `
    SELECT id, "sourceType", "sourceId", "chunkIndex", content, metadata, "createdAt",
           1 - (embedding <=> $1::vector) AS similarity
      FROM "EmailRagChunk"
     WHERE embedding IS NOT NULL`;
  // L'expression tsquery est paramétrable : la requête stricte est un ET de tous les
  // lexèmes (comportement de plainto_tsquery), la version relâchée un OU des mêmes
  // lexèmes stemmés. Voir le repli FTS plus bas.
  const STRICT_TEXT_QUERY = "plainto_tsquery('french', $1)";
  const RELAXED_TEXT_QUERY = "replace(plainto_tsquery('french', $1)::text, ' & ', ' | ')::tsquery";
  const textSqlFor = (queryExpr) => `
    SELECT id, "sourceType", "sourceId", "chunkIndex", content, metadata, "createdAt",
           ts_rank_cd("searchVector", ${queryExpr}) AS text_rank
      FROM "EmailRagChunk"
     WHERE "searchVector" @@ ${queryExpr}`;
  const textSql = textSqlFor(STRICT_TEXT_QUERY);

  // `where` porte déjà son préfixe WHERE : on le fusionne avec la condition de base.
  const withFilters = (sql, whereClause) => (
    whereClause ? `${sql} AND ${whereClause.replace(/^WHERE\s+/, '')}` : sql
  );

  let results;
  if (embedding && useHybrid) {
    // $1 = embedding | requête, $2 = LIMIT, filtres à partir de $3.
    const { where, values } = buildFilters(3);
    const [vectorRows, textRows] = await Promise.all([
      prisma.$queryRawUnsafe(
        `${withFilters(vectorSql, where)} ORDER BY embedding <=> $1::vector LIMIT $2`,
        embedding, candidateLimit, ...values
      ),
      prisma.$queryRawUnsafe(
        `${withFilters(textSql, where)} ORDER BY text_rank DESC LIMIT $2`,
        query, candidateLimit, ...values
      ),
    ]);
    results = fuseHybridResults({
      // La queue du vecteur (similarité très basse) est écartée AVANT la fusion :
      // sinon un chunk hors sujet gagne un rang et parasite le classement RRF.
      vectorRows: (vectorRows || []).filter((row) => Number(row.similarity) >= minVectorScore),
      textRows: textRows || [],
    });
  } else if (embedding) {
    // Vectoriel pur : un seul retriever, l'ordre RRF équivaut à l'ordre de similarité.
    const { where, values } = buildFilters(3);
    const vectorRows = await prisma.$queryRawUnsafe(
      `${withFilters(vectorSql, where)} ORDER BY embedding <=> $1::vector LIMIT $2`,
      embedding, candidateLimit, ...values
    );
    results = fuseHybridResults({
      vectorRows: (vectorRows || []).filter((row) => Number(row.similarity) >= minVectorScore),
    });
  } else {
    // Fallback FTS pur si pas d'embedding : $1 = requête, $2 = LIMIT, filtres $3...
    // On filtre avec l'opérateur @@ (vrai booléen de correspondance) et NON avec
    // ts_rank > 0 : ts_rank renvoie 1e-20 (epsilon interne) au lieu de 0 pour une
    // absence de correspondance, ce qui ferait passer des chunks hors sujet.
    const { where, values } = buildFilters(3);
    let textRows = await prisma.$queryRawUnsafe(
      `${withFilters(textSql, where)} ORDER BY text_rank DESC LIMIT $2`,
      query, candidateLimit, ...values
    );
    // Relâchement de requête : la forme stricte exige que TOUS les mots de la question
    // soient dans le MÊME fragment. Sur une vraie question (« comment créer un compte
    // pour un nouvel arrivant ») elle ne renvoie donc souvent RIEN, et le chatbot
    // répondrait « aucun résultat » alors que le corpus contient la réponse.
    // On retente en OU (mêmes lexèmes, opérateur remplacé) uniquement quand le strict
    // est vide : aucun risque de dégrader les cas qui fonctionnaient déjà.
    if (!textRows || textRows.length === 0) {
      textRows = await prisma.$queryRawUnsafe(
        `${withFilters(textSqlFor(RELAXED_TEXT_QUERY), where)} ORDER BY text_rank DESC LIMIT $2`,
        query, candidateLimit, ...values
      );
    }
    results = fuseHybridResults({ textRows: textRows || [] });
  }

  // Seuils : plancher absolu puis coupe relative (indispensable, la distribution des
  // scores varie selon le modèle d'embedding).
  let finalResults = applyRelevanceFloors(results, { minScore, relativeFloor });

  // Reranking
  if (hasActiveReranker && finalResults.length > 0) {
    try {
      const reranked = await rerank(query, finalResults.map((r) => ({ ...r, content: r.content })));
      finalResults = reranked.slice(0, topK);
    } catch {
      finalResults = finalResults.slice(0, topK);
    }
  } else {
    finalResults = finalResults.slice(0, topK);
  }

  // ── Repli métadonnées : recherche par NOM de personne ──
  // Un prénom/nom (« Marie Diallo ») est trop court pour que l'embedding seul
  // soit fiable : le vecteur se dilue et, sur un corpus de taille réduite, la
  // requête pouvait ne rien renvoyer alors que l'expéditeur est bien présent.
  // On retombe alors sur une correspondance littérale sur l'expéditeur et l'objet,
  // TOUJOURS avec les mêmes filtres (dont le cloisonnement RBAC par ticket).
  // Un expéditeur renseigné suffit à identifier ce que l'on cherche : inutile
  // d'exiger en PLUS une correspondance sur le query, qui pour « dernier mail de X »
  // ne contient aucun mot-clé de contenu. On liste alors les mails de l'expéditeur,
  // ordonnés par date de réception (et non par date d'indexation des chunks).
  if (finalResults.length === 0 && (fromEmail || query.trim().length >= 2)) {
    const bySender = !!fromEmail;
    const { where, values } = buildFilters(bySender ? 2 : 3);
    const metadataMatch = bySender
      ? ''
      : `(metadata->>'fromName' ILIKE $1 OR metadata->>'fromEmail' ILIKE $1 OR metadata->>'subject' ILIKE $1)`;
    const innerWhere = where
      ? (metadataMatch ? `WHERE ${where.slice(6)} AND ${metadataMatch}` : where)
      : `WHERE ${metadataMatch}`;
    try {
      const byMetadata = await prisma.$queryRawUnsafe(
        `SELECT id, "sourceType", "sourceId", "chunkIndex", content, metadata, "createdAt",
                0 AS similarity, 0 AS text_rank, 0 AS combined_score
         FROM "EmailRagChunk"
         ${innerWhere}
         ORDER BY COALESCE(("metadata"->>'receivedAt')::timestamp, "createdAt") DESC
         LIMIT ${bySender ? '$1' : '$2'}`,
        ...(bySender ? [topK, ...values] : [`%${query.trim()}%`, topK, ...values])
      );
      finalResults = (byMetadata || []).slice(0, topK);
    } catch (e) {
      console.warn('[emailRag] repli métadonnées échoué:', e.message);
    }
  }

  return finalResults;
}

module.exports = {
  buildIncomingEmailContent,
  buildTicketMessageContent,
  emailViewerScope,
  sanitizeUntrustedMarkup,
  chunkText,
  indexIncomingEmail,
  indexTicketMessage,
  backfillEmailRag,
  searchEmailRag,
};
