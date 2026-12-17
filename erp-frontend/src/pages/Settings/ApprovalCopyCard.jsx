import { useEffect, useState } from 'react';
import { motion } from 'framer-motion';
import { Mail, Check, Plus, X } from 'lucide-react';
import { toast } from 'sonner';
import api from '../../api/client';
import { inputClass, itemVariants } from './SettingsComponents';

// ── Copies des échanges de validation hiérarchique ──────────────────────────
// Une ou plusieurs adresses de suivi (ex. boîte partagée, responsable) sont
// mises en copie de l'e-mail envoyé au supérieur ET de la notification de
// décision, qui part dans le même fil de conversation. Enregistrées sur
// SystemSettings.approvalCopyEmails (liste, plafond 20 côté serveur).
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function normalizeList(list) {
  const out = [];
  const seen = new Set();
  for (const raw of list || []) {
    const email = String(raw || '').trim().toLowerCase();
    if (!email || seen.has(email)) continue;
    seen.add(email);
    out.push(email);
  }
  return out;
}

// Sépare plusieurs adresses collées d'un coup (virgules, points-virgules, espaces).
function splitEmails(raw) {
  return String(raw || '').split(/[\s,;]+/).map((v) => v.trim()).filter(Boolean);
}

export default function ApprovalCopyCard() {
  const [emails, setEmails] = useState([]);
  const [saved, setSaved] = useState([]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');

  useEffect(() => {
    let active = true;
    api.get('/system-settings')
      .then(({ data }) => {
        if (!active) return;
        // Compatibilité pendant un déploiement progressif : ancien champ scalaire.
        const raw = Array.isArray(data?.approvalCopyEmails) && data.approvalCopyEmails.length > 0
          ? data.approvalCopyEmails
          : (data?.approvalCopyEmail ? [data.approvalCopyEmail] : []);
        const list = normalizeList(raw);
        setEmails(list);
        setSaved(list);
      })
      .catch((err) => {
        if (active) setError(err.response?.data?.error || 'Impossible de lire le réglage.');
      })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  const dirty = JSON.stringify(emails) !== JSON.stringify(saved);

  function addFromInput() {
    setError('');
    setInfo('');
    const parts = splitEmails(input);
    if (parts.length === 0) return;
    const invalid = parts.filter((p) => !EMAIL_RE.test(p));
    if (invalid.length > 0) {
      setError(`Adresse e-mail invalide : ${invalid.join(', ')}`);
      return;
    }
    setEmails((prev) => normalizeList([...prev, ...parts]));
    setInput('');
  }

  function removeEmail(email) {
    setError('');
    setInfo('');
    setEmails((prev) => prev.filter((e) => e !== email));
  }

  async function handleSave(e) {
    e.preventDefault();
    setError('');
    setInfo('');
    const pending = splitEmails(input);
    if (pending.length > 0) {
      const invalid = pending.filter((p) => !EMAIL_RE.test(p));
      if (invalid.length > 0) {
        setError(`Adresse e-mail invalide : ${invalid.join(', ')}`);
        return;
      }
    }
    const toSave = normalizeList([...emails, ...pending]);
    setSaving(true);
    try {
      const { data } = await api.patch('/system-settings/approval-copy', { approvalCopyEmails: toSave });
      const list = normalizeList(Array.isArray(data?.approvalCopyEmails) ? data.approvalCopyEmails : toSave);
      setEmails(list);
      setSaved(list);
      setInput('');
      toast.success(list.length > 0
        ? `${list.length} adresse${list.length > 1 ? 's' : ''} en copie enregistrée${list.length > 1 ? 's' : ''}.`
        : 'Copie désactivée.');
      setInfo(list.length > 0
        ? 'Ces adresses recevront en copie chaque demande de validation et sa décision, dans le même fil de conversation.'
        : 'Aucune adresse en copie : seules les copies choisies par le demandeur sont utilisées.');
    } catch (err) {
      const details = err.response?.data?.errors?.[0]?.msg;
      setError(details || err.response?.data?.error || 'Enregistrement impossible.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <motion.div variants={itemVariants} className="bento-card p-lg space-y-4">
      <div className="flex items-start gap-3 min-w-0">
        <div className="p-2 rounded-xl bg-indigo-500/10 border border-indigo-500/20 text-indigo-500 shrink-0">
          <Mail className="w-5 h-5" />
        </div>
        <div className="min-w-0">
          <h4 className="font-headline-sm text-headline-sm text-on-surface font-bold">
            Copies des mails de validation
          </h4>
          <p className="text-[11px] text-on-surface-variant mt-1 leading-relaxed max-w-2xl">
            Une ou plusieurs adresses mises en <strong className="text-on-surface">copie</strong> de l’e-mail envoyé au
            supérieur hiérarchique et de la notification de décision. Les messages restent dans
            le <strong className="text-on-surface">même fil de conversation</strong> pour faciliter le suivi.
            {saved.length > 0 ? ` ${saved.length} adresse${saved.length > 1 ? 's' : ''} active${saved.length > 1 ? 's' : ''}.` : ''}
          </p>
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-red-500/20 bg-red-500/5 px-3 py-2 text-xs font-semibold text-red-600 dark:text-red-400">
          {error}
        </div>
      )}
      {info && (
        <div className="rounded-xl border border-emerald-500/20 bg-emerald-500/5 px-3 py-2 text-xs font-semibold text-emerald-600 dark:text-emerald-400">
          {info}
        </div>
      )}

      <form onSubmit={handleSave} className="space-y-3">
        <div className="flex flex-col gap-1.5">
          <span className="text-[10px] font-extrabold uppercase tracking-wider text-on-surface-variant">
            Adresses e-mail en copie
          </span>
          <div className="flex flex-col sm:flex-row gap-2">
            <input
              type="text"
              inputMode="email"
              className={`${inputClass} flex-1 min-w-0`}
              value={input}
              onChange={(e) => { setInput(e.target.value); setInfo(''); setError(''); }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ',' || e.key === ';') {
                  e.preventDefault();
                  addFromInput();
                }
              }}
              placeholder="ex. suivi.demandes@prosuma.ci, responsable@prosuma.ci"
              disabled={loading}
              autoComplete="off"
            />
            <button
              type="button"
              onClick={addFromInput}
              disabled={loading || saving || !input.trim()}
              className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl border border-outline-variant/50 bg-surface-container text-xs font-bold text-on-surface hover:bg-surface-container-high transition-colors disabled:opacity-40 shrink-0"
              title="Ajouter ces adresses à la liste (Entrée)"
            >
              <Plus className="w-3.5 h-3.5" />
              Ajouter
            </button>
          </div>

          {emails.length > 0 ? (
            <div className="flex flex-wrap gap-2 pt-1">
              {emails.map((email) => (
                <span
                  key={email}
                  className="inline-flex items-center gap-1.5 pl-3 pr-1.5 py-1 rounded-full border border-outline-variant/50 bg-surface-container-high text-xs font-semibold text-on-surface"
                >
                  {email}
                  <button
                    type="button"
                    onClick={() => removeEmail(email)}
                    disabled={saving || loading}
                    aria-label={`Retirer ${email}`}
                    className="inline-flex items-center justify-center w-5 h-5 rounded-full text-on-surface-variant hover:text-red-500 hover:bg-red-500/10 transition-colors disabled:opacity-40"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </span>
              ))}
            </div>
          ) : (
            <span className="text-[10px] text-on-surface-variant/80 pt-0.5">
              Facultatif. Laissez vide pour n’avoir aucune copie automatique. Séparez plusieurs adresses par une virgule.
            </span>
          )}
          {dirty && (
            <span className="text-[10px] font-semibold text-amber-600 dark:text-amber-400">
              Modifications non enregistrées.
            </span>
          )}
        </div>

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={saving || loading}
            className="btn-gradient px-4 py-2 rounded-xl text-xs font-bold disabled:opacity-50 inline-flex items-center gap-1.5 shrink-0"
          >
            <Check className="w-3.5 h-3.5" />
            {saving ? 'Enregistrement…' : 'Enregistrer'}
          </button>
        </div>
      </form>
    </motion.div>
  );
}
