import { useEffect, useRef, useState } from 'react';
import { Search, X, ChevronDown, Check, Loader2, Users } from 'lucide-react';
import api from '../api/client';

// Personnes en copie (CC) : liste de sélection des comptes ACTIFS de la
// plateforme, sur le même principe que SuperiorSelect (recherche distante
// /users/mentionable). La valeur reste une chaîne d'e-mails séparés par des
// virgules, exactement ce qu'attend le serveur (CC_KEY), mais elle ne peut plus
// être saisie librement : plus de copie hors plateforme.
function parseEmails(raw) {
  return String(raw || '')
    .split(/[,;\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export default function CopyRecipientsSelect({
  value,
  onChange,
  excludeEmails = [],
  disabled = false,
  placeholder = 'Sélectionner une ou plusieurs personnes…',
}) {
  const selected = parseEmails(value);
  const selectedKeys = selected.map((e) => e.toLowerCase());
  const excluded = new Set(excludeEmails.map((e) => String(e || '').toLowerCase()).filter(Boolean));

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [options, setOptions] = useState([]);
  const [loading, setLoading] = useState(false);
  const [labels, setLabels] = useState({}); // email (minuscule) → nom affiché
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
      setOptions(list.filter((u) => !excluded.has(String(u.email || '').toLowerCase())));
    } catch {
      if (seq === seqRef.current) setOptions([]);
    } finally {
      if (seq === seqRef.current) setLoading(false);
    }
  }

  useEffect(() => {
    if (open) search(query);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  // Résout les noms des personnes déjà sélectionnées (retour sur un formulaire
  // prérempli) : on cherche l'adresse exacte, sans jamais afficher d'inconnu.
  useEffect(() => {
    const missing = selected.filter((e) => !labels[e.toLowerCase()]);
    if (missing.length === 0) return;
    let cancelled = false;
    missing.slice(0, 10).forEach((email) => {
      api.get('/users/mentionable', { params: { q: email, limit: 5 } })
        .then(({ data }) => {
          if (cancelled) return;
          const list = Array.isArray(data) ? data : [];
          const match = list.find((u) => String(u.email || '').toLowerCase() === email.toLowerCase());
          setLabels((prev) => ({ ...prev, [email.toLowerCase()]: match ? match.fullName : email }));
        })
        .catch(() => { if (!cancelled) setLabels((prev) => ({ ...prev, [email.toLowerCase()]: email })); });
    });
    return () => { cancelled = true; };
  }, [value]); // eslint-disable-line react-hooks/exhaustive-deps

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

  function emit(next) {
    onChange(next.join(', '));
  }

  function toggle(user) {
    const email = String(user.email || '');
    const key = email.toLowerCase();
    if (selectedKeys.includes(key)) {
      emit(selected.filter((e) => e.toLowerCase() !== key));
      return;
    }
    setLabels((prev) => ({ ...prev, [key]: user.fullName || email }));
    emit([...selected, email]);
  }

  function remove(email) {
    const key = email.toLowerCase();
    emit(selected.filter((e) => e.toLowerCase() !== key));
  }

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        disabled={disabled}
        onClick={() => setOpen((v) => !v)}
        className="w-full min-h-10 px-3 py-2 flex items-center justify-between gap-2 rounded-xl border border-outline-variant bg-surface text-sm transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
      >
        <span className="flex items-center gap-2 min-w-0 flex-1">
          <Users className="w-4 h-4 text-on-surface-variant shrink-0" />
          {selected.length > 0 ? (
            <span className="flex flex-wrap gap-1.5 min-w-0">
              {selected.map((email) => (
                <span key={email} className="inline-flex items-center gap-1 max-w-full px-2 py-0.5 rounded-lg text-[11px] font-semibold bg-primary/10 text-primary">
                  <span className="truncate">{labels[email.toLowerCase()] || email}</span>
                  <span
                    role="button"
                    tabIndex={-1}
                    aria-label={`Retirer ${email}`}
                    onMouseDown={(e) => { e.preventDefault(); e.stopPropagation(); }}
                    onClick={(e) => { e.stopPropagation(); remove(email); }}
                    className="p-0.5 rounded hover:bg-primary/20 cursor-pointer"
                  >
                    <X className="w-3 h-3" />
                  </span>
                </span>
              ))}
            </span>
          ) : (
            <span className="text-on-surface-variant truncate">{placeholder}</span>
          )}
        </span>
        <ChevronDown className={`w-4 h-4 text-on-surface-variant shrink-0 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>

      {open && (
        <div className="absolute z-30 left-0 right-0 mt-1 rounded-xl border border-outline-variant bg-surface shadow-xl overflow-hidden">
          <div className="relative p-2 border-b border-outline-variant/60">
            <Search className="w-4 h-4 absolute left-4 top-1/2 -translate-y-1/2 text-on-surface-variant" />
            <input
              autoFocus
              value={query}
              onChange={(e) => handleQuery(e.target.value)}
              placeholder="Rechercher un nom ou un e-mail…"
              className="w-full pl-8 pr-8 py-1.5 rounded-lg border border-outline-variant bg-surface text-sm outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20"
            />
            {loading && <Loader2 className="w-4 h-4 absolute right-4 top-1/2 -translate-y-1/2 animate-spin text-emerald-500" />}
          </div>
          <div className="max-h-56 overflow-y-auto">
            {!loading && options.length === 0 && (
              <p className="px-3 py-3 text-xs text-on-surface-variant">Aucun compte actif trouvé.</p>
            )}
            {options.map((u) => {
              const key = String(u.email || '').toLowerCase();
              const isSelected = selectedKeys.includes(key);
              return (
                <button key={u.id} type="button" onClick={() => toggle(u)}
                  className="w-full px-3 py-2 text-left flex items-center justify-between gap-2 hover:bg-emerald-500/10 transition-colors">
                  <span className="min-w-0">
                    <span className="block text-sm font-semibold text-on-surface truncate">{u.fullName}</span>
                    <span className="block text-[11px] text-on-surface-variant truncate">{u.email}</span>
                  </span>
                  {isSelected && <Check className="w-4 h-4 text-emerald-600 shrink-0" />}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
