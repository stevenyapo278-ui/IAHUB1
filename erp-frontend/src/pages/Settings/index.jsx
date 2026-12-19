import { useSearchParams } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { useAuth } from '../../context/AuthContext';
import { useTheme } from '../../context/ThemeContext';
import { hasPermission } from '../../utils/permissions';
import AiProvidersTab from './AiProvidersTab';
import EmailAccountsTab from './EmailAccountsTab';
import OtherApisTab from './OtherApisTab';
import AutomationTab from './AutomationTab';
import ScheduledTasksTab from './ScheduledTasksTab';
import AdvancedTab from './AdvancedTab';
import TemplatesTab from './TemplatesTab';
import RequestTypesTab from './RequestTypesTab';
import CustomFieldsTab from './CustomFieldsTab';
import EmailNotificationsTab from './EmailNotificationsTab';
import NavigationTab from './NavigationTab';
import PageShell from '../../components/PageShell';
import { Settings as SettingsIcon, Cpu, Mail, Zap, Globe, Sliders, FileText, ListChecks, Bell, LayoutGrid, Palette, KeyRound, ClipboardList, CalendarClock } from 'lucide-react';
import AppearanceTab from './AppearanceTab';
import ApiTab from './ApiTab';

const BASE_TABS = [
  { id: 'ai', label: 'Intelligence Artificielle', desc: 'Fournisseurs, modèles et clés API Gemini', icon: Cpu, permission: 'settings.ai' },
  { id: 'email', label: 'Comptes Emails', desc: 'Outlook, Microsoft 365, IMAP / SMTP', icon: Mail, permission: 'settings.email' },
  { id: 'other', label: 'Autres intégrations', desc: 'Services & APIs, Supabase et webhooks n8n', icon: Globe, permission: 'settings.integrations' },
  { id: 'automation', label: 'Automatisation', desc: 'Relances, intelligence IA & triage', icon: Zap, permission: 'automation.manage' },
  { id: 'scheduled-tasks', label: 'Tâches planifiées', desc: 'Envois automatiques d\'extractions de tickets', icon: CalendarClock, permission: 'automation.manage' },
  { id: 'notifications', label: 'Notifications', desc: 'Contenus des emails, toggles, récapitulatif, sons', icon: Bell, permission: 'automation.manage' },
  { id: 'templates', label: 'Modèles de tickets', desc: 'Modèles réutilisables + champs du formulaire des demandes de reporting', icon: FileText, permission: 'tickets.assign' },
  { id: 'requests', label: 'Types de demande', desc: 'Types de demande proposés dans la rubrique « Demandes »', icon: ClipboardList, permission: 'tickets.assign' },
  { id: 'custom-fields', label: 'Champs personnalisés', desc: 'Champs dynamiques par catégorie', icon: ListChecks, permission: 'tickets.manage' },
];

