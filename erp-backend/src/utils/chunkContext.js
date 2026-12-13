/**
 * En-têtes contextuels des fragments (Contextual Retrieval, Anthropic 2024).
 *
 * Un chunk isolé perd son contexte : « la caisse ne démarre plus » ne dit ni de quel
 * document il vient, ni de quel mail. On préfixe donc chaque fragment d'un court
 * en-tête (50–100 tokens) AVANT l'embedding et AVANT l'indexation BM25, tout en
 * conservant `content` = texte brut pour la génération (pas de bruit dans le prompt).
 *
 * Ces helpers sont la SEULE source de vérité de l'en-tête : si l'ingestion et la
 * colonne générée `searchVector` divergeaient, le vecteur et BM25 ne chercheraient
 * plus la même chose.
 */

/** « Document: X | Catégorie: Y | Tags: a, b » */
function buildKnowledgeContextHeader({ title, category, tags } = {}) {
  const parts = [];
  if (title) parts.push(`Document: ${String(title).trim()}`);
  if (category) parts.push(`Catégorie: ${String(category).trim()}`);
  if (Array.isArray(tags) && tags.length) parts.push(`Tags: ${tags.join(', ')}`);
  return parts.join(' | ');
}

/**
 * « Objet: X | De: Jean <jean@x.ci> | Fichier: y.pdf | Date: 2026-01-02 »
 * Uniquement les champs disponibles : une pièce jointe n'a pas d'expéditeur propre.
 */
function buildEmailContextHeader({ subject, fromName, fromEmail, filename, receivedAt } = {}) {
  const parts = [];
  if (subject) parts.push(`Objet: ${String(subject).trim()}`);
  if (fromName && fromEmail) parts.push(`De: ${fromName} <${fromEmail}>`);
  else if (fromName) parts.push(`De: ${fromName}`);
  else if (fromEmail) parts.push(`De: ${fromEmail}`);
  if (filename) parts.push(`Fichier: ${String(filename).trim()}`);
  if (receivedAt) {
    const date = receivedAt instanceof Date ? receivedAt.toISOString() : String(receivedAt);
    if (date) parts.push(`Date: ${date.slice(0, 10)}`);
  }
  return parts.join(' | ');
}

/**
 * Texte réellement envoyé au modèle d'embedding : l'en-tête puis le contenu.
 * Le préfixe « Contenu: » sépare explicitement le contexte du fragment (le modèle
 * d'embedding ne doit pas confondre le titre du document avec son corps).
 */
function buildEmbeddingText(header, chunk) {
  const body = chunk == null ? '' : String(chunk);
  return header ? `${header}\nContenu: ${body}` : body;
}

module.exports = {
  buildKnowledgeContextHeader,
  buildEmailContextHeader,
  buildEmbeddingText,
};
