import { useEffect, useState, useMemo } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import api from '../../api/client';
import ConfirmDialog from '../../components/ConfirmDialog';
import Toggle from '../../components/Toggle';
import DataGrid from '../../components/DataGrid';
import { Zap, BarChart3, AlertTriangle, Power, Settings, Eye, Clock, History, Bot, ShieldCheck } from 'lucide-react';

const inputClass =
  'bg-surface border border-outline-variant/60 rounded-xl px-3.5 py-2 font-body-sm text-body-sm text-on-surface focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary transition-all duration-300';

const itemVariants = {
  hidden: { opacity: 0, y: 12 },
  visible: { opacity: 1, y: 0 },
};

const PROVIDER_ICONS = {
  openai: 'smart_toy',
  anthropic: 'person',
  gemini: 'spa',
  mistral: 'air',
  nvidia: 'stadia_controller',
};

// Un modèle d'embedding n'expose pas /chat/completions (ni /generateContent côté Gemini) :
// le backend bascule alors sur l'endpoint d'embedding. Le nom est vérifié en plus du type
// car la synchronisation des modèles depuis l'API les crée tous en CHAT.
function isTestableModel(model) {
  return model.type === 'CHAT' || model.type === 'EMBEDDING' || /embedding/i.test(model.name || '');
}

