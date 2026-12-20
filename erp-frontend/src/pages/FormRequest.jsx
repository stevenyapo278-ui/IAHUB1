import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { toast } from 'sonner';
import { FileText, ClipboardList, ChevronLeft, ChevronRight, Send, Check, AlertTriangle, Loader2, UserCheck, Search, X, List as ListIcon, LayoutGrid, Star, History } from 'lucide-react';
import api from '../api/client';
import { useAuth } from '../context/AuthContext';
import SearchableSelect from '../components/SearchableSelect';
import SearchableMultiSelect from '../components/SearchableMultiSelect';
import SuperiorSelect from '../components/SuperiorSelect';
import CopyRecipientsSelect from '../components/CopyRecipientsSelect';

function parseOptions(raw) {
  if (!raw) return [];
  try {
    const arr = JSON.parse(raw);
    if (Array.isArray(arr)) return arr.map((v) => ({ value: v, label: v }));
  } catch {}
  return [];
}

// Règle conditionnelle { question, equals? } : vraie si la source est remplie/
// cochée ; sinon égalité (sélecteur) ou présence dans le tableau (liste multiple).
// Même logique que evaluateCondition() côté serveur (utils/conditions.js).
function conditionMet(rule, answers) {
  if (!rule || !rule.question) return false;
  const val = answers[rule.question];
  const isEmpty = val === undefined || val === null || val === '' || (Array.isArray(val) && val.length === 0);
  if (isEmpty) return false;
  if (rule.equals === undefined || rule.equals === null || rule.equals === '') return true;
  if (Array.isArray(val)) return val.map(String).includes(String(rule.equals));
  return String(val) === String(rule.equals);
}

// Conditionnel « obligatoire si » : règle posée dans l'éditeur (Paramètres).
function requiredIfMet(question, answers) {
  return conditionMet(question.requiredIf, answers);
}

// Clés réservées de la validation hiérarchique — mêmes libellés que le serveur
// (services/hierarchicalApproval.js → MANAGER_KEY / CC_KEY).
const MANAGER_KEY = 'VALIDATION - E-MAIL DU SUPERIEUR HIERARCHIQUE';
const CC_KEY = 'VALIDATION - COPIE (CC)';
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const emailList = (raw) => String(raw || '').split(/[,;\n]+/).map((s) => s.trim()).filter(Boolean);

