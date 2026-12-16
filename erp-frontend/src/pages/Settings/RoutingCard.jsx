import { useEffect, useMemo, useState } from 'react';
import { motion } from 'framer-motion';
import api from '../../api/client';
import { inputClass, itemVariants } from './SettingsComponents';

// ── Itinéraires routiers réels (vue Sorties) ────────────────────────────────
// OSRM : routes réelles sans clé, sans trafic en direct.
// TomTom : routes réelles avec le trafic estimé à l'heure de départ, clé requise.
// La clé est appelée côté serveur : elle n'est jamais renvoyée au navigateur.
export default function RoutingCard({ onSaved }) {
  const [providers, setProviders] = useState([]);
  const [resolved, setResolved] = useState(null);
  const [form, setForm] = useState({ provider: 'osrm', apiKey: '', baseUrl: '' });
  const [hasKey, setHasKey] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [showKey, setShowKey] = useState(false);
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');

  function applyConfig(data) {
    setProviders(data.providers || []);
    setResolved(data);
    setHasKey(Boolean(data.settings?.hasKey));
    setForm({
      provider: data.settings?.provider || 'osrm',
      apiKey: '',
      baseUrl: data.settings?.baseUrl || '',
    });
  }

  useEffect(() => {
    let active = true;
    api.get('/system-settings/routing')
      .then(({ data }) => { if (active) applyConfig(data); })
      .catch((err) => {
        if (active) setError(err.response?.data?.error || 'Impossible de lire la configuration des itinéraires.');
      })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  const current = useMemo(
    () => providers.find((provider) => provider.id === form.provider) || null,
    [providers, form.provider]
  );

  function update(field, value) {
    setForm((prev) => ({ ...prev, [field]: value }));
    setInfo('');
    setError('');
  }

  async function handleSave(e) {
    e.preventDefault();
    setError('');
    setInfo('');
    if (current?.requiresKey && !hasKey && !form.apiKey.trim()) {
      setError('Ce fournisseur exige une clé API.');
      return;
    }
    setSaving(true);
    try {
      const payload = {
        provider: form.provider,
        baseUrl: form.provider === 'osrm' ? (form.baseUrl.trim() || null) : null,
      };
      // Clé vide = ne pas modifier la clé enregistrée.
      if (form.apiKey.trim()) payload.apiKey = form.apiKey.trim();
      if (form.provider === 'osrm') payload.apiKey = null;

      const { data } = await api.patch('/system-settings/routing', payload);
      applyConfig(data);
      setInfo(
        data.keyMissing
          ? 'Enregistré, mais la clé manque : les itinéraires réels sans trafic (OSRM) sont utilisés en attendant.'
          : 'Fournisseur d’itinéraires enregistré : les prochaines sorties l’utilisent.'
      );
      onSaved?.(data);
    } catch (err) {
      setError(err.response?.data?.error || 'Enregistrement impossible.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <motion.div variants={itemVariants} className="bento-card p-lg space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3 min-w-0">
          <div className="p-2 rounded-xl bg-sky-500/10 border border-sky-500/20 text-sky-500 shrink-0">
            <span className="material-symbols-outlined text-[20px]">route</span>
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h4 className="font-headline-sm text-headline-sm text-on-surface font-bold">Itinéraires — Sorties</h4>
              <span className="text-[9px] font-bold uppercase px-1.5 py-0.5 rounded-full border bg-surface-container-high text-on-surface-variant border-outline-variant/40">
                {loading ? '…' : resolved?.label || 'OSRM'}
              </span>
            </div>
            <p className="text-[11px] text-on-surface-variant mt-1 leading-relaxed max-w-2xl">
              Les sorties calculent de <strong className="text-on-surface">vraies routes</strong> (distance, durée et tracé sur les rues) au lieu d’une ligne droite.
              OSRM fonctionne sans clé ; TomTom ajoute le <strong className="text-on-surface">trafic estimé à l’heure de départ</strong> et demande une clé API.
              En cas d’échec du service, l’estimation à vol d’oiseau est utilisée en secours.
            </p>
          </div>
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
      {!error && !info && resolved?.issues?.length > 0 && (
        <div className="rounded-xl border border-amber-500/25 bg-amber-500/5 px-3 py-2 text-xs font-semibold text-amber-600 dark:text-amber-400">
          {resolved.issues.join(' ')}
        </div>
      )}

      <form onSubmit={handleSave} className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <label className="flex flex-col gap-1">
          <span className="text-[10px] font-extrabold uppercase tracking-wider text-on-surface-variant">Fournisseur d’itinéraires</span>
          <select
            className={inputClass}
            value={form.provider}
            onChange={(e) => update('provider', e.target.value)}
          >
            {providers.map((provider) => (
              <option key={provider.id} value={provider.id}>{provider.label}</option>
            ))}
          </select>
          <span className="text-[10px] text-on-surface-variant/80">
            {current?.description || 'Fonctionne sans clé API.'}
          </span>
        </label>

        {form.provider === 'tomtom' ? (
          <label className="flex flex-col gap-1">
            <span className="text-[10px] font-extrabold uppercase tracking-wider text-on-surface-variant">
              Clé API TomTom {hasKey ? '(enregistrée — laisser vide pour la garder)' : '*'}
            </span>
            <div className="relative flex items-center">
              <input
                className={`${inputClass} w-full pr-10`}
                type={showKey ? 'text' : 'password'}
                value={form.apiKey}
                onChange={(e) => update('apiKey', e.target.value)}
                placeholder={hasKey ? 'clé enregistrée' : 'clé du portail développeur TomTom'}
                autoComplete="off"
              />
              <button
                type="button"
                onClick={() => setShowKey((value) => !value)}
                className="absolute right-3 text-on-surface-variant/80 hover:text-on-surface"
                aria-label={showKey ? 'Masquer la clé' : 'Afficher la clé'}
              >
                <span className="material-symbols-outlined text-[18px]">{showKey ? 'visibility_off' : 'visibility'}</span>
              </button>
            </div>
            <span className="text-[10px] text-on-surface-variant/80">
              La clé reste sur le serveur, elle n’est jamais envoyée au navigateur.
            </span>
          </label>
        ) : (
          <label className="flex flex-col gap-1">
            <span className="text-[10px] font-extrabold uppercase tracking-wider text-on-surface-variant">Serveur OSRM (facultatif)</span>
            <input
              className={inputClass}
              value={form.baseUrl}
              onChange={(e) => update('baseUrl', e.target.value)}
              placeholder="Vide = serveur public OSRM"
            />
            <span className="text-[10px] text-on-surface-variant/80">
              Pour un serveur OSRM interne : URL de base, ex. https://osrm.monentreprise.ci
            </span>
          </label>
        )}

        <div className="md:col-span-2 flex flex-wrap items-center justify-between gap-3 pt-1">
          <div className="text-[10px] text-on-surface-variant/80">
            Actif actuellement : {resolved?.label || 'OSRM'}.
          </div>
          <button
            type="submit"
            disabled={saving || loading}
            className="btn-gradient px-4 py-2 rounded-xl text-xs font-bold disabled:opacity-50"
          >
            {saving ? 'Enregistrement…' : 'Enregistrer'}
          </button>
        </div>
      </form>

      <details className="rounded-xl border border-outline-variant/40 bg-surface-container-lowest px-3 py-2">
        <summary className="text-[11px] font-bold text-on-surface-variant cursor-pointer select-none">
          Où trouver une clé TomTom
        </summary>
        <div className="text-[11px] text-on-surface-variant mt-2 leading-relaxed space-y-1.5">
          <p>
            <strong className="text-on-surface">OSRM</strong> — aucune clé : routes réelles et tracé sur les rues, sans trafic en direct.
          </p>
          <p>
            <strong className="text-on-surface">TomTom</strong> — compte développeur sur developer.tomtom.com : la clé se copie dans le tableau de bord.
            Le quota gratuit couvre les petites équipes ; au-delà, la facturation dépend du volume de calculs d’itinéraires.
          </p>
        </div>
      </details>
    </motion.div>
  );
}
