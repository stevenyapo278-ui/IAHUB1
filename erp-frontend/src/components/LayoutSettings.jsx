import { useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  Palette,
  LayoutTemplate,
  PanelLeftClose,
  PanelLeft,
  Monitor,
  Sparkles,
  MousePointer2,
  X,
  Check,
  Sun,
  Moon,
  Zap,
  CaseSensitive,
  Star,
  Globe,
  PartyPopper,
} from 'lucide-react';
import { useTheme, SKINS, LAYOUT_PRESETS } from '../context/ThemeContext';
import { useUserPreferences } from '../context/UserPreferencesContext';
import { FONT_STACKS, getFontFamily } from '../config/fonts';
import { useReducedMotion } from '../components/NewYearEffects';
import { useNewYear, writeNewYearPrefs } from '../hooks/useNewYear';
import { useAuth } from '../context/AuthContext';
import api from '../api/client';
import { toast } from 'sonner';

const TABS = [
  { id: 'skins', label: 'Skins', icon: Palette },
  { id: 'layout', label: 'Disposition', icon: LayoutTemplate },
  { id: 'effects', label: 'Effets', icon: Sparkles },
  { id: 'fonts', label: 'Police', icon: CaseSensitive },
];

export default function LayoutSettings({ open, onClose }) {
  const {
    theme, toggleTheme,
    skin, setSkin,
    oled, toggleOled,
    layoutSettings, setLayoutSettings, applyLayoutPreset,
  } = useTheme();
  const { fontFamily, setFontFamily } = useUserPreferences();
  const [activeTab, setActiveTab] = useState('skins');

  if (!open) return null;

  return (
    <AnimatePresence>
      {open && (
        <>
          {/* Backdrop */}
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-[90] bg-black/30 backdrop-blur-sm"
            onClick={onClose}
          />

          {/* Panel */}
          <motion.div
            initial={{ x: '100%' }}
            animate={{ x: 0 }}
            exit={{ x: '100%' }}
            transition={{ type: 'spring', damping: 30, stiffness: 300 }}
            className="liquid-surface-panel fixed right-0 top-0 bottom-0 z-[91] w-[380px] max-w-[90vw] flex flex-col shadow-2xl"
            style={{
              backgroundColor: 'var(--color-surface-container-lowest)',
              borderLeft: '1px solid var(--color-outline-variant)',
            }}
          >
            {/* Header */}
            <div
              className="flex items-center justify-between px-5 py-4 shrink-0"
              style={{ borderBottom: '1px solid var(--color-outline-variant)' }}
            >
              <div className="flex items-center gap-2.5">
                <div
                  className="w-8 h-8 rounded-lg flex items-center justify-center"
                  style={{ backgroundColor: 'var(--color-primary)', color: 'var(--color-on-primary)' }}
                >
                  <Palette className="w-4 h-4" />
                </div>
                <div>
                  <h2 className="text-sm font-bold" style={{ color: 'var(--color-on-surface)' }}>
                    Personnalisation
                  </h2>
                  <p className="text-[11px]" style={{ color: 'var(--color-on-surface-variant)' }}>
                    Apparence & disposition
                  </p>
                </div>
              </div>
              <button
                onClick={onClose}
                className="w-8 h-8 rounded-lg flex items-center justify-center transition-colors hover:opacity-80"
                style={{ color: 'var(--color-on-surface-variant)' }}
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Tabs */}
            <div
              className="flex gap-1 px-4 py-2 shrink-0"
              style={{ borderBottom: '1px solid var(--color-outline-variant)' }}
            >
              {TABS.map((tab) => {
                const TabIcon = tab.icon;
                const isActive = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    onClick={() => setActiveTab(tab.id)}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-all"
                    style={{
                      backgroundColor: isActive ? 'var(--color-primary)' : 'transparent',
                      color: isActive ? 'var(--color-on-primary)' : 'var(--color-on-surface-variant)',
                    }}
                  >
                    <TabIcon className="w-3.5 h-3.5" />
                    {tab.label}
                  </button>
                );
              })}
            </div>

            {/* Content */}
            <div className="flex-1 overflow-y-auto px-5 py-4">
              {activeTab === 'skins' && (
                <SkinsTab
                  skin={skin}
                  setSkin={setSkin}
                  theme={theme}
                  toggleTheme={toggleTheme}
                  oled={oled}
                  toggleOled={toggleOled}
                />
              )}
              {activeTab === 'layout' && (
                <LayoutTab
                  layoutSettings={layoutSettings}
                  setLayoutSettings={setLayoutSettings}
                  applyLayoutPreset={applyLayoutPreset}
                />
              )}
              {activeTab === 'effects' && (
                <EffectsTab
                  layoutSettings={layoutSettings}
                  setLayoutSettings={setLayoutSettings}
                />
              )}
              {activeTab === 'fonts' && (
                <FontsTab
                  fontFamily={fontFamily}
                  setFontFamily={setFontFamily}
                />
              )}
            </div>
          </motion.div>
        </>
      )}
    </AnimatePresence>
  );
}

