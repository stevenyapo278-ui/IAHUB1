// Utilitaires de fuseau horaire sans dépendance externe.
// Utilisés par les tâches planifiées (et disponibles pour tout autre service
// ayant besoin de raisonner en heure locale murale).

function pad2(value) {
  return String(value).padStart(2, '0');
}

function isValidTimeZone(timeZone) {
  if (typeof timeZone !== 'string' || !timeZone.trim()) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
    return true;
  } catch {
    return false;
  }
}

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

function parseTimeOfDay(value, fallback = null) {
  const match = TIME_RE.exec(String(value || ''));
  if (!match) return fallback;
  return { hours: Number(match[1]), minutes: Number(match[2]) };
}

// Composantes « heure locale » d'un instant dans un fuseau donné.
function getZonedParts(date, timeZone) {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  const parts = {};
  for (const part of formatter.formatToParts(date)) {
    if (part.type !== 'literal') parts[part.type] = part.value;
  }
  const year = Number(parts.year);
  const month = Number(parts.month);
  const day = Number(parts.day);
  return {
    year,
    month,
    day,
    hour: Number(parts.hour) % 24,
    minute: Number(parts.minute),
    second: Number(parts.second),
    weekday: new Date(Date.UTC(year, month - 1, day)).getUTCDay(),
  };
}

// Décalage (ms) entre l'heure locale du fuseau et UTC à cet instant.
function timeZoneOffsetMs(date, timeZone) {
  const parts = getZonedParts(date, timeZone);
  const asUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
  return asUtc - (date.getTime() - date.getMilliseconds());
}

// Convertit une heure murale (dans le fuseau) en instant UTC.
// Les débordements de jour/mois sont gérés par Date.UTC.
function zonedTimeToUtc(year, month, day, hour, minute, timeZone) {
  const wall = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  let offset = timeZoneOffsetMs(new Date(wall), timeZone);
  let timestamp = wall - offset;
  const refined = timeZoneOffsetMs(new Date(timestamp), timeZone);
  if (refined !== offset) timestamp = wall - refined;
  return new Date(timestamp);
}

module.exports = {
  pad2,
  isValidTimeZone,
  parseTimeOfDay,
  getZonedParts,
  timeZoneOffsetMs,
  zonedTimeToUtc,
};
