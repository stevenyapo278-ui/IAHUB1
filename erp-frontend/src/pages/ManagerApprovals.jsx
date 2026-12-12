import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  UserCheck, Loader2, RefreshCw, ChevronRight, CalendarClock, Inbox,
  AlertCircle, Flame, Users, ClipboardCheck,
} from 'lucide-react';
import api from '../api/client';

// Espace de validation du supérieur hiérarchique : toutes les demandes en
// attente dont l'utilisateur connecté est le destinataire (managerEmail).
// Le supérieur n'a plus besoin de retrouver l'e-mail : il ouvre la demande
// depuis cette liste. Seul lui peut décider (les copies sont informatives).
const PRIORITY_META = {
  P1: { badge: 'bg-red-500/10 text-red-600 border-red-500/25', bar: 'bg-red-500', label: 'Critique' },
  P2: { badge: 'bg-amber-500/10 text-amber-600 border-amber-500/25', bar: 'bg-amber-500', label: 'Haute' },
  P3: { badge: 'bg-sky-500/10 text-sky-600 border-sky-500/25', bar: 'bg-sky-500', label: 'Moyenne' },
  P4: { badge: 'bg-emerald-500/10 text-emerald-600 border-emerald-500/25', bar: 'bg-emerald-500', label: 'Basse' },
};

function initials(name) {
  return String(name || '?')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() || '')
    .join('') || '?';
}

