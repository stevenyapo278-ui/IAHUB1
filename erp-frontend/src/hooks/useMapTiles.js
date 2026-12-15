import { useEffect, useState } from 'react';
import api from '../api/client';

/**
 * Fond de carte partagé par les vues Sorties et Lieux.
 * ─────────────────────────────────────────────────────────────────────────
 * La configuration vient de Paramètres > Autres intégrations (GET
 * /system-settings/map-tiles). Elle est mise en cache au niveau du module :
 * une seule requête pour toutes les cartes de la session, même si l'utilisateur
 * navigue entre les pages.
 *
 * Le repli local est identique aux tuiles CARTO/OpenStreetMap par défaut : si
 * l'API est momentanément indisponible, la carte s'affiche quand même.
 */
export const FALLBACK_MAP_TILES = {
  provider: 'carto',
  label: 'CARTO (OpenStreetMap)',
  light: 'https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png',
  dark: 'https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png',
  attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a> &copy; <a href="https://carto.com/attributions" target="_blank" rel="noreferrer">CARTO</a>',
  subdomains: ['a', 'b', 'c', 'd'],
  maxZoom: 20,
  keyMissing: false,
  issues: [],
};

let cachedTiles = null;
let pendingRequest = null;

function fetchMapTiles() {
  if (cachedTiles) return Promise.resolve(cachedTiles);
  if (pendingRequest) return pendingRequest;

  pendingRequest = api
    .get('/system-settings/map-tiles')
    .then(({ data }) => {
      cachedTiles = { ...FALLBACK_MAP_TILES, ...data };
      return cachedTiles;
    })
    .catch(() => FALLBACK_MAP_TILES)
    .finally(() => {
      pendingRequest = null;
    });

  return pendingRequest;
}

/** Vide le cache (après un changement de fournisseur dans les paramètres). */
export function invalidateMapTiles() {
  cachedTiles = null;
  pendingRequest = null;
}

export default function useMapTiles() {
  const [tiles, setTiles] = useState(cachedTiles || FALLBACK_MAP_TILES);

  useEffect(() => {
    let active = true;
    fetchMapTiles().then((resolved) => {
      if (active && resolved) setTiles(resolved);
    });
    return () => { active = false; };
  }, []);

  return tiles;
}