function ProviderModal({ provider, onClose, onUpdate }) {
  const [tab, setTab] = useState('models');
  const [syncing, setSyncing] = useState(null);
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [testResults, setTestResults] = useState({});
  const [testModelResults, setTestModelResults] = useState({});
  const [modelForm, setModelForm] = useState({ name: '', label: '', type: 'CHAT' });
  const [keyForm, setKeyForm] = useState({ label: '', apiKey: '', modelId: '', isDefault: false });
  const [pendingDelete, setPendingDelete] = useState(null);
  const [deleting, setDeleting] = useState(false);

  async function handleUpdateProvider(id, field, value) {
    try {
      await api.patch(`/ai-providers/${id}`, { [field]: value });
      onUpdate();
    } catch (err) {
      setError(err.response?.data?.error || 'Erreur');
    }
  }

  async function handleSyncModels(providerId) {
    setError('');
    setInfo('');
    setSyncing(providerId);
    try {
      const { data } = await api.post(`/ai-providers/${providerId}/sync-models`);
      setInfo(data.added > 0 ? `${data.added} nouveau(x) modèle(s) ajouté(s).` : 'Aucun nouveau modèle disponible.');
      onUpdate();
    } catch (err) {
      setError(err.response?.data?.error || 'Erreur lors de la synchronisation');
    } finally {
      setSyncing(null);
    }
  }

  async function handleAddModel(providerId, e) {
    e.preventDefault();
    if (!modelForm.name) return;
    setSubmitting(true);
    try {
      await api.post(`/ai-providers/${providerId}/models`, { ...modelForm, type: modelForm.type || 'CHAT' });
      setModelForm({ name: '', label: '', type: 'CHAT' });
      onUpdate();
    } catch (err) {
      setError(err.response?.data?.error || "Erreur lors de l'ajout du modèle");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSetDefaultModel(modelId) {
    try {
      await api.patch(`/ai-providers/models/${modelId}`, { isDefault: true });
      onUpdate();
    } catch (err) {
      setError(err.response?.data?.error || 'Erreur');
    }
  }

  async function handleToggleModelActive(modelId, isActive) {
    try {
      await api.patch(`/ai-providers/models/${modelId}`, { isActive });
      onUpdate();
    } catch (err) {
      setError(err.response?.data?.error || 'Erreur');
    }
  }

  async function handleAddKey(providerId, e) {
    e.preventDefault();
    if (!keyForm.label || !keyForm.apiKey) return;
    setSubmitting(true);
    try {
      await api.post(`/ai-providers/${providerId}/keys`, {
        label: keyForm.label,
        apiKey: keyForm.apiKey,
        modelId: keyForm.modelId ? Number(keyForm.modelId) : null,
        isDefault: !!keyForm.isDefault,
      });
      setKeyForm({ label: '', apiKey: '', modelId: '', isDefault: false });
      onUpdate();
    } catch (err) {
      setError(err.response?.data?.error || "Erreur lors de l'ajout de la clé");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleToggleKeyActive(keyId, isActive) {
    try {
      await api.patch(`/ai-providers/keys/${keyId}`, { isActive });
      onUpdate();
    } catch (err) {
      setError(err.response?.data?.error || 'Erreur');
    }
  }

  async function handleSetDefaultKey(keyId) {
    try {
      await api.patch(`/ai-providers/keys/${keyId}`, { isDefault: true });
      onUpdate();
    } catch (err) {
      setError(err.response?.data?.error || 'Erreur');
    }
  }

  async function handleTestKey(keyId) {
    setTestResults((prev) => ({ ...prev, [keyId]: { loading: true } }));
    try {
      const { data } = await api.post(`/ai-providers/keys/${keyId}/test`);
      setTestResults((prev) => ({ ...prev, [keyId]: { loading: false, ...data } }));
      setTimeout(() => setTestResults((prev) => { const n = { ...prev }; delete n[keyId]; return n; }), 8000);
    } catch (err) {
      setTestResults((prev) => ({ ...prev, [keyId]: { loading: false, ok: false, error: err.response?.data?.error || err.message } }));
    }
  }

  async function handleTestModel(modelId) {
    setTestModelResults((prev) => ({ ...prev, [modelId]: { loading: true } }));
    try {
      const { data } = await api.post(`/ai-providers/models/${modelId}/test`);
      setTestModelResults((prev) => ({ ...prev, [modelId]: { loading: false, ...data } }));
      setTimeout(() => setTestModelResults((prev) => { const n = { ...prev }; delete n[modelId]; return n; }), 8000);
    } catch (err) {
      setTestModelResults((prev) => ({ ...prev, [modelId]: { loading: false, ok: false, error: err.response?.data?.error || err.message } }));
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center p-4 pt-12 sm:p-8 overflow-y-auto">
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        onClick={() => onClose()}
        className="fixed inset-0 bg-black/70 backdrop-blur-md cursor-pointer"
      />
      <motion.div
        initial={{ opacity: 0, scale: 0.95, y: 20 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.95, y: 20 }}
        transition={{ type: 'spring', stiffness: 300, damping: 28 }}
        className="relative bg-surface border border-outline-variant/40 rounded-3xl shadow-2xl w-full max-w-4xl max-h-[90vh] flex flex-col"
      >
        {/* En-tête */}
        <div className="flex items-center justify-between p-6 pb-4 border-b border-outline-variant/30 shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-12 h-12 bg-surface-container-low rounded-xl border border-outline-variant/50 flex items-center justify-center shadow-sm">
              <span className="material-symbols-outlined text-primary text-2xl">{PROVIDER_ICONS[provider.name] || 'memory'}</span>
            </div>
            <div>
              <h3 className="text-lg font-bold text-on-surface flex items-center gap-2">
                {provider.label}
                <span className="border border-outline-variant/50 text-on-surface-variant px-2 py-0.5 rounded-full text-[10px] uppercase font-semibold">{provider.name}</span>
                {provider.isActive && (
                  <span className="bg-emerald-500/10 text-emerald-600 border border-emerald-500/20 px-2 py-0.5 rounded-full text-[10px] uppercase font-bold">Actif</span>
                )}
              </h3>
            </div>
          </div>
          <motion.button
            onClick={onClose}
            whileHover={{ scale: 1.1, rotate: 90 }}
            whileTap={{ scale: 0.9 }}
            className="p-1.5 rounded-xl text-on-surface-variant hover:text-on-surface hover:bg-surface-container transition-all"
          >
            <span className="material-symbols-outlined text-lg">close</span>
          </motion.button>
        </div>

        <div className="flex-1 overflow-y-auto p-6 space-y-5">
          {error && (
            <motion.div initial={{ opacity: 0, y: -8 }} animate={{ opacity: 1, y: 0 }}
              className="border border-red-500/20 bg-red-500/5 text-red-500 p-3 rounded-xl text-xs"
            >{error}</motion.div>
          )}
          {info && (
            <motion.div initial={{ opacity: 0, y: -8 }} animate={{ opacity: 1, y: 0 }}
              className="border border-emerald-500/20 bg-emerald-500/5 text-emerald-600 dark:text-emerald-400 p-3 rounded-xl text-xs"
            >{info}</motion.div>
          )}

          {/* Infos provider */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <label className="flex flex-col gap-1">
              <span className="text-[11px] font-semibold text-on-surface-variant uppercase tracking-wider">Identifiant technique</span>
              <input className={inputClass} value={provider.name} disabled />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-[11px] font-semibold text-on-surface-variant uppercase tracking-wider">URL de base</span>
              <input className={inputClass} defaultValue={provider.baseUrl || ''}
                onBlur={(e) => handleUpdateProvider(provider.id, 'baseUrl', e.target.value)}
                placeholder="https://api.openai.com/v1"
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-[11px] font-semibold text-on-surface-variant uppercase tracking-wider">Actif</span>
              <div className="flex items-center h-full pt-1">
                <Toggle checked={provider.isActive} onChange={(v) => handleUpdateProvider(provider.id, 'isActive', v)} />
              </div>
            </label>
          </div>

          {/* Onglets */}
          <div className="flex gap-1 p-1 rounded-xl bg-surface-container-high/50 w-fit">
            <button onClick={() => setTab('models')}
              className={`px-4 py-2 rounded-lg text-xs font-semibold transition-all ${tab === 'models' ? 'bg-primary text-white shadow-sm' : 'text-on-surface-variant hover:text-on-surface'}`}
            >
              <span className="material-symbols-outlined text-[14px] mr-1.5 align-middle">deployed_code</span>
              Modèles ({provider.models.length})
            </button>
            <button onClick={() => setTab('keys')}
              className={`px-4 py-2 rounded-lg text-xs font-semibold transition-all ${tab === 'keys' ? 'bg-primary text-white shadow-sm' : 'text-on-surface-variant hover:text-on-surface'}`}
            >
              <span className="material-symbols-outlined text-[14px] mr-1.5 align-middle">key</span>
              Clés API ({provider.keys.length})
            </button>
          </div>

          {/* Contenu des onglets */}
          {tab === 'models' && (
            <div className="space-y-4">
              <div className="border border-outline-variant/50 rounded-xl overflow-hidden bg-surface-container-lowest">
                <DataGrid
                  storageKey="ai-providers-models"
                  columns={[
                    { field: 'name', headerName: 'Nom', flex: 1, cellRenderer: (p) => <span className="font-semibold">{p.value}</span> },
                    { field: 'label', headerName: 'Libellé', width: 150, cellRenderer: (p) => <span className="text-on-surface-variant">{p.value || '-'}</span> },
                    { field: 'type', headerName: 'Type', width: 100, cellRenderer: (p) => <span className="border border-outline-variant/50 px-2 py-0.5 rounded-full text-[10px] uppercase font-semibold">{p.value === 'EMBEDDING' ? 'Embedding' : p.value === 'RERANK' ? 'Reranker' : 'Chat'}</span> },
                    { field: 'isDefault', headerName: 'Par défaut', width: 90, cellRenderer: (p) => <div className="flex justify-center"><input type="radio" className="accent-primary w-4 h-4 cursor-pointer" name={`modal-default-model-${provider.id}`} checked={p.value} onChange={() => handleSetDefaultModel(p.data.id)} /></div> },
                    { field: 'isActive', headerName: 'Actif', width: 80, cellRenderer: (p) => <div className="flex justify-center"><input type="checkbox" className="w-4 h-4 accent-primary cursor-pointer" checked={p.value} onChange={(e) => handleToggleModelActive(p.data.id, e.target.checked)} /></div> },
                    { field: 'actions', headerName: '', width: 140, sortable: false, filter: false, cellRenderer: (p) => (
                      <div className="flex items-center justify-end gap-1">
                        {isTestableModel(p.data) && <><motion.button onClick={() => handleTestModel(p.data.id)} disabled={testModelResults[p.data.id]?.loading} whileHover={{ scale: 1.1 }} whileTap={{ scale: 0.9 }} className="flex items-center gap-1 px-2 py-1 rounded-lg text-[10px] font-semibold border border-outline-variant/30 text-on-surface-variant hover:border-primary/40 hover:text-primary disabled:opacity-50"><span className="material-symbols-outlined text-[12px]">network_check</span></motion.button>{testModelResults[p.data.id] && !testModelResults[p.data.id].loading && <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[9px] font-bold border ${testModelResults[p.data.id].ok ? 'bg-emerald-500/10 text-emerald-600 border-emerald-500/20' : 'bg-red-500/10 text-red-500 border-red-500/20'}`}><span className="material-symbols-outlined text-[9px]">{testModelResults[p.data.id].ok ? 'check_circle' : 'cancel'}</span>{testModelResults[p.data.id].ok ? (testModelResults[p.data.id].dimensions ? `${testModelResults[p.data.id].dimensions}d · ${testModelResults[p.data.id].latencyMs}ms` : `${testModelResults[p.data.id].latencyMs}ms`) : 'Échec'}</span>}</>}
                        <DeleteButton onClick={() => setPendingDelete({ type: 'model', id: p.data.id })} />
                      </div>
                    ) },
                  ]}
                  rowData={provider.models}
                  pagination={false}
                  headerHeight={36}
                  rowHeight={40}
                  height={Math.min(400, Math.max(120, (provider.models?.length || 0) * 40 + 40))}
                  noRowsText="Aucun modèle configuré"
                />
              </div>

              {/* Ajouter un modèle */}
              <form onSubmit={(e) => handleAddModel(provider.id, e)} className="flex flex-wrap gap-2">
                <input className={`${inputClass} flex-1 min-w-[140px]`} placeholder="Nom du modèle (ex: gpt-4o)"
                  value={modelForm.name}
                  onChange={(e) => setModelForm({ ...modelForm, name: e.target.value })}
                />
                <input className={`${inputClass} flex-1 min-w-[140px]`} placeholder="Libellé (optionnel)"
                  value={modelForm.label}
                  onChange={(e) => setModelForm({ ...modelForm, label: e.target.value })}
                />
                <select className={inputClass} value={modelForm.type}
                  onChange={(e) => setModelForm({ ...modelForm, type: e.target.value })}
                >
                  <option value="CHAT">Chat</option>
                  <option value="EMBEDDING">Embedding</option>
                  <option value="RERANK">Reranker</option>
                </select>
                <motion.button type="submit" disabled={submitting}
                  whileHover={{ scale: 1.03 }} whileTap={{ scale: 0.96 }}
                  className="px-4 py-2 border border-outline-variant/50 rounded-xl bg-surface hover:bg-surface-container-high transition-all text-xs font-semibold shadow-sm disabled:opacity-50 flex items-center gap-1"
                >
                  <span className="material-symbols-outlined text-[14px]">add</span>
                  Ajouter
                </motion.button>
              </form>

              <div className="flex justify-end">
                <motion.button onClick={() => handleSyncModels(provider.id)}
                  disabled={syncing === provider.id}
                  whileHover={{ scale: 1.03 }} whileTap={{ scale: 0.96 }}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold text-primary border border-primary/30 hover:bg-primary/5 disabled:opacity-50 transition-colors"
                >
                  <motion.span animate={syncing === provider.id ? { rotate: 360 } : { rotate: 0 }}
                    transition={syncing === provider.id ? { repeat: Infinity, duration: 1, ease: 'linear' } : {}}
                    className="material-symbols-outlined text-[14px]"
                  >sync</motion.span>
                  {syncing === provider.id ? 'Synchro...' : 'Synchroniser les modèles depuis le provider'}
                </motion.button>
              </div>
            </div>
          )}

          {tab === 'keys' && (
            <div className="space-y-4">
              <div className="border border-outline-variant/50 rounded-xl overflow-hidden bg-surface-container-lowest">
                <DataGrid
                  storageKey="ai-providers-keys"
                  columns={[
                    { field: 'label', headerName: 'Libellé', flex: 1, cellRenderer: (p) => <span className="font-semibold">{p.value}</span> },
                    { field: 'apiKey', headerName: 'Clé', width: 200, cellRenderer: (p) => <span className="font-mono text-on-surface-variant truncate max-w-[160px] block">{p.value}</span> },
                    { field: 'modelName', headerName: 'Modèle', width: 150, valueGetter: (p) => p.data.model?.name || 'Tous les modèles', cellRenderer: (p) => <span className="text-on-surface-variant font-medium">{p.value}</span> },
                    { field: 'isDefault', headerName: 'Par défaut', width: 90, cellRenderer: (p) => <div className="flex justify-center"><input type="radio" className="accent-primary w-4 h-4 cursor-pointer" name={`modal-default-key-${provider.id}`} checked={p.value} onChange={() => handleSetDefaultKey(p.data.id)} /></div> },
                    { field: 'isActive', headerName: 'Actif', width: 80, cellRenderer: (p) => <div className="flex justify-center"><input type="checkbox" className="w-4 h-4 accent-primary cursor-pointer" checked={p.value} onChange={(e) => handleToggleKeyActive(p.data.id, e.target.checked)} /></div> },
                    { field: 'actions', headerName: '', width: 140, sortable: false, filter: false, cellRenderer: (p) => (
                      <div className="flex items-center justify-end gap-1">
                        <motion.button onClick={() => handleTestKey(p.data.id)} disabled={testResults[p.data.id]?.loading} whileHover={{ scale: 1.1 }} whileTap={{ scale: 0.9 }} className="flex items-center gap-1 px-2 py-1 rounded-lg text-[10px] font-semibold border border-outline-variant/30 text-on-surface-variant hover:border-primary/40 hover:text-primary disabled:opacity-50"><span className="material-symbols-outlined text-[12px]">network_check</span></motion.button>
                        {testResults[p.data.id] && !testResults[p.data.id].loading && <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[9px] font-bold border ${testResults[p.data.id].ok ? 'bg-emerald-500/10 text-emerald-600 border-emerald-500/20' : 'bg-red-500/10 text-red-500 border-red-500/20'}`}><span className="material-symbols-outlined text-[9px]">{testResults[p.data.id].ok ? 'check_circle' : 'cancel'}</span>{testResults[p.data.id].ok ? `${testResults[p.data.id].latencyMs}ms` : 'Échec'}</span>}
                        <DeleteButton onClick={() => setPendingDelete({ type: 'key', id: p.data.id })} />
                      </div>
                    ) },
                  ]}
                  rowData={provider.keys}
                  pagination={false}
                  headerHeight={36}
                  rowHeight={40}
                  height={Math.min(400, Math.max(120, (provider.keys?.length || 0) * 40 + 40))}
                  noRowsText="Aucune clé configurée"
                />
              </div>

              {/* Ajouter une clé */}
              <form onSubmit={(e) => handleAddKey(provider.id, e)} className="flex flex-wrap gap-2 items-center">
                <input className={`${inputClass} flex-1 min-w-[140px]`} placeholder="Libellé (ex: Clé prod)"
                  value={keyForm.label}
                  onChange={(e) => setKeyForm({ ...keyForm, label: e.target.value })}
                />
                <input type="password" className={`${inputClass} flex-1 min-w-[140px]`} placeholder="Clé API"
                  value={keyForm.apiKey}
                  onChange={(e) => setKeyForm({ ...keyForm, apiKey: e.target.value })}
                />
                <select className={inputClass} value={keyForm.modelId}
                  onChange={(e) => setKeyForm({ ...keyForm, modelId: e.target.value })}
                >
                  <option value="">Tous les modèles</option>
                  {provider.models.map((m) => (
                    <option key={m.id} value={m.id}>{m.name}</option>
                  ))}
                </select>
                <label className="flex items-center gap-1.5 text-xs text-on-surface-variant cursor-pointer">
                  <input type="checkbox" className="w-4 h-4 accent-primary cursor-pointer"
                    checked={keyForm.isDefault}
                    onChange={(e) => setKeyForm({ ...keyForm, isDefault: e.target.checked })}
                  />
                  Par défaut
                </label>
                <motion.button type="submit" disabled={submitting}
                  whileHover={{ scale: 1.03 }} whileTap={{ scale: 0.96 }}
                  className="px-4 py-2 border border-outline-variant/50 rounded-xl bg-surface hover:bg-surface-container-high transition-all text-xs font-semibold shadow-sm disabled:opacity-50 flex items-center gap-1"
                >
                  <span className="material-symbols-outlined text-[14px]">add</span>
                  Ajouter
                </motion.button>
              </form>
            </div>
          )}
        </div>

        <ConfirmDialog
          open={!!pendingDelete}
          title={pendingDelete?.type === 'model' ? 'Supprimer le modèle' : 'Supprimer la clé API'}
          message="Cette action est irréversible."
          confirmLabel="Supprimer"
          danger
          loading={deleting}
          onConfirm={async () => {
            setDeleting(true);
            // Optimistic update : retirer immédiatement l'item du state local
            // pour une UX instantanée sans attendre le refresh serveur.
            if (pendingDelete.type === 'model') {
              try {
                await api.delete(`/ai-providers/models/${pendingDelete.id}`);
                setPendingDelete(null);
                onUpdate();
              } catch (err) {
                setError(err.response?.data?.error || 'Erreur de suppression');
              } finally {
                setDeleting(false);
              }
            } else {
              try {
                await api.delete(`/ai-providers/keys/${pendingDelete.id}`);
                setPendingDelete(null);
                onUpdate();
              } catch (err) {
                setError(err.response?.data?.error || 'Erreur de suppression');
              } finally {
                setDeleting(false);
              }
            }
          }}
          onCancel={() => setPendingDelete(null)}
        />
      </motion.div>
    </div>
  );
}

function DeleteButton({ onClick }) {
  return (
    <motion.button onClick={onClick}
      whileHover={{ scale: 1.15, color: 'var(--color-error)' }}
      whileTap={{ scale: 0.9 }}
      className="text-on-surface-variant hover:text-error transition-colors p-1"
    >
      <span className="material-symbols-outlined text-[14px]">delete</span>
    </motion.button>
  );
}

export default function AiProvidersTab() {
  const [providers, setProviders] = useState([]);
  const [error, setError] = useState('');
  const [providerForm, setProviderForm] = useState({ name: '', label: '', baseUrl: '' });
  const [submitting, setSubmitting] = useState(false);
  const [selectedProvider, setSelectedProvider] = useState(null);
  const [pendingDelete, setPendingDelete] = useState(null);
  const [deleting, setDeleting] = useState(false);
  const [voiceModelId, setVoiceModelId] = useState(null);
  const [intentModelId, setIntentModelId] = useState(null);
  const [saving, setSaving] = useState(false);
  const [aiSettings, setAiSettings] = useState({ aiEnabled: true, aiDailyTokenBudget: 100000, aiTokenAlertThreshold: 0.8, aiTokenAlertRecipients: [] });
  const [aiUsage, setAiUsage] = useState(null);
  const [loadingUsage, setLoadingUsage] = useState(false);
  // Arrêt d'urgence (kill switch) : état lu à part, car il doit refléter la base
  // immédiatement après un clic — indépendamment des autres réglages de la page.
  const [killSwitch, setKillSwitch] = useState({ active: false, reason: null, activatedAt: null, activatedBy: null, writesEnabled: true });
  const [killPending, setKillPending] = useState(false);
  // Gouvernance avancée des outils + journal des actions de Marie.
  const [governance, setGovernance] = useState({ dryRun: false, roleTools: null, rateLimitPerMinute: 0, dailyQuota: 0, confirmationTtlSeconds: 600, roles: [], tools: [] });
  const [govRole, setGovRole] = useState('TECHNICIAN');
  const [govSaving, setGovSaving] = useState(false);
  const [aiLogs, setAiLogs] = useState([]);
  const [logsLoading, setLogsLoading] = useState(false);

  // Liste de tous les modèles pour le sélecteur vocal
  const allModels = useMemo(() => {
    return providers.flatMap((p) =>
      (p.models || []).map((m) => ({
        id: m.id,
        name: m.name,
        providerLabel: p.label,
      }))
    );
  }, [providers]);

  // Rafraîchit la liste ET le fournisseur ouvert dans la modale (sans la fermer) : après une
  // action (modèle par défaut, suppression, sync...), le contenu affiché doit refléter la base
  // immédiatement, pas au prochain clic.
  // Cache-Control: no-cache est injecté par l'intercepteur axios (api/client.js) : le navigateur
  // ne sert jamais une copie locale — le serveur répond depuis son cache in-memory (TTL 5s).
  function refresh() {
    api.get('/ai-providers')
      .then(({ data }) => {
        setProviders(data);
        setSelectedProvider((current) => (current ? data.find((p) => p.id === current.id) || null : current));
      })
      .catch((err) => setError(err.response?.data?.error || 'Erreur de chargement'));
    // Charger le modèle vocal depuis les settings
    api.get('/system-settings')
      .then(({ data }) => {
        setVoiceModelId(data.voiceAiModelId || null);
        setIntentModelId(data.intentAiModelId || null);
        setAiSettings({
          aiEnabled: data.aiEnabled !== false,
          aiDailyTokenBudget: data.aiDailyTokenBudget || 100000,
          aiTokenAlertThreshold: data.aiTokenAlertThreshold || 0.8,
          aiTokenAlertRecipients: data.aiTokenAlertRecipients || [],
        });
      })
      .catch(() => {});
    api.get('/system-settings/ai-kill-switch')
      .then(({ data }) => setKillSwitch({
        active: data.active === true,
        reason: data.reason || null,
        activatedAt: data.activatedAt || null,
        activatedBy: data.activatedBy || null,
        writesEnabled: data.writesEnabled !== false,
      }))
      .catch(() => {});
    api.get('/system-settings/ai-governance')
      .then(({ data }) => setGovernance((prev) => ({ ...prev, ...data })))
      .catch(() => {});
    setLogsLoading(true);
    api.get('/audit-logs', { params: { domain: 'IA', page: 1, pageSize: 12 } })
      .then(({ data }) => setAiLogs(data.logs || []))
      .catch(() => {})
      .finally(() => setLogsLoading(false));
    // Charger les stats d'usage IA
    setLoadingUsage(true);
    api.get('/system/ai-usage?days=7')
      .then(({ data }) => setAiUsage(data))
      .catch(() => {})
      .finally(() => setLoadingUsage(false));
  }

  useEffect(() => refresh(), []);

  async function handleUpdateVoiceModel(modelId) {
    setSaving(true);
    try {
      await api.patch('/system-settings', { voiceAiModelId: modelId });
      setVoiceModelId(modelId);
    } catch (err) {
      setError(err.response?.data?.error || 'Erreur lors de la mise à jour');
    } finally {
      setSaving(false);
    }
  }

  async function handleUpdateIntentModel(modelId) {
    setSaving(true);
    try {
      await api.patch('/system-settings', { intentAiModelId: modelId });
      setIntentModelId(modelId);
    } catch (err) {
      setError(err.response?.data?.error || 'Erreur lors de la mise à jour');
    } finally {
      setSaving(false);
    }
  }

  // Arrêt d'urgence : confirmation explicite (un clic accidentel couperait tout le service).
  // L'activation est auditée côté serveur et ferme les sessions vocales en cours.
  async function handleToggleKillSwitch(enabled) {
    if (enabled && !window.confirm("Activer l'arrêt d'urgence IA ?\n\nTous les appels IA et toutes les actions de l'assistant seront bloqués immédiatement, et les sessions vocales en cours seront fermées.")) {
      return;
    }
    setKillPending(true);
    try {
      const { data } = await api.post('/system-settings/ai-kill-switch', {
        enabled,
        reason: enabled ? 'Arrêt d’urgence depuis Paramètres > IA' : null,
      });
      setKillSwitch({
        active: data.active === true,
        reason: data.reason || null,
        activatedAt: data.activatedAt || null,
        activatedBy: data.activatedBy || null,
        writesEnabled: killSwitch.writesEnabled,
      });
    } catch (err) {
      setError(err.response?.data?.error || 'Erreur lors du changement d’état');
    } finally {
      setKillPending(false);
    }
  }

  async function handleToggleWrites(enabled) {
    setKillPending(true);
    try {
      const { data } = await api.post('/system-settings/ai-writes', { enabled });
      setKillSwitch((prev) => ({ ...prev, writesEnabled: data.writesEnabled !== false }));
    } catch (err) {
      setError(err.response?.data?.error || 'Erreur');
    } finally {
      setKillPending(false);
    }
  }

  async function saveGovernance(patch) {
    setGovSaving(true);
    try {
      const { data } = await api.patch('/system-settings/ai-governance', patch);
      setGovernance((prev) => ({ ...prev, ...data }));
    } catch (err) {
      setError(err.response?.data?.error || 'Erreur lors de la mise à jour de la gouvernance');
    } finally {
      setGovSaving(false);
    }
  }

  // roleTools : un rôle absent = non restreint ; une liste (même vide) = seuls ces outils.
  function roleToolsMap() {
    return governance.roleTools && typeof governance.roleTools === 'object' ? { ...governance.roleTools } : {};
  }

  function handleToggleRoleRestriction(enabled) {
    const map = roleToolsMap();
    if (enabled) {
      map[govRole] = (governance.tools || []).filter((t) => t.kind === 'read').map((t) => t.name);
    } else {
      delete map[govRole];
    }
    saveGovernance({ roleTools: Object.keys(map).length ? map : null });
  }

  function handleToggleRoleTool(toolName) {
    const map = roleToolsMap();
    const current = Array.isArray(map[govRole]) ? [...map[govRole]] : (governance.tools || []).map((t) => t.name);
    const next = current.includes(toolName) ? current.filter((n) => n !== toolName) : [...current, toolName];
    map[govRole] = next;
    saveGovernance({ roleTools: map });
  }

  function handleSetRolePreset(preset) {
    const map = roleToolsMap();
    const tools = governance.tools || [];
    map[govRole] = preset === 'read'
      ? tools.filter((t) => t.kind === 'read').map((t) => t.name)
      : tools.map((t) => t.name);
    saveGovernance({ roleTools: map });
  }

  const AI_LOG_LABELS = {
    AI_TOOL_EXECUTED: 'Outil exécuté',
    AI_TOOL_DENIED: 'Outil refusé',
    AI_SEQUENCE_CONFIRMED: 'Enchaînement confirmé',
    AI_DRY_RUN_PREVIEW: 'Aperçu (dry-run)',
    AI_KILL_SWITCH_ENABLED: 'Arrêt d’urgence activé',
    AI_KILL_SWITCH_DISABLED: 'Arrêt d’urgence désactivé',
    AI_WRITES_TOGGLED: 'Actions activées/désactivées',
    AI_TOOLS_POLICY_UPDATED: 'Politique des outils modifiée',
    AI_GOVERNANCE_UPDATED: 'Gouvernance modifiée',
    AI_TICKET_UPDATED: 'Ticket modifié',
    AI_TICKET_ESCALATED: 'Ticket escaladé',
    AI_TICKET_TIME_ADDED: 'Temps ajouté',
    AI_TICKETS_LINKED: 'Tickets liés',
    AI_REQUESTER_REPLIED: 'Réponse demandeur',
    AI_TICKETS_BULK_CLOSED: 'Clôture en masse',
    AI_KNOWLEDGE_ARTICLE_CREATED: 'Article KB créé',
  };

  const roleRestricted = Array.isArray(governance.roleTools?.[govRole]);
  const roleAllowed = roleRestricted
    ? governance.roleTools[govRole]
    : (governance.tools || []).map((t) => t.name);

  async function handleCreateProvider(e) {
    e.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      await api.post('/ai-providers', providerForm);
      setProviderForm({ name: '', label: '', baseUrl: '' });
      refresh();
    } catch (err) {
      setError(err.response?.data?.error || 'Erreur lors de la création');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleToggleProvider(id, isActive) {
    try {
      await api.patch(`/ai-providers/${id}`, { isActive });
      refresh();
    } catch (err) {
      setError(err.response?.data?.error || 'Erreur');
    }
  }

  return (
    <motion.div
      initial="hidden"
      animate="visible"
      variants={{ visible: { transition: { staggerChildren: 0.04 } } }}
      className="space-y-lg"
    >
      <AnimatePresence>
        {error && (
          <motion.div
            key="ai-error"
            initial={{ opacity: 0, height: 0, y: -8 }}
            animate={{ opacity: 1, height: 'auto', y: 0 }}
            exit={{ opacity: 0, height: 0, y: -8 }}
            transition={{ duration: 0.3 }}
            className="border border-red-500/20 bg-red-500/5 text-red-500 p-md rounded-xl text-xs overflow-hidden"
          >
            {error}
          </motion.div>
        )}
      </AnimatePresence>

      {/* Arrêt d'urgence (kill switch) */}
      <motion.div variants={itemVariants} className={`bento-card p-lg ${killSwitch.active ? 'border-2 border-red-500/50' : ''}`}>
        <div className="flex items-center gap-3 mb-4">
          <div className={`w-10 h-10 rounded-xl flex items-center justify-center ${killSwitch.active ? 'bg-red-500/15' : 'bg-surface-container'}`}>
            <Power className={`w-5 h-5 ${killSwitch.active ? 'text-red-600 dark:text-red-400' : 'text-on-surface-variant'}`} />
          </div>
          <div>
            <h3 className="font-headline-sm text-headline-sm text-on-surface font-bold">Arrêt d'urgence</h3>
            <p className="font-body-xs text-body-xs text-on-surface-variant">
              Coupe immédiatement tous les appels IA et toutes les actions de l'agent, sans redémarrage.
            </p>
          </div>
        </div>

        {killSwitch.active && (
          <div className="mb-4 rounded-xl border border-red-500/30 bg-red-500/5 p-md text-xs text-red-600 dark:text-red-400 space-y-1">
            <div className="font-semibold">L'IA est arrêtée.</div>
            {killSwitch.reason && <div>Motif : {killSwitch.reason}</div>}
            <div>
              Actionné par {killSwitch.activatedBy || 'un administrateur'}
              {killSwitch.activatedAt ? ` le ${new Date(killSwitch.activatedAt).toLocaleString('fr-FR')}` : ''}.
            </div>
          </div>
        )}

        <div className="space-y-md">
          <div className="flex items-center justify-between gap-md">
            <div>
              <div className="font-body-sm text-body-sm text-on-surface font-semibold">Arrêt d'urgence</div>
              <p className="text-xs text-on-surface-variant">Bloque le pipeline email, le chatbot, l'assistant vocal et tous les outils.</p>
            </div>
            <Toggle
              checked={killSwitch.active}
              onChange={handleToggleKillSwitch}
              disabled={killPending}
            />
          </div>
          <div className="flex items-center justify-between gap-md">
            <div>
              <div className="font-body-sm text-body-sm text-on-surface font-semibold">Actions de l'agent</div>
              <p className="text-xs text-on-surface-variant">Autorise la création de tickets, les suivis et les envois. Désactivé, l'assistant informe sans agir.</p>
            </div>
            <Toggle
              checked={killSwitch.writesEnabled}
              onChange={handleToggleWrites}
              disabled={killPending || killSwitch.active}
            />
          </div>
        </div>
      </motion.div>

      {/* Gouvernance avancée des outils de l'agent */}
      <motion.div variants={itemVariants} className="bento-card p-lg">
        <div className="flex items-center gap-3 mb-4">
          <div className="w-10 h-10 rounded-xl bg-amber-500/10 flex items-center justify-center">
            <ShieldCheck className="w-5 h-5 text-amber-600 dark:text-amber-400" />
          </div>
          <div>
            <h3 className="font-headline-sm text-headline-sm text-on-surface font-bold">Gouvernance des outils de l'agent</h3>
            <p className="font-body-xs text-body-xs text-on-surface-variant">
              Aperçu seul, activation par rôle, quota par utilisateur et durée de vie des confirmations. Appliqué sans redémarrage.
            </p>
          </div>
        </div>

        <div className="space-y-lg">
          <div className="flex items-center justify-between gap-md">
            <div>
              <div className="font-body-sm text-body-sm text-on-surface font-semibold flex items-center gap-1.5">
                <Eye className="w-4 h-4 text-amber-500" /> Mode aperçu seul (dry-run)
              </div>
              <p className="text-xs text-on-surface-variant">
                L'agent décrit ce qu'il ferait sans aucune écriture, aucun envoi et aucune programmation. Idéal pour une recette ou une démonstration.
              </p>
            </div>
            <Toggle
              checked={governance.dryRun === true}
              onChange={(v) => saveGovernance({ dryRun: v })}
              disabled={govSaving}
            />
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-md">
            <label className="flex flex-col gap-xs">
              <span className="text-[11px] font-semibold text-on-surface-variant uppercase tracking-wider">Actions / minute (par utilisateur)</span>
              <input
                type="number" min="0" max="1000" className={inputClass}
                value={governance.rateLimitPerMinute ?? 0}
                onChange={(e) => setGovernance((prev) => ({ ...prev, rateLimitPerMinute: parseInt(e.target.value) || 0 }))}
                onBlur={() => saveGovernance({ rateLimitPerMinute: governance.rateLimitPerMinute || 0 })}
                disabled={govSaving}
              />
              <span className="text-[10px] text-on-surface-variant">0 = illimité</span>
            </label>
            <label className="flex flex-col gap-xs">
              <span className="text-[11px] font-semibold text-on-surface-variant uppercase tracking-wider">Quota journalier (par utilisateur)</span>
              <input
                type="number" min="0" max="100000" className={inputClass}
                value={governance.dailyQuota ?? 0}
                onChange={(e) => setGovernance((prev) => ({ ...prev, dailyQuota: parseInt(e.target.value) || 0 }))}
                onBlur={() => saveGovernance({ dailyQuota: governance.dailyQuota || 0 })}
                disabled={govSaving}
              />
              <span className="text-[10px] text-on-surface-variant">0 = illimité · seules les actions d'écriture/envoi sont comptées</span>
            </label>
            <label className="flex flex-col gap-xs">
              <span className="text-[11px] font-semibold text-on-surface-variant uppercase tracking-wider flex items-center gap-1">
                <Clock className="w-3.5 h-3.5" /> Expiration des confirmations (s)
              </span>
              <input
                type="number" min="30" max="86400" className={inputClass}
                value={governance.confirmationTtlSeconds ?? 600}
                onChange={(e) => setGovernance((prev) => ({ ...prev, confirmationTtlSeconds: parseInt(e.target.value) || 600 }))}
                onBlur={() => saveGovernance({ confirmationTtlSeconds: governance.confirmationTtlSeconds || 600 })}
                disabled={govSaving}
              />
              <span className="text-[10px] text-on-surface-variant">Entre 30 s et 24 h — au-delà, l'action est oubliée</span>
            </label>
          </div>

          {/* Activation des outils par rôle */}
          <div className="rounded-xl border border-outline-variant/40 bg-surface-container-lowest p-md space-y-md">
            <div className="flex flex-wrap items-center justify-between gap-md">
              <div>
                <div className="font-body-sm text-body-sm text-on-surface font-semibold">Outils autorisés par rôle</div>
                <p className="text-xs text-on-surface-variant">
                  Un rôle non restreint conserve le comportement par défaut (sous réserve des interrupteurs globaux et des permissions).
                </p>
              </div>
              <select
                className={inputClass}
                value={govRole}
                onChange={(e) => setGovRole(e.target.value)}
                disabled={govSaving}
              >
                {(governance.roles || ['SUPERADMIN', 'ADMIN', 'HOTLINE', 'TECHNICIAN', 'REQUESTER']).map((role) => (
                  <option key={role} value={role}>{role}</option>
                ))}
              </select>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-md">
              <label className="flex items-center gap-2 text-xs text-on-surface font-medium cursor-pointer">
                <input
                  type="checkbox"
                  checked={roleRestricted}
                  onChange={(e) => handleToggleRoleRestriction(e.target.checked)}
                  disabled={govSaving}
                  className="accent-primary w-4 h-4"
                />
                Restreindre les outils du rôle {govRole}
              </label>
              {roleRestricted && (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => handleSetRolePreset('read')}
                    disabled={govSaving}
                    className="px-2.5 py-1 rounded-lg border border-outline-variant/50 text-[11px] font-semibold text-on-surface-variant hover:bg-surface-container-high cursor-pointer disabled:opacity-50"
                  >
                    Lecture seule
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSetRolePreset('all')}
                    disabled={govSaving}
                    className="px-2.5 py-1 rounded-lg border border-outline-variant/50 text-[11px] font-semibold text-on-surface-variant hover:bg-surface-container-high cursor-pointer disabled:opacity-50"
                  >
                    Tout autoriser
                  </button>
                </div>
              )}
            </div>

            {roleRestricted && (
              <div className="max-h-56 overflow-y-auto grid grid-cols-1 sm:grid-cols-2 gap-1.5 pr-1">
                {(governance.tools || []).map((tool) => (
                  <label key={tool.name} className="flex items-center gap-2 px-2 py-1.5 rounded-lg hover:bg-surface-container-high cursor-pointer">
                    <input
                      type="checkbox"
                      checked={roleAllowed.includes(tool.name)}
                      onChange={() => handleToggleRoleTool(tool.name)}
                      disabled={govSaving}
                      className="accent-primary w-4 h-4 shrink-0"
                    />
                    <span className="text-[11.5px] font-mono text-on-surface truncate flex-1" title={tool.name}>{tool.name}</span>
                    <span className={`text-[9.5px] uppercase px-1.5 py-0.5 rounded-full font-bold shrink-0 ${
                      tool.kind === 'read' ? 'bg-sky-500/10 text-sky-600 dark:text-sky-400'
                        : tool.kind === 'external' ? 'bg-rose-500/10 text-rose-600 dark:text-rose-400'
                          : 'bg-amber-500/10 text-amber-600 dark:text-amber-400'
                    }`}>
                      {tool.kind === 'read' ? 'lecture' : tool.kind === 'external' ? 'externe' : 'écriture'}
                    </span>
                  </label>
                ))}
              </div>
            )}
          </div>
        </div>
      </motion.div>

      {/* Journal des actions de Marie */}
      <motion.div variants={itemVariants} className="bento-card p-lg">
        <div className="flex items-center gap-3 mb-4">
          <div className="w-10 h-10 rounded-xl bg-purple-500/10 flex items-center justify-center">
            <History className="w-5 h-5 text-purple-600 dark:text-purple-400" />
          </div>
          <div className="flex-1 min-w-0">
            <h3 className="font-headline-sm text-headline-sm text-on-surface font-bold">Journal des actions de Marie</h3>
            <p className="font-body-xs text-body-xs text-on-surface-variant">Dernières exécutions, refus et confirmations d'outils (journal d'audit).</p>
          </div>
          <a
            href="/audit-logs?domain=IA"
            className="text-xs font-semibold text-primary hover:underline shrink-0"
          >
            Journal complet
          </a>
        </div>
        {logsLoading ? (
          <p className="text-xs text-on-surface-variant">Chargement du journal…</p>
        ) : aiLogs.length === 0 ? (
          <p className="text-xs text-on-surface-variant">Aucune action de l'agent enregistrée pour le moment.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-left text-[10px] uppercase tracking-wider text-on-surface-variant border-b border-outline-variant/40">
                  <th className="py-1.5 pr-3 font-semibold">Date</th>
                  <th className="py-1.5 pr-3 font-semibold">Utilisateur</th>
                  <th className="py-1.5 pr-3 font-semibold">Action</th>
                  <th className="py-1.5 pr-3 font-semibold">Cible</th>
                  <th className="py-1.5 font-semibold">Détail</th>
                </tr>
              </thead>
              <tbody>
                {aiLogs.map((log) => {
                  const meta = log.metadata && typeof log.metadata === 'object' ? log.metadata : null;
                  const detail = meta
                    ? [meta.tool && `outil ${meta.tool}`, meta.code && `code ${meta.code}`, meta.source && `via ${meta.source}`].filter(Boolean).join(' · ')
                    : '';
                  return (
                    <tr key={log.id} className="border-b border-outline-variant/20 last:border-0">
                      <td className="py-1.5 pr-3 text-on-surface-variant whitespace-nowrap">
                        {new Date(log.createdAt).toLocaleString('fr-FR')}
                      </td>
                      <td className="py-1.5 pr-3 text-on-surface truncate max-w-[160px]" title={log.actorEmail || ''}>
                        {log.actorEmail || '—'}
                      </td>
                      <td className="py-1.5 pr-3 text-on-surface font-medium whitespace-nowrap">
                        {AI_LOG_LABELS[log.action] || log.action}
                      </td>
                      <td className="py-1.5 pr-3 text-on-surface-variant truncate max-w-[160px]" title={log.targetLabel || ''}>
                        {log.targetLabel || '—'}
                      </td>
                      <td className="py-1.5 text-on-surface-variant truncate max-w-[220px]" title={detail}>
                        {detail || '—'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </motion.div>

      {/* Toggle global IA + Budget */}
      <motion.div variants={itemVariants} className="bento-card p-lg">
        <div className="flex items-center gap-3 mb-4">
          <div className="w-10 h-10 rounded-xl bg-violet-500/10 flex items-center justify-center">
            <Zap className="w-5 h-5 text-violet-600 dark:text-violet-400" />
          </div>
          <div>
            <h3 className="font-headline-sm text-headline-sm text-on-surface font-bold">Contrôle global de l'IA</h3>
            <p className="font-body-xs text-body-xs text-on-surface-variant">Active ou désactive toutes les fonctionnalités IA d'un coup.</p>
          </div>
        </div>
        <div className="space-y-md">
          <div className="flex items-center justify-between">
            <div>
              <div className="font-body-sm text-body-sm text-on-surface font-semibold">Intelligence artificielle</div>
              <p className="text-xs text-on-surface-variant">Désactive le pipeline email, le chatbot, le scanner de clôture et l'auto-assignation.</p>
            </div>
            <Toggle
              checked={aiSettings.aiEnabled}
              onChange={async (v) => {
                setSaving(true);
                try {
                  await api.patch('/system-settings', { aiEnabled: v });
                  setAiSettings((prev) => ({ ...prev, aiEnabled: v }));
                } catch (err) {
                  setError(err.response?.data?.error || 'Erreur');
                } finally {
                  setSaving(false);
                }
              }}
              disabled={saving}
            />
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-md">
            <label className="flex flex-col gap-xs">
              <span className="text-[11px] font-semibold text-on-surface-variant uppercase tracking-wider">Budget journalier (tokens)</span>
              <input type="number" className={inputClass} value={aiSettings.aiDailyTokenBudget}
                onChange={(e) => setAiSettings((prev) => ({ ...prev, aiDailyTokenBudget: parseInt(e.target.value) || 0 }))}
                onBlur={async () => {
                  setSaving(true);
                  try {
                    await api.patch('/system-settings', { aiDailyTokenBudget: aiSettings.aiDailyTokenBudget });
                  } catch (err) { setError(err.response?.data?.error || 'Erreur'); }
                  finally { setSaving(false); }
                }}
                disabled={!aiSettings.aiEnabled}
              />
            </label>
            <label className="flex flex-col gap-xs">
              <span className="text-[11px] font-semibold text-on-surface-variant uppercase tracking-wider">Seuil d'alerte (%)</span>
              <input type="number" step="0.05" min="0" max="1" className={inputClass} value={aiSettings.aiTokenAlertThreshold}
                onChange={(e) => setAiSettings((prev) => ({ ...prev, aiTokenAlertThreshold: parseFloat(e.target.value) || 0.8 }))}
                onBlur={async () => {
                  setSaving(true);
                  try {
                    await api.patch('/system-settings', { aiTokenAlertThreshold: aiSettings.aiTokenAlertThreshold });
                  } catch (err) { setError(err.response?.data?.error || 'Erreur'); }
                  finally { setSaving(false); }
                }}
                disabled={!aiSettings.aiEnabled}
              />
            </label>
          </div>
        </div>
      </motion.div>

      {/* Consommation IA (7 derniers jours) */}
      {aiUsage && (
        <motion.div variants={itemVariants} className="bento-card p-lg">
          <div className="flex items-center gap-3 mb-4">
            <div className="w-10 h-10 rounded-xl bg-blue-500/10 flex items-center justify-center">
              <BarChart3 className="w-5 h-5 text-blue-600 dark:text-blue-400" />
            </div>
            <div>
              <h3 className="font-headline-sm text-headline-sm text-on-surface font-bold">Consommation IA</h3>
              <p className="font-body-xs text-body-xs text-on-surface-variant">7 derniers jours</p>
            </div>
          </div>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-md">
            <div className="text-center p-3 bg-surface-container-lowest rounded-xl">
              <div className="text-2xl font-bold text-on-surface">{(aiUsage.todayTokens || 0).toLocaleString()}</div>
              <div className="text-[11px] text-on-surface-variant">Aujourd'hui</div>
            </div>
            <div className="text-center p-3 bg-surface-container-lowest rounded-xl">
              <div className="text-2xl font-bold text-on-surface">{(aiUsage.totalTokens || 0).toLocaleString()}</div>
              <div className="text-[11px] text-on-surface-variant">7 jours</div>
            </div>
            <div className="text-center p-3 bg-surface-container-lowest rounded-xl">
              <div className="text-2xl font-bold text-on-surface">{aiUsage.totalCalls || 0}</div>
              <div className="text-[11px] text-on-surface-variant">Appels IA</div>
            </div>
            <div className="text-center p-3 bg-surface-container-lowest rounded-xl">
              {aiUsage.budgetUsagePercent !== null ? (
                <>
                  <div className={`text-2xl font-bold ${aiUsage.budgetUsagePercent > 80 ? 'text-red-500' : aiUsage.budgetUsagePercent > 50 ? 'text-amber-500' : 'text-green-500'}`}>
                    {aiUsage.budgetUsagePercent}%
                  </div>
                  <div className="text-[11px] text-on-surface-variant">Budget utilisé</div>
                </>
              ) : (
                <>
                  <div className="text-2xl font-bold text-on-surface-variant">∞</div>
                  <div className="text-[11px] text-on-surface-variant">Budget</div>
                </>
              )}
            </div>
          </div>
          {aiUsage.byProvider?.length > 0 && (
            <div className="mt-4 space-y-2">
              {aiUsage.byProvider.map((p) => (
                <div key={p.provider} className="flex items-center justify-between text-xs">
                  <span className="text-on-surface-variant capitalize">{p.provider}</span>
                  <span className="text-on-surface font-medium">{(p._sum?.totalTokens || 0).toLocaleString()} tokens · {p._count?.id || 0} appels</span>
                </div>
              ))}
            </div>
          )}
          {aiUsage.todayTokens > 0 && aiUsage.dailyBudget > 0 && aiUsage.todayTokens > aiUsage.dailyBudget * 0.8 && (
            <div className="mt-4 flex items-center gap-2 p-3 bg-amber-500/10 border border-amber-500/20 rounded-xl text-xs text-amber-600">
              <AlertTriangle className="w-4 h-4" />
              Budget journalier à {Math.round(aiUsage.todayTokens / aiUsage.dailyBudget * 100)}%
            </div>
          )}
        </motion.div>
      )}

      {/* Ajouter un fournisseur */}
      <motion.div variants={itemVariants} className="bento-card p-lg">
        <div className="bento-card-header px-0 py-0 pb-md border-b border-outline-variant/40">
          <h3 className="font-headline-sm text-headline-sm text-on-surface font-bold">Ajouter un fournisseur</h3>
        </div>
        <form onSubmit={handleCreateProvider} className="grid grid-cols-1 md:grid-cols-3 gap-md items-end pt-md">
          <label className="flex flex-col gap-xs">
            <span className="text-[11px] font-semibold text-on-surface-variant uppercase tracking-wider">Identifiant technique</span>
            <input className={inputClass} value={providerForm.name}
              onChange={(e) => setProviderForm({ ...providerForm, name: e.target.value })}
              placeholder="ex: openai, anthropic" required
            />
          </label>
          <label className="flex flex-col gap-xs">
            <span className="text-[11px] font-semibold text-on-surface-variant uppercase tracking-wider">Nom affiché</span>
            <input className={inputClass} value={providerForm.label}
              onChange={(e) => setProviderForm({ ...providerForm, label: e.target.value })}
              placeholder="ex: OpenAI" required
            />
          </label>
          <label className="flex flex-col gap-xs">
            <span className="text-[11px] font-semibold text-on-surface-variant uppercase tracking-wider">URL de base (optionnel)</span>
            <input className={inputClass} value={providerForm.baseUrl}
              onChange={(e) => setProviderForm({ ...providerForm, baseUrl: e.target.value })}
              placeholder="https://api.openai.com/v1"
            />
          </label>
          <div className="md:col-span-3 flex justify-end">
            <motion.button type="submit" disabled={submitting}
              whileHover={{ scale: 1.03 }} whileTap={{ scale: 0.96 }}
              className="btn-gradient font-semibold py-2.5 px-6 rounded-xl shadow-md shadow-primary/10 hover:shadow-lg transition-all text-xs disabled:opacity-50 flex items-center gap-2"
            >
              {submitting && <span className="material-symbols-outlined animate-spin text-[14px]">progress_activity</span>}
              {submitting ? 'Ajout...' : 'Ajouter le fournisseur'}
            </motion.button>
          </div>
        </form>
      </motion.div>

      <motion.h3 variants={itemVariants} className="font-headline-md text-headline-md text-on-surface font-bold">
        Fournisseurs configurés
      </motion.h3>

      {/* Grille de cartes */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
        <AnimatePresence mode="popLayout">
          {providers.map((provider, pIdx) => (
            <motion.div
              key={provider.id}
              layout
              variants={itemVariants}
              initial="hidden"
              animate="visible"
              exit={{ opacity: 0, scale: 0.9, y: -10 }}
              whileHover={{ y: -4, boxShadow: '0 8px 30px rgba(0,0,0,0.08)' }}
              onClick={() => setSelectedProvider(provider)}
              className="bento-card p-5 flex flex-col gap-3 cursor-pointer group relative"
            >
              <div className="flex items-start justify-between">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-surface-container-low border border-outline-variant/50 flex items-center justify-center shadow-sm group-hover:border-primary/30 transition-colors">
                    <span className="material-symbols-outlined text-primary text-xl">{PROVIDER_ICONS[provider.name] || 'memory'}</span>
                  </div>
                  <div>
                    <h4 className="text-sm font-bold text-on-surface group-hover:text-primary transition-colors">{provider.label}</h4>
                    <span className="text-[10px] text-on-surface-variant font-mono uppercase">{provider.name}</span>
                  </div>
                </div>
                <motion.button
                  onClick={(e) => { e.stopPropagation(); setPendingDelete(provider.id); }}
                  whileHover={{ scale: 1.15, color: 'var(--color-error)' }}
                  whileTap={{ scale: 0.9 }}
                  className="text-on-surface-variant/40 hover:text-error transition-colors p-1 opacity-0 group-hover:opacity-100"
                >
                  <span className="material-symbols-outlined text-[16px]">delete</span>
                </motion.button>
              </div>

              <div className="flex items-center gap-2 text-xs text-on-surface-variant">
                <span className="flex items-center gap-1">
                  <span className="material-symbols-outlined text-[14px]">deployed_code</span>
                  {provider.models.length} modèle{provider.models.length !== 1 ? 's' : ''}
                </span>
                <span className="text-outline-variant">·</span>
                <span className="flex items-center gap-1">
                  <span className="material-symbols-outlined text-[14px]">key</span>
                  {provider.keys.length} clé{provider.keys.length !== 1 ? 's' : ''}
                </span>
              </div>

              <div className="flex items-center justify-between pt-1 border-t border-outline-variant/20">
                <div className="flex items-center gap-1.5">
                  {provider.isActive ? (
                    <span className="flex items-center gap-1 text-[10px] font-bold text-emerald-600 dark:text-emerald-400">
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                      Actif
                    </span>
                  ) : (
                    <span className="flex items-center gap-1 text-[10px] font-bold text-on-surface-variant">
                      <span className="w-1.5 h-1.5 rounded-full bg-outline-variant" />
                      Inactif
                    </span>
                  )}
                </div>
                <div onClick={(e) => e.stopPropagation()}>
                  <Toggle checked={provider.isActive} onChange={(v) => handleToggleProvider(provider.id, v)} />
                </div>
              </div>

              {provider.baseUrl && (
                <p className="text-[9px] font-mono text-on-surface-variant truncate mt-1">{provider.baseUrl}</p>
              )}
            </motion.div>
          ))}

          {providers.length === 0 && (
            <motion.div variants={itemVariants}
              className="col-span-full p-12 text-center rounded-3xl border border-dashed border-outline-variant/30 bg-surface-container-lowest/30"
            >
              <span className="material-symbols-outlined text-4xl text-on-surface-variant/30 mb-3">memory</span>
              <p className="text-sm text-on-surface-variant">Aucun fournisseur configuré</p>
              <p className="text-xs text-on-surface-variant/60 mt-1">Ajoutez un fournisseur ci-dessus pour commencer.</p>
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {/* Modal */}
      <AnimatePresence>
        {selectedProvider && (
          <ProviderModal
            provider={selectedProvider}
            onClose={() => setSelectedProvider(null)}
            onUpdate={() => refresh()}
          />
        )}
      </AnimatePresence>

      {/* Configuration du modèle vocal */}
      <motion.div variants={itemVariants} className="bg-surface-container rounded-3xl border border-outline-variant/30 p-6">
        <div className="flex items-center gap-3 mb-4">
          <span className="material-symbols-outlined text-primary">record_voice_over</span>
          <div>
            <h3 className="text-base font-semibold text-on-surface">Assistant Vocal</h3>
            <p className="text-xs text-on-surface-variant">Modèle dédié à la reconnaissance et synthèse vocale</p>
          </div>
        </div>
        <div className="flex items-center gap-3">
          <select
            value={voiceModelId || ''}
            onChange={(e) => handleUpdateVoiceModel(e.target.value ? parseInt(e.target.value) : null)}
            disabled={saving}
            className="flex-1 bg-surface border border-outline-variant/60 rounded-xl px-3.5 py-2 font-body-sm text-body-sm text-on-surface focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary transition-all duration-300"
          >
            <option value="">Modèle par défaut (même que le chat)</option>
            {allModels.map((m) => (
              <option key={m.id} value={m.id}>{m.providerLabel} — {m.name}</option>
            ))}
          </select>
          {saving && <span className="material-symbols-outlined text-primary animate-spin text-[18px]">progress_activity</span>}
        </div>
        <p className="text-[11px] text-on-surface-variant/60 mt-2">
          Si aucun modèle n'est sélectionné, l'assistant vocal utilise le même modèle que le chat textuel.
        </p>
      </motion.div>

      {/* Configuration du modèle de classification d'intent */}
      <motion.div variants={itemVariants} className="bg-surface-container rounded-3xl border border-outline-variant/30 p-6">
        <div className="flex items-center gap-3 mb-4">
          <span className="material-symbols-outlined text-primary">psychology</span>
          <div>
            <h3 className="text-base font-semibold text-on-surface">Classification d'intent</h3>
            <p className="text-xs text-on-surface-variant">Modèle léger dédié à la classification des demandes (regex d'abord, LLM en fallback)</p>
          </div>
        </div>
        <div className="flex items-center gap-3">
          <select
            value={intentModelId || ''}
            onChange={(e) => handleUpdateIntentModel(e.target.value ? parseInt(e.target.value) : null)}
            disabled={saving}
            className="flex-1 bg-surface border border-outline-variant/60 rounded-xl px-3.5 py-2 font-body-sm text-body-sm text-on-surface focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary transition-all duration-300"
          >
            <option value="">Modèle par défaut (même que le chat)</option>
            {allModels.map((m) => (
              <option key={m.id} value={m.id}>{m.providerLabel} — {m.name}</option>
            ))}
          </select>
          {saving && <span className="material-symbols-outlined text-primary animate-spin text-[18px]">progress_activity</span>}
        </div>
        <p className="text-[11px] text-on-surface-variant/60 mt-2">
          Un modèle léger (Gemini Flash, Haiku, GPT-4o-mini) réduit la latence et le coût de classification sans impacter la qualité des réponses.
        </p>
      </motion.div>

      <ConfirmDialog
        open={!!pendingDelete}
        title="Supprimer le fournisseur"
        message="Supprimer définitivement ce fournisseur et toutes ses clés/modèles ? Cette action est irréversible."
        confirmLabel="Supprimer"
        danger
        loading={deleting}
        onConfirm={async () => {
          setDeleting(true);
          // Optimistic update : retirer immédiatement le provider du state local
          // sans attendre le refresh serveur. Évite l'effet "réapparition" dû à un
          // éventuel cache résiduel et rend l'UI instantanément cohérente.
          setProviders((prev) => prev.filter((p) => p.id !== pendingDelete));
          if (selectedProvider?.id === pendingDelete) setSelectedProvider(null);
          try {
            await api.delete(`/ai-providers/${pendingDelete}`);
            setPendingDelete(null);
            refresh();
          } catch (err) {
            // Rollback : si la suppression échoue, recharger la liste depuis le serveur
            refresh();
            setError(err.response?.data?.error || 'Erreur lors de la suppression');
          } finally {
            setDeleting(false);
          }
        }}
        onCancel={() => setPendingDelete(null)}
      />
    </motion.div>
  );
}
