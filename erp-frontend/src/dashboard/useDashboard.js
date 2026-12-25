import useSWR from 'swr';
import api from '../api/client';

const fetcher = (url) => api.get(url).then(({ data }) => data);

// Les widgets gardent leur dernier rendu pendant un rafraîchissement (pas de
// flash de squelette) et évitent de rejouer la même requête en rafale.
const SWR_OPTS = { keepPreviousData: true, dedupingInterval: 15000 };

// ── Dashboard configs ──
export function useDashboards() {
  const { data, error, isLoading, mutate } = useSWR('/dashboards', fetcher, SWR_OPTS);
  return { dashboards: data || [], isLoading, error, mutate };
}

export function useDashboard(id) {
  const { data, error, isLoading, mutate } = useSWR(id ? `/dashboards/${id}` : null, fetcher, SWR_OPTS);
  return { dashboard: data, isLoading, error, mutate };
}

// ── Dashboard data (existing endpoints, now with SWR) ──
// scope : 'all' (défaut) | 'open' | 'closed' — sélecteur par widget.
// enabled=false → clé nulle, la requête n'est émise que si un widget le demande.
export function useDashboardStats(days = 30, scope = 'all', enabled = true) {
  const key = enabled ? `/dashboard/stats?days=${days}&scope=${scope}` : null;
  const { data, error, isLoading } = useSWR(key, fetcher, {
    ...SWR_OPTS,
    refreshInterval: 30000,
  });
  return { stats: data, isLoading, error };
}

export function useActivityTrend(days = 30) {
  const { data, error, isLoading } = useSWR(`/dashboard/activity-trend?days=${days}`, fetcher, SWR_OPTS);
  return { trend: Array.isArray(data) ? data : [], isLoading, error };
}

export function useRecentActivity() {
  const { data, error, isLoading } = useSWR('/dashboard/recent-activity', fetcher, SWR_OPTS);
  return { activity: data || [], isLoading, error };
}

export function useTechnicianPerformance(days = 30) {
  const { data, error, isLoading } = useSWR(`/dashboard/technician-performance?days=${days}`, fetcher, SWR_OPTS);
  return { techPerformance: data || [], isLoading, error };
}

export function useSlaAnalytics(days = 30) {
  const { data, error, isLoading } = useSWR(`/dashboard/sla-analytics?days=${days}`, fetcher, SWR_OPTS);
  return { slaAnalytics: data, isLoading, error };
}

export function useIntegrations() {
  const { data, error, isLoading } = useSWR('/dashboard/integrations', fetcher, SWR_OPTS);
  return { integrations: data, isLoading, error };
}

export function usePendingApprovals() {
  const { data, error, isLoading } = useSWR('/dashboard/pending-approvals', fetcher, SWR_OPTS);
  return { pendingApprovals: data || [], isLoading, error };
}

export function usePendingAiDrafts() {
  const { data, error, isLoading } = useSWR('/dashboard/pending-ai-drafts', fetcher, SWR_OPTS);
  return { pendingAiDrafts: data || [], isLoading, error };
}

export function useNeedsReview() {
  const { data, error, isLoading } = useSWR('/dashboard/needs-human-review', fetcher, SWR_OPTS);
  return { needsReview: data || [], isLoading, error };
}

export function useReplySuggestions() {
  const { data, error, isLoading } = useSWR('/tickets/reply-suggestions?limit=50', fetcher, SWR_OPTS);
  return { replySuggestions: data || [], isLoading, error };
}

export function useTicketHeatmap(weeks = 20) {
  const { data, error, isLoading } = useSWR(`/dashboard/ticket-heatmap?weeks=${weeks}`, fetcher, SWR_OPTS);
  return { heatmap: data, isLoading, error };
}

export function useWorkloadByTeam() {
  const { data, error, isLoading } = useSWR('/dashboard/workload-by-team', fetcher, {
    ...SWR_OPTS,
    refreshInterval: 30000,
  });
  return { workloadByTeam: data || [], isLoading, error };
}
