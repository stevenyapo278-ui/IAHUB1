// ── Historique d'un ticket pour les exports et les statistiques ──────────────
// Regroupe en un seul chargement de TicketEvent :
//   • les réouvertures (résolu puis rouvert, dates, nombre) ;
//   • qui a résolu le ticket (acteur réel du passage en SOLVED/CLOSED) ;
//   • les escalades (date, acteur, de qui → à qui, motif).
// Les événements sont chargés par lot (une requête pour tous les tickets d'un
// export) et les acteurs (email, user:<id>, SYSTEM…) sont résolus en noms
// lisibles via une requête utilisateurs unique et mise en cache.
const prisma = require('../prismaClient');

const RESOLVED_TICKET_STATUSES = new Set(['SOLVED', 'CLOSED']);
const REOPEN_EVENT_TYPES = [
  'STATUS_CHANGED', 'STATUS_UPDATED', 'REOPENED',
  'REPLY_ON_CLOSED_REOPENED', 'CLOSURE_VALIDATED', 'CLOSED_AUTO',
];
// ESCALATED et ASSIGNED sont chargés dans la même requête pour alimenter les
// colonnes d'escalade et la date d'attribution.
const HISTORY_EVENT_TYPES = [...new Set([...REOPEN_EVENT_TYPES, 'ESCALATED', 'ASSIGNED'])];

function isResolvedStatus(status) {
  return typeof status === 'string' && RESOLVED_TICKET_STATUSES.has(status);
}

