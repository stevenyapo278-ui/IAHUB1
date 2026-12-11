import { useEffect, useRef, useState } from 'react';
import { Search, X, ChevronDown, User as UserIcon, Loader2, Check } from 'lucide-react';
import api from '../api/client';

// Sélection du supérieur hiérarchique parmi les comptes ACTIFS de la plateforme
// (endpoint /users/mentionable, accessible à tout utilisateur authentifié).
// Le choix est stocké sous forme d'adresse e-mail dans les réponses du formulaire
// (clé MANAGER_KEY), comme avant — seul le mode de saisie change : plus de champ
// libre, donc plus de supérieur hors plateforme.
export default function SuperiorSelect({ value, onChange, excludeEmail = '', disabled = false }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [options, setOptions] = useState([]);
  const [loading, setLoading] = useState(false);
  const [label, setLabel] = useState('');
  const containerRef = useRef(null);
  const seqRef = useRef(0);
  const debounceRef = useRef(null);

  async function search(term) {
    const seq = ++seqRef.current;
    setLoading(true);
    try {
      const { data } = await api.get('/users/mentionable', {
        params: { q: term.trim() || undefined, limit: 20 },
      });
      if (seq !== seqRef.current) return;
      const list = Array.isArray(data) ? data : [];
      setOptions(list.filter((u) => String(u.email || '').toLowerCase() !== String(excludeEmail || '').toLowerCase()));
    } catch {
      if (seq === seqRef.current) setOptions([]);
    } finally {
      if (seq === seqRef.current) setLoading(false);
    }
  }

  useEffect(() => {
    if (open) search(query);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  // Résout le nom du supérieur quand on revient sur un formulaire déjà rempli.
  useEffect(() => {
    if (!value) { setLabel(''); return; }
    let cancelled = false;
    api.get('/users/mentionable', { params: { q: value, limit: 5 } })
      .then(({ data }) => {
        if (cancelled) return;
        const list = Array.isArray(data) ? data : [];
        const match = list.find((u) => String(u.email || '').toLowerCase() === String(value).toLowerCase());
        setLabel(match ? `${match.fullName} — ${match.email}` : value);
      })
      .catch(() => { if (!cancelled) setLabel(value); });
    return () => { cancelled = true; };
  }, [value]);

  useEffect(() => {
    if (!open) return;
    function onDocClick(e) {
      if (containerRef.current && !containerRef.current.contains(e.target)) setOpen(false);
    }
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [open]);

  useEffect(() => () => { if (debounceRef.current) clearTimeout(debounceRef.current); }, []);

  function handleQuery(text) {
    setQuery(text);
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => search(text), 250);
  }

  function pick(user) {
    onChange(user.email);
    setLabel(`${user.fullName} — ${user.email}`);
    setOpen(false);
    setQuery('');
  }

  return (
    <div ref={containerRef} className="relative">
      <button type="button" disabled={disabled} onClick={() => setOpen((v) => !v)}
        className="w-full h-10 px-3 flex items-center justify-between gap-2 rounded-xl border border-outline-variant bg-surface text-sm transition-colors disabled:opacity-50 disabled:cursor-not-allowed">
        <span className="flex items-center gap-2 min-w-0">
          <UserIcon className="w-4 h-4 text-on-surface-variant shrink-0" />
          <span className={`truncate ${label || value ? 'text-on-surface' : 'text-on-surface-variant'}`}>
            {label || value || 'Sélectionner le supérieur hiérarchique'}
          </span>
        </span>
        <ChevronDown className={`w-4 h-4 text-on-surface-variant shrink-0 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>

      {value && (
        <button type="button" onClick={() => { onChange(''); setLabel(''); }}
          aria-label="Retirer le supérieur sélectionné"
          className="absolute right-8 top-1/2 -translate-y-1/2 p-1 rounded-md text-on-surface-variant hover:text-on-surface hover:bg-surface-container transition-colors">
          <X className="w-3.5 h-3.5" />
        </button>
      )}

      {open && (
        <div className="absolute z-30 left-0 right-0 mt-1 rounded-xl border border-outline-variant bg-surface shadow-xl overflow-hidden">
          <div className="relative p-2 border-b border-outline-variant/60">
            <Search className="w-4 h-4 absolute left-4 top-1/2 -translate-y-1/2 text-on-surface-variant" />
            <input autoFocus value={query} onChange={(e) => handleQuery(e.target.value)}
              placeholder="Rechercher un nom ou un e-mail…"
              className="w-full pl-8 pr-8 py-1.5 rounded-lg border border-outline-variant bg-surface text-sm outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20" />
            {loading && <Loader2 className="w-4 h-4 absolute right-4 top-1/2 -translate-y-1/2 animate-spin text-emerald-500" />}
          </div>
          <div className="max-h-56 overflow-y-auto">
            {!loading && options.length === 0 && (
              <p className="px-3 py-3 text-xs text-on-surface-variant">Aucun compte actif trouvé.</p>
            )}
            {options.map((u) => {
              const selected = String(u.email || '').toLowerCase() === String(value || '').toLowerCase();
              return (
                <button key={u.id} type="button" onClick={() => pick(u)}
                  className="w-full px-3 py-2 text-left flex items-center justify-between gap-2 hover:bg-emerald-500/10 transition-colors">
                  <span className="min-w-0">
                    <span className="block text-sm font-semibold text-on-surface truncate">{u.fullName}</span>
                    <span className="block text-[11px] text-on-surface-variant truncate">{u.email}</span>
                  </span>
                  {selected && <Check className="w-4 h-4 text-emerald-600 shrink-0" />}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
