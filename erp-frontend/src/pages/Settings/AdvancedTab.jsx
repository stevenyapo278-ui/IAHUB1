import { useEffect, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { X } from 'lucide-react';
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
          que les heures ouvrées, avec des horaires personnalisables jour par jour.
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
  daySchedules: {},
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
  { value: 1, label: 'Lundi', short: 'Lun' },
  { value: 2, label: 'Mardi', short: 'Mar' },
  { value: 3, label: 'Mercredi', short: 'Mer' },
  { value: 4, label: 'Jeudi', short: 'Jeu' },
  { value: 5, label: 'Vendredi', short: 'Ven' },
  { value: 6, label: 'Samedi', short: 'Sam' },
  { value: 0, label: 'Dimanche', short: 'Dim' },
];

const PRIORITY_LABELS = {
  P1: 'P1 — Critique',
  P2: 'P2 — Haute',
  P3: 'P3 — Moyenne',
  P4: 'P4 — Basse',
};

const PRIORITY_ACCENTS = {
  P1: { border: 'border-l-rose-500', chip: 'bg-rose-500/10 text-rose-500 border-rose-500/20' },
  P2: { border: 'border-l-amber-500', chip: 'bg-amber-500/10 text-amber-500 border-amber-500/20' },
  P3: { border: 'border-l-sky-500', chip: 'bg-sky-500/10 text-sky-500 border-sky-500/20' },
  P4: { border: 'border-l-slate-400', chip: 'bg-slate-400/10 text-slate-500 border-slate-400/20' },
};

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

function timeToMinutes(value) {
  const match = TIME_RE.exec(String(value || ''));
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

function formatHours(minutes) {
  if (!Number.isFinite(minutes) || minutes <= 0) return '0 h';
  const hours = Math.round((minutes / 60) * 10) / 10;
  return `${hours.toLocaleString('fr-FR')} h`;
}

function formatHoliday(date) {
  try {
    return new Date(`${date}T12:00:00`).toLocaleDateString('fr-FR', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    });
  } catch {
    return date;
  }
}

