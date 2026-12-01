/**
 * Applique la favicon de l'onglet navigateur.
 *
 * La favicon est configurable par le SUPERADMIN dans Paramètres > Apparence
 * (SystemSettings.faviconUrl). `null`/vide → retour à la favicon par défaut
 * déclarée dans index.html.
 */
const DEFAULT_FAVICON = '/vite.svg';

const MIME_BY_EXTENSION = {
  svg: 'image/svg+xml',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  ico: 'image/x-icon',
};

export default function applyFavicon(url) {
  if (typeof document === 'undefined') return;

  const href = typeof url === 'string' && url.trim() !== '' ? url.trim() : DEFAULT_FAVICON;

  let link = document.querySelector('link[rel="icon"]');
  if (!link) {
    link = document.createElement('link');
    link.rel = 'icon';
    document.head.appendChild(link);
  }

  // Le type MIME est déduit de l'extension : sans lui, certains navigateurs
  // ignorent l'icône (notamment pour le SVG et l'ICO).
  const ext = href.split('?')[0].split('.').pop().toLowerCase();
  const mime = MIME_BY_EXTENSION[ext];
  if (mime) link.type = mime;
  else link.removeAttribute('type');

  link.href = href;
}