function normalizeDate(value) {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

function formatFrenchDateTime(value) {
  const d = normalizeDate(value);
  if (!d) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function eventTime(ev) {
  const d = normalizeDate(ev?.createdAt);
  return d ? d.getTime() : 0;
}

function sortEvents(events) {
  return [...(Array.isArray(events) ? events : [])].sort((a, b) => {
    const diff = eventTime(a) - eventTime(b);
    if (diff !== 0) return diff;
    return (Number(a?.id) || 0) - (Number(b?.id) || 0);
  });
}

// ── Réouvertures ─────────────────────────────────────────────────────────────
// « Résolu puis rouvert » = le ticket a été passé en SOLVED/CLOSED puis rouvert au
// moins une fois. On reconstruit l'historique depuis TicketEvent : STATUS_CHANGED /
// STATUS_UPDATED (from/to), CLOSURE_VALIDATED, CLOSED_AUTO, REOPENED et
// REPLY_ON_CLOSED_REOPENED. Les événements REOPENED émis sur un ticket jamais résolu
// (ex. relance sur WAITING_FOR_USER) ne comptent pas. Repli pour les anciens tickets
// sans événements : un ticket non clôturé qui garde un solvedAt a forcément été rouvert.
function computeReopeningInfo(ticket, events) {
  let wasResolved = false;
  let count = 0;
  let firstAt = null;
  let lastReopenedFromSolvedAt = null;

  for (const ev of Array.isArray(events) ? events : []) {
    const p = ev.payload && typeof ev.payload === 'object' ? ev.payload : {};
    const at = ev.createdAt ? new Date(ev.createdAt) : null;
    const markReopened = () => {
      count += 1;
      if (!firstAt && at) firstAt = at;
      if (ticket?.solvedAt && at && at >= new Date(ticket.solvedAt)) lastReopenedFromSolvedAt = at;
      wasResolved = false;
    };

    if (ev.type === 'STATUS_CHANGED' || ev.type === 'STATUS_UPDATED') {
      const from = p.from ?? p.oldStatus ?? null;
      const to = p.to ?? p.newStatus ?? null;
      if (isResolvedStatus(to)) {
        wasResolved = true;
      } else if (to && (wasResolved || isResolvedStatus(from))) {
        markReopened();
      }
    } else if (ev.type === 'CLOSURE_VALIDATED' || ev.type === 'CLOSED_AUTO') {
      wasResolved = true;
    } else if (ev.type === 'REPLY_ON_CLOSED_REOPENED') {
      if (wasResolved || isResolvedStatus(p.originalStatus) || Boolean(ticket?.solvedAt)) {
        markReopened();
      }
    } else if (ev.type === 'REOPENED') {
      if (wasResolved || Boolean(ticket?.solvedAt)) {
        markReopened();
      }
    }
  }

  // Repli : ancien ticket rouvert sans historique exploitable (ex. events purgés)
  if (count === 0 && ticket?.solvedAt && !isResolvedStatus(ticket.status)) {
    count = 1;
    firstAt = lastReopenedFromSolvedAt || null;
  }

  return {
    resolvedThenReopened: count > 0,
    reopenedAt: firstAt,
    reopenedCount: count,
  };
}

// ── Acteurs / utilisateurs ───────────────────────────────────────────────────
function ticketUsersOf(ticket) {
  const users = [];
  if (ticket?.assignedTo) users.push(ticket.assignedTo);
  for (const a of ticket?.assignees || []) {
    if (a) users.push(a);
  }
  return users;
}

function getTicketTechnicians(t) {
  const list = [];
  const seen = new Set();
  const keysOf = (u) => {
    const keys = [];
    if (u.id != null) keys.push(`id:${u.id}`);
    if (u.email) keys.push(`email:${String(u.email).toLowerCase()}`);
    return keys;
  };
  const add = (u) => {
    const keys = keysOf(u);
    if (keys.some((k) => seen.has(k))) return;
    keys.forEach((k) => seen.add(k));
    list.push(u);
  };
  if (t?.assignedTo) add(t.assignedTo);
  for (const a of t?.assignees || []) {
    if (a) add(a);
  }
  return list;
}

function formatUserLabel(u) {
  if (!u) return '';
  if (u.fullName && u.email) return `${u.fullName} (${u.email})`;
  return u.fullName || u.email || '';
}

function parseActor(actor) {
  const raw = String(actor ?? '').trim();
  if (!raw) return { raw: '', type: 'unknown' };
  const userMatch = /^user:(\d+)$/i.exec(raw);
  if (userMatch) return { raw, type: 'id', id: Number(userMatch[1]) };
  if (/^\S+@\S+\.\S+$/.test(raw)) {
    return { raw, type: 'email', email: raw, emailKey: raw.toLowerCase() };
  }
  if (raw === 'SYSTEM') return { raw, type: 'system', label: 'Système (automatique)' };
  if (raw === 'AI') return { raw, type: 'system', label: 'IA (automatique)' };
  if (raw === 'VOICE_ASSISTANT') return { raw, type: 'system', label: 'Assistant vocal' };
  return { raw, type: 'label', label: raw };
}

function findTicketUser(ticket, { id, email }) {
  const users = ticketUsersOf(ticket);
  if (id != null) {
    const byId = users.find((u) => u && u.id != null && Number(u.id) === Number(id));
    if (byId && (byId.fullName || byId.email)) return byId;
  }
  if (email) {
    const key = String(email).toLowerCase();
    const byEmail = users.find((u) => u && u.email && String(u.email).toLowerCase() === key);
    if (byEmail) return byEmail;
  }
  if (id != null) {
    const fallback = users.find((u) => u && u.id != null && Number(u.id) === Number(id));
    if (fallback) return fallback;
  }
  return null;
}

function resolveActor(actor, directory, ticket) {
  const parsed = parseActor(actor);
  if (parsed.type === 'unknown') {
    return { id: null, fullName: null, email: null, label: '', raw: parsed.raw, isUser: false };
  }
  if (parsed.type === 'system') {
    return {
      id: null, fullName: null, email: null,
      label: parsed.label, raw: parsed.raw, isUser: false, isAutomation: true,
    };
  }
  if (parsed.type === 'id') {
    const user = directory.byId.get(parsed.id) || findTicketUser(ticket, { id: parsed.id });
    return {
      id: parsed.id,
      fullName: user?.fullName || null,
      email: user?.email || null,
      label: formatUserLabel(user) || `Utilisateur #${parsed.id}`,
      raw: parsed.raw,
      isUser: Boolean(user?.email || user?.fullName) || parsed.id != null,
    };
  }
  if (parsed.type === 'email') {
    const user = directory.byEmail.get(parsed.emailKey) || findTicketUser(ticket, { email: parsed.email });
    const email = user?.email || parsed.email;
    const fullName = user?.fullName || null;
    return {
      id: user?.id ?? null,
      fullName,
      email,
      label: fullName ? `${fullName} (${email})` : email,
      raw: parsed.raw,
      isUser: true,
    };
  }
  return {
    id: null, fullName: null, email: null,
    label: parsed.label || parsed.raw || 'Non tracé', raw: parsed.raw, isUser: false,
  };
}

async function loadUserDirectory(events) {
  const directory = { byId: new Map(), byEmail: new Map() };
  const ids = new Set();
  const emails = new Set();

  for (const ev of events) {
    const parsed = parseActor(ev.actor);
    if (parsed.type === 'id') ids.add(parsed.id);
    else if (parsed.type === 'email') emails.add(parsed.emailKey);

    if (ev.type === 'ESCALATED') {
      const p = ev.payload && typeof ev.payload === 'object' ? ev.payload : {};
      for (const tech of [p.fromTechnician, p.toTechnician]) {
        if (tech && typeof tech === 'object') {
          if (tech.id != null && Number.isFinite(Number(tech.id))) ids.add(Number(tech.id));
          if (tech.email) emails.add(String(tech.email).toLowerCase());
        } else if (typeof tech === 'number' || (typeof tech === 'string' && /^\d+$/.test(tech))) {
          ids.add(Number(tech));
        } else if (typeof tech === 'string' && tech.includes('@')) {
          emails.add(tech.toLowerCase());
        }
      }
      if (p.assignedToId != null && Number.isFinite(Number(p.assignedToId))) {
        ids.add(Number(p.assignedToId));
      }
    }
  }

  if (ids.size === 0 && emails.size === 0) return directory;
  if (typeof prisma.user?.findMany !== 'function') return directory;

  const idList = [...ids];
  const emailList = [...emails];
  const total = Math.max(idList.length, emailList.length);
  const CHUNK = 100;

  for (let start = 0; start < total; start += CHUNK) {
    const idChunk = idList.slice(start, start + CHUNK);
    const emailChunk = emailList.slice(start, start + CHUNK);
    const or = [];
    if (idChunk.length) or.push({ id: { in: idChunk } });
    for (const email of emailChunk) or.push({ email: { equals: email, mode: 'insensitive' } });
    if (or.length === 0) continue;

    try {
      const users = await prisma.user.findMany({
        where: { OR: or },
        select: { id: true, fullName: true, email: true },
      });
      for (const u of users || []) {
        if (u?.id != null) directory.byId.set(Number(u.id), u);
        if (u?.email) directory.byEmail.set(String(u.email).toLowerCase(), u);
      }
    } catch (err) {
      console.error('[ticketHistory] Résolution des utilisateurs impossible:', err.message);
    }
  }
  return directory;
}

// ── Qui a résolu le ticket ───────────────────────────────────────────────────
// L'acteur retenu est celui du dernier événement faisant passer le ticket en
// SOLVED/CLOSED depuis un statut non résolu (ou la validation de clôture).
// Un CLOSED_AUTO (fermeture automatique d'un ticket déjà SOLVED) n'écrase pas
// l'humain qui avait résolu ; il n'est retenu qu'en l'absence d'autre trace.
// Sans historique exploitable (anciens tickets), repli sur l'unique technicien
// assigné s'il n'y en a qu'un ; sinon la colonne indique que l'attribution n'est
// pas tracée, tout en laissant les techniciens assignés visibles par ailleurs.
function findResolutionEvent(events) {
  let lastHuman = null;
  let lastAuto = null;
  for (const ev of sortEvents(events)) {
    const p = ev.payload && typeof ev.payload === 'object' ? ev.payload : {};
    if (ev.type === 'CLOSURE_VALIDATED') {
      lastHuman = ev;
      continue;
    }
    if (ev.type === 'STATUS_CHANGED' || ev.type === 'STATUS_UPDATED') {
      const from = p.from ?? p.oldStatus ?? null;
      const to = p.to ?? p.newStatus ?? null;
      if (isResolvedStatus(to) && !isResolvedStatus(from)) lastHuman = ev;
      continue;
    }
    if (ev.type === 'CLOSED_AUTO') lastAuto = ev;
  }
  return lastHuman || lastAuto;
}

function computeResolutionInfo(ticket, events, directory = { byId: new Map(), byEmail: new Map() }) {
  const resolutionEvent = findResolutionEvent(events);
  const fallbackEligible = isResolvedStatus(ticket?.status) || Boolean(ticket?.solvedAt || ticket?.closedAt);
  const atFallback = normalizeDate(ticket?.solvedAt) || normalizeDate(ticket?.closedAt);

  const fallback = () => {
    if (!fallbackEligible) return null;
    const techs = getTicketTechnicians(ticket);
    if (techs.length === 1) {
      const u = techs[0];
      return {
        id: u.id ?? null,
        fullName: u.fullName || null,
        email: u.email || null,
        label: formatUserLabel(u) || (u.id != null ? `Utilisateur #${u.id}` : ''),
        actor: null,
        source: 'assignee',
        at: atFallback,
        eventType: null,
      };
    }
    return {
      id: null,
      fullName: null,
      email: null,
      label: techs.length > 1 ? 'Non tracé (plusieurs techniciens assignés)' : 'Non tracé',
      actor: null,
      source: 'assignee',
      at: atFallback,
      eventType: null,
    };
  };

  if (!resolutionEvent) return fallback();

  const resolved = resolveActor(resolutionEvent.actor, directory, ticket);
  if (!resolved.raw || (!resolved.isUser && !resolved.isAutomation)) return fallback();

  const isSystem = !resolved.isUser && Boolean(resolved.isAutomation);
  return {
    id: resolved.id ?? null,
    fullName: resolved.fullName ?? null,
    email: resolved.email ?? null,
    label: resolved.label || 'Non tracé',
    actor: resolutionEvent.actor || null,
    source: isSystem ? 'system' : 'event',
    at: normalizeDate(resolutionEvent.createdAt) || atFallback,
    eventType: resolutionEvent.type,
  };
}

// ── Escalades ────────────────────────────────────────────────────────────────
function normalizeTeam(value) {
  if (!value) return null;
  if (typeof value === 'string') return { id: null, name: value };
  if (typeof value !== 'object') return null;
  const id = value.id != null ? Number(value.id) : null;
  const name = value.name || null;
  if (!name && id == null) return null;
  return { id, name };
}

function normalizeTechnician(value, directory, ticket) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number' || (typeof value === 'string' && /^\d+$/.test(value))) {
    const id = Number(value);
    const user = resolveActor(`user:${id}`, directory, ticket);
    return {
      id,
      fullName: user.fullName || null,
      email: user.email || null,
      label: user.label || `Utilisateur #${id}`,
    };
  }
  if (typeof value === 'string') {
    return normalizeTechnician({ email: value }, directory, ticket);
  }
  if (typeof value !== 'object') return null;
  const id = value.id != null ? Number(value.id) : null;
  let fullName = value.fullName || null;
  let email = value.email || null;
  if (id != null || email) {
    const dirUser = (id != null ? directory.byId.get(id) : null)
      || (email ? directory.byEmail.get(String(email).toLowerCase()) : null)
      || findTicketUser(ticket, { id, email });
    if (dirUser) {
      fullName = fullName || dirUser.fullName || null;
      email = email || dirUser.email || null;
    }
  }
  const label = fullName && email
    ? `${fullName} (${email})`
    : (fullName || email || (id != null ? `Utilisateur #${id}` : ''));
  if (!label) return null;
  return { id, fullName, email, label };
}

