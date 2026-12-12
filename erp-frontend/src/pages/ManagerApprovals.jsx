import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { UserCheck, Loader2, RefreshCw, ChevronRight, CalendarClock, Inbox, AlertCircle } from 'lucide-react';
import api from '../api/client';

// Espace de validation du supérieur hiérarchique : toutes les demandes en
// attente dont l'utilisateur connecté est le destinataire (managerEmail).
// Le supérieur n'a plus besoin de retrouver l'e-mail : il ouvre la demande
// depuis cette liste. Seul lui peut décider (les copies sont informatives).
const PRIORITY_STYLES = {
  P1: 'bg-red-500/10 text-red-600 border-red-500/25',
  P2: 'bg-amber-500/10 text-amber-600 border-amber-500/25',
  P3: 'bg-sky-500/10 text-sky-600 border-sky-500/25',
  P4: 'bg-emerald-500/10 text-emerald-600 border-emerald-500/25',
};

export default function ManagerApprovals() {
  const navigate = useNavigate();
  const [data, setData] = useState({ count: 0, pending: [] });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  async function load() {
    setLoading(true);
    setError('');
    try {
      const { data: payload } = await api.get('/approvals/pending');
      setData({
        count: Number(payload?.count) || 0,
        pending: Array.isArray(payload?.pending) ? payload.pending : [],
      });
    } catch (err) {
      setError(err.response?.data?.error || 'Impossible de charger les validations.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="p-4 sm:p-6 max-w-5xl mx-auto space-y-6">
      <header className="flex items-start justify-between gap-3 flex-wrap">
        <div className="flex items-start gap-3">
          <span className="w-11 h-11 rounded-2xl flex items-center justify-center bg-emerald-500/10 text-emerald-600 shrink-0">
            <UserCheck className="w-5 h-5" />
          </span>
          <div>
            <h1 className="text-lg sm:text-xl font-extrabold text-on-surface leading-tight">Validations</h1>
            <p className="text-xs sm:text-sm text-on-surface-variant mt-1">
              Demandes en attente de <strong>votre</strong> validation hiérarchique.
            </p>
          </div>
        </div>
        <button type="button" onClick={load} disabled={loading}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-outline-variant text-xs font-semibold text-on-surface-variant hover:bg-surface-container transition-colors disabled:opacity-50">
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /> Actualiser
        </button>
      </header>

      {error && (
        <div className="flex items-center gap-2 rounded-xl border border-red-500/25 bg-red-500/5 text-red-600 px-3.5 py-2.5 text-xs font-semibold">
          <AlertCircle className="w-4 h-4 shrink-0" /> {error}
        </div>
      )}

      {loading ? (
        <div className="flex flex-col items-center justify-center py-16 gap-3 text-on-surface-variant text-sm">
          <Loader2 className="w-6 h-6 animate-spin text-primary" />
          Chargement des demandes…
        </div>
      ) : data.pending.length === 0 ? (
        <div className="flex flex-col items-center justify-center text-center py-16 px-6 rounded-2xl border border-dashed border-outline-variant/60 bg-surface">
          <span className="p-3 rounded-2xl bg-surface-container-high text-on-surface-variant">
            <Inbox className="w-7 h-7" />
          </span>
          <p className="mt-3 text-sm font-bold text-on-surface">Aucune demande en attente</p>
          <p className="mt-1 text-xs text-on-surface-variant max-w-md leading-relaxed">
            Vous ne recevez ici que les demandes où vous êtes désigné comme supérieur hiérarchique.
            Les personnes en copie reçoivent l’e-mail pour information mais ne valident pas.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          <p className="text-[11px] font-bold uppercase tracking-wider text-on-surface-variant">
            {data.count} demande{data.count > 1 ? 's' : ''} en attente
          </p>
          {data.pending.map((item) => {
            const ticket = item.ticket || {};
            return (
              <button
                key={item.token}
                type="button"
                onClick={() => navigate(`/approvals/${item.token}`)}
                className="w-full text-left rounded-2xl border border-outline-variant/40 bg-surface p-4 sm:p-5 shadow-sm hover:border-emerald-500/40 hover:shadow-md transition-all group"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-[10px] font-bold uppercase tracking-wider text-on-surface-variant">
                        Ticket #{ticket.id}
                      </span>
                      {ticket.priority && (
                        <span className={`text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full border ${PRIORITY_STYLES[ticket.priority] || PRIORITY_STYLES.P3}`}>
                          {ticket.priority}
                        </span>
                      )}
                    </div>
                    <p className="text-sm font-bold text-on-surface mt-1 truncate">{ticket.title || `Demande #${ticket.id}`}</p>
                    <div className="flex items-center gap-3 flex-wrap mt-1.5 text-[11px] text-on-surface-variant">
                      <span>Demandeur : <strong className="text-on-surface">{ticket.requesterName || '—'}</strong></span>
                      <span className="inline-flex items-center gap-1">
                        <CalendarClock className="w-3 h-3" />
                        {ticket.createdAt ? new Date(ticket.createdAt).toLocaleString('fr-FR') : '—'}
                      </span>
                      {item.cc?.length > 0 && <span>{item.cc.length} personne{item.cc.length > 1 ? 's' : ''} en copie</span>}
                    </div>
                  </div>
                  <span className="inline-flex items-center gap-1 shrink-0 text-xs font-bold text-emerald-600 group-hover:text-emerald-700">
                    Examiner <ChevronRight className="w-4 h-4 transition-transform group-hover:translate-x-0.5" />
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
