// Scopes des comptes API (clés machine-à-machine). Chaque scope autorise un usage
// précis ; une route protégée par requireApiScope('x') est accessible à une clé d'API
// seulement si elle possède ce scope (les utilisateurs JWT, eux, passent par leurs
// permissions habituelles et ne sont pas concernés).
const API_SCOPES = [
  {
    key: 'tickets.read',
    label: 'Lire la liste des tickets',
    description: 'GET /api/tickets — liste des tickets en JSON (lecture seule), filtres + pagination + tri.',
  },
  {
    key: 'tickets.export',
    label: 'Exporter les tickets',
    description: 'GET /api/tickets/export — export CSV / XLSX des tickets, avec les mêmes filtres que la liste.',
  },
];

const API_SCOPE_KEYS = API_SCOPES.map((s) => s.key);

module.exports = { API_SCOPES, API_SCOPE_KEYS };