function joinEntityLabel(team, technician) {
  return [team?.name, technician?.label].filter(Boolean).join(' — ');
}

function computeEscalationInfo(ticket, events, directory = { byId: new Map(), byEmail: new Map() }) {
  const escalations = sortEvents(events)
    .filter((ev) => ev.type === 'ESCALATED')
    .map((ev) => {
      const p = ev.payload && typeof ev.payload === 'object' ? ev.payload : {};
      const fromTeam = normalizeTeam(p.fromTeam);
      const toTeam = normalizeTeam(p.toTeam) || (fromTeam ? { ...fromTeam, sameTeam: true } : null);
      const fromTechnician = normalizeTechnician(p.fromTechnician, directory, ticket);

      const hasToTechProp = Object.prototype.hasOwnProperty.call(p, 'toTechnician') && p.toTechnician !== undefined;
      let toTechnician;
      if (hasToTechProp) {
        toTechnician = normalizeTechnician(p.toTechnician, directory, ticket);
      } else if (Object.prototype.hasOwnProperty.call(p, 'assignedToId')) {
        toTechnician = p.assignedToId == null ? null : normalizeTechnician(Number(p.assignedToId), directory, ticket);
      } else if (p.technicianChanged === false) {
        toTechnician = fromTechnician;
      } else {
        toTechnician = null;
      }

      const actor = resolveActor(ev.actor, directory, ticket);
      const fromLabel = joinEntityLabel(fromTeam, fromTechnician) || 'Non tracé';
      const toLabel = joinEntityLabel(toTeam, toTechnician) || 'Non tracé';

      return {
        at: normalizeDate(ev.createdAt),
        actor: ev.actor || null,
        actorLabel: actor.label || 'Système (automatique)',
        source: p.source || null,
        reason: p.reason || null,
        escalationLevel: p.escalationLevel ?? null,
        fromTeam,
        toTeam,
        fromTechnician,
        toTechnician,
        technicianChanged: typeof p.technicianChanged === 'boolean' ? p.technicianChanged : null,
        fromLabel,
        toLabel,
      };
    });

  return escalations;
}

