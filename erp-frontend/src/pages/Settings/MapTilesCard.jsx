import { useEffect, useMemo, useState } from 'react';
import { motion } from 'framer-motion';
import api from '../../api/client';
import { inputClass, itemVariants } from './SettingsComponents';
import { invalidateMapTiles } from '../../hooks/useMapTiles';

// ── Fond de carte des vues Sorties / Lieux ─────────────────────────────────
// Aucune clé n'est nécessaire pour CARTO (défaut) ni pour OpenStreetMap : ce
// sont des services de tuiles libres. Les fournisseurs commerciaux (MapTiler,
// Stadia, Thunderforest…) demandent une clé, saisie ici et injectée dans l'URL
// à la place du marqueur {key}. Tout fournisseur peut aussi être branché en
// « personnalisé » avec ses propres modèles d'URL.
//
// La clé de tuilage est publique par nature (elle part dans le navigateur pour
// dessiner la carte) : elle n'est donc pas chiffrée, contrairement aux clés
// d'API appelées côté serveur.

const EMPTY_FORM = { provider: 'carto', url: '', urlDark: '', apiKey: '', attribution: '' };

// Vignette représentative : Abidjan, zoom 12 (calcul slippy-map standard).
function buildSampleUrl(template, key) {
  if (!template) return null;
  const z = 12;
  const lat = 5.348;
  const lon = -4.018;
  const n = 2 ** z;
  const x = Math.floor(((lon + 180) / 360) * n);
  const rad = (lat * Math.PI) / 180;
  const y = Math.floor(((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * n);
  return template
    .replace(/\{key\}/g, encodeURIComponent(key || ''))
    .replace(/\{s\}/g, 'a')
    .replace(/\{r\}/g, '')
    .replace(/\{z\}/g, z)
    .replace(/\{x\}/g, x)
    .replace(/\{y\}/g, y);
}

export default function MapTilesCard({ onSaved }) {
  const [providers, setProviders] = useState([]);
  const [form, setForm] = useState(EMPTY_FORM);
  const [resolved, setResolved] = useState(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [showKey, setShowKey] = useState(false);
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');

  useEffect(() => {
    let active = true;
    api.get('/system-settings/map-tiles')
      .then(({ data }) => {
        if (!active) return;
        setProviders(data.providers || []);
        setResolved(data);
        setForm({
          provider: data.settings?.provider || 'carto',
          url: data.settings?.url || '',
          urlDark: data.settings?.urlDark || '',
          apiKey: data.settings?.apiKey || '',
          attribution: data.settings?.attribution || '',
        });
      })
      .catch((err) => {
        if (active) setError(err.response?.data?.error || 'Impossible de lire la configuration du fond de carte.');
      })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  const current = useMemo(
    () => providers.find((provider) => provider.id === form.provider) || null,
    [providers, form.provider]
  );

  // Modèle réellement utilisé pour l'aperçu : fournisseur personnalisé = champs
  // saisis, sinon modèle du fournisseur sélectionné.
  const previewTemplates = useMemo(() => {
    if (form.provider === 'custom') {
      return { light: form.url.trim(), dark: (form.urlDark.trim() || form.url.trim()) };
    }
    return { light: current?.light || '', dark: current?.dark || current?.light || '' };
  }, [form.provider, form.url, form.urlDark, current]);

  function update(field, value) {
    setForm((prev) => ({ ...prev, [field]: value }));
    setInfo('');
    setError('');
  }

  async function handleSave(e) {
    e.preventDefault();
    setError('');
    setInfo('');
    setSaving(true);
    try {
      const { data } = await api.patch('/system-settings/map-tiles', {
        provider: form.provider,
        url: form.provider === 'custom' ? form.url : null,
        urlDark: form.provider === 'custom' ? form.urlDark || null : null,
        apiKey: form.apiKey,
        attribution: form.attribution,
      });
      setResolved(data);
      setProviders(data.providers || providers);
      invalidateMapTiles();
      setInfo(
        data.provider === 'carto' && data.configuredProvider !== 'carto'
          ? 'Enregistré, mais le fournisseur choisi est incomplet : CARTO est utilisé en attendant.'
          : 'Fond de carte enregistré : les vues Sorties et Lieux l’utilisent dès la prochaine ouverture.'
      );
      onSaved?.(data);
    } catch (err) {
      setError(err.response?.data?.error || 'Enregistrement impossible.');
    } finally {
      setSaving(false);
    }
  }

  function handleTest() {
    const url = buildSampleUrl(previewTemplates.light, form.apiKey);
    if (!url) {
      setError('Renseignez d’abord un modèle d’URL de tuiles.');
      return;
    }
    setError('');
    setInfo('');
    setTesting(true);

    // Test côté navigateur : c'est exactement le chemin réseau qu'empruntera la
    // carte, CSP comprise.
    const image = new Image();
    const timer = setTimeout(() => {
      image.src = '';
      setTesting(false);
      setError('Aucune tuile reçue en 10 s : vérifiez l’URL, la clé et l’accès réseau.');
    }, 10000);

    image.onload = () => {
      clearTimeout(timer);
      setTesting(false);
      setInfo('Tuiles reçues : le fond de carte fonctionne avec ces réglages.');
    };
    image.onerror = () => {
      clearTimeout(timer);
      setTesting(false);
      setError('Le fournisseur a refusé la requête (clé invalide, quota atteint ou URL incorrecte).');
    };
    image.src = url;
  }

  return (
    <motion.div variants={itemVariants} className="bento-card p-lg space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3 min-w-0">
          <div className="p-2 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-500 shrink-0">
            <span className="material-symbols-outlined text-[20px]">map</span>
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h4 className="font-headline-sm text-headline-sm text-on-surface font-bold">Fond de carte — Sorties &amp; Lieux</h4>
              <span className="text-[9px] font-bold uppercase px-1.5 py-0.5 rounded-full border bg-surface-container-high text-on-surface-variant border-outline-variant/40">
                {loading ? '…' : resolved?.label || 'CARTO'}
              </span>
            </div>
            <p className="text-[11px] text-on-surface-variant mt-1 leading-relaxed max-w-2xl">
              <strong className="text-on-surface">Aucune clé n’est nécessaire</strong> pour CARTO et OpenStreetMap : les tuiles
              sont libres d’accès. Une clé n’est utile que si vous passez à un fournisseur commercial (MapTiler, Stadia,
              Thunderforest…) ou à votre propre serveur de tuiles.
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
          <span className="text-[10px] font-extrabold uppercase tracking-wider text-on-surface-variant">Fournisseur de tuiles</span>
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
            {current?.requiresKey
              ? 'Ce fournisseur exige une clé API.'
              : 'Fonctionne sans clé API.'}
          </span>
        </label>

        <label className="flex flex-col gap-1">
          <span className="text-[10px] font-extrabold uppercase tracking-wider text-on-surface-variant">
            Clé API {current?.requiresKey ? '*' : '(facultative)'}
          </span>
          <div className="relative flex items-center">
            <input
              className={`${inputClass} w-full pr-10`}
              type={showKey ? 'text' : 'password'}
              value={form.apiKey}
              onChange={(e) => update('apiKey', e.target.value)}
              placeholder={current?.requiresKey ? 'clé du fournisseur' : 'inutile pour CARTO / OSM'}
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
            Substituée au marqueur <code>{'{key}'}</code> de l’URL. Une clé de tuilage est publique par nature
            (elle part dans le navigateur), elle n’est donc pas chiffrée en base.
          </span>
        </label>

        {form.provider === 'custom' && (
          <>
            <label className="flex flex-col gap-1 md:col-span-2">
              <span className="text-[10px] font-extrabold uppercase tracking-wider text-on-surface-variant">URL des tuiles — thème clair *</span>
              <input
                className={inputClass}
                value={form.url}
                onChange={(e) => update('url', e.target.value)}
                placeholder="https://tuiles.exemple.ci/{z}/{x}/{y}.png?token={key}"
              />
            </label>
            <label className="flex flex-col gap-1 md:col-span-2">
              <span className="text-[10px] font-extrabold uppercase tracking-wider text-on-surface-variant">URL des tuiles — thème sombre</span>
              <input
                className={inputClass}
                value={form.urlDark}
                onChange={(e) => update('urlDark', e.target.value)}
                placeholder="Laisser vide pour réutiliser le thème clair"
              />
              <span className="text-[10px] text-on-surface-variant/80">
                Marqueurs disponibles : <code>{'{z}'}</code> zoom, <code>{'{x}'}</code> / <code>{'{y}'}</code> colonne et ligne,
                <code>{'{s}'}</code> sous-domaine, <code>{'{r}'}</code> écran haute densité, <code>{'{key}'}</code> clé API.
              </span>
            </label>
          </>
        )}

        <label className="flex flex-col gap-1 md:col-span-2">
          <span className="text-[10px] font-extrabold uppercase tracking-wider text-on-surface-variant">Mention légale (attribution)</span>
          <input
            className={inputClass}
            value={form.attribution}
            onChange={(e) => update('attribution', e.target.value)}
            placeholder={current?.attribution ? 'Mention par défaut du fournisseur' : '© Mon fournisseur de tuiles'}
          />
          <span className="text-[10px] text-on-surface-variant/80">
            Vide = mention officielle du fournisseur. La plupart des fournisseurs l’imposent dans leurs conditions.
          </span>
        </label>

        <div className="md:col-span-2 flex flex-wrap items-center justify-between gap-3 pt-1">
          <div className="text-[10px] text-on-surface-variant/80">
            {resolved?.provider === 'custom'
              ? 'Serveur de tuiles personnalisé actif.'
              : `Actif actuellement : ${resolved?.label || 'CARTO'}.`}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleTest}
              disabled={testing || saving || loading}
              className="px-3 py-2 rounded-xl border border-outline-variant/60 text-xs font-bold text-on-surface hover:bg-surface-container-high transition-colors disabled:opacity-50 inline-flex items-center gap-1.5"
            >
              <span className="material-symbols-outlined text-[16px]">{testing ? 'progress_activity' : 'cable'}</span>
              {testing ? 'Test…' : 'Tester'}
            </button>
            <button
              type="submit"
              disabled={saving || loading}
              className="btn-gradient px-4 py-2 rounded-xl text-xs font-bold disabled:opacity-50"
            >
              {saving ? 'Enregistrement…' : 'Enregistrer'}
            </button>
          </div>
        </div>
      </form>

      <details className="rounded-xl border border-outline-variant/40 bg-surface-container-lowest px-3 py-2">
        <summary className="text-[11px] font-bold text-on-surface-variant cursor-pointer select-none">
          Où trouver une clé (si vous en voulez une)
        </summary>
        <div className="text-[11px] text-on-surface-variant mt-2 leading-relaxed space-y-1.5">
          <p>
            <strong className="text-on-surface">CARTO / OpenStreetMap</strong> — aucune clé, aucune inscription : c’est le
            réglage par défaut, déjà actif.
          </p>
          <p>
            <strong className="text-on-surface">MapTiler</strong> — compte gratuit (100 000 tuiles/mois) sur maptiler.com,
            la clé figure dans le tableau de bord du projet.
          </p>
          <p>
            <strong className="text-on-surface">Stadia Maps / Thunderforest</strong> — mêmes principes ; choisissez
            « Fournisseur personnalisé » et collez l’URL de style fournie avec <code>{'{key}'}</code> à la place de la clé.
          </p>
          <p className="text-on-surface-variant/70">
            Un serveur de tuiles interne (MapServer, GeoServer, tuiles vectorielles auto-hébergées) s’intègre aussi via
            « Fournisseur personnalisé ».
          </p>
        </div>
      </details>
    </motion.div>
  );
}
