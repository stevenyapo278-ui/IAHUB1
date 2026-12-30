import { useState, useEffect, useRef, useCallback, useMemo, lazy, Suspense } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { motion } from 'framer-motion';
import MarieLoader from '../components/MarieLoader';
import {
  LayoutDashboard,
  Ticket,
  Users,
  Inbox,
  BookOpen,
  Activity,
  MailCheck,
  BrainCircuit,
  FileText,
  User,
  ShieldCheck,
  Terminal,
  Settings,
  History,
  ShieldAlert,
  LogOut,
  Search,
  Bell,
  Sun,
  Moon,
  Bot,
  Sparkles,
  MapPin,
  Tag,
  Boxes,
  ChevronRight,
  ChevronDown,
  Gauge,
  TrendingUp,
  AlertTriangle,
  Palette,
  Settings2,
  Monitor,
  UserCircle,
  Menu,
  X,
  Coins,
  ClipboardList,
  ClipboardCheck,
  Route as RouteIcon,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { toast } from 'sonner';
import api from '../api/client';
import { useTheme } from '../context/ThemeContext';
import { hasPermission } from '../utils/permissions';
import ForcePasswordChange from '../components/ForcePasswordChange';
import AccountModal from '../components/AccountModal';
import WhatsNewModal from '../components/WhatsNewModal';
import { useAppVersion } from '../hooks/useAppVersion';
import { resolveAvatarUrl } from '../components/UserAvatar';
import ConfirmDialog from '../components/ConfirmDialog';
import GlobalSearch from '../components/GlobalSearch';
import PageTransition from '../components/PageTransition';
import { preloadRoute, preloadRoutes, canPrefetchRoutes } from '../routes/preload';
import NotificationPanel from '../components/NotificationPanel';
import FloatingDock from '../components/FloatingDock';
import LayoutSettings from '../components/LayoutSettings';
import CustomizerDrawer from '../components/CustomizerDrawer';
import CursorGlow from '../components/CursorGlow';
import AnimatedBackground from '../components/AnimatedBackground';
import { SidebarSparkles } from '../components/NewYearEffects';
import { useNewYear } from '../hooks/useNewYear';
import Tooltip from '../components/ui/tooltip';
import { useNotifications } from '../context/NotificationContext';
import { useUserPreferences } from '../context/UserPreferencesContext';
import { useSocket } from '../context/SocketContext';
import { saveSessionLocation } from '../utils/sessionLocation';
import useSystemSettings from '../hooks/useSystemSettings';
import DEFAULT_VISIBILITY from '../config/navigationDefaults';

// ChatWidget est chargé à la demande : il tire Recharts (~390 Ko) via son graphique,
// on ne l'inclut donc pas dans le bundle initial de l'application.
const ChatWidget = lazy(() => import('../components/ChatWidget'));

const platformItems = [
  { to: '/', label: 'Dashboard', icon: LayoutDashboard, color: 'text-amber-400', end: true, permission: null },
  { to: '/portal', label: 'Portail', icon: Monitor, color: 'text-teal-400', permission: null },
  { to: '/chat', label: 'MARIE IA', icon: Bot, color: 'text-blue-400', permission: null },
  { to: '/tickets', label: 'Tickets', icon: Ticket, color: 'text-gold-400', permission: null },
  { to: '/problems', label: 'Problèmes', icon: AlertTriangle, color: 'text-amber-400', permission: 'problems.manage', fallbackRoles: ['ADMIN', 'HOTLINE'] },
  { to: '/email-drafts', label: 'Centre de Validation', icon: MailCheck, color: 'text-amber-400', permission: 'emaildrafts.manage', fallbackRoles: ['ADMIN', 'HOTLINE', 'TECHNICIAN'] },
  { to: '/inbox', label: 'Boîte mail', icon: Inbox, color: 'text-sky-400', permission: 'inbox.sync', fallbackRoles: ['ADMIN', 'HOTLINE', 'TECHNICIAN'] },
  { to: '/knowledge-base', label: 'Base de connaissances', icon: BookOpen, color: 'text-purple-400', permission: null },
  { to: '/demandes', label: 'Demandes', icon: ClipboardList, color: 'text-emerald-400', permission: null },
  { to: '/validations', label: 'Validations', icon: ClipboardCheck, color: 'text-teal-400', permission: null },
  { to: '/ticket-evolution', label: 'Évolution tickets', icon: TrendingUp, color: 'text-cyan-400', permission: 'aiweeklyreports.manage', fallbackRoles: ['ADMIN', 'TECHNICIAN', 'HOTLINE'] },
];

const orgItems = [
  { to: '/teams', label: 'Équipes', icon: Users, color: 'text-emerald-400', permission: 'teams.manage', fallbackRoles: ['ADMIN'] },
  { to: '/users', label: 'Utilisateurs', icon: User, color: 'text-emerald-400', permission: 'users.manage', fallbackRoles: ['ADMIN'] },
  { to: '/technician-stats', label: 'Perf. techniciens', icon: Gauge, color: 'text-orange-400', permission: 'aiweeklyreports.manage', fallbackRoles: ['ADMIN', 'HOTLINE', 'TECHNICIAN'] },
  { to: '/sla-analyses', label: 'Analyses SLA', icon: BrainCircuit, color: 'text-violet-400', permission: 'aiweeklyreports.manage', fallbackRoles: ['ADMIN', 'HOTLINE', 'TECHNICIAN'] },
  { to: '/skills', label: 'Compétences', icon: BrainCircuit, color: 'text-teal-400', permission: 'settings.ai', fallbackRoles: ['ADMIN'] },
  { to: '/categories', label: 'Catégories', icon: Tag, color: 'text-gold-400', permission: 'tickets.manage', fallbackRoles: ['ADMIN', 'HOTLINE', 'TECHNICIAN'] },
  { to: '/locations', label: 'Lieux', icon: MapPin, color: 'text-amber-400', permission: 'locations.manage', fallbackRoles: ['ADMIN', 'HOTLINE'] },
  { to: '/sorties', label: 'Sorties', icon: RouteIcon, color: 'text-emerald-400', permission: null, fallbackRoles: ['ADMIN', 'HOTLINE', 'TECHNICIAN'] },
  { to: '/assets', label: 'Inventaire', icon: Boxes, color: 'text-blue-400', permission: null },
];

const systemItems = [
  { to: '/ai-weekly-reports', label: 'Apprentissage IA', icon: BrainCircuit, color: 'text-purple-400', permission: 'aiweeklyreports.manage', fallbackRoles: ['ADMIN', 'HOTLINE'] },
  { to: '/prompts', label: 'Prompts IA', icon: Terminal, color: 'text-violet-400', permission: 'prompts.manage', fallbackRoles: ['ADMIN'] },
  { to: '/chat-monitor', label: 'Monitoring Chatbot', icon: Activity, color: 'text-rose-400', permission: null, roles: ['SUPERADMIN'] },
  { to: '/ai-monitor', label: 'Consommation IA', icon: Coins, color: 'text-amber-400', permission: null, roles: ['ADMIN', 'SUPERADMIN'] },
  { to: '/permission-groups', label: 'Groupes de droits', icon: ShieldCheck, color: 'text-cyan-400', permission: 'users.manage', fallbackRoles: ['ADMIN'] },
  { to: '/settings', label: 'Paramètres', icon: Settings, color: 'text-on-surface-variant', permission: ['settings.ai', 'settings.email', 'settings.integrations', 'automation.manage'], fallbackRoles: ['ADMIN'] },
  { to: '/documentation', label: 'Documentation', icon: FileText, color: 'text-blue-400', permission: null },
  { to: '/logs', label: 'Journal & Audit', icon: History, color: 'text-rose-400', permission: null, roles: ['ADMIN', 'SUPERADMIN', 'HOTLINE', 'TECHNICIAN'] },
];

// Sous-groupes repliables de la sidebar (par grande section). Un sous-groupe
// s'ouvre automatiquement quand la page active y figure ; l'état replié est
// mémorisé par navigateur (localStorage sidebarGroupsCollapsed).
const NAV_GROUPS = {
  Plateforme: [
    { id: 'pilotage', label: 'Pilotage', paths: ['/', '/ticket-evolution'] },
    { id: 'support', label: 'Support', paths: ['/tickets', '/demandes', '/validations', '/email-drafts', '/inbox'] },
    { id: 'assistance', label: 'Assistance', paths: ['/chat', '/knowledge-base', '/problems', '/portal'] },
  ],
  Organisation: [
    { id: 'ressources', label: 'Ressources', paths: ['/teams', '/users', '/skills', '/categories'] },
    { id: 'terrain', label: 'Terrain', paths: ['/locations', '/sorties', '/assets'] },
    { id: 'performance', label: 'Performance', paths: ['/technician-stats', '/sla-analyses'] },
  ],
  Administration: [
    { id: 'ia', label: 'IA', paths: ['/ai-weekly-reports', '/prompts', '/ai-monitor', '/chat-monitor'] },
    { id: 'systeme', label: 'Système', paths: ['/permission-groups', '/settings', '/documentation', '/logs', '/audit'] },
  ],
};

// Répartit les éléments visibles dans leurs sous-groupes ; tout élément non
// listé atterrit dans un sous-groupe « Autres » pour ne jamais disparaître.
function groupNavItems(items, groups) {
  const byPath = new Map(items.map((item) => [item.to, item]));
  const used = new Set();
  const result = groups.map((group) => {
    const grouped = group.paths.map((path) => byPath.get(path)).filter(Boolean);
    grouped.forEach((item) => used.add(item.to));
    return { id: group.id, label: group.label, items: grouped };
  }).filter((group) => group.items.length > 0);
  const rest = items.filter((item) => !used.has(item.to));
  if (rest.length > 0) result.push({ id: 'autres', label: 'Autres', items: rest });
  return result;
}

function getPageBreadcrumb(pathname) {
  const allItems = [...platformItems, ...orgItems, ...systemItems];
  const item = allItems.find((i) => i.to === pathname || (i.to !== '/' && pathname.startsWith(i.to)));
  if (!item) {
    // Les deux sous-pages du menu « Demandes » (reporting / accès) partagent le
    // même fil d'Ariane que le hub.
    if (['/demandes', '/requests', '/form-request'].some((p) => pathname === p || pathname.startsWith(`${p}/`))) {
      return { section: 'Plateforme', label: 'Demandes', icon: ClipboardList, color: 'text-emerald-400' };
    }
    if (pathname.startsWith('/tickets/')) {
      return { section: 'Plateforme', label: 'Détail Ticket', icon: Ticket, color: 'text-amber-400' };
    }
      return { section: 'IA Hub', label: 'Dashboard', icon: LayoutDashboard, color: 'text-primary' };
  }
  let section = 'Plateforme';
  if (orgItems.some((i) => i.to === item.to)) section = 'Organisation';
  if (systemItems.some((i) => i.to === item.to)) section = 'Administration';
  return { section, label: item.label, icon: item.icon, color: item.color };
}

export default function MainLayout() {
  const { user, logout, switchRole } = useAuth();
  const { theme, toggleTheme, layoutSettings } = useTheme();
  const navigate = useNavigate();
  const location = useLocation();
  const { settings: systemSettings, loading: settingsLoading } = useSystemSettings();

  // Version publiée de la plateforme (journal des nouveautés)
  const appVersion = useAppVersion();

  // Décor de Nouvel An : source unique (préférence locale + mode global SUPERADMIN)
  const newYear = useNewYear();

  // Photo de profil : chemin relatif /uploads/… résolu contre l'origine de l'API
  const sidebarAvatarSrc = resolveAvatarUrl(user?.avatarUrl);

  const { unreadCount } = useNotifications();
  const [showLogoutConfirm, setShowLogoutConfirm] = useState(false);
  const [showOrgMenu, setShowOrgMenu] = useState(false);
  const [showSystemMenu, setShowSystemMenu] = useState(false);
  const [showUserMenu, setShowUserMenu] = useState(false);
  const [showNotifications, setShowNotifications] = useState(false);
  const [showAccountModal, setShowAccountModal] = useState(false);
  const [showLayoutSettings, setShowLayoutSettings] = useState(false);
  const [showCustomizer, setShowCustomizer] = useState(false);
  const [sidebarHovered, setSidebarHovered] = useState(false);
  // Tiroir mobile : sidebar en overlay sous 768px (hamburger dans la topbar)
  const [mobileOpen, setMobileOpen] = useState(false);
  const isMobileViewport = () => typeof window !== 'undefined' && window.matchMedia('(max-width: 767px)').matches;
  // Ouverte par défaut pour tous les utilisateurs ; seuls ceux qui l'ont
  // explicitement repliée ('false') la retrouvent compacte. Le repli reste
  // possible à tout moment avec le bouton du logo.
  const [sidebarPinned, setSidebarPinned] = useState(() => {
    try { return localStorage.getItem('sidebarPinned') !== 'false'; } catch { return true; }
  });
  const [collapsedGroups, setCollapsedGroups] = useState(() => {
    try { return JSON.parse(localStorage.getItem('sidebarGroupsCollapsed') || '{}') || {}; } catch { return {}; }
  });
  const socket = useSocket();
  const [badgeCounts, setBadgeCounts] = useState({ tickets: 0, drafts: 0, validation: 0, inbox: 0 });
  const sidebarRef = useRef(null);
  const userMenuRef = useRef(null);
  const notifBtnRef = useRef(null);

  useEffect(() => {
    if (!user) return undefined;

    function fetchSidebarBadges() {
      // Onglet masqué : inutile de consommer réseau et CPU pour des compteurs invisibles.
      if (document.visibilityState === 'hidden') return;
      Promise.all([
        api.get('/tickets?status=NOT_CLOSED&limit=1').catch(() => null),
        api.get('/tickets/pending-approval?limit=1').catch(() => null),
        api.get('/dashboard/pending-ai-drafts').catch(() => null),
        api.get('/knowledge/drafts').catch(() => null),
        api.get('/inbox/counts').catch(() => null),
        api.get('/dashboard/reply-suggestions-count').catch(() => null),
      ]).then(([ticketsRes, pendingTicketsRes, draftsRes, knowledgeRes, inboxRes, replyRes]) => {
        const activeTicketsTotal = ticketsRes?.data?.total || 0;

        const pendingTicketsCount = typeof pendingTicketsRes?.data?.total === 'number'
          ? pendingTicketsRes.data.total
          : Array.isArray(pendingTicketsRes?.data?.items)
          ? pendingTicketsRes.data.items.length
          : Array.isArray(pendingTicketsRes?.data)
          ? pendingTicketsRes.data.length
          : 0;

        // La réponse est un objet paginé { items, total, ... } : lire .length sur data
        // donnait toujours 0 (badge muet pour « Réponses IA »).
        const pendingDraftsCount = typeof draftsRes?.data?.total === 'number'
          ? draftsRes.data.total
          : Array.isArray(draftsRes?.data?.items)
          ? draftsRes.data.items.length
          : Array.isArray(draftsRes?.data)
          ? draftsRes.data.length
          : 0;
        const pendingKnowledgeCount = Array.isArray(knowledgeRes?.data) ? knowledgeRes.data.length : 0;
        const replySuggestionsCount = replyRes?.data?.count || 0;

        const validationTotal = pendingTicketsCount + pendingDraftsCount + pendingKnowledgeCount + replySuggestionsCount;
        const unreadInboxCount = inboxRes?.data?.unread || 0;

        setBadgeCounts({
          tickets: activeTicketsTotal,
          drafts: pendingDraftsCount,
          validation: validationTotal,
          inbox: unreadInboxCount,
        });
      });
    }

    // Les événements Socket.IO arrivent souvent en rafale (sync GLPI, import) :
    // un seul rafraîchissement groupé remplace N appels de 6 requêtes chacun.
    let refreshTimer = null;
    function scheduleFetchSidebarBadges(delay = 350) {
      if (document.visibilityState === 'hidden') return;
      if (refreshTimer) clearTimeout(refreshTimer);
      refreshTimer = setTimeout(() => {
        refreshTimer = null;
        fetchSidebarBadges();
      }, delay);
    }
    const onSidebarRefresh = () => scheduleFetchSidebarBadges(200);
    const onSocketBadgeEvent = () => scheduleFetchSidebarBadges(400);
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') scheduleFetchSidebarBadges(50);
    };

    fetchSidebarBadges();
    const interval = setInterval(fetchSidebarBadges, 30000);
    window.addEventListener('sidebar:refresh-badges', onSidebarRefresh);
    document.addEventListener('visibilitychange', onVisibilityChange);

    if (socket) {
      socket.on('ticket_created', onSocketBadgeEvent);
      socket.on('ticket_updated', onSocketBadgeEvent);
      socket.on('ticket_reply_suggestion', onSocketBadgeEvent);
      socket.on('email_received', onSocketBadgeEvent);
      socket.on('email_updated', onSocketBadgeEvent);
      // Nouvelle réponse IA en attente de validation → le compteur doit bouger rapidement
      socket.on('ai_draft_created', onSocketBadgeEvent);
    }

    return () => {
      clearInterval(interval);
      if (refreshTimer) clearTimeout(refreshTimer);
      window.removeEventListener('sidebar:refresh-badges', onSidebarRefresh);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      if (socket) {
        socket.off('ticket_created', onSocketBadgeEvent);
        socket.off('ticket_updated', onSocketBadgeEvent);
        socket.off('ticket_reply_suggestion', onSocketBadgeEvent);
        socket.off('email_received', onSocketBadgeEvent);
        socket.off('email_updated', onSocketBadgeEvent);
        socket.off('ai_draft_created', onSocketBadgeEvent);
      }
    };
  }, [user, socket]);

  // ── Préchargement opportuniste des pages les plus consultées ──────────────
  // Après le premier rendu, quand le navigateur est inactif, on télécharge les
  // chunks des pages chaudes pour que le premier clic soit instantané. Aucun
  // préchargement sur les connexions bridées / mode économie de données.
  useEffect(() => {
    if (!canPrefetchRoutes()) return undefined;
    const run = () => {
      const current = window.location.pathname;
      const hot = ['/tickets', '/inbox', '/email-drafts', '/knowledge-base']
        .filter((path) => path !== current);
      preloadRoutes(hot);
    };
    if (typeof window.requestIdleCallback === 'function') {
      const id = window.requestIdleCallback(run, { timeout: 3000 });
      return () => window.cancelIdleCallback?.(id);
    }
    const timer = setTimeout(run, 2500);
    return () => clearTimeout(timer);
  }, []);

  const toggleNotifications = useCallback(() => {
    setShowNotifications((prev) => !prev);
  }, []);

  useEffect(() => {
    function handleClickOutside(event) {
      if (userMenuRef.current && !userMenuRef.current.contains(event.target)) {
        setShowUserMenu(false);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  useEffect(() => {
    setShowOrgMenu(false);
    setShowSystemMenu(false);
    setShowUserMenu(false);
    setMobileOpen(false);
  }, [location.pathname]);

  function handleLogout() { setShowLogoutConfirm(true); }
  function confirmLogout() { logout(); navigate('/login'); }

  function triggerGlobalSearch() {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true }));
  }

  const navCfg = systemSettings?.navigationConfig;

  const filterItems = (items) => items.filter((item) => {
    // Config navigation du SUPERADMIN (Paramètres > Navigation) : prioritaire sur tout le reste.
    // Appliquée ICI pour être cohérente sur toutes les vues (sidebar étendue, dropdowns compactes,
    // badges, fil d'ariane) — pas seulement dans SidebarItem.
    const navRoles = navCfg?.[item.to];
    if (navRoles) {
      if (user?.role === 'SUPERADMIN') return true;
      return navRoles.includes(user?.role);
    }
    // Restriction par rôle explicite (roles) ou fallbackRoles — SUPERADMIN voit tout
    if (item.permission === null && (item.roles || item.fallbackRoles)) {
      if (user && user.role === 'SUPERADMIN') return true;
      const allowed = item.roles || item.fallbackRoles;
      return allowed.includes(user?.role);
    }
    if (item.permission === null) {
      // Ni permission ni rôles codés en dur → appliquer les défauts partagés
      // (Paramètres > Navigation), pour rester cohérent avec l'onglet Navigation.
      const defaultRoles = DEFAULT_VISIBILITY[item.to];
      if (defaultRoles) return defaultRoles.includes(user?.role);
      return true;
    }
    const keys = Array.isArray(item.permission) ? item.permission : [item.permission];
    return keys.some((key) => hasPermission(user, key, item.fallbackRoles));
  });

  const visiblePlatformItems = filterItems(platformItems);
  const visibleOrgItems = filterItems(orgItems);
  const visibleSystemItems = filterItems(systemItems);
  const platformGroups = groupNavItems(visiblePlatformItems, NAV_GROUPS.Plateforme);
  const orgGroups = groupNavItems(visibleOrgItems, NAV_GROUPS.Organisation);
  const systemGroups = groupNavItems(visibleSystemItems, NAV_GROUPS.Administration);

  function toggleGroup(groupId) {
    setCollapsedGroups((prev) => {
      const next = { ...prev, [groupId]: !prev[groupId] };
      try { localStorage.setItem('sidebarGroupsCollapsed', JSON.stringify(next)); } catch {}
      return next;
    });
  }

  function isItemActive(item) {
    if (item.to === '/') return location.pathname === '/';
    return location.pathname === item.to || location.pathname.startsWith(`${item.to}/`);
  }

  // Rendu des sous-groupes en sidebar dépliée : en-tête cliquable pour replier /
  // déplier, ouvert d'office si la page active est dans le groupe.
  function renderGroupedSection(groups) {
    return groups.map((group) => {
      const open = group.items.some(isItemActive) || !collapsedGroups[group.id];
      return (
        <div key={group.id} className="sidebar-subgroup">
          <button
            type="button"
            onClick={() => toggleGroup(group.id)}
            className="sidebar-subgroup-label"
            aria-expanded={open}
            title={open ? `Réduire ${group.label}` : `Ouvrir ${group.label}`}
          >
            <span className="truncate">{group.label}</span>
            <ChevronDown className={`w-3 h-3 shrink-0 transition-transform ${open ? '' : '-rotate-90'}`} />
          </button>
          {open && group.items.map((item) => {
            const count =
              item.to === '/tickets'
                ? badgeCounts.tickets
                : item.to === '/email-drafts'
                ? badgeCounts.validation
                : item.to === '/inbox'
                ? badgeCounts.inbox
                : 0;
            return (
              <SidebarItem
                key={item.to}
                item={item}
                user={user}
                isSidebarExpanded={isSidebarExpanded}
                count={count}
                navigationConfig={systemSettings?.navigationConfig}
              />
            );
          })}
        </div>
      );
    });
  }

  // Le bouton "Paramètres" (menu utilisateur) n'apparaît que si la page Paramètres est
  // visible dans la sidebar — sinon les utilisateurs sans droits n'y ont pas accès.
  const canSeeSettings = visibleSystemItems.some((item) => item.to === '/settings');

  const hasAdminAccess = visibleSystemItems.length > 0;
  const allSecondaryItems = [...visibleOrgItems, ...visibleSystemItems];
  const isInSecondarySection = allSecondaryItems.some(
    (item) => location.pathname === item.to || location.pathname.startsWith(item.to + '/')
  );
  const currentSecondaryItem = allSecondaryItems.find(
    (item) => location.pathname === item.to || location.pathname.startsWith(item.to + '/')
  );

  const prevPathRef = useRef(location.pathname);

  useEffect(() => {
    if (user) {
      saveSessionLocation(user.id, location.pathname, location.search);
    }
  }, [user, location.pathname, location.search]);

  useEffect(() => {
    prevPathRef.current = location.pathname;
  }, [location.pathname]);

  // ── Guard navigation : rediriger si la route courante n'est pas autorisée ──
  const allNavItems = [...platformItems, ...orgItems, ...systemItems];
  const navConfig = systemSettings?.navigationConfig;

  function isPathAllowed(path) {
    if (user?.role === 'SUPERADMIN') return true;
    if (navConfig && navConfig[path]) {
      return navConfig[path].includes(user?.role);
    }
    // Pas de config → vérifier les fallbackRoles / roles
    const item = allNavItems.find((i) => i.to === path);
    if (!item) return true; // route inconnue → laisser passer (ProtectedRoute gère)
    if (item.permission !== null) {
      const keys = Array.isArray(item.permission) ? item.permission : [item.permission];
      return keys.some((key) => hasPermission(user, key));
    }
    if (item.fallbackRoles || item.roles) {
      const allowed = item.roles || item.fallbackRoles;
      return allowed.includes(user?.role);
    }
    // Pas de restriction codée en dur → appliquer les défauts partagés (onglet Navigation)
    const defaultRoles = DEFAULT_VISIBILITY[path];
    if (defaultRoles) return defaultRoles.includes(user?.role);
    return true; // chemin inconnu des défauts → pas de restriction
  }

  function getFirstAllowedPath() {
    for (const item of allNavItems) {
      if (isPathAllowed(item.to)) return item.to;
    }
    return '/login';
  }

  useEffect(() => {
    if (!systemSettings || user?.role === 'SUPERADMIN') return;
    if (!isPathAllowed(location.pathname)) {
      navigate(getFirstAllowedPath(), { replace: true });
    }
  }, [location.pathname, navConfig, user?.role, JSON.stringify(user?.permissions), systemSettings]);

  const isSidebarExpanded = sidebarPinned || sidebarHovered;
  const sidebarW = isSidebarExpanded ? 256 : 80;

  const currentPage = getPageBreadcrumb(location.pathname);
  const PageIcon = currentPage.icon;

  return (
    <div className="flex h-screen overflow-hidden relative" style={{ backgroundColor: 'var(--color-background)' }}>
      <AnimatedBackground />
      <a href="#main-content" className="skip-to-content">Aller au contenu principal</a>
      <CursorGlow />
      <GlobalSearch />

      {/* Backdrop du tiroir mobile */}
      {mobileOpen && (
        <div className="sidebar-backdrop" onClick={() => setMobileOpen(false)} aria-hidden="true" />
      )}

      {/* SIDEBAR */}
      <aside
        ref={sidebarRef}
        className={`app-sidebar relative overflow-hidden ${isSidebarExpanded || mobileOpen ? 'expanded' : ''} ${mobileOpen ? 'mobile-open' : ''}`}
        onMouseEnter={() => { if (!isMobileViewport()) setSidebarHovered(true); }}
        onMouseLeave={() => {
          if (isMobileViewport()) return;
          if (!sidebarPinned) setSidebarHovered(false);
          setShowOrgMenu(false);
          setShowSystemMenu(false);
        }}
      >
        {/* Étincelles dans la barre latérale (décor de Nouvel An) */}
        {newYear.active && <SidebarSparkles speed={newYear.speed} />}

        {/* Liseré lumineux animé sur le bord droit */}
        <div className="sidebar-beam" aria-hidden="true" />

        {/* Logo */}
        <div className="sidebar-logo flex items-center gap-3">
          <div className="sidebar-logo-icon flex items-center justify-center">
            {newYear.active ? (
              <Sparkles
                className="w-[18px] h-[18px]"
                style={{ color: '#F2C572', filter: 'drop-shadow(0 0 6px rgba(242,197,114,0.55))' }}
                aria-label="Décor de Nouvel An"
              />
            ) : (
              <span className="sidebar-logo-m text-base font-bold tracking-wider bg-gradient-to-r from-primary to-info bg-clip-text text-transparent">
                M
              </span>
            )}
            <div className="sidebar-logo-full">
              <MarieLoader />
            </div>
          </div>
          {/* Bouton épingler/détacher la sidebar */}
          {isSidebarExpanded && (
            <Tooltip content={sidebarPinned ? 'Détacher la barre latérale' : 'Épingler la barre latérale'} side="right">
              <button
                onClick={() => {
                  const next = !sidebarPinned;
                  setSidebarPinned(next);
                  try { localStorage.setItem('sidebarPinned', String(next)); } catch {}
                }}
                className="ml-auto shrink-0 w-6 h-6 rounded-md flex items-center justify-center text-on-surface-variant hover:text-primary hover:bg-surface-container-high transition-colors"
              >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                {sidebarPinned ? (
                  <><line x1="12" y1="17" x2="12" y2="22" /><path d="M5 17h14v-1.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V6h1a2 2 0 0 0 0-4H8a2 2 0 0 0 0 4h1v4.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24Z" /></>
                ) : (
                  <><line x1="12" y1="17" x2="12" y2="22" /><path d="M5 17h14v-1.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V6h1a2 2 0 0 0 0-4H8a2 2 0 0 0 0 4h1v4.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24Z" /><line x1="3" y1="3" x2="21" y2="21" strokeOpacity="0.5" /></>
                )}
              </svg>
              </button>
            </Tooltip>
          )}
        </div>

        {/* Navigation — clic sur un lien : ferme le tiroir mobile */}
        <nav
          className="sidebar-nav"
          onClick={(e) => { if (e.target.closest('a[href]')) setMobileOpen(false); }}
        >
          {/* Tant que les réglages ne sont pas chargés (1er passage sans cache), on ne rend
              pas la nav : évite le flash d'items que la navigationConfig va masquer. */}
          {settingsLoading && !systemSettings ? (
            <div className="px-3 py-6 space-y-3" aria-hidden="true">
              {[...Array(5)].map((_, i) => (
                <div key={i} className="h-8 rounded-lg bg-surface-container animate-pulse" />
              ))}
            </div>
          ) : (
          <>
          <div className="sidebar-group-label">Plateforme</div>
          {isSidebarExpanded ? renderGroupedSection(platformGroups) : platformItems.map((item) => {
            const count =
              item.to === '/tickets'
                ? badgeCounts.tickets
                : item.to === '/email-drafts'
                ? badgeCounts.validation
                : item.to === '/inbox'
                ? badgeCounts.inbox
                : 0;
            return (
              <SidebarItem
                key={item.to}
                item={item}
                user={user}
                isSidebarExpanded={isSidebarExpanded}
                count={count}
                navigationConfig={systemSettings?.navigationConfig}
              />
            );
          })}

          {(visibleOrgItems.length > 0 || visibleSystemItems.length > 0) && (
            <div className="sidebar-separator" />
          )}

          {visibleOrgItems.length > 0 && (
            <>
              <div className="sidebar-group-label">Organisation</div>
              {isSidebarExpanded ? renderGroupedSection(orgGroups) : (
                <CompactSectionButton
                  items={visibleOrgItems}
                  isActive={isInSecondarySection}
                  currentItem={currentSecondaryItem}
                  label="Organisation"
                  icon={Users}
                  expanded={showOrgMenu}
                  onToggle={() => { setShowOrgMenu(!showOrgMenu); setShowSystemMenu(false); }}
                  onClose={() => setShowOrgMenu(false)}
                />
              )}
            </>
          )}

          {visibleSystemItems.length > 0 && (
            <>
              <div className="sidebar-group-label">Administration</div>
              {isSidebarExpanded ? renderGroupedSection(systemGroups) : (
                <CompactSectionButton
                  items={visibleSystemItems}
                  isActive={isInSecondarySection}
                  currentItem={currentSecondaryItem}
                  label="Administration"
                  icon={ShieldAlert}
                  expanded={showSystemMenu}
                  onToggle={() => { setShowSystemMenu(!showSystemMenu); setShowOrgMenu(false); }}
                  onClose={() => setShowSystemMenu(false)}
                />
              )}
            </>
          )}
          </>
          )}
        </nav>

        {/* User profile at bottom */}
        <div
          className="sidebar-user"
          onClick={() => setShowUserMenu(!showUserMenu)}
          ref={userMenuRef}
        >
          {/* L'initiale reste dessous : si la photo est absente/cassée (404), on la voit
              au lieu d'une icône d'image brisée. */}
          <div className="sidebar-user-avatar overflow-hidden relative">
            {user?.fullName?.charAt(0)?.toUpperCase() || '?'}
            {sidebarAvatarSrc && (
              <img
                src={sidebarAvatarSrc}
                alt={user.fullName}
                className="absolute inset-0 w-full h-full object-cover"
                onError={(e) => { e.currentTarget.style.display = 'none'; }}
              />
            )}
          </div>
          <div className="sidebar-user-info min-w-0 flex-1">
            <p className="text-xs font-medium text-on-surface truncate">{user?.fullName}</p>
            <p className="flex items-center gap-1.5 text-[10px] text-on-surface-variant">
              <span className="truncate capitalize">{user?.role?.toLowerCase()}</span>
              {appVersion && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setShowUserMenu(false);
                    navigate('/nouveautes');
                  }}
                  title={`Nouveautés de la version ${appVersion}`}
                  className="shrink-0 rounded bg-surface-container px-1 py-px font-mono text-[9px] font-semibold text-on-surface-variant transition-colors hover:bg-surface-container-high hover:text-primary"
                >
                  v{appVersion}
                </button>
              )}
            </p>
          </div>

          {isSidebarExpanded && (
            <div className="flex items-center gap-0.5 shrink-0 sidebar-user-info">
              <button
                onClick={(e) => { e.stopPropagation(); setShowUserMenu(false); setShowAccountModal(true); }}
                className="rounded-lg p-1.5 text-on-surface-variant hover:text-on-surface hover:bg-surface-container transition-colors"
                title="Mon compte"
              >
                <UserCircle className="w-4 h-4" />
              </button>
              <button
                onClick={(e) => { e.stopPropagation(); setShowUserMenu(false); handleLogout(); }}
                className="rounded-lg p-1.5 text-red-400/80 hover:text-red-400 hover:bg-red-500/10 transition-colors"
                title="Déconnexion"
              >
                <LogOut className="w-4 h-4" />
              </button>
            </div>
          )}

          {showUserMenu && (
            <div className="sidebar-dropdown" style={{ bottom: '100%', left: 0, top: 'auto', marginBottom: 8 }}>
              {(user?.roles?.includes('SUPERADMIN') ? ['SUPERADMIN','ADMIN','HOTLINE','TECHNICIAN','REQUESTER'] : user?.roles)?.length > 1 && (
                <div className="px-3 py-2 border-b border-outline-variant/20">
                  <p className="text-[10px] font-bold text-on-surface-variant uppercase tracking-wider mb-1.5">Changer de rôle</p>
                  <div className="flex flex-wrap gap-1">
                    {(user?.roles?.includes('SUPERADMIN') ? ['SUPERADMIN','ADMIN','HOTLINE','TECHNICIAN','REQUESTER'] : user.roles).map((r) => (
                      <button
                        key={r}
                        onClick={async (e) => {
                          e.stopPropagation();
                          if (r === user.role) { setShowUserMenu(false); return; }
                          try {
                            await switchRole(r);
                            setShowUserMenu(false);
                            window.location.reload();
                          } catch (err) {
                            console.error('switch-role', err.response?.data?.error || err.message);
                            toast.error(err.response?.data?.error || 'Impossible de changer de rôle');
                          }
                        }}
                        className={`px-2 py-1 rounded-md text-[10px] font-bold border transition-colors ${r === user.role ? 'bg-primary text-white border-primary' : 'bg-surface-container text-on-surface-variant border-outline-variant/30 hover:border-primary/40'}`}
                      >
                        {r}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              <button
                onClick={(e) => { e.stopPropagation(); setShowUserMenu(false); setShowAccountModal(true); }}
                className="sidebar-dropdown-item flex items-center gap-2"
              >
                <UserCircle className="w-4 h-4" />
                <span>Mon compte</span>
              </button>
              <button
                onClick={(e) => { e.stopPropagation(); setShowUserMenu(false); navigate('/nouveautes'); }}
                className="sidebar-dropdown-item flex items-center gap-2"
              >
                <Sparkles className="w-4 h-4" />
                <span>Nouveautés{appVersion ? ` · v${appVersion}` : ''}</span>
              </button>
              {canSeeSettings && (
                <button
                  onClick={(e) => { e.stopPropagation(); setShowUserMenu(false); navigate('/settings'); }}
                  className="sidebar-dropdown-item flex items-center gap-2"
                >
                  <Settings className="w-4 h-4" />
                  <span>Paramètres</span>
                </button>
              )}
              <button
                onClick={(e) => { e.stopPropagation(); setShowUserMenu(false); handleLogout(); }}
                className="sidebar-dropdown-item text-red-400/80 hover:text-red-400 flex items-center gap-2"
              >
                <LogOut className="w-4 h-4" />
                <span>Déconnexion</span>
              </button>
            </div>
          )}
        </div>
      </aside>

      {/* MAIN CONTENT */}
      <div
        className="app-main flex-1 flex flex-col overflow-hidden transition-all duration-200"
        style={{ marginLeft: sidebarW }}
      >
        <header
          className="app-header h-14 flex items-center gap-2 sm:gap-3 px-4 sm:px-6 shrink-0 border-b backdrop-blur-xl sticky top-0 z-30 transition-all duration-200"
          style={{
            backgroundColor: 'var(--color-surface-container-lowest)',
            borderColor: 'var(--color-outline-variant)',
            WebkitBackdropFilter: 'blur(20px) saturate(1.4)',
            backdropFilter: 'blur(20px) saturate(1.4)',
          }}
        >
          {/* Hamburger — ouvre le tiroir de navigation en mobile */}
          <button
            onClick={() => setMobileOpen((v) => !v)}
            className="md:hidden shrink-0 w-9 h-9 flex items-center justify-center rounded-xl border border-outline-variant/60 hover:bg-surface-container-high transition-all"
            aria-label={mobileOpen ? 'Fermer le menu' : 'Ouvrir le menu'}
            aria-expanded={mobileOpen}
          >
            {mobileOpen
              ? <X className="w-4 h-4 text-on-surface-variant" />
              : <Menu className="w-4 h-4 text-on-surface-variant" />}
          </button>

          {/* Left: Dynamic Breadcrumb Header */}
          <div className="flex items-center gap-2 text-xs font-medium min-w-0 flex-1">
            <span className="text-on-surface-variant font-normal hidden sm:inline-block">
              {currentPage.section}
            </span>
            <ChevronRight className="w-3.5 h-3.5 text-on-surface-variant shrink-0 hidden sm:inline-block" />
            <div className="flex items-center gap-2 truncate">
              {PageIcon && <PageIcon className={`w-4 h-4 shrink-0 ${currentPage.color || 'text-indigo-400'}`} />}
              <span className="font-bold text-slate-900 dark:text-slate-100 text-sm tracking-tight truncate">
                {currentPage.label}
              </span>
            </div>
          </div>

          {/* Center: Pinned shortcuts — quick access pills (always same position) */}
          <PinnedShortcuts />

          {/* Right: Actions */}
          <div className="flex items-center gap-3 shrink-0">
            {/* Compte à rebours Nouvel An */}
            {newYear.active && <NewYearCountdown />}

            {/* Search trigger */}
            <button
              onClick={triggerGlobalSearch}
              className="flex items-center gap-2 h-9 px-3.5 rounded-xl text-xs font-medium transition-all hover:border-primary/50 hover:shadow-sm group"
              style={{
                backgroundColor: 'var(--color-surface-container)',
                color: 'var(--color-on-surface-variant)',
                border: '1px solid var(--color-outline-variant)',
              }}
            >
              <Search className="w-3.5 h-3.5 text-on-surface-variant group-hover:text-primary transition-colors" />
              <span className="hidden md:inline">Rechercher dans l'IA Hub...</span>
              <span className="md:hidden">Rechercher...</span>
              <kbd className="ml-1.5 text-[10px] px-1.5 py-0.5 rounded bg-surface-container-high border border-outline-variant/60 font-mono font-semibold opacity-75 group-hover:opacity-100">
                Ctrl K
              </kbd>
            </button>

            {/* Notifications */}
            <div className="relative" ref={notifBtnRef}>
              <Tooltip content={`Alertes${unreadCount > 0 ? ` (${unreadCount} non lues)` : ''}`}>
                <button
                  onClick={toggleNotifications}
                  className="relative w-9 h-9 rounded-xl flex items-center justify-center transition-all hover:bg-surface-container-high hover:border-primary/40 border border-outline-variant/60 group"
                >
                <Bell className="w-4 h-4 text-on-surface-variant group-hover:text-primary transition-colors" />
                {unreadCount > 0 && (
                  <span
                    className="absolute -top-1 -right-1 flex items-center justify-center min-w-[17px] h-[17px] px-1 rounded-full text-[9.5px] font-bold text-white shadow-md animate-pulse"
                    style={{ backgroundColor: 'var(--color-primary)' }}
                  >
                    {unreadCount > 99 ? '99+' : unreadCount}
                  </span>
                )}
                </button>
              </Tooltip>
              <NotificationPanel open={showNotifications} onClose={() => setShowNotifications(false)} />
            </div>

            {/* Layout settings — Skin & Layout panel */}
            <Tooltip content="Personnaliser l'apparence">
              <button
                onClick={() => setShowLayoutSettings(true)}
                className="w-9 h-9 rounded-xl flex items-center justify-center transition-all hover:bg-surface-container-high hover:border-primary/40 border border-outline-variant/60 group"
              >
                <Palette className="w-4 h-4 text-on-surface-variant group-hover:text-primary transition-colors" />
              </button>
            </Tooltip>

            {/* Customizer — Dashboard widgets, tables & shortcuts */}
            <Tooltip content="Personnaliser le dashboard & les tables">
              <button
                onClick={() => setShowCustomizer(true)}
                className="w-9 h-9 rounded-xl flex items-center justify-center transition-all hover:bg-surface-container-high hover:border-primary/40 border border-outline-variant/60 group"
              >
                <Settings2 className="w-4 h-4 text-on-surface-variant group-hover:text-primary transition-colors" />
              </button>
            </Tooltip>

            {/* Theme toggle — Soleil ↔ Lune avec rotation premium */}
            <Tooltip content={theme === 'dark' ? 'Basculer en Mode clair' : 'Basculer en Mode sombre'}>
              <button
                onClick={toggleTheme}
                className="theme-toggle-btn w-9 h-9 rounded-xl flex items-center justify-center transition-all hover:bg-surface-container-high hover:border-primary/40 border border-outline-variant/60 active:scale-90"
                aria-label={theme === 'dark' ? 'Basculer en Mode clair' : 'Basculer en Mode sombre'}
              >
                <span className={`theme-toggle-icon ${theme === 'dark' ? 'active' : ''}`} aria-hidden="true">
                  <Sun className="w-4 h-4 text-amber-400" />
                </span>
                <span className={`theme-toggle-icon ${theme !== 'dark' ? 'active' : ''}`} aria-hidden="true">
                  <Moon className="w-4 h-4 text-indigo-600 dark:text-indigo-300" />
                </span>
              </button>
            </Tooltip>
          </div>
        </header>

        <main
          id="main-content"
          className="flex-1 flex flex-col min-h-0 min-w-0 relative bg-inherit"
          style={{ backgroundColor: 'var(--color-background)' }}
        >
          {/* Transition de page globale (style HyperOS : flou + échelle + direction).
              Le nouveau contenu est monté immédiatement (popLayout), sans attendre
              la fin de l'animation de sortie, pour ne pas retarder les chargements. */}
          <PageTransition>
            <Outlet />
          </PageTransition>
        </main>
      </div>

      {user?.mustChangePassword && <ForcePasswordChange />}

      {/* « Quoi de neuf ? » — une seule fois par version et par utilisateur */}
      <WhatsNewModal />

      {/* Mon compte — photo de profil, accessible à tous les utilisateurs */}
      <AccountModal
        open={showAccountModal}
        onClose={() => setShowAccountModal(false)}
        user={user}
        onUserUpdated={(updated) => {
          localStorage.setItem('user', JSON.stringify(updated));
          // rafraîchit le contexte auth pour mettre à jour l'avatar dans la sidebar
          window.dispatchEvent(new CustomEvent('auth:user-updated', { detail: updated }));
        }}
      />

      <ConfirmDialog
        open={showLogoutConfirm}
        title="Déconnexion"
        message="Êtes-vous sûr de vouloir vous déconnecter ?"
        confirmLabel="Se déconnecter"
        cancelLabel="Annuler"
        danger
        onConfirm={confirmLogout}
        onCancel={() => setShowLogoutConfirm(false)}
      />

      {/* Orbe/chat MARIE IA : masqué si la vue /chat est retirée à ce rôle (Paramètres > Navigation)
          — même garde que la sidebar et la redirection de route. */}
      <Suspense fallback={null}>
        {isPathAllowed('/chat') && <ChatWidget />}
      </Suspense>

      {/* Rail flottant à gauche : Pouls système + Actions rapides, déplaçable et
          position mémorisée (languette type onglet d'extension). Les filtres de rôle
          et de permission sont gérés à l'intérieur (tickets.view, etc.). */}
      <FloatingDock />

      <LayoutSettings open={showLayoutSettings} onClose={() => setShowLayoutSettings(false)} />
      <CustomizerDrawer open={showCustomizer} onClose={() => setShowCustomizer(false)} />
    </div>
  );
}

// Précharge le chunk de la page cible dès que l'utilisateur manifeste son
// intention (survol souris, focus clavier, contact tactile).
function prefetchHandlers(path) {
  return {
    onPointerEnter: () => preloadRoute(path),
    onFocus: () => preloadRoute(path),
    onTouchStart: () => preloadRoute(path),
  };
}

function CompactSectionButton({ items, isActive, currentItem, label, icon: Icon, expanded, onToggle, onClose }) {
  const location = useLocation();
  return (
    <div className="relative">
      <button
        onClick={onToggle}
        className={`sidebar-item ${isActive ? 'active' : ''}`}
        style={{ justifyContent: 'center' }}
      >
        <span className="sidebar-item-icon">
          <Icon className="w-[18px] h-[18px]" />
        </span>
        <span className="sidebar-item-label">
          {currentItem?.label || label}
        </span>
      </button>
      {expanded && (
        <div className="sidebar-dropdown" style={{ top: 0 }}>
          {items.map((item) => {
            const isItemActive = location.pathname === item.to || location.pathname.startsWith(item.to + '/');
            const ItemIcon = item.icon;
            return (
              <NavLink
                key={item.to}
                to={item.to}
                viewTransition
                {...prefetchHandlers(item.to)}
                onClick={onClose}
                className={`sidebar-dropdown-item flex items-center gap-2 ${isItemActive ? 'active' : ''}`}
              >
                <ItemIcon className="w-4 h-4" />
                <span>{item.label}</span>
              </NavLink>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ── Compte à rebours Nouvel An (badge discret dans le header) ────────────────
function NewYearCountdown() {
  const { label, year } = useMemo(() => {
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const isNewYearDay = now.getMonth() === 0 && now.getDate() === 1;
    if (isNewYearDay) return { label: 'Bonne année', year: now.getFullYear() };
    const target = new Date(now.getFullYear() + 1, 0, 1);
    const days = Math.round((target.getTime() - today.getTime()) / 86400000);
    const targetYear = target.getFullYear();
    if (days === 1) return { label: 'Nouvel An demain', year: targetYear };
    if (days <= 10) return { label: `Nouvel An · J-${days}`, year: targetYear };
    return { label: `Nouvel An dans ${days} j`, year: targetYear };
  }, []);

  return (
    <span
      className="hidden lg:flex items-center gap-2 h-9 pl-2.5 pr-3 rounded-xl border shrink-0 backdrop-blur-md"
      title="Compte à rebours avant le Nouvel An"
      style={{
        borderColor: 'rgba(242,197,114,0.28)',
        background: 'linear-gradient(135deg, rgba(242,197,114,0.10), rgba(126,157,255,0.08))',
        color: 'var(--color-on-surface)',
        boxShadow: 'inset 0 1px 0 rgba(255,246,228,0.08)',
      }}
    >
      <Sparkles className="w-3.5 h-3.5" style={{ color: '#F2C572' }} aria-hidden="true" />
      <span className="text-[11px] font-medium tracking-wide whitespace-nowrap opacity-85">{label}</span>
      <span className="text-[11px] font-semibold tabular-nums tracking-wider" style={{ color: '#F2C572' }}>
        {year}
      </span>
    </span>
  );
}

// ── Pinned Shortcuts (header quick-access pills) ─────────────────────────
const SHORTCUT_LABELS = {
  '/tickets': 'Tickets',
  '/tickets?new=1': 'Nouveau ticket',
  '/inbox': 'Inbox',
  '/email-drafts': 'Validation',
  '/assets': 'Assets',
  '/knowledge-base': 'KB',
  '/dashboard': 'Dashboard',
  '/users': 'Utilisateurs',
  '/teams': 'Équipes',
  '/categories': 'Catégories',
  '/locations': 'Lieux',
  '/sorties': 'Sorties',
  '/activity-logs': 'Journaux',
  '/technician-stats': 'Stats',
  '/sla-analyses': 'SLA',
  '/settings': 'Paramètres',
  '/demandes': 'Demandes',
};
const SHORTCUT_ICONS = {
  '/tickets': '🎫',
  '/tickets?new=1': '➕',
  '/inbox': '📥',
  '/email-drafts': '✅',
  '/assets': '💻',
  '/knowledge-base': '📚',
  '/dashboard': '📊',
  '/users': '👥',
  '/teams': '🏢',
  '/categories': '📁',
  '/locations': '📍',
  '/sorties': '🧭',
  '/activity-logs': '📋',
  '/technician-stats': '📈',
  '/sla-analyses': '🧠',
  '/settings': '⚙️',
  '/demandes': '🗂️',
};

function PinnedShortcuts() {
  const { pinnedShortcuts } = useUserPreferences();
  const { user } = useAuth();
  const { settings: systemSettings } = useSystemSettings();
  const navigate = useNavigate();

  const navConfig = systemSettings?.navigationConfig;

  function isShortcutAllowed(path) {
    if (user?.role === 'SUPERADMIN') return true;
    const basePath = path.split('?')[0];
    if (navConfig && navConfig[basePath]) {
      return navConfig[basePath].includes(user?.role);
    }
    // Pas de config → vérifier les fallbackRoles
    const allItems = [...platformItems, ...orgItems, ...systemItems];
    const item = allItems.find((i) => i.to === basePath);
    if (!item) return true;
    if (item.permission !== null) {
      const keys = Array.isArray(item.permission) ? item.permission : [item.permission];
      return keys.some((key) => hasPermission(user, key));
    }
    if (item.fallbackRoles || item.roles) {
      const allowed = item.roles || item.fallbackRoles;
      return allowed.includes(user?.role);
    }
    // Pas de restriction codée en dur → appliquer les défauts partagés (onglet Navigation)
    const defaultRoles = DEFAULT_VISIBILITY[basePath];
    if (defaultRoles) return defaultRoles.includes(user?.role);
    return true;
  }

  const allowedShortcuts = (pinnedShortcuts || []).filter(isShortcutAllowed);
  if (allowedShortcuts.length === 0) return null;

  return (
    <div className="hidden lg:flex items-center gap-1 ml-3 pl-3 border-l border-outline-variant/40 shrink-0">
      {allowedShortcuts.map((path) => (
        <button
          key={path}
          onClick={() => navigate(path)}
          {...prefetchHandlers(path)}
          className="flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-semibold
            text-on-surface-variant hover:text-primary hover:bg-primary/8
            border border-transparent hover:border-primary/20
            transition-all duration-150 shrink-0 cursor-pointer"
          title={SHORTCUT_LABELS[path] || path}
        >
          <span className="text-xs" role="img" aria-hidden>{SHORTCUT_ICONS[path] || '📄'}</span>
          <span className="hidden xl:inline truncate max-w-[80px]">{SHORTCUT_LABELS[path] || path}</span>
        </button>
      ))}
    </div>
  );
}

function SidebarItem({ item, user, isSidebarExpanded, count, navigationConfig }) {
  // Vérification des permissions (clés de permission)
  if (item.permission !== null) {
    const keys = Array.isArray(item.permission) ? item.permission : [item.permission];
    if (!keys.some((key) => hasPermission(user, key))) return null;
  }

  // Vérification de la configuration navigation (si définie par le SUPERADMIN)
  if (navigationConfig && navigationConfig[item.to]) {
    const allowedRoles = navigationConfig[item.to];
    if (!allowedRoles.includes(user?.role)) return null;
  } else if (item.permission === null && (item.fallbackRoles || item.roles)) {
    // Fallback sur les defaults codés en dur si pas de config navigation
    if (user?.role === 'SUPERADMIN') { /* SUPERADMIN voit tout */ }
    else {
      const allowed = item.roles || item.fallbackRoles;
      if (!allowed.includes(user?.role)) return null;
    }
  } else if (item.permission === null) {
    // Ni permission ni rôles codés en dur → appliquer les défauts partagés
    // (Paramètres > Navigation), pour rester cohérent avec l'onglet Navigation.
    const defaultRoles = DEFAULT_VISIBILITY[item.to];
    if (defaultRoles && !defaultRoles.includes(user?.role)) return null;
  }

  const Icon = item.icon;

  return (
    <NavLink
      to={item.to}
      end={item.end}
      viewTransition
      {...prefetchHandlers(item.to)}
      className={({ isActive }) =>
        `sidebar-item ${isActive ? 'active' : ''}`
      }
    >
      <span className="sidebar-item-icon relative">
        <Icon className="w-[18px] h-[18px]" />
        {!isSidebarExpanded && count > 0 && (
          <span className="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
        )}
      </span>
      <span className="sidebar-item-label flex-1 truncate">{item.label}</span>
      {isSidebarExpanded && count > 0 && (
        <span className="ml-auto px-1.5 py-0.5 rounded-md text-[10px] font-semibold bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 shrink-0">
          {count > 99 ? '99+' : count}
        </span>
      )}
    </NavLink>
  );
}
