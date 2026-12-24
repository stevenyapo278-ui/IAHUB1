import { useEffect, useState } from 'react';
import { motion } from 'framer-motion';
import { toast } from 'sonner';
import api from '../../api/client';
import { itemVariants, inputClass } from './SettingsComponents';
import { KeyRound, Plus, Copy, Check, Trash2, ShieldOff, Loader2, Terminal, AlertTriangle, RefreshCw } from 'lucide-react';

// Comptes API : clés machine-à-machine permettant à une AUTRE application web
// de lire la liste des tickets (JSON) et de lancer des exports, sans compte
// utilisateur ni session navigateur.
// Le secret n'est affiché qu'une seule fois (seul son hash est stocké côté serveur).

const RAW_API_BASE = (import.meta.env.VITE_API_URL || '/api').replace(/\/+$/, '');
// En production VITE_API_URL vaut `/api` (relatif) : sans le préfixe d'origine, les
// exemples curl affichaient « /api/tickets/export » — inutilisable depuis un terminal.
// On reconstruit l'URL complète à partir de la page courante.
function resolveApiBase() {
  if (/^https?:\/\//i.test(RAW_API_BASE)) return RAW_API_BASE;
  const origin = typeof window !== 'undefined' && window.location?.origin
    ? window.location.origin
    : 'http://localhost:4000';
  return `${origin}${RAW_API_BASE.startsWith('/') ? '' : '/'}${RAW_API_BASE}`;
}
const API_BASE = resolveApiBase();
const EXPIRATION_CHOICES = [
  { value: 0, label: 'Sans expiration' },
  { value: 30, label: '30 jours' },
  { value: 90, label: '90 jours' },
  { value: 365, label: '1 an' },
];

function formatDate(value) {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric' });
}

function formatDateTime(value) {
  if (!value) return 'Jamais';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return 'Jamais';
  return d.toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function StatusBadge({ status }) {
  const map = {
    ACTIVE: 'bg-emerald-500/10 text-emerald-500 border-emerald-500/30',
    EXPIRED: 'bg-amber-500/10 text-amber-500 border-amber-500/30',
    REVOKED: 'bg-red-500/10 text-red-500 border-red-500/30',
  };
  const label = { ACTIVE: 'Active', EXPIRED: 'Expirée', REVOKED: 'Révoquée' }[status] || status;
  return <span className={`px-2 py-0.5 rounded-full border text-[10px] font-bold ${map[status] || map.REVOKED}`}>{label}</span>;
}

export default function ApiTab() {
  const [credentials, setCredentials] = useState([]);
  const [scopes, setScopes] = useState([]);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState({ name: '', expiresInDays: 0, scopes: ['tickets.read', 'tickets.export'] });
  const [createdKey, setCreatedKey] = useState(null);
  const [copied, setCopied] = useState(false);
  const [busyId, setBusyId] = useState(null);

  async function load() {
    try {
      const { data } = await api.get('/api-keys');
      setCredentials(data.credentials || []);
      setScopes(data.scopes || []);
    } catch (err) {
      toast.error(err?.response?.data?.error || 'Impossible de charger les comptes API');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
  }, []);

  function toggleScope(key) {
    setForm((prev) => ({
      ...prev,
      scopes: prev.scopes.includes(key) ? prev.scopes.filter((s) => s !== key) : [...prev.scopes, key],
    }));
  }

  async function handleCreate(e) {
    e.preventDefault();
    if (form.name.trim().length < 2) {
      toast.error('Donnez un nom à la clé (2 caractères minimum)');
      return;
    }
    setCreating(true);
    try {
      const { data } = await api.post('/api-keys', {
        name: form.name.trim(),
        scopes: form.scopes,
        expiresInDays: Number(form.expiresInDays) || 0,
      });
      setCreatedKey(data);
      setForm({ name: '', expiresInDays: 0, scopes: ['tickets.read', 'tickets.export'] });
      setCopied(false);
      toast.success('Compte API créé — copiez la clé maintenant');
      load();
    } catch (err) {
      toast.error(err?.response?.data?.error || 'Création impossible');
    } finally {
      setCreating(false);
    }
  }

  async function handleRevoke(credential) {
    if (!window.confirm(`Révoquer la clé « ${credential.name} » ? Les applications qui l'utilisent seront immédiatement refusées.`)) return;
    setBusyId(credential.id);
    try {
      await api.post(`/api-keys/${credential.id}/revoke`);
      toast.success('Clé révoquée');
      load();
    } catch (err) {
      toast.error(err?.response?.data?.error || 'Révocation impossible');
    } finally {
      setBusyId(null);
    }
  }

  async function handleDelete(credential) {
    if (!window.confirm(`Supprimer définitivement « ${credential.name} » de l'historique ?`)) return;
    setBusyId(credential.id);
    try {
      await api.delete(`/api-keys/${credential.id}`);
      toast.success('Clé supprimée');
      load();
    } catch (err) {
      toast.error(err?.response?.data?.error || 'Suppression impossible');
    } finally {
      setBusyId(null);
    }
  }

  async function copyKey() {
    if (!createdKey?.key) return;
    try {
      await navigator.clipboard.writeText(createdKey.key);
      setCopied(true);
      toast.success('Clé copiée');
    } catch {
      toast.error('Copie impossible — sélectionnez la clé manuellement');
    }
  }

  const curlExample = createdKey
    ? `curl -H "X-API-Key: ${createdKey.key}" \\\n  "${API_BASE}/tickets/export?format=xlsx&columns=description_courte,dernier_mail,suivis"`
    : `curl -H "X-API-Key: iah_votre_cle" \\\n  "${API_BASE}/tickets/export?format=xlsx"`;

  return (
    <div className="space-y-6">
      {/* ── Documentation d'appel ─────────────────────────────────────────── */}
      <motion.div variants={itemVariants} className="rounded-xl border border-outline-variant/40 bg-surface-container p-4 space-y-3">
        <div className="flex items-center gap-2">
          <Terminal className="w-4 h-4 text-amber-400" />
          <h3 className="text-sm font-bold text-on-surface">Appeler l'API depuis une autre application</h3>
        </div>
        <p className="text-xs text-on-surface-variant leading-relaxed">
          Authentifiez chaque requête avec l'en-tête <code className="px-1 py-0.5 rounded bg-surface-container-high font-mono">X-API-Key</code> (ou
          <code className="px-1 py-0.5 mx-1 rounded bg-surface-container-high font-mono">Authorization: Bearer iah_…</code>).
          Aucun jeton de session ni cookie n'est nécessaire.
        </p>
        <p className="text-[11px] text-on-surface-variant leading-relaxed">
          Le serveur répond en <strong className="text-on-surface">HTTPS</strong> en production : appelez l'URL en{' '}
          <code className="font-mono">https://</code> (une requête <code className="font-mono">http://</code> est fermée
          sans réponse). Depuis un navigateur sur un autre domaine, ajoutez cette origine dans{' '}
          <code className="font-mono">CORS_ORIGIN</code> côté serveur.
        </p>
        <div className="space-y-1.5 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-500 font-mono text-[10px] font-bold">GET</span>
            <code className="font-mono text-on-surface break-all">{API_BASE}/tickets</code>
            <span className="text-on-surface-variant">— liste JSON (lecture seule)</span>
          </div>
          <p className="text-[11px] text-on-surface-variant">
            <code className="font-mono">page</code>, <code className="font-mono">limit</code> (max 500),{' '}
            <code className="font-mono">sortBy</code>, <code className="font-mono">sortOrder</code> + les filtres ci-dessous.
            Réponse : <code className="font-mono">items</code>, <code className="font-mono">total</code>,{' '}
            <code className="font-mono">pages</code>, <code className="font-mono">stats</code>.
          </p>
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-500 font-mono text-[10px] font-bold">GET</span>
            <code className="font-mono text-on-surface break-all">{API_BASE}/tickets/export</code>
            <span className="text-on-surface-variant">— export CSV / XLSX / JSON</span>
          </div>
          <p className="text-[11px] text-on-surface-variant">
            Paramètres identiques à la liste des tickets : <code className="font-mono">format=json|csv|xlsx</code>,{' '}
            <code className="font-mono">columns=description,description_courte,suivis,dernier_mail,…</code>,{' '}
            <code className="font-mono">status</code>, <code className="font-mono">priority</code>, <code className="font-mono">teamId</code>,{' '}
            <code className="font-mono">dateFrom</code>, <code className="font-mono">dateTo</code>, <code className="font-mono">search</code>…
          </p>
        </div>
        <pre className="text-[11px] leading-relaxed bg-surface-container-high rounded-lg p-3 overflow-x-auto font-mono text-on-surface whitespace-pre">{curlExample}</pre>
      </motion.div>

      {/* ── Nouvelle clé ─────────────────────────────────────────────────── */}
      <motion.form variants={itemVariants} onSubmit={handleCreate} className="rounded-xl border border-outline-variant/40 bg-surface-container p-4 space-y-3">
        <div className="flex items-center gap-2">
          <KeyRound className="w-4 h-4 text-amber-400" />
          <h3 className="text-sm font-bold text-on-surface">Nouveau compte API</h3>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="sm:col-span-2">
            <label className="block text-[11px] font-semibold text-on-surface-variant mb-1">Nom du compte</label>
            <input
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              placeholder="Ex. Portail RH, Tableau de bord direction…"
              className={inputClass}
              maxLength={80}
            />
          </div>
          <div>
            <label className="block text-[11px] font-semibold text-on-surface-variant mb-1">Expiration</label>
            <select
              value={form.expiresInDays}
              onChange={(e) => setForm({ ...form, expiresInDays: Number(e.target.value) })}
              className={inputClass}
            >
              {EXPIRATION_CHOICES.map((c) => (
                <option key={c.value} value={c.value}>{c.label}</option>
              ))}
            </select>
          </div>
        </div>

        <div className="space-y-1.5">
          <label className="block text-[11px] font-semibold text-on-surface-variant">Droits accordés</label>
          {scopes.map((scope) => (
            <label key={scope.key} className="flex items-start gap-2 text-xs cursor-pointer">
              <input
                type="checkbox"
                checked={form.scopes.includes(scope.key)}
                onChange={() => toggleScope(scope.key)}
                className="mt-0.5 accent-amber-500"
              />
              <span>
                <span className="font-semibold text-on-surface">{scope.label}</span>
                <span className="block text-[11px] text-on-surface-variant">{scope.description}</span>
              </span>
            </label>
          ))}
        </div>

        <button type="submit" disabled={creating} className="btn-primary flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-bold disabled:opacity-50">
          {creating ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />}
          Générer la clé
        </button>
      </motion.form>

      {/* ── Clé fraîchement créée (affichée une seule fois) ──────────────── */}
      {createdKey && (
        <motion.div variants={itemVariants} className="rounded-xl border border-amber-500/40 bg-amber-500/5 p-4 space-y-3">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-amber-400" />
            <h3 className="text-sm font-bold text-on-surface">Copiez la clé maintenant</h3>
          </div>
          <p className="text-[11px] text-on-surface-variant">{createdKey.warning}</p>
          <div className="flex flex-wrap items-center gap-2">
            <code className="flex-1 min-w-[240px] font-mono text-xs px-3 py-2 rounded-lg bg-surface-container-high text-on-surface break-all">
              {createdKey.key}
            </code>
            <button type="button" onClick={copyKey} className="flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-bold bg-surface-container-high border border-outline-variant/40 hover:bg-surface-container-highest">
              {copied ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
              {copied ? 'Copiée' : 'Copier'}
            </button>
            <button type="button" onClick={() => setCreatedKey(null)} className="px-3 py-2 rounded-lg text-xs font-bold text-on-surface-variant hover:text-on-surface">
              Masquer
            </button>
          </div>
        </motion.div>
      )}

      {/* ── Clés existantes ─────────────────────────────────────────────── */}
      <motion.div variants={itemVariants} className="rounded-xl border border-outline-variant/40 bg-surface-container overflow-hidden">
        <div className="flex items-center justify-between px-4 py-3 border-b border-outline-variant/30">
          <h3 className="text-sm font-bold text-on-surface">Comptes API existants</h3>
          <button type="button" onClick={load} className="flex items-center gap-1.5 text-[11px] font-bold text-on-surface-variant hover:text-on-surface">
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /> Actualiser
          </button>
        </div>

        {loading ? (
          <div className="p-6 flex items-center justify-center text-on-surface-variant">
            <Loader2 className="w-4 h-4 animate-spin" />
          </div>
        ) : credentials.length === 0 ? (
          <p className="p-4 text-xs text-on-surface-variant">Aucune clé pour l'instant. Créez-en une ci-dessus pour connecter une application externe.</p>
        ) : (
          <div className="divide-y divide-outline-variant/20">
            {credentials.map((credential) => (
              <div key={credential.id} className="p-4 flex flex-wrap items-start gap-3">
                <div className="min-w-[200px] flex-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-sm font-bold text-on-surface">{credential.name}</span>
                    <StatusBadge status={credential.status} />
                  </div>
                  <p className="text-[11px] font-mono text-on-surface-variant mt-1">{credential.keyPrefix}…</p>
                  <p className="text-[11px] text-on-surface-variant mt-1">
                    Droits : {(credential.scopes || []).join(', ') || '—'}
                    {' · '}Créée le {formatDate(credential.createdAt)}
                    {credential.expiresAt ? ` · Expire le ${formatDate(credential.expiresAt)}` : ''}
                    {' · '}Dernier appel : {formatDateTime(credential.lastUsedAt)}
                  </p>
                  {credential.createdByEmail && (
                    <p className="text-[11px] text-on-surface-variant">Créée par {credential.createdByEmail}</p>
                  )}
                </div>
                <div className="flex items-center gap-1.5">
                  {credential.status === 'ACTIVE' && (
                    <button
                      type="button"
                      onClick={() => handleRevoke(credential)}
                      disabled={busyId === credential.id}
                      className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[11px] font-bold border border-red-500/30 text-red-500 hover:bg-red-500/10 disabled:opacity-50"
                    >
                      {busyId === credential.id ? <Loader2 className="w-3 h-3 animate-spin" /> : <ShieldOff className="w-3 h-3" />}
                      Révoquer
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => handleDelete(credential)}
                    disabled={busyId === credential.id}
                    className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[11px] font-bold text-on-surface-variant hover:text-red-500 disabled:opacity-50"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </motion.div>
    </div>
  );
}
