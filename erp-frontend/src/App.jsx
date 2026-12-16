import { lazy, Suspense, useState, useEffect } from 'react';
import { motion } from 'framer-motion';
import { Routes, Route, Navigate } from 'react-router-dom';
import MainLayout from './layouts/MainLayout';
import ProtectedRoute from './components/ProtectedRoute';
import ErrorBoundary from './components/ErrorBoundary';
import MarieLoader from './components/MarieLoader';

// ─── Code splitting par route ────────────────────────────────────────────────
// Chaque page est un chunk séparé chargé à la demande : la page de login ne
// télécharge plus Recharts/Supervision/etc. Le bundle principal passe de
// ~1,2 Mo à quelques centaines de Ko, ce qui divise le temps de premier
// affichage, surtout sur mobile et connexions lentes.
const Login = lazy(() => import('./pages/Login'));
const Dashboard = lazy(() => import('./dashboard/DashboardPage'));
const Tickets = lazy(() => import('./pages/Tickets'));
const TicketDetail = lazy(() => import('./pages/TicketDetail'));
const Teams = lazy(() => import('./pages/Teams'));
const Users = lazy(() => import('./pages/Users'));
const PermissionGroups = lazy(() => import('./pages/PermissionGroups'));
const Settings = lazy(() => import('./pages/Settings'));
const KnowledgeBase = lazy(() => import('./pages/KnowledgeBase'));
const Inbox = lazy(() => import('./pages/Inbox'));
const AiEmailDrafts = lazy(() => import('./pages/AiEmailDrafts'));
const ValidationCenter = lazy(() => import('./pages/ValidationCenter'));
const Prompts = lazy(() => import('./pages/Prompts'));
const ApprovalPage = lazy(() => import('./pages/ApprovalPage'));
const ApprovalDecision = lazy(() => import('./pages/ApprovalDecision'));
const ForgotPassword = lazy(() => import('./pages/ForgotPassword'));
const ResetPassword = lazy(() => import('./pages/ResetPassword'));
const TechnicianStats = lazy(() => import('./pages/TechnicianStats'));
const SlaAnalyses = lazy(() => import('./pages/SlaAnalyses'));
const Documentation = lazy(() => import('./pages/Documentation'));
const SkillsManagement = lazy(() => import('./pages/SkillsManagement'));
const ActivityLogs = lazy(() => import('./pages/ActivityLogs'));
const AuditLogs = lazy(() => import('./pages/AuditLogs'));
const LogsHub = lazy(() => import('./pages/LogsHub'));
const AiWeeklyReports = lazy(() => import('./pages/AiWeeklyReports'));
const Locations = lazy(() => import('./pages/Locations'));
const Trips = lazy(() => import('./pages/Trips'));
const Categories = lazy(() => import('./pages/Categories'));
const Assets = lazy(() => import('./pages/Assets'));
const Portal = lazy(() => import('./pages/Portal'));
const TicketEvolution = lazy(() => import('./pages/TicketEvolution'));
const Problems = lazy(() => import('./pages/Problems'));
const ProblemDetail = lazy(() => import('./pages/ProblemDetail'));
const ChatPage = lazy(() => import('./pages/ChatPage'));
const ChatMonitor = lazy(() => import('./pages/ChatMonitor'));
const AiMonitor = lazy(() => import('./pages/AiMonitor'));
const FormRequest = lazy(() => import('./pages/FormRequest'));
const RequestsHub = lazy(() => import('./pages/RequestsHub'));
const ManagerApprovals = lazy(() => import('./pages/ManagerApprovals'));
const ExplorerPage = lazy(() => import('./pages/ExplorerPage'));
const WhatsNew = lazy(() => import('./pages/WhatsNew'));

// Écran de chargement plein écran, centré — affiché pendant le chargement d'un chunk
// (navigation) et le premier montage React. Même visuel que le boot loader d'index.html.
const EASE = [0.16, 1, 0.3, 1];

