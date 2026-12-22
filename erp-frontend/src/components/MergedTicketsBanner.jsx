import { Layers, MessageSquare, Mail, Paperclip, Users, CornerDownRight, History } from 'lucide-react';
import { formatSourceCounts, plainTextExcerpt } from '../utils/mergeOrigins';

/* Bandeau « Ticket fusionné » — met en avant les tickets d'origine réunis dans
   ce ticket. Chaque source garde sa couleur, reprise dans la timeline et les
   filtres d'origine. Cliquable pour filtrer l'historique du ticket source. */
export default function MergedTicketsBanner({ sources = [], activeOrigin = 'all', onSelectOrigin }) {
  if (!sources.length) return null;

  return (
    <section
      aria-label="Ticket fusionné"
      className="relative overflow-hidden rounded-2xl border border-indigo-500/25 bg-gradient-to-br from-indigo-500/[0.07] via-violet-500/[0.04] to-sky-500/[0.06] p-4 sm:p-5 shadow-sm"
    >
      {/* Halos décoratifs (purement visuels) */}
      <div className="pointer-events-none absolute -top-16 -right-10 h-40 w-40 rounded-full bg-indigo-500/10 blur-3xl" aria-hidden="true" />
      <div className="pointer-events-none absolute -bottom-16 -left-8 h-36 w-36 rounded-full bg-violet-500/10 blur-3xl" aria-hidden="true" />

      <div className="relative flex flex-col gap-4">
        {/* En-tête */}
        <div className="flex items-start gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-indigo-500 to-violet-500 text-white shadow-lg shadow-indigo-500/25">
            <Layers className="h-5 w-5" />
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-extrabold uppercase tracking-wider text-on-surface">
                Ticket fusionné
              </h3>
              <span className="inline-flex items-center gap-1 rounded-full border border-indigo-500/25 bg-indigo-500/10 px-2 py-0.5 text-[10px] font-bold text-indigo-700 dark:text-indigo-300">
                {sources.length} ticket{sources.length > 1 ? 's' : ''} réuni{sources.length > 1 ? 's' : ''}
              </span>
            </div>
            <p className="mt-1 text-xs leading-relaxed text-on-surface-variant">
              L'historique de chaque ticket d'origine est conservé ci-dessous, repérable par sa couleur.
              Les nouveaux commentaires et les emails — y compris les réponses aux anciens fils — continuent
              désormais dans le suivi de ce ticket.
            </p>
          </div>
        </div>

        {/* Cartes des tickets sources */}
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {sources.map((source) => {
            const active = Number(activeOrigin) === Number(source.id);
            const excerpt = plainTextExcerpt(source.content, 140);
            const countsLabel = formatSourceCounts(source);
            return (
              <button
                key={source.id}
                type="button"
                onClick={() => onSelectOrigin?.(source.id)}
                aria-pressed={active}
                title={`Afficher l'historique d'origine du ticket #${source.id}${source.title ? ` — ${source.title}` : ''}`}
                className={`group relative flex w-full flex-col gap-1.5 overflow-hidden rounded-xl border p-3 text-left transition-all duration-150 cursor-pointer ${
                  active
                    ? `border-transparent ring-2 ${source.palette.ring} bg-surface-container-lowest shadow-sm`
                    : 'border-outline-variant/30 bg-surface-container-lowest/60 hover:border-outline-variant/60 hover:bg-surface-container-lowest hover:shadow-sm'
                }`}
              >
                {/* Filet coloré à gauche, à la couleur de l'origine */}
                <span
                  className="pointer-events-none absolute inset-y-0 left-0 w-1"
                  style={{ backgroundColor: source.palette.hex }}
                  aria-hidden="true"
                />
                <span className="flex min-w-0 items-center gap-2 pl-1.5">
                  <span className={`h-2.5 w-2.5 shrink-0 rounded-full shadow-sm ${source.palette.dot}`} aria-hidden="true" />
                  <span className="font-mono text-[10px] font-bold text-on-surface-variant">#{source.id}</span>
                  <span className="min-w-0 flex-1 truncate text-xs font-bold text-on-surface">
                    {source.title || 'Sans titre'}
                  </span>
                  {source.mergedAtLabel && (
                    <span className="shrink-0 text-[10px] font-medium text-on-surface-variant/80">
                      {source.mergedAtLabel}
                    </span>
                  )}
                </span>

                {excerpt && (
                  <span className="line-clamp-2 pl-1.5 text-[11px] italic leading-snug text-on-surface-variant">
                    « {excerpt} »
                  </span>
                )}

                <span className="flex flex-wrap items-center gap-x-3 gap-y-1 pl-1.5">
                  {countsLabel ? (
                    <span className="inline-flex items-center gap-1 text-[10px] font-medium text-on-surface-variant">
                      {countsLabel}
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 text-[10px] font-medium text-on-surface-variant">
                      <History className="h-3 w-3 opacity-70" />
                      Historique conservé
                    </span>
                  )}
                  {source.addedRequesterIds?.length > 0 && (
                    <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-on-surface-variant">
                      <Users className="h-3 w-3 opacity-70" />
                      +{source.addedRequesterIds.length} demandeur{source.addedRequesterIds.length > 1 ? 's' : ''}
                    </span>
                  )}
                </span>

                {active && (
                  <span className="inline-flex items-center gap-1 pl-1.5 text-[10px] font-bold text-indigo-600 dark:text-indigo-300">
                    <CornerDownRight className="h-3 w-3" />
                    Historique filtré sur ce ticket — recliquer pour tout afficher
                  </span>
                )}
              </button>
            );
          })}
        </div>

        <p className="flex items-center gap-1.5 text-[10px] font-medium text-on-surface-variant/90">
          <MessageSquare className="h-3 w-3 shrink-0" />
          <Mail className="h-3 w-3 shrink-0" />
          <Paperclip className="h-3 w-3 shrink-0" />
          Commentaires, emails et pièces jointes des tickets fusionnés restent consultables dans le suivi chronologique.
        </p>
      </div>
    </section>
  );
}
