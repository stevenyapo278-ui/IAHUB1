import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { motion, AnimatePresence } from 'framer-motion';
import L from 'leaflet';
import { MapContainer, TileLayer, Polyline, Marker, Popup, useMap } from 'react-leaflet';
import 'leaflet/dist/leaflet.css';
import {
  Route as RouteIcon, MapPin, Navigation, Clock, CalendarDays, Search, RefreshCw, Loader2,
  Sparkles, Play, CheckCircle2, XCircle, Trash2, ChevronRight, ChevronUp, ChevronDown,
  AlertTriangle, Timer, Gauge, User, X, ListOrdered, Save,
  CircleDot, Ban, RotateCw, ExternalLink,
} from 'lucide-react';
import api from '../api/client';
import { useAuth } from '../context/AuthContext';
import useMapTiles, { FALLBACK_MAP_TILES } from '../hooks/useMapTiles';
import { useTheme } from '../context/ThemeContext';
import { hasPermission } from '../utils/permissions';
import FormDrawer from '../components/FormDrawer';
import ConfirmDialog from '../components/ConfirmDialog';
import MapFullscreenButton from '../components/MapFullscreenButton';

// ── Libellés / couleurs ─────────────────────────────────────────────────────
const PRIORITY_META = {
  P1: { label: 'P1', cls: 'bg-red-500/10 text-red-600 dark:text-red-400 border-red-500/30' },
  P2: { label: 'P2', cls: 'bg-orange-500/10 text-orange-600 dark:text-orange-400 border-orange-500/30' },
  P3: { label: 'P3', cls: 'bg-sky-500/10 text-sky-600 dark:text-sky-400 border-sky-500/30' },
  P4: { label: 'P4', cls: 'bg-slate-500/10 text-slate-600 dark:text-slate-400 border-slate-500/30' },
};