function PageLoader() {
  return (
    <div
      className="fixed inset-0 z-50 flex flex-col items-center justify-center gap-5 bg-background/85 backdrop-blur-sm"
      role="status"
      aria-busy="true"
      aria-label="Chargement de la plateforme"
    >
      <motion.div
        initial={{ opacity: 0, scale: 0.85 }}
        animate={{ opacity: 1, scale: 1 }}
        transition={{ duration: 0.35, ease: EASE }}
        className="flex flex-col items-center gap-4"
      >
        <div className="[&>div]:scale-150">
          <MarieLoader />
        </div>
      </motion.div>

      {/* Barre de progression fine */}
      <div className="h-0.5 w-40 overflow-hidden rounded-full bg-surface-container-high">
        <motion.div
          className="h-full w-1/3 rounded-full bg-primary"
          animate={{ x: ['-100%', '300%'] }}
          transition={{ duration: 1.2, repeat: Infinity, ease: 'easeInOut' }}
        />
      </div>
    </div>
  );
}

function MinTimeLoader({ children, minMs = 1500 }) {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setReady(true), minMs);
    return () => clearTimeout(t);
  }, [minMs]);
  if (!ready) return <PageLoader />;
  return children;
}

export default function App() {
  // Les transitions de pages sont gérées dans MainLayout (Outlet uniquement).
  // La sidebar ne re-monte plus à chaque navigation.
  return (
    <ErrorBoundary>
      <Suspense fallback={<PageLoader />}>
        <MinTimeLoader>
        <Routes>
          <Route path="/login" element={<Login />} />
          <Route path="/approve/:token" element={<ApprovalPage />} />
          {/* Validation hiérarchique : lien envoyé au supérieur, mais accès réservé
              au compte destinataire (ProtectedRoute → /login?redirect=…). */}
          <Route path="/approvals/:token" element={<ProtectedRoute><ApprovalDecision /></ProtectedRoute>} />
          <Route path="/forgot-password" element={<ForgotPassword />} />
          <Route path="/reset-password/:token" element={<ResetPassword />} />
          <Route
            path="/"
            element={
              <ProtectedRoute>
                <MainLayout />
              </ProtectedRoute>
            }
          >
            <Route index element={<Dashboard />} />
            {/* URL inconnue (dont l'ancienne /network retirée) → dashboard */}
            <Route path="*" element={<Navigate to="/" replace />} />
            <Route path="portal" element={<Portal />} />
            {/* Journal des nouveautés — accessible à tous les utilisateurs connectés */}
            <Route path="nouveautes" element={<ProtectedRoute><WhatsNew /></ProtectedRoute>} />
            <Route path="chat" element={<ChatPage />} />
            <Route
              path="chat-monitor"
              element={
                <ProtectedRoute roles={['SUPERADMIN']}>
                  <ChatMonitor />
                </ProtectedRoute>
              }
            />
            <Route
              path="ai-monitor"
              element={
                <ProtectedRoute roles={['ADMIN', 'SUPERADMIN']}>
                  <AiMonitor />
                </ProtectedRoute>
              }
            />
            <Route path="tickets" element={<ProtectedRoute permission="tickets.view"><Tickets /></ProtectedRoute>} />
            <Route
              path="ticket-evolution"
              element={
                <ProtectedRoute roles={['ADMIN', 'TECHNICIAN', 'HOTLINE']}>
                  <TicketEvolution />
                </ProtectedRoute>
              }
            />
            <Route path="tickets/:id" element={<ProtectedRoute permission="tickets.view"><TicketDetail /></ProtectedRoute>} />
            <Route path="explorer" element={<ProtectedRoute permission="tickets.view"><ExplorerPage /></ProtectedRoute>} />
            <Route path="problems" element={<ProtectedRoute permission="problems.manage"><Problems /></ProtectedRoute>} />
            <Route path="problems/:id" element={<ProtectedRoute permission="problems.manage"><ProblemDetail /></ProtectedRoute>} />
            <Route path="teams" element={<ProtectedRoute permission="teams.manage"><Teams /></ProtectedRoute>} />
            <Route path="knowledge-base" element={<KnowledgeBase />} />
            <Route path="inbox" element={<ProtectedRoute permission="inbox.sync"><Inbox /></ProtectedRoute>} />
            <Route path="email-drafts" element={<ProtectedRoute permission="emaildrafts.manage"><ValidationCenter /></ProtectedRoute>} />

            <Route
              path="technician-stats"
              element={
                <ProtectedRoute roles={['ADMIN', 'TECHNICIAN', 'HOTLINE']}>
                  <TechnicianStats />
                </ProtectedRoute>
              }
            />
            <Route
              path="sla-analyses"
              element={
                <ProtectedRoute roles={['ADMIN', 'TECHNICIAN', 'HOTLINE']}>
                  <SlaAnalyses />
                </ProtectedRoute>
              }
            />
            <Route
              path="users"
              element={
                <ProtectedRoute roles={['ADMIN']}>
                  <Users />
                </ProtectedRoute>
              }
            />
            <Route
              path="permission-groups"
              element={
                <ProtectedRoute roles={['ADMIN']}>
                  <PermissionGroups />
                </ProtectedRoute>
              }
            />
            <Route
              path="settings"
              element={
                <ProtectedRoute roles={['ADMIN']}>
                  <Settings />
                </ProtectedRoute>
              }
            />
            <Route
              path="prompts"
              element={
                <ProtectedRoute roles={['ADMIN']}>
                  <Prompts />
                </ProtectedRoute>
              }
            />
            <Route
              path="documentation"
              element={
                <ProtectedRoute roles={['ADMIN', 'HOTLINE', 'TECHNICIAN']}>
                  <Documentation />
                </ProtectedRoute>
              }
            />
            <Route
              path="skills"
              element={
                <ProtectedRoute roles={['ADMIN', 'SUPERADMIN']}>
                  <SkillsManagement />
                </ProtectedRoute>
              }
            />
            <Route
              path="logs"
              element={
                <ProtectedRoute roles={['ADMIN', 'TECHNICIAN', 'HOTLINE']}>
                  <LogsHub />
                </ProtectedRoute>
              }
            />
            {/* Compat : /audit redirige vers l'onglet Audit de la vue unifiée */}
            <Route
              path="audit"
              element={
                <ProtectedRoute roles={['ADMIN']}>
                  <Navigate to="/logs?tab=audit" replace />
                </ProtectedRoute>
              }
            />
            <Route
              path="locations"
              element={
                <ProtectedRoute roles={['ADMIN', 'HOTLINE', 'TECHNICIAN']}>
                  <Locations />
                </ProtectedRoute>
              }
            />
            <Route
              path="sorties"
              element={
                <ProtectedRoute roles={['ADMIN', 'HOTLINE', 'TECHNICIAN']}>
                  <Trips />
                </ProtectedRoute>
              }
            />
            <Route
              path="categories"
              element={
                <ProtectedRoute roles={['ADMIN', 'HOTLINE', 'TECHNICIAN']}>
                  <Categories />
                </ProtectedRoute>
              }
            />
            <Route
              path="assets"
              element={
                <ProtectedRoute roles={['ADMIN', 'HOTLINE', 'TECHNICIAN', 'REQUESTER']}>
                  <Assets />
                </ProtectedRoute>
              }
            />
            <Route
              path="ai-weekly-reports"
              element={
                <ProtectedRoute permission="aiweeklyreports.manage">
                  <AiWeeklyReports />
                </ProtectedRoute>
              }
            />
            <Route path="demandes" element={<RequestsHub />} />
            <Route path="validations" element={<ProtectedRoute><ManagerApprovals /></ProtectedRoute>} />
            <Route path="form-request" element={<FormRequest kind="REPORTING" />} />
            <Route path="requests" element={<FormRequest kind="REQUEST" />} />
          </Route>
        </Routes>
        </MinTimeLoader>
      </Suspense>
    </ErrorBoundary>
  );
}
