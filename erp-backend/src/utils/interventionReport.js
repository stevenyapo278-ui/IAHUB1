// Détection d'un « Rapport d'intervention » (bouton de la vue ticket) dans le contenu
// d'un suivi : le dialogue insère des lignes en gras « Constat : », « Cause : »,
// « Action : », « Résultat : ». Sert de repli pour les rapports antérieurs à la
// colonne Followup.isInterventionReport et pour les contenus saisis sans le drapeau.
const REPORT_LABELS = ['Constat', 'Cause', 'Action', 'Résultat'];

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isInterventionReportContent(content) {
  if (typeof content !== 'string' || !content.trim()) return false;
  const normalized = content.replace(/&nbsp;/gi, ' ');
  const plainText = normalized
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|li|h[1-6])>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&amp;/gi, '&')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&quot;/gi, '"');

  // Au moins deux libellés distincts du rapport (Constat / Cause / Action / Résultat)
  // pour éviter de marquer un suivi ordinaire qui contiendrait un simple « Action : ».
  const found = new Set();
  for (const label of REPORT_LABELS) {
    // Format HTML produit par FollowupTemplateDialog : <strong>Constat :</strong> ...
    const htmlLabel = new RegExp(`<(?:strong|b)>\\s*${escapeRegex(label)}\\s*:?\\s*</(?:strong|b)>`, 'i');
    // Repli texte brut (ancien suivi ou copier-coller) : ligne commençant par un libellé.
    const lineLabel = new RegExp(`(?:^|\\n)\\s*${escapeRegex(label)}\\s*:`, 'i');
    if (htmlLabel.test(normalized) || lineLabel.test(plainText)) found.add(label);
  }
  return found.size >= 2;
}

module.exports = { REPORT_LABELS, isInterventionReportContent };
