import { useEffect, useState, useMemo, useCallback, useRef } from 'react';
import { toast } from 'sonner';
import { motion, AnimatePresence } from 'framer-motion';
import { MapPin, Plus, X, Search, RefreshCw, Trash2, Globe, Building2, Mail, Check, ChevronLeft, ChevronRight, ChevronDown, Pencil, Users, ArrowRightLeft, UserMinus, UserPlus, Clock, CheckCircle2, Ticket, FileSpreadsheet, FileDown, Loader2, Tag as TagIcon, LocateFixed, Sparkles, AlertTriangle, ExternalLink } from 'lucide-react';
import api from '../api/client';
import { useAuth } from '../context/AuthContext';
import { hasPermission } from '../utils/permissions';
import useSystemSettings from '../hooks/useSystemSettings';
import ConfirmDialog from '../components/ConfirmDialog';
import DataGrid from '../components/DataGrid';
import FormDrawer from '../components/FormDrawer';
import PaginationButtons from '../components/PaginationButtons';
import LinkedTicketsDrawer from '../components/LinkedTicketsDrawer';
import LocationPickerMap from '../components/LocationPickerMap';
import exportFile from '../utils/exportFile';

const emptyForm = { name: '', completename: '', address: '', postcode: '', town: '', country: '', building: '', room: '', tag: '', latitude: '', longitude: '', isCentral: false };

// Un lieu est exploitable par le planificateur quand les deux coordonnées sont
// renseignées et dans les bornes. Accepte la virgule décimale (saisie mobile).
function isGpsReady({ latitude, longitude }) {
  const rawLat = String(latitude ?? '').trim();
  const rawLng = String(longitude ?? '').trim();
  if (!rawLat || !rawLng) return false;
  const lat = Number(rawLat.replace(',', '.'));
  const lng = Number(rawLng.replace(',', '.'));
  return Number.isFinite(lat) && Math.abs(lat) <= 90
    && Number.isFinite(lng) && Math.abs(lng) <= 180;
}

const inputCls = 'px-3.5 py-2 rounded-xl border border-outline-variant/60 bg-surface text-sm text-on-surface placeholder:text-on-surface-variant/40 focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary transition-all';

// ── Drawer création/édition lieu ──────────────────────────────────────
function LocationModal({ open, onClose, onSave, form, setForm, title, saving, isEdit }) {
  return (
    <FormDrawer
      open={open}
      onClose={onClose}
      title={title}
      subtitle={isEdit ? form.name : null}
      icon={isEdit ? Pencil : Plus}
      iconColor="text-amber-400"
      size="md"
      footer={
        <>
          <button type="button" onClick={onClose} className="btn-secondary">
            Annuler
          </button>
          <button onClick={onSave} disabled={saving || !form.name.trim()} className="btn-primary">
            {saving ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
            {saving ? 'Enregistrement...' : 'Enregistrer'}
          </button>
        </>
      }
    >
      <form onSubmit={(e) => { e.preventDefault(); onSave(); }} className="space-y-3">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <label className="field-label sm:col-span-2">
            <span>Nom du lieu *</span>
            <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required
              placeholder="ex: Siège Abidjan, Entrepôt San Pédro" className="input-katalyst" />
          </label>
          <label className="field-label sm:col-span-2">
            <span>Nom complet (hiérarchique)</span>
            <input value={form.completename} onChange={(e) => setForm({ ...form, completename: e.target.value })}
              placeholder="ex: Côte d'Ivoire > Abidjan > Plateau" className="input-katalyst" />
          </label>
          <label className="field-label">
            <span>Ville</span>
            <input value={form.town} onChange={(e) => setForm({ ...form, town: e.target.value })}
              placeholder="Ville" className="input-katalyst" />
          </label>
          <label className="field-label">
            <span>Pays</span>
            <input value={form.country} onChange={(e) => setForm({ ...form, country: e.target.value })}
              placeholder="Pays" className="input-katalyst" />
          </label>
          <label className="field-label sm:col-span-2">
            <span>Adresse</span>
            <input value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })}
              placeholder="Adresse" className="input-katalyst" />
          </label>
          <div className="sm:col-span-2 rounded-xl border border-outline-variant/50 bg-surface-container/50 p-3 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wide text-on-surface-variant">
                <LocateFixed className="w-3.5 h-3.5 text-emerald-500" /> Coordonnées GPS
              </span>
              {isGpsReady(form) ? (
                <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/25">
                  Utilisable en sortie
                </span>
              ) : (
                <span className="text-[10px] font-semibold text-on-surface-variant/60">Optionnel</span>
              )}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="field-label">
                <span>Latitude</span>
                <input value={form.latitude} onChange={(e) => setForm({ ...form, latitude: e.target.value })}
                  inputMode="decimal" placeholder="ex: 5.359951" className="input-katalyst" />
              </label>
              <label className="field-label">
                <span>Longitude</span>
                <input value={form.longitude} onChange={(e) => setForm({ ...form, longitude: e.target.value })}
                  inputMode="decimal" placeholder="ex: -4.008256" className="input-katalyst" />
              </label>
            </div>
            <p className="text-[10px] leading-relaxed text-on-surface-variant/70">
              Clic droit sur le point dans Google Maps → copier les coordonnées, puis collez la latitude et la longitude.
              Vous pouvez aussi cliquer directement sur la carte ci-dessous pour placer le repère.
            </p>
            <LocationPickerMap
              latitude={form.latitude}
              longitude={form.longitude}
              onChange={(lat, lng) => setForm((current) => ({
                ...current,
                latitude: lat.toFixed(6),
                longitude: lng.toFixed(6),
              }))}
            />
          </div>
          <label className="field-label">
            <span>Code postal</span>
            <input value={form.postcode} onChange={(e) => setForm({ ...form, postcode: e.target.value })}
              placeholder="Code postal" className="input-katalyst" />
          </label>
          <label className="field-label">
            <span>Bâtiment</span>
            <input value={form.building} onChange={(e) => setForm({ ...form, building: e.target.value })}
              placeholder="Bâtiment" className="input-katalyst" />
          </label>
          <label className="field-label sm:col-span-2">
            <span>Salle</span>
            <input value={form.room} onChange={(e) => setForm({ ...form, room: e.target.value })}
              placeholder="Salle" className="input-katalyst" />
          </label>
          <label className="field-label sm:col-span-2">
            <span>Tag</span>
            <input value={form.tag} onChange={(e) => setForm({ ...form, tag: e.target.value })}
              placeholder="ex: Technique, Commercial, Logistique" className="input-katalyst" />
          </label>
          <label className="sm:col-span-2 flex items-start gap-2.5 rounded-xl border border-outline-variant/50 bg-surface-container/50 px-3 py-2.5 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={!!form.isCentral}
              onChange={(e) => setForm({ ...form, isCentral: e.target.checked })}
              className="mt-0.5 w-4 h-4 rounded accent-amber-500 cursor-pointer"
            />
            <span>
              <span className="block text-xs font-semibold text-on-surface">Centrale (point de départ des sorties)</span>
              <span className="block text-[10px] text-on-surface-variant mt-0.5">
                Ce lieu est sélectionné par défaut comme point de départ dans le planificateur de sorties. Un seul lieu peut être la centrale.
              </span>
            </span>
          </label>
        </div>
      </form>
    </FormDrawer>
  );
}

