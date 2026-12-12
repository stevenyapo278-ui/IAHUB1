import { useEffect, useMemo, useState } from 'react';
import { useParams, Link } from 'react-router-dom';
import {
  UserCheck, CheckCircle2, XCircle, AlertCircle, Send, Loader2, ChevronLeft,
  CalendarClock, Users, MessageSquare, Clock3, Inbox, ShieldCheck,
} from 'lucide-react';
import api from '../api/client';
import { useAuth } from '../context/AuthContext';

// Décision de la validation hiérarchique : récapitulatif du ticket + réponse
// Approuver / Refuser (motif obligatoire au refus). Le supérieur doit être
// connecté avec l'adresse destinataire — le token seul ne suffit plus. Le client
// `api` gère l'expiration de session (refresh silencieux, redirection /login).
const STATUS_META = {
  APPROVED: { label: 'Approuvée', badge: 'bg-emerald-500/10 text-emerald-700 border-emerald-500/25', icon: CheckCircle2 },
  REJECTED: { label: 'Refusée', badge: 'bg-red-500/10 text-red-600 border-red-500/25', icon: XCircle },
  PENDING: { label: 'En attente de décision', badge: 'bg-amber-500/10 text-amber-700 border-amber-500/25', icon: Clock3 },
  NOT_REQUIRED: { label: 'Non requise', badge: 'bg-surface-container-high text-on-surface-variant border-outline-variant/40', icon: ShieldCheck },
  SUPERSEDED: { label: 'Remplacée', badge: 'bg-surface-container-high text-on-surface-variant border-outline-variant/40', icon: Inbox },
};

const PRIORITY_BADGE = {
  P1: 'bg-red-500/10 text-red-600 border-red-500/25',
  P2: 'bg-amber-500/10 text-amber-600 border-amber-500/25',
  P3: 'bg-sky-500/10 text-sky-600 border-sky-500/25',
  P4: 'bg-emerald-500/10 text-emerald-600 border-emerald-500/25',
};

// Le contenu d'une demande de formulaire est du texte structuré :
// « ━━━ SECTION ━━━ » puis des lignes « LIBELLÉ : valeur ». On le transforme en
// sections lisibles. Aucun HTML n'est interprété : React échappe chaque valeur.
function parseRequestContent(raw) {
  const lines = String(raw || '').split(/\r?\n/);
  const sections = [];
  let current = { title: null, entries: [] };
  const push = () => {
    if (current.title || current.entries.length) sections.push(current);
    current = { title: null, entries: [] };
  };
  for (const line of lines) {
    const text = line.trim();
    if (!text) continue;
    const heading = text.match(/^━+\s*(.+?)\s*━+$/);
    if (heading) { push(); current.title = heading[1]; continue; }
    const pair = text.match(/^([^:]{2,90})\s*:\s*(.+)$/);
    if (pair) current.entries.push({ label: pair[1].trim(), value: pair[2].trim() });
    else current.entries.push({ label: null, value: text });
  }
  push();
  return sections;
}

function formatDate(iso) {
  if (!iso) return '—';
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString('fr-FR');
}

