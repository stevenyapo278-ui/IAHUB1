/**
 * Préchargement et déduplication des requêtes de la fiche ticket.
 *
 * Ouvrir un ticket depuis la liste déclenche deux opérations coûteuses :
 * le téléchargement du chunk `TicketDetail` et les requêtes détail
 * (`/tickets/:id`, événements, problèmes liés). En les lançant dès le clic
 * (pendant le court délai qui sépare le clic simple du double-clic), la fiche
 * s'affiche avec les données déjà prêtes.
 *
 * Les requêtes en vol sont partagées : si `TicketDetail` monte avant que le
 * préchargement soit terminé, il rejoint la même promesse au lieu d'émettre
 * un doublon.
 */

import api from '../api/client';
import { patchPageCache } from './pageCache';

export function ticketDetailCacheKey(user, id) {
  return `ticket-detail:${user?.id || 'anon'}:${user?.role || ''}:${id}`;
}

const inFlight = new Map();

function requestOnce(key, request) {
  if (inFlight.has(key)) return inFlight.get(key);
  const promise = request().finally(() => {
    if (inFlight.get(key) === promise) inFlight.delete(key);
  });
  inFlight.set(key, promise);
  return promise;
}

export function fetchTicketDetailTicket(id, user) {
  const cacheKey = ticketDetailCacheKey(user, id);
  return requestOnce(`${cacheKey}:ticket`, () =>
    api.get(`/tickets/${id}`).then(({ data }) => {
      patchPageCache(cacheKey, { ticket: data });
      return data;
    })
  );
}

export function fetchTicketDetailEvents(id, user) {
  const cacheKey = ticketDetailCacheKey(user, id);
  return requestOnce(`${cacheKey}:events`, () =>
    api.get(`/tickets/${id}/events`).then(({ data }) => {
      patchPageCache(cacheKey, { events: data });
      return data;
    })
  );
}

export function fetchTicketDetailProblems(id, user) {
  const cacheKey = ticketDetailCacheKey(user, id);
  return requestOnce(`${cacheKey}:problems`, () =>
    api.get(`/problems/by-ticket/${id}`).then(({ data }) => {
      patchPageCache(cacheKey, { linkedProblems: data });
      return data;
    })
  );
}

/**
 * Démarre en arrière-plan les trois requêtes de la fiche ticket.
 * Les erreurs sont ignorées : la fiche les retentera à son montage.
 */
export function prefetchTicketDetail(id, user) {
  if (!id || !user) return;
  fetchTicketDetailTicket(id, user).catch(() => {});
  fetchTicketDetailEvents(id, user).catch(() => {});
  fetchTicketDetailProblems(id, user).catch(() => {});
}
