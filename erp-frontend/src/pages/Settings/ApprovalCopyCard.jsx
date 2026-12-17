import { useEffect, useState } from 'react';
import { motion } from 'framer-motion';
import { Mail, Check } from 'lucide-react';
import { toast } from 'sonner';
import api from '../../api/client';
import { inputClass, itemVariants } from './SettingsComponents';

// ── Copie des échanges de validation hiérarchique ──────────────────────────
// Une adresse de suivi (ex. boîte partagée) est mise en copie de l'e-mail envoyé
// au supérieur ET de la notification de décision, qui part dans le même fil de
// conversation. Enregistrée sur SystemSettings.approvalCopyEmail.
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export default function ApprovalCopyCard() {
  const [value, setValue] = useState('');
  const [saved, setSaved] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');

  useEffect(() => {
    let active = true;
    api.get('/system-settings')
      .then(({ data }) => {
        if (!active) return;
        const email = data?.approvalCopyEmail || '';
        setValue(email);
        setSaved(email);
      })
      .catch((err) => {
        if (active) setError(err.response?.data?.error || 'Impossible de lire le réglage.');
      })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  async function handleSave(e) {
    e.preventDefault();
    setError('');
    setInfo('');
    const trimmed = value.trim();
    if (trimmed && !EMAIL_RE.test(trimmed)) {
      setError('Adresse e-mail invalide.');
      return;
    }
    setSaving(true);
    try {
      const { data } = await api.patch('/system-settings/approval-copy', { approvalCopyEmail: trimmed || null });
      const email = data?.approvalCopyEmail || '';
      setValue(email);
      setSaved(email);
      toast.success(email ? 'Adresse en copie enregistrée.' : 'Copie désactivée.');
      setInfo(email
        ? 'Cette adresse recevra en copie chaque demande de validation et sa décision, dans le même fil de conversation.'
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
            Copie des mails de validation
          </h4>
          <p className="text-[11px] text-on-surface-variant mt-1 leading-relaxed max-w-2xl">
            Adresse mise en <strong className="text-on-surface">copie</strong> de l’e-mail envoyé au supérieur
            hiérarchique et de la notification de décision. Les deux messages restent dans
            le <strong className="text-on-surface">même fil de conversation</strong> pour faciliter le suivi.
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

      <form onSubmit={handleSave} className="flex flex-col sm:flex-row sm:items-end gap-3">
        <label className="flex flex-col gap-1 flex-1 min-w-0">
          <span className="text-[10px] font-extrabold uppercase tracking-wider text-on-surface-variant">
            Adresse e-mail en copie
          </span>
          <input
            type="email"
            className={inputClass}
            value={value}
            onChange={(e) => { setValue(e.target.value); setInfo(''); setError(''); }}
            placeholder="ex. suivi.demandes@prosuma.ci"
            disabled={loading}
            autoComplete="off"
          />
          <span className="text-[10px] text-on-surface-variant/80">
            {saved
              ? `Adresse active : ${saved} — videz le champ pour la retirer.`
              : 'Facultatif. Laissez vide pour n’avoir aucune copie automatique.'}
          </span>
        </label>
        <button
          type="submit"
          disabled={saving || loading}
          className="btn-gradient px-4 py-2 rounded-xl text-xs font-bold disabled:opacity-50 inline-flex items-center gap-1.5 shrink-0"
        >
          <Check className="w-3.5 h-3.5" />
          {saving ? 'Enregistrement…' : 'Enregistrer'}
        </button>
      </form>
    </motion.div>
  );
}