// ── Modal détail d'un lieu (demandeurs + actions) ─────────────────────
function LocationDetailModal({ open, onClose, locationId, locations, canManage, onRefresh }) {
  const [detail, setDetail] = useState(null);
  const [requesters, setRequesters] = useState([]);
  const [loading, setLoading] = useState(true);
  const [selectedEmail, setSelectedEmail] = useState('');
  const [selectedLabel, setSelectedLabel] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const [potentialRequesters, setPotentialRequesters] = useState([]);
  const [searching, setSearching] = useState(false);
  const [showDropdown, setShowDropdown] = useState(false);
  const [adding, setAdding] = useState(false);
  const [removingId, setRemovingId] = useState(null);
  const loc = locations.find((l) => l.id === locationId);

  const loadRequesters = useCallback(() => {
    if (!locationId) return;
    setLoading(true);
    api.get(`/locations/${locationId}/requesters`)
      .then(({ data }) => { setDetail(data.location); setRequesters(data.requesters || []); })
      .catch(() => toast.error('Erreur chargement demandeurs'))
      .finally(() => setLoading(false));
  }, [locationId]);

  useEffect(() => { if (open && locationId) { loadRequesters(); setSelectedEmail(''); setSelectedLabel(''); setSearchInput(''); } }, [open, locationId, loadRequesters]);

  const dropdownContainerRef = useRef(null);

  useEffect(() => {
    function handleClickOutside(e) {
      if (dropdownContainerRef.current && !dropdownContainerRef.current.contains(e.target)) {
        setShowDropdown(false);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // Recherche de demandeurs potentiels
  useEffect(() => {
    if (!showDropdown) return;
    setSearching(true);
    const timeout = setTimeout(() => {
      api.get(`/locations/potential-requesters?search=${encodeURIComponent(searchInput)}`)
        .then(({ data }) => setPotentialRequesters(data))
        .catch(() => setPotentialRequesters([]))
        .finally(() => setSearching(false));
    }, 200);
    return () => clearTimeout(timeout);
  }, [searchInput, showDropdown]);

  function handleSelectRequester(r) {
    setSelectedEmail(r.email);
    setSelectedLabel(`${r.label} (${r.email})`);
    setSearchInput('');
    setShowDropdown(false);
  }

  async function handleAdd() {
    const raw = (selectedEmail || searchInput).trim();
    if (!raw) return;
    setAdding(true);
    try {
      const { data } = await api.post('/locations/requesters', { email: raw, locationId: locationId });
      if (data.created > 0) {
        toast.success(`${data.created} demandeur(s) associé(s) au lieu${data.skipped?.length > 0 ? ` (${data.skipped.length} ignoré(s))` : ''}`);
      } else {
        toast.warning('Aucun email valide à associer');
      }
      setSelectedEmail('');
      setSelectedLabel('');
      setSearchInput('');
      setShowDropdown(false);
      loadRequesters();
      onRefresh?.();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Erreur association');
    } finally {
      setAdding(false);
    }
  }

  async function handleRemove(id, email) {
    setRemovingId(id);
    try {
      await api.delete(`/locations/requesters/${id}`);
      toast.success(`Association « ${email} » supprimée`);
      loadRequesters();
      onRefresh?.();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Erreur suppression');
    } finally {
      setRemovingId(null);
    }
  }

  if (!open || !locationId) return null;
  return (
    <AnimatePresence>
      <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
        <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
          className="absolute inset-0 bg-black/50 backdrop-blur-[2px]" onClick={onClose} />
        <motion.div initial={{ opacity: 0, scale: 0.95, y: 16 }} animate={{ opacity: 1, scale: 1, y: 0 }}
          exit={{ opacity: 0, scale: 0.95, y: 16 }} transition={{ type: 'spring', duration: 0.35, bounce: 0.15 }}
          className="relative bg-surface-container-lowest border border-outline-variant/60 rounded-2xl shadow-2xl max-w-2xl w-full max-h-[80vh] flex flex-col">

          {/* Header */}
          <div className="flex items-center justify-between px-6 py-4 border-b border-outline-variant/20">
            <div className="flex items-center gap-3">
              <div className="p-2 bg-amber-500/10 rounded-xl">
                <MapPin className="w-5 h-5 text-amber-500" />
              </div>
              <div>
                <h2 className="text-base font-bold text-on-surface">{loc?.name || detail?.name || 'Lieu'}</h2>
                <p className="text-[11px] text-on-surface-variant">{loc?.completename || detail?.completename || ''}</p>
              </div>
            </div>
            <button onClick={onClose} className="p-1.5 rounded-lg hover:bg-surface-container-high text-on-surface/40 hover:text-on-surface cursor-pointer transition-colors">
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Body */}
          <div className="flex-1 overflow-y-auto px-6 py-4 space-y-4">
            {/* Infos du lieu */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              {loc?.building && (
                <div className="px-3 py-2 rounded-xl bg-surface-container-high/50">
                  <p className="text-[9px] uppercase font-bold text-on-surface-variant tracking-wider">Bâtiment</p>
                  <p className="text-xs font-semibold text-on-surface">{loc.building}</p>
                </div>
              )}
              {loc?.town && (
                <div className="px-3 py-2 rounded-xl bg-surface-container-high/50">
                  <p className="text-[9px] uppercase font-bold text-on-surface-variant tracking-wider">Ville</p>
                  <p className="text-xs font-semibold text-on-surface">{loc.town}</p>
                </div>
              )}
              {loc?.country && (
                <div className="px-3 py-2 rounded-xl bg-surface-container-high/50">
                  <p className="text-[9px] uppercase font-bold text-on-surface-variant tracking-wider">Pays</p>
                  <p className="text-xs font-semibold text-on-surface">{loc.country}</p>
                </div>
              )}
              {loc?.tag && (
                <div className="px-3 py-2 rounded-xl bg-surface-container-high/50">
                  <p className="text-[9px] uppercase font-bold text-on-surface-variant tracking-wider">Tag</p>
                  <span className="inline-flex items-center gap-1 mt-0.5 px-2 py-0.5 rounded-full text-[10px] font-bold bg-violet-500/10 text-violet-600 dark:text-violet-400 border border-violet-500/25">
                    <TagIcon className="w-3 h-3" />
                    {loc.tag}
                  </span>
                </div>
              )}
              <div className="px-3 py-2 rounded-xl bg-surface-container-high/50">
                <p className="text-[9px] uppercase font-bold text-on-surface-variant tracking-wider">Demandeurs</p>
                <p className="text-xs font-semibold text-on-surface">{requesters.length}</p>
              </div>
            </div>

            {/* Ajouter un demandeur */}
            {canManage && (
              <div ref={dropdownContainerRef} className="relative">
                <div className="flex gap-2">
                  <div className="relative flex-1">
                    <Users className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-on-surface/30" />
                    {selectedEmail ? (
                      <div className="w-full pl-9 pr-9 py-2 rounded-xl border border-amber-500/40 bg-amber-500/5 text-sm text-on-surface flex items-center gap-2">
                        <span className="truncate">{selectedLabel || selectedEmail}</span>
                        <button onClick={() => { setSelectedEmail(''); setSelectedLabel(''); }}
                          className="absolute right-3 top-1/2 -translate-y-1/2 text-on-surface/40 hover:text-on-surface cursor-pointer">
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ) : (
                      <input
                        type="text"
                        value={searchInput}
                        onChange={(e) => { setSearchInput(e.target.value); setShowDropdown(true); }}
                        onFocus={() => setShowDropdown(true)}
                        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); handleAdd(); } }}
                        placeholder="Email(s) — séparez par virgule pour en ajouter plusieurs..."
                        className="w-full pl-9 pr-4 py-2 rounded-xl border border-outline-variant/60 bg-surface text-sm text-on-surface placeholder:text-on-surface-variant/40 focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary transition-all"
                      />
                    )}
                  </div>
                  <button onClick={handleAdd} disabled={adding || (!selectedEmail.trim() && !searchInput.trim())}
                    className="px-3 py-2 rounded-xl bg-amber-500 text-white text-xs font-bold flex items-center gap-1.5 hover:bg-amber-600 cursor-pointer transition-colors disabled:opacity-50 shrink-0">
                    {adding ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <UserPlus className="w-3.5 h-3.5" />}
                    Associer
                  </button>
                </div>
                {/* Dropdown résultats */}
                {showDropdown && !selectedEmail && (
                  <div className="absolute z-20 top-full left-0 right-0 mt-1 bg-surface-container-lowest border border-outline-variant/60 rounded-xl shadow-xl max-h-60 overflow-y-auto">
                    {searching ? (
                      <div className="p-3 text-center text-xs text-on-surface-variant">
                        <RefreshCw className="w-4 h-4 animate-spin mx-auto mb-1" />
                        Recherche...
                      </div>
                    ) : potentialRequesters.length === 0 ? (
                      <div className="p-3 text-center text-xs text-on-surface-variant italic">
                        Aucun résultat — tapez un email pour associer manuellement
                      </div>
                    ) : (
                      potentialRequesters.map((r) => (
                        <button key={r.email}
                          onClick={() => handleSelectRequester(r)}
                          className="w-full flex items-center gap-3 px-3 py-2.5 hover:bg-surface-container transition-colors text-left cursor-pointer">
                          <div className={`w-7 h-7 rounded-full flex items-center justify-center shrink-0 text-[10px] font-bold text-white ${
                            r.type === 'user' ? 'bg-sky-600' : 'bg-emerald-600'
                          }`}>
                            {r.type === 'user' ? 'U' : 'E'}
                          </div>
                          <div className="min-w-0 flex-1">
                            <p className="text-xs font-semibold text-on-surface truncate">{r.label}</p>
                            <p className="text-[10px] text-on-surface-variant truncate">{r.email} · {r.subLabel}</p>
                          </div>
                          <span className={`text-[9px] font-bold px-1.5 py-0.5 rounded-full ${
                            r.type === 'user' ? 'bg-sky-500/10 text-sky-400' : 'bg-emerald-500/10 text-emerald-400'
                          }`}>
                            {r.type === 'user' ? 'ERP' : 'Email'}
                          </span>
                        </button>
                      ))
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Liste des demandeurs */}
            {loading ? (
              <div className="text-center py-8 text-on-surface/40">
                <RefreshCw className="w-6 h-6 animate-spin mx-auto mb-2" />
                <p className="text-xs">Chargement des demandeurs...</p>
              </div>
            ) : requesters.length === 0 ? (
              <div className="text-center py-8 text-on-surface/40">
                <Users className="w-10 h-10 mx-auto mb-2 opacity-30" />
                <p className="text-xs">Aucun demandeur associé à ce lieu.</p>
                <p className="text-[10px] text-on-surface/30 mt-1">Les associations se créent automatiquement lors de la résolution email par l'IA.</p>
              </div>
            ) : (
              <div className="space-y-1.5">
                {requesters.map((r) => (
                  <div key={r.id}
                    className="flex items-center justify-between px-3 py-2.5 rounded-xl bg-surface-container-high/30 hover:bg-surface-container-high/60 transition-colors group">
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="w-8 h-8 rounded-full bg-amber-500/10 flex items-center justify-center shrink-0">
                        <Mail className="w-3.5 h-3.5 text-amber-500" />
                      </div>
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-on-surface truncate">{r.email}</p>
                        <div className="flex items-center gap-2 text-[10px] text-on-surface-variant">
                          <span className="flex items-center gap-0.5">
                            <ArrowRightLeft className="w-2.5 h-2.5" />
                            {r.assignmentCount} ticket(s)
                          </span>
                          {r.lastUsedAt && (
                            <span className="flex items-center gap-0.5">
                              <Clock className="w-2.5 h-2.5" />
                              {new Date(r.lastUsedAt).toLocaleDateString('fr-FR')}
                            </span>
                          )}
                          {r.assignedBy && (
                            <span className="text-on-surface/30">par {r.assignedBy.fullName}</span>
                          )}
                        </div>
                      </div>
                    </div>
                    {canManage && (
                      <button onClick={() => handleRemove(r.id, r.email)} disabled={removingId === r.id}
                        title="Dissocier"
                        className="p-1.5 rounded-lg text-on-surface/40 hover:text-red-500 hover:bg-red-500/10 opacity-0 group-hover:opacity-100 transition-all cursor-pointer">
                        {removingId === r.id ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <UserMinus className="w-3.5 h-3.5" />}
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Footer */}
          <div className="px-6 py-3 border-t border-outline-variant/20 flex justify-end">
            <button onClick={onClose}
              className="px-4 py-2 rounded-xl border border-outline-variant/40 text-on-surface text-xs font-semibold hover:bg-surface-container cursor-pointer transition-colors">
              Fermer
            </button>
          </div>
        </motion.div>
      </div>
    </AnimatePresence>
  );
}

// ── Modal réassignation lors suppression ──────────────────────────────
function ReassignModal({ open, onClose, onConfirm, sourceLocation, locations, loading, ticketCount = 0, requesterCount = 0 }) {
  const [targetId, setTargetId] = useState('');

  if (!open) return null;
  const otherLocations = locations.filter((l) => l.id !== sourceLocation?.id && l.isActive);
  const parts = [];
  if (ticketCount > 0) parts.push(`${ticketCount} ticket${ticketCount > 1 ? 's' : ''}`);
  if (requesterCount > 0) parts.push(`${requesterCount} demandeur${requesterCount > 1 ? 's' : ''}`);
  const toMigrate = parts.length > 0 ? parts.join(' et ') : 'ces éléments';

  return (
    <AnimatePresence>
      <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
        <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
          className="absolute inset-0 bg-black/50 backdrop-blur-[2px]" onClick={onClose} />
        <motion.div initial={{ opacity: 0, scale: 0.95, y: 16 }} animate={{ opacity: 1, scale: 1, y: 0 }}
          exit={{ opacity: 0, scale: 0.95, y: 16 }} transition={{ type: 'spring', duration: 0.35, bounce: 0.15 }}
          className="relative bg-surface-container-lowest border border-outline-variant/60 rounded-2xl shadow-2xl max-w-md w-full p-6 space-y-4">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-amber-500/10 rounded-xl">
              <ArrowRightLeft className="w-5 h-5 text-amber-500" />
            </div>
            <div>
              <h2 className="text-base font-bold text-on-surface">Migrer puis supprimer</h2>
              <p className="text-[11px] text-on-surface-variant">
                Avant de supprimer « {sourceLocation?.name} », migrez {toMigrate} vers un autre lieu.
                Aucun ticket n'est supprimé — seul le lien change.
              </p>
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-on-surface mb-1.5">Lieu cible</label>
            <select value={targetId} onChange={(e) => setTargetId(e.target.value)}
              className={inputCls + ' w-full'}>
              <option value="">— Choisir un lieu —</option>
              {otherLocations.map((l) => (
                <option key={l.id} value={l.id}>{l.name} {l.town ? `(${l.town})` : ''}</option>
              ))}
            </select>
          </div>

          <div className="flex justify-end gap-2 pt-1">
            <button onClick={onClose}
              className="px-4 py-2 rounded-xl border border-outline-variant/40 text-on-surface text-xs font-semibold hover:bg-surface-container cursor-pointer transition-colors">
              Annuler
            </button>
            <button onClick={() => onConfirm(Number(targetId))} disabled={!targetId || loading}
              className="px-4 py-2 rounded-xl bg-amber-500 text-white text-xs font-bold flex items-center gap-2 hover:bg-amber-600 cursor-pointer transition-all disabled:opacity-50">
              {loading ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <ArrowRightLeft className="w-3.5 h-3.5" />}
              {loading ? 'Déplacement...' : 'Déplacer et supprimer'}
            </button>
          </div>
        </motion.div>
      </div>
    </AnimatePresence>
  );
}

// ── Assistant de localisation (IA + recherche web + OpenStreetMap) ────
// Analyse les lieux actifs sans coordonnées GPS et propose une position pour
// chacun. Rien n'est enregistré sans validation : les propositions sûres sont
// présélectionnées ; les incertaines restent à vérifier par un administrateur.
function GeocodeAssistantModal({ open, onClose, locations, onApplied, onEditLocation }) {
  const missing = useMemo(
    () => locations.filter((l) => l.isActive !== false && !isGpsReady(l)),
    [locations]
  );
  const [results, setResults] = useState([]);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [applying, setApplying] = useState(false);
  const stopRef = useRef(false);

  useEffect(() => {
    if (open) {
      setResults([]);
      setRunning(false);
      setProgress({ done: 0, total: 0 });
      stopRef.current = false;
    }
    return () => { stopRef.current = true; };
  }, [open]);

  async function runAnalysis() {
    if (missing.length === 0) return;
    setRunning(true);
    stopRef.current = false;
    setResults(missing.map((l) => ({ locationId: l.id, name: l.name, town: l.town, loading: true, selected: false })));
    setProgress({ done: 0, total: missing.length });
    for (let i = 0; i < missing.length; i += 1) {
      if (stopRef.current) break;
      const loc = missing[i];
      try {
        const { data } = await api.post(`/locations/${loc.id}/geocode-suggest`, {});
        setResults((list) => list.map((item) => (item.locationId === loc.id
          ? {
              ...item,
              loading: false,
              proposal: data.proposal,
              aiUsed: data.aiUsed,
              usedWebSearch: data.usedWebSearch,
              webSearchConfigured: data.webSearchConfigured,
              selected: Boolean(data.proposal?.certain),
            }
          : item)));
      } catch (err) {
        const message = err.response?.data?.error || 'Recherche impossible';
        setResults((list) => list.map((item) => (item.locationId === loc.id ? { ...item, loading: false, error: message } : item)));
      }
      setProgress({ done: i + 1, total: missing.length });
    }
    setRunning(false);
  }

  function toggleResult(locationId) {
    setResults((list) => list.map((item) => (item.locationId === locationId ? { ...item, selected: !item.selected } : item)));
  }

  const applicable = results.filter((item) => item.selected && item.proposal && item.proposal.latitude != null && item.proposal.longitude != null);

  async function applySelected() {
    if (applicable.length === 0) return;
    setApplying(true);
    let applied = 0;
    for (const item of applicable) {
      try {
        await api.patch(`/locations/${item.locationId}`, {
          latitude: item.proposal.latitude,
          longitude: item.proposal.longitude,
        });
        applied += 1;
      } catch (err) {
        toast.error(err.response?.data?.error || `Échec pour « ${item.name} »`);
      }
    }
    setApplying(false);
    if (applied > 0) {
      toast.success(`${applied} lieu(x) géolocalisé(s)`);
      onApplied?.();
      onClose?.();
    }
  }

  if (!open) return null;

  const analyzed = results.filter((item) => !item.loading);
  const certainCount = analyzed.filter((item) => item.proposal?.certain).length;
  const uncertainCount = analyzed.filter((item) => item.proposal && !item.proposal.certain).length;

  return (
    <AnimatePresence>
      <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
        <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
          className="absolute inset-0 bg-black/50 backdrop-blur-[2px]" onClick={onClose} />
        <motion.div initial={{ opacity: 0, scale: 0.95, y: 16 }} animate={{ opacity: 1, scale: 1, y: 0 }}
          exit={{ opacity: 0, scale: 0.95, y: 16 }} transition={{ type: 'spring', duration: 0.35, bounce: 0.15 }}
          className="relative bg-surface-container-lowest border border-outline-variant/60 rounded-2xl shadow-2xl max-w-2xl w-full max-h-[85vh] flex flex-col">
          <div className="flex items-center justify-between px-6 py-4 border-b border-outline-variant/20">
            <div className="flex items-center gap-3">
              <div className="p-2 bg-violet-500/10 rounded-xl">
                <Sparkles className="w-5 h-5 text-violet-500" />
              </div>
              <div>
                <h2 className="text-base font-bold text-on-surface">Aide à la localisation</h2>
                <p className="text-[11px] text-on-surface-variant">
                  IA + recherche web + OpenStreetMap — validation par un administrateur
                </p>
              </div>
            </div>
            <button onClick={onClose} className="p-1.5 rounded-lg hover:bg-surface-container-high text-on-surface/40 hover:text-on-surface cursor-pointer transition-colors">
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto px-6 py-4 space-y-3">
            {results.length === 0 ? (
              <div className="space-y-3">
                <p className="text-xs text-on-surface leading-relaxed">
                  L’assistant analyse les lieux actifs qui n’ont pas de coordonnées GPS en croisant l’IA,
                  la recherche web (si une clé est configurée) et le géocodage OpenStreetMap.
                </p>
                <div className="rounded-xl border border-outline-variant/40 bg-surface-container/40 px-3 py-2 text-[11px] text-on-surface-variant leading-relaxed">
                  <strong className="text-on-surface">Rien n’est enregistré sans votre validation.</strong> Les propositions
                  jugées sûres sont présélectionnées ; les propositions incertaines sont marquées « À vérifier » et
                  laissées à un administrateur.
                </div>
                {missing.length === 0 ? (
                  <p className="text-xs font-semibold text-emerald-600 dark:text-emerald-400">
                    Tous les lieux actifs sont déjà géolocalisés.
                  </p>
                ) : (
                  <p className="text-xs font-semibold text-on-surface">
                    {missing.length} lieu{missing.length > 1 ? 'x' : ''} sans coordonnées GPS à analyser.
                  </p>
                )}
              </div>
            ) : (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-on-surface-variant">
                  <span>
                    {running
                      ? `Analyse en cours… ${progress.done}/${progress.total}`
                      : `Analyse terminée : ${certainCount} proposition(s) sûre(s), ${uncertainCount} à vérifier.`}
                  </span>
                  {!running && (
                    <span className="flex items-center gap-2">
                      {certainCount > 0 && (
                        <span className="px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/25 font-bold">Sûr : préselectionné</span>
                      )}
                      {uncertainCount > 0 && (
                        <span className="px-2 py-0.5 rounded-full bg-amber-500/10 text-amber-600 dark:text-amber-400 border border-amber-500/25 font-bold">À vérifier</span>
                      )}
                    </span>
                  )}
                </div>
                <ul className="space-y-2">
                  {results.map((item) => {
                    const proposal = item.proposal;
                    const hasCoords = proposal && proposal.latitude != null && proposal.longitude != null;
                    return (
                      <li key={item.locationId} className="rounded-xl border border-outline-variant/40 bg-surface px-3 py-2.5 space-y-1.5">
                        <div className="flex items-start gap-2">
                          {hasCoords ? (
                            <input
                              type="checkbox"
                              checked={!!item.selected}
                              onChange={() => toggleResult(item.locationId)}
                              title="Appliquer cette proposition"
                              className="mt-0.5 w-4 h-4 rounded accent-emerald-500 cursor-pointer"
                            />
                          ) : <span className="mt-0.5 w-4 h-4 shrink-0" />}
                          <div className="min-w-0 flex-1">
                            <p className="text-xs font-semibold text-on-surface truncate">
                              {item.name}{item.town ? <span className="font-normal text-on-surface-variant"> · {item.town}</span> : null}
                            </p>
                            {item.loading && (
                              <p className="text-[11px] text-on-surface-variant flex items-center gap-1.5 mt-1">
                                <Loader2 className="w-3.5 h-3.5 animate-spin" /> Analyse en cours…
                              </p>
                            )}
                            {item.error && (
                              <p className="text-[11px] font-semibold text-red-600 dark:text-red-400 mt-1">{item.error}</p>
                            )}
                            {!item.loading && !item.error && !proposal && (
                              <p className="text-[11px] text-on-surface-variant mt-1">Aucune piste trouvée : géolocalisation manuelle nécessaire.</p>
                            )}
                            {proposal && (
                              <div className="mt-1 space-y-1">
                                <div className="flex items-center gap-2 flex-wrap text-[10px]">
                                  {proposal.certain ? (
                                    <span className="px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/25 font-bold">Sûr</span>
                                  ) : (
                                    <span className="px-2 py-0.5 rounded-full bg-amber-500/10 text-amber-600 dark:text-amber-400 border border-amber-500/25 font-bold">À vérifier</span>
                                  )}
                                  {hasCoords && (
                                    <span className="text-on-surface-variant tabular-nums">
                                      {Number(proposal.latitude).toFixed(5)}, {Number(proposal.longitude).toFixed(5)}
                                      {proposal.confidence != null ? ` · confiance ${Math.round(Number(proposal.confidence) * 100)} %` : ''}
                                    </span>
                                  )}
                                  {item.proposal && item.usedWebSearch && <span className="text-on-surface-variant">· recherche web utilisée</span>}
                                  {item.proposal && !item.webSearchConfigured && <span className="text-on-surface-variant">· sans clé recherche web</span>}
                                </div>
                                {proposal.address && <p className="text-[11px] text-on-surface">{proposal.address}</p>}
                                {proposal.explanation && <p className="text-[11px] text-on-surface-variant">{proposal.explanation}</p>}
                                {proposal.sourceUrl && (
                                  <a href={proposal.sourceUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-[10px] font-semibold text-sky-600 dark:text-sky-400 hover:underline">
                                    <ExternalLink className="w-3 h-3" /> Voir la source
                                  </a>
                                )}
                              </div>
                            )}
                          </div>
                          {hasCoords && onEditLocation && (
                            <button
                              type="button"
                              onClick={() => onEditLocation(locations.find((l) => l.id === item.locationId))}
                              title="Modifier ce lieu manuellement"
                              className="p-1.5 rounded-lg text-on-surface-variant hover:text-amber-500 hover:bg-amber-500/10 cursor-pointer transition-colors shrink-0"
                            >
                              <Pencil className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </>
            )}
          </div>

          <div className="px-6 py-3 border-t border-outline-variant/20 flex flex-wrap items-center justify-between gap-2">
            <button onClick={onClose}
              className="px-4 py-2 rounded-xl border border-outline-variant/40 text-on-surface text-xs font-semibold hover:bg-surface-container cursor-pointer transition-colors">
              Fermer
            </button>
            <div className="flex items-center gap-2">
              {results.length === 0 ? (
                <button
                  type="button"
                  onClick={runAnalysis}
                  disabled={missing.length === 0}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-violet-600 text-white text-xs font-bold hover:bg-violet-700 disabled:opacity-40 disabled:pointer-events-none cursor-pointer transition-colors"
                >
                  <Sparkles className="w-3.5 h-3.5" /> Lancer l’analyse ({missing.length})
                </button>
              ) : (
                <button
                  type="button"
                  onClick={applySelected}
                  disabled={running || applying || applicable.length === 0}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 text-white text-xs font-bold hover:bg-emerald-700 disabled:opacity-40 disabled:pointer-events-none cursor-pointer transition-colors"
                >
                  {applying ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                  Appliquer la sélection ({applicable.length})
                </button>
              )}
            </div>
          </div>
        </motion.div>
      </div>
    </AnimatePresence>
  );
}

// ── Composant principal ───────────────────────────────────────────────
export default function Locations() {
  const { user } = useAuth();
  const [locations, setLocations] = useState([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [modalOpen, setModalOpen] = useState(false);
  const [modalMode, setModalMode] = useState('create');
  const [editingId, setEditingId] = useState(null);
  const [form, setForm] = useState(emptyForm);
  const [saving, setSaving] = useState(false);
  const [pendingDelete, setPendingDelete] = useState(null);
  const [ticketCounts, setTicketCounts] = useState({});
  const [exporting, setExporting] = useState(null);
  const [ticketsLoc, setTicketsLoc] = useState(null);
  const [deleting, setDeleting] = useState(false);
  const [detailId, setDetailId] = useState(null);
  const [reassignData, setReassignData] = useState(null);
  const [reassigning, setReassigning] = useState(false);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(() => Number(localStorage.getItem('locations_page_size') || '25'));
  // Filtre par tag : charge la liste des tags en usage pour le sélecteur
  const [tagFilter, setTagFilter] = useState('');
  const [availableTags, setAvailableTags] = useState([]);
  // Assistant de localisation (IA + recherche web) : propositions validées par l'admin.
  const [geocodeOpen, setGeocodeOpen] = useState(false);

  const total = useMemo(() => {
    let list = locations;
    if (tagFilter) list = list.filter((l) => (l.tag || '').toLowerCase() === tagFilter.toLowerCase());
    if (!search.trim()) return list.length;
    const q = search.toLowerCase();
    return list.filter((l) => [l.name, l.completename, l.town, l.building, l.country, l.tag].some((f) => f?.toLowerCase().includes(q))).length;
  }, [locations, search, tagFilter]);
  const totalPages = Math.ceil(total / pageSize) || 1;

  const filteredLocations = useMemo(() => {
    let list = locations;
    if (tagFilter) list = list.filter((l) => (l.tag || '').toLowerCase() === tagFilter.toLowerCase());
    if (search.trim()) {
      const q = search.toLowerCase();
      list = list.filter((l) => [l.name, l.completename, l.town, l.building, l.country, l.tag].some((f) => f?.toLowerCase().includes(q)));
    }
    const start = (page - 1) * pageSize;
    return list.slice(start, start + pageSize);
  }, [locations, search, tagFilter, page, pageSize]);

  // Extraction du tableau affiché (colonnes de la grille, recherche et filtre tag inclus)
  async function exportTable(format) {
    setExporting(format);
    try {
      await exportFile({
        url: '/locations/export',
        params: {
          format,
          ...(search.trim() ? { search: search.trim() } : {}),
          ...(tagFilter ? { tag: tagFilter } : {}),
        },
        fallbackName: `lieux_${new Date().toISOString().slice(0, 10)}.${format}`,
      });
      toast.success(`Export ${format.toUpperCase()} du tableau généré`);
    } catch {
      toast.error("Échec de l'export");
    } finally {
      setExporting(null);
    }
  }

  function loadLocations(highlightId) {
    setLoading(true);
    api.get('/locations')
      .then(({ data }) => {
        setLocations(data);
        // Après création/édition : on saute sur la page qui contient la ligne (tri serveur :
        // isCustom asc puis completename asc). La recherche/filtre en cours est CONSERVÉE —
        // l'utilisateur ne doit pas perdre son contexte après « Enregistrer ».
        if (Number.isFinite(highlightId)) {
          const searchLc = search.trim().toLowerCase();
          const match = (l) => !searchLc || [l.name, l.completename, l.town, l.building, l.country, l.tag].some((f) => f?.toLowerCase().includes(searchLc));
          const idx = data.findIndex((l) => l.id === highlightId && match(l));
          // Le lieu ne passe plus le filtre (ex. renommé hors recherche) → on garde le filtre,
          // mais on ne saute nulle part : il reparaîtra en réinitialisant la recherche.
          if (idx >= 0) setPage(Math.floor(idx / pageSize) + 1);
        }
      })
      .catch((err) => toast.error(err.response?.data?.error || 'Erreur chargement lieux'))
      .finally(() => setLoading(false));

    // Nombre de tickets par lieu (Ticket.locationId, corbeille exclue) — affiché
    // en colonne et rappelé dans la boîte de suppression pour mesurer l'impact.
    api.get('/locations/counts')
      .then(({ data }) => setTicketCounts(data || {}))
      .catch(() => setTicketCounts({}));

    // Tags distincts en usage (sélecteur de filtre)
    api.get('/locations/tags')
      .then(({ data }) => setAvailableTags(Array.isArray(data) ? data : []))
      .catch(() => setAvailableTags([]));
  }

  // eslint-disable-next-line react-hooks/exhaustive-deps — chargement initial uniquement ;
  // loadLocations lit `search` pour replacer la page après édition sans vider le filtre.
  useEffect(() => { loadLocations(); }, []);

  function openCreate() {
    setModalMode('create');
    setEditingId(null);
    setForm(emptyForm);
    setModalOpen(true);
  }

  function openEdit(loc) {
    setModalMode('edit');
    setEditingId(loc.id);
    setForm({
      name: loc.name || '', completename: loc.completename || '',
      address: loc.address || '', postcode: loc.postcode || '',
      town: loc.town || '', country: loc.country || '',
      building: loc.building || '', room: loc.room || '',
      tag: loc.tag || '',
      latitude: loc.latitude != null ? String(loc.latitude) : '',
      longitude: loc.longitude != null ? String(loc.longitude) : '',
      isCentral: !!loc.isCentral,
    });
    setModalOpen(true);
  }

  async function handleSave() {
    const hasLat = String(form.latitude ?? '').trim() !== '';
    const hasLng = String(form.longitude ?? '').trim() !== '';
    if (hasLat !== hasLng) {
      toast.error('Renseignez la latitude et la longitude ensemble');
      return;
    }
    setSaving(true);
    try {
      let highlightId = null;
      if (modalMode === 'edit' && editingId) {
        await api.patch(`/locations/${editingId}`, form);
        toast.success('Lieu mis à jour');
        highlightId = editingId;
      } else {
        const { data } = await api.post('/locations', form);
        toast.success(`Lieu « ${form.name} » créé`);
        highlightId = data?.id;
      }
      setModalOpen(false);
      setForm(emptyForm);
      setEditingId(null);
      loadLocations(highlightId);
    } catch (err) {
      toast.error(err.response?.data?.error || 'Erreur sauvegarde');
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(id) {
    setDeleting(true);
    try {
      await api.delete(`/locations/${id}`);
      toast.success('Lieu supprimé');
      setPendingDelete(null);
      loadLocations();
    } catch (err) {
      const data = err.response?.data;
      // 409 = tickets ou demandeurs encore rattachés → ouvre le modal de migration
      if (err.response?.status === 409 && (data?.requesterCount || data?.ticketCount)) {
        setPendingDelete(null);
        setReassignData({
          location: locations.find((l) => l.id === id),
          requesterCount: data.requesterCount || 0,
          ticketCount: data.ticketCount || 0,
        });
      } else {
        toast.error(data?.error || 'Erreur suppression');
      }
    } finally {
      setDeleting(false);
    }
  }

  async function handleReassign(targetId) {
    if (!reassignData?.location || !targetId) return;
    setReassigning(true);
    try {
      const { data } = await api.post(`/locations/${reassignData.location.id}/reassign`, { targetLocationId: targetId });
      toast.success(`Migré vers « ${data.target} » : ${data.ticketsUpdated} ticket(s), ${data.moved} demandeur(s) — lieu supprimé`);
      await api.delete(`/locations/${reassignData.location.id}`);
      setReassignData(null);
      loadLocations();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Erreur réassignation');
    } finally {
      setReassigning(false);
    }
  }

  function pluralTickets(n) {
    return n <= 0 ? 'Aucun ticket' : n === 1 ? '1 ticket' : `${n} tickets`;
  }

  const canManage = hasPermission(user, 'locations.manage') || ['ADMIN', 'HOTLINE'].includes(user?.role);

  const stats = useMemo(() => {
    const towns = new Set(locations.map((l) => l.town).filter(Boolean)).size;
    const buildings = new Set(locations.map((l) => l.building).filter(Boolean)).size;
    return [
      { label: 'Total', value: locations.length, icon: MapPin, color: 'text-amber-400', bg: 'bg-amber-500/10' },
      { label: 'Villes', value: towns, icon: Globe, color: 'text-blue-400', bg: 'bg-blue-500/10' },
      { label: 'Bâtiments', value: buildings, icon: Building2, color: 'text-purple-400', bg: 'bg-purple-500/10' },
      { label: 'Actifs', value: locations.filter((l) => l.isActive !== false).length, icon: CheckCircle2, color: 'text-emerald-400', bg: 'bg-emerald-500/10' },
    ];
  }, [locations]);

  const columnDefs = useMemo(() => {
    const cols = [
      {
        field: 'name', headerName: 'Lieu', flex: 1.5, minWidth: 180,
        cellRenderer: (params) => (
          <div className="flex items-center gap-2">
            <div className="p-1 rounded-md bg-amber-500/10 text-amber-500 shrink-0">
              <MapPin className="w-3.5 h-3.5" />
            </div>
            <div className="min-w-0">
              <span className="flex items-center gap-1.5 min-w-0">
                <span className="text-sm font-semibold text-on-surface truncate">{params.value}</span>
                {params.data.isCentral && (
                  <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[9px] font-bold bg-amber-500/10 text-amber-600 dark:text-amber-400 border border-amber-500/25 shrink-0">
                    Centrale
                  </span>
                )}
              </span>
              {params.data.completename && (
                <span className="text-[10px] text-on-surface-variant truncate block">{params.data.completename}</span>
              )}
            </div>
          </div>
        ),
      },
      {
        field: 'town', headerName: 'Ville / Bâtiment', width: 160,
        valueGetter: (params) => [params.data.town, params.data.building].filter(Boolean).join(' · ') || '—',
        cellRenderer: (params) => <span className="text-xs text-on-surface-variant">{params.value}</span>,
      },
      {
        field: 'country', headerName: 'Pays', width: 120,
        cellRenderer: (params) => <span className="text-xs text-on-surface-variant">{params.value || '—'}</span>,
      },
      {
        field: 'tag', headerName: 'Tag', width: 130,
        cellRenderer: (params) => (params.value ? (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-violet-500/10 text-violet-600 dark:text-violet-400 border border-violet-500/25">
            <TagIcon className="w-3 h-3" />
            {params.value}
          </span>
        ) : (
          <span className="text-xs text-on-surface-variant">—</span>
        )),
      },
      {
        field: 'gps', headerName: 'GPS', width: 120,
        valueGetter: (params) => (isGpsReady(params.data) ? 'Localisé' : 'Non renseigné'),
        cellRenderer: (params) => (isGpsReady(params.data) ? (
          <span
            title={`${Number(params.data.latitude)}, ${Number(params.data.longitude)}`}
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/25"
          >
            <LocateFixed className="w-3 h-3" />
            Localisé
          </span>
        ) : (
          <span className="text-xs text-on-surface-variant">—</span>
        )),
      },
      {
        field: 'ticketCount', headerName: 'Tickets', width: 110,
        valueGetter: (params) => ticketCounts[params.data.id] ?? 0,
        comparator: (a, b) => a - b,
        cellRenderer: (params) => (
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); setTicketsLoc(params.data); }}
            title={params.value > 0 ? 'Voir les tickets de ce lieu' : 'Aucun ticket rattaché'}
            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold border transition-colors cursor-pointer ${
              params.value > 0
                ? 'bg-blue-500/10 text-blue-600 dark:text-blue-400 border-blue-500/25 hover:bg-blue-500/20'
                : 'bg-surface-container text-on-surface-variant border-outline-variant hover:bg-surface-container-high'
            }`}
          >
            <Ticket className="w-3 h-3" />
            {params.value}
          </button>
        ),
      },
      {
        field: 'requesterCount', headerName: 'Demandeurs', width: 120,
        valueGetter: (params) => params.data._count?.requesterLinks ?? params.data.requesters?.length ?? 0,
        cellRenderer: (params) => <span className="text-xs font-semibold text-on-surface">{params.value}</span>,
      },
    ];

    if (canManage) {
      cols.push({
        field: 'actions', headerName: '', width: 80, sortable: false, filter: false,
        cellRenderer: (params) => (
          <div className="flex gap-1 justify-end opacity-0 group-hover:opacity-100 transition-opacity">
            <button onClick={(e) => { e.stopPropagation(); openEdit(params.data); }} title="Modifier"
              className="p-1.5 rounded-lg text-on-surface/60 hover:text-amber-500 hover:bg-amber-500/10 cursor-pointer transition-colors">
              <Pencil className="w-3.5 h-3.5" />
            </button>
            <button onClick={(e) => { e.stopPropagation(); setPendingDelete(params.data.id); }} title="Supprimer"
              className="p-1.5 rounded-lg text-on-surface/60 hover:text-red-500 hover:bg-red-500/10 cursor-pointer transition-colors">
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </div>
        ),
      });
    }

    return cols;
  }, [canManage, ticketCounts]);

  return (
    <div className="flex flex-col h-full w-full min-w-0 gap-0">
      {/* ── HEADER ─────────────────────────────────────────────────────────── */}
      <div className="flex items-center justify-between px-4 sm:px-6 py-3 border-b border-border/20 bg-surface shrink-0">
        <div className="flex items-center gap-2">
          <MapPin className="w-4 h-4 text-amber-500 shrink-0" />
          <h1 className="text-sm font-bold text-on-surface whitespace-nowrap">Lieux</h1>
          <span className="text-[11px] text-on-surface-variant font-medium tabular-nums">
            {total > 0 && `${total}`}
          </span>
        </div>
        {canManage && (
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setGeocodeOpen(true)}
              title="Proposer des coordonnées GPS pour les lieux sans position (IA + recherche web)"
              className="flex items-center gap-1.5 px-3 py-2 rounded-lg border border-violet-500/40 bg-violet-500/10 text-violet-600 dark:text-violet-400 text-xs font-bold hover:bg-violet-500/20 transition-colors cursor-pointer"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Localiser avec IA</span>
            </button>
            <button onClick={openCreate}
              className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-primary text-primary-foreground text-xs font-bold hover:opacity-90 transition-opacity shadow-sm cursor-pointer">
              <Plus className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Nouveau lieu</span>
            </button>
          </div>
        )}
      </div>

      {/* ── STATS ──────────────────────────────────────────────────────────── */}
      <div className="grid grid-cols-2 md:grid-cols-5 gap-3 px-4 sm:px-6 py-3 shrink-0">
        {[
          { label: 'Total', value: total, color: 'text-on-surface' },
          { label: 'Villes', value: new Set(locations.map((l) => l.town).filter(Boolean)).size, color: 'text-blue-600 dark:text-blue-400' },
          { label: 'Bâtiments', value: new Set(locations.map((l) => l.building).filter(Boolean)).size, color: 'text-purple-600 dark:text-purple-400' },
          { label: 'Géolocalisés', value: locations.filter(isGpsReady).length, color: 'text-amber-600 dark:text-amber-400' },
          { label: 'Actifs', value: locations.filter((l) => l.isActive !== false).length, color: 'text-emerald-600 dark:text-emerald-400' },
        ].map((s) => (
          <div key={s.label} className="bg-surface-container rounded-xl p-3 text-center">
            <p className={`text-2xl font-bold ${s.color}`}>{s.value}</p>
            <p className="text-xs text-on-surface-variant">{s.label}</p>
          </div>
        ))}
      </div>

      {/* ── SEARCH + REFRESH ────────────────────────────────────────────────── */}
      <div className="flex items-center gap-2 px-4 sm:px-6 py-3 shrink-0">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-on-surface/30" />
          <input
            value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }}
            placeholder="Rechercher un lieu..."
            className={`${inputCls} w-full pl-9`}
          />
        </div>
        {availableTags.length > 0 && (
          <select
            value={tagFilter}
            onChange={(e) => { setTagFilter(e.target.value); setPage(1); }}
            title="Filtrer par tag"
            className={`${inputCls} w-auto pr-8 cursor-pointer ${tagFilter ? 'border-violet-500/50 text-violet-600 dark:text-violet-400 font-semibold' : ''}`}
          >
            <option value="">Tous les tags</option>
            {availableTags.map((t) => <option key={t} value={t}>{t}</option>)}
          </select>
        )}
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => exportTable('xlsx')}
            disabled={exporting !== null || total === 0}
            title="Exporter le tableau des lieux en Excel"
            className="inline-flex items-center gap-1.5 px-2.5 py-2 rounded-xl border border-outline-variant text-on-surface-variant text-xs font-bold hover:border-emerald-500 hover:text-emerald-600 disabled:opacity-40 disabled:pointer-events-none transition-colors cursor-pointer"
          >
            {exporting === 'xlsx' ? <Loader2 className="w-4 h-4 animate-spin" /> : <FileSpreadsheet className="w-4 h-4" />}
            <span className="hidden sm:inline">XLSX</span>
          </button>
          <button
            type="button"
            onClick={() => exportTable('csv')}
            disabled={exporting !== null || total === 0}
            title="Exporter le tableau des lieux en CSV"
            className="inline-flex items-center gap-1.5 px-2.5 py-2 rounded-xl border border-outline-variant text-on-surface-variant text-xs font-bold hover:border-teal-500 hover:text-teal-600 disabled:opacity-40 disabled:pointer-events-none transition-colors cursor-pointer"
          >
            {exporting === 'csv' ? <Loader2 className="w-4 h-4 animate-spin" /> : <FileDown className="w-4 h-4" />}
            <span className="hidden sm:inline">CSV</span>
          </button>
        </div>
        <button onClick={loadLocations}
          className="p-2 rounded-xl border border-outline-variant/60 text-on-surface-variant hover:bg-surface-container-high cursor-pointer transition-colors">
          <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
        </button>
      </div>

      {/* ── MAIN CONTENT ───────────────────────────────────────────────────── */}
      <div className="flex-1 min-h-0 relative flex flex-col">
        <div className="flex-1 min-h-0 mx-4 sm:mx-6 lg:mx-8 mt-3.5 mb-4 flex flex-col">
          <div className="flex-1 min-h-0 rounded-2xl border border-outline-variant/30 bg-surface-container-lowest overflow-hidden flex flex-col">
            <DataGrid
              storageKey="locations"
              columns={columnDefs}
              rowData={filteredLocations}
              loading={loading}
              onRowClick={(data) => setDetailId(data.id)}
              pagination={false}
              noRowsText={search ? 'Aucun lieu ne correspond à votre recherche' : 'Aucun lieu. Créez-en un !'}
              className="rounded-2xl overflow-hidden flex-1"
            />
          </div>
        </div>
      </div>

      {/* ── PAGINATION ──────────────────────────────────────────────────────── */}
      <div className="flex flex-col sm:flex-row items-center justify-between gap-2 px-4 sm:px-6 py-3 border-t border-border/20 bg-surface shrink-0">
        <div className="flex items-center gap-3 text-[11px] text-muted-foreground">
          <span className="font-medium tabular-nums">
            {total > 0
              ? `${Math.min((page - 1) * pageSize + 1, total)}–${Math.min(page * pageSize, total)} sur ${total.toLocaleString('fr-FR')}`
              : '0 résultat'}
          </span>
          <div className="w-px h-3.5 bg-border/40" />
          <select value={pageSize}
            onChange={(e) => { const v = Number(e.target.value); setPageSize(v); localStorage.setItem('locations_page_size', String(v)); setPage(1); }}
            className="text-[11px] font-semibold px-2 py-1 rounded-lg border border-border/40 bg-background text-foreground cursor-pointer focus:outline-none focus:ring-1 focus:ring-primary/20 transition-all">
            {[25, 50, 100, 200].map((n) => <option key={n} value={n}>{n}/page</option>)}
          </select>
        </div>
        <PaginationButtons page={page} totalPages={Math.max(totalPages, 1)} onPageChange={setPage} />
      </div>

      {/* ── MODALS ─────────────────────────────────────────────────────────── */}
      <LocationModal
        open={modalOpen}
        onClose={() => { setModalOpen(false); setEditingId(null); setForm(emptyForm); }}
        onSave={handleSave}
        form={form} setForm={setForm}
        title={modalMode === 'edit' ? 'Modifier le lieu' : 'Nouveau lieu'}
        isEdit={modalMode === 'edit'}
        saving={saving}
      />

      <LocationDetailModal
        open={!!detailId}
        onClose={() => setDetailId(null)}
        locationId={detailId}
        locations={locations}
        canManage={canManage}
        onRefresh={loadLocations}
      />

      {canManage && (
        <GeocodeAssistantModal
          open={geocodeOpen}
          onClose={() => setGeocodeOpen(false)}
          locations={locations}
          onApplied={() => loadLocations()}
          onEditLocation={(loc) => {
            if (!loc) return;
            setGeocodeOpen(false);
            openEdit(loc);
          }}
        />
      )}

      <ConfirmDialog
        open={!!pendingDelete}
        title="Supprimer le lieu"
        message={(() => {
          const n = pendingDelete ? (ticketCounts[pendingDelete] ?? 0) : 0;
          let msg = 'Supprimer ce lieu ?';
          msg += n === 1
            ? ' 1 ticket y est rattaché.'
            : n > 1
              ? ` ${n} tickets y sont rattachés.`
              : ' Aucun ticket n\'est rattaché à ce lieu.';
          msg += n > 0
            ? ' Aucun ticket ne sera supprimé : à l\'étape suivante, vous pourrez les migrer vers un autre lieu avant la suppression.'
            : ' Les demandeurs associés, s\'il y en a, devront être migrés vers un autre lieu (étape suivante).';
          return msg;
        })()}
        confirmLabel="Supprimer" danger
        onConfirm={() => handleDelete(pendingDelete)}
        onCancel={() => setPendingDelete(null)}
      />

      {/* ── Tickets rattachés au lieu ───────────────────────────────────── */}
      <LinkedTicketsDrawer
        open={!!ticketsLoc}
        onClose={() => setTicketsLoc(null)}
        endpoint={ticketsLoc ? `/locations/${ticketsLoc.id}/tickets` : null}
        title={`Tickets — ${ticketsLoc?.name || ''}`}
        subtitle={ticketsLoc ? pluralTickets(ticketCounts[ticketsLoc.id] ?? 0) : null}
        note={ticketsLoc ? 'Compte global des tickets vivants (corbeille et tickets en attente/rejetés exclus) pointant vers ce lieu.' : null}
      />

      <ReassignModal
        open={!!reassignData}
        onClose={() => setReassignData(null)}
        onConfirm={handleReassign}
        sourceLocation={reassignData?.location}
        locations={locations}
        loading={reassigning}
        ticketCount={reassignData?.ticketCount || 0}
        requesterCount={reassignData?.requesterCount || 0}
      />
    </div>
  );
}