function formatEscalationHistory(escalations) {
  if (!Array.isArray(escalations) || escalations.length === 0) return '';
  return escalations.map((e) => {
    const parts = [e.at ? formatFrenchDateTime(e.at) : 'date inconnue'];
    if (e.actorLabel) parts.push(`par ${e.actorLabel}`);
    parts.push(`${e.fromLabel} → ${e.toLabel}`);
    if (e.reason) parts.push(`motif : ${e.reason}`);
    return parts.join(' · ');
  }).join(' | ');
}

// ── Date d'attribution ───────────────────────────────────────────────────────
// « Attribué le » = date d'attribution au technicien actuellement porteur du
// ticket (ou, à défaut, première attribution connue). Sources : événements
// ASSIGNED (UI, bulk, réassignation), ESCALATED avec changement de technicien,
// et journal ReassignmentLog (auto-assignation IA). Un ticket créé déjà assigné
// sans historique est daté de sa création.
function computeAssignmentInfo(ticket, events = [], reassignments = []) {
  const candidates = [];

  for (const ev of Array.isArray(events) ? events : []) {
    const p = ev?.payload && typeof ev.payload === 'object' ? ev.payload : {};
    if (ev?.type === 'ASSIGNED') {
      const to = p.to ?? p.assignedToId ?? p.newTechnicianId ?? null;
      const at = normalizeDate(ev.createdAt);
      if (to != null && Number.isFinite(Number(to)) && at) {
        candidates.push({ at, to: Number(to) });
      }
    } else if (ev?.type === 'ESCALATED') {
      const toTech = p.toTechnician;
      const to = p.assignedToId
        ?? (toTech && typeof toTech === 'object' ? toTech.id : null)
        ?? (typeof toTech === 'number' || (typeof toTech === 'string' && /^\d+$/.test(toTech)) ? Number(toTech) : null);
      const at = normalizeDate(ev.createdAt);
      if (to != null && Number.isFinite(Number(to)) && at) {
        candidates.push({ at, to: Number(to) });
      }
    }
  }

  for (const row of Array.isArray(reassignments) ? reassignments : []) {
    const at = normalizeDate(row?.createdAt);
    const to = row?.newTechnicianId;
    if (at && to != null && Number.isFinite(Number(to))) {
      candidates.push({ at, to: Number(to) });
    }
  }

  const currentId = ticket?.assignedToId != null && Number.isFinite(Number(ticket.assignedToId))
    ? Number(ticket.assignedToId)
    : (ticket?.assignedTo?.id != null ? Number(ticket.assignedTo.id) : null);
  const hasAssignee = currentId != null
    || Boolean(ticket?.assignedTo)
    || (Array.isArray(ticket?.assignees) && ticket.assignees.length > 0);

  const dated = candidates.sort((a, b) => a.at - b.at);
  if (dated.length > 0) {
    const matching = currentId != null ? dated.filter((c) => Number(c.to) === currentId) : [];
    const chosen = matching[0] || dated[0];
    return {
      at: chosen.at,
      technicianId: chosen.to,
      source: matching.length ? 'current-assignee' : 'event',
    };
  }

  if (hasAssignee) {
    const createdAt = normalizeDate(ticket?.createdAt);
    if (createdAt) {
      return { at: createdAt, technicianId: currentId, source: 'created' };
    }
  }

  return null;
}

