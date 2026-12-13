import { useEffect, useState } from 'react';
import { fetchReleaseState, getCachedReleaseState } from '../services/releases';

/**
 * Version courante de la plateforme, telle que publiée dans le journal des
 * nouveautés (erp-backend/src/data/releases.json).
 *
 * La requête est mutualisée avec la fenêtre « Quoi de neuf ? » : une seule
 * requête /api/releases/current par chargement d'application.
 */
export function useAppVersion() {
  const [version, setVersion] = useState(() => getCachedReleaseState()?.currentVersion || null);

  useEffect(() => {
    let cancelled = false;
    fetchReleaseState()
      .then((state) => {
        if (!cancelled) setVersion(state?.currentVersion || null);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);

  return version;
}