export default function Settings() {
  const { theme } = useTheme();
  const isDark = theme === 'dark';
  const { user } = useAuth();

  const visibleBaseTabs = BASE_TABS.filter((tab) => hasPermission(user, tab.permission, ['ADMIN']));
  const TABS =
    user?.role === 'SUPERADMIN'
      ? [...visibleBaseTabs,   { id: 'appearance', label: 'Apparence', desc: 'Thème de la page de connexion & favicon', icon: Palette }, { id: 'navigation', label: 'Navigation', desc: 'Visibilité de la barre latérale par rôle', icon: LayoutGrid },             { id: 'api', label: 'API & exports', desc: 'Comptes API : liste JSON et exports de tickets', icon: KeyRound }, { id: 'advanced', label: 'Avancé', desc: 'Configuration système & fréquences', icon: Sliders }]
      : visibleBaseTabs;
  const TAB_IDS = TABS.map((t) => t.id);

  const [searchParams, setSearchParams] = useSearchParams();
  const tabParam = searchParams.get('tab');
  const activeTab = TAB_IDS.includes(tabParam) ? tabParam : TAB_IDS[0];

  function setActiveTab(id) {
    setSearchParams({ tab: id });
  }

  const tabVariants = {
    hidden: { opacity: 1 },
    visible: { opacity: 1 },
    exit: { opacity: 1 },
  };

  return (
    <PageShell
      icon={SettingsIcon}
      iconColor="text-amber-400"
      title="Paramètres Système"
      subtitle="Configuration globale, automatisations & clés d'intégrations"
      actions={
        <div className="flex flex-col items-center gap-1.5">
          <div className="flex items-center gap-1.5 p-1 rounded-2xl bg-surface-container border border-outline-variant/30 overflow-x-auto no-scrollbar">
            {visibleBaseTabs.map((tab) => {
              const isActive = activeTab === tab.id;
              const IconComp = tab.icon;
              return (
                <button
                  key={tab.id}
                  onClick={() => setActiveTab(tab.id)}
                  className={`flex items-center gap-2 px-3 py-1.5 rounded-xl text-xs font-bold transition-all whitespace-nowrap ${
                    isActive
                      ? 'btn-primary'
                      : 'text-on-surface-variant hover:text-on-surface hover:bg-surface-container-high'
                  }`}
                  style={isActive ? { padding: '0.375rem 0.75rem' } : undefined}
                >
                  <IconComp className="w-3.5 h-3.5" />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>
          {user?.role === 'SUPERADMIN' && (
            <div className="flex items-center gap-1.5 p-1 rounded-2xl bg-surface-container border border-outline-variant/30 overflow-x-auto no-scrollbar">
              {TABS.slice(visibleBaseTabs.length).map((tab) => {
                const isActive = activeTab === tab.id;
                const IconComp = tab.icon;
                return (
                  <button
                    key={tab.id}
                    onClick={() => setActiveTab(tab.id)}
                    className={`flex items-center gap-2 px-3 py-1.5 rounded-xl text-xs font-bold transition-all whitespace-nowrap ${
                      isActive
                        ? 'btn-primary'
                        : 'text-on-surface-variant hover:text-on-surface hover:bg-surface-container-high'
                    }`}
                    style={isActive ? { padding: '0.375rem 0.75rem' } : undefined}
                  >
                    <IconComp className="w-3.5 h-3.5" />
                    <span>{tab.label}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      }
    >
      <AnimatePresence mode="wait">
        <motion.div
          key={activeTab}
          variants={tabVariants}
          initial="hidden"
          animate="visible"
          exit="exit"
          className="space-y-6"
        >
          {/* Tab Header Sub-bar */}
          <div className="p-4 rounded-2xl border border-outline-variant/30 bg-surface-container-lowest flex items-start gap-3">
            <div className="p-2 rounded-xl bg-amber-500/10 border border-amber-500/20 text-amber-400 shrink-0">
              {(() => {
                const ActiveIcon = TABS.find(t => t.id === activeTab)?.icon;
                return ActiveIcon ? <ActiveIcon className="w-5 h-5" /> : null;
              })()}
            </div>
            <div>
              <h2 className="text-sm font-bold text-on-surface">
                {TABS.find(t => t.id === activeTab)?.label}
              </h2>
              <p className="text-xs text-on-surface-variant mt-0.5 leading-relaxed">
                {activeTab === 'ai' && "Configurez les fournisseurs d'IA, leurs modèles, et les clés API associées (rotation de clés, Gemini)."}
                {activeTab === 'email' && "Configurez les boîtes mail utilisées pour la réception/réponse aux tickets (Outlook / M365, IMAP/SMTP)."}
                {activeTab === 'other' && "Gérez les services externes (Supabase, APIs) et connectez des webhooks n8n."}
                {activeTab === 'automation' && "Configurez l'intelligence IA de triage, les relances automatiques et la clôture de tickets."}
                {activeTab === 'scheduled-tasks' && "Programmez l'envoi automatique d'extractions de tickets par email : une seule fois ou de façon récurrente (intervalle, jour, semaine, mois)."}
                {activeTab === 'notifications' && "Personnalisez le contenu de chaque email (accusé, signature, gabarits), puis gérez les toggles par type, le récapitulatif, le navigateur et les sons."}
                {activeTab === 'templates' && "Modèles de tickets réutilisables par l'équipe, et configuration des sections/champs des demandes de reporting."}
                {activeTab === 'requests' && "Créez les types de demande (champs, affectation automatique du ticket, validation hiérarchique) proposés aux utilisateurs dans la rubrique « Demandes »."}
                {activeTab === 'custom-fields' && "Définissez des champs personnalisés rendus à la création d'un ticket selon la catégorie."}
                {activeTab === 'appearance' && "Gérez l'apparence de la page de connexion (rotation quotidienne, thème fixe ou aléatoire) et la favicon de l'onglet (réservé SUPERADMIN)."}
                {activeTab === 'navigation' && "Configurez quels éléments de navigation chaque rôle peut voir dans la barre latérale."}
                {activeTab === 'api' && "Créez des comptes API (clés machine-à-machine) pour qu'une autre application web puisse lire la liste des tickets en JSON et lancer des exports sans compte utilisateur."}
                {activeTab === 'advanced' && "Réglages système avancés réservés au super-administrateur (intervalles de sync, durées de rétention)."}
              </p>
            </div>
          </div>

          {/* Tab Component Content */}
          <div className="bg-surface-container-lowest rounded-2xl border border-outline-variant/30 p-6 shadow-sm">
            {activeTab === 'ai' && <AiProvidersTab />}
            {activeTab === 'email' && <EmailAccountsTab />}
            {activeTab === 'other' && <OtherApisTab />}
            {activeTab === 'automation' && <AutomationTab />}
            {activeTab === 'scheduled-tasks' && <ScheduledTasksTab />}
            {activeTab === 'notifications' && <EmailNotificationsTab />}
            {activeTab === 'templates' && <TemplatesTab />}
            {activeTab === 'requests' && <RequestTypesTab />}
            {activeTab === 'custom-fields' && <CustomFieldsTab />}
            {activeTab === 'appearance' && user?.role === 'SUPERADMIN' && <AppearanceTab />}
            {activeTab === 'navigation' && user?.role === 'SUPERADMIN' && <NavigationTab />}
            {activeTab === 'api' && user?.role === 'SUPERADMIN' && <ApiTab />}
            {activeTab === 'advanced' && user?.role === 'SUPERADMIN' && <AdvancedTab />}
          </div>
        </motion.div>
      </AnimatePresence>
    </PageShell>
  );
}
