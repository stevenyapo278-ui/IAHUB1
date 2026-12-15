const {
  hasCoordinates,
  haversineKm,
  optimizeOrder,
  computeItinerary,
} = require('./routeOptimizer');

function pathLength(points, order, start = null, roundTrip = false) {
  const sequence = start ? [start, ...order.map((index) => points[index])] : order.map((index) => points[index]);
  let total = 0;
  for (let i = 0; i < sequence.length - 1; i += 1) total += haversineKm(sequence[i], sequence[i + 1]);
  if (roundTrip && sequence.length > 1) total += haversineKm(sequence[sequence.length - 1], sequence[0]);
  return total;
}

describe('routeOptimizer', () => {
  it('valide les coordonnées GPS', () => {
    expect(hasCoordinates({ latitude: 5.36, longitude: -4.02 })).toBe(true);
    expect(hasCoordinates({ latitude: null, longitude: -4.02 })).toBe(false);
    expect(hasCoordinates({ latitude: 120, longitude: -4.02 })).toBe(false);
    expect(hasCoordinates(null)).toBe(false);
  });

  it('calcule une distance de Haversine cohérente', () => {
    const abidjan = { latitude: 5.3599, longitude: -4.0083 };
    const yopougon = { latitude: 5.3364, longitude: -4.0846 };
    const distance = haversineKm(abidjan, yopougon);
    expect(distance).toBeGreaterThan(8);
    expect(distance).toBeLessThan(10);
  });

  it('visite les arrêts proches d’abord quand le départ est imposé', () => {
    const start = { latitude: 5.36, longitude: -4.0 };
    const stops = [
      { latitude: 5.36, longitude: -3.99 }, // proche
      { latitude: 5.36, longitude: -3.9 }, // loin
      { latitude: 5.36, longitude: -3.95 }, // intermédiaire
    ];
    expect(optimizeOrder(stops, { start })).toEqual([0, 2, 1]);
  });

  it('renvoie chaque arrêt exactement une fois', () => {
    const stops = Array.from({ length: 7 }, (_, index) => ({
      latitude: 5.3 + index * 0.01,
      longitude: -4 + (index % 2) * 0.02,
    }));
    const order = optimizeOrder(stops);
    expect(order).toHaveLength(stops.length);
    expect([...order].sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4, 5, 6]);
  });

  it('améliore un ordre glouton sur un cas en zigzag', () => {
    // Cas où le plus proche voisin depuis l'arrêt 0 est nettement sous-optimal.
    const stops = [
      { latitude: 5.1471, longitude: -3.8318 },
      { latitude: 5.0346, longitude: -3.9268 },
      { latitude: 5.1330, longitude: -3.8481 },
      { latitude: 5.0236, longitude: -3.7363 },
      { latitude: 5.1768, longitude: -3.8768 },
      { latitude: 5.0853, longitude: -3.7656 },
    ];
    const greedy = [0, 2, 4, 1, 5, 3];
    const order = optimizeOrder(stops);
    expect(pathLength(stops, order)).toBeLessThan(pathLength(stops, greedy));
  });

  it('ajoute le retour au départ en tournée fermée', () => {
    const start = { latitude: 5.36, longitude: -4.0 };
    const stops = [
      { latitude: 5.37, longitude: -4.01 },
      { latitude: 5.35, longitude: -3.99 },
    ];
    const itinerary = computeItinerary(stops, { start, roundTrip: true, avgSpeedKmh: 30, serviceMinutes: 10 });
    expect(itinerary.legs).toHaveLength(3); // départ→1, 1→2, 2→départ
    expect(itinerary.legs[2].returnLeg).toBe(true);
    expect(itinerary.totalDistanceKm).toBeGreaterThan(0);
    expect(itinerary.totalDurationMin).toBe(itinerary.driveDurationMin + 20);
  });

  it('calcule les totaux d’une tournée ouverte', () => {
    const stops = [
      { latitude: 5.36, longitude: -4.0, title: 'A' },
      { latitude: 5.36, longitude: -3.99, title: 'B' },
      { latitude: 5.36, longitude: -3.98, title: 'C' },
    ];
    const itinerary = computeItinerary(stops, { avgSpeedKmh: 30, serviceMinutes: 15 });
    expect(itinerary.legs).toHaveLength(2);
    expect(itinerary.serviceDurationMin).toBe(45);
    expect(itinerary.totalDurationMin).toBe(itinerary.driveDurationMin + 45);
    expect(itinerary.legs[0].fromLabel).toBe('A');
    expect(itinerary.legs[0].toLabel).toBe('B');
  });
});
