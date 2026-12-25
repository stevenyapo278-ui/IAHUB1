/**
 * Chargement anticipé des pages (code splitting).
 *
 * Les routes de `App.jsx` sont déclarées en `lazy()` à partir de ce catalogue :
 * le clic sur un lien de navigation et le survol/focus/touch d'un lien
 * déclenchent le téléchargement du chunk *avant* la navigation. Le résultat est
 * conservé par le navigateur (import dynamique mis en cache), donc `lazy()` le
 * récupère instantanément le moment venu.
 *
 * Le préchargement est volontairement discret : pas de requête sur les
 * connexions en mode économie de données / 2G-3G, et jamais de rejet non géré
 * si le réseau échoue (le chargement normal reprendra la main).
 */

export const routeModules = {
  Login: () => import('../pages/Login'),
  Dashboard: () => import('../dashboard/DashboardPage'),
  Tickets: () => import('../pages/Tickets'),
  TicketDetail: () => import('../pages/TicketDetail'),
  Teams: () => import('../pages/Teams'),
  Users: () => import('../pages/Users'),
  PermissionGroups: () => import('../pages/PermissionGroups'),
  Settings: () => import('../pages/Settings'),
  KnowledgeBase: () => import('../pages/KnowledgeBase'),
  Inbox: () => import('../pages/Inbox'),
  ValidationCenter: () => import('../pages/ValidationCenter'),
  Prompts: () => import('../pages/Prompts'),
  ApprovalPage: () => import('../pages/ApprovalPage'),
  ApprovalDecision: () => import('../pages/ApprovalDecision'),
  ForgotPassword: () => import('../pages/ForgotPassword'),
  ResetPassword: () => import('../pages/ResetPassword'),
  TechnicianStats: () => import('../pages/TechnicianStats'),
  SlaAnalyses: () => import('../pages/SlaAnalyses'),
  Documentation: () => import('../pages/Documentation'),
  SkillsManagement: () => import('../pages/SkillsManagement'),
  LogsHub: () => import('../pages/LogsHub'),
  AiWeeklyReports: () => import('../pages/AiWeeklyReports'),
  Locations: () => import('../pages/Locations'),
  Trips: () => import('../pages/Trips'),
  Categories: () => import('../pages/Categories'),
  Assets: () => import('../pages/Assets'),
  Portal: () => import('../pages/Portal'),
  TicketEvolution: () => import('../pages/TicketEvolution'),
  Problems: () => import('../pages/Problems'),
  ProblemDetail: () => import('../pages/ProblemDetail'),
  ChatPage: () => import('../pages/ChatPage'),
  ChatMonitor: () => import('../pages/ChatMonitor'),
  AiMonitor: () => import('../pages/AiMonitor'),
  FormRequest: () => import('../pages/FormRequest'),
  RequestsHub: () => import('../pages/RequestsHub'),
  ManagerApprovals: () => import('../pages/ManagerApprovals'),
  ExplorerPage: () => import('../pages/ExplorerPage'),
  WhatsNew: () => import('../pages/WhatsNew'),
};

const PATH_TO_MODULE = {
  '/': 'Dashboard',
  '/login': 'Login',
  '/portal': 'Portal',
  '/nouveautes': 'WhatsNew',
  '/chat': 'ChatPage',
  '/chat-monitor': 'ChatMonitor',
  '/ai-monitor': 'AiMonitor',
  '/tickets': 'Tickets',
  '/ticket-evolution': 'TicketEvolution',
  '/explorer': 'ExplorerPage',
  '/problems': 'Problems',
  '/teams': 'Teams',
  '/knowledge-base': 'KnowledgeBase',
  '/inbox': 'Inbox',
  '/email-drafts': 'ValidationCenter',
  '/technician-stats': 'TechnicianStats',
  '/sla-analyses': 'SlaAnalyses',
  '/users': 'Users',
  '/permission-groups': 'PermissionGroups',
  '/settings': 'Settings',
  '/prompts': 'Prompts',
  '/documentation': 'Documentation',
  '/skills': 'SkillsManagement',
  '/logs': 'LogsHub',
  '/audit': 'LogsHub',
  '/locations': 'Locations',
  '/sorties': 'Trips',
  '/categories': 'Categories',
  '/assets': 'Assets',
  '/ai-weekly-reports': 'AiWeeklyReports',
  '/demandes': 'RequestsHub',
  '/validations': 'ManagerApprovals',
  '/form-request': 'FormRequest',
  '/requests': 'FormRequest',
  '/forgot-password': 'ForgotPassword',
};

// Routes paramétrées : le motif est testé avant le mapping statique.
const DYNAMIC_PATTERNS = [
  [/^\/tickets\/[^/]+$/, 'TicketDetail'],
  [/^\/problems\/[^/]+$/, 'ProblemDetail'],
  [/^\/approve\/[^/]+$/, 'ApprovalPage'],
  [/^\/approvals\/[^/]+$/, 'ApprovalDecision'],
  [/^\/reset-password\/[^/]+$/, 'ResetPassword'],
];

const preloaded = new Map(); // nom du module -> promesse d'import

function resolveModuleName(path) {
  if (!path) return null;
  const clean = String(path).split(/[?#]/)[0].replace(/\/+$/, '') || '/';
  for (const [pattern, name] of DYNAMIC_PATTERNS) {
    if (pattern.test(clean)) return name;
  }
  return PATH_TO_MODULE[clean] || null;
}

/** Vrai si la connexion permet de télécharger des chunks en arrière-plan. */
export function canPrefetchRoutes() {
  if (typeof navigator === 'undefined') return false;
  const conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
  if (conn && (conn.saveData || /^(slow-2g|2g|3g)$/.test(conn.effectiveType || ''))) return false;
  if (typeof navigator.deviceMemory === 'number' && navigator.deviceMemory <= 2) return false;
  return true;
}

/**
 * Précharge le chunk de la page cible. Retourne la promesse d'import (ou null
 * si le chemin est inconnu / déjà préchargé). N'échoue jamais bruyamment.
 */
export function preloadRoute(path) {
  if (!canPrefetchRoutes()) return null;
  const name = resolveModuleName(path);
  if (!name) return null;
  const loader = routeModules[name];
  if (!loader) return null;
  if (preloaded.has(name)) return preloaded.get(name);
  const promise = loader().catch((err) => {
    // Permet une nouvelle tentative au prochain survol si le réseau a échoué.
    preloaded.delete(name);
    throw err;
  });
  // Le rejet est géré par les appelants via catch silencieux ci-dessous.
  preloaded.set(name, promise);
  promise.catch(() => {});
  return promise;
}

export function preloadRoutes(paths = []) {
  paths.forEach((path) => preloadRoute(path));
}