const TICKET_STATUS_META = {
  NEW: { label: 'Nouveau', cls: 'bg-blue-500/10 text-blue-600 dark:text-blue-400 border-blue-500/30' },
  OPEN: { label: 'Ouvert', cls: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/30' },
  PLANNED: { label: 'Planifié', cls: 'bg-violet-500/10 text-violet-600 dark:text-violet-400 border-violet-500/30' },
  WAITING_FOR_USER: { label: 'Attente demandeur', cls: 'bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/30' },
  PENDING: { label: 'En attente', cls: 'bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/30' },
  SOLVED: { label: 'Résolu', cls: 'bg-teal-500/10 text-teal-600 dark:text-teal-400 border-teal-500/30' },
  CLOSED: { label: 'Clos', cls: 'bg-slate-500/10 text-slate-500 border-slate-500/30' },
};

const ROUTE_STATUS_META = {
  PLANNED: { label: 'Planifiée', dot: 'bg-sky-500', cls: 'bg-sky-500/10 text-sky-600 dark:text-sky-400 border-sky-500/30' },
  IN_PROGRESS: { label: 'En cours', dot: 'bg-amber-500', cls: 'bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/30' },
  DONE: { label: 'Terminée', dot: 'bg-emerald-500', cls: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/30' },
  CANCELLED: { label: 'Annulée', dot: 'bg-slate-400', cls: 'bg-slate-500/10 text-slate-500 border-slate-500/30' },
};

const STOP_STATUS_META = {
  PENDING: { label: 'À faire', cls: 'bg-surface-container text-on-surface-variant border-outline-variant' },
  DONE: { label: 'Fait', cls: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/30' },
  SKIPPED: { label: 'Ignoré', cls: 'bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/30' },
};

// ── Aides ───────────────────────────────────────────────────────────────────
const inputCls = 'px-3.5 py-2 rounded-xl border border-outline-variant/60 bg-surface text-sm text-on-surface placeholder:text-on-surface-variant/40 focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary transition-all';

function toNumber(value) {
  const n = Number(String(value ?? '').replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}

// Un ticket est planifiable quand son lieu porte des coordonnées GPS.
function hasGps(item) {
  if (!item) return false;
  const lat = toNumber(item.latitude ?? item.location?.latitude);
  const lng = toNumber(item.longitude ?? item.location?.longitude);
  return lat !== null && Math.abs(lat) <= 90 && lng !== null && Math.abs(lng) <= 180;
}

function ticketPoint(ticket) {
  return {
    latitude: toNumber(ticket.latitude ?? ticket.location?.latitude),
    longitude: toNumber(ticket.longitude ?? ticket.location?.longitude),
  };
}

function ticketLabel(ticket) {
  return ticket.label || ticket.location?.name || ticket.locationName || `Ticket #${ticket.id}`;
}

function formatKm(km) {
  const value = Number(km) || 0;
  return value < 10 ? `${value.toFixed(1).replace('.', ',')} km` : `${Math.round(value)} km`;
}

function formatDuration(minutes) {
  const total = Math.max(0, Math.round(Number(minutes) || 0));
  if (total < 60) return `${total} min`;
  const hours = Math.floor(total / 60);
  const rest = total % 60;
  return rest === 0 ? `${hours} h` : `${hours} h ${String(rest).padStart(2, '0')}`;
}

function formatDate(value, withTime = true) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleDateString('fr-FR', withTime
    ? { weekday: 'short', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }
    : { day: '2-digit', month: 'long', year: 'numeric' });
}

function toLocalInput(date) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function defaultSchedule() {
  const date = new Date();
  date.setDate(date.getDate() + 1);
  date.setHours(8, 0, 0, 0);
  return date;
}

function defaultTitle() {
  return `Tournée du ${new Date().toLocaleDateString('fr-FR', { day: '2-digit', month: 'long' })}`;
}

function formatClock(date) {
  if (!date || Number.isNaN(new Date(date).getTime())) return '—';
  return new Date(date).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
}

function formatEta(baseDate, minutes) {
  if (!baseDate) return null;
  const base = new Date(baseDate);
  if (Number.isNaN(base.getTime())) return null;
  return formatClock(new Date(base.getTime() + (Number(minutes) || 0) * 60000));
}

// Distance orthodromique — miroir de src/utils/routeOptimizer.js côté backend.
// Sert uniquement à l'affichage immédiat (réordonnancement, réglages) ; les
// totaux enregistrés sont toujours recalculés par le serveur.
function haversineKm(a, b) {
  const R = 6371;
  const toRad = (d) => (Number(d) * Math.PI) / 180;
  const lat1 = toRad(a.latitude);
  const lat2 = toRad(b.latitude);
  const dLat = lat2 - lat1;
  const dLng = toRad(Number(b.longitude) - Number(a.longitude));
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

function buildItinerary(order, { start, roundTrip, avgSpeedKmh, serviceMinutes }) {
  const speed = Number(avgSpeedKmh) > 0 ? Number(avgSpeedKmh) : 30;
  const perStop = Number(serviceMinutes) >= 0 ? Number(serviceMinutes) : 12;
  const sequence = start ? [start, ...order] : [...order];
  const legs = [];

  for (let i = 0; i < sequence.length - 1; i += 1) {
    const distanceKm = haversineKm(sequence[i], sequence[i + 1]);
    legs.push({
      fromLabel: ticketLabel(sequence[i]),
      toLabel: ticketLabel(sequence[i + 1]),
      distanceKm,
      durationMin: (distanceKm / speed) * 60,
    });
  }
  if (roundTrip && sequence.length > 1) {
    const distanceKm = haversineKm(sequence[sequence.length - 1], sequence[0]);
    legs.push({
      fromLabel: ticketLabel(sequence[sequence.length - 1]),
      toLabel: ticketLabel(sequence[0]),
      distanceKm,
      durationMin: (distanceKm / speed) * 60,
      returnLeg: true,
    });
  }

  let elapsed = 0;
  const arrivals = order.map((_, index) => {
    const incoming = start
      ? legs[index]
      : (index > 0 ? legs[index - 1] : null);
    const driveMin = incoming?.durationMin ?? 0;
    const distanceFromPreviousKm = incoming?.distanceKm ?? 0;
    elapsed += driveMin;
    const arrivalMin = elapsed;
    elapsed += perStop;
    return { arrivalMin, driveMin, distanceFromPreviousKm };
  });

  const distanceKm = legs.reduce((sum, leg) => sum + leg.distanceKm, 0);
  const driveMin = legs.reduce((sum, leg) => sum + leg.durationMin, 0);
  return {
    legs,
    arrivals,
    distanceKm,
    driveMin,
    serviceMin: order.length * perStop,
    totalMin: driveMin + order.length * perStop,
  };
}

// ── Carte d'itinéraire (Leaflet + fond cartographique configurable) ─────────
// Les tuiles viennent de Paramètres > Autres intégrations (CARTO/OSM sans clé,
// ou un fournisseur avec clé API). En cas de coupure réseau, les marqueurs et
// le tracé restent visibles sur le fond neutre.
const MAP_DEFAULT_CENTER = [5.348, -4.018]; // Abidjan

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function normalizeMapPoints(stops, start) {
  const points = [];
  if (start && hasGps(start)) {
    points.push({
      latitude: toNumber(start.latitude),
      longitude: toNumber(start.longitude),
      kind: 'start',
      position: 0,
      label: start.label || 'Départ',
    });
  }
  stops.forEach((stop, index) => {
    if (!hasGps(stop)) return;
    const locationFallback = stop.location?.name || stop.locationName || `Ticket #${stop.ticketId || stop.id}`;
    points.push({
      latitude: toNumber(stop.latitude ?? stop.location?.latitude),
      longitude: toNumber(stop.longitude ?? stop.location?.longitude),
      kind: 'stop',
      position: stop.position || index + 1,
      // Nom du magasin / lieu en priorité (lisible par le chauffeur), sinon le titre.
      label: stop.label || locationFallback,
      title: stop.title || stop.label || '',
      stopId: stop.id ?? null,
      ticketId: stop.ticketId || stop.id || null,
      priority: stop.priority || stop.ticket?.priority || null,
      status: stop.status || 'PENDING',
      address: stop.address || stop.ticket?.location?.address || stop.location?.address || null,
      requesterName: stop.requester?.fullName || stop.ticket?.requester?.fullName || null,
    });
  });
  return points;
}

// Pictogrammes HTML : évite les icônes PNG de Leaflet (chemins cassés par Vite)
// et garde des marqueurs lisibles dans les deux thèmes.
// Arrêt : pastille numérotée colorée (priorité ou état) + étiquette du nom du magasin.
function mapMarkerIcon(point, active = false) {
  if (point.kind === 'start') {
    return L.divIcon({
      className: 'trip-map-pin',
      html: '<span class="trip-map-pin-start">D</span>',
      iconSize: [28, 28],
      iconAnchor: [14, 14],
      popupAnchor: [0, -14],
    });
  }
  const stateClass = point.status === 'DONE' ? 'is-done' : point.status === 'SKIPPED' ? 'is-skipped' : `is-${String(point.priority || 'P4').toLowerCase()}`;
  const label = point.label || point.title || `Arrêt ${point.position}`;
  return L.divIcon({
    className: 'trip-map-marker',
    html: `<div class="trip-map-marker-inner ${active ? 'is-active' : ''} ${point.status === 'SKIPPED' ? 'is-skipped' : ''}">`
      + `<span class="trip-map-pin-dot ${stateClass}">${Number(point.position) || 0}</span>`
      + `<span class="trip-map-pin-label" title="${escapeHtml(label)}">${escapeHtml(label)}</span>`
      + '</div>',
    iconSize: null,
    iconAnchor: [0, 0],
    popupAnchor: [0, -14],
  });
}

// Flèches de sens le long du tracé réel (une tous les ~2,5 km, 10 au maximum).
function buildRouteArrows(positions) {
  if (!Array.isArray(positions) || positions.length < 2) return [];
  const segs = [];
  let total = 0;
  for (let i = 0; i < positions.length - 1; i += 1) {
    const [lat1, lng1] = positions[i];
    const [lat2, lng2] = positions[i + 1];
    if (![lat1, lng1, lat2, lng2].every(Number.isFinite)) continue;
    const kx = Math.cos((((lat1 + lat2) / 2) * Math.PI) / 180);
    const length = Math.hypot((lng2 - lng1) * kx, lat2 - lat1);
    if (length < 1e-9) continue;
    segs.push({ lat1, lng1, lat2, lng2, length, start: total, angle: Math.atan2((lng2 - lng1) * kx, lat2 - lat1) * (180 / Math.PI) });
    total += length;
  }
  if (total === 0) return [];
  const approxKm = total * 111;
  const count = Math.min(10, Math.max(1, Math.round(approxKm / 2.5)));
  const arrows = [];
  for (let index = 1; index <= count; index += 1) {
    const target = (total * index) / (count + 1);
    const seg = segs.find((item) => target >= item.start && target <= item.start + item.length) || segs[segs.length - 1];
    const t = Math.min(1, Math.max(0, (target - seg.start) / seg.length));
    arrows.push({
      lat: seg.lat1 + (seg.lat2 - seg.lat1) * t,
      lng: seg.lng1 + (seg.lng2 - seg.lng1) * t,
      angle: seg.angle,
    });
  }
  return arrows;
}

// Recentre automatiquement la vue sur l'itinéraire affiché, et centre sur
// l'arrêt survolé (liste ↔ carte).
function MapViewport({ points, roundTrip, focusPoint = null }) {
  const map = useMap();
  const signature = useMemo(
    () => `${points.map((point) => `${point.latitude.toFixed(6)},${point.longitude.toFixed(6)}`).join('|')}${roundTrip ? '|R' : ''}`,
    [points, roundTrip]
  );
  const focusSignature = focusPoint ? `${focusPoint.latitude.toFixed(6)},${focusPoint.longitude.toFixed(6)}` : '';

  useEffect(() => {
    if (points.length === 0) return;
    const latLngs = points.map((point) => [point.latitude, point.longitude]);
    if (latLngs.length === 1) {
      map.setView(latLngs[0], 14, { animate: false });
      return;
    }
    map.fitBounds(L.latLngBounds(latLngs), { padding: [34, 34], maxZoom: 15, animate: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature, map]);

  // Survol d'un arrêt : recentre doucement la carte sur son point.
  useEffect(() => {
    if (!focusPoint) return;
    map.panTo([focusPoint.latitude, focusPoint.longitude], { animate: true, duration: 0.35 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusSignature, map]);

  // Le tiroir (FormDrawer) s'ouvre avec une animation : Leaflet doit recalculer
  // sa taille une fois la largeur stabilisée, sinon la carte reste grise.
  useEffect(() => {
    const container = map.getContainer();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(() => map.invalidateSize({ animate: false }));
    observer.observe(container);
    return () => observer.disconnect();
  }, [map]);

  return null;
}

function RouteMap({
  stops = [], start = null, roundTrip = false, className = 'h-56', geometry = null,
  activeId = null, onHover = null, etaById = null,
}) {
  const { theme } = useTheme();
  const tiles = useMapTiles();
  const [tileFailed, setTileFailed] = useState(false);
  const effectiveTiles = tileFailed ? FALLBACK_MAP_TILES : tiles;
  const mapWrapperRef = useRef(null);
  const points = useMemo(() => normalizeMapPoints(stops, start), [stops, start]);
  const activePoint = useMemo(
    () => points.find((point) => point.kind === 'stop' && point.stopId != null && String(point.stopId) === String(activeId)) || null,
    [points, activeId]
  );

  if (points.length === 0) {
    return (
      <div className={`relative ${className} rounded-2xl border border-dashed border-outline-variant/60 bg-surface-container/40 flex flex-col items-center justify-center gap-2 text-center px-6`}>
        <div className="p-2.5 rounded-xl bg-primary/10 text-primary">
          <RouteIcon className="w-5 h-5" />
        </div>
        <p className="text-xs font-semibold text-on-surface">Votre itinéraire apparaîtra ici</p>
        <p className="text-[11px] text-on-surface-variant max-w-[240px]">
          Sélectionnez des tickets dont le lieu est géolocalisé : la plateforme calcule l'ordre de visite optimal.
        </p>
      </div>
    );
  }

  // Tracé routier réel si le serveur l'a fourni (la ligne suit les rues), sinon
  // ligne droite entre les points (estimation à vol d'oiseau).
  const hasRoadGeometry = Array.isArray(geometry) && geometry.length > 1;
  const polylinePositions = hasRoadGeometry
    ? geometry
    : points.map((point) => [point.latitude, point.longitude]);
  if (!hasRoadGeometry && roundTrip && polylinePositions.length > 1) polylinePositions.push(polylinePositions[0]);
  // Flèches de sens uniquement sur le tracé réel (plusieurs points par route).
  const arrows = hasRoadGeometry ? buildRouteArrows(polylinePositions) : [];
  const isDark = theme === 'dark';
  const tileUrl = isDark ? (effectiveTiles.dark || effectiveTiles.light) : effectiveTiles.light;

  return (
    <div ref={mapWrapperRef} className={`trip-map relative isolate z-0 ${className} rounded-2xl overflow-hidden border border-outline-variant/40`}>
      <MapFullscreenButton targetRef={mapWrapperRef} />
      <MapContainer
        center={MAP_DEFAULT_CENTER}
        zoom={12}
        scrollWheelZoom={false}
        doubleClickZoom
        className="h-full w-full"
      >
        <TileLayer
          key={`${tileUrl}-${tileFailed ? 'fallback' : 'primary'}`}
          url={tileUrl}
          subdomains={effectiveTiles.subdomains?.length ? effectiveTiles.subdomains : 'abc'}
          maxZoom={effectiveTiles.maxZoom}
          attribution={effectiveTiles.attribution}
          eventHandlers={{ tileerror: () => setTileFailed(true) }}
        />
        <MapViewport points={points} roundTrip={roundTrip} focusPoint={activePoint} />
        <Polyline
          positions={polylinePositions}
          pathOptions={{ color: '#10b981', weight: 4, opacity: 0.9, lineJoin: 'round', lineCap: 'round' }}
        />
        {arrows.map((arrow, index) => (
          <Marker
            key={`arrow-${index}`}
            position={[arrow.lat, arrow.lng]}
            interactive={false}
            icon={L.divIcon({
              className: 'trip-map-arrow',
              html: `<span style="transform: translate(-50%, -50%) rotate(${arrow.angle.toFixed(0)}deg)">▲</span>`,
              iconSize: null,
              iconAnchor: [0, 0],
            })}
          />
        ))}
        {points.map((point, index) => {
          const isActive = point.kind === 'stop' && point.stopId != null && String(point.stopId) === String(activeId);
          return (
            <Marker
              key={`${point.kind}-${point.position}-${index}`}
              position={[point.latitude, point.longitude]}
              icon={mapMarkerIcon(point, isActive)}
              eventHandlers={point.kind === 'stop' && onHover ? {
                mouseover: () => onHover(point.stopId),
                mouseout: () => onHover(null),
              } : undefined}
            >
              <Popup>
                <div className="text-xs space-y-0.5">
                  <p className="font-bold text-on-surface">
                    {point.kind === 'start' ? 'Départ' : `${point.position}. ${point.label || point.title}`}
                  </p>
                  {point.kind !== 'start' && point.title && point.title !== point.label && (
                    <p className="text-on-surface-variant">{point.title}</p>
                  )}
                  {point.address && <p className="text-on-surface-variant">{point.address}</p>}
                  {point.kind !== 'start' && (
                    <div className="flex items-center gap-1 flex-wrap text-[10px] pt-0.5">
                      {point.ticketId && <span className="text-on-surface-variant">Ticket #{point.ticketId}</span>}
                      {point.priority && (
                        <span className={`px-1.5 py-0.5 rounded border ${PRIORITY_META[point.priority]?.cls || ''}`}>{point.priority}</span>
                      )}
                      {point.status === 'DONE' && <span className="font-bold text-emerald-600 dark:text-emerald-400">Fait</span>}
                      {point.status === 'SKIPPED' && <span className="font-bold text-amber-600 dark:text-amber-400">Ignoré</span>}
                    </div>
                  )}
                  {point.requesterName && <p className="text-on-surface-variant">Demandeur : {point.requesterName}</p>}
                  {point.stopId != null && etaById?.get?.(point.stopId) && (
                    <p className="font-semibold text-sky-600 dark:text-sky-400">Arrivée estimée ~{etaById.get(point.stopId)}</p>
                  )}
                </div>
              </Popup>
            </Marker>
          );
        })}
      </MapContainer>

      <div className="absolute bottom-2.5 left-3 z-[500] flex flex-wrap items-center gap-2 max-w-[calc(100%-1.5rem)] rounded-lg bg-surface/90 backdrop-blur px-2 py-1 text-[10px] font-semibold text-on-surface-variant shadow-sm">
        <span className="flex items-center gap-1"><span className="w-2 h-2 rounded-sm bg-amber-500" /> Départ</span>
        <span className="flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-red-500" /> P1</span>
        <span className="flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-orange-500" /> P2</span>
        <span className="flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-sky-500" /> P3</span>
        <span className="flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-slate-500" /> P4</span>
        <span className="flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-emerald-500" /> Fait</span>
        {roundTrip && <span className="flex items-center gap-1"><RotateCw className="w-3 h-3" /> Aller-retour</span>}
      </div>
    </div>
  );
}

// ── Carte des lieux (nombre de tickets ouverts par lieu géolocalisé) ────────
function placesIcon(location, active = false) {
  const count = Number(location.ticketCount) || 0;
  const tone = count === 0 ? 'is-empty' : count <= 2 ? 'is-low' : count <= 5 ? 'is-mid' : 'is-high';
  const name = location.name || location.completename || 'Lieu';
  return L.divIcon({
    className: 'trip-map-marker trip-map-places-icon',
    html: `<div class="trip-map-marker-inner ${active ? 'is-active' : ''}">`
      + `<span class="trip-map-count ${tone} ${active ? 'is-active' : ''}">${count}</span>`
      + `<span class="trip-map-pin-label" title="${escapeHtml(name)}">${escapeHtml(name)}</span>`
      + '</div>',
    iconSize: null,
    iconAnchor: [0, 0],
    popupAnchor: [0, -14],
  });
}

// Recentre la carte sur un lieu choisi dans la liste et ouvre sa bulle : indispensable
// quand plusieurs lieux sont trop proches pour être cliqués séparément.
function PlacesFocus({ target, markersRef }) {
  const map = useMap();
  const lastTickRef = useRef(0);
  useEffect(() => {
    if (!target || target.tick === lastTickRef.current) return;
    lastTickRef.current = target.tick;
    map.setView([target.latitude, target.longitude], Math.max(map.getZoom(), 15), { animate: true });
    const marker = markersRef.current.get(target.id);
    if (marker) marker.openPopup();
  }, [target, map, markersRef]);
  return null;
}

function PlacesMap({ locations = [], ticketsByLocation = new Map(), onSelectTickets = null, className = 'h-[520px]' }) {
  const { theme } = useTheme();
  const tiles = useMapTiles();
  const [tileFailed, setTileFailed] = useState(false);
  const effectiveTiles = tileFailed ? FALLBACK_MAP_TILES : tiles;
  const [activeId, setActiveId] = useState(null);
  const [focusTarget, setFocusTarget] = useState(null);
  const focusTickRef = useRef(0);
  const markersRef = useRef(new Map());
  const mapWrapperRef = useRef(null);

  const points = useMemo(() => locations.filter(hasGps).map((location) => ({
    ...location,
    latitude: toNumber(location.latitude),
    longitude: toNumber(location.longitude),
  })), [locations]);

  function countFor(location) {
    const tickets = ticketsByLocation.get(location.id) || [];
    return Number(location.ticketCount ?? tickets.length) || 0;
  }

  function focusLocation(location) {
    focusTickRef.current += 1;
    setActiveId(location.id);
    setFocusTarget({
      id: location.id,
      latitude: location.latitude,
      longitude: location.longitude,
      tick: focusTickRef.current,
    });
  }

  if (points.length === 0) {
    return (
      <div className={`relative ${className} rounded-2xl border border-dashed border-outline-variant/60 bg-surface-container/40 flex flex-col items-center justify-center gap-2 text-center px-6`}>
        <div className="p-2.5 rounded-xl bg-primary/10 text-primary">
          <MapPin className="w-5 h-5" />
        </div>
        <p className="text-xs font-semibold text-on-surface">Aucun lieu géolocalisé</p>
        <p className="text-[11px] text-on-surface-variant max-w-[260px]">
          Renseignez les coordonnées GPS des lieux dans la page Lieux pour les voir sur la carte.
        </p>
      </div>
    );
  }

  const activePoint = points.find((location) => String(location.id) === String(activeId)) || null;
  const isDark = theme === 'dark';
  const tileUrl = isDark ? (effectiveTiles.dark || effectiveTiles.light) : effectiveTiles.light;

  return (
    <div className="space-y-2.5">
      <div ref={mapWrapperRef} className={`trip-map relative isolate z-0 ${className} rounded-2xl overflow-hidden border border-outline-variant/40`}>
        <MapFullscreenButton targetRef={mapWrapperRef} />
        <MapContainer center={MAP_DEFAULT_CENTER} zoom={11} scrollWheelZoom={false} doubleClickZoom className="h-full w-full">
          <TileLayer
            key={`${tileUrl}-${tileFailed ? 'fallback' : 'primary'}`}
            url={tileUrl}
            subdomains={effectiveTiles.subdomains?.length ? effectiveTiles.subdomains : 'abc'}
            maxZoom={effectiveTiles.maxZoom}
            attribution={effectiveTiles.attribution}
            eventHandlers={{ tileerror: () => setTileFailed(true) }}
          />
          <MapViewport points={points} focusPoint={activePoint} />
          <PlacesFocus target={focusTarget} markersRef={markersRef} />
          {points.map((location) => {
            const tickets = ticketsByLocation.get(location.id) || [];
            const count = countFor(location);
            const isActive = String(location.id) === String(activeId);
            return (
              <Marker
                key={location.id}
                ref={(marker) => {
                  if (marker) markersRef.current.set(location.id, marker);
                  else markersRef.current.delete(location.id);
                }}
                position={[location.latitude, location.longitude]}
                icon={placesIcon({ ...location, ticketCount: count }, isActive)}
                eventHandlers={{
                  mouseover: () => setActiveId(location.id),
                  mouseout: () => setActiveId(null),
                }}
              >
              <Popup>
                <div className="text-xs space-y-1 min-w-[170px]">
                  <p className="font-bold text-on-surface">{location.name}</p>
                  {(location.address || location.town) && (
                    <p className="text-on-surface-variant">{[location.address, location.town].filter(Boolean).join(' · ')}</p>
                  )}
                  <p className="font-semibold text-sky-600 dark:text-sky-400">
                    {count} ticket{count > 1 ? 's' : ''} ouvert{count > 1 ? 's' : ''} à planifier
                  </p>
                  {tickets.length > 0 && (
                    <ul className="text-[10px] text-on-surface-variant space-y-0.5 max-h-24 overflow-y-auto">
                      {tickets.slice(0, 6).map((ticket) => (
                        <li key={ticket.id} className="truncate">#{ticket.id} — {ticket.title}</li>
                      ))}
                      {tickets.length > 6 && <li>… et {tickets.length - 6} autre(s)</li>}
                    </ul>
                  )}
                  {count > 0 && onSelectTickets && (
                    <button
                      type="button"
                      onClick={() => onSelectTickets(location.id)}
                      className="mt-1 w-full px-2 py-1.5 rounded-lg bg-primary text-primary-foreground text-[10px] font-bold hover:opacity-90 cursor-pointer"
                    >
                      Planifier ces {count} ticket{count > 1 ? 's' : ''}
                    </button>
                  )}
                </div>
              </Popup>
            </Marker>
            );
          })}
        </MapContainer>

        <div className="absolute bottom-2.5 left-3 z-[500] flex flex-wrap items-center gap-2 max-w-[calc(100%-1.5rem)] rounded-lg bg-surface/90 backdrop-blur px-2 py-1 text-[10px] font-semibold text-on-surface-variant shadow-sm">
          <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-full bg-slate-400" /> 0</span>
          <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-full bg-sky-500" /> 1–2</span>
          <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-full bg-orange-500" /> 3–5</span>
          <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-full bg-red-500" /> 6+</span>
          <span className="text-on-surface-variant/80">tickets ouverts par lieu</span>
        </div>
      </div>

      {/* Liste des lieux : chaque nom est associé à son point. Un clic zoome sur le lieu
          et ouvre sa bulle, même quand plusieurs lieux sont superposés. */}
      <div className="rounded-2xl border border-outline-variant/40 bg-surface-container-lowest/60 px-3 py-2.5">
        <p className="text-[10px] font-semibold uppercase tracking-wide text-on-surface-variant mb-2">
          Lieux sur la carte — cliquez pour zoomer et ouvrir le lieu
        </p>
        <div className="flex flex-wrap gap-1.5 max-h-32 overflow-y-auto">
          {points.map((location) => {
            const count = countFor(location);
            const isActive = String(location.id) === String(activeId);
            const tone = count === 0 ? 'is-empty' : count <= 2 ? 'is-low' : count <= 5 ? 'is-mid' : 'is-high';
            return (
              <button
                key={location.id}
                type="button"
                onClick={() => focusLocation(location)}
                onMouseEnter={() => setActiveId(location.id)}
                onMouseLeave={() => setActiveId(null)}
                className={`inline-flex items-center gap-1.5 px-2 py-1 rounded-lg border text-[11px] font-semibold transition-colors cursor-pointer ${
                  isActive
                    ? 'border-emerald-500/60 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
                    : 'border-outline-variant/50 bg-surface text-on-surface hover:border-emerald-500/40'
                }`}
              >
                <span className={`trip-map-count ${tone} !min-w-[20px] !h-5 !text-[10px] !border-0 !shadow-none ${isActive ? 'is-active' : ''}`}>{count}</span>
                <span className="max-w-[180px] truncate">{location.name}</span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

// ── Petites briques UI ──────────────────────────────────────────────────────
function Metric({ icon: Icon, label, value, tone = 'text-on-surface' }) {
  return (
    <div className="flex items-center gap-2.5 rounded-xl border border-outline-variant/50 bg-surface-container/50 px-3 py-2">
      <div className="p-1.5 rounded-lg bg-surface-container-high text-on-surface-variant shrink-0">
        <Icon className="w-3.5 h-3.5" />
      </div>
      <div className="min-w-0">
        <p className={`text-sm font-bold leading-tight tabular-nums ${tone}`}>{value}</p>
        <p className="text-[10px] text-on-surface-variant truncate">{label}</p>
      </div>
    </div>
  );
}

function StatusBadge({ meta, children }) {
  return (
    <span className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10px] font-bold border ${meta.cls}`}>
      {meta.dot && <span className={`w-1.5 h-1.5 rounded-full ${meta.dot}`} />}
      {children}
    </span>
  );
}

// ── Page ────────────────────────────────────────────────────────────────────
export default function Trips() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const canPlan = ['SUPERADMIN', 'ADMIN', 'HOTLINE', 'TECHNICIAN'].includes(user?.role)
    || hasPermission(user, 'locations.manage');

  const [tab, setTab] = useState('planner');

  // Données
  const [pool, setPool] = useState({ tickets: [], locations: [], stats: {} });
  const [loading, setLoading] = useState(true);
  const [drivers, setDrivers] = useState([]);

  // Sélection / itinéraire
  const [search, setSearch] = useState('');
  const [gpsFilter, setGpsFilter] = useState('all');
  const [selectedIds, setSelectedIds] = useState([]);
  const [order, setOrder] = useState([]);
  const [optimizing, setOptimizing] = useState(false);
  const [startId, setStartId] = useState('');
  const [roundTrip, setRoundTrip] = useState(false);
  const [avgSpeed, setAvgSpeed] = useState(30);
  const [serviceMinutes, setServiceMinutes] = useState(12);
  // Heure de départ prévue : sert au calcul du trafic (fournisseur TomTom).
  const [departAt, setDepartAt] = useState(() => toLocalInput(defaultSchedule()));
  const [priorityFirst, setPriorityFirst] = useState(false);
  // Résultat serveur (itinéraire routier réel, trafic, tracé) pour l'ordre courant.
  const [plan, setPlan] = useState(null);
  // Arrêt survolé (liste ↔ carte) pour mettre en évidence le même arrêt des deux côtés.
  const [activeStopId, setActiveStopId] = useState(null);

  // Enregistrement
  const [saveOpen, setSaveOpen] = useState(false);
  const [saveForm, setSaveForm] = useState({ title: '', scheduledFor: '', driverId: '', notes: '' });
  const [saving, setSaving] = useState(false);

  // Historique
  const [routes, setRoutes] = useState([]);
  const [routesLoading, setRoutesLoading] = useState(false);
  const [routeStatusFilter, setRouteStatusFilter] = useState('');
  const [detailId, setDetailId] = useState(null);
  const [detail, setDetail] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailBusy, setDetailBusy] = useState(null);
  const [pendingDelete, setPendingDelete] = useState(null);

  const byId = useMemo(() => new Map(pool.tickets.map((ticket) => [ticket.id, ticket])), [pool.tickets]);

  const loadPool = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const { data } = await api.get('/routes/candidates');
      setPool({
        tickets: Array.isArray(data?.tickets) ? data.tickets : [],
        locations: Array.isArray(data?.locations) ? data.locations : [],
        stats: data?.stats || {},
      });
    } catch (err) {
      toast.error(err.response?.data?.error || 'Impossible de charger les tickets à planifier');
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  const loadRoutes = useCallback(async (status = '') => {
    setRoutesLoading(true);
    try {
      const { data } = await api.get('/routes', { params: status ? { status } : undefined });
      setRoutes(Array.isArray(data) ? data : []);
    } catch (err) {
      toast.error(err.response?.data?.error || 'Impossible de charger les sorties');
    } finally {
      setRoutesLoading(false);
    }
  }, []);

  useEffect(() => {
    loadPool();
    api.get('/routes/drivers')
      .then(({ data }) => setDrivers(Array.isArray(data) ? data : []))
      .catch(() => setDrivers([]));
  }, [loadPool]);

  useEffect(() => {
    if (tab === 'routes') loadRoutes(routeStatusFilter);
  }, [tab, routeStatusFilter, loadRoutes]);

  // La centrale (lieu marqué dans la page Lieux) devient le point de départ par
  // défaut dès qu'elle est géolocalisée ; l'utilisateur reste libre de changer
  // (une seule application au chargement pour ne pas écraser son choix).
  const centralAppliedRef = useRef(false);
  useEffect(() => {
    if (centralAppliedRef.current) return;
    const central = pool.locations.find((location) => location.isCentral && hasGps(location));
    if (central) {
      centralAppliedRef.current = true;
      setStartId(String(central.id));
    }
  }, [pool.locations]);

  // Point de départ éventuel (lieu géolocalisé)
  const startLocation = useMemo(
    () => pool.locations.find((location) => String(location.id) === String(startId)) || null,
    [pool.locations, startId]
  );
  const startPoint = useMemo(() => (startLocation ? {
    latitude: toNumber(startLocation.latitude),
    longitude: toNumber(startLocation.longitude),
    label: startLocation.name || 'Départ',
  } : null), [startLocation]);

  // Réinitialise l'ordre quand la sélection change.
  const selectionKey = selectedIds.join(',');
  useEffect(() => {
    const list = selectedIds.map((id) => byId.get(Number(id))).filter(Boolean);
    setOrder(list);
    setPlan(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectionKey]);

  // Heure de départ ISO (heure locale saisie → ISO) pour le trafic à l'heure prévue.
  const departAtIso = useMemo(() => {
    if (!departAt) return undefined;
    const date = new Date(departAt);
    return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
  }, [departAt]);

  // Planification automatique : dès que la sélection, le départ, l'aller-retour,
  // l'heure de départ, les priorités ou les réglages changent, le serveur ordonne
  // les arrêts et calcule l'itinéraire routier réel (trafic inclus si disponible).
  useEffect(() => {
    const tickets = selectedIds.map((id) => byId.get(Number(id))).filter(Boolean);
    if (tickets.length === 0) { setPlan(null); return undefined; }
    if (tickets.length !== selectedIds.length) return undefined;
    if (!tickets.every(hasGps)) return undefined;

    let cancelled = false;
    const timer = setTimeout(async () => {
      setOptimizing(true);
      try {
        const { data } = await api.post('/routes/optimize', {
          ticketIds: tickets.map((ticket) => ticket.id),
          start: startPoint,
          roundTrip,
          priorityFirst,
          departAt: departAtIso,
          avgSpeedKmh: avgSpeed,
          serviceMinutes,
        });
        if (cancelled || !Array.isArray(data?.stops)) return;
        const ordered = data.stops.map((stop) => byId.get(Number(stop.id))).filter(Boolean);
        setOrder(ordered);
        setPlan({
          orderKey: ordered.map((ticket) => ticket.id).join(','),
          stops: data.stops,
          totals: data.totals,
          geometry: data.geometry || null,
          routing: data.routing || null,
        });
      } catch (err) {
        if (!cancelled) toast.error(err.response?.data?.error || 'Optimisation impossible');
      } finally {
        if (!cancelled) setOptimizing(false);
      }
    }, 420);

    return () => { cancelled = true; clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectionKey, startId, roundTrip, departAtIso, priorityFirst, avgSpeed, serviceMinutes]);

  const orderKey = useMemo(() => order.map((ticket) => ticket.id).join(','), [order]);

  // Après un déplacement manuel, demande au serveur le trajet réel dans le nouvel
  // ordre (sans réordonner) : distances, durées, trafic et tracé suivent.
  const previewOrder = useCallback(async (nextOrder) => {
    if (nextOrder.length === 0 || !nextOrder.every(hasGps)) {
      setPlan(null);
      return;
    }
    try {
      const { data } = await api.post('/routes/preview', {
        ticketIds: nextOrder.map((ticket) => ticket.id),
        start: startPoint,
        roundTrip,
        departAt: departAtIso,
        avgSpeedKmh: avgSpeed,
        serviceMinutes,
      });
      if (Array.isArray(data?.stops)) {
        setPlan({
          orderKey: nextOrder.map((ticket) => ticket.id).join(','),
          stops: data.stops,
          totals: data.totals,
          geometry: data.geometry || null,
          routing: data.routing || null,
        });
      }
    } catch (err) {
      toast.error(err.response?.data?.error || 'Calcul de l’itinéraire impossible');
    }
  }, [startPoint, roundTrip, departAtIso, avgSpeed, serviceMinutes]);

  const localItinerary = useMemo(
    () => buildItinerary(order, { start: startPoint, roundTrip, avgSpeedKmh: avgSpeed, serviceMinutes }),
    [order, startPoint, roundTrip, avgSpeed, serviceMinutes]
  );

  const serverPlan = plan && plan.orderKey === orderKey ? plan : null;
  const plannerEtaById = useMemo(() => {
    const map = new Map();
    if (!serverPlan) return map;
    order.forEach((stop, index) => {
      const clock = formatEta(departAt, serverPlan.stops[index]?.arrivalMin ?? 0);
      if (clock) map.set(stop.id, clock);
    });
    return map;
  }, [order, serverPlan, departAt]);

  // Tickets ouverts regroupés par lieu (pour la carte des lieux).
  const ticketsByLocation = useMemo(() => {
    const map = new Map();
    for (const ticket of pool.tickets) {
      const locationId = ticket.location?.id ?? ticket.locationId;
      if (!Number.isInteger(locationId)) continue;
      const list = map.get(locationId) || [];
      list.push(ticket);
      map.set(locationId, list);
    }
    return map;
  }, [pool.tickets]);

  const placesStats = useMemo(() => ({
    total: pool.locations.length,
    withTickets: pool.locations.filter((location) => (Number(location.ticketCount) || 0) > 0).length,
    totalTickets: pool.locations.reduce((sum, location) => sum + (Number(location.ticketCount) || 0), 0),
  }), [pool.locations]);

  const itinerary = useMemo(() => {
    if (!serverPlan) {
      return {
        ...localItinerary,
        geometry: null,
        routing: {
          provider: 'haversine', label: 'Estimation à vol d’oiseau',
          trafficIncluded: false, trafficDelayMin: 0, fallback: true,
        },
      };
    }
    return {
      distanceKm: serverPlan.totals?.distanceKm ?? 0,
      driveMin: serverPlan.totals?.driveDurationMin ?? 0,
      serviceMin: serverPlan.totals?.serviceDurationMin ?? 0,
      totalMin: serverPlan.totals?.totalDurationMin ?? 0,
      arrivals: order.map((_, index) => ({
        arrivalMin: serverPlan.stops[index]?.arrivalMin ?? 0,
        driveMin: serverPlan.stops[index]?.driveMinutesFromPrevious ?? 0,
      })),
      geometry: serverPlan.geometry,
      routing: serverPlan.routing || {
        provider: 'haversine', label: 'Estimation à vol d’oiseau',
        trafficIncluded: false, trafficDelayMin: 0, fallback: true,
      },
    };
  }, [serverPlan, localItinerary, order]);

  const filteredTickets = useMemo(() => {
    const q = search.trim().toLowerCase();
    return pool.tickets.filter((ticket) => {
      if (gpsFilter === 'gps' && !hasGps(ticket)) return false;
      if (gpsFilter === 'nogps' && hasGps(ticket)) return false;
      if (!q) return true;
      return [ticket.title, ticket.locationName, ticket.location?.name, ticket.requester?.fullName]
        .some((field) => String(field || '').toLowerCase().includes(q));
    });
  }, [pool.tickets, search, gpsFilter]);

  const missingGps = useMemo(
    () => selectedIds
      .map((id) => byId.get(Number(id)))
      .filter((ticket) => ticket && !hasGps(ticket)),
    [selectedIds, byId]
  );

  function toggleTicket(ticket) {
    setSelectedIds((ids) => (
      ids.includes(ticket.id) ? ids.filter((id) => id !== ticket.id) : [...ids, ticket.id]
    ));
  }

  function moveStop(index, direction) {
    const target = index + direction;
    if (target < 0 || target >= order.length) return;
    const next = [...order];
    [next[index], next[target]] = [next[target], next[index]];
    setOrder(next);
    previewOrder(next);
  }

  function removeStop(ticketId) {
    setSelectedIds((ids) => ids.filter((id) => id !== ticketId));
  }

  // Depuis la carte des lieux : sélectionne tous les tickets géolocalisés du lieu
  // et bascule sur le planificateur pour préparer la tournée.
  function selectLocationTickets(locationId) {
    const tickets = pool.tickets.filter((ticket) => {
      const id = ticket.location?.id ?? ticket.locationId;
      return String(id) === String(locationId) && hasGps(ticket);
    });
    if (tickets.length === 0) {
      toast.info('Aucun ticket géolocalisé à planifier pour ce lieu');
      return;
    }
    setSelectedIds(tickets.map((ticket) => ticket.id));
    setTab('planner');
  }

  async function runOptimize() {
    if (order.length < 2) {
      toast.info('Sélectionnez au moins deux arrêts géolocalisés');
      return;
    }
    setOptimizing(true);
    try {
      const { data } = await api.post('/routes/optimize', {
        ticketIds: order.map((ticket) => ticket.id),
        start: startPoint,
        roundTrip,
        priorityFirst,
        departAt: departAtIso,
        avgSpeedKmh: avgSpeed,
        serviceMinutes,
      });
      if (Array.isArray(data?.stops)) {
        const ordered = data.stops.map((stop) => byId.get(Number(stop.id))).filter(Boolean);
        setOrder(ordered);
        setPlan({
          orderKey: ordered.map((ticket) => ticket.id).join(','),
          stops: data.stops,
          totals: data.totals,
          geometry: data.geometry || null,
          routing: data.routing || null,
        });
        toast.success(data.routing?.trafficIncluded ? 'Trajet optimisé (trafic inclus)' : 'Trajet optimisé');
      }
    } catch (err) {
      toast.error(err.response?.data?.error || 'Optimisation impossible');
    } finally {
      setOptimizing(false);
    }
  }

  function openSave() {
    if (order.length === 0) {
      toast.info('Ajoutez au moins un arrêt');
      return;
    }
    if (missingGps.length > 0) {
      toast.error('Certains lieux n’ont pas de coordonnées GPS');
      return;
    }
    // La date planifiée reprend l'heure de départ choisie dans le planificateur
    // (c'est elle qui sert au calcul du trafic côté serveur).
    const plannedDate = departAt ? new Date(departAt) : null;
    setSaveForm({
      title: defaultTitle(),
      scheduledFor: toLocalInput(plannedDate && !Number.isNaN(plannedDate.getTime()) ? plannedDate : defaultSchedule()),
      driverId: '',
      notes: '',
    });
    setSaveOpen(true);
  }

  async function handleSave() {
    if (!saveForm.title.trim()) {
      toast.error('Donnez un titre à la sortie');
      return;
    }
    if (!saveForm.scheduledFor) {
      toast.error('Choisissez une date');
      return;
    }
    setSaving(true);
    try {
      const { data } = await api.post('/routes', {
        title: saveForm.title.trim(),
        scheduledFor: new Date(saveForm.scheduledFor).toISOString(),
        driverId: saveForm.driverId ? Number(saveForm.driverId) : null,
        notes: saveForm.notes?.trim() || null,
        start: startPoint,
        roundTrip,
        avgSpeedKmh: avgSpeed,
        serviceMinutes,
        stops: order.map((ticket) => ({ ticketId: ticket.id })),
      });
      toast.success(`Sortie enregistrée — ${formatKm(data.totalDistanceKm)} · ${formatDuration(data.totalDurationMin)}`);
      setSaveOpen(false);
      setSelectedIds([]);
      setOrder([]);
      setPlan(null);
      setTab('routes');
      loadRoutes(routeStatusFilter);
    } catch (err) {
      toast.error(err.response?.data?.error || 'Enregistrement impossible');
    } finally {
      setSaving(false);
    }
  }

  const openDetail = useCallback(async (id) => {
    setDetailId(id);
    setDetail(null);
    setDetailLoading(true);
    try {
      const { data } = await api.get(`/routes/${id}`);
      setDetail(data);
    } catch (err) {
      toast.error(err.response?.data?.error || 'Sortie introuvable');
      setDetailId(null);
    } finally {
      setDetailLoading(false);
    }
  }, []);

  async function patchRoute(id, payload, successMessage) {
    setDetailBusy('route');
    try {
      const { data } = await api.patch(`/routes/${id}`, payload);
      if (detailId === id) setDetail((current) => (current ? { ...current, ...data } : data));
      setRoutes((list) => list.map((route) => (route.id === id ? { ...route, ...data } : route)));
      if (successMessage) toast.success(successMessage);
      if (payload.status === 'DONE' || payload.status === 'CANCELLED') loadRoutes(routeStatusFilter);
    } catch (err) {
      toast.error(err.response?.data?.error || 'Mise à jour impossible');
    } finally {
      setDetailBusy(null);
    }
  }

  async function toggleStopStatus(stop, nextStatus) {
    if (!detail) return;
    setDetailBusy(`stop-${stop.id}`);
    try {
      const { data } = await api.patch(`/routes/${detail.id}/stops/${stop.id}`, { status: nextStatus });
      setDetail((current) => current ? {
        ...current,
        stops: current.stops.map((item) => (item.id === stop.id ? { ...item, ...data } : item)),
      } : current);
      // Heures d'arrivée estimées des arrêts restants recalculées depuis ce changement.
      const routeId = detail.id;
      api.get(`/routes/${routeId}`).then(({ data: fresh }) => {
        setDetail((current) => (current && current.id === routeId ? fresh : current));
      }).catch(() => {});
    } catch (err) {
      toast.error(err.response?.data?.error || 'Mise à jour de l’arrêt impossible');
    } finally {
      setDetailBusy(null);
    }
  }

  async function handleDelete(id) {
    try {
      await api.delete(`/routes/${id}`);
      toast.success('Sortie supprimée');
      setPendingDelete(null);
      if (detailId === id) { setDetailId(null); setDetail(null); }
      loadRoutes(routeStatusFilter);
    } catch (err) {
      toast.error(err.response?.data?.error || 'Suppression impossible');
    }
  }

  const detailStart = detail && hasGps({ latitude: detail.startLatitude, longitude: detail.startLongitude })
    ? { latitude: detail.startLatitude, longitude: detail.startLongitude, label: detail.startLabel || 'Départ' }
    : null;

  // Arrêts restants géolocalisés, dans l'ordre, pour la navigation chauffeur.
  const detailPendingStops = useMemo(
    () => (detail?.stops || []).filter((stop) => stop.status === 'PENDING' && hasGps({ latitude: stop.latitude, longitude: stop.longitude })),
    [detail]
  );

  // Heure d'arrivée estimée par arrêt restant (recalculée par le serveur à chaque lecture).
  const detailEtaById = useMemo(() => {
    const map = new Map();
    const eta = detail?.eta;
    if (!eta?.reference || !Array.isArray(eta.stops)) return map;
    const base = new Date(eta.reference).getTime();
    if (Number.isNaN(base)) return map;
    for (const item of eta.stops) {
      map.set(item.id, new Date(base + (Number(item.arrivalMin) || 0) * 60000));
    }
    return map;
  }, [detail]);

  const detailEtaClockById = useMemo(() => {
    const map = new Map();
    for (const [id, date] of detailEtaById) map.set(id, formatClock(date));
    return map;
  }, [detailEtaById]);

  // Lien Google Maps multi-arrêts : dernier arrêt = destination, les autres = étapes.
  const googleMapsUrl = useMemo(() => {
    const stops = detailPendingStops;
    if (stops.length === 0) return null;
    const coords = (stop) => `${Number(stop.latitude)},${Number(stop.longitude)}`;
    const destination = coords(stops[stops.length - 1]);
    const waypoints = stops.slice(0, -1).map(coords).join('|');
    const params = new URLSearchParams({ api: '1', travelmode: 'driving', destination });
    if (waypoints) params.set('waypoints', waypoints);
    return `https://www.google.com/maps/dir/?${params.toString()}`;
  }, [detailPendingStops]);

  const wazeUrl = detailPendingStops.length > 0
    ? `https://waze.com/ul?ll=${Number(detailPendingStops[0].latitude)},${Number(detailPendingStops[0].longitude)}&navigate=yes`
    : null;

  async function reoptimizeRemaining() {
    if (!detail) return;
    setDetailBusy('reoptimize');
    try {
      await api.post(`/routes/${detail.id}/reoptimize`, { priorityFirst });
      const { data } = await api.get(`/routes/${detail.id}`);
      setDetail(data);
      toast.success('Suite de la tournée ré-optimisée');
    } catch (err) {
      toast.error(err.response?.data?.error || 'Ré-optimisation impossible');
    } finally {
      setDetailBusy(null);
    }
  }

  const routeStats = useMemo(() => {
    const byStatus = routes.reduce((acc, route) => {
      acc[route.status] = (acc[route.status] || 0) + 1;
      return acc;
    }, {});
    return {
      total: routes.length,
      planned: byStatus.PLANNED || 0,
      inProgress: byStatus.IN_PROGRESS || 0,
      done: byStatus.DONE || 0,
      distance: routes.reduce((sum, route) => sum + (Number(route.totalDistanceKm) || 0), 0),
    };
  }, [routes]);

  return (
    <div className="flex flex-col h-full w-full min-w-0">
      {/* ── HEADER ─────────────────────────────────────────────────────────── */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 sm:px-6 py-3 border-b border-border/20 bg-surface shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <div className="p-1.5 rounded-lg bg-emerald-500/10 text-emerald-500 shrink-0">
            <RouteIcon className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <h1 className="text-sm font-bold text-on-surface whitespace-nowrap">Sorties</h1>
            <p className="text-[11px] text-on-surface-variant truncate">Planifiez la tournée des chauffeurs à partir des lieux géolocalisés</p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <div className="flex items-center gap-1 p-1 rounded-xl bg-surface-container border border-outline-variant/40">
            {[
              { key: 'planner', label: 'Planificateur', icon: Sparkles },
              { key: 'places', label: 'Carte des lieux', icon: MapPin },
              { key: 'routes', label: 'Sorties planifiées', icon: ListOrdered },
            ].map((item) => (
              <button
                key={item.key}
                type="button"
                onClick={() => setTab(item.key)}
                className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[11px] font-bold transition-colors cursor-pointer ${
                  tab === item.key ? 'bg-primary text-primary-foreground shadow-sm' : 'text-on-surface-variant hover:text-on-surface'
                }`}
              >
                <item.icon className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">{item.label}</span>
              </button>
            ))}
          </div>
          <button onClick={() => { loadPool(true); if (tab === 'routes') loadRoutes(routeStatusFilter); }}
            title="Rafraîchir"
            className="p-2 rounded-xl border border-outline-variant/60 text-on-surface-variant hover:bg-surface-container-high cursor-pointer transition-colors">
            <RefreshCw className={`w-4 h-4 ${loading || routesLoading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      <AnimatePresence mode="wait">
        {tab === 'planner' ? (
          <motion.div
            key="planner"
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={{ duration: 0.18 }}
            className="flex-1 min-h-0 overflow-y-auto px-4 sm:px-6 py-4"
          >
            <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)] gap-4 items-start">
              {/* ── Colonne gauche : tickets à planifier ─────────────────── */}
              <section className="rounded-2xl border border-outline-variant/40 bg-surface-container-lowest overflow-hidden flex flex-col xl:sticky xl:top-0">
                <div className="px-4 pt-3.5 pb-3 border-b border-outline-variant/30">
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="flex items-center gap-1.5 text-xs font-bold text-on-surface uppercase tracking-wide">
                      <MapPin className="w-3.5 h-3.5 text-emerald-500" /> Tickets à planifier
                    </h2>
                    <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-surface-container text-on-surface-variant tabular-nums">
                      {pool.stats.withCoordinates ?? 0} géolocalisés / {pool.stats.total ?? 0}
                    </span>
                  </div>
                  <div className="relative mt-2.5">
                    <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-on-surface-variant/50" />
                    <input
                      value={search}
                      onChange={(event) => setSearch(event.target.value)}
                      placeholder="Rechercher un ticket, un lieu, un demandeur…"
                      className={`${inputCls} w-full pl-9 py-1.5 text-xs`}
                    />
                  </div>
                  <div className="flex items-center gap-1.5 mt-2">
                    {[
                      { key: 'all', label: 'Tous' },
                      { key: 'gps', label: 'Avec GPS' },
                      { key: 'nogps', label: 'Sans GPS' },
                    ].map((filter) => (
                      <button
                        key={filter.key}
                        type="button"
                        onClick={() => setGpsFilter(filter.key)}
                        className={`px-2.5 py-1 rounded-lg text-[10px] font-bold border transition-colors cursor-pointer ${
                          gpsFilter === filter.key
                            ? 'bg-primary text-primary-foreground border-primary'
                            : 'bg-surface-container text-on-surface-variant border-outline-variant/50 hover:border-primary/40'
                        }`}
                      >
                        {filter.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="max-h-[520px] overflow-y-auto p-2 space-y-1.5">
                  {loading ? (
                    <div className="flex items-center justify-center py-16 text-on-surface-variant">
                      <Loader2 className="w-5 h-5 animate-spin" />
                    </div>
                  ) : filteredTickets.length === 0 ? (
                    <div className="py-12 text-center px-4">
                      <MapPin className="w-6 h-6 mx-auto text-on-surface-variant/40 mb-2" />
                      <p className="text-xs font-semibold text-on-surface">Aucun ticket ouvert à planifier</p>
                      <p className="text-[11px] text-on-surface-variant mt-1">
                        {search || gpsFilter !== 'all' ? 'Modifiez la recherche ou les filtres.' : 'Les tickets traités n’apparaissent plus ici.'}
                      </p>
                    </div>
                  ) : filteredTickets.map((ticket) => {
                    const gps = hasGps(ticket);
                    const selected = selectedIds.includes(ticket.id);
                    const statusMeta = TICKET_STATUS_META[ticket.status] || { label: ticket.status, cls: STOP_STATUS_META.PENDING.cls };
                    const priorityMeta = PRIORITY_META[ticket.priority] || PRIORITY_META.P4;
                    return (
                      <button
                        key={ticket.id}
                        type="button"
                        disabled={!gps}
                        onClick={() => (gps ? toggleTicket(ticket) : null)}
                        title={gps ? 'Sélectionner pour la sortie' : 'Renseignez les coordonnées du lieu pour planifier ce ticket'}
                        className={`w-full text-left rounded-xl border p-2.5 transition-all ${
                          selected
                            ? 'border-emerald-500/50 bg-emerald-500/10 shadow-sm'
                            : gps
                              ? 'border-outline-variant/40 bg-surface hover:border-primary/40 hover:bg-surface-container/60 cursor-pointer'
                              : 'border-outline-variant/30 bg-surface-container/30 opacity-70 cursor-not-allowed'
                        }`}
                      >
                        <div className="flex items-start gap-2">
                          <span className={`mt-0.5 w-4 h-4 rounded-md border flex items-center justify-center shrink-0 ${
                            selected ? 'bg-emerald-500 border-emerald-500 text-white' : 'border-outline-variant bg-surface'
                          }`}>
                            {selected && <CheckCircle2 className="w-3 h-3" />}
                          </span>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span className="text-[10px] font-bold text-on-surface-variant tabular-nums">#{ticket.id}</span>
                              <span className={`text-[9px] font-bold px-1.5 py-0.5 rounded border ${priorityMeta.cls}`}>{priorityMeta.label}</span>
                              <span className={`text-[9px] font-bold px-1.5 py-0.5 rounded border ${statusMeta.cls}`}>{statusMeta.label}</span>
                              {!gps && (
                                <span className="text-[9px] font-bold px-1.5 py-0.5 rounded border bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/30">
                                  Lieu sans GPS
                                </span>
                              )}
                            </div>
                            <p className="text-xs font-semibold text-on-surface truncate mt-1">{ticket.title}</p>
                            <div className="flex items-center gap-2 mt-0.5 text-[10px] text-on-surface-variant">
                              <span className="flex items-center gap-1 min-w-0 truncate">
                                <MapPin className="w-3 h-3 shrink-0" />
                                <span className="truncate">{ticket.locationName || ticket.location?.name || 'Lieu non renseigné'}</span>
                              </span>
                              {ticket.requester?.fullName && (
                                <span className="hidden sm:flex items-center gap-1 shrink-0">
                                  <User className="w-3 h-3" />{ticket.requester.fullName}
                                </span>
                              )}
                            </div>
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>

                {!loading && (pool.stats.withoutCoordinates ?? 0) > 0 && (
                  <button
                    type="button"
                    onClick={() => navigate('/locations')}
                    className="flex items-center gap-2 px-4 py-2.5 border-t border-outline-variant/30 bg-amber-500/5 text-left hover:bg-amber-500/10 transition-colors cursor-pointer"
                  >
                    <AlertTriangle className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                    <span className="text-[10px] text-on-surface-variant flex-1">
                      {pool.stats.withoutCoordinates} ticket(s) sans coordonnées GPS ne peuvent pas être planifiés.
                    </span>
                    <span className="text-[10px] font-bold text-amber-600 dark:text-amber-400 flex items-center gap-0.5">
                      Géolocaliser <ChevronRight className="w-3 h-3" />
                    </span>
                  </button>
                )}
              </section>

              {/* ── Colonne droite : itinéraire ───────────────────────────── */}
              <section className="rounded-2xl border border-outline-variant/40 bg-surface-container-lowest overflow-hidden">
                <div className="flex items-center justify-between gap-2 px-4 pt-3.5 pb-2">
                  <h2 className="flex items-center gap-1.5 text-xs font-bold text-on-surface uppercase tracking-wide">
                    <Navigation className="w-3.5 h-3.5 text-sky-500" /> Itinéraire optimisé
                  </h2>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={runOptimize}
                      disabled={optimizing || order.length < 2}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-sky-500/40 bg-sky-500/10 text-sky-600 dark:text-sky-400 text-[10px] font-bold hover:bg-sky-500/20 disabled:opacity-40 disabled:pointer-events-none transition-colors cursor-pointer"
                    >
                      {optimizing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
                      Recalculer
                    </button>
                    <button
                      type="button"
                      onClick={openSave}
                      disabled={order.length === 0 || saving}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-primary text-primary-foreground text-[10px] font-bold hover:opacity-90 disabled:opacity-40 disabled:pointer-events-none transition-opacity cursor-pointer"
                    >
                      <Save className="w-3.5 h-3.5" />
                      Enregistrer
                    </button>
                  </div>
                </div>

                <div className="px-4 pb-3">
                  <RouteMap
                    stops={order}
                    start={startPoint}
                    roundTrip={roundTrip}
                    geometry={itinerary.geometry}
                    activeId={activeStopId}
                    onHover={setActiveStopId}
                    etaById={plannerEtaById}
                    className="h-56"
                  />

                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mt-3">
                    <Metric icon={RouteIcon} label="Distance" value={formatKm(itinerary.distanceKm)} tone="text-emerald-600 dark:text-emerald-400" />
                    <Metric icon={Timer} label="Conduite" value={formatDuration(itinerary.driveMin)} />
                    <Metric icon={Clock} label="Durée totale" value={formatDuration(itinerary.totalMin)} />
                    <Metric icon={MapPin} label="Arrêts" value={order.length} />
                  </div>

                  <div className="flex flex-wrap items-center gap-2 mt-2 text-[10px] font-semibold">
                    <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border ${
                      itinerary.routing?.fallback
                        ? 'bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/30'
                        : itinerary.routing?.trafficIncluded
                          ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/30'
                          : 'bg-sky-500/10 text-sky-600 dark:text-sky-400 border-sky-500/30'
                    }`}>
                      {itinerary.routing?.label || 'Itinéraire'}
                    </span>
                    {itinerary.routing?.trafficIncluded && (
                      <span className="text-on-surface-variant">
                        {itinerary.routing.trafficDelayMin > 0
                          ? `Trafic inclus · +${formatDuration(itinerary.routing.trafficDelayMin)}`
                          : 'Trafic inclus · pas de ralentissement'}
                      </span>
                    )}
                    {itinerary.routing?.fallback && order.length > 0 && (
                      <span className="text-on-surface-variant">Service d’itinéraire indisponible : distance à vol d’oiseau.</span>
                    )}
                  </div>

                  {/* Réglages du trajet */}
                  <div className="mt-3 rounded-xl border border-outline-variant/40 bg-surface-container/40 p-3">
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
                      <label className="field-label">
                        <span>Point de départ</span>
                        <select
                          value={startId}
                          onChange={(event) => setStartId(event.target.value)}
                          className={`${inputCls} py-1.5 text-xs cursor-pointer`}
                        >
                          <option value="">Depuis le 1ᵉʳ arrêt</option>
                          {pool.locations.map((location) => (
                            <option key={location.id} value={location.id}>
                              {location.name}{location.isCentral ? ' (centrale)' : ''}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="field-label">
                        <span>Heure de départ (trafic)</span>
                        <input
                          type="datetime-local"
                          value={departAt}
                          onChange={(event) => setDepartAt(event.target.value)}
                          className={`${inputCls} py-1.5 text-xs`}
                        />
                      </label>
                      <label className="field-label">
                        <span>Vitesse moyenne (secours)</span>
                        <div className="relative">
                          <input
                            type="number" min="5" max="90" step="5"
                            value={avgSpeed}
                            onChange={(event) => setAvgSpeed(Math.min(90, Math.max(5, Number(event.target.value) || 30)))}
                            className={`${inputCls} py-1.5 text-xs w-full pr-9`}
                          />
                          <span className="absolute right-3 top-1/2 -translate-y-1/2 text-[10px] text-on-surface-variant">km/h</span>
                        </div>
                      </label>
                      <label className="field-label">
                        <span>Temps par arrêt</span>
                        <div className="relative">
                          <input
                            type="number" min="0" max="240" step="5"
                            value={serviceMinutes}
                            onChange={(event) => setServiceMinutes(Math.min(240, Math.max(0, Number(event.target.value) || 0)))}
                            className={`${inputCls} py-1.5 text-xs w-full pr-9`}
                          />
                          <span className="absolute right-3 top-1/2 -translate-y-1/2 text-[10px] text-on-surface-variant">min</span>
                        </div>
                      </label>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2 mt-2.5">
                      <div className="flex flex-wrap items-center gap-4">
                        <label className="flex items-center gap-2 text-[11px] font-semibold text-on-surface-variant cursor-pointer select-none">
                          <input
                            type="checkbox"
                            checked={roundTrip}
                            onChange={(event) => setRoundTrip(event.target.checked)}
                            className="w-3.5 h-3.5 rounded accent-emerald-500 cursor-pointer"
                          />
                          Retour au point de départ
                        </label>
                        <label className="flex items-center gap-2 text-[11px] font-semibold text-on-surface-variant cursor-pointer select-none" title="P1 d’abord, puis P2, P3, P4">
                          <input
                            type="checkbox"
                            checked={priorityFirst}
                            onChange={(event) => setPriorityFirst(event.target.checked)}
                            className="w-3.5 h-3.5 rounded accent-emerald-500 cursor-pointer"
                          />
                          Prioriser P1 / P2
                        </label>
                      </div>
                      <span className="flex items-center gap-1 text-[10px] text-on-surface-variant">
                        {optimizing ? <><Loader2 className="w-3 h-3 animate-spin" /> Optimisation…</> : <><Sparkles className="w-3 h-3 text-emerald-500" /> Ordre optimal calculé</>}
                      </span>
                    </div>
                  </div>

                  {missingGps.length > 0 && (
                    <div className="mt-3 flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2">
                      <AlertTriangle className="w-3.5 h-3.5 text-amber-500 shrink-0 mt-0.5" />
                      <div className="text-[10px] text-on-surface-variant">
                        <p className="font-bold text-amber-600 dark:text-amber-400">Coordonnées manquantes</p>
                        <p>Retirez ces arrêts ou géolocalisez leur lieu : {missingGps.map((ticket) => `#${ticket.id}`).join(', ')}.</p>
                      </div>
                    </div>
                  )}

                  {/* Liste ordonnée */}
                  <div className="mt-3">
                    <div className="flex items-center justify-between gap-2 mb-1.5">
                      <h3 className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wide text-on-surface-variant">
                        <ListOrdered className="w-3.5 h-3.5" /> Feuille de route
                      </h3>
                      {order.length > 0 && (
                        <span className="text-[10px] text-on-surface-variant">
                          1 arrêt = {formatDuration(serviceMinutes)} sur place
                        </span>
                      )}
                    </div>

                    {order.length === 0 ? (
                      <div className="rounded-xl border border-dashed border-outline-variant/60 bg-surface-container/30 px-4 py-8 text-center">
                        <p className="text-xs font-semibold text-on-surface">Aucun arrêt sélectionné</p>
                        <p className="text-[10px] text-on-surface-variant mt-1">
                          Cochez des tickets à gauche : la plateforme les ordonne automatiquement.
                        </p>
                      </div>
                    ) : (
                      <ul className="space-y-1.5">
                        {order.map((stop, index) => {
                          const arrival = itinerary.arrivals[index];
                          const gps = hasGps(stop);
                          const etaClock = serverPlan ? formatEta(departAt, arrival?.arrivalMin) : null;
                          return (
                            <li
                              key={`${stop.id}-${index}`}
                              onMouseEnter={() => setActiveStopId(stop.id)}
                              onMouseLeave={() => setActiveStopId((current) => (current === stop.id ? null : current))}
                              className={`flex items-center gap-2 rounded-xl border px-2.5 py-2 transition-shadow ${
                                activeStopId === stop.id ? 'ring-2 ring-emerald-500/60 ' : ''
                              }{
                                gps ? 'border-outline-variant/40 bg-surface' : 'border-amber-500/40 bg-amber-500/5'
                              }`}
                            >
                              <span className="w-6 h-6 shrink-0 rounded-lg bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 text-[10px] font-bold flex items-center justify-center tabular-nums">
                                {index + 1}
                              </span>
                              <div className="min-w-0 flex-1">
                                <p className="text-xs font-semibold text-on-surface truncate">{stop.title || stop.label}</p>
                                <div className="flex items-center gap-2 text-[10px] text-on-surface-variant">
                                  <span className="flex items-center gap-0.5 truncate">
                                    <MapPin className="w-2.5 h-2.5 shrink-0" />
                                    <span className="truncate">{ticketLabel(stop)}</span>
                                  </span>
                                  {gps && (
                                    <>
                                      <span className="shrink-0">·</span>
                                      <span className="shrink-0 tabular-nums">{formatDuration(arrival?.driveMin ?? 0)} de trajet</span>
                                      <span className="shrink-0">·</span>
                                      <span className="shrink-0 tabular-nums text-emerald-600 dark:text-emerald-400 font-semibold">
                                        +{formatDuration(arrival?.arrivalMin ?? 0)}
                                      </span>
                                      {etaClock && (
                                        <>
                                          <span className="shrink-0">·</span>
                                          <span className="shrink-0 tabular-nums">arrivée ~{etaClock}</span>
                                        </>
                                      )}
                                    </>
                                  )}
                                </div>
                              </div>
                              <div className="flex items-center gap-0.5 shrink-0">
                                <button
                                  type="button"
                                  onClick={() => moveStop(index, -1)}
                                  disabled={index === 0}
                                  title="Monter"
                                  className="p-1 rounded text-on-surface-variant hover:text-primary hover:bg-primary/10 disabled:opacity-25 transition-colors cursor-pointer"
                                >
                                  <ChevronUp className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => moveStop(index, 1)}
                                  disabled={index === order.length - 1}
                                  title="Descendre"
                                  className="p-1 rounded text-on-surface-variant hover:text-primary hover:bg-primary/10 disabled:opacity-25 transition-colors cursor-pointer"
                                >
                                  <ChevronDown className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => removeStop(stop.id)}
                                  title="Retirer"
                                  className="p-1 rounded text-on-surface-variant hover:text-red-500 hover:bg-red-500/10 transition-colors cursor-pointer"
                                >
                                  <X className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </div>
                </div>
              </section>
            </div>
          </motion.div>
        ) : tab === 'places' ? (
          /* ── Carte des lieux : nombre de tickets ouverts par lieu ───── */
          <motion.div
            key="places"
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={{ duration: 0.18 }}
            className="flex-1 min-h-0 overflow-y-auto px-4 sm:px-6 py-4"
          >
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 mb-3">
              <Metric icon={MapPin} label="Lieux géolocalisés" value={placesStats.total} />
              <Metric icon={RouteIcon} label="Lieux avec tickets ouverts" value={placesStats.withTickets} tone="text-sky-600 dark:text-sky-400" />
              <Metric icon={ListOrdered} label="Tickets ouverts à planifier" value={placesStats.totalTickets} tone="text-emerald-600 dark:text-emerald-400" />
            </div>
            <p className="text-[11px] text-on-surface-variant mb-2">
              Chaque lieu affiche le nombre de tickets ouverts à planifier. Cliquez sur un lieu pour voir ses tickets et les envoyer dans le planificateur.
            </p>
            <PlacesMap
              locations={pool.locations}
              ticketsByLocation={ticketsByLocation}
              onSelectTickets={selectLocationTickets}
              className="h-[560px]"
            />
          </motion.div>
        ) : (
          /* ── Historique des sorties ─────────────────────────────────── */
          <motion.div
            key="routes"
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={{ duration: 0.18 }}
            className="flex-1 min-h-0 overflow-y-auto px-4 sm:px-6 py-4"
          >
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 mb-4">
              <Metric icon={CalendarDays} label="Planifiées" value={routeStats.planned} tone="text-sky-600 dark:text-sky-400" />
              <Metric icon={Play} label="En cours" value={routeStats.inProgress} tone="text-amber-600 dark:text-amber-400" />
              <Metric icon={CheckCircle2} label="Terminées" value={routeStats.done} tone="text-emerald-600 dark:text-emerald-400" />
              <Metric icon={RouteIcon} label="Distance cumulée" value={formatKm(routeStats.distance)} />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
              <div className="flex items-center gap-1.5">
                {[
                  { key: '', label: 'Toutes' },
                  { key: 'PLANNED', label: 'Planifiées' },
                  { key: 'IN_PROGRESS', label: 'En cours' },
                  { key: 'DONE', label: 'Terminées' },
                  { key: 'CANCELLED', label: 'Annulées' },
                ].map((filter) => (
                  <button
                    key={filter.key}
                    type="button"
                    onClick={() => setRouteStatusFilter(filter.key)}
                    className={`px-2.5 py-1 rounded-lg text-[10px] font-bold border transition-colors cursor-pointer ${
                      routeStatusFilter === filter.key
                        ? 'bg-primary text-primary-foreground border-primary'
                        : 'bg-surface-container text-on-surface-variant border-outline-variant/50 hover:border-primary/40'
                    }`}
                  >
                    {filter.label}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() => setTab('planner')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary text-primary-foreground text-[11px] font-bold hover:opacity-90 transition-opacity cursor-pointer"
              >
                <Sparkles className="w-3.5 h-3.5" />
                Nouvelle sortie
              </button>
            </div>

            {routesLoading ? (
              <div className="flex items-center justify-center py-20 text-on-surface-variant">
                <Loader2 className="w-5 h-5 animate-spin" />
              </div>
            ) : routes.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-outline-variant/60 bg-surface-container/30 px-6 py-16 text-center">
                <div className="w-11 h-11 mx-auto rounded-2xl bg-emerald-500/10 text-emerald-500 flex items-center justify-center mb-3">
                  <RouteIcon className="w-5 h-5" />
                </div>
                <p className="text-sm font-bold text-on-surface">Aucune sortie enregistrée</p>
                <p className="text-xs text-on-surface-variant mt-1 max-w-sm mx-auto">
                  Sélectionnez des tickets dans le planificateur, vérifiez l'itinéraire proposé puis enregistrez la tournée.
                </p>
                <button
                  type="button"
                  onClick={() => setTab('planner')}
                  className="mt-4 inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-primary text-primary-foreground text-xs font-bold hover:opacity-90 transition-opacity cursor-pointer"
                >
                  <Sparkles className="w-3.5 h-3.5" /> Planifier une sortie
                </button>
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
                {routes.map((route) => {
                  const meta = ROUTE_STATUS_META[route.status] || ROUTE_STATUS_META.PLANNED;
                  const total = route._count?.stops ?? route.stops?.length ?? 0;
                  const done = (route.stops || []).filter((stop) => stop.status === 'DONE').length;
                  const progress = total > 0 ? Math.round((done / total) * 100) : 0;
                  return (
                    <motion.button
                      key={route.id}
                      type="button"
                      onClick={() => openDetail(route.id)}
                      whileHover={{ y: -2 }}
                      className="text-left rounded-2xl border border-outline-variant/40 bg-surface-container-lowest p-3.5 hover:border-primary/40 hover:shadow-md transition-all cursor-pointer"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <StatusBadge meta={meta}>{meta.label}</StatusBadge>
                          <p className="text-sm font-bold text-on-surface truncate mt-1.5">{route.title}</p>
                          <p className="text-[10px] text-on-surface-variant flex items-center gap-1 mt-0.5">
                            <CalendarDays className="w-3 h-3" /> {formatDate(route.scheduledFor)}
                          </p>
                        </div>
                        <ChevronRight className="w-4 h-4 text-on-surface-variant/50 shrink-0 mt-1" />
                      </div>

                      <div className="grid grid-cols-3 gap-1.5 mt-3 text-center">
                        <div className="rounded-lg bg-surface-container/60 py-1">
                          <p className="text-xs font-bold text-on-surface tabular-nums">{total}</p>
                          <p className="text-[9px] text-on-surface-variant">arrêts</p>
                        </div>
                        <div className="rounded-lg bg-surface-container/60 py-1">
                          <p className="text-xs font-bold text-on-surface tabular-nums">{formatKm(route.totalDistanceKm)}</p>
                          <p className="text-[9px] text-on-surface-variant">distance</p>
                        </div>
                        <div className="rounded-lg bg-surface-container/60 py-1">
                          <p className="text-xs font-bold text-on-surface tabular-nums">{formatDuration(route.totalDurationMin)}</p>
                          <p className="text-[9px] text-on-surface-variant">durée</p>
                        </div>
                      </div>

                      <div className="mt-2.5">
                        <div className="flex items-center justify-between text-[9px] text-on-surface-variant mb-1">
                          <span className="truncate flex items-center gap-1">
                            <User className="w-2.5 h-2.5 shrink-0" /> {route.driverName || 'Chauffeur non assigné'}
                          </span>
                          <span className="tabular-nums shrink-0">{done}/{total}</span>
                        </div>
                        <div className="h-1.5 rounded-full bg-surface-container-high overflow-hidden">
                          <div className="h-full rounded-full bg-gradient-to-r from-emerald-500 to-sky-500 transition-all" style={{ width: `${progress}%` }} />
                        </div>
                      </div>
                    </motion.button>
                  );
                })}
              </div>
            )}
          </motion.div>
        )}
      </AnimatePresence>

      {/* ── Drawer d'enregistrement ──────────────────────────────────────── */}
      <FormDrawer
        open={saveOpen}
        onClose={() => setSaveOpen(false)}
        title="Enregistrer la sortie"
        subtitle={`${order.length} arrêt(s) · ${formatKm(itinerary.distanceKm)} · ${formatDuration(itinerary.totalMin)}`}
        icon={RouteIcon}
        iconColor="text-emerald-400"
        size="md"
        footer={
          <>
            <button type="button" onClick={() => setSaveOpen(false)} className="btn-secondary">Annuler</button>
            <button type="button" onClick={handleSave} disabled={saving} className="btn-primary">
              {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
              {saving ? 'Enregistrement…' : 'Enregistrer'}
            </button>
          </>
        }
      >
        <div className="space-y-3">
          <label className="field-label">
            <span>Titre de la sortie *</span>
            <input
              value={saveForm.title}
              onChange={(event) => setSaveForm({ ...saveForm, title: event.target.value })}
              placeholder="ex: Tournée maintenance — Cocody"
              className="input-katalyst"
            />
          </label>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="field-label">
              <span>Date et heure *</span>
              <input
                type="datetime-local"
                value={saveForm.scheduledFor}
                onChange={(event) => setSaveForm({ ...saveForm, scheduledFor: event.target.value })}
                className="input-katalyst"
              />
            </label>
            <label className="field-label">
              <span>Chauffeur / technicien</span>
              <select
                value={saveForm.driverId}
                onChange={(event) => setSaveForm({ ...saveForm, driverId: event.target.value })}
                className="input-katalyst cursor-pointer"
              >
                <option value="">Non assigné</option>
                {drivers.map((driver) => (
                  <option key={driver.id} value={driver.id}>{driver.fullName}</option>
                ))}
              </select>
            </label>
          </div>
          <label className="field-label">
            <span>Consignes (optionnel)</span>
            <textarea
              value={saveForm.notes}
              onChange={(event) => setSaveForm({ ...saveForm, notes: event.target.value })}
              rows={3}
              placeholder="Matériel à emporter, contact sur place, horaires d'ouverture…"
              className="input-katalyst resize-none"
            />
          </label>

          <div className="rounded-xl border border-outline-variant/40 bg-surface-container/40 p-3">
            <p className="text-[10px] font-bold uppercase tracking-wide text-on-surface-variant mb-2">Récapitulatif</p>
            <div className="space-y-1 text-[11px] text-on-surface-variant">
              <p className="flex items-center justify-between"><span>Arrêts</span><span className="font-bold text-on-surface">{order.length}</span></p>
              <p className="flex items-center justify-between"><span>Distance estimée</span><span className="font-bold text-on-surface">{formatKm(itinerary.distanceKm)}</span></p>
              <p className="flex items-center justify-between"><span>Conduite</span><span className="font-bold text-on-surface">{formatDuration(itinerary.driveMin)}</span></p>
              <p className="flex items-center justify-between"><span>Temps sur place</span><span className="font-bold text-on-surface">{formatDuration(itinerary.serviceMin)}</span></p>
              <p className="flex items-center justify-between pt-1 border-t border-outline-variant/30">
                <span>Durée totale</span><span className="font-bold text-emerald-600 dark:text-emerald-400">{formatDuration(itinerary.totalMin)}</span>
              </p>
            </div>
          </div>
        </div>
      </FormDrawer>

      {/* ── Drawer détail d'une sortie ───────────────────────────────────── */}
      <FormDrawer
        open={!!detailId}
        onClose={() => { setDetailId(null); setDetail(null); }}
        title={detail?.title || 'Sortie'}
        subtitle={detail ? `${formatDate(detail.scheduledFor)} · ${detail.driverName || 'Chauffeur non assigné'}` : null}
        icon={RouteIcon}
        iconColor="text-sky-400"
        size="lg"
        footer={detail ? (
          <div className="flex items-center justify-between w-full gap-2">
            <button
              type="button"
              onClick={() => setPendingDelete(detail.id)}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-red-500/40 text-red-500 text-xs font-bold hover:bg-red-500/10 transition-colors cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" /> Supprimer
            </button>
            <div className="flex items-center gap-2">
              {detail.status === 'PLANNED' && (
                <>
                  <button
                    type="button"
                    disabled={detailBusy === 'route'}
                    onClick={() => patchRoute(detail.id, { status: 'CANCELLED' }, 'Sortie annulée')}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-outline-variant text-on-surface-variant text-xs font-bold hover:bg-surface-container transition-colors cursor-pointer disabled:opacity-40"
                  >
                    <Ban className="w-3.5 h-3.5" /> Annuler
                  </button>
                  <button
                    type="button"
                    disabled={detailBusy === 'route'}
                    onClick={() => patchRoute(detail.id, { status: 'IN_PROGRESS' }, 'Sortie démarrée')}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-primary text-primary-foreground text-xs font-bold hover:opacity-90 transition-opacity cursor-pointer disabled:opacity-40"
                  >
                    <Play className="w-3.5 h-3.5" /> Démarrer
                  </button>
                </>
              )}
              {detail.status === 'IN_PROGRESS' && (
                <button
                  type="button"
                  disabled={detailBusy === 'route'}
                  onClick={() => patchRoute(detail.id, { status: 'DONE' }, 'Sortie terminée')}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-emerald-600 text-white text-xs font-bold hover:opacity-90 transition-opacity cursor-pointer disabled:opacity-40"
                >
                  <CheckCircle2 className="w-3.5 h-3.5" /> Terminer
                </button>
              )}
            </div>
          </div>
        ) : null}
      >
        {detailLoading || !detail ? (
          <div className="flex items-center justify-center py-20 text-on-surface-variant">
            <Loader2 className="w-5 h-5 animate-spin" />
          </div>
        ) : (
          <div className="space-y-4">
            <div className="flex items-center gap-2 flex-wrap">
              <StatusBadge meta={ROUTE_STATUS_META[detail.status] || ROUTE_STATUS_META.PLANNED}>
                {(ROUTE_STATUS_META[detail.status] || ROUTE_STATUS_META.PLANNED).label}
              </StatusBadge>
              <span className="text-[10px] text-on-surface-variant flex items-center gap-1">
                <CalendarDays className="w-3 h-3" /> {formatDate(detail.scheduledFor)}
              </span>
              <span className="text-[10px] text-on-surface-variant flex items-center gap-1">
                <Gauge className="w-3 h-3" /> {formatKm(detail.totalDistanceKm)}
              </span>
              <span className="text-[10px] text-on-surface-variant flex items-center gap-1">
                <Clock className="w-3 h-3" /> {formatDuration(detail.totalDurationMin)}
              </span>
              {detail.routingProvider && detail.routingProvider !== 'haversine' && (
                <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${
                  detail.trafficDelayMin > 0
                    ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/30'
                    : 'bg-sky-500/10 text-sky-600 dark:text-sky-400 border-sky-500/30'
                }`}>
                  {detail.trafficDelayMin > 0
                    ? `Trafic inclus · +${formatDuration(detail.trafficDelayMin)}`
                    : 'Itinéraire routier'}
                </span>
              )}
            </div>

            <RouteMap
              stops={detail.stops}
              start={detailStart}
              roundTrip={detail.roundTrip}
              geometry={detail.geometry}
              activeId={activeStopId}
              onHover={setActiveStopId}
              etaById={detailEtaClockById}
              className="h-52"
            />

            {detailPendingStops.length > 0 && (
              <div className="flex flex-wrap items-center gap-2">
                {googleMapsUrl && (
                  <a
                    href={googleMapsUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-sky-500/40 bg-sky-500/10 text-sky-600 dark:text-sky-400 text-[11px] font-bold hover:bg-sky-500/20 transition-colors"
                  >
                    <ExternalLink className="w-3.5 h-3.5" /> Google Maps ({detailPendingStops.length} arrêt{detailPendingStops.length > 1 ? 's' : ''})
                  </a>
                )}
                {wazeUrl && (
                  <a
                    href={wazeUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-outline-variant/60 text-on-surface text-[11px] font-bold hover:bg-surface-container transition-colors"
                  >
                    <ExternalLink className="w-3.5 h-3.5" /> Waze — prochain arrêt
                  </a>
                )}
                {canPlan && ['PLANNED', 'IN_PROGRESS'].includes(detail.status) && detailPendingStops.length >= 2 && (
                  <button
                    type="button"
                    disabled={detailBusy === 'reoptimize'}
                    onClick={reoptimizeRemaining}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-emerald-500/40 text-emerald-600 dark:text-emerald-400 text-[11px] font-bold hover:bg-emerald-500/10 transition-colors cursor-pointer disabled:opacity-40"
                  >
                    {detailBusy === 'reoptimize' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
                    Ré-optimiser la suite
                  </button>
                )}
              </div>
            )}

            {detail.notes && (
              <div className="rounded-xl border border-outline-variant/40 bg-surface-container/40 px-3 py-2">
                <p className="text-[10px] font-bold uppercase tracking-wide text-on-surface-variant mb-0.5">Consignes</p>
                <p className="text-xs text-on-surface whitespace-pre-wrap">{detail.notes}</p>
              </div>
            )}

            <div>
              <div className="flex items-center justify-between mb-1.5">
                <h3 className="text-[10px] font-bold uppercase tracking-wide text-on-surface-variant flex items-center gap-1.5">
                  <ListOrdered className="w-3.5 h-3.5" /> Feuille de route
                </h3>
                <span className="text-[10px] text-on-surface-variant">
                  {detail.stops.filter((stop) => stop.status === 'DONE').length}/{detail.stops.length} effectués
                </span>
              </div>
              <ul className="space-y-1.5">
                {detail.stops.map((stop) => {
                  const stopMeta = STOP_STATUS_META[stop.status] || STOP_STATUS_META.PENDING;
                  return (
                    <li
                      key={stop.id}
                      onMouseEnter={() => setActiveStopId(stop.id)}
                      onMouseLeave={() => setActiveStopId((current) => (current === stop.id ? null : current))}
                      className={`rounded-xl border bg-surface px-2.5 py-2 transition-shadow ${
                        activeStopId === stop.id ? 'border-emerald-500/60 ring-2 ring-emerald-500/50' : 'border-outline-variant/40'
                      }`}
                    >
                      <div className="flex items-start gap-2">
                        <span className="w-6 h-6 shrink-0 rounded-lg bg-sky-500/15 text-sky-600 dark:text-sky-400 text-[10px] font-bold flex items-center justify-center tabular-nums">
                          {stop.position}
                        </span>
                        <div className="min-w-0 flex-1">
                          <p className="text-xs font-semibold text-on-surface truncate">{stop.title}</p>
                          <p className="text-[10px] text-on-surface-variant truncate flex items-center gap-1">
                            <MapPin className="w-2.5 h-2.5 shrink-0" /> {stop.locationName || stop.address || 'Lieu non renseigné'}
                          </p>
                          {stop.status === 'PENDING' && detailEtaById.get(stop.id) && (
                            <p className="text-[10px] font-semibold text-sky-600 dark:text-sky-400 mt-0.5 tabular-nums">
                              Arrivée estimée ~{formatClock(detailEtaById.get(stop.id))}
                              {detail.eta?.routing?.trafficIncluded ? ' (trafic inclus)' : ''}
                            </p>
                          )}
                        </div>
                        <StatusBadge meta={stopMeta}>{stopMeta.label}</StatusBadge>
                      </div>
                      {canPlan && detail.status !== 'DONE' && detail.status !== 'CANCELLED' && (
                        <div className="flex items-center justify-end gap-1.5 mt-1.5">
                          {stop.status !== 'DONE' && (
                            <button
                              type="button"
                              disabled={detailBusy === `stop-${stop.id}`}
                              onClick={() => toggleStopStatus(stop, 'DONE')}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[10px] font-bold border border-emerald-500/40 text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/10 transition-colors cursor-pointer disabled:opacity-40"
                            >
                              <CheckCircle2 className="w-3 h-3" /> Fait
                            </button>
                          )}
                          {stop.status !== 'SKIPPED' && (
                            <button
                              type="button"
                              disabled={detailBusy === `stop-${stop.id}`}
                              onClick={() => toggleStopStatus(stop, 'SKIPPED')}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[10px] font-bold border border-outline-variant text-on-surface-variant hover:bg-surface-container transition-colors cursor-pointer disabled:opacity-40"
                            >
                              <XCircle className="w-3 h-3" /> Ignorer
                            </button>
                          )}
                          {stop.status !== 'PENDING' && (
                            <button
                              type="button"
                              disabled={detailBusy === `stop-${stop.id}`}
                              onClick={() => toggleStopStatus(stop, 'PENDING')}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[10px] font-bold border border-outline-variant text-on-surface-variant hover:bg-surface-container transition-colors cursor-pointer disabled:opacity-40"
                            >
                              <CircleDot className="w-3 h-3" /> Réinitialiser
                            </button>
                          )}
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          </div>
        )}
      </FormDrawer>

      <ConfirmDialog
        open={!!pendingDelete}
        title="Supprimer la sortie"
        message="Cette sortie et sa feuille de route seront définitivement supprimées. Les tickets ne sont pas modifiés."
        confirmLabel="Supprimer" danger
        onConfirm={() => handleDelete(pendingDelete)}
        onCancel={() => setPendingDelete(null)}
      />
    </div>
  );
}