// ── Attachement par lot ──────────────────────────────────────────────────────
async function attachTicketHistoryInfo(tickets) {
  if (!Array.isArray(tickets) || tickets.length === 0) return tickets;
  if (tickets.every((t) => t && t.resolvedThenReopened !== undefined && t.resolvedBy !== undefined && t.escalations !== undefined && t.assignedAt !== undefined)) {
    return tickets;
  }

  const ids = tickets.map((t) => Number(t?.id)).filter((id) => Number.isFinite(id));
  const eventsByTicket = new Map();
  const reassignmentsByTicket = new Map();
  const allEvents = [];

  if (ids.length > 0) {
    try {
      const rows = await prisma.ticketEvent.findMany({
        where: { ticketId: { in: ids }, type: { in: HISTORY_EVENT_TYPES } },
        orderBy: [{ ticketId: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
        select: { id: true, ticketId: true, type: true, actor: true, payload: true, createdAt: true },
      });
      for (const ev of rows || []) {
        allEvents.push(ev);
        const key = Number(ev.ticketId);
        const list = eventsByTicket.get(key) || [];
        list.push(ev);
        eventsByTicket.set(key, list);
      }
    } catch (err) {
      console.error("[ticketReport] Chargement de l'historique du ticket impossible:", err.message);
    }
  }

  // Journal des (ré)assignations : auto-assignation IA et réassignations manuelles
  // alimentent ReassignmentLog sans toujours créer d'événement ASSIGNED.
  if (ids.length > 0 && typeof prisma.reassignmentLog?.findMany === 'function') {
    try {
      const rows = await prisma.reassignmentLog.findMany({
        where: { ticketId: { in: ids } },
        orderBy: [{ ticketId: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
        select: { id: true, ticketId: true, newTechnicianId: true, createdAt: true },
      });
      for (const row of rows || []) {
        const key = Number(row.ticketId);
        const list = reassignmentsByTicket.get(key) || [];
        list.push(row);
        reassignmentsByTicket.set(key, list);
      }
    } catch (err) {
      console.error("[ticketReport] Chargement des réassignations impossible:", err.message);
    }
  }

  const directory = await loadUserDirectory(allEvents);

  for (const t of tickets) {
    if (!t) continue;
    const events = eventsByTicket.get(Number(t.id)) || [];

    const assignment = computeAssignmentInfo(t, events, reassignmentsByTicket.get(Number(t.id)) || []);
    t.assignedAt = assignment?.at || null;
    t.assignedAtSource = assignment?.source || null;

    const reopenInfo = computeReopeningInfo(t, events);
    t.resolvedThenReopened = reopenInfo.resolvedThenReopened;
    t.reopenedAt = reopenInfo.reopenedAt;
    t.reopenedCount = reopenInfo.reopenedCount;

    const resolvedBy = computeResolutionInfo(t, events, directory);
    t.resolvedBy = resolvedBy;
    t.resolvedByLabel = resolvedBy?.label || '';

    const escalations = computeEscalationInfo(t, events, directory);
    const last = escalations[escalations.length - 1] || null;
    const levelFallback = Number(t.escalationLevel || 0);
    t.escalations = escalations;
    t.escalated = escalations.length > 0 || levelFallback > 0 || Boolean(t.escalatedAt);
    t.escalationCount = escalations.length || levelFallback || (t.escalatedAt ? 1 : 0);
    t.lastEscalation = last;
    t.lastEscalatedAt = last?.at || normalizeDate(t.escalatedAt) || null;
    t.lastEscalatedBy = last?.actorLabel || '';
    t.lastEscalationFrom = last?.fromLabel || '';
    t.lastEscalationTo = last?.toLabel || '';
    t.lastEscalationReason = last?.reason || '';
    t.escalationHistory = formatEscalationHistory(escalations);
  }

  return tickets;
}

module.exports = {
  REOPEN_EVENT_TYPES,
  HISTORY_EVENT_TYPES,
  RESOLVED_TICKET_STATUSES,
  isResolvedStatus,
  computeReopeningInfo,
  computeAssignmentInfo,
  computeResolutionInfo,
  computeEscalationInfo,
  formatEscalationHistory,
  attachTicketHistoryInfo,
  parseActor,
};