function FieldRenderer({ question, value, onChange, allAnswers }) {
  const opts = parseOptions(question.values);
  const required = question.required || requiredIfMet(question, allAnswers);
  const isMulti = question.fieldtype === 'multiselect';
  const isCheck = question.fieldtype === 'checkboxes';
  // Case à cocher + précision libre : réponse « OUI » ou « OUI — <texte> ».
  const isCheckText = question.fieldtype === 'checkboxtext';
  const isSelect = question.fieldtype === 'select';
  const isActor = question.fieldtype === 'actor';
  const isDate = question.fieldtype === 'date';

  // Conditional: fréquence fields only if RÉCURRENTE
  if (question.name.includes('FRÉQUENCE') || question.name.includes('INTITULE DE LA FREQUENCE')) {
    if (allAnswers['NATURE DE REQUETE'] !== 'RÉCURRENTE') return null;
  }

  if (isActor) {
    return (
      <div className="flex flex-col gap-1.5">
        <label className="text-[13px] font-bold text-on-surface flex items-center gap-1">
          {question.name} {required && <span className="text-error font-bold">*</span>}
        </label>
        <input type="text" value={value || ''} onChange={(e) => onChange(e.target.value)} placeholder={question.name}
          className="w-full px-3 py-2 rounded-xl border border-outline-variant bg-surface text-sm focus:ring-2 focus:ring-primary/20 focus:border-primary outline-none" />
      </div>
    );
  }
  if (isCheckText) {
    const raw = typeof value === 'string' ? value : '';
    const checked = raw === 'OUI' || raw.startsWith('OUI — ');
    const text = raw.startsWith('OUI — ') ? raw.slice(6) : '';
    const compose = (chk, txt) => (chk ? (txt ? `OUI — ${txt}` : 'OUI') : '');
    return (
      <div className="flex flex-col gap-1.5">
        <div className="flex flex-wrap items-center gap-2">
          <label className={`flex w-fit max-w-full cursor-pointer items-center gap-2.5 rounded-xl border px-3 py-2 transition-colors ${
            checked
              ? 'border-indigo-500/40 bg-indigo-500/10'
              : 'border-outline-variant bg-surface hover:border-indigo-500/40 hover:bg-indigo-500/5'
          }`}>
            <input type="checkbox" checked={checked}
              onChange={(e) => onChange(compose(e.target.checked, text))}
              className="h-4 w-4 shrink-0 rounded accent-primary" />
            <span className="text-sm font-medium text-on-surface">{question.name}</span>
            {required && <span className="text-error -ml-0.5 text-xs font-bold">*</span>}
          </label>
          {checked && (
            <input type="text" value={text} autoFocus
              onChange={(e) => onChange(compose(true, e.target.value))}
              placeholder={question.description || 'Précisez…'}
              aria-label={`${question.name} — précision`}
              className="min-w-[10rem] flex-1 rounded-xl border border-outline-variant bg-surface px-3 py-2 text-sm outline-none transition-colors focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20" />
          )}
        </div>
      </div>
    );
  }
  if (isCheck) {
    return (
      <label className={`flex items-center gap-2.5 rounded-xl px-3 py-2 -mx-1 w-fit max-w-full cursor-pointer border transition-colors
        ${value ? 'bg-primary/5 border-primary/25' : 'bg-surface border-outline-variant/40 hover:border-primary/40 hover:bg-primary/5'}`}>
        <input type="checkbox" checked={!!value} onChange={(e) => onChange(e.target.checked ? 'OUI' : '')}
          className="w-4 h-4 rounded accent-primary shrink-0" />
        <span className="text-sm font-medium text-on-surface">{question.name}</span>
        {required && <span className="text-error font-bold text-xs -ml-0.5">*</span>}
      </label>
    );
  }
  if (isSelect) {
    const selectOpts = opts.map((o) => ({ value: o.value, label: o.label }));
    return (
      <div className="flex flex-col gap-1.5">
        <label className="text-[13px] font-bold text-on-surface">{question.name} {required && <span className="text-error font-bold">*</span>}</label>
        <SearchableSelect options={selectOpts} value={value || ''} onChange={onChange}
          placeholder="Sélectionner..." searchPlaceholder="Rechercher..." ariaLabel={question.name} />
      </div>
    );
  }
  if (isMulti) {
    const multiOpts = opts.map((o) => ({ value: o.value, label: o.label }));
    const arrVal = Array.isArray(value) ? value : [];
    return (
      <div className="flex flex-col gap-1.5">
        <label className="text-[13px] font-bold text-on-surface">{question.name} {required && <span className="text-error font-bold">*</span>}</label>
        <SearchableMultiSelect options={multiOpts} value={arrVal} onChange={onChange}
          placeholder="Sélectionner..." searchPlaceholder="Rechercher..." />
      </div>
    );
  }
  if (isDate) {
    const isCheckDate = opts.length === 1 && opts[0].label === 'OUI';
    if (isCheckDate) {
      return (
        <div className="flex flex-col gap-1.5">
          <label className="text-[13px] font-bold text-on-surface">{question.name}</label>
          <input type="date" value={value || ''} onChange={(e) => onChange(e.target.value)}
            className="w-full px-3 py-2 rounded-xl border border-outline-variant bg-surface text-sm focus:ring-2 focus:ring-primary/20 focus:border-primary outline-none" />
        </div>
      );
    }
    return (
      <div className="flex flex-col gap-1.5">
        <label className="text-[13px] font-bold text-on-surface">{question.name} {required && <span className="text-error font-bold">*</span>}</label>
        <input type="date" value={value || ''} onChange={(e) => onChange(e.target.value)}
          className="w-full px-3 py-2 rounded-xl border border-outline-variant bg-surface text-sm focus:ring-2 focus:ring-primary/20 focus:border-primary outline-none" />
      </div>
    );
  }
  // text / textarea
  const isTextarea = question.fieldtype === 'textarea';
  return (
    <div className="flex flex-col gap-1.5">
      <label className="text-[13px] font-bold text-on-surface">{question.name} {required && <span className="text-error font-bold">*</span>}</label>
      {isTextarea ? (
        <textarea value={value || ''} onChange={(e) => onChange(e.target.value)} rows={3} placeholder={question.description || ''}
          className="w-full px-3 py-2 rounded-xl border border-outline-variant bg-surface text-sm focus:ring-2 focus:ring-primary/20 focus:border-primary outline-none resize-none" />
      ) : (
        <input type="text" value={value || ''} onChange={(e) => onChange(e.target.value)} placeholder={question.description || ''}
          className="w-full px-3 py-2 rounded-xl border border-outline-variant bg-surface text-sm focus:ring-2 focus:ring-primary/20 focus:border-primary outline-none" />
      )}
    </div>
  );
}

