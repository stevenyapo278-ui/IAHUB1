const { htmlToText } = require('../utils/htmlToText');

// ── Reconstitution du fil cité dans un e-mail ────────────────────────────────
// Les clients mail (Outlook, Gmail) conservent les échanges précédents sous forme
// de citations dans le corps du message (« > … », « Le … a écrit : », bloc
// « De : … Envoyé : … »). Jusqu'ici l'IA ne recevait que le texte brut concaténé :
// elle ne pouvait pas distinguer la réponse actuelle du message cité ni savoir
// qui avait dit quoi. Ce module découpe ces citations en tours de parole
// (auteur, date, contenu), les déduplique de l'historique déjà connu du ticket
// et les formate pour les prompts d'analyse.

const MAX_TURNS = 6;
const MAX_TURN_BODY = 400;
const MIN_COMPARE_LENGTH = 20;

const HEADER_KEY_RE = /^(De|From|Envoy[ée]|Sent|Date|[ÀA]|To|Cc|Objet|Subject)\s*:\s*(.*)$/i;
const ATTRIBUTION_RE = /^(?:Le|On)\b[\s\S]{0,300}?(?:a [ée]crit|wrote)\s*:?\s*$/i;
const QUOTE_RE = /^(>+)\s?(.*)$/;
const SEPARATOR_RES = [
  /^-{2,}\s*(?:Original Message|Message d'origine)\s*-{2,}$/i,
  /^--\s*$/,
  /^_{10,}$/,
  /^={10,}$/,
];

function normalizeLines(text) {
  return String(text || '').replace(/\r\n?/g, '\n').split('\n');
}

// Un vrai bloc d'en-têtes Outlook commence par « De : / From : » et contient,
// dans les lignes suivantes, au moins un champ de date ou d'objet. Cette double
// condition évite de prendre une phrase du type « De : mon côté… » pour un en-tête.
function isHeaderBlockStart(lines, i) {
  const first = HEADER_KEY_RE.exec((lines[i] || '').trim());
  if (!first || !/^(de|from)$/i.test(first[1])) return false;

  for (let j = i + 1, checked = 0; j < lines.length && checked < 8; j++, checked++) {
    const line = (lines[j] || '').trim();
    if (!line) continue;
    const match = HEADER_KEY_RE.exec(line);
    if (!match) break;
    if (/^(envoy[ée]|sent|date|objet|subject)$/i.test(match[1])) return true;
  }
  return false;
}

function parseHeaderFields(lines, i) {
  const fields = {};
  let j = i;
  while (j < lines.length && j < i + 10) {
    const line = lines[j].trim();
    if (!line) break;
    const match = HEADER_KEY_RE.exec(line);
    if (!match) break;
    fields[match[1].toLowerCase()] = match[2].trim();
    j += 1;
  }
  return { fields, next: j };
}

function parsePerson(raw) {
  const text = String(raw || '').trim();
  if (!text) return { name: null, email: null };

  const angleEmail = text.match(/<([^<>]+@[^<>]+)>/);
  const plainEmail = text.match(/([^\s<>()]+@[^\s<>()]+)/);
  const email = angleEmail ? angleEmail[1].trim() : (plainEmail ? plainEmail[1].trim() : null);

  let name = text;
  if (angleEmail) name = text.slice(0, angleEmail.index);
  else if (email) name = text.replace(email, '');

  name = name
    .replace(/^["'«\s]+|["'»\s]+$/g, '')
    .replace(/[,;]+$/, '')
    .trim();

  return { name: name || null, email };
}

// « Le lun. 8 déc. 2026 à 09:12, Jean Dupont <jean@x.ci> a écrit : »
// « On Mon, Dec 8, 2026 at 9:12 AM Jean Dupont <jean@x.ci> wrote: »
function parseAttribution(line) {
  const withoutPrefix = String(line || '')
    .replace(/^(?:Le|On)\s+/i, '')
    .replace(/\s+(?:a [ée]crit|wrote)\s*:?\s*$/i, '')
    .trim();

  const dateMatch = withoutPrefix.match(/^(.*?\d{1,2}[:h]\d{2}(?:\s*[ap]\.?m\.?)?\s*,?\s*)/i)
    || withoutPrefix.match(/^(.*?\b\d{4}\s*,?\s*)/);
  const date = dateMatch ? dateMatch[1].trim().replace(/,$/, '') : null;
  const personPart = dateMatch ? withoutPrefix.slice(dateMatch[0].length) : withoutPrefix;
  const person = parsePerson(personPart);

  return { author: person.name, email: person.email, date };
}

function cleanTurnBody(body) {
  return String(body || '')
    .split('\n')
    .map((line) => line.replace(/^(?:>\s?)+/, ''))
    .join('\n')
    .trim();
}

function isNestedAttribution(line) {
  const quoted = QUOTE_RE.exec(line);
  return !!quoted && ATTRIBUTION_RE.test(quoted[2].trim());
}

function isSeparatorAt(lines, i) {
  const trimmed = (lines[i] || '').trim();
  if (!trimmed) return false;
  return isHeaderBlockStart(lines, i)
    || ATTRIBUTION_RE.test(trimmed)
    || isNestedAttribution(lines[i])
    || SEPARATOR_RES.some((re) => re.test(trimmed));
}

function collectQuoteBlock(lines, i) {
  const parts = [];
  let j = i;
  while (j < lines.length) {
    const match = QUOTE_RE.exec(lines[j]);
    if (!match) break;
    parts.push(match[2]);
    j += 1;
  }
  return { lines: parts, next: j };
}

// Retourne { ownBody, turns }. `turns` est ordonné du plus récent au plus ancien
// (ordre d'apparition dans l'e-mail), ce qui correspond à la lecture naturelle
// des citations Outlook/Gmail.
function splitQuotedThread(rawText) {
  const lines = normalizeLines(rawText);
  const ownLines = [];
  const turns = [];
  let i = 0;

  while (i < lines.length) {
    const raw = lines[i];
    const trimmed = raw.trim();

    if (trimmed && isHeaderBlockStart(lines, i)) {
      const { fields, next } = parseHeaderFields(lines, i);
      let j = next;
      while (j < lines.length && !lines[j].trim()) j += 1;
      const start = j;
      while (j < lines.length && !isSeparatorAt(lines, j)) j += 1;

      const body = cleanTurnBody(lines.slice(start, j).join('\n'));
      if (body) {
        const person = parsePerson(fields.de || fields.from || '');
        turns.push({
          author: person.name,
          email: person.email,
          date: fields.envoyé || fields.envoye || fields.sent || fields.date || null,
          body,
        });
      }
      i = j;
      continue;
    }

    if (trimmed && ATTRIBUTION_RE.test(trimmed)) {
      const person = parseAttribution(trimmed);
      let j = i + 1;
      while (j < lines.length && !isSeparatorAt(lines, j)) j += 1;

      const body = cleanTurnBody(lines.slice(i + 1, j).join('\n'));
      if (body) turns.push({ ...person, body });
      i = j;
      continue;
    }

    if (trimmed && SEPARATOR_RES.some((re) => re.test(trimmed))) {
      i += 1;
      continue;
    }

    if (QUOTE_RE.test(raw)) {
      const block = collectQuoteBlock(lines, i);
      let blockLines = block.lines;
      let person = { author: null, email: null, date: null };

      if (blockLines.length > 0 && ATTRIBUTION_RE.test(blockLines[0].trim())) {
        person = parseAttribution(blockLines[0].trim());
        blockLines = blockLines.slice(1);
      }

      const body = cleanTurnBody(blockLines.join('\n'));
      if (body) turns.push({ ...person, body });
      i = block.next;
      continue;
    }

    if (turns.length === 0) ownLines.push(raw);
    i += 1;
  }

  return { ownBody: ownLines.join('\n').trim(), turns };
}

function normalizeForCompare(text) {
  return String(text || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

// Une citation est déjà connue si l'historique du ticket contient le même texte
// (ou l'inverse) : on évite ainsi de dupliquer dans le prompt des messages déjà
// chargés depuis la base.
function isAlreadyKnown(body, knownBodies) {
  const needle = normalizeForCompare(body).slice(0, 160);
  if (needle.length < MIN_COMPARE_LENGTH) return false;

  return knownBodies.some((known) => {
    const haystack = normalizeForCompare(known);
    if (haystack.length < MIN_COMPARE_LENGTH) return false;
    return haystack.includes(needle) || needle.includes(haystack.slice(0, 160));
  });
}

// `turns` arrive du plus récent au plus ancien : on inverse pour présenter les
// échanges dans l'ordre chronologique, comme l'historique de conversation.
function formatQuotedHistory(turns, { maxTurns = MAX_TURNS, maxBody = MAX_TURN_BODY } = {}) {
  if (!Array.isArray(turns) || turns.length === 0) return '';

  return turns
    .slice(0, maxTurns)
    .reverse()
    .map((turn) => {
      const label = turn.author || turn.email || 'Auteur inconnu';
      const meta = turn.date ? `${label} — ${turn.date}` : label;
      const body = String(turn.body || '').replace(/\s+/g, ' ').trim().slice(0, maxBody);
      return `[Cité — ${meta}] ${body}`;
    })
    .join('\n---\n');
}

function buildQuotedThreadContext({
  text = '',
  html = '',
  existingBodies = [],
  maxTurns = MAX_TURNS,
  maxBody = MAX_TURN_BODY,
} = {}) {
  let raw = String(text || '').trim();
  if (!raw && html) raw = htmlToText(html);
  if (!raw) return { ownBody: '', turns: [], text: '' };

  const parsed = splitQuotedThread(raw);
  const turns = parsed.turns.filter((turn) => turn.body && !isAlreadyKnown(turn.body, existingBodies));

  return {
    ownBody: parsed.ownBody,
    turns,
    text: formatQuotedHistory(turns, { maxTurns, maxBody }),
  };
}

module.exports = {
  splitQuotedThread,
  formatQuotedHistory,
  buildQuotedThreadContext,
  parseAttribution,
  parsePerson,
};