function normalizeSlaAdvanced(raw) {
  const stored = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const merged = { ...DEFAULT_SLA_ADVANCED_CONFIG, ...stored };

  merged.businessDays = Array.isArray(merged.businessDays) && merged.businessDays.length
    ? [...new Set(merged.businessDays.map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))]
    : [...DEFAULT_SLA_ADVANCED_CONFIG.businessDays];

  const daySchedules = {};
  if (stored.daySchedules && typeof stored.daySchedules === 'object' && !Array.isArray(stored.daySchedules)) {
    for (const [key, value] of Object.entries(stored.daySchedules)) {
      const day = Number(key);
      if (!Number.isInteger(day) || day < 0 || day > 6) continue;
      if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
      daySchedules[day] = {
        startTime: TIME_RE.test(String(value.startTime || '')) ? value.startTime : merged.startTime,
        endTime: TIME_RE.test(String(value.endTime || '')) ? value.endTime : merged.endTime,
      };
    }
  }
  // Chaque jour ouvré doit disposer d'un horaire affichable.
  for (const day of merged.businessDays) {
    if (!daySchedules[day]) {
      daySchedules[day] = { startTime: merged.startTime, endTime: merged.endTime };
    }
  }
  merged.daySchedules = daySchedules;
  merged.holidays = Array.isArray(merged.holidays)
    ? [...new Set(merged.holidays.map(String).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)))].sort()
    : [];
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
  const [holidayDraft, setHolidayDraft] = useState('');
  const [message, setMessage] = useState('');
  const [recalculating, setRecalculating] = useState(false);

  const busy = saving || recalculating;

  function setDayEnabled(day, enabled) {
    setAdvanced((current) => {
      const businessDays = enabled
        ? [...new Set([...current.businessDays, day])].sort((a, b) => a - b)
        : current.businessDays.filter((value) => value !== day);
      const daySchedules = { ...current.daySchedules };
      if (enabled && !daySchedules[day]) {
        daySchedules[day] = { startTime: current.startTime, endTime: current.endTime };
      }
      if (!enabled) delete daySchedules[day];
      return { ...current, businessDays, daySchedules };
    });
  }

  function setDayTime(day, field, value) {
    setAdvanced((current) => ({
      ...current,
      daySchedules: {
        ...current.daySchedules,
        [day]: { ...(current.daySchedules[day] || { startTime: current.startTime, endTime: current.endTime }), [field]: value },
      },
    }));
  }

  function dayMinutes(day) {
    const schedule = advanced.daySchedules[day];
    if (!schedule) return 0;
    const start = timeToMinutes(schedule.startTime);
    const end = timeToMinutes(schedule.endTime);
    if (start == null || end == null || end <= start) return 0;
    return end - start;
  }

  const weeklyMinutes = advanced.businessDays.reduce((sum, day) => sum + dayMinutes(day), 0);

  function addHoliday() {
    setError('');
    setMessage('');
    const value = holidayDraft.trim();
    if (!value) return;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
      setError('Date fériée invalide : utilisez le sélecteur de date (format AAAA-MM-JJ).');
      return;
    }
    if (advanced.holidays.includes(value)) {
      setHolidayDraft('');
      return;
    }
    setAdvanced((current) => ({ ...current, holidays: [...current.holidays, value].sort() }));
    setHolidayDraft('');
  }

  function removeHoliday(value) {
    setAdvanced((current) => ({ ...current, holidays: current.holidays.filter((date) => date !== value) }));
  }

  async function save() {
    setSaving(true);
    setError('');
    setMessage('');
    try {
      if (advanced.businessDays.length === 0) {
        throw new Error('Sélectionnez au moins un jour ouvré.');
      }
      const daySchedules = {};
      for (const day of advanced.businessDays) {
        const schedule = advanced.daySchedules[day] || { startTime: advanced.startTime, endTime: advanced.endTime };
        const start = timeToMinutes(schedule.startTime);
        const end = timeToMinutes(schedule.endTime);
        if (start == null || end == null) {
          throw new Error(`Horaires invalides pour ${SLA_BUSINESS_DAYS.find((d) => d.value === day)?.label || 'un jour'}.`);
        }
        if (end <= start) {
          throw new Error(`Pour ${SLA_BUSINESS_DAYS.find((d) => d.value === day)?.label || 'un jour'}, l'heure de fin doit être après l'heure de début.`);
        }
        daySchedules[day] = { startTime: schedule.startTime, endTime: schedule.endTime };
      }
      // La plage globale sert de repli pour les jours sans horaire spécifique.
      const firstSchedule = daySchedules[advanced.businessDays[0]];
      await api.patch('/advanced-settings', {
        slaHours,
        slaAdvancedConfig: {
          ...advanced,
          startTime: firstSchedule.startTime,
          endTime: firstSchedule.endTime,
          daySchedules,
        },
      });
      setAdvanced((current) => ({
        ...current,
        startTime: firstSchedule.startTime,
        endTime: firstSchedule.endTime,
        daySchedules,
      }));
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

  return (
    <motion.div variants={itemVariants} className="bento-card overflow-hidden">
      {/* En-tête du moteur */}
      <div className="relative p-lg bg-gradient-to-br from-primary/10 via-surface-container-lowest to-indigo-500/5 border-b border-outline-variant/30">
        <div className="flex flex-wrap items-start justify-between gap-md">
          <div className="flex items-start gap-3 min-w-0">
            <div className="w-11 h-11 rounded-2xl bg-primary/15 border border-primary/20 text-primary flex items-center justify-center shrink-0">
              <span className="material-symbols-outlined">schedule</span>
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h5 className="font-headline-sm text-headline-sm text-on-surface font-bold">Horaires ouvrés</h5>
                <span className={`px-2 py-0.5 rounded-full border text-[10px] font-bold uppercase tracking-wider ${
                  advanced.enabled
                    ? 'bg-emerald-500/10 text-emerald-600 border-emerald-500/20'
                    : 'bg-surface-container-high text-on-surface-variant border-outline-variant/40'
                }`}>
                  {advanced.enabled ? 'Actif' : 'Inactif'}
                </span>
              </div>
              <p className="text-xs text-on-surface-variant mt-1 leading-relaxed max-w-2xl">
                Le SLA ne s'écoule que pendant les plages ci-dessous. Les soirs, week-ends et jours
                fériés sont ignorés. Chaque jour peut avoir ses propres horaires.
              </p>
            </div>
          </div>
          <Toggle
            checked={advanced.enabled}
            onChange={(value) => setAdvanced((current) => ({ ...current, enabled: value }))}
            disabled={busy}
          />
        </div>
      </div>

      <div className="p-lg space-y-lg">
        {/* Fuseau + volume hebdomadaire */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-md">
          <div className="md:col-span-2 rounded-2xl border border-outline-variant/40 bg-surface-container-lowest p-4">
            <label className="block text-[11px] font-bold uppercase tracking-wider text-on-surface-variant mb-1">
              Fuseau horaire de référence
            </label>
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
            <p className="text-[11px] text-on-surface-variant mt-1.5">
              Les heures saisies sont interprétées dans ce fuseau.
            </p>
          </div>
          <div className="rounded-2xl border border-primary/20 bg-primary/5 p-4 flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-primary/15 text-primary flex items-center justify-center shrink-0">
              <span className="material-symbols-outlined text-[20px]">avg_pace</span>
            </div>
            <div>
              <div className="text-[11px] font-bold uppercase tracking-wider text-on-surface-variant">Volume hebdomadaire</div>
              <div className="text-xl font-bold text-on-surface leading-tight">{formatHours(weeklyMinutes)}</div>
              <div className="text-[11px] text-on-surface-variant">{advanced.businessDays.length} jour(s) ouvré(s)</div>
            </div>
          </div>
        </div>

        {/* Jours et horaires */}
        <div>
          <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
            <label className="text-[11px] font-bold uppercase tracking-wider text-on-surface-variant">
              Jours et horaires d'ouverture
            </label>
            <span className="text-[11px] text-on-surface-variant">Heure locale du fuseau sélectionné</span>
          </div>
          <div className="space-y-2">
            {SLA_BUSINESS_DAYS.map((day) => {
              const enabled = advanced.businessDays.includes(day.value);
              const schedule = advanced.daySchedules[day.value] || {
                startTime: advanced.startTime,
                endTime: advanced.endTime,
              };
              const minutes = dayMinutes(day.value);
              return (
                <div
                  key={day.value}
                  className={`flex flex-col sm:flex-row sm:items-center gap-3 p-3 rounded-xl border transition-all duration-200 ${
                    enabled
                      ? 'bg-surface-container-lowest border-outline-variant/40'
                      : 'bg-surface-container-low/30 border-transparent'
                  }`}
                >
                  <div className="flex items-center gap-3 sm:w-48 shrink-0">
                    <Toggle
                      checked={enabled}
                      onChange={(value) => setDayEnabled(day.value, value)}
                      disabled={busy}
                    />
                    <div className="min-w-0">
                      <div className={`text-sm font-semibold ${enabled ? 'text-on-surface' : 'text-on-surface-variant'}`}>
                        {day.label}
                      </div>
                      <div className="text-[11px] text-on-surface-variant">
                        {enabled ? (minutes > 0 ? `${formatHours(minutes)} ouvrées` : 'Horaires à définir') : 'Fermé'}
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 flex-1">
                    <input
                      type="time"
                      value={schedule.startTime}
                      onChange={(e) => setDayTime(day.value, 'startTime', e.target.value)}
                      disabled={!enabled || busy}
                      aria-label={`Heure de début — ${day.label}`}
                      className={`${inputClass} w-full sm:w-32 disabled:opacity-40`}
                    />
                    <span className="text-on-surface-variant text-sm shrink-0">→</span>
                    <input
                      type="time"
                      value={schedule.endTime}
                      onChange={(e) => setDayTime(day.value, 'endTime', e.target.value)}
                      disabled={!enabled || busy}
                      aria-label={`Heure de fin — ${day.label}`}
                      className={`${inputClass} w-full sm:w-32 disabled:opacity-40`}
                    />
                    <span className={`ml-auto text-xs font-semibold tabular-nums shrink-0 ${enabled ? 'text-on-surface' : 'text-on-surface-variant/60'}`}>
                      {enabled ? formatHours(minutes) : '—'}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Jours fériés */}
        <div className="rounded-2xl border border-outline-variant/40 bg-surface-container-lowest p-4 space-y-3">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <div className="text-sm font-semibold text-on-surface flex items-center gap-2">
                <span className="material-symbols-outlined text-[18px] text-primary">event_busy</span>
                Jours fériés
              </div>
              <p className="text-[11px] text-on-surface-variant mt-0.5">
                Ces dates ne comptent pas dans le SLA.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <input
                type="date"
                value={holidayDraft}
                onChange={(e) => setHolidayDraft(e.target.value)}
                disabled={busy}
                className={`${inputClass} disabled:opacity-50`}
              />
              <motion.button
                type="button"
                whileTap={{ scale: 0.97 }}
                onClick={addHoliday}
                disabled={busy || !holidayDraft}
                className="px-3 py-2 rounded-xl bg-primary/10 text-primary border border-primary/20 hover:bg-primary/20 font-semibold text-xs transition-all disabled:opacity-40 flex items-center gap-1"
              >
                <span className="material-symbols-outlined text-[16px]">add</span>
                Ajouter
              </motion.button>
            </div>
          </div>
          {advanced.holidays.length > 0 ? (
            <div className="flex flex-wrap gap-2">
              {advanced.holidays.map((date) => (
                <span
                  key={date}
                  className="inline-flex items-center gap-1.5 pl-2.5 pr-1.5 py-1 rounded-full bg-primary/10 text-primary border border-primary/20 text-xs font-semibold"
                >
                  <span className="material-symbols-outlined text-[14px]">event</span>
                  {formatHoliday(date)}
                  <button
                    type="button"
                    onClick={() => removeHoliday(date)}
                    disabled={busy}
                    aria-label={`Retirer le jour férié ${date}`}
                    className="w-5 h-5 rounded-full flex items-center justify-center hover:bg-primary/20 transition-colors disabled:opacity-40"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </span>
              ))}
            </div>
          ) : (
            <p className="text-[11px] text-on-surface-variant italic">Aucun jour férié configuré.</p>
          )}
        </div>

        {/* Seuils par priorité */}
        <div>
          <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
            <label className="text-[11px] font-bold uppercase tracking-wider text-on-surface-variant">
              Seuils SLA par priorité
            </label>
            <span className="text-[11px] text-on-surface-variant">
              {advanced.enabled ? 'Heures ouvrées' : 'Heures calendaires'}
            </span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-md">
            {Object.keys(DEFAULT_SLA_HOURS).map((priority) => (
              <div
                key={priority}
                className={`rounded-2xl border border-outline-variant/40 border-l-4 ${PRIORITY_ACCENTS[priority].border} bg-surface-container-lowest p-4`}
              >
                <div className="flex items-center justify-between gap-2 mb-3">
                  <span className={`px-2 py-0.5 rounded-full border text-[10px] font-bold uppercase tracking-wider ${PRIORITY_ACCENTS[priority].chip}`}>
                    {priority}
                  </span>
                  <span className="text-[11px] font-semibold text-on-surface-variant">{PRIORITY_LABELS[priority].split('—')[1]?.trim()}</span>
                </div>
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
        </div>

        {/* Actions */}
        <div className="flex flex-wrap items-center gap-3 pt-md border-t border-outline-variant/40">
          <motion.button
            whileHover={{ scale: 1.02 }}
            whileTap={{ scale: 0.97 }}
            onClick={save}
            disabled={busy}
            className="px-4 py-2 rounded-xl btn-gradient font-bold text-body-sm shadow-md shadow-primary/10 transition-all disabled:opacity-50 flex items-center gap-2"
          >
            <span className="material-symbols-outlined text-[18px]">save</span>
            {saving ? 'Enregistrement...' : 'Enregistrer les réglages SLA'}
          </motion.button>
          <motion.button
            whileTap={{ scale: 0.97 }}
            onClick={recalculate}
            disabled={busy}
            className="px-4 py-2 rounded-xl bg-primary/10 text-primary border border-primary/20 hover:bg-primary/20 font-semibold text-body-sm transition-all disabled:opacity-50 flex items-center gap-2"
          >
            <span className="material-symbols-outlined text-[18px]">restart_alt</span>
            {recalculating ? 'Recalcul en cours...' : 'Recalculer les tickets existants'}
          </motion.button>
          {message && (
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-600">
              <span className="material-symbols-outlined text-[16px]">check_circle</span>
              {message}
            </span>
          )}
        </div>
      </div>
    </motion.div>
  );
}