export default function FormRequest({ kind } = {}) {
  const isRequestKind = kind === 'REQUEST';
  const { user } = useAuth();
  const navigate = useNavigate();
  const [forms, setForms] = useState([]);
  const [selectedForm, setSelectedForm] = useState(null);
  const [formDef, setFormDef] = useState(null);
  const [step, setStep] = useState(0);
  const [answers, setAnswers] = useState({});
  const [submitting, setSubmitting] = useState(false);
  const [loading, setLoading] = useState(true);
  // Recherche et filtre par catégorie sur la liste des formulaires
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  // Mode d'affichage de la liste des formulaires : liste (par défaut) ou cartes.
  // La préférence de l'utilisateur est conservée localement par type de demande.
  const [viewMode, setViewMode] = useState(() => {
    try {
      const saved = localStorage.getItem(`formRequests.viewMode:${kind || 'ALL'}`);
      return saved === 'grid' ? 'grid' : 'list';
    } catch {
      return 'list';
    }
  });
  function changeViewMode(mode) {
    setViewMode(mode);
    try {
      localStorage.setItem(`formRequests.viewMode:${kind || 'ALL'}`, mode);
    } catch { /* stockage indisponible : préférence limitée à la session */ }
  }
  // Favoris : étoile sur chaque formulaire + filtre « Favoris uniquement ».
  // Persistés localement par type de demande (accès / reporting).
  const favoritesStorageKey = `formRequests.favorites:${kind || 'ALL'}`;
  const [favoriteIds, setFavoriteIds] = useState(() => {
    try {
      const raw = localStorage.getItem(favoritesStorageKey);
      const saved = raw ? JSON.parse(raw) : [];
      return Array.isArray(saved) ? saved.map(String) : [];
    } catch {
      return [];
    }
  });
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  function toggleFavorite(formId) {
    const key = String(formId);
    setFavoriteIds((prev) => {
      const next = prev.includes(key) ? prev.filter((id) => id !== key) : [...prev, key];
      try {
        localStorage.setItem(favoritesStorageKey, JSON.stringify(next));
      } catch { /* stockage indisponible : favoris limités à la session */ }
      return next;
    });
  }
  const isFavorite = (formId) => favoriteIds.includes(String(formId));
  // Formulaires récemment utilisés : les 10 derniers ouverts, du plus récent au
  // plus ancien. Persistés localement par type de demande.
  const recentsStorageKey = `formRequests.recent:${kind || 'ALL'}`;
  const [recentItems, setRecentItems] = useState(() => {
    try {
      const raw = localStorage.getItem(recentsStorageKey);
      const saved = raw ? JSON.parse(raw) : [];
      if (!Array.isArray(saved)) return [];
      return saved
        .map((item) => (item && typeof item === 'object' && item.id !== undefined
          ? { id: String(item.id), at: item.at || null }
          : null))
        .filter(Boolean)
        .slice(0, 10);
    } catch {
      return [];
    }
  });
  const [recentsOnly, setRecentsOnly] = useState(false);
  function recordRecentUse(formId) {
    const key = String(formId);
    setRecentItems((prev) => {
      const next = [{ id: key, at: new Date().toISOString() }, ...prev.filter((item) => item.id !== key)].slice(0, 10);
      try {
        localStorage.setItem(recentsStorageKey, JSON.stringify(next));
      } catch { /* stockage indisponible : historique limité à la session */ }
      return next;
    });
  }
  function openForm(formId) {
    recordRecentUse(formId);
    setSelectedForm(formId);
  }

  useEffect(() => {
    api.get('/form-requests', { params: kind ? { kind } : {} }).then(({ data }) => {
      setForms(data);
      if (data.length === 1) {
        setSelectedForm(data[0].id);
      }
    }).catch(() => toast.error('Erreur chargement formulaires')).finally(() => setLoading(false));
  }, [kind]);

  useEffect(() => {
    if (!selectedForm) return;
    api.get(`/form-requests/${selectedForm}`).then(({ data }) => {
      setFormDef(data);
      // Pré-remplir NOM DU DEMANDEUR
      setAnswers((prev) => ({ ...prev, 'NOM DU DEMANDEUR': user?.fullName || '' }));
      setStep(0);
    }).catch(() => toast.error('Erreur chargement formulaire'));
  }, [selectedForm]);

  const sections = formDef?.sections ? [...formDef.sections].sort((a, b) => a.order - b.order) : [];
  const currentSection = sections[step];
  const isLastStep = step === sections.length - 1;
  const nbQuestionCount = (secs) => secs.reduce((n, s) => n + (s.questions?.length || 0), 0);

  function missingRequired() {
    if (!currentSection) return [];
    return currentSection.questions
      .filter((q) => {
        if (!q.required && !requiredIfMet(q, answers)) return false;
        if (q.name.includes('FRÉQUENCE') && answers['NATURE DE REQUETE'] !== 'RÉCURRENTE') return false;
        const val = answers[q.name];
        return val === undefined || val === null || val === '' || (Array.isArray(val) && val.length === 0);
      })
      .map((q) => q.name);
  }
  function canGoNext() {
    // « Suivant » ne valide que la section courante : la validation supérieure
    // est affichée (et exigée) uniquement sur la dernière étape.
    return !!currentSection && missing.length === 0;
  }
  const missing = missingRequired();

  // ── Validation hiérarchique (bloc « Validation supérieure » de l'éditeur) ──
  // Champs e-mail supérieur + copie injectés ici (jamais stockés comme
  // questions) et affichés seulement si la condition déclencheuse est vraie.
  const approvalCfg = (formDef?.approval && typeof formDef.approval === 'object' && !Array.isArray(formDef.approval))
    ? formDef.approval : null;
  // 'always' = validation systématique pour toute demande ; sinon la condition
  // déclencheuse définie dans l'éditeur décide (comportement historique).
  const approvalNeeded = !!(approvalCfg?.enabled && (
    approvalCfg.mode === 'always'
    || (approvalCfg.trigger?.question && conditionMet(approvalCfg.trigger, answers))
  ));
  const managerEmail = String(answers[MANAGER_KEY] || '').trim();
  const ccEmails = emailList(answers[CC_KEY]);
  const approvalMissing = approvalNeeded && !EMAIL_RE.test(managerEmail);
  const ccInvalid = approvalNeeded ? ccEmails.filter((a) => !EMAIL_RE.test(a)) : [];
  const formMissing = [
    ...missing,
    ...(approvalMissing ? ['e-mail du supérieur hiérarchique'] : []),
    ...(ccInvalid.length ? ['copie (CC) invalide'] : []),
  ];
  // Sur les sections intermédiaires, on n'affiche que les manques de la section
  // courante ; la validation supérieure n'est demandée que sur la dernière étape.
  const visibleMissing = isLastStep ? formMissing : missing;

  async function handleSubmit() {
    if (approvalNeeded && !EMAIL_RE.test(managerEmail)) {
      toast.error('Validation supérieure : l’e-mail du supérieur hiérarchique est requis');
      return;
    }
    if (ccInvalid.length > 0) {
      toast.error(`Validation supérieure : adresse(s) en copie invalide(s) : ${ccInvalid.join(', ')}`);
      return;
    }
    setSubmitting(true);
    try {
      const { data } = await api.post(`/form-requests/${selectedForm}/submit`, { answers });
      toast.success(`Ticket #${data.ticketId} créé avec succès`);
      navigate(`/tickets/${data.ticketId}`);
    } catch (err) {
      toast.error(err.response?.data?.error || 'Erreur lors de la soumission');
    } finally { setSubmitting(false); }
  }

  // Catégories disponibles et formulaires filtrés (nom, description, catégorie).
  // Calculés avant les retours conditionnels pour respecter les règles des hooks.
  const categories = useMemo(
    () => [...new Set(forms.map((f) => f.category).filter(Boolean))],
    [forms]
  );
  const favoriteCount = useMemo(
    () => forms.filter((f) => favoriteIds.includes(String(f.id))).length,
    [forms, favoriteIds]
  );
  const recentCount = useMemo(() => {
    const recentSet = new Set(recentItems.map((item) => item.id));
    return forms.filter((f) => recentSet.has(String(f.id))).length;
  }, [forms, recentItems]);
  const filteredForms = useMemo(() => {
    const q = search.trim().toLowerCase();
    const favSet = new Set(favoriteIds);
    const recentOrder = new Map(recentItems.map((item, index) => [item.id, index]));
    const filtered = forms.filter((f) => {
      if (favoritesOnly && !favSet.has(String(f.id))) return false;
      if (recentsOnly && !recentOrder.has(String(f.id))) return false;
      if (categoryFilter && f.category !== categoryFilter) return false;
      if (!q) return true;
      return [f.name, f.description, f.category]
        .some((field) => String(field || '').toLowerCase().includes(q));
    });
    if (recentsOnly) {
      // Les plus récemment ouverts en premier.
      return [...filtered].sort((a, b) => (
        (recentOrder.get(String(a.id)) ?? Number.MAX_SAFE_INTEGER)
        - (recentOrder.get(String(b.id)) ?? Number.MAX_SAFE_INTEGER)
      ));
    }
    return filtered;
  }, [forms, search, categoryFilter, favoritesOnly, recentsOnly, favoriteIds, recentItems]);

  if (loading) return (
    <div className="p-12 flex flex-col items-center gap-3 text-on-surface-variant text-sm">
      <Loader2 className="w-6 h-6 animate-spin text-primary" />
      Chargement du formulaire…
    </div>
  );

  // Sélection du formulaire (si plusieurs)
  if (!formDef && forms.length > 1) {
    const HeaderIcon = isRequestKind ? ClipboardList : FileText;
    const hasActiveFilter = Boolean(search.trim() || categoryFilter || favoritesOnly || recentsOnly);
    return (
      <div className="w-full px-4 sm:px-6 lg:px-8 py-6 sm:py-8">
        <div className="max-w-6xl mx-auto space-y-5">
          <button onClick={() => navigate('/demandes')}
            className="inline-flex items-center gap-1 text-[11px] font-semibold text-on-surface-variant hover:text-primary transition-colors cursor-pointer">
            <ChevronLeft className="w-3.5 h-3.5" /> Demandes
          </button>

          {/* En-tête */}
          <header className="flex flex-wrap items-start justify-between gap-4">
            <div className="flex items-start gap-3.5 min-w-0">
              <span className="w-12 h-12 rounded-2xl bg-primary/10 text-primary flex items-center justify-center shrink-0 ring-1 ring-primary/20">
                <HeaderIcon className="w-6 h-6" />
              </span>
              <div className="min-w-0">
                <h1 className="text-xl sm:text-2xl font-extrabold tracking-tight text-on-surface">
                  {isRequestKind ? "Demande d'accès" : 'Demande de reporting'}
                </h1>
                <p className="text-xs sm:text-sm text-on-surface-variant mt-1">
                  {isRequestKind
                    ? 'Choisissez le type de demande à remplir parmi la liste ci-dessous.'
                    : 'Choisissez le formulaire de reporting à remplir parmi la liste ci-dessous.'}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-outline-variant/40 bg-surface-container px-3 py-1.5 text-[11px] font-bold text-on-surface-variant tabular-nums">
                {filteredForms.length === forms.length
                  ? `${forms.length} formulaire${forms.length > 1 ? 's' : ''}`
                  : `${filteredForms.length} sur ${forms.length}`}
              </span>
              <div
                role="group"
                aria-label="Mode d'affichage des formulaires"
                className="inline-flex items-center gap-0.5 p-0.5 rounded-xl border border-outline-variant/40 bg-surface-container-lowest"
              >
                <button
                  type="button"
                  onClick={() => changeViewMode('list')}
                  aria-pressed={viewMode === 'list'}
                  title="Affichage en liste"
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[11px] font-bold transition-all cursor-pointer ${
                    viewMode === 'list'
                      ? 'bg-primary text-primary-foreground shadow-sm shadow-primary/20'
                      : 'text-on-surface-variant hover:text-on-surface hover:bg-surface-container'
                  }`}
                >
                  <ListIcon className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Liste</span>
                </button>
                <button
                  type="button"
                  onClick={() => changeViewMode('grid')}
                  aria-pressed={viewMode === 'grid'}
                  title="Affichage en cartes"
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[11px] font-bold transition-all cursor-pointer ${
                    viewMode === 'grid'
                      ? 'bg-primary text-primary-foreground shadow-sm shadow-primary/20'
                      : 'text-on-surface-variant hover:text-on-surface hover:bg-surface-container'
                  }`}
                >
                  <LayoutGrid className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Cartes</span>
                </button>
              </div>
            </div>
          </header>

          {/* Recherche + catégories */}
          <div className="rounded-2xl border border-outline-variant/40 bg-surface-container-lowest p-3 sm:p-4 space-y-3">
            <div className="relative">
              <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-on-surface-variant/60 pointer-events-none" />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Rechercher un formulaire par nom, description ou catégorie…"
                aria-label="Rechercher un formulaire"
                className="w-full pl-10 pr-10 py-2.5 rounded-xl border border-outline-variant/60 bg-surface text-sm text-on-surface placeholder:text-on-surface-variant/50 focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary transition-all"
              />
              {search && (
                <button
                  type="button"
                  onClick={() => setSearch('')}
                  title="Effacer la recherche"
                  aria-label="Effacer la recherche"
                  className="absolute right-3 top-1/2 -translate-y-1/2 p-1 rounded-lg text-on-surface-variant hover:text-on-surface hover:bg-surface-container-high transition-colors cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setFavoritesOnly((v) => !v)}
                aria-pressed={favoritesOnly}
                title={favoritesOnly ? 'Afficher tous les formulaires' : 'Afficher uniquement mes favoris'}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-colors cursor-pointer ${
                  favoritesOnly
                    ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/40'
                    : 'bg-surface-container text-on-surface-variant border-outline-variant/50 hover:border-amber-500/40 hover:text-amber-600'
                }`}
              >
                <Star className={`w-3 h-3 ${favoritesOnly ? 'fill-amber-400 text-amber-500' : ''}`} />
                Favoris
                <span className={`px-1.5 py-0.5 rounded-md text-[10px] tabular-nums ${
                  favoritesOnly ? 'bg-amber-500/20 text-amber-700 dark:text-amber-300' : 'bg-surface-container-high text-on-surface-variant'
                }`}>
                  {favoriteCount}
                </span>
              </button>
              <button
                type="button"
                onClick={() => setRecentsOnly((v) => !v)}
                aria-pressed={recentsOnly}
                title={recentsOnly ? 'Afficher tous les formulaires' : 'Afficher uniquement les formulaires récemment utilisés'}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-colors cursor-pointer ${
                  recentsOnly
                    ? 'bg-primary/10 text-primary border-primary/40'
                    : 'bg-surface-container text-on-surface-variant border-outline-variant/50 hover:border-primary/40 hover:text-primary'
                }`}
              >
                <History className="w-3 h-3" />
                Récents
                <span className={`px-1.5 py-0.5 rounded-md text-[10px] tabular-nums ${
                  recentsOnly ? 'bg-primary/15 text-primary' : 'bg-surface-container-high text-on-surface-variant'
                }`}>
                  {recentCount}
                </span>
              </button>
              {categories.length > 1 && (
                <>
                  <span className="w-px h-4 bg-outline-variant/40 mx-1" aria-hidden="true" />
                  {[{ label: 'Tous', value: '' }, ...categories.map((c) => ({ label: c, value: c }))].map((cat) => (
                    <button
                      key={cat.value || 'all'}
                      type="button"
                      onClick={() => setCategoryFilter(cat.value)}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-colors cursor-pointer ${
                        categoryFilter === cat.value
                          ? 'bg-primary text-primary-foreground border-primary'
                          : 'bg-surface-container text-on-surface-variant border-outline-variant/50 hover:border-primary/40'
                      }`}
                    >
                      {cat.label}
                    </button>
                  ))}
                </>
              )}
            </div>
          </div>

          {/* Grille des formulaires */}
          {filteredForms.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-outline-variant/60 bg-surface-container/30 px-6 py-14 text-center">
              <Search className="w-7 h-7 mx-auto text-on-surface-variant/40 mb-2" />
              <p className="text-sm font-semibold text-on-surface">
                {favoritesOnly && recentsOnly
                  ? 'Aucun favori récemment utilisé'
                  : favoritesOnly
                    ? (search.trim() || categoryFilter ? 'Aucun favori ne correspond à votre recherche' : 'Aucun formulaire en favori')
                    : recentsOnly
                      ? (search.trim() || categoryFilter ? 'Aucun récent ne correspond à votre recherche' : 'Aucun formulaire récemment utilisé')
                      : 'Aucun formulaire ne correspond à votre recherche'}
              </p>
              <p className="text-xs text-on-surface-variant mt-1">
                {favoritesOnly || recentsOnly
                  ? "Cliquez sur l'étoile d'un formulaire pour l'ajouter à vos favoris ; ouvrez-en un pour le retrouver dans les récents."
                  : 'Essayez un autre mot-clé ou effacez les filtres.'}
              </p>
              {hasActiveFilter && (
                <button
                  type="button"
                  onClick={() => { setSearch(''); setCategoryFilter(''); setFavoritesOnly(false); setRecentsOnly(false); }}
                  className="mt-4 px-3.5 py-2 rounded-xl border border-outline-variant/60 text-xs font-bold text-on-surface hover:bg-surface-container-high transition-colors cursor-pointer"
                >
                  Réinitialiser les filtres
                </button>
              )}
            </div>
          ) : viewMode === 'list' ? (
            <div className="rounded-2xl border border-outline-variant/40 bg-surface overflow-hidden shadow-sm divide-y divide-outline-variant/25">
              {filteredForms.map((f, index) => {
                const fav = isFavorite(f.id);
                return (
                  <div key={f.id} className="relative">
                    <motion.button
                      type="button"
                      layout
                      initial={{ opacity: 0, y: 6 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{ delay: Math.min(index, 8) * 0.025, duration: 0.18 }}
                      onClick={() => openForm(f.id)}
                      className="group w-full flex items-center gap-3.5 pl-4 pr-14 sm:pr-16 py-3.5 text-left bg-surface hover:bg-surface-container-low transition-colors cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary/40"
                    >
                      <span
                        className="w-10 h-10 rounded-xl flex items-center justify-center text-base text-white shrink-0 shadow-sm"
                        style={{ background: f.bgColor || '#674ea7' }}
                      >
                        📋
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-bold text-on-surface leading-snug break-words">{f.name}</span>
                          {f.category && (
                            <span className="inline-flex items-center text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full bg-primary/10 text-primary border border-primary/20 max-w-full truncate">
                              {f.category}
                            </span>
                          )}
                        </span>
                        {f.description && (
                          <span className="block text-xs text-on-surface-variant mt-0.5 leading-relaxed line-clamp-1 sm:line-clamp-2">
                            {f.description}
                          </span>
                        )}
                      </span>
                      <span className="hidden sm:inline-flex items-center gap-1 text-[11px] font-bold text-primary opacity-80 group-hover:opacity-100 shrink-0">
                        Remplir <ChevronRight className="w-3.5 h-3.5 transition-transform group-hover:translate-x-0.5" />
                      </span>
                      <ChevronRight className="w-4 h-4 text-on-surface-variant/60 shrink-0 sm:hidden transition-transform group-hover:translate-x-0.5 group-hover:text-primary" />
                    </motion.button>
                    <button
                      type="button"
                      onClick={() => toggleFavorite(f.id)}
                      aria-pressed={fav}
                      aria-label={fav ? `Retirer ${f.name} des favoris` : `Ajouter ${f.name} aux favoris`}
                      title={fav ? 'Retirer des favoris' : 'Ajouter aux favoris'}
                      className={`absolute right-3 top-1/2 -translate-y-1/2 z-10 p-2 rounded-xl border transition-all cursor-pointer ${
                        fav
                          ? 'bg-amber-500/10 border-amber-500/30 text-amber-500'
                          : 'bg-surface border-transparent text-on-surface-variant/50 hover:text-amber-500 hover:bg-amber-500/10 hover:border-amber-500/25'
                      }`}
                    >
                      <Star className={`w-4 h-4 ${fav ? 'fill-amber-400' : ''}`} />
                    </button>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4">
              {filteredForms.map((f, index) => {
                const fav = isFavorite(f.id);
                return (
                  <div key={f.id} className="relative h-full">
                    <motion.button
                      type="button"
                      layout
                      initial={{ opacity: 0, y: 8 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{ delay: Math.min(index, 8) * 0.03, duration: 0.2 }}
                      onClick={() => openForm(f.id)}
                      className="group relative w-full h-full text-left flex flex-col gap-3 rounded-2xl border border-outline-variant/40 bg-surface p-4 sm:p-5 min-h-[158px] shadow-sm hover:border-primary/50 hover:shadow-lg hover:-translate-y-0.5 transition-all cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                    >
                      <div className="flex items-start gap-3">
                        <span
                          className="w-10 h-10 rounded-xl flex items-center justify-center text-lg text-white shrink-0 shadow-sm"
                          style={{ background: f.bgColor || '#674ea7' }}
                        >
                          📋
                        </span>
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-bold text-on-surface leading-snug break-words">{f.name}</p>
                        {f.description && (
                          <p className="text-xs text-on-surface-variant mt-1 leading-relaxed line-clamp-2">{f.description}</p>
                        )}
                      </div>
                      <div className="flex items-center justify-between gap-2 pt-1 border-t border-outline-variant/25">
                        {f.category ? (
                          <span className="inline-flex items-center text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full bg-primary/10 text-primary border border-primary/20 truncate max-w-[65%]">
                            {f.category}
                          </span>
                        ) : (
                          <span className="text-[10px] font-semibold uppercase tracking-wider text-on-surface-variant/70">
                            {isRequestKind ? 'Demande' : 'Reporting'}
                          </span>
                        )}
                        <span className="inline-flex items-center gap-1 text-[11px] font-bold text-primary opacity-80 group-hover:opacity-100 shrink-0">
                          Remplir <ChevronRight className="w-3 h-3 transition-transform group-hover:translate-x-0.5" />
                        </span>
                      </div>
                    </motion.button>
                    <button
                      type="button"
                      onClick={() => toggleFavorite(f.id)}
                      aria-pressed={fav}
                      aria-label={fav ? `Retirer ${f.name} des favoris` : `Ajouter ${f.name} aux favoris`}
                      title={fav ? 'Retirer des favoris' : 'Ajouter aux favoris'}
                      className={`absolute top-3 right-3 z-10 p-2 rounded-xl border transition-all cursor-pointer ${
                        fav
                          ? 'bg-amber-500/10 border-amber-500/30 text-amber-500'
                          : 'bg-surface border-transparent text-on-surface-variant/50 hover:text-amber-500 hover:bg-amber-500/10 hover:border-amber-500/25'
                      }`}
                    >
                      <Star className={`w-4 h-4 ${fav ? 'fill-amber-400' : ''}`} />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    );
  }

  if (!formDef) return (
    <div className="p-8 text-center text-sm text-on-surface-variant space-y-3">
      <p>{isRequestKind ? 'Aucun type de demande disponible pour le moment.' : 'Aucun formulaire disponible.'}</p>
      <button onClick={() => navigate('/demandes')}
        className="inline-flex items-center gap-1 text-[11px] font-semibold text-primary hover:underline">
        <ChevronLeft className="w-3.5 h-3.5" /> Retour aux demandes
      </button>
    </div>
  );

  return (
    <div className="p-4 sm:p-6 max-w-4xl mx-auto space-y-6">
      {/* Header */}
      <header className="space-y-3">
        <button onClick={() => navigate('/demandes')}
          className="inline-flex items-center gap-1 text-[11px] font-semibold text-on-surface-variant hover:text-primary transition-colors">
          <ChevronLeft className="w-3.5 h-3.5" /> Demandes
        </button>
        <div className="flex items-start gap-3.5">
          <span
            className="w-11 h-11 rounded-2xl flex items-center justify-center text-xl text-white shrink-0 shadow-lg"
            style={{
              background: formDef.bgColor || '#674ea7',
              boxShadow: `0 8px 20px -6px ${formDef.bgColor || '#674ea7'}`,
            }}
          >
            📋
          </span>
          <div className="min-w-0">
            <h1 className="text-lg sm:text-xl font-extrabold text-on-surface leading-tight">{formDef.name}</h1>
            <div className="flex items-center gap-2 mt-1.5 flex-wrap">
              {formDef.category && (
                <span className="inline-flex items-center text-[10px] font-bold uppercase tracking-wider px-2.5 py-1 rounded-full bg-primary/10 text-primary border border-primary/20">
                  {formDef.category}
                </span>
              )}
              <span className="text-[11px] font-semibold text-on-surface-variant">
                {sections.length} section{sections.length > 1 ? 's' : ''} · {nbQuestionCount(sections)} champ{nbQuestionCount(sections) > 1 ? 's' : ''}
              </span>
            </div>
          </div>
        </div>
        {formDef.description && (
          <p className="text-xs text-on-surface-variant leading-relaxed pl-[58px]">{formDef.description}</p>
        )}
      </header>

      {/* Barre de progression globale */}
      <div className="h-1.5 rounded-full bg-surface-container-high overflow-hidden" role="progressbar"
        aria-valuemin={1} aria-valuemax={sections.length} aria-valuenow={step + 1}>
        <div className="h-full rounded-full bg-primary transition-all duration-500 ease-out"
          style={{ width: `${((step + 1) / sections.length) * 100}%` }} />
      </div>

      {/* Stepper */}
      <nav className="flex items-start overflow-x-auto pb-1" aria-label="Étapes du formulaire">
        {sections.map((sec, idx) => {
          const isActive = idx === step;
          const isDone = idx < step;
          return (
            <div key={sec.uuid} className="flex items-start shrink-0">
              {idx > 0 && (
                <span className={`mt-[18px] h-0.5 w-4 sm:w-7 rounded-full ${idx <= step ? 'bg-primary' : 'bg-outline-variant/60'}`} />
              )}
              <button type="button" onClick={() => setStep(idx)} aria-current={isActive ? 'step' : undefined}
                title={sec.name}
                className="group flex flex-col items-center gap-1 px-1.5 py-0.5">
                <span className={`w-8 h-8 rounded-full flex items-center justify-center text-xs font-bold border-2 transition-all
                  ${isActive ? 'border-primary bg-primary text-white shadow-md shadow-primary/30 scale-105'
                    : isDone ? 'border-emerald-500 bg-emerald-500 text-white'
                      : 'border-outline-variant/70 bg-surface text-on-surface-variant group-hover:border-primary/50 group-hover:text-primary'}`}>
                  {isDone ? <Check className="w-4 h-4" /> : idx + 1}
                </span>
                <span className={`hidden sm:block text-[10px] font-semibold leading-tight text-center line-clamp-2 max-w-[96px] break-words ${isActive ? 'text-primary' : isDone ? 'text-emerald-600' : 'text-on-surface-variant group-hover:text-primary'}`}>
                  {sec.name}
                </span>
              </button>
            </div>
          );
        })}
      </nav>

      {/* Current section */}
      <AnimatePresence mode="wait">
        <motion.div key={step} initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -20 }} transition={{ duration: 0.2 }}
          className="bento-card p-5 sm:p-7 space-y-6">
          <div className="flex items-center justify-between gap-3 border-b border-outline-variant/30 pb-4">
            <div className="min-w-0">
              <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-on-surface-variant">
                Section {step + 1} sur {sections.length}
              </p>
              <h2 className="text-base font-extrabold uppercase tracking-wide text-primary truncate">{currentSection?.name}</h2>
            </div>
            <span className="shrink-0 text-[10px] font-bold px-2.5 py-1 rounded-full bg-primary/10 text-primary border border-primary/20">
              {currentSection?.questions.length || 0} champ{(currentSection?.questions.length || 0) > 1 ? 's' : ''}
            </span>
          </div>

          {!currentSection?.questions.length ? (
            <p className="text-sm text-on-surface-variant italic text-center py-8">
              Aucun champ dans cette section — passez à la suivante.
            </p>
          ) : (
            <div className="space-y-5">
              {[...currentSection.questions]
                .sort((a, b) => a.row - b.row || a.col - b.col)
                .map((q) => (
                  <FieldRenderer key={q.uuid} question={q} value={answers[q.name]}
                    onChange={(v) => setAnswers((prev) => ({ ...prev, [q.name]: v }))} allAnswers={answers} />
                ))}
            </div>
          )}
        </motion.div>
      </AnimatePresence>

      {/* Validation hiérarchique : supérieur (compte plateforme) + copie (champs injectés).
          Toujours en DERNIÈRE position — uniquement sur la dernière section, après tous les champs. */}
      {approvalNeeded && isLastStep && (
        <div className="rounded-2xl border border-emerald-500/25 bg-emerald-500/5 p-4 sm:p-5 space-y-4 shadow-sm" data-testid="approval-block">
          <div className="flex items-start gap-2.5">
            <span className="p-1.5 rounded-lg bg-emerald-500/10 text-emerald-600 shrink-0"><UserCheck className="w-4 h-4" /></span>
            <div>
              <p className="text-xs font-bold text-on-surface">Validation supérieure requise</p>
              <p className="text-[11px] text-on-surface-variant leading-relaxed">
                Sélectionnez votre supérieur hiérarchique parmi les comptes de la plateforme : il recevra un
                e-mail et devra se connecter avec cette adresse pour approuver ou refuser cette demande.
              </p>
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="flex flex-col gap-1.5">
              <span className="text-[13px] font-bold text-on-surface">
                Supérieur hiérarchique <span className="text-error font-bold">*</span>
              </span>
              <SuperiorSelect
                value={answers[MANAGER_KEY] || ''}
                excludeEmail={user?.email || ''}
                onChange={(email) => setAnswers((prev) => ({ ...prev, [MANAGER_KEY]: email }))}
              />
              <span className="text-[10px] text-on-surface-variant leading-snug">
                Comptes actifs uniquement — la validation se fait après connexion.
              </span>
            </div>
            <label className="flex flex-col gap-1.5">
              <span className="text-[13px] font-bold text-on-surface">Personnes en copie (CC) — optionnel</span>
              <CopyRecipientsSelect
                value={answers[CC_KEY] || ''}
                onChange={(v) => setAnswers((prev) => ({ ...prev, [CC_KEY]: v }))}
                excludeEmails={[managerEmail, user?.email].filter(Boolean)}
              />
              <span className="text-[10px] text-on-surface-variant leading-snug">
                Comptes actifs de la plateforme uniquement — elles reçoivent l’e-mail pour information,
                seul le supérieur peut valider.
              </span>
            </label>
          </div>
        </div>
      )}

      {/* Navigation (collée en bas) */}
      <div className="sticky bottom-0 -mx-4 sm:-mx-6 px-4 sm:px-6 pt-3 pb-4 bg-surface/85 backdrop-blur-xl border-t border-outline-variant/40 z-10">
        {visibleMissing.length > 0 && (
          <div className="mb-3 flex items-center gap-1.5 text-xs text-amber-600 bg-amber-500/10 border border-amber-500/25 rounded-xl px-3 py-2">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
            <span>Champs obligatoires à compléter : <span className="font-bold">{visibleMissing.join(', ')}</span></span>
          </div>
        )}
        <div className="flex items-center justify-between gap-3">
          <button onClick={() => setStep((s) => Math.max(0, s - 1))} disabled={step === 0}
            className="flex items-center gap-1.5 px-5 py-2.5 rounded-2xl border border-outline-variant text-sm font-semibold disabled:opacity-40 hover:bg-surface-container transition-colors">
            <ChevronLeft className="w-4 h-4" /> Précédent
          </button>
          {isLastStep ? (
            <button onClick={handleSubmit} disabled={submitting}
              className="flex items-center gap-2 px-6 py-2.5 rounded-2xl bg-primary text-white text-sm font-bold shadow-lg shadow-primary/25 hover:shadow-xl hover:bg-primary/90 disabled:opacity-50 disabled:shadow-none transition-all">
              {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />} Envoyer la demande
            </button>
          ) : (
            <button onClick={() => setStep((s) => s + 1)} disabled={!canGoNext()}
              className="flex items-center gap-1.5 px-5 py-2.5 rounded-2xl bg-primary text-white text-sm font-semibold shadow-md shadow-primary/25 hover:bg-primary/90 disabled:opacity-40 disabled:shadow-none transition-all">
              Suivant <ChevronRight className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
