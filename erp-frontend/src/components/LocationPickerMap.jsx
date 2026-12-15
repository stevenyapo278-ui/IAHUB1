import { useEffect, useMemo } from 'react';
import L from 'leaflet';
import { MapContainer, TileLayer, Marker, useMap, useMapEvents } from 'react-leaflet';
import 'leaflet/dist/leaflet.css';
import { useTheme } from '../context/ThemeContext';

// Fond de carte commun aux vues Sorties / Lieux (tuiles CARTO, sans clé d'API).
const DEFAULT_CENTER = [5.348, -4.018]; // Abidjan
const TILES = {
  light: 'https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png',
  dark: 'https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png',
};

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
    <div className={`trip-map relative isolate z-0 ${height} rounded-xl overflow-hidden border border-outline-variant/50`}>
      <MapContainer
        center={position || DEFAULT_CENTER}
        zoom={position ? 14 : 11}
        scrollWheelZoom={false}
        className="h-full w-full"
      >
        <TileLayer
          key={theme === 'dark' ? 'dark' : 'light'}
          url={theme === 'dark' ? TILES.dark : TILES.light}
          subdomains={['a', 'b', 'c', 'd']}
          maxZoom={20}
          attribution='&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a> &copy; <a href="https://carto.com/attributions" target="_blank" rel="noreferrer">CARTO</a>'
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
