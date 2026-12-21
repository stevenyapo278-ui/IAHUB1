import { useEffect, useState } from 'react';
import { AlertTriangle, Check, X, Clock } from 'lucide-react';

// Libellés lisibles des outils pouvant demander une confirmation.
export const PENDING_TOOL_LABELS = {
  send_ticket_report: 'Rapport par email',
  add_ticket_followup: 'Ajout de commentaire',
  schedule_ticket_report: "Programmation d'un rapport",
  update_ticket: 'Modification du ticket',
  escalate_ticket: 'Escalade du ticket',
  add_ticket_time: 'Saisie du temps passé',
  link_tickets: 'Liaison de tickets',
  reply_requester: 'Réponse au demandeur',
  bulk_close_tickets: 'Clôture en masse',
  create_knowledge_article: "Création d'un article",
};

const CONFIRM_LABELS = {
  send_ticket_report: 'Envoyer',
  reply_requester: 'Envoyer',
  schedule_ticket_report: 'Programmer',
  bulk_close_tickets: 'Clôturer',
};

export function getPendingToolLabel(tool) {
  return PENDING_TOOL_LABELS[tool] || 'Confirmation requise';
}

export function getPendingConfirmLabel(tool) {
  return CONFIRM_LABELS[tool] || 'Confirmer';
}

function formatRemaining(ms) {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return m > 0 ? `${m} min ${String(s).padStart(2, '0')} s` : `${s} s`;
}

// Carte partagée « action en attente de confirmation » (ChatPage + ChatWidget).
// Affiche le détail structuré renvoyé par le serveur et un compte à rebours
// d'expiration : passé le délai, l'action est oubliée côté serveur et ne doit
// plus pouvoir être confirmée.
export default function PendingActionCard({ pendingAction, onConfirm, onCancel, disabled = false, compact = false }) {
  const expiresAt = pendingAction?.expiresAt ? Date.parse(pendingAction.expiresAt) : null;
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!expiresAt) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [expiresAt]);

  if (!pendingAction) return null;

  const expired = Boolean(expiresAt && Number.isFinite(expiresAt) && expiresAt <= now);
  const remaining = expiresAt && Number.isFinite(expiresAt) ? expiresAt - now : null;
  const details = pendingAction.details && typeof pendingAction.details === 'object'
    ? Object.entries(pendingAction.details).filter(([, v]) => v !== null && v !== undefined && String(v).trim() !== '')
    : [];
  const isBlocked = disabled || expired;

  return (
    <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 overflow-hidden animate-fade-in" data-testid="pending-action-card">
      <div className="flex items-center gap-2 px-3 py-2 border-b border-amber-500/25">
        <AlertTriangle className="w-3.5 h-3.5 text-amber-500 shrink-0" />
        <span className={`font-bold text-amber-600 dark:text-amber-400 uppercase tracking-wide ${compact ? 'text-[10.5px]' : 'text-[11px]'}`}>
          Action en attente · {getPendingToolLabel(pendingAction.tool)}
        </span>
        {remaining !== null && !expired && (
          <span
            className="ml-auto inline-flex items-center gap-1 text-[10px] text-amber-600/80 dark:text-amber-400/80 font-medium shrink-0"
            title="Délai restant pour confirmer cette action"
          >
            <Clock className="w-3 h-3" />
            {formatRemaining(remaining)}
          </span>
        )}
        {!compact && !expiresAt && (
          <span className="ml-auto text-[10px] text-amber-600/70 dark:text-amber-400/70 font-medium hidden sm:inline">
            Rien n'est encore exécuté
          </span>
        )}
      </div>

      <div className={`px-3 py-2 text-on-surface whitespace-pre-line leading-relaxed ${compact ? 'text-[11.5px] line-clamp-3' : 'text-[12.5px] line-clamp-5'}`}>
        {pendingAction.prompt}
      </div>

      {details.length > 0 && (
        <div className="px-3 pb-2">
          <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-1 rounded-lg bg-surface/50 border border-outline-variant/30 px-3 py-2">
            {details.map(([label, value]) => (
              <div key={label} className="min-w-0">
                <dt className={`text-[10px] uppercase tracking-wider text-on-surface-variant font-semibold ${compact ? '' : 'sm:text-[10px]'}`}>{label}</dt>
                <dd className={`text-[11.5px] text-on-surface font-medium break-words ${compact ? 'line-clamp-2' : 'line-clamp-3'}`} title={String(value)}>
                  {String(value)}
                </dd>
              </div>
            ))}
          </dl>
        </div>
      )}

      {expired ? (
        <div className="px-3 pb-2.5 text-[11.5px] text-red-600 dark:text-red-400 font-medium">
          Cette confirmation a expiré — aucune action n'a été exécutée. Redemandez-la si besoin.
        </div>
      ) : (
        <div className="flex items-center gap-2 px-3 pb-2.5">
          <button
            type="button"
            onClick={onConfirm}
            disabled={isBlocked}
            className={`flex items-center gap-1.5 rounded-lg bg-amber-500 hover:bg-amber-600 text-white font-bold transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${compact ? 'px-3 py-1 text-[11.5px]' : 'px-3.5 py-1.5 text-[12px]'}`}
          >
            <Check className={compact ? 'w-3 h-3' : 'w-3.5 h-3.5'} /> {getPendingConfirmLabel(pendingAction.tool)}
          </button>
          <button
            type="button"
            onClick={onCancel}
            disabled={isBlocked}
            className={`flex items-center gap-1.5 rounded-lg border border-outline-variant/50 hover:bg-surface-container-high text-on-surface-variant font-semibold transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${compact ? 'px-2.5 py-1 text-[11.5px]' : 'px-3 py-1.5 text-[12px]'}`}
          >
            <X className={compact ? 'w-3 h-3' : 'w-3.5 h-3.5'} /> Annuler
          </button>
        </div>
      )}
    </div>
  );
}
