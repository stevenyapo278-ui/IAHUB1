// Optimisation d'itinéraires de tournée — 100 % local, sans dépendance externe.
// Les distances sont calculées à vol d'oiseau (formule de Haversine) : suffisant
// pour ordonner des visites dans une même ville/zone, et utilisable hors ligne.
// L'ordre est construit par plus proche voisin puis amélioré par 2-opt ; quand
// aucun point de départ n'est imposé, chaque arrêt est essayé comme départ et on
// garde le meilleur trajet (n reste petit : quelques dizaines d'arrêts).

const EARTH_RADIUS_KM = 6371;
const DEFAULT_AVG_SPEED_KMH = 30;
const DEFAULT_SERVICE_MINUTES = 12;

function toRadians(degrees) {
  return (Number(degrees) * Math.PI) / 180;
}

function toFiniteNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

// Coordonnée exploitable ? (les lieux sans GPS sont ignorés par le planificateur)
function hasCoordinates(point) {
  if (!point) return false;
  const latitude = toFiniteNumber(point.latitude);
  const longitude = toFiniteNumber(point.longitude);
  return latitude !== null && latitude >= -90 && latitude <= 90
    && longitude !== null && longitude >= -180 && longitude <= 180;
}

// Distance orthodromique en kilomètres.
function haversineKm(a, b) {
  const lat1 = toRadians(a.latitude);
  const lat2 = toRadians(b.latitude);
  const dLat = lat2 - lat1;
  const dLng = toRadians(Number(b.longitude) - Number(a.longitude));
  const h = Math.sin(dLat / 2) ** 2
    + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

function buildDistanceMatrix(points) {
  const n = points.length;
  const matrix = Array.from({ length: n }, () => new Array(n).fill(0));
  for (let i = 0; i < n; i += 1) {
    for (let j = i + 1; j < n; j += 1) {
      const d = haversineKm(points[i], points[j]);
      matrix[i][j] = d;
      matrix[j][i] = d;
    }
  }
  return matrix;
}

function pathLength(matrix, order, roundTrip) {
  let total = 0;
  for (let i = 0; i < order.length - 1; i += 1) total += matrix[order[i]][order[i + 1]];
  if (roundTrip && order.length > 1) total += matrix[order[order.length - 1]][order[0]];
  return total;
}

function nearestNeighborOrder(matrix, startIndex) {
  const n = matrix.length;
  const visited = new Array(n).fill(false);
  const order = [startIndex];
  visited[startIndex] = true;
  let current = startIndex;

  for (let step = 1; step < n; step += 1) {
    let next = -1;
    let best = Infinity;
    for (let candidate = 0; candidate < n; candidate += 1) {
      if (visited[candidate]) continue;
      const distance = matrix[current][candidate];
      if (distance < best) {
        best = distance;
        next = candidate;
      }
    }
    if (next === -1) break;
    visited[next] = true;
    order.push(next);
    current = next;
  }
  return order;
}

// Amélioration 2-opt. Le premier sommet reste fixe (point de départ imposé) ;
// en tournée fermée, l'arête de retour vers le départ est prise en compte.
function twoOpt(matrix, order, roundTrip) {
  const n = order.length;
  if (n < 3) return order;

  let improved = true;
  let guard = 0;
  while (improved && guard < 200) {
    guard += 1;
    improved = false;
    for (let i = 1; i < n - 1; i += 1) {
      for (let j = i + 1; j < n; j += 1) {
        const a = order[i - 1];
        const b = order[i];
        const c = order[j];
        const d = roundTrip ? order[(j + 1) % n] : (j + 1 < n ? order[j + 1] : null);

        const before = matrix[a][b] + (d === null ? 0 : matrix[c][d]);
        const after = matrix[a][c] + (d === null ? 0 : matrix[b][d]);

        if (after + 1e-9 < before) {
          let lo = i;
          let hi = j;
          while (lo < hi) {
            const tmp = order[lo];
            order[lo] = order[hi];
            order[hi] = tmp;
            lo += 1;
            hi -= 1;
          }
          improved = true;
        }
      }
    }
  }
  return order;
}

/**
 * Ordonne les arrêts pour minimiser la distance parcourue.
 *
 * @param {Array<{latitude:number, longitude:number}>} points arrêts (sans le départ)
 * @param {object} options
 * @param {{latitude:number, longitude:number}|null} options.start point de départ imposé
 * @param {boolean} options.roundTrip retour au point de départ
 * @returns {number[]} indices des arrêts, dans l'ordre de visite
 */
function optimizeOrder(points, { start = null, roundTrip = false } = {}) {
  const stops = points.filter(hasCoordinates);
  if (stops.length === 0) return [];

  const useStart = hasCoordinates(start);
  const all = useStart ? [start, ...stops] : stops;
  const matrix = buildDistanceMatrix(all);
  const startOffset = useStart ? 1 : 0;

  // Sans départ imposé, chaque point peut être le premier : on garde le meilleur.
  const candidateStarts = useStart ? [0] : all.map((_, index) => index);
  let best = null;

  for (const candidateStart of candidateStarts) {
    let order = nearestNeighborOrder(matrix, candidateStart);
    order = twoOpt(matrix, order, roundTrip);
    const length = pathLength(matrix, order, roundTrip);
    if (!best || length < best.length) best = { order, length };
  }

  const finalOrder = best ? best.order : [];
  return finalOrder
    .filter((index) => index >= startOffset)
    .map((index) => (useStart ? index - 1 : index));
}

function driveMinutes(distanceKm, avgSpeedKmh) {
  return (distanceKm / avgSpeedKmh) * 60;
}

/**
 * Construit les tronçons et les totaux d'une tournée déjà ordonnée.
 * Les libellés sont fournis par l'appelant (nom d'arrêt ou « Départ »).
 *
 * @param {Array<object>} orderedStops arrêts ordonnés
 * @param {object} options
 * @param {object|null} options.start point de départ
 * @param {boolean} options.roundTrip
 * @param {number} options.avgSpeedKmh
 * @param {number} options.serviceMinutes temps passé sur chaque arrêt
 */
function computeItinerary(orderedStops, {
  start = null,
  roundTrip = false,
  avgSpeedKmh = DEFAULT_AVG_SPEED_KMH,
  serviceMinutes = DEFAULT_SERVICE_MINUTES,
} = {}) {
  const speed = Number(avgSpeedKmh) > 0 ? Number(avgSpeedKmh) : DEFAULT_AVG_SPEED_KMH;
  const perStop = Number(serviceMinutes) >= 0 ? Number(serviceMinutes) : DEFAULT_SERVICE_MINUTES;
  const sequence = hasCoordinates(start) ? [start, ...orderedStops] : [...orderedStops];

  const legs = [];
  for (let i = 0; i < sequence.length - 1; i += 1) {
    const from = sequence[i];
    const to = sequence[i + 1];
    const distanceKm = haversineKm(from, to);
    legs.push({
      fromLabel: from.label || from.title || 'Départ',
      toLabel: to.label || to.title || 'Arrêt',
      fromIndex: i === 0 && hasCoordinates(start) ? -1 : (hasCoordinates(start) ? i - 1 : i),
      toIndex: hasCoordinates(start) ? i : i + 1,
      distanceKm: Math.round(distanceKm * 100) / 100,
      durationMin: Math.round(driveMinutes(distanceKm, speed)),
    });
  }

  if (roundTrip && sequence.length > 1) {
    const from = sequence[sequence.length - 1];
    const to = sequence[0];
    const distanceKm = haversineKm(from, to);
    legs.push({
      fromLabel: from.label || from.title || 'Arrêt',
      toLabel: to.label || to.title || 'Départ',
      fromIndex: orderedStops.length - 1,
      toIndex: -1,
      returnLeg: true,
      distanceKm: Math.round(distanceKm * 100) / 100,
      durationMin: Math.round(driveMinutes(distanceKm, speed)),
    });
  }

  const totalDistanceKm = legs.reduce((sum, leg) => sum + leg.distanceKm, 0);
  const driveDurationMin = legs.reduce((sum, leg) => sum + leg.durationMin, 0);
  const serviceDurationMin = Math.round(orderedStops.length * perStop);

  return {
    legs,
    totalDistanceKm: Math.round(totalDistanceKm * 10) / 10,
    driveDurationMin,
    serviceDurationMin,
    totalDurationMin: driveDurationMin + serviceDurationMin,
    avgSpeedKmh: speed,
    serviceMinutes: perStop,
  };
}

module.exports = {
  EARTH_RADIUS_KM,
  DEFAULT_AVG_SPEED_KMH,
  DEFAULT_SERVICE_MINUTES,
  hasCoordinates,
  haversineKm,
  optimizeOrder,
  computeItinerary,
};
