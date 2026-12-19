const {
  isValidTimeZone,
  parseTimeOfDay,
  getZonedParts,
  zonedTimeToUtc,
} = require('./timeZone');

describe('timeZone — utilitaires de fuseau horaire', () => {
  it('valide les fuseaux IANA et rejette les valeurs invalides', () => {
    expect(isValidTimeZone('Africa/Abidjan')).toBe(true);
    expect(isValidTimeZone('Europe/Paris')).toBe(true);
    expect(isValidTimeZone('Fuseau/Inconnu')).toBe(false);
    expect(isValidTimeZone('')).toBe(false);
    expect(isValidTimeZone(null)).toBe(false);
  });

  it('parse une heure HH:mm', () => {
    expect(parseTimeOfDay('08:30')).toEqual({ hours: 8, minutes: 30 });
    expect(parseTimeOfDay('23:59')).toEqual({ hours: 23, minutes: 59 });
    expect(parseTimeOfDay('25:00')).toBeNull();
    expect(parseTimeOfDay('8:00')).toBeNull();
    expect(parseTimeOfDay('abc', { hours: 0, minutes: 0 })).toEqual({ hours: 0, minutes: 0 });
  });

  it('convertit une heure murale en instant UTC (Abidjan = UTC+0)', () => {
    const date = zonedTimeToUtc(2026, 12, 19, 9, 0, 'Africa/Abidjan');
    expect(date.toISOString()).toBe('2026-12-19T09:00:00.000Z');
  });

  it('convertit une heure murale en instant UTC avec décalage (Paris hiver/été)', () => {
    const winter = zonedTimeToUtc(2026, 1, 15, 9, 0, 'Europe/Paris');
    expect(winter.toISOString()).toBe('2026-01-15T08:00:00.000Z');
    const summer = zonedTimeToUtc(2026, 7, 15, 9, 0, 'Europe/Paris');
    expect(summer.toISOString()).toBe('2026-07-15T07:00:00.000Z');
  });

  it('extrait les composantes locales et le jour de la semaine', () => {
    const parts = getZonedParts(new Date('2026-12-19T09:30:15Z'), 'Africa/Abidjan');
    expect(parts).toMatchObject({
      year: 2026, month: 12, day: 19, hour: 9, minute: 30, second: 15, weekday: 6,
    });
  });
});
