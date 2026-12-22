const prisma = require('../prismaClient');
const { sendEmail, buildEmailLayout, buildActionLink } = require('./emailSender');
const { getSystemSettings, resolveFrontendUrl } = require('./systemSettings');
const { logEvent } = require('./ticketEvent');
const { emitTicketUpdated } = require('../utils/socket');

// ── Validation hiérarchique des demandes ────────────────────────────────────
// Déclenchée par une condition posée sur le formulaire ou systématiquement
// (bloc « Validation supérieure » de l'éditeur). Le demandeur sélectionne son
// supérieur parmi les comptes actifs de la plateforme (+ copies choisies dans
// la même liste) ; le supérieur reçoit un e-mail avec un lien /approvals/:token et doit se connecter
// avec l'adresse destinataire pour approuver ou refuser.

// Clés de réponses injectées côté front quand la validation est active
const MANAGER_KEY = 'VALIDATION - E-MAIL DU SUPERIEUR HIERARCHIQUE';
const CC_KEY = 'VALIDATION - COPIE (CC)';

// Référence courte de la demande de validation, affichée dans l'objet de
// l'e-mail ([Réf: A1B2C3D4]) : elle permet de retrouver la demande quand le
// supérieur répond directement à l'e-mail (VALIDER / REFUSER).
const REPLY_REF_PATTERN = /\[R[ÉE]F\s*:\s*([A-Z0-9]{6,12})\]/i;
function replyRefOf(approval) {
  return String(approval?.token || '').replace(/-/g, '').slice(-8).toUpperCase();
}

// La validation par simple réponse e-mail est DÉSACTIVÉE par défaut : le supérieur
// doit se connecter à la plateforme et ouvrir le lien /approvals/:token. Elle peut
// être réactivée explicitement (APPROVAL_EMAIL_REPLY_ENABLED=true) pour les
// organisations qui acceptent ce canal moins strict.
function emailReplyEnabled() {
  return String(process.env.APPROVAL_EMAIL_REPLY_ENABLED || '').toLowerCase() === 'true';
}

const PRIORITY_LABELS = { P1: 'Critique', P2: 'Haute', P3: 'Moyenne', P4: 'Basse' };

// Fusionne des listes d'adresses en retirant vides et doublons (insensible à la casse).
function mergeAddresses(...lists) {
  const seen = new Set();
  const out = [];
  for (const list of lists) {
    for (const raw of list || []) {
      const addr = String(raw || '').trim();
      const key = addr.toLowerCase();
      if (!addr || seen.has(key)) continue;
      seen.add(key);
      out.push(addr);
    }
  }
  return out;
}

// Adresses globales mises en copie des échanges de validation (Paramètres > Types
// de demande). Liste vide = aucune copie système. Conserve la lecture de l'ancien
// champ scalaire pour ne pas perdre l'adresse pendant un déploiement progressif.
function approvalCopyEmailsOf(settings) {
  const raw = settings?.approvalCopyEmails;
  const list = Array.isArray(raw)
    ? raw
    : (settings?.approvalCopyEmail ? [settings.approvalCopyEmail] : []);
  return list.map((e) => String(e || '').trim()).filter(Boolean);
}

