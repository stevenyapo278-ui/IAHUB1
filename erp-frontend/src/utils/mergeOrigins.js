/* Palette et helpers d'affichage des tickets fusionnés.
   Chaque ticket d'origine reçoit une couleur stable (ordre chronologique de fusion)
   reprise dans la bannière, les filtres et les lignes de la timeline. */

export const MERGE_PALETTES = [
  {
    key: 'indigo',
    hex: '#6366f1',
    dot: 'bg-indigo-500',
    badge: 'bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 border-indigo-500/25',
    rowBg: 'bg-indigo-500/[0.045]',
    border: 'border-indigo-500/35',
    ring: 'ring-indigo-500/40',
    soft: 'bg-indigo-500/10 text-indigo-700 dark:text-indigo-300',
  },
  {
    key: 'amber',
    hex: '#f59e0b',
    dot: 'bg-amber-500',
    badge: 'bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/25',
    rowBg: 'bg-amber-500/[0.05]',
    border: 'border-amber-500/35',
    ring: 'ring-amber-500/40',
    soft: 'bg-amber-500/10 text-amber-700 dark:text-amber-300',
  },
  {
    key: 'emerald',
    hex: '#10b981',
    dot: 'bg-emerald-500',
    badge: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/25',
    rowBg: 'bg-emerald-500/[0.05]',
    border: 'border-emerald-500/35',
    ring: 'ring-emerald-500/40',
    soft: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
  },
  {
    key: 'rose',
    hex: '#f43f5e',
    dot: 'bg-rose-500',
    badge: 'bg-rose-500/10 text-rose-700 dark:text-rose-300 border-rose-500/25',
    rowBg: 'bg-rose-500/[0.045]',
    border: 'border-rose-500/35',
    ring: 'ring-rose-500/40',
    soft: 'bg-rose-500/10 text-rose-700 dark:text-rose-300',
  },
  {
    key: 'sky',
    hex: '#0ea5e9',
    dot: 'bg-sky-500',
    badge: 'bg-sky-500/10 text-sky-700 dark:text-sky-300 border-sky-500/25',
    rowBg: 'bg-sky-500/[0.05]',
    border: 'border-sky-500/35',
    ring: 'ring-sky-500/40',
    soft: 'bg-sky-500/10 text-sky-700 dark:text-sky-300',
  },
  {
    key: 'violet',
    hex: '#8b5cf6',
    dot: 'bg-violet-500',
    badge: 'bg-violet-500/10 text-violet-700 dark:text-violet-300 border-violet-500/25',
    rowBg: 'bg-violet-500/[0.045]',
    border: 'border-violet-500/35',
    ring: 'ring-violet-500/40',
    soft: 'bg-violet-500/10 text-violet-700 dark:text-violet-300',
  },
];

// Couleur de repli déterministe pour un ticket d'origine inconnu de la liste
// (ex. événement fusionné ancien sans entrée MERGED_FROM correspondante).
export function paletteForTicketId(ticketId) {
  const n = Number(ticketId) || 0;
  const index = Math.abs(n) % MERGE_PALETTES.length;
  return MERGE_PALETTES[index];
}

const pad = (n) => String(n || 0).padStart(2, '0');
function formatShortDate(value) {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`;
}

// Construit la liste ordonnée des tickets sources fusionnés dans le ticket courant
// à partir des événements MERGED_FROM (ordre chronologique de fusion).
export function buildMergedSources(events = []) {
  const seen = new Set();
  const rows = [];
  for (const event of events || []) {
    if (event?.type !== 'MERGED_FROM') continue;
    const payload = event.payload || {};
    const sourceId = Number(payload.sourceTicketId);
    if (!Number.isInteger(sourceId) || sourceId <= 0 || seen.has(sourceId)) continue;
    seen.add(sourceId);
    rows.push({
      id: sourceId,
      title: payload.sourceTitle || '',
      content: payload.sourceContent || '',
      status: payload.sourceStatus || null,
      sourceName: payload.sourceName || null,
      sourceEmail: payload.sourceEmail || null,
      counts: payload.counts || {},
      addedRequesterIds: Array.isArray(payload.addedRequesterIds) ? payload.addedRequesterIds : [],
      mergedAt: event.createdAt,
      mergedAtLabel: formatShortDate(event.createdAt),
      eventId: event.id,
    });
  }
  rows.sort((a, b) => new Date(a.mergedAt) - new Date(b.mergedAt));
  return rows.map((row, index) => ({
    ...row,
    palette: MERGE_PALETTES[index % MERGE_PALETTES.length],
  }));
}

export function paletteForSource(sourceId, mergedSources = []) {
  const found = mergedSources.find((s) => Number(s.id) === Number(sourceId));
  return found?.palette || paletteForTicketId(sourceId);
}

// Résumé compact des éléments rapportés d'un ticket source.
export function formatSourceCounts(source) {
  const c = source?.counts || {};
  const parts = [];
  if (c.followups) parts.push(`${c.followups} commentaire${c.followups > 1 ? 's' : ''}`);
  if (c.messages) parts.push(`${c.messages} email${c.messages > 1 ? 's' : ''}`);
  if (c.attachments) parts.push(`${c.attachments} pièce${c.attachments > 1 ? 's' : ''} jointe${c.attachments > 1 ? 's' : ''}`);
  if (c.events) parts.push(`${c.events} événement${c.events > 1 ? 's' : ''}`);
  return parts.join(' · ');
}

// Texte brut approximatif pour un extrait de description (contenu HTML ou texte).
export function plainTextExcerpt(value, max = 220) {
  if (!value || typeof value !== 'string') return '';
  const text = value
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > max ? `${text.slice(0, max)}…` : text;
}