function timeAgo(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const minutes = Math.round((Date.now() - date.getTime()) / 60000);
  if (minutes < 1) return "à l'instant";
  if (minutes < 60) return `il y a ${minutes} min`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `il y a ${hours} h`;
  const days = Math.round(hours / 24);
  if (days < 7) return `il y a ${days} j`;
  return date.toLocaleDateString('fr-FR');
}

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

  const highPriority = useMemo(
    () => data.pending.filter((p) => ['P1', 'P2'].includes(p.ticket?.priority)).length,
    [data.pending],
  );

  return (
    <div className="relative min-h-full">
      {/* Halos décoratifs, cohérents avec le reste de la plateforme */}
      <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
        <div className="absolute -top-24 -right-24 w-72 h-72 rounded-full bg-emerald-500/5 blur-3xl" />
        <div className="absolute top-40 -left-24 w-72 h-72 rounded-full bg-primary/5 blur-3xl" />
      </div>

      <div className="relative p-4 sm:p-6 lg:p-8 max-w-5xl mx-auto space-y-6">
        {/* En-tête */}
        <header className="relative overflow-hidden rounded-3xl border border-outline-variant/40 bg-surface p-5 sm:p-7 shadow-sm">
          <span className="pointer-events-none absolute -top-16 -right-10 w-52 h-52 rounded-full bg-gradient-to-br from-emerald-500/10 to-transparent" />
          <div className="relative flex flex-col sm:flex-row sm:items-center gap-4 sm:gap-5">
            <span className="w-14 h-14 rounded-2xl flex items-center justify-center bg-emerald-500/10 text-emerald-600 shrink-0 shadow-inner">
              <UserCheck className="w-7 h-7" />
            </span>
            <div className="min-w-0 flex-1">
              <h1 className="text-xl sm:text-2xl font-extrabold tracking-tight text-on-surface">Validations</h1>
              <p className="text-xs sm:text-sm text-on-surface-variant mt-1 leading-relaxed">
                Demandes en attente de <strong className="text-on-surface">votre</strong> validation hiérarchique.
              </p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/10 text-emerald-700 border border-emerald-500/20 px-3 py-1.5 text-xs font-bold">
                <ClipboardCheck className="w-3.5 h-3.5" />
                {data.count} en attente
              </span>
              <button type="button" onClick={load} disabled={loading}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-outline-variant bg-surface text-xs font-semibold text-on-surface-variant hover:bg-surface-container transition-colors disabled:opacity-50">
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /> Actualiser
              </button>
            </div>
          </div>
        </header>

        {error && (
          <div className="flex items-center gap-2 rounded-xl border border-red-500/25 bg-red-500/5 text-red-600 px-3.5 py-2.5 text-xs font-semibold">
            <AlertCircle className="w-4 h-4 shrink-0" /> {error}
          </div>
        )}

        {loading ? (
          <div className="flex flex-col items-center justify-center py-20 gap-3 text-on-surface-variant text-sm rounded-3xl border border-outline-variant/30 bg-surface/60">
            <Loader2 className="w-7 h-7 animate-spin text-emerald-500" />
            Chargement des demandes…
          </div>
        ) : data.pending.length === 0 ? (
          <div className="flex flex-col items-center justify-center text-center py-16 px-6 rounded-3xl border border-dashed border-outline-variant/60 bg-surface">
            <span className="p-4 rounded-2xl bg-surface-container-high text-on-surface-variant">
              <Inbox className="w-8 h-8" />
            </span>
            <p className="mt-4 text-sm font-bold text-on-surface">Aucune demande en attente</p>
            <p className="mt-1.5 text-xs text-on-surface-variant max-w-md leading-relaxed">
              Vous ne recevez ici que les demandes où vous êtes désigné comme supérieur hiérarchique.
              Les personnes en copie reçoivent l’e-mail pour information mais ne valident pas.
            </p>
          </div>
        ) : (
          <>
            {/* Indicateurs rapides */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="rounded-2xl border border-outline-variant/40 bg-surface px-4 py-3 flex items-center gap-3">
                <span className="p-2 rounded-xl bg-emerald-500/10 text-emerald-600"><ClipboardCheck className="w-4 h-4" /></span>
                <div>
                  <p className="text-lg font-extrabold text-on-surface leading-none">{data.count}</p>
                  <p className="text-[11px] text-on-surface-variant mt-1">Demande{data.count > 1 ? 's' : ''} à valider</p>
                </div>
              </div>
              <div className="rounded-2xl border border-outline-variant/40 bg-surface px-4 py-3 flex items-center gap-3">
                <span className="p-2 rounded-xl bg-amber-500/10 text-amber-600"><Flame className="w-4 h-4" /></span>
                <div>
                  <p className="text-lg font-extrabold text-on-surface leading-none">{highPriority}</p>
                  <p className="text-[11px] text-on-surface-variant mt-1">Priorité haute ou critique</p>
                </div>
              </div>
              <div className="rounded-2xl border border-outline-variant/40 bg-surface px-4 py-3 flex items-center gap-3">
                <span className="p-2 rounded-xl bg-primary/10 text-primary"><Users className="w-4 h-4" /></span>
                <div>
                  <p className="text-lg font-extrabold text-on-surface leading-none">
                    {data.pending.reduce((n, p) => n + (p.cc?.length || 0), 0)}
                  </p>
                  <p className="text-[11px] text-on-surface-variant mt-1">Personne(s) en copie</p>
                </div>
              </div>
            </div>

            <div className="space-y-3">
              <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-on-surface-variant">
                Demandes en attente
              </p>

              {data.pending.map((item) => {
                const ticket = item.ticket || {};
                const prio = PRIORITY_META[ticket.priority] || PRIORITY_META.P3;
                const requester = ticket.requesterName || 'Demandeur inconnu';
                return (
                  <article
                    key={item.token}
                    className="group relative overflow-hidden rounded-2xl border border-outline-variant/40 bg-surface shadow-sm hover:border-emerald-500/40 hover:shadow-md transition-all"
                  >
                    <span className={`absolute inset-y-0 left-0 w-1 ${prio.bar}`} />
                    <div className="flex flex-col sm:flex-row sm:items-center gap-4 p-4 sm:p-5 pl-5 sm:pl-6">
                      <span className="w-11 h-11 rounded-full bg-gradient-to-br from-emerald-500/15 to-primary/10 text-emerald-700 flex items-center justify-center text-sm font-extrabold shrink-0 border border-emerald-500/15">
                        {initials(requester)}
                      </span>

                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-[10px] font-bold uppercase tracking-wider text-on-surface-variant">
                            Ticket #{ticket.id}
                          </span>
                          {ticket.priority && (
                            <span
                              title={`Priorité ${prio.label}`}
                              className={`text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full border ${prio.badge}`}
                            >
                              {ticket.priority} · {prio.label}
                            </span>
                          )}
                        </div>
                        <h2 className="text-sm sm:text-[15px] font-extrabold text-on-surface mt-1 leading-snug break-words">
                          {ticket.title || `Demande #${ticket.id}`}
                        </h2>
                        <div className="flex items-center gap-3 flex-wrap mt-2 text-[11px] text-on-surface-variant">
                          <span className="inline-flex items-center gap-1.5">
                            <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                            {requester}
                          </span>
                          <span className="inline-flex items-center gap-1" title={ticket.createdAt ? new Date(ticket.createdAt).toLocaleString('fr-FR') : ''}>
                            <CalendarClock className="w-3 h-3" />
                            {timeAgo(ticket.createdAt) || new Date(ticket.createdAt).toLocaleDateString('fr-FR')}
                          </span>
                          {item.cc?.length > 0 && (
                            <span className="inline-flex items-center gap-1">
                              <Users className="w-3 h-3" />
                              {item.cc.length} en copie
                            </span>
                          )}
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => navigate(`/approvals/${item.token}`)}
                        className="self-stretch sm:self-auto inline-flex items-center justify-center gap-1.5 shrink-0 px-4 py-2.5 rounded-xl bg-emerald-600 text-white text-xs font-bold shadow-sm shadow-emerald-600/20 hover:bg-emerald-700 transition-colors"
                      >
                        Examiner
                        <ChevronRight className="w-4 h-4 transition-transform group-hover:translate-x-0.5" />
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