// Page /approvals/:token — protégée par ProtectedRoute (session obligatoire).
export default function ApprovalDecision() {
  const { token } = useParams();
  const { logout } = useAuth();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [forbidden, setForbidden] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [done, setDone] = useState(null); // 'approved' | 'rejected'
  const [comment, setComment] = useState('');

  useEffect(() => {
    api.get(`/approvals/${token}`)
      .then(({ data: payload }) => setData(payload))
      .catch((err) => {
        if (err.response?.status === 403) setForbidden(true);
        setError(err.response?.data?.error || 'Lien invalide ou expiré.');
      })
      .finally(() => setLoading(false));
  }, [token]);

  const ticket = data?.ticket;
  const sections = useMemo(() => parseRequestContent(ticket?.content), [ticket?.content]);
  const alreadyDecided = data && data.status !== 'PENDING';
  const statusMeta = STATUS_META[data?.status] || STATUS_META.PENDING;

  async function switchAccount() {
    try { await logout(); } catch { /* purge locale déjà faite par le client */ }
    window.location.href = `/login?redirect=${encodeURIComponent(`/approvals/${token}`)}`;
  }

  async function decide(decision) {
    if (decision === 'REJECTED' && !comment.trim()) {
      setError('Une raison de refus est obligatoire.');
      return;
    }
    setSubmitting(true);
    setError('');
    try {
      await api.post(`/approvals/${token}/${decision === 'APPROVED' ? 'approve' : 'reject'}`, { comment: comment.trim() });
      setDone(decision === 'APPROVED' ? 'approved' : 'rejected');
    } catch (err) {
      const payload = err.response?.data;
      if (err.response?.status === 409 && payload?.status) {
        // Lien déjà utilisé : basculer sur l'état réel de la décision.
        setData((d) => (d ? { ...d, status: payload.status, decidedAt: payload.decidedAt, decisionComment: payload.decisionComment } : d));
        setError('');
      } else {
        if (payload?.error && err.response?.status === 403) setForbidden(true);
        setError(payload?.error || 'Erreur lors de la décision.');
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="relative min-h-screen bg-surface overflow-hidden">
      {/* Halos décoratifs */}
      <div className="pointer-events-none absolute inset-0" aria-hidden="true">
        <div className="absolute -top-32 -right-24 w-96 h-96 rounded-full bg-emerald-500/5 blur-3xl" />
        <div className="absolute top-1/3 -left-32 w-96 h-96 rounded-full bg-primary/5 blur-3xl" />
      </div>

      <div className="relative max-w-6xl mx-auto px-4 sm:px-6 py-6 sm:py-10">
        {/* Barre supérieure */}
        <header className="flex items-center justify-between gap-3 flex-wrap mb-6">
          <Link to="/validations"
            className="inline-flex items-center gap-1.5 text-xs font-bold text-on-surface-variant hover:text-emerald-600 transition-colors">
            <ChevronLeft className="w-4 h-4" /> Mes validations
          </Link>
          {data?.connectedAs && (
            <span className="inline-flex items-center gap-1.5 text-[11px] text-on-surface-variant">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
              Connecté en tant que <strong className="text-on-surface">{data.connectedAs}</strong>
            </span>
          )}
        </header>

        {loading ? (
          <div className="flex flex-col items-center justify-center py-24 gap-3 text-on-surface-variant text-sm">
            <Loader2 className="w-7 h-7 animate-spin text-emerald-500" />
            Chargement de la demande…
          </div>
        ) : !ticket ? (
          <div className="max-w-xl mx-auto rounded-3xl border border-red-500/20 bg-red-500/5 text-red-600 p-6 text-sm font-semibold space-y-3">
            <span className="flex items-center gap-2"><AlertCircle className="w-4 h-4 shrink-0" /> {error || 'Lien de validation introuvable.'}</span>
            {forbidden && (
              <button onClick={switchAccount}
                className="text-xs font-bold underline underline-offset-2 hover:text-red-700">
                Changer de compte
              </button>
            )}
          </div>
        ) : (
          <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_360px] items-start">
            {/* ── Récapitulatif de la demande ── */}
            <main className="min-w-0 rounded-3xl border border-outline-variant/40 bg-surface shadow-sm overflow-hidden">
              <div className="p-5 sm:p-7 border-b border-outline-variant/30 bg-gradient-to-br from-emerald-500/[0.04] to-transparent">
                <div className="flex items-start gap-3.5">
                  <span className="w-12 h-12 rounded-2xl flex items-center justify-center bg-emerald-500/10 text-emerald-600 shrink-0">
                    <UserCheck className="w-6 h-6" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-emerald-700">
                      Validation hiérarchique · Ticket #{ticket.id}
                    </p>
                    <h1 className="text-lg sm:text-xl font-extrabold text-on-surface leading-snug mt-1 break-words">
                      {ticket.title}
                    </h1>
                    <div className="flex items-center gap-2 flex-wrap mt-2.5">
                      {ticket.priority && (
                        <span className={`text-[10px] font-bold uppercase tracking-wider px-2.5 py-1 rounded-full border ${PRIORITY_BADGE[ticket.priority] || PRIORITY_BADGE.P3}`}>
                          Priorité {ticket.priority}
                        </span>
                      )}
                      <span className={`inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider px-2.5 py-1 rounded-full border ${statusMeta.badge}`}>
                        <statusMeta.icon className="w-3 h-3" />
                        {statusMeta.label}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mt-5">
                  <div className="rounded-2xl border border-outline-variant/40 bg-surface px-4 py-3">
                    <p className="text-[10px] font-bold uppercase tracking-wider text-on-surface-variant">Demandeur</p>
                    <p className="text-sm font-semibold text-on-surface mt-1 truncate">{ticket.requesterName || '—'}</p>
                  </div>
                  <div className="rounded-2xl border border-outline-variant/40 bg-surface px-4 py-3">
                    <p className="text-[10px] font-bold uppercase tracking-wider text-on-surface-variant">Soumis le</p>
                    <p className="text-sm font-semibold text-on-surface mt-1 inline-flex items-center gap-1.5">
                      <CalendarClock className="w-3.5 h-3.5 text-on-surface-variant" />
                      {formatDate(ticket.createdAt)}
                    </p>
                  </div>
                </div>

                {data.cc?.length > 0 && (
                  <p className="mt-3 inline-flex items-center gap-1.5 text-[11px] text-on-surface-variant">
                    <Users className="w-3.5 h-3.5" />
                    En copie : <strong className="text-on-surface font-semibold">{data.cc.join(', ')}</strong>
                  </p>
                )}
              </div>

              <div className="p-5 sm:p-7 space-y-5">
                <h2 className="text-[11px] font-bold uppercase tracking-[0.14em] text-on-surface-variant">
                  Détail de la demande
                </h2>

                {sections.length === 0 ? (
                  <p className="text-sm text-on-surface-variant italic">Aucun détail fourni.</p>
                ) : (
                  sections.map((section, i) => (
                    <section key={i} className="rounded-2xl border border-outline-variant/40 bg-surface-container-lowest overflow-hidden">
                      {section.title && (
                        <h3 className="px-4 py-2.5 bg-surface-container-low border-b border-outline-variant/30 text-[11px] font-extrabold uppercase tracking-wider text-primary">
                          {section.title}
                        </h3>
                      )}
                      <dl className="divide-y divide-outline-variant/25 px-4">
                        {section.entries.map((entry, j) => (
                          entry.label ? (
                            <div key={j} className="grid grid-cols-1 sm:grid-cols-[minmax(0,220px)_1fr] gap-1 sm:gap-4 py-2.5">
                              <dt className="text-[11px] font-bold uppercase tracking-wider text-on-surface-variant break-words">
                                {entry.label}
                              </dt>
                              <dd className="text-sm text-on-surface break-words whitespace-pre-wrap">{entry.value}</dd>
                            </div>
                          ) : (
                            <p key={j} className="py-2.5 text-sm text-on-surface break-words whitespace-pre-wrap">{entry.value}</p>
                          )
                        ))}
                      </dl>
                    </section>
                  ))
                )}
              </div>
            </main>

            {/* ── Panneau de décision ── */}
            <aside className="lg:sticky lg:top-6 rounded-3xl border border-outline-variant/40 bg-surface shadow-sm overflow-hidden">
              <div className="px-5 py-4 border-b border-outline-variant/30 bg-surface-container-lowest">
                <h2 className="text-xs font-extrabold uppercase tracking-wider text-on-surface inline-flex items-center gap-2">
                  <MessageSquare className="w-4 h-4 text-emerald-600" />
                  Votre décision
                </h2>
                <p className="text-[11px] text-on-surface-variant mt-1 leading-relaxed">
                  Seul le supérieur destinataire peut trancher. Les personnes en copie sont informées.
                </p>
              </div>

              <div className="p-5 space-y-4">
                {(alreadyDecided || done) && (
                  <div className={`rounded-2xl border p-4 text-sm font-semibold space-y-1.5
                    ${(done === 'approved' || data?.status === 'APPROVED') ? 'border-emerald-500/25 bg-emerald-500/5 text-emerald-700' : 'border-red-500/25 bg-red-500/5 text-red-600'}`}>
                    <p className="flex items-center gap-2">
                      {(done === 'approved' || data?.status === 'APPROVED')
                        ? <CheckCircle2 className="w-4 h-4 shrink-0" />
                        : <XCircle className="w-4 h-4 shrink-0" />}
                      {done === 'approved' ? 'Demande approuvée.' : done === 'rejected' ? 'Demande refusée.' : `Demande ${statusMeta.label.toLowerCase()}.`}
                    </p>
                    {data?.decidedAt && (
                      <p className="text-[11px] font-medium opacity-80">Le {formatDate(data.decidedAt)}</p>
                    )}
                    {data?.decisionComment && (
                      <p className="text-[11px] font-medium opacity-90 italic">« {data.decisionComment} »</p>
                    )}
                    {done === 'approved' && <p className="text-[11px] font-medium opacity-80">Le traitement peut démarrer.</p>}
                    {done === 'rejected' && <p className="text-[11px] font-medium opacity-80">Le demandeur a été informé du motif.</p>}
                  </div>
                )}

                {!alreadyDecided && !done && (
                  <>
                    <label className="flex flex-col gap-1.5">
                      <span className="text-[11px] font-bold uppercase tracking-wider text-on-surface-variant">
                        Commentaire <span className="normal-case font-medium">(obligatoire en cas de refus)</span>
                      </span>
                      <textarea value={comment} onChange={(e) => setComment(e.target.value)} rows={4}
                        placeholder="Ex. : accordé sous réserve du budget…"
                        className="w-full bg-surface border border-outline-variant/60 rounded-xl px-3.5 py-2.5 text-sm text-on-surface focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500 transition-all resize-none" />
                    </label>

                    {error && (
                      <div className="flex items-center gap-2 rounded-xl border border-red-500/25 bg-red-500/5 text-red-600 px-3.5 py-2.5 text-xs font-semibold">
                        <AlertCircle className="w-4 h-4 shrink-0" /> {error}
                      </div>
                    )}

                    <div className="flex flex-col gap-2 pt-1">
                      <button onClick={() => decide('APPROVED')} disabled={submitting}
                        className="w-full inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-emerald-600 text-white text-sm font-bold shadow-md shadow-emerald-600/20 hover:bg-emerald-700 transition-colors disabled:opacity-50">
                        {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
                        Approuver la demande
                      </button>
                      <button onClick={() => decide('REJECTED')} disabled={submitting}
                        className="w-full inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl border border-red-500/30 text-red-600 text-sm font-bold hover:bg-red-500/10 transition-colors disabled:opacity-50">
                        <XCircle className="w-4 h-4" />
                        Refuser
                      </button>
                    </div>
                  </>
                )}

                {forbidden && !alreadyDecided && !done && (
                  <button onClick={switchAccount}
                    className="w-full text-xs font-bold text-primary underline underline-offset-2 hover:text-primary/80">
                    Changer de compte
                  </button>
                )}

                <Link to="/validations"
                  className="block text-center text-[11px] font-semibold text-on-surface-variant hover:text-emerald-600 transition-colors pt-1">
                  Retour à mes validations
                </Link>
              </div>
            </aside>
          </div>
        )}
      </div>
    </div>
  );
}
