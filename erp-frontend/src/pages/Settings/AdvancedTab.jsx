import { useEffect, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import api from '../../api/client';
import Toggle from '../../components/Toggle';
import { Component } from 'react';
import { SettingRow, IntervalRow, inputClass, itemVariants } from './SettingsComponents';
import AccountProvisioningCard from './AccountProvisioningCard';
import AccountProvisioningCandidatesCard from './AccountProvisioningCandidatesCard';
import AccountProvisioningSupervisionCard from './AccountProvisioningSupervisionCard';
import SessionPolicyCard from './SessionPolicyCard';

// Mini ErrorBoundary pour isoler chaque section — si une section plante, les autres continuent de fonctionner
class SectionErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, error: null };
  }
  static getDerivedStateFromError(error) {
    return { hasError: true, error };
  }
  componentDidCatch(error, errorInfo) {
    console.error(`[AdvancedTab] Section « ${this.props.label || 'inconnue'} » a crashé:`, error, errorInfo);
  }
  render() {
    if (this.state.hasError) {
      return (
        <div className="bento-card p-lg border border-red-500/20 bg-red-500/5">
          <div className="flex items-center gap-2 text-red-500 font-semibold text-sm mb-2">
            <span className="material-symbols-outlined text-[18px]">error</span>
            Section « {this.props.label || 'inconnue'} » — erreur de rendu
          </div>
          <p className="text-xs text-on-surface-variant mb-3">{this.state.error?.message || 'Erreur inconnue'}</p>
          <button
            onClick={() => this.setState({ hasError: false, error: null })}
            className="px-3 py-1.5 rounded-lg bg-red-500/10 text-red-500 text-xs font-semibold border border-red-500/20 hover:bg-red-500/20 transition-all"
          >
            Réessayer
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}



export default function AdvancedTab() {
  const [settings, setSettings] = useState(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [backendUrlDraft, setBackendUrlDraft] = useState('');
  const [frontendUrlDraft, setFrontendUrlDraft] = useState('');
  const [effectiveServerUrls, setEffectiveServerUrls] = useState(null);

  function load() {
    api.get('/advanced-settings').then(({ data }) => {
      setSettings(data);
    }).catch((err) => setError(err.response?.data?.error || 'Erreur de chargement'));
    api.get('/advanced-settings/server-urls/effective').then(({ data }) => setEffectiveServerUrls(data)).catch(() => {});
  }

  useEffect(load, []);
  useEffect(() => {
    if (!settings || !effectiveServerUrls) return;
    setBackendUrlDraft(settings.backendUrl || effectiveServerUrls.backendHost || '');
    setFrontendUrlDraft(settings.frontendUrl || effectiveServerUrls.frontendHost || '');
  }, [settings, effectiveServerUrls]);

  async function updateSetting(key, value) {
    setSaving(true);
    setError('');
    try {
      const { data } = await api.patch('/advanced-settings', { [key]: value });
      setSettings(data);
    } catch (err) {
      setError(err.response?.data?.error || 'Erreur lors de la mise à jour');
    } finally {
      setSaving(false);
    }
  }

  async function saveServerUrls() {
    setSaving(true);
    setError('');
    try {
      const { data } = await api.patch('/advanced-settings', {
        backendUrl: backendUrlDraft.trim() || null,
        frontendUrl: frontendUrlDraft.trim() || null,
        enforceHttps: settings.enforceHttps,
      });
      setSettings(data);
      setBackendUrlDraft(data.backendUrl || '');
      setFrontendUrlDraft(data.frontendUrl || '');
    } catch (err) {
      setError(err.response?.data?.error || 'Erreur lors de la mise à jour');
    } finally {
      setSaving(false);
    }
  }

  if (!settings) {
    return (
      <motion.p
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        className="font-body-sm text-body-sm text-on-surface-variant"
      >
        {error || 'Chargement...'}
      </motion.p>
    );
  }

  const isUrlsChanged = backendUrlDraft !== (settings.backendUrl || effectiveServerUrls?.backendHost || '') ||
                        frontendUrlDraft !== (settings.frontendUrl || effectiveServerUrls?.frontendHost || '');

  return (
    <motion.div
      initial="hidden"
      animate="visible"
      variants={{ visible: { transition: { staggerChildren: 0.04 } } }}
      className="space-y-xl"
    >
      <AnimatePresence>
        {error && (
          <motion.div
            key="advanced-error"
            initial={{ opacity: 0, height: 0, y: -8 }}
            animate={{ opacity: 1, height: 'auto', y: 0 }}
            exit={{ opacity: 0, height: 0, y: -8 }}
            transition={{ duration: 0.3 }}
            className="border border-red-500/20 bg-red-500/5 text-red-500 p-md rounded-xl font-body-md overflow-hidden"
          >
            {error}
          </motion.div>
        )}
      </AnimatePresence>

      {/* ═══════════════════════════════════════════════════════════════════════ */}
      {/* SECTION 1 : DECISIONS AUTOMATIQUES */}
      {/* ═══════════════════════════════════════════════════════════════════════ */}
      <div className="space-y-md">
        <div className="flex items-center gap-2 border-b border-outline-variant/40 pb-sm">
          <span className="material-symbols-outlined text-primary text-2xl">auto_mode</span>
          <h4 className="font-headline-md text-headline-md text-on-surface font-bold">Décisions & Actions Automatiques</h4>
        </div>

        <p className="text-xs text-on-surface-variant leading-relaxed max-w-2xl">
          Ces options définissent ce que la plateforme peut faire sans intervention humaine. 
          Activées, elles accélèrent le traitement mais réduisent le contrôle. 
          Désactivées, les actions correspondantes passent par le <strong>Centre de Validation</strong>.
        </p>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-md">
          <SettingRow
            title="Auto-envoi des emails IA"
            description="Expédie automatiquement les accusés de réception et réponses IA sans validation humaine."
            checked={settings.autoSendAiEmails}
            onChange={(v) => updateSetting('autoSendAiEmails', v)}
            disabled={saving}
          />

          <SettingRow
            title="Auto-approbation des tickets manuels"
            description="Approuve automatiquement les tickets créés manuellement (formulaire interne, portail) sans passage par le Centre de Validation. Les tickets créés par email/IA restent soumis à validation Hotline."
            checked={settings.autoApproveManualTickets === true}
            onChange={(v) => updateSetting('autoApproveManualTickets', v)}
            disabled={saving}
          />

          <SettingRow
            title="Bouton « Nouvelle demande » (portail)"
            description="Affiche ou masque le bouton de soumission du portail demandeur. Masqué, les utilisateurs peuvent toujours suivre leurs tickets existants mais ne peuvent plus créer de nouvelle demande depuis le portail."
            checked={settings.portalAllowNewRequest !== false}
            onChange={(v) => updateSetting('portalAllowNewRequest', v)}
            disabled={saving}
          />
        </div>
      </div>

      {/* ═══════════════════════════════════════════════════════════════════════ */}
      {/* SECTION 1ter : SESSIONS & SÉCURITÉ */}
      {/* ═══════════════════════════════════════════════════════════════════════ */}
      <div className="space-y-md">
        <div className="flex items-center gap-2 border-b border-outline-variant/40 pb-sm">
          <span className="material-symbols-outlined text-primary text-2xl">shield_person</span>
          <h4 className="font-headline-md text-headline-md text-on-surface font-bold">Sessions & Sécurité</h4>
        </div>

        <p className="text-xs text-on-surface-variant leading-relaxed max-w-2xl">
          Réglages appliqués immédiatement, sans redémarrage du serveur. Ils remplacent les
          variables d'environnement <code className="font-mono">AUTH_IDLE_TIMEOUT_MINUTES</code> et{' '}
          <code className="font-mono">AUTH_SESSION_MAX_HOURS</code> quand une valeur est saisie ici.
        </p>

        <SectionErrorBoundary label="Politique de session">
          <SessionPolicyCard
            settings={settings}
            onSaved={setSettings}
            setSaving={setSaving}
            setError={setError}
            saving={saving}
          />
        </SectionErrorBoundary>
      </div>

      {/* ═══════════════════════════════════════════════════════════════════════ */}
      {/* SECTION 1bis : MODULE COMPTES APPLICATIFS */}
      {/* ═══════════════════════════════════════════════════════════════════════ */}
      <SectionErrorBoundary label="Comptes applicatifs">
        <AccountProvisioningCard settings={settings} updateSetting={updateSetting} saving={saving} />
      </SectionErrorBoundary>

      <SectionErrorBoundary label="Applications hors catalogue">
        <AccountProvisioningCandidatesCard />
      </SectionErrorBoundary>

      <SectionErrorBoundary label="Supervision comptes applicatifs">
        <AccountProvisioningSupervisionCard />
      </SectionErrorBoundary>

      {/* ═══════════════════════════════════════════════════════════════════════ */}
      {/* SECTION 2 : CONFIGURATION RESEAU & SERVEUR */}
      {/* ═══════════════════════════════════════════════════════════════════════ */}
      <div className="space-y-md">
        <div className="flex items-center gap-2 border-b border-outline-variant/40 pb-sm">
          <span className="material-symbols-outlined text-primary text-2xl">dns</span>
          <h4 className="font-headline-md text-headline-md text-on-surface font-bold">Configuration Réseau & Serveur</h4>
        </div>

        <motion.div variants={itemVariants} className="bento-card p-lg space-y-md">
          <div className="bento-card-header px-0 py-0 pb-md border-b border-outline-variant/40">
            <h3 className="font-headline-sm text-headline-sm text-on-surface font-semibold mb-1">Adresses absolues du serveur</h3>
            <p className="font-body-sm text-body-sm text-on-surface-variant">
              Adresses utilisées pour générer les liens absolus envoyés dans les e-mails (validation de brouillon, mots de passe, etc.).
              Indiquez l'IP ou le nom de domaine. Le protocole https:// peut être forcé via le toggle ci-dessous.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-md">
            <label className="flex flex-col gap-xs">
              <span className="font-label-md text-label-md text-on-surface-variant uppercase tracking-wider font-semibold">Adresse de l'API backend</span>
              <motion.input
                whileFocus={{ scale: 1.01 }}
                type="text"
                placeholder="192.168.1.10"
                value={backendUrlDraft}
                onChange={(e) => setBackendUrlDraft(e.target.value)}
                className={inputClass}
              />
            </label>
            <label className="flex flex-col gap-xs">
              <span className="font-label-md text-label-md text-on-surface-variant uppercase tracking-wider font-semibold">Adresse du site (frontend)</span>
              <motion.input
                whileFocus={{ scale: 1.01 }}
                type="text"
                placeholder="192.168.1.10"
                value={frontendUrlDraft}
                onChange={(e) => setFrontendUrlDraft(e.target.value)}
                className={inputClass}
              />
            </label>
          </div>

          <div className="flex items-center justify-between gap-md p-md rounded-xl bg-surface-container-low/40 border border-outline-variant/20">
            <div>
              <p className="text-sm font-semibold text-on-surface">Forcer HTTPS dans les liens email</p>
              <p className="text-xs text-on-surface-variant">Quand activé, tous les liens générés dans les emails utiliseront https:// même si l'adresse saisie ne le précise pas.</p>
            </div>
            <Toggle
              checked={settings.enforceHttps ?? true}
              onChange={(v) => updateSetting('enforceHttps', v)}
              disabled={saving}
            />
          </div>

          <motion.div variants={itemVariants} className="flex justify-end pt-sm border-t border-outline-variant/40">
            <motion.button
              onClick={saveServerUrls}
              disabled={saving || !isUrlsChanged}
              whileHover={{ scale: 1.03 }}
              whileTap={{ scale: 0.96 }}
              className="px-4 py-2 btn-gradient font-semibold rounded-xl shadow-md shadow-primary/10 hover:shadow-lg transition-all duration-300 text-body-sm disabled:opacity-50"
            >
              {saving ? 'Enregistrement...' : 'Enregistrer'}
            </motion.button>
          </motion.div>
        </motion.div>
      </div>

      {/* ═══════════════════════════════════════════════════════════════════════ */}
      {/* SECTION 2 : FREQUENCES DE SYNCHRONISATION — supprimée */}
      {/* ═══════════════════════════════════════════════════════════════════════ */}

      {/* ═══════════════════════════════════════════════════════════════════════ */}
      {/* SECTION SLA : SEUILS PAR PRIORITE */}
      {/* ═══════════════════════════════════════════════════════════════════════ */}
      <div className="space-y-md">
        <div className="flex items-center gap-2 border-b border-outline-variant/40 pb-sm">
          <span className="material-symbols-outlined text-primary text-2xl">timer</span>
          <h4 className="font-headline-md text-headline-md text-on-surface font-bold">Moteur SLA</h4>
        </div>

        <p className="text-xs text-on-surface-variant leading-relaxed max-w-2xl">
          Délais de première réponse et de résolution par priorité, en heures. Les échéances sont
          calculées à la création du ticket et recalculées à chaque changement de priorité. Une
          valeur de 0 désactive le SLA pour cette priorité. Un dépassement déclenche une alerte
          (notification + email au technicien assigné). Activez le moteur avancé pour ne compter
          que les heures ouvrées (par défaut lundi–vendredi, 08:00–17:00).
        </p>

        <SectionErrorBoundary label="Seuils SLA">
          <SlaThresholdsSection
            slaHours={settings?.slaHours}
            slaAdvancedConfig={settings?.slaAdvancedConfig}
            saving={saving}
            setSaving={setSaving}
            setError={setError}
          />
        </SectionErrorBoundary>
      </div>

      {/* ═══════════════════════════════════════════════════════════════════════ */}
      {/* SECTION REIMPORT — supprimé */}
      {/* ═══════════════════════════════════════════════════════════════════════ */}

      {/* ═══════════════════════════════════════════════════════════════════════ */}
      {/* SECTION DANGER (purge tickets / fresh start / pause) — supprimée à la demande */}

      {/* ═══════════════════════════════════════════════════════════════════════ */}
      {/* SECTION 4bis : GESTION DU CACHE */}
      {/* ═══════════════════════════════════════════════════════════════════════ */}
      <SectionErrorBoundary label="Gestion du cache">
        <CacheSection />
      </SectionErrorBoundary>

      {/* ═══════════════════════════════════════════════════════════════════════ */}
      {/* SECTION REGLES DE TRIAGE — supprimée */}
      {/* ═══════════════════════════════════════════════════════════════════════ */}
    </motion.div>
  );
}

function CacheSection() {
  const [stats, setStats] = useState(null);
  const [clearing, setClearing] = useState(false);
  const [message, setMessage] = useState('');

  function load() {
    api.get('/cache/stats').then(({ data }) => setStats(data)).catch(() => {});
  }

  useEffect(load, []);
  useEffect(() => {
    const intervalId = setInterval(load, 30000);
    return () => clearInterval(intervalId);
  }, []);

  async function handleClear() {
    setClearing(true);
    setMessage('');
    try {
      const { data } = await api.post('/cache/clear');
      setMessage(`Cache vidé (${data.cleared} entrée(s) supprimée(s)).`);
      load();
    } catch (err) {
      setMessage(err.response?.data?.error || 'Erreur lors de la purge du cache');
    } finally {
      setClearing(false);
    }
  }

  const totalHits = stats?.entries?.reduce((s, e) => s + e.hits, 0) || 0;

  return (
    <div className="space-y-md">
      <div className="flex items-center gap-2 border-b border-outline-variant/40 pb-sm">
        <span className="material-symbols-outlined text-primary text-2xl">bolt</span>
        <h4 className="font-headline-md text-headline-md text-on-surface font-bold">Gestion du cache</h4>
      </div>

      <motion.div variants={itemVariants} className="bento-card p-lg space-y-md">
        <div className="flex flex-wrap items-start justify-between gap-md">
          <p className="font-body-sm text-body-sm text-on-surface-variant leading-relaxed max-w-2xl">
            Le cache mémoire accélère le chargement des listes à forte lecture (utilisateurs,
            équipes, référentiels métier, modèles, réglages). Chaque réponse est conservée quelques
            secondes seulement (TTL court) puis rafraîchie — aucune donnée n'est obsolète. Les
            écritures ne sont jamais mises en cache.
          </p>
          <motion.button
            onClick={handleClear}
            disabled={clearing}
            whileHover={{ scale: 1.03 }}
            whileTap={{ scale: 0.97 }}
            className="px-4 py-2 bg-primary/10 text-primary border border-primary/20 hover:bg-primary/20 rounded-xl font-semibold text-body-sm transition-all flex items-center gap-2 disabled:opacity-50"
          >
            <span className="material-symbols-outlined text-[18px]">cleaning_services</span>
            {clearing ? 'Purge en cours...' : 'Vider le cache'}
          </motion.button>
        </div>

        {message && (
          <p className="text-[12px] font-medium text-on-surface-variant">{message}</p>
        )}

        {stats ? (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-md">
            <div className="rounded-2xl border border-outline-variant/40 bg-surface-container-lowest p-4">
              <div className="text-[11px] font-bold uppercase tracking-wider text-on-surface-variant mb-1">Entrées en cache</div>
              <div className="font-headline-md text-headline-md font-bold text-on-surface">{stats.count}</div>
            </div>
            <div className="rounded-2xl border border-outline-variant/40 bg-surface-container-lowest p-4">
              <div className="text-[11px] font-bold uppercase tracking-wider text-on-surface-variant mb-1">Réponses servies du cache</div>
              <div className="font-headline-md text-headline-md font-bold text-on-surface">{totalHits}</div>
            </div>
            <div className="rounded-2xl border border-outline-variant/40 bg-surface-container-lowest p-4">
              <div className="text-[11px] font-bold uppercase tracking-wider text-on-surface-variant mb-1">Taille approximative</div>
              <div className="font-headline-md text-headline-md font-bold text-on-surface">
                {stats.approxBytes > 1024 * 1024 ? `${(stats.approxBytes / 1024 / 1024).toFixed(1)} Mo` : `${Math.round(stats.approxBytes / 1024)} Ko`}
              </div>
            </div>
          </div>
        ) : (
          <p className="text-[12px] text-on-surface-variant italic">Chargement des statistiques...</p>
        )}

        {stats && Array.isArray(stats.entries) && stats.entries.length > 0 && (
          <div className="rounded-2xl border border-outline-variant/40 bg-surface-container-lowest overflow-hidden">
            <div className="px-4 py-2.5 border-b border-outline-variant/40 text-[11px] font-bold uppercase tracking-wider text-on-surface-variant">
              Entrées les plus consultées
            </div>
            <div className="divide-y divide-outline-variant/30">
              {stats.entries.slice(0, 5).map((e) => (
                <div key={e.key} className="px-4 py-2 flex items-center justify-between gap-4">
                  <code className="font-mono text-[11px] text-on-surface truncate">{e.key}</code>
                  <div className="flex items-center gap-3 shrink-0">
                    <span className="text-[11px] text-on-surface-variant font-medium">{e.hits} hit{e.hits > 1 ? 's' : ''}</span>
                    <span className="text-[11px] text-on-surface-variant font-medium">{e.remainingSeconds}s restantes</span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </motion.div>
    </div>
  );
}


// ═══════════════════════════════════════════════════════════════════════════
// FRESH START — supprimé à la demande (voir commentaire section dans le rendu)
// ═══════════════════════════════════════════════════════════════════════════


// ═══════════════════════════════════════════════════════════════════════════
// PAUSE — supprimé à la demande (voir commentaire section dans le rendu)
// ═══════════════════════════════════════════════════════════════════════════


const DEFAULT_SLA_HOURS = {
  P1: { response: 1, resolution: 4 },
  P2: { response: 2, resolution: 8 },
  P3: { response: 4, resolution: 24 },
  P4: { response: 8, resolution: 72 },
};

const DEFAULT_SLA_ADVANCED_CONFIG = {
  enabled: false,
  timezone: 'Africa/Abidjan',
  businessDays: [1, 2, 3, 4, 5],
  startTime: '08:00',
  endTime: '17:00',
  holidays: [],
};

const SLA_TIMEZONES = [
  'Africa/Abidjan',
  'Africa/Accra',
  'Africa/Dakar',
  'Africa/Lagos',
  'Africa/Nairobi',
  'Europe/Paris',
  'UTC',
];

const SLA_BUSINESS_DAYS = [
  { value: 1, label: 'Lun' },
  { value: 2, label: 'Mar' },
  { value: 3, label: 'Mer' },
  { value: 4, label: 'Jeu' },
  { value: 5, label: 'Ven' },
  { value: 6, label: 'Sam' },
  { value: 0, label: 'Dim' },
];

const PRIORITY_LABELS = {
  P1: 'P1 — Critique',
  P2: 'P2 — Haute',
  P3: 'P3 — Moyenne',
  P4: 'P4 — Basse',
};

function normalizeSlaAdvanced(raw) {
  const stored = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const merged = { ...DEFAULT_SLA_ADVANCED_CONFIG, ...stored };
  merged.businessDays = Array.isArray(merged.businessDays) && merged.businessDays.length
    ? merged.businessDays.map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6)
    : [...DEFAULT_SLA_ADVANCED_CONFIG.businessDays];
  merged.holidays = Array.isArray(merged.holidays) ? merged.holidays : [];
  return merged;
}

function SlaThresholdsSection({
  slaHours: slaHoursProp,
  slaAdvancedConfig: slaAdvancedProp,
  saving,
  setSaving,
  setError,
}) {
  const [slaHours, setSlaHours] = useState(() => {
    const stored = slaHoursProp && typeof slaHoursProp === 'object' ? slaHoursProp : {};
    const merged = JSON.parse(JSON.stringify(DEFAULT_SLA_HOURS));
    for (const p of Object.keys(DEFAULT_SLA_HOURS)) {
      const e = stored[p];
      if (e && typeof e === 'object') {
        if (typeof e.response === 'number' && e.response >= 0) merged[p].response = e.response;
        if (typeof e.resolution === 'number' && e.resolution >= 0) merged[p].resolution = e.resolution;
      }
    }
    return merged;
  });
  const [advanced, setAdvanced] = useState(() => normalizeSlaAdvanced(slaAdvancedProp));
  const [holidaysText, setHolidaysText] = useState(() => normalizeSlaAdvanced(slaAdvancedProp).holidays.join('\n'));
  const [message, setMessage] = useState('');
  const [recalculating, setRecalculating] = useState(false);

  function toggleBusinessDay(day) {
    setAdvanced((current) => {
      const selected = new Set(current.businessDays);
      if (selected.has(day)) selected.delete(day);
      else selected.add(day);
      return { ...current, businessDays: [...selected].sort((a, b) => a - b) };
    });
  }

  async function save() {
    setSaving(true);
    setError('');
    setMessage('');
    try {
      const tokens = holidaysText
        .split(/[\s,;]+/)
        .map((token) => token.trim())
        .filter(Boolean);
      const invalid = tokens.filter((token) => !/^\d{4}-\d{2}-\d{2}$/.test(token));
      if (invalid.length > 0) {
        throw new Error(`Date(s) fériée(s) invalide(s) : ${invalid.join(', ')} — format attendu AAAA-MM-JJ.`);
      }
      if (advanced.businessDays.length === 0) {
        throw new Error('Sélectionnez au moins un jour ouvré.');
      }
      const holidays = [...new Set(tokens)].sort();
      await api.patch('/advanced-settings', {
        slaHours,
        slaAdvancedConfig: { ...advanced, holidays },
      });
      setAdvanced((current) => ({ ...current, holidays }));
      setMessage('Réglages SLA enregistrés.');
    } catch (err) {
      setError(err.response?.data?.error || err.message || "Erreur lors de l'enregistrement des seuils SLA");
    } finally {
      setSaving(false);
    }
  }

  async function recalculate() {
    const confirmed = window.confirm(
      "Recalculer les échéances SLA de tous les tickets en cours avec la configuration actuelle ?\n\n"
      + 'Les dates d\'échéance déjà enregistrées seront remplacées.'
    );
    if (!confirmed) return;
    setRecalculating(true);
    setError('');
    setMessage('');
    try {
      const { data } = await api.post('/advanced-settings/sla/recalculate', { includeClosed: false });
      setMessage(`Recalcul terminé : ${data.updatedCount} ticket(s) mis à jour sur ${data.scannedCount} examiné(s).`);
    } catch (err) {
      setError(err.response?.data?.error || 'Erreur lors du recalcul des échéances SLA');
    } finally {
      setRecalculating(false);
    }
  }

  const busy = saving || recalculating;

  return (
    <motion.div variants={itemVariants} className="bento-card p-lg space-y-md">
      <div className="flex flex-wrap items-start justify-between gap-md p-md rounded-xl bg-surface-container-low/40 border border-outline-variant/20">
        <div className="max-w-2xl">
          <p className="text-sm font-semibold text-on-surface">Moteur SLA avancé (horaires ouvrés)</p>
          <p className="text-xs text-on-surface-variant mt-1 leading-relaxed">
            Lorsqu'il est actif, le temps de réponse et de résolution ne s'écoule que pendant les
            horaires d'ouverture : les soirs, week-ends et jours fériés sont ignorés. Les échéances
            sont calculées dans le fuseau horaire choisi.
          </p>
        </div>
        <Toggle
          checked={advanced.enabled}
          onChange={(value) => setAdvanced((current) => ({ ...current, enabled: value }))}
          disabled={busy}
        />
      </div>

      {advanced.enabled && (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-md p-md rounded-xl border border-outline-variant/30 bg-surface-container-lowest">
          <div>
            <label className="block text-[11px] font-bold uppercase tracking-wider text-on-surface-variant mb-1">Fuseau horaire</label>
            <select
              value={advanced.timezone}
              onChange={(e) => setAdvanced((current) => ({ ...current, timezone: e.target.value }))}
              disabled={busy}
              className={`${inputClass} w-full disabled:opacity-50`}
            >
              {SLA_TIMEZONES.map((timezone) => (
                <option key={timezone} value={timezone}>{timezone}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-[11px] font-bold uppercase tracking-wider text-on-surface-variant mb-1">Début des heures ouvrées</label>
            <input
              type="time"
              value={advanced.startTime}
              onChange={(e) => setAdvanced((current) => ({ ...current, startTime: e.target.value }))}
              disabled={busy}
              className={`${inputClass} w-full disabled:opacity-50`}
            />
          </div>
          <div>
            <label className="block text-[11px] font-bold uppercase tracking-wider text-on-surface-variant mb-1">Fin des heures ouvrées</label>
            <input
              type="time"
              value={advanced.endTime}
              onChange={(e) => setAdvanced((current) => ({ ...current, endTime: e.target.value }))}
              disabled={busy}
              className={`${inputClass} w-full disabled:opacity-50`}
            />
          </div>
          <div>
            <label className="block text-[11px] font-bold uppercase tracking-wider text-on-surface-variant mb-1">Jours ouvrés</label>
            <div className="flex flex-wrap gap-1.5">
              {SLA_BUSINESS_DAYS.map((day) => {
                const active = advanced.businessDays.includes(day.value);
                return (
                  <button
                    key={day.value}
                    type="button"
                    onClick={() => toggleBusinessDay(day.value)}
                    disabled={busy}
                    className={`px-2.5 py-1.5 rounded-lg border text-xs font-semibold transition-all disabled:opacity-50 ${
                      active
                        ? 'bg-primary text-on-primary border-primary'
                        : 'bg-surface-container-lowest text-on-surface-variant border-outline-variant/40 hover:border-primary/40'
                    }`}
                  >
                    {day.label}
                  </button>
                );
              })}
            </div>
          </div>
          <div className="md:col-span-2 xl:col-span-4">
            <label className="block text-[11px] font-bold uppercase tracking-wider text-on-surface-variant mb-1">
              Jours fériés (un par ligne, format AAAA-MM-JJ)
            </label>
            <textarea
              rows={3}
              value={holidaysText}
              onChange={(e) => setHolidaysText(e.target.value)}
              disabled={busy}
              placeholder={'2027-01-01\n2027-04-05'}
              className={`${inputClass} w-full font-mono text-xs disabled:opacity-50`}
            />
            <p className="text-[11px] text-on-surface-variant mt-1">
              Ces journées ne comptent pas dans le SLA. Laissez vide si vous n'en avez pas.
            </p>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-md">
        {Object.keys(DEFAULT_SLA_HOURS).map((priority) => (
          <div key={priority} className="rounded-2xl border border-outline-variant/40 bg-surface-container-lowest p-4">
            <div className="font-headline-sm text-headline-sm text-on-surface font-bold mb-3">{PRIORITY_LABELS[priority]}</div>
            <div className="space-y-3">
              <div>
                <label className="block text-[11px] font-bold uppercase tracking-wider text-on-surface-variant mb-1">Réponse (heures)</label>
                <input
                  type="number"
                  min={0}
                  max={720}
                  value={slaHours[priority].response}
                  onChange={(e) => setSlaHours((s) => ({ ...s, [priority]: { ...s[priority], response: Math.max(0, Number(e.target.value) || 0) } }))}
                  disabled={busy}
                  className={`${inputClass} w-full disabled:opacity-50`}
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold uppercase tracking-wider text-on-surface-variant mb-1">Résolution (heures)</label>
                <input
                  type="number"
                  min={0}
                  max={2160}
                  value={slaHours[priority].resolution}
                  onChange={(e) => setSlaHours((s) => ({ ...s, [priority]: { ...s[priority], resolution: Math.max(0, Number(e.target.value) || 0) } }))}
                  disabled={busy}
                  className={`${inputClass} w-full disabled:opacity-50`}
                />
              </div>
            </div>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <motion.button
          whileTap={{ scale: 0.97 }}
          onClick={save}
          disabled={busy}
          className="px-4 py-2 rounded-xl bg-primary text-on-primary font-bold text-body-sm hover:opacity-90 transition-all disabled:opacity-50 cursor-pointer"
        >
          {saving ? 'Enregistrement...' : 'Enregistrer les seuils SLA'}
        </motion.button>
        <motion.button
          whileTap={{ scale: 0.97 }}
          onClick={recalculate}
          disabled={busy}
          className="px-4 py-2 rounded-xl bg-primary/10 text-primary border border-primary/20 hover:bg-primary/20 font-bold text-body-sm transition-all disabled:opacity-50 cursor-pointer flex items-center gap-2"
        >
          <span className="material-symbols-outlined text-[18px]">restart_alt</span>
          {recalculating ? 'Recalcul en cours...' : 'Recalculer les tickets existants'}
        </motion.button>
        {message && <span className="text-xs font-medium text-on-surface-variant">{message}</span>}
      </div>
    </motion.div>
  );
}
