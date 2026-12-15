import { useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import { MapContainer, TileLayer, Marker, useMap, useMapEvents } from 'react-leaflet';
import 'leaflet/dist/leaflet.css';
import { useTheme } from '../context/ThemeContext';
import useMapTiles, { FALLBACK_MAP_TILES } from '../hooks/useMapTiles';
import MapFullscreenButton from './MapFullscreenButton';

// Fond de carte commun aux vues Sorties / Lieux (tuiles CARTO/OSM sans clé, ou
// fournisseur configuré dans Paramètres > Autres intégrations).
const DEFAULT_CENTER = [5.348, -4.018]; // Abidjan

function parseCoordinate(value, min, max) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(String(value).replace(',', '.'));
  if (!Number.isFinite(number) || number < min || number > max) return null;
  return number;
}

function ClickHandler({ onPick }) {
  useMapEvents({
    click(event) {
      onPick(event.latlng.lat, event.latlng.lng);
    },
  });
  return null;
}

function FollowPosition({ position }) {
  const map = useMap();
  const signature = position ? `${position[0].toFixed(6)},${position[1].toFixed(6)}` : '';

  useEffect(() => {
    if (!position) return;
    map.setView(position, Math.max(map.getZoom(), 14), { animate: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature, map]);

  useEffect(() => {
    const container = map.getContainer();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(() => map.invalidateSize({ animate: false }));
    observer.observe(container);
    return () => observer.disconnect();
  }, [map]);

  return null;
}

/**
 * Carte de saisie d'un point : clic ou glisser-déposer du repère met à jour la
 * latitude/longitude du lieu. Utilisée dans la fiche Lieu.
 */
export default function LocationPickerMap({ latitude, longitude, onChange, height = 'h-44' }) {
  const { theme } = useTheme();
  const tiles = useMapTiles();
  const [tileFailed, setTileFailed] = useState(false);
  const effectiveTiles = tileFailed ? FALLBACK_MAP_TILES : tiles;
  const mapWrapperRef = useRef(null);
  const tileUrl = theme === 'dark' ? (effectiveTiles.dark || effectiveTiles.light) : effectiveTiles.light;
  const position = useMemo(() => {
    const lat = parseCoordinate(latitude, -90, 90);
    const lng = parseCoordinate(longitude, -180, 180);
    return lat !== null && lng !== null ? [lat, lng] : null;
  }, [latitude, longitude]);

  const icon = useMemo(() => L.divIcon({
    className: 'trip-map-pin',
    html: '<span class="location-pick-pin"></span>',
    iconSize: [24, 24],
    iconAnchor: [12, 12],
  }), []);

  function handlePick(lat, lng) {
    onChange?.(lat, lng);
  }

  return (
    <div ref={mapWrapperRef} className={`trip-map relative isolate z-0 ${height} rounded-xl overflow-hidden border border-outline-variant/50`}>
      <MapFullscreenButton targetRef={mapWrapperRef} />
      <MapContainer
        center={position || DEFAULT_CENTER}
        zoom={position ? 14 : 11}
        scrollWheelZoom={false}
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
        <ClickHandler onPick={handlePick} />
        <FollowPosition position={position} />
        {position && (
          <Marker
            position={position}
            icon={icon}
            draggable
            eventHandlers={{
              dragend(event) {
                const latLng = event.target.getLatLng();
                handlePick(latLng.lat, latLng.lng);
              },
            }}
          />
        )}
      </MapContainer>
    </div>
  );
}