function stripHtml(html) {
  return String(html || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
}

// ── Réponse par e-mail du supérieur ─────────────────────────────────────────
// Reprend la partie « utile » de la réponse : on coupe dès que commence le
// message cité (lignes >, en-têtes De :/Envoyé :/Objet :, signatures).
function extractReplyBody(rawText) {
  const lines = String(rawText || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const meaningful = [];
  for (const line of lines) {
    if (/^[>|]/.test(line)) break;
    if (/^(de|from|envoy[ée]|sent|à|to|cc|objet|subject|date|r[ée]pondre|reply|r[ée]ponse|response)\s*:/i.test(line)) break;
    if (/^--\s*$/.test(line)) break;
    if (/^le\s+.+a [ée]crit\s*:$|^on\s+.+wrote\s*:$|^envoy[ée] de mon/i.test(line)) break;
    meaningful.push(line);
  }
  return meaningful.slice(0, 12).join(' ');
}

// VALIDER / APPROUVER / ACCORD / OK / OUI → approbation
// REFUSER / REJETER / NON / ANNULER (ou négation) → refus
function cleanReplyComment(text) {
  const cleaned = String(text || '')
    .replace(/\b(REFUSER|REFUS|REJETER|REJETTE|DECLINE|NON|VALIDER|VALIDE|APPROUVE|ACCORD|OUI|OK)\b[,.:\s]*/gi, ' ')
    .replace(/[✓✗]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 400);
  return cleaned || undefined;
}

function extractReplyDecision(rawText) {
  const text = extractReplyBody(rawText).slice(0, 800);
  const upper = text.toUpperCase();

  if (/\b(NE|N'|PAS|NON)\b[\s\w'’]{0,30}\b(VALIDER|VALIDE|APPROUVE|ACCORD|D'ACCORD|OUI)\b/i.test(text)) {
    return { action: 'REJECT', comment: cleanReplyComment(text) };
  }
  if (/\b(REFUS(?:ER|E|ES|ONS)?|REJET(?:ER|TE|TES)?|NON|ANNUL(?:ER|E|ES)?)\b/i.test(upper)) {
    return { action: 'REJECT', comment: cleanReplyComment(text) };
  }
  if (/\b(VALIDER|VALIDE|APPROUVE|ACCORD\b|OUI\b|OK\b)\b/i.test(upper)) {
    return { action: 'APPROVE', comment: cleanReplyComment(text) };
  }
  return { action: null };
}

// E-mail de demande de validation au supérieur : récapitulatif de la demande +
// lien unique pour répondre. Les personnes en copie (saisies par le demandeur)
// sont mises en CC. Envoi best effort — un souci de boîte mail ne fait jamais
// échouer une soumission déjà enregistrée (le lien reste consultable via la DB).
async function sendManagerApprovalEmail({ ticket, approval, requesterName }) {
  const settings = await getSystemSettings();
  const frontendUrl = resolveFrontendUrl(settings);
  const decisionUrl = `${frontendUrl}/approvals/${approval.token}`;
  const ref = replyRefOf(approval);
  const subject = `[Validation][Réf: ${ref}] Ticket #${ticket.id} — ${ticket.title}`;
  const summary = stripHtml(ticket.content).slice(0, 600);
  // Copies : celles choisies par le demandeur + l'adresse de suivi configurée
  // dans les paramètres. On les enregistre sur la demande pour que la notification
  // de décision garde exactement les mêmes personnes en copie.
  const copyEmails = approvalCopyEmailsOf(settings);
  const finalCc = mergeAddresses(approval.cc, copyEmails)
    .filter((addr) => addr.toLowerCase() !== String(approval.managerEmail || '').trim().toLowerCase());
  if (finalCc.length !== (approval.cc || []).length || finalCc.some((a, i) => a !== (approval.cc || [])[i])) {
    await prisma.ticketApproval.update({ where: { id: approval.id }, data: { cc: finalCc } })
      .catch((err) => console.error(`[hierarchicalApproval] Mémorisation des copies échouée (approval ${approval.id}):`, err.message));
  }
  const ccNote = finalCc.length
    ? `<p style="color:#6b7280;font-size:12px;margin-top:16px">En copie : ${finalCc.join(', ')}</p>` : '';
  const children = `
    <p>Bonjour,</p>
    <p><strong>${requesterName || 'Un demandeur'}</strong> a soumis une demande qui nécessite votre
    validation hiérarchique avant traitement&nbsp;:</p>
    <table style="border-collapse:collapse;width:100%;margin:16px 0;font-size:14px">
      <tr><td style="padding:6px 10px;background:#f9fafb;border:1px solid #e5e7eb">Ticket</td>
          <td style="padding:6px 10px;border:1px solid #e5e7eb"><strong>#${ticket.id}</strong></td></tr>
      <tr><td style="padding:6px 10px;background:#f9fafb;border:1px solid #e5e7eb">Objet</td>
          <td style="padding:6px 10px;border:1px solid #e5e7eb">${ticket.title}</td></tr>
      <tr><td style="padding:6px 10px;background:#f9fafb;border:1px solid #e5e7eb">Priorité</td>
          <td style="padding:6px 10px;border:1px solid #e5e7eb">${PRIORITY_LABELS[ticket.priority] || ticket.priority}</td></tr>
      <tr><td style="padding:6px 10px;background:#f9fafb;border:1px solid #e5e7eb">Référence</td>
          <td style="padding:6px 10px;border:1px solid #e5e7eb"><strong>${ref}</strong></td></tr>
    </table>
    <p style="color:#4b5563;background:#f9fafb;border:1px solid #e5e7eb;border-radius:8px;padding:12px">${summary}</p>
    ${buildActionLink(decisionUrl, 'Se connecter pour valider')}
    <p style="color:#6b7280;font-size:12px">Ce lien est réservé au supérieur destinataire. Connectez-vous avec
    votre compte de la plateforme (<strong>${approval.managerEmail}</strong>) pour approuver ou refuser la
    demande et laisser un commentaire.</p>
    ${emailReplyEnabled()
      ? `<p style="color:#6b7280;font-size:12px">Vous pouvez aussi <strong>répondre directement à cet e-mail</strong>
    avec <strong>VALIDER</strong> ou <strong>REFUSER</strong> (suivi de votre commentaire si vous le souhaitez)&nbsp;:
    votre réponse sera traitée automatiquement. Merci de ne pas modifier la référence [Réf: ${ref}] de l'objet.
    La première réponse enregistrée fera foi.</p>`
      : `<p style="color:#6b7280;font-size:12px">La validation par simple réponse e-mail n'est pas acceptée :
    la décision doit être prise depuis la plateforme, avec votre compte. La première décision enregistrée fera foi.</p>`}
    ${ccNote}
  `;
  const bodyHtml = buildEmailLayout({
    headerTitle: 'Validation hiérarchique requise',
    headerSubtitle: `Ticket #${ticket.id}`,
    children,
  });
  // ticketId : le premier e-mail du ticket pose son ancre de fil (ou rejoint son
  // fil entrant s'il existe) ; décision demandeur et notification équipe suivront
  // ensuite dans la même conversation Outlook.
  const sent = await sendEmail({ ticketId: ticket.id, to: approval.managerEmail, cc: finalCc, subject, bodyHtml, saveAsMessage: false });
  // Références du fil de ce premier e-mail : la notification de décision partira
  // en réponse dans la même conversation (Graph createReply ou In-Reply-To/References
  // en SMTP). Un envoi sans références (ex. mock, SMTP sans Message-ID) laisse à null.
  if (approval.id && sent && (sent.internetMessageId || sent.outlookMessageId || sent.conversationId)) {
    await prisma.ticketApproval.update({
      where: { id: approval.id },
      data: {
        threadInternetMessageId: sent.internetMessageId || null,
        threadOutlookMessageId: sent.outlookMessageId || null,
        threadConversationId: sent.conversationId || null,
      },
    }).catch((err) => console.error(`[hierarchicalApproval] Mémorisation du fil échouée (approval ${approval.id}):`, err.message));
  }
  return sent;
}

// Décision prise depuis la page /approvals/:token (supérieur connecté).
// - APPROVED : même état que la validation du Centre de Validation ;
// - REJECTED : rejet + clôture (comme POST /tickets/:id/reject, commentaire obligatoire).
// Met à jour le ticket ET l'enregistrement TicketApproval, journalise, ajoute un
// suivi public visible par le demandeur, notifie le demandeur + les copiés.
async function decideApproval({ record, decision, comment, actorEmail }) {
  const approved = decision === 'APPROVED';
  const ticketId = record.ticketId;
  const commentText = String(comment || '').trim() || null;
  if (!approved && !commentText) {
    const err = new Error('Une raison de refus est obligatoire.');
    err.status = 400;
    throw err;
  }

  // Transition atomique : la première décision enregistrée fait foi (double-clic,
  // deux onglets, bouton web + réponse e-mail). Si l'enregistrement n'est plus
  // PENDING, on n'écrase rien et on répond 409.
  const claim = await prisma.ticketApproval.updateMany({
    where: { id: record.id, status: 'PENDING' },
    data: {
      status: decision,
      decidedAt: new Date(),
      decidedBy: actorEmail || record.managerEmail,
      decisionComment: commentText,
    },
  });
  if (claim.count === 0) {
    const err = new Error('Cette demande a déjà fait l\'objet d\'une décision.');
    err.status = 409;
    throw err;
  }

  const ticket = await prisma.ticket.update({
    where: { id: ticketId },
    data: approved ? {
      approvalStatus: 'APPROVED',
      approvedById: null, // le supérieur est externe : pas d'utilisateur interne
      approvedAt: new Date(),
      approvalNote: commentText,
    } : {
      approvalStatus: 'REJECTED',
      status: 'CLOSED',
      closedAt: new Date(),
      closeSuggested: false,
      closeSuggestedAt: null,
      closeSuggestionConfidence: null,
      approvedById: null,
      approvedAt: new Date(),
      approvalNote: commentText,
    },
    include: { requester: { select: { email: true, fullName: true } } },
  });

  // Le SLA ne démarre qu'à l'approbation : échéances calculées depuis approvedAt
  // (et purgées en cas de refus, le ticket étant de toute façon clôturé).
  const { applySla } = require('./slaService');
  await applySla(ticket).catch((err) =>
    console.error(`[hierarchicalApproval] Calcul SLA du ticket ${ticketId} échoué:`, err.message)
  );

  await logEvent(ticketId, approved ? 'APPROVED' : 'REJECTED', actorEmail || record.managerEmail, {
    via: 'validation-hierarchique',
    ...(commentText ? { comment: commentText } : {}),
  }).catch(() => {});

  const followupContent = approved
    ? `✅ Validation hiérarchique accordée par ${actorEmail || record.managerEmail}${commentText ? ` : ${commentText}` : ''}`
    : `❌ Validation hiérarchique refusée par ${actorEmail || record.managerEmail} : ${commentText}`;
  await prisma.followup.create({
    data: { ticketId, authorId: null, source: 'system', content: followupContent },
  }).catch(() => {});

  emitTicketUpdated(ticket, { approvalStatus: decision });

  // Paramètres lus une seule fois : adresse de suivi en copie + destinataires équipe.
  const settings = await getSystemSettings().catch(() => ({}));
  const copyEmails = approvalCopyEmailsOf(settings);

  // Notification de la décision au demandeur (copie : supérieur + personnes en CC
  // + adresse de suivi configurée) — envoyée en RÉPONSE dans le fil du premier
  // e-mail de validation pour que tout se suive dans la même conversation.
  const requesterEmail = ticket.requester?.email;
  if (requesterEmail) {
    const decisionLabel = approved ? 'validée' : 'refusée';
    const ccList = mergeAddresses([record.managerEmail], record.cc, copyEmails)
      .filter((addr) => addr.toLowerCase() !== requesterEmail.toLowerCase());
    const ref = replyRefOf(record);
    const subject = `RE: [Validation][Réf: ${ref}] Votre demande est ${decisionLabel} — Ticket #${ticketId} ${ticket.title}`;
    const children = `
      <p>Bonjour,</p>
      <p>Votre demande <strong>#${ticketId} — ${ticket.title}</strong> a été
      <strong style="color:${approved ? '#16a34a' : '#dc2626'}">${decisionLabel}</strong>
      par votre supérieur hiérarchique (${actorEmail || record.managerEmail}).</p>
      ${commentText ? `<p style="background:#f9fafb;border:1px solid #e5e7eb;border-radius:8px;padding:12px"><strong>Commentaire :</strong> ${commentText}</p>` : ''}
      <p style="color:#6b7280;font-size:12px">${approved
        ? 'Votre demande est maintenant prise en charge par nos équipes.'
        : 'Aucun traitement ne sera effectué ; vous pouvez corriger et resoumettre si besoin.'}</p>
    `;
    const bodyHtml = buildEmailLayout({
      headerTitle: approved ? 'Demande validée' : 'Demande refusée',
      headerSubtitle: `Ticket #${ticketId}`,
      children,
    });
    sendEmail({
      ticketId,
      to: requesterEmail,
      cc: ccList,
      subject,
      bodyHtml,
      saveAsMessage: false,
      // Fil du premier e-mail de validation (null si inconnu : repli sur l'ancre
      // du ticket dans sendEmail, sinon message neuf)
      inReplyToGraphMessageId: record.threadOutlookMessageId || null,
      conversationId: record.threadConversationId || null,
      inReplyTo: record.threadInternetMessageId || null,
    })
      .catch((err) => console.error(`[hierarchicalApproval] Échec email décision (ticket ${ticketId}):`, err.message));
  }

  // Notification de l'équipe (adresses « notification à la création de ticket »,
  // Paramètres > Automatisation) — comme NOTIFICATION_EMAIL dans GESTION_ACCESS.
  // Le demandeur, le supérieur et les copies sont exclus (ils ont déjà leur e-mail).
  try {
    const excluded = new Set(
      [requesterEmail, record.managerEmail, ...(record.cc || []), ...copyEmails]
        .filter(Boolean)
        .map((addr) => String(addr).toLowerCase())
    );
    const team = (settings.ticketCreationEmailRecipients || [])
      .filter(Boolean)
      .filter((addr) => !excluded.has(String(addr).toLowerCase()));
    if (team.length > 0) {
      const decisionLabel = approved ? 'validée' : 'refusée';
      const subject = `[Validation] Demande #${ticketId} ${decisionLabel} — ${ticket.title}`;
      const children = `
        <p>Le supérieur hiérarchique a <strong>${decisionLabel}</strong> la demande
        <strong>#${ticketId} — ${ticket.title}</strong>.</p>
        <table style="border-collapse:collapse;width:100%;margin:16px 0;font-size:14px">
          <tr><td style="padding:6px 10px;background:#f9fafb;border:1px solid #e5e7eb">Décision</td>
              <td style="padding:6px 10px;border:1px solid #e5e7eb">${approved ? 'Validée' : 'Refusée'}</td></tr>
          <tr><td style="padding:6px 10px;background:#f9fafb;border:1px solid #e5e7eb">Décidé par</td>
              <td style="padding:6px 10px;border:1px solid #e5e7eb">${actorEmail || record.managerEmail}</td></tr>
          <tr><td style="padding:6px 10px;background:#f9fafb;border:1px solid #e5e7eb">Demandeur</td>
              <td style="padding:6px 10px;border:1px solid #e5e7eb">${ticket.requester?.fullName || requesterEmail || '-'}</td></tr>
          ${commentText ? `<tr><td style="padding:6px 10px;background:#f9fafb;border:1px solid #e5e7eb">Commentaire</td>
              <td style="padding:6px 10px;border:1px solid #e5e7eb">${commentText}</td></tr>` : ''}
        </table>
        ${buildActionLink(`${resolveFrontendUrl(settings)}/tickets/${ticketId}`, 'Voir le ticket')}
      `;
      const bodyHtml = buildEmailLayout({
        headerTitle: approved ? 'Demande validée' : 'Demande refusée',
        headerSubtitle: `Ticket #${ticketId}`,
        children,
      });
      sendEmail({ ticketId, to: team, subject, bodyHtml, saveAsMessage: false })
        .catch((err) => console.error(`[hierarchicalApproval] Échec email équipe (ticket ${ticketId}):`, err.message));
    }
  } catch (err) {
    console.error(`[hierarchicalApproval] Notification équipe impossible (ticket ${ticketId}):`, err.message);
  }

  return ticket;
}

// ── Réponse e-mail du supérieur (VALIDER / REFUSER) ─────────────────────────
// Appelée par le pipeline e-mail AVANT la création d'un IncomingEmail/ticket :
// une réponse portant [Réf: XXXXXXXX] n'est pas une demande utilisateur. Elle est
// toujours consommée (return true) pour ne jamais créer un ticket avec le fil de
// validation. La décision n'est appliquée que si la validation par e-mail est
// explicitement activée (APPROVAL_EMAIL_REPLY_ENABLED=true) : par défaut, le
// supérieur doit se connecter à la plateforme via /approvals/:token.
// Retourne false quand le message n'est pas une réponse de validation.
async function tryHandleApprovalReply({ subject, text, html, fromEmail }) {
  const haystack = `${subject || ''}\n${text || ''}\n${stripHtml(html || '')}`;
  const match = REPLY_REF_PATTERN.exec(haystack);
  if (!match) return false;

  const ref = match[1].toUpperCase();
  const pending = await prisma.ticketApproval.findMany({
    where: { status: 'PENDING' },
    select: { id: true, token: true, managerEmail: true, cc: true },
  });
  const record = pending.find((r) => replyRefOf(r) === ref);
  if (!record) return false; // référence inconnue ou déjà traitée : traitement normal

  // Seul le supérieur désigné peut trancher : les personnes en copie sont
  // informées mais n'ont pas le pouvoir de validation.
  const sender = String(fromEmail || '').trim().toLowerCase();
  const manager = String(record.managerEmail || '').trim().toLowerCase();
  if (!sender || !manager || sender !== manager) {
    console.warn(`[hierarchicalApproval] Réponse réf ${ref} de ${sender || 'expéditeur inconnu'} ignorée (destinataire : ${record.managerEmail})`);
    return true; // consommée : ce n'est pas une nouvelle demande
  }

  if (!emailReplyEnabled()) {
    console.warn(`[hierarchicalApproval] Réponse réf ${ref} ignorée : validation par e-mail désactivée (connexion requise)`);
    return true;
  }

  const decision = extractReplyDecision(String(text || '').trim() || stripHtml(html || ''));
  if (!decision.action) {
    console.warn(`[hierarchicalApproval] Réponse réf ${ref} sans mot-clé VALIDER/REFUSER ignorée`);
    return true;
  }

  await decideApproval({
    record,
    decision: decision.action === 'APPROVE' ? 'APPROVED' : 'REJECTED',
    // Un refus exige un motif côté application : à défaut, on trace la voie utilisée.
    comment: decision.comment || (decision.action === 'REJECT' ? 'Refusé par réponse e-mail' : undefined),
    actorEmail: sender,
  });
  console.log(`[hierarchicalApproval] Décision ${decision.action} appliquée par réponse e-mail (réf ${ref}, ${sender})`);
  return true;
}

module.exports = {
  MANAGER_KEY,
  CC_KEY,
  replyRefOf,
  REPLY_REF_PATTERN,
  sendManagerApprovalEmail,
  decideApproval,
  tryHandleApprovalReply,
  extractReplyDecision,
};