// ── Skins Tab ───────────────────────────────────────────────────────────────
function SkinsTab({ skin, setSkin, theme, toggleTheme, oled, toggleOled }) {
  return (
    <div className="space-y-5">
      {/* Theme mode */}
      <div>
        <label className="text-xs font-semibold mb-2 block" style={{ color: 'var(--color-on-surface)' }}>
          Mode d'affichage
        </label>
        <div className="flex gap-2">
          <button
            onClick={() => theme !== 'light' && toggleTheme()}
            className="flex-1 flex items-center justify-center gap-2 px-3 py-2.5 rounded-xl text-xs font-medium transition-all border"
            style={{
              backgroundColor: theme === 'light' ? 'var(--color-primary)' : 'var(--color-surface-container)',
              color: theme === 'light' ? 'var(--color-on-primary)' : 'var(--color-on-surface-variant)',
              borderColor: theme === 'light' ? 'var(--color-primary)' : 'var(--color-outline-variant)',
            }}
          >
            <Sun className="w-3.5 h-3.5" />
            Clair
          </button>
          <button
            onClick={() => theme !== 'dark' && toggleTheme()}
            className="flex-1 flex items-center justify-center gap-2 px-3 py-2.5 rounded-xl text-xs font-medium transition-all border"
            style={{
              backgroundColor: theme === 'dark' ? 'var(--color-primary)' : 'var(--color-surface-container)',
              color: theme === 'dark' ? 'var(--color-on-primary)' : 'var(--color-on-surface-variant)',
              borderColor: theme === 'dark' ? 'var(--color-primary)' : 'var(--color-outline-variant)',
            }}
          >
            <Moon className="w-3.5 h-3.5" />
            Sombre
          </button>
        </div>
      </div>

      {/* OLED toggle */}
      {theme === 'dark' && (
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Monitor className="w-4 h-4" style={{ color: 'var(--color-on-surface-variant)' }} />
            <div>
              <span className="text-xs font-semibold" style={{ color: 'var(--color-on-surface)' }}>Mode OLED</span>
              <p className="text-[10px]" style={{ color: 'var(--color-on-surface-variant)' }}>Noir pur (#000)</p>
            </div>
          </div>
          <button
            onClick={toggleOled}
            className="relative w-10 h-5 rounded-full transition-colors"
            style={{
              backgroundColor: oled ? 'var(--color-primary)' : 'var(--color-outline-variant)',
            }}
          >
            <span
              className="absolute top-0.5 w-4 h-4 rounded-full transition-transform bg-white shadow-sm"
              style={{ left: oled ? '22px' : '2px' }}
            />
          </button>
        </div>
      )}

      {/* Skin grid */}
      <div>
        <label className="text-xs font-semibold mb-2 block" style={{ color: 'var(--color-on-surface)' }}>
          Thème couleur
        </label>
        <div className="grid grid-cols-3 gap-2">
          {SKINS.map((s) => {
            const isActive = skin === s.id;
            return (
              <button
                key={s.id}
                onClick={() => setSkin(s.id)}
                className="relative flex flex-col items-center gap-1.5 p-3 rounded-xl transition-all border"
                style={{
                  backgroundColor: isActive ? 'var(--color-surface-container-high)' : 'var(--color-surface-container)',
                  borderColor: isActive ? 'var(--color-primary)' : 'var(--color-outline-variant)',
                  borderWidth: isActive ? '2px' : '1px',
                }}
              >
                {isActive && (
                  <span
                    className="absolute top-1.5 right-1.5 w-4 h-4 rounded-full flex items-center justify-center"
                    style={{ backgroundColor: 'var(--color-primary)', color: 'var(--color-on-primary)' }}
                  >
                    <Check className="w-2.5 h-2.5" />
                  </span>
                )}
                <span
                  className="w-8 h-8 rounded-full border flex items-center justify-center text-sm"
                  style={{
                    backgroundColor: s.primary,
                    borderColor: 'var(--color-outline-variant)',
                    color: '#fff',
                    fontWeight: 700,
                  }}
                >
                  {s.emoji}
                </span>
                <span className="text-[10px] font-medium" style={{ color: 'var(--color-on-surface)' }}>
                  {s.label}
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

// ── Fonts Tab ────────────────────────────────────────────────────────────────
function FontsTab({ fontFamily, setFontFamily }) {
  return (
    <div className="space-y-5">
      {/* Choix de la police */}
      <div>
        <label className="text-xs font-semibold mb-2 block" style={{ color: 'var(--color-on-surface)' }}>
          Police principale
        </label>
        <p className="text-[10px] mb-3" style={{ color: 'var(--color-on-surface-variant)' }}>
          Chaque bouton est affiché dans sa propre police — la préférence est enregistrée par utilisateur.
        </p>
        <div className="grid grid-cols-2 gap-2">
          {Object.entries(FONT_STACKS).map(([key, font]) => {
            const isActive = fontFamily === key;
            return (
              <button
                key={key}
                onClick={() => setFontFamily(key)}
                className="relative flex items-center gap-2 px-3 py-2.5 rounded-xl text-sm font-medium transition-all border"
                style={{
                  fontFamily: font.family,
                  backgroundColor: isActive ? 'var(--color-primary)' : 'var(--color-surface-container)',
                  color: isActive ? 'var(--color-on-primary)' : 'var(--color-on-surface)',
                  borderColor: isActive ? 'var(--color-primary)' : 'var(--color-outline-variant)',
                }}
              >
                {isActive && (
                  <span
                    className="absolute top-1.5 right-1.5 w-4 h-4 rounded-full flex items-center justify-center"
                    style={{ backgroundColor: 'var(--color-primary)', color: 'var(--color-on-primary)' }}
                  >
                    <Check className="w-2.5 h-2.5" />
                  </span>
                )}
                <span
                  className="text-base font-bold"
                  style={{ fontFamily: font.family, fontWeight: 700 }}
                >
                  Ag
                </span>
                <span className="text-[11px]">{font.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Aperçu */}
      <div
        className="rounded-xl p-4 border"
        style={{
          backgroundColor: 'var(--color-surface-container)',
          borderColor: 'var(--color-outline-variant)',
        }}
      >
        <p className="text-xs font-semibold mb-2" style={{ color: 'var(--color-on-surface)' }}>
          Aperçu
        </p>
        <p
          className="text-[13px] leading-relaxed"
          style={{
            color: 'var(--color-on-surface)',
            fontFamily: getFontFamily(fontFamily),
          }}
        >
          Ticket #1024 — Impression réseau en panne. Une réponse automatique générée par l'IA
          attend votre validation avant envoi au demandeur.
        </p>
        <p
          className="text-[10px] mt-2"
          style={{ color: 'var(--color-on-surface-variant)', fontFamily: getFontFamily(fontFamily) }}
        >
          Demandeur : Marie K. — Créé le 05/09/2026 à 14:32 · P2 · Réseau
        </p>
        <p className="font-mono text-[10px] mt-2" style={{ color: 'var(--color-on-surface-variant)' }}>
          Les identifiants et données techniques restent en Ubuntu Mono.
        </p>
      </div>
    </div>
  );
}

// ── Layout Tab ──────────────────────────────────────────────────────────────
function LayoutTab({ layoutSettings, setLayoutSettings, applyLayoutPreset }) {
  return (
    <div className="space-y-5">
      {/* Presets */}
      <div>
        <label className="text-xs font-semibold mb-2 block" style={{ color: 'var(--color-on-surface)' }}>
          Presets
        </label>
        <div className="grid grid-cols-2 gap-2">
          {Object.entries(LAYOUT_PRESETS).map(([key, preset]) => {
            const isActive = JSON.stringify(layoutSettings) === JSON.stringify(preset);
            return (
              <button
                key={key}
                onClick={() => applyLayoutPreset(key)}
                className="flex items-center gap-2 px-3 py-2.5 rounded-xl text-xs font-medium transition-all border"
                style={{
                  backgroundColor: isActive ? 'var(--color-primary)' : 'var(--color-surface-container)',
                  color: isActive ? 'var(--color-on-primary)' : 'var(--color-on-surface)',
                  borderColor: isActive ? 'var(--color-primary)' : 'var(--color-outline-variant)',
                }}
              >
                <LayoutTemplate className="w-3.5 h-3.5" />
                {preset.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Individual toggles */}
      <div className="space-y-3">
        <label className="text-xs font-semibold block" style={{ color: 'var(--color-on-surface)' }}>
          Options
        </label>

        <LayoutToggle
          icon={layoutSettings.minSidebar ? PanelLeftClose : PanelLeft}
          label="Sidebar réduite"
          description="Icônes uniquement, expand au survol"
          value={layoutSettings.minSidebar}
          onChange={(v) => setLayoutSettings({ minSidebar: v })}
        />

        <LayoutToggle
          icon={Monitor}
          label="Header fixe"
          description="En-tête collé en haut"
          value={layoutSettings.fixedHeader}
          onChange={(v) => setLayoutSettings({ fixedHeader: v })}
        />

        <LayoutToggle
          icon={Zap}
          label="Mode compact"
          description="Espacement réduit"
          value={layoutSettings.compactMode}
          onChange={(v) => setLayoutSettings({ compactMode: v })}
        />
      </div>
    </div>
  );
}

// ── Effects Tab ─────────────────────────────────────────────────────────────
const GLOBAL_MODES = [
  { id: 'auto', label: 'Choix de chacun' },
  { id: 'on', label: 'Activé pour tous' },
  { id: 'off', label: 'Désactivé pour tous' },
];

function EffectsTab({ layoutSettings, setLayoutSettings }) {
  const reduced = useReducedMotion();
  const { user } = useAuth();
  const isSuperAdmin = user?.role === 'SUPERADMIN';

  // Préférences Nouvel An personnelles + mode global décidé par le SUPERADMIN
  const newYear = useNewYear();
  const { prefs, globalMode, globalModeLoaded, active: newYearActive } = newYear;
  const [adminLoading, setAdminLoading] = useState(false);

  const changeGlobalMode = async (mode) => {
    if (!isSuperAdmin || adminLoading || mode === globalMode) return;
    setAdminLoading(true);
    try {
      await api.patch('/system-settings/new-year', { newYearGlobalMode: mode });
      // Recharge useNewYear dans tous les composants abonnés de cet onglet
      window.dispatchEvent(new Event('newyear-global-changed'));
      toast.success(
        mode === 'on'
          ? 'Décor de Nouvel An activé pour tous les utilisateurs'
          : mode === 'off'
            ? 'Décor de Nouvel An désactivé pour tous les utilisateurs'
            : 'Chaque utilisateur choisit son décor de Nouvel An'
      );
    } catch (err) {
      toast.error(err?.response?.data?.error || 'Impossible de modifier le réglage global du décor');
    } finally {
      setAdminLoading(false);
    }
  };

  const toggleNewYear = () => {
    if (globalMode !== 'auto') return;
    writeNewYearPrefs({ active: !prefs.active });
  };

  const isGloballyForced = globalMode !== 'auto';

  return (
    <div className="space-y-5">
      {/* ── Options animations normales ── */}
      <div className="space-y-3">
        <label className="text-xs font-semibold block" style={{ color: 'var(--color-on-surface)' }}>
          Animations
        </label>

        <LayoutToggle
          icon={Sparkles}
          label="Animations"
          description="Transitions & micro-interactions"
          value={layoutSettings.animations}
          onChange={(v) => setLayoutSettings({ animations: v })}
        />

        <LayoutToggle
          icon={MousePointer2}
          label="Cursor glow"
          description="Lueur qui suit le curseur"
          value={layoutSettings.cursorGlow}
          onChange={(v) => setLayoutSettings({ cursorGlow: v })}
        />
      </div>

      {/* ── Séparateur ── */}
      <div className="border-t" style={{ borderColor: 'var(--color-outline-variant)' }} />

      {/* ── Section Nouvel An — toujours visible ── */}
      <div className="space-y-3">
        <label className="text-xs font-semibold flex items-center gap-1.5" style={{ color: 'var(--color-on-surface)' }}>
          <PartyPopper className="w-3.5 h-3.5 text-amber-500" />
          Décor de Nouvel An
        </label>

        {/* ── Bloc global : réservé strictement au SUPERADMIN ── */}
        {isSuperAdmin && (
          <div
            className="p-3 rounded-xl border space-y-2.5"
            style={{
              backgroundColor: globalMode !== 'auto' ? 'rgba(251,191,36,0.06)' : 'var(--color-surface-container)',
              borderColor: globalMode !== 'auto' ? '#f59e0b' : 'var(--color-outline-variant)',
            }}
          >
            <div className="flex items-center gap-2.5">
              <Globe className="w-4 h-4 flex-shrink-0" style={{ color: globalMode !== 'auto' ? '#f59e0b' : 'var(--color-on-surface-variant)' }} />
              <div>
                <p className="text-xs font-semibold" style={{ color: 'var(--color-on-surface)' }}>
                  Décor pour tous les utilisateurs
                </p>
                <p className="text-[10px]" style={{ color: 'var(--color-on-surface-variant)' }}>
                  Réglage global réservé au super-administrateur.
                </p>
              </div>
            </div>
            <div className="grid grid-cols-3 gap-1.5">
              {GLOBAL_MODES.map((m) => {
                const selected = globalMode === m.id;
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => changeGlobalMode(m.id)}
                    disabled={adminLoading || !globalModeLoaded}
                    className={`px-2 py-2 rounded-lg text-[10px] font-semibold border transition-all cursor-pointer disabled:opacity-50 ${
                      selected
                        ? 'bg-amber-400/20 border-amber-500 text-amber-700 dark:text-amber-300'
                        : 'border-outline-variant text-on-surface-variant hover:bg-surface-container-high'
                    }`}
                  >
                    {m.label}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Toggle principal personnel */}
        <div
          className="flex items-center justify-between p-3 rounded-xl border"
          style={{
            backgroundColor: 'var(--color-surface-container)',
            borderColor: newYearActive ? '#f59e0b' : 'var(--color-outline-variant)',
            opacity: isGloballyForced ? 0.75 : 1,
          }}
        >
          <div>
            <p className="text-xs font-semibold" style={{ color: 'var(--color-on-surface)' }}>
              Activer le décor de Nouvel An
            </p>
            <p className="text-[10px]" style={{ color: 'var(--color-on-surface-variant)' }}>
              {globalMode === 'on'
                ? 'Activé pour tous les utilisateurs par le super-administrateur.'
                : globalMode === 'off'
                  ? 'Désactivé pour tous les utilisateurs par le super-administrateur.'
                  : 'Feux d\'artifice, confettis et étoiles scintillantes.'}
            </p>
          </div>
          <button
            onClick={toggleNewYear}
            disabled={isGloballyForced}
            className={`relative w-11 h-6 rounded-full transition-colors duration-300 ${isGloballyForced ? 'cursor-not-allowed' : 'cursor-pointer'} ${newYearActive ? 'bg-amber-400' : 'bg-surface-container-high'}`}
            style={{ boxShadow: newYearActive ? '0 0 10px rgba(251,191,36,0.4)' : 'none' }}
          >
            <span
              className={`absolute top-1 left-1 w-5 h-5 rounded-full bg-white shadow transition-transform duration-300 ${newYearActive ? 'translate-x-5' : 'translate-x-0'}`}
            />
          </button>
        </div>

        {/* Options Nouvel An détaillées — visibles uniquement si actif */}
        {newYearActive && !reduced && (
          <div
            className="rounded-xl border p-4 space-y-4"
            style={{
              backgroundColor: 'var(--color-surface-container)',
              borderColor: 'var(--color-outline-variant)',
            }}
          >
            {/* Couleur */}
            <div>
              <label className="text-xs font-semibold block mb-2" style={{ color: 'var(--color-on-surface)' }}>
                Couleur du thème
              </label>
              <div className="flex gap-2 flex-wrap">
                {['#F2C572', '#E5B266', '#FF9DBE', '#8FB6FF', '#B39DFF', '#7FE0C4'].map((c) => (
                  <button
                    key={c}
                    onClick={() => writeNewYearPrefs({ color: c })}
                    className={`w-7 h-7 rounded-full transition-transform hover:scale-110 cursor-pointer ${(prefs?.color ?? newYear.color) === c ? 'ring-2 ring-offset-1 ring-on-surface' : ''}`}
                    style={{ backgroundColor: c }}
                  />
                ))}
              </div>
            </div>

            {/* Vitesse */}
            <div>
              <label className="text-xs font-semibold block mb-2" style={{ color: 'var(--color-on-surface)' }}>
                Vitesse des animations
              </label>
              <input
                type="range"
                min={0.3}
                max={3}
                step={0.1}
                value={prefs?.speed ?? 1}
                onChange={(e) => writeNewYearPrefs({ speed: Number(e.target.value) })}
                className="w-full accent-primary"
              />
              <div className="flex justify-between text-[10px]" style={{ color: 'var(--color-on-surface-variant)' }}>
                <span>Lent</span>
                <span>Normal</span>
                <span>Rapide</span>
              </div>
            </div>

            {/* Décorations */}
            <LayoutToggle
              icon={Sparkles}
              label="Feux d'artifice"
              description="Bouquets colorés en plein écran"
              value={prefs?.fireworks !== false}
              onChange={(v) => writeNewYearPrefs({ fireworks: v })}
            />

            <LayoutToggle
              icon={PartyPopper}
              label="Pluie de confettis"
              description="Confettis dorés et colorés qui tombent"
              value={prefs?.confetti !== false}
              onChange={(v) => writeNewYearPrefs({ confetti: v })}
            />

            <LayoutToggle
              icon={Star}
              label="Étoiles scintillantes"
              description="Ciel étoilé et étoiles animées"
              value={prefs?.stars !== false}
              onChange={(v) => writeNewYearPrefs({ stars: v })}
            />

            <LayoutToggle
              icon={Moon}
              label="Ambiance nocturne"
              description="Fond bleu nuit et ciel étoilé renforcé"
              value={!!prefs?.nightMode}
              onChange={(v) => writeNewYearPrefs({ nightMode: v })}
            />

            <LayoutToggle
              icon={Palette}
              label="Palette dorée"
              description="Accents or et bleu nuit sur l'interface"
              value={!!prefs?.palette}
              onChange={(v) => writeNewYearPrefs({ palette: v })}
            />
          </div>
        )}
      </div>

      {/* ── Preview ── */}
      <div
        className="rounded-xl p-4 border"
        style={{
          backgroundColor: 'var(--color-surface-container)',
          borderColor: 'var(--color-outline-variant)',
        }}
      >
        <p className="text-xs font-semibold mb-2" style={{ color: 'var(--color-on-surface)' }}>
          Aperçu
        </p>
        <p className="text-[11px] leading-relaxed" style={{ color: 'var(--color-on-surface-variant)' }}>
          Les animations contrôlent les transitions de page, les effets hover et les micro-interactions.
          Le cursor glow ajoute une lueur subtile qui suit le curseur sur les pages principales.
        </p>
      </div>
    </div>
  );
}

// ── Layout Toggle ───────────────────────────────────────────────────────────
function LayoutToggle({ icon: Icon, label, description, value, onChange }) {
  return (
    <div
      className="flex items-center justify-between p-3 rounded-xl border transition-all"
      style={{
        backgroundColor: 'var(--color-surface-container)',
        borderColor: 'var(--color-outline-variant)',
      }}
    >
      <div className="flex items-center gap-2.5">
        <Icon className="w-4 h-4" style={{ color: 'var(--color-on-surface-variant)' }} />
        <div>
          <span className="text-xs font-semibold" style={{ color: 'var(--color-on-surface)' }}>{label}</span>
          <p className="text-[10px]" style={{ color: 'var(--color-on-surface-variant)' }}>{description}</p>
        </div>
      </div>
      <button
        onClick={() => onChange(!value)}
        className="relative w-10 h-5 rounded-full transition-colors"
        style={{
          backgroundColor: value ? 'var(--color-primary)' : 'var(--color-outline-variant)',
        }}
      >
        <span
          className="absolute top-0.5 w-4 h-4 rounded-full transition-transform bg-white shadow-sm"
          style={{ left: value ? '22px' : '2px' }}
        />
      </button>
    </div>
  );
}
