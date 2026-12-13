-- Contextual Retrieval + BM25 contextualisé (cf. Anthropic, « Introducing Contextual Retrieval »).
--
-- 1. `contextHeader` : court en-tête (document/catégorie/tags, ou objet/expéditeur/date)
--    stocké à côté du texte brut. Il est préfixé au chunk pour l'embedding ET pour BM25,
--    sans polluer `content` (qui reste le texte affiché au LLM et à l'utilisateur).
-- 2. `searchVector` : colonne GÉNÉRÉE `to_tsvector('french', contextHeader || ' ' || content)`,
--    indexée en GIN. Sans elle, le plein texte recalculait `to_tsvector` à chaque requête
--    (seq scan) et ne voyait pas l'en-tête contextuel.

-- ── Base de connaissances ────────────────────────────────────────────────────
ALTER TABLE "KnowledgeChunk" ADD COLUMN IF NOT EXISTS "contextHeader" TEXT;

ALTER TABLE "KnowledgeChunk"
  ADD COLUMN IF NOT EXISTS "searchVector" tsvector
  GENERATED ALWAYS AS (to_tsvector('french', COALESCE("contextHeader", '') || ' ' || content)) STORED;

-- Backfill : reconstitue l'en-tête déjà utilisé pour l'embedding lors de
-- l'ingestion (« Document: … | Catégorie: … | Tags: … »).
UPDATE "KnowledgeChunk" c
SET "contextHeader" = concat_ws(' | ',
      'Document: ' || COALESCE(d.title, ''),
      CASE WHEN d.category IS NOT NULL AND d.category <> '' THEN 'Catégorie: ' || d.category END,
      CASE WHEN cardinality(d.tags) > 0 THEN 'Tags: ' || array_to_string(d.tags, ', ') END)
FROM "KnowledgeDocument" d
WHERE d.id = c."documentId"
  AND c."contextHeader" IS NULL;

CREATE INDEX IF NOT EXISTS idx_knowledgechunk_searchvector_gin
  ON "KnowledgeChunk" USING gin ("searchVector");

-- ── Corpus mails / tickets / pièces jointes ──────────────────────────────────
ALTER TABLE "EmailRagChunk" ADD COLUMN IF NOT EXISTS "contextHeader" TEXT;

ALTER TABLE "EmailRagChunk"
  ADD COLUMN IF NOT EXISTS "searchVector" tsvector
  GENERATED ALWAYS AS (to_tsvector('french', COALESCE("contextHeader", '') || ' ' || content)) STORED;

-- Backfill depuis les métadonnées JSONB déjà présentes (aucun ré-appel d'embedding :
-- le vecteur reste celui du texte brut, seul BM25 gagne l'en-tête sur l'historique).
UPDATE "EmailRagChunk"
SET "contextHeader" = concat_ws(' | ',
      CASE WHEN metadata->>'subject' IS NOT NULL AND metadata->>'subject' <> ''
           THEN 'Objet: ' || (metadata->>'subject') END,
      CASE WHEN metadata->>'fromName' IS NOT NULL AND metadata->>'fromName' <> ''
           THEN 'De: ' || (metadata->>'fromName')
           WHEN metadata->>'fromEmail' IS NOT NULL AND metadata->>'fromEmail' <> ''
           THEN 'De: ' || (metadata->>'fromEmail') END,
      CASE WHEN metadata->>'filename' IS NOT NULL AND metadata->>'filename' <> ''
           THEN 'Fichier: ' || (metadata->>'filename') END,
      CASE WHEN metadata->>'receivedAt' IS NOT NULL AND metadata->>'receivedAt' <> ''
           THEN 'Date: ' || left(metadata->>'receivedAt', 10) END)
WHERE "contextHeader" IS NULL;

CREATE INDEX IF NOT EXISTS idx_emailragchunk_searchvector_gin
  ON "EmailRagChunk" USING gin ("searchVector");
