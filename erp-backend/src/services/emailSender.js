const fs = require('fs');
const path = require('path');
const nodemailer = require('nodemailer');
const prisma = require('../prismaClient');
const { runIdempotent } = require('./idempotency');
const { graphFetch } = require('../utils/graphClient');
const { getSystemSettings, resolveFrontendUrl } = require('./systemSettings');
const { logEvent } = require('./ticketEvent');
const { touchTicket } = require('./ticketTouch');
const { generateEmailSummary } = require('./emailSummaryGenerator');
const { indexTicketMessage } = require('./emailRagService');
const { resolveTemplate } = require('./emailTemplates');
const { resolveAiReplyCc } = require('./aiReplyCc');

const LOGO_CONTENT_ID = 'logo-signature';

// Les images de signature sont référencées en cid: dans le HTML (voir getEmailSignature) plutôt
// que par des URL http(s) — les destinataires Outlook/M365 peuvent être hors du réseau local et
// n'auraient alors aucun moyen de charger des images hébergées sur le serveur ERP. Chaque image
// est donc lue depuis le disque local et jointe en pièce jointe inline à l'envoi, ce qui
// fonctionne sans dépendance réseau.
//
// Multi-images : chaque entrée de SystemSettings.signatureLogos ({ url, height }) est référencée
// dans le HTML par son propre cid (logo-signature, logo-signature-1, logo-signature-2, ...) dans
// l'ordre de la liste. Retourne la liste des pièces jointes inline pour TOUTES les images
// effectivement référencées dans le corps du message (les non référencées sont ignorées).
function getSignatureLogoAttachments(bodyHtml, settings) {
  // Liste multi-images, avec repli sur l'ancien champ unique (compat réglages existants)
  const logos = Array.isArray(settings?.signatureLogos) && settings.signatureLogos.length > 0
    ? settings.signatureLogos
    : settings?.signatureLogoUrl
      ? [{ url: settings.signatureLogoUrl, height: settings.signatureLogoHeight || 60 }]
      : [];
  if (logos.length === 0) return [];

  const attachments = [];
  logos.forEach((logo, index) => {
    const cid = index === 0 ? LOGO_CONTENT_ID : `${LOGO_CONTENT_ID}-${index}`;
    if (!bodyHtml.includes(`cid:${cid}`)) return; // non référencée dans ce corps : pas jointe
    try {
      // url est de la forme {BACKEND_URL}/uploads/signature-logo/<fichier> (voir systemsettings.routes.js)
      const filename = String(logo.url || '').split('/uploads/signature-logo/')[1];
      if (!filename) return;
      const filePath = path.join(process.cwd(), 'uploads', 'signature-logo', filename);
      if (!fs.existsSync(filePath)) return;
      const buffer = fs.readFileSync(filePath);
      const ext = path.extname(filename).slice(1).toLowerCase();
      const mimeType = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', svg: 'image/svg+xml', webp: 'image/webp' }[ext] || 'image/png';
      attachments.push({
        '@odata.type': '#microsoft.graph.fileAttachment',
        name: filename,
        contentType: mimeType,
        contentBytes: buffer.toString('base64'),
        isInline: true,
        contentId: cid,
      });
    } catch {
      // fichier introuvable (ex: supprimé manuellement) : on envoie sans cette image plutôt que d'échouer l'email
    }
  });
  return attachments;
}

// Envoie un email via Microsoft Graph et l'enregistre dans TicketMessage.
// inReplyToGraphMessageId (id Outlook du dernier message reçu, cf. TicketMessage.outlookMessageId) :
// si fourni, on répond via /createReply au lieu de créer un message de zéro — sans ça, Outlook
// affiche la réponse comme un email totalement séparé du fil de conversation de l'utilisateur,
// plutôt que de s'enchaîner avec "RE:" au même endroit que les échanges précédents.
// `attachments` : pièces jointes additionnelles [{ filename, content: Buffer, contentType }].
// Traduit les erreurs de connexion/auth nodemailer en message explicite incluant la cible
// (hôte:port) : sans ça, l'utilisateur voit un "Connection refused" brut en anglais qui ne
// dit pas si le problème vient du compte, du pare-feu ou d'une mauvaise config SMTP.
function describeSmtpError(err, account) {
  const host = account.smtpHost;
  const port = account.smtpPort || 587;
  const target = `${host}:${port}`;
  const code = err.code || '';
  const msg = err.message || '';
  if (code === 'ECONNREFUSED' || /ECONNREFUSED|connection refused/i.test(msg)) {
    return `Échec de connexion au serveur SMTP ${target} (connexions refusées : pare-feu sortant ou hôte/port incorrect) — ${msg}`;
  }
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
    return `Hôte SMTP introuvable : ${host} — ${msg}`;
  }
  if (code === 'ETIMEDOUT' || /timeout/i.test(msg)) {
    return `Délai dépassé en contactant le serveur SMTP ${target} — ${msg}`;
  }
  if (code === 'EAUTH') {
    return `Authentification refusée par le serveur SMTP ${target} (identifiants invalides) — ${msg}`;
  }
  if (code === 'ESOCKET') {
    return `Erreur de connexion au serveur SMTP ${target} — ${msg}`;
  }
  return `Échec d'envoi SMTP vers ${target} — ${msg}`;
}

async function sendEmailViaSmtp({ to, cc, subject, bodyHtml, account, logoAttachments = [], attachments: extraAttachments = [], inReplyTo = null }) {
  // Garde-fou : sans hôte SMTP, nodemailer retombe silencieusement sur localhost:587 et
  // échoue avec un ECONNREFUSED illisible — surtout pour un compte OAuth (OUTLOOK) qui
  // n'a aucun identifiant SMTP et aurait dû partir via l'API Graph (sendEmail).
  if (!account?.smtpHost) {
    throw new Error(
      `Le compte email « ${account?.label || account?.emailAddress || 'inconnu'} » n'a pas d'hôte SMTP configuré — envoi impossible par SMTP (compte OAuth/Graph ou configuration incomplète)`,
    );
  }
  const transporter = nodemailer.createTransport({
    host: account.smtpHost,
    port: account.smtpPort || 587,
    secure: account.useTls === false ? false : account.smtpPort === 465,
    auth: { user: account.username, pass: account.password },
    connectionTimeout: 15000,
    greetingTimeout: 15000,
    socketTimeout: 30000,
  });
  const attachments = [
    ...logoAttachments.map((att) => ({
      filename: att.name,
      content: Buffer.from(att.contentBytes, 'base64'),
      contentType: att.contentType,
      cid: att.contentId,
    })),
    ...extraAttachments,
  ];
  const mailOptions = {
    from: account.emailAddress,
    to: Array.isArray(to) ? to.join(', ') : to,
    cc: cc && cc.length > 0 ? cc.join(', ') : undefined,
    subject,
    html: bodyHtml,
    attachments: attachments.length > 0 ? attachments : undefined,
    // Fil de discussion : sans In-Reply-To/References, Outlook et Gmail ouvrent une
    // NOUVELLE conversation pour chaque réponse (le chemin Graph les pose lui-même via
    // createReply). On réutilise l'internetMessageId du message auquel on répond.
    ...(inReplyTo ? { inReplyTo, references: inReplyTo } : {}),
  };
  try {
    return await transporter.sendMail(mailOptions);
  } catch (err) {
    const wrapped = new Error(describeSmtpError(err, account));
    wrapped.code = err.code;
    wrapped.responseCode = err.responseCode;
    wrapped.cause = err;
    throw wrapped;
  }
}

// Sélection du compte d'envoi actif : Outlook par défaut → Outlook actif → SMTP par défaut → SMTP actif.
async function getActiveEmailAccount() {
  let account = await prisma.emailAccount.findFirst({
    where: { provider: 'OUTLOOK', isActive: true, isDefault: true, refreshToken: { not: null } },
  });
  if (!account) {
    account = await prisma.emailAccount.findFirst({
      where: { provider: 'OUTLOOK', isActive: true, refreshToken: { not: null } },
    });
  }
  if (!account) {
    account = await prisma.emailAccount.findFirst({
      where: { provider: 'IMAP_SMTP', isActive: true, isDefault: true, smtpHost: { not: null } },
    });
  }
  if (!account) {
    account = await prisma.emailAccount.findFirst({
      where: { provider: 'IMAP_SMTP', isActive: true, smtpHost: { not: null } },
    });
  }
  return account;
}

// Message entrant portant la boîte réceptrice : d'abord celui auquel on répond
// (si son id est connu), sinon le dernier entrant renseigné du ticket.
async function findInboundAccount(ticketId, referenceMessageId) {
  const where = { ticketId, direction: 'INBOUND', emailAccountId: { not: null } };
  if (referenceMessageId) {
    const exact = await prisma.ticketMessage.findFirst({
      where: { ...where, outlookMessageId: referenceMessageId },
      select: { emailAccountId: true },
    });
    if (exact?.emailAccountId) return exact;
  }
  return prisma.ticketMessage.findFirst({
    where,
    orderBy: { timestamp: 'desc' },
    select: { emailAccountId: true },
  });
}

// Boîte d'envoi : celle qui a REÇU le message auquel on répond. Graph est cloisonné
// par boîte — /me/messages/{id} ne retrouve un message que dans la boîte qui le
// détient ; répondre depuis une autre boîte renvoie 404 et la réponse repartait en
// message neuf, donc dans une nouvelle conversation Outlook.
// Repli sur le compte actif pour tout ce qui ne répond pas à un fil (relances,
// notifications admin, exports…).
async function resolveSendAccount({ ticketId = null, inReplyToGraphMessageId = null } = {}) {
  const fallback = await getActiveEmailAccount();
  if (!ticketId) return fallback;
  try {
    const inbound = await findInboundAccount(ticketId, inReplyToGraphMessageId);
    if (!inbound?.emailAccountId) return fallback;
    const account = await prisma.emailAccount.findUnique({ where: { id: inbound.emailAccountId } });
    if (!account || account.isActive === false) return fallback;
    // Un compte SMTP/IMAP ne peut pas porter d'id Graph : on garde le compte actif.
    if (account.provider !== 'OUTLOOK' || !account.refreshToken) return fallback;
    return account;
  } catch (err) {
    console.warn(`[emailSender] Résolution de la boîte réceptrice échouée (ticket ${ticketId}) : ${err.message}`);
    return fallback;
  }
}

// Autres boîtes Outlook actives : filet de sécurité pour les tickets antérieurs au
// stockage de emailAccountId, dont la référence de fil appartient à une autre boîte.
async function listOtherOutlookAccounts(accountId) {
  try {
    const accounts = await prisma.emailAccount.findMany({
      where: { provider: 'OUTLOOK', isActive: true, refreshToken: { not: null } },
    });
    return (accounts || []).filter((a) => a.id !== accountId);
  } catch {
    return [];
  }
}

// Auto-réparation du routage : quand la boucle de secours a trouvé la boîte qui
// détient le message, on la mémorise sur ce message entrant — sinon chaque envoi
// suivant du ticket repaierait un 404 + un essai par boîte.
async function rememberInboundAccount(ticketId, messageId, accountId) {
  if (!ticketId || !messageId || !accountId) return;
  try {
    await prisma.ticketMessage.updateMany({
      where: {
        ticketId,
        direction: 'INBOUND',
        outlookMessageId: messageId,
        emailAccountId: null,
      },
      data: { emailAccountId: accountId },
    });
  } catch (err) {
    console.warn(`[emailSender] Mémorisation de la boîte du message entrant échouée : ${err.message}`);
  }
}

// Un 400/404 sur /createReply signifie que l'id source n'est pas exploitable
// (message supprimé, purgé, ou appartenant à une autre boîte).
function isUnusableSourceMessageError(err) {
  return /Erreur Graph API \((400|404)\)/.test(err?.message || '');
}

// Référence de fil d'un ticket pour une notification destinée au demandeur : le
// dernier message ENTRANT (id Graph, conversationId, Message-ID RFC). Graph ne
// retrouve un message que dans la boîte qui le détient : on répond via createReply
// sur cette référence pour rester dans la conversation Outlook du demandeur.
// Retourne null si le ticket n'a aucun message entrant (créé à la main, portail,
// chatbot) — il n'y a alors aucun fil à rejoindre.
async function resolveThreadReference(ticketId) {
  if (!ticketId) return null;
  try {
    const lastInbound = await prisma.ticketMessage.findFirst({
      where: { ticketId, direction: 'INBOUND', outlookMessageId: { not: null } },
      orderBy: { timestamp: 'desc' },
      select: { outlookMessageId: true, conversationId: true, internetMessageId: true },
    });
    if (lastInbound?.outlookMessageId) {
      return {
        inReplyToGraphMessageId: lastInbound.outlookMessageId,
        conversationId: lastInbound.conversationId || null,
        inReplyTo: lastInbound.internetMessageId || null,
      };
    }
    // Aucun message entrant (ticket créé à la main, via formulaire/portail ou
    // chatbot) : on s'appuie sur l'ancre du premier e-mail sortant du ticket pour
    // que les notifications suivantes restent dans la même conversation Outlook.
    if (typeof prisma.ticket?.findUnique !== 'function') return null;
    const ticket = await prisma.ticket.findUnique({
      where: { id: ticketId },
      select: {
        threadOutlookMessageId: true,
        threadInternetMessageId: true,
        threadConversationId: true,
      },
    });
    if (!ticket?.threadOutlookMessageId && !ticket?.threadInternetMessageId) return null;
    return {
      inReplyToGraphMessageId: ticket.threadOutlookMessageId || null,
      conversationId: ticket.threadConversationId || null,
      inReplyTo: ticket.threadInternetMessageId || null,
    };
  } catch (err) {
    console.warn(`[emailSender] Résolution du fil du ticket ${ticketId} échouée : ${err.message}`);
    return null;
  }
}

// Mémorise le premier e-mail sortant du ticket comme ancre de son fil de
// conversation. Best-effort : une panne de mise à jour ne doit jamais faire
// échouer un e-mail déjà parti. `updateMany` avec condition sur le champ
// manquant évite d'écraser une ancre déjà posée (ou de la déplacer à chaque envoi).
async function rememberTicketThread(ticketId, { outlookMessageId = null, internetMessageId = null, conversationId = null } = {}) {
  if (!ticketId) return;
  const hasGraphAnchor = Boolean(outlookMessageId);
  if (!hasGraphAnchor && !internetMessageId) return;
  if (typeof prisma.ticket?.updateMany !== 'function') return;
  try {
    const where = hasGraphAnchor
      ? { id: ticketId, threadOutlookMessageId: null }
      : { id: ticketId, threadInternetMessageId: null };
    const data = hasGraphAnchor
      ? {
          threadOutlookMessageId: outlookMessageId,
          ...(internetMessageId ? { threadInternetMessageId: internetMessageId } : {}),
          ...(conversationId ? { threadConversationId: conversationId } : {}),
        }
      : { threadInternetMessageId: internetMessageId };
    await prisma.ticket.updateMany({ where, data });
  } catch (err) {
    console.warn(`[emailSender] Mémorisation du fil email du ticket ${ticketId} échouée : ${err.message}`);
  }
}

// Envoi d'une notification destinée au DEMANDEUR : dans le fil d'origine quand il
// existe (createReply + « RE: » dans le sujet, message archivé dans le ticket),
// sinon email neuf (ticket sans email d'origine : manuel, portail, chatbot).
// Sans cela, chaque changement de statut / résolution ouvrait une NOUVELLE
// conversation Outlook chez le demandeur, alors que les réponses IA y sont déjà.
async function sendRequesterFacingEmail({ ticketId, to, subject, bodyHtml, saveAsMessage = true }) {
  const thread = await resolveThreadReference(ticketId);
  if (!thread) {
    return sendEmail({ ticketId, to, subject, bodyHtml, saveAsMessage });
  }
  return sendEmail({
    ticketId,
    to,
    subject: /^re\s*:/i.test(subject) ? subject : `RE: ${subject}`,
    bodyHtml,
    saveAsMessage,
    inReplyToGraphMessageId: thread.inReplyToGraphMessageId,
    conversationId: thread.conversationId,
    inReplyTo: thread.inReplyTo,
  });
}

// Après /send, l'id du brouillon n'est PLUS valide : Graph déplace l'élément vers
// Éléments envoyés et lui attribue un nouvel id. On retrouve le message réellement
// déposé par son internetMessageId RFC, pour archiver un id exploitable ensuite
// (transferts, réponses suivantes, recherche). Best-effort : un échec de recherche
// ne doit jamais faire échouer un envoi déjà parti.
async function resolveSentMessageId(account, internetMessageId) {
  if (!internetMessageId) return null;
  // Filtre OData : les apostrophes se doublent, la valeur est encodée pour l'URL.
  const filter = encodeURIComponent(
    `internetMessageId eq '${String(internetMessageId).replace(/'/g, "''")}'`,
  );
  const path = `/me/mailFolders/sentitems/messages?$select=id,conversationId&$top=1&$filter=${filter}`;

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const res = await graphFetch(account, path);
      if (res?.value?.[0]?.id) return res.value[0];
      // Réponse inexploitable (pas de collection) : insister ne servirait à rien.
      if (!Array.isArray(res?.value)) return null;
    } catch (err) {
      console.warn(`[emailSender] Id Outlook du message envoyé introuvable (${internetMessageId}) : ${err.message}`);
      return null;
    }
    // L'indexation d'Éléments envoyés est parfois différée de quelques centaines de ms.
    if (attempt === 0) await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return null;
}

// Brouillon de réponse DANS le fil : c'est Graph qui recopie conversationId et les
// en-têtes RFC (In-Reply-To / References), ce qui garantit l'affichage dans la même
// conversation Outlook chez le destinataire.
async function buildReplyDraft(account, { sourceMessageId, subject, bodyHtml, toRecipients, ccRecipients, graphAttachments }) {
  const draft = await graphFetch(account, `/me/messages/${sourceMessageId}/createReply`, {
    method: 'POST',
    body: JSON.stringify({}),
  });
  await graphFetch(account, `/me/messages/${draft.id}`, {
    method: 'PATCH',
    body: JSON.stringify({
      subject,
      body: { contentType: 'HTML', content: bodyHtml },
      toRecipients,
      ccRecipients,
    }),
  });
  if (graphAttachments.length > 0) {
    for (const att of graphAttachments) {
      await graphFetch(account, `/me/messages/${draft.id}/attachments`, {
        method: 'POST',
        body: JSON.stringify(att),
      });
    }
  }
  return draft;
}

async function sendEmail({ ticketId, to, cc = [], subject, bodyHtml, inReplyTo = null, conversationId = null, inReplyToGraphMessageId = null, saveAsMessage = true, attachments = [] }) {
  // Sans référence explicite, un e-mail lié à un ticket rejoint automatiquement
  // le fil du ticket : dernier message entrant (fil d'origine) ou, si le ticket
  // n'a aucun e-mail entrant, l'ancre de son premier e-mail sortant. C'est ce
  // qui regroupe dans une même conversation Outlook la validation hiérarchique,
  // sa décision, les notifications d'équipe et les autres alertes du ticket.
  if (ticketId && !inReplyToGraphMessageId && !inReplyTo) {
    const resolvedThread = await resolveThreadReference(ticketId);
    if (resolvedThread) {
      inReplyToGraphMessageId = resolvedThread.inReplyToGraphMessageId || null;
      conversationId = conversationId || resolvedThread.conversationId || null;
      inReplyTo = resolvedThread.inReplyTo || null;
    }
  }
  const account = await resolveSendAccount({ ticketId, inReplyToGraphMessageId });
  if (!account) throw new Error('Aucun compte email configuré pour l\'envoi (Outlook/M365 ou SMTP)');
  const isOutlook = account.provider === 'OUTLOOK';

  const settings = await getSystemSettings();
  // Images de signature : résolues pour TOUTES les images référencées dans le corps. Chaque cid
  // résolu en pièce jointe est retiré du remplacement de repli ci-dessous (sans pièce jointe,
  // p. ex. fichier supprimé du disque, on retombe sur l'URL absolue ou on retire l'image).
  const logoAttachments = getSignatureLogoAttachments(bodyHtml, settings);
  const referencedCids = new Set(logoAttachments.map((att) => att.contentId));

  let effectiveBodyHtml = bodyHtml;
  referencedCids.forEach((cid) => {
    // Le cid est déjà couvert par la pièce jointe inline : neutraliser tout remplacement de repli
    // en le remplaçant par lui-même (no-op explicite, garde le HTML tel quel).
    effectiveBodyHtml = effectiveBodyHtml.replaceAll(`cid:${cid}`, `cid:${cid}`);
  });

  // Repli sans pièce jointe : remplacer chaque cid restant par l'URL absolue de l'image
  // correspondante (destinataire capable de charger l'image en http) — sinon retirer la balise.
  if (referencedCids.size === 0) {
    const logos = Array.isArray(settings?.signatureLogos) && settings.signatureLogos.length > 0
      ? settings.signatureLogos
      : settings?.signatureLogoUrl
        ? [{ url: settings.signatureLogoUrl, height: settings.signatureLogoHeight || 60 }]
        : [];
    logos.forEach((logo, index) => {
      const cid = index === 0 ? LOGO_CONTENT_ID : `${LOGO_CONTENT_ID}-${index}`;
      if (logo?.url) {
        effectiveBodyHtml = effectiveBodyHtml.replaceAll(`cid:${cid}`, logo.url);
      } else {
        effectiveBodyHtml = effectiveBodyHtml.replaceAll(`cid:${cid}`, '');
      }
    });
    // Aucune image configurée du tout : retirer le paragraphe du logo historique
    if (logos.length === 0) {
      effectiveBodyHtml = effectiveBodyHtml.replace(/<p[^>]*><img[^>]*alt="Logo"[^>]*><\/p>/gi, '');
    }
  }

  // Route SMTP — même garde-fou : ne jamais mettre la boîte d'envoi en copie
  if (!isOutlook) {
    const senderAddress = (account.emailAddress || account.username || '').toLowerCase().trim();
    // Même garde-fou en To qu'en Graph : ne jamais adresser la boîte d'envoi elle-même
    // (sauf si c'est le seul destinataire — l'envoi part quand même).
    const toList = (Array.isArray(to) ? to : [to]).map((a) => String(a || '').trim()).filter(Boolean);
    const toFiltered = toList.filter((addr) => addr.toLowerCase() !== senderAddress);
    const smtpTo = toFiltered.length > 0 ? toFiltered : toList;
    const ccList = (cc || []).filter((addr) => addr && String(addr).toLowerCase().trim() !== senderAddress);
    const info = await sendEmailViaSmtp({ to: smtpTo, cc: ccList, subject, bodyHtml: effectiveBodyHtml, account, logoAttachments, attachments, inReplyTo });
    await rememberTicketThread(ticketId, { internetMessageId: info?.messageId || null });
    if (saveAsMessage && ticketId) {
      const sender = account.emailAddress || account.username;
      // Récupérer le statut actuel du ticket pour le suivi
      const currentTicket = await prisma.ticket.findUnique({ where: { id: ticketId }, select: { status: true, title: true } }).catch(() => null);
      const plainBody = effectiveBodyHtml.replace(/<[^>]+>/g, ' ');
      const outMsg = await prisma.ticketMessage.create({
        data: {
          ticketId,
          direction: 'OUTBOUND',
          sender,
          recipients: smtpTo,
          ccRecipients: ccList,
          subject,
          body: plainBody,
          bodyHtml: effectiveBodyHtml,
          timestamp: new Date(),
          ticketStatusAtTime: currentTicket?.status || null,
        },
      });
      // RAG mails : indexer la réponse sortante
      if (outMsg?.id) indexTicketMessage(outMsg.id).catch((e) => console.warn('[emailRag] indexTicketMessage failed', e.message));
      // Réponse envoyée = ticket modifié (même si les ancres du fil étaient déjà posées).
      await touchTicket(ticketId, prisma);
      // Générer le résumé IA en arrière-plan
      generateEmailSummary({ body: plainBody, direction: 'OUTBOUND', ticketTitle: currentTicket?.title })
        .then((summary) => {
          if (summary) {
            return prisma.ticketMessage.updateMany({ where: { ticketId, direction: 'OUTBOUND', body: plainBody }, data: { summary } })
              // RAG : réindexer pour intégrer le résumé IA au corpus
              .then(() => (outMsg?.id ? indexTicketMessage(outMsg.id) : null));
          }
        })
        .catch(() => {});
      await logEvent(ticketId, 'EMAIL_SENT', 'SYSTEM', {
        to, cc: ccList, subject, method: 'SMTP',
        thread: inReplyTo ? 'REPLY' : 'NEW_MESSAGE',
      });
    }
    // Identifiants du message envoyé (Message-ID RFC posé par le serveur SMTP) :
    // permettent à un envoi ultérieur de répondre dans le même fil.
    return {
      provider: 'SMTP',
      internetMessageId: info?.messageId || null,
      outlookMessageId: null,
      conversationId: null,
    };
  }

  // Ne JAMAIS adresser la boîte d'envoi elle-même (To) : même risque que pour les CC — le mail
  // retomberait dans la boîte sondée par le pipeline email et y serait re-traité comme un
  // message entrant. Cas typique : demande envoyée directement à la boîte support, dont
  // l'adresse ressort dans la liste To du message d'origine qu'on remet dans la boucle.
  // EXCEPTION : la boîte support reste en To si c'est le SEUL destinataire (l'envoi doit
  // partir quand même, l'admin verra l'anomalie dans l'email enregistré).
  const senderAddrNorm = (account.emailAddress || account.username || '').toLowerCase().trim();
  const toListRaw = (Array.isArray(to) ? to : [to]).map((a) => String(a || '').trim()).filter(Boolean);
  const toListFiltered = toListRaw.filter((addr) => addr.toLowerCase() !== senderAddrNorm);
  const finalToList = toListFiltered.length > 0 ? toListFiltered : toListRaw;
  const toRecipients = finalToList.map((addr) => ({ emailAddress: { address: addr } }));

  // Ne JAMAIS mettre la boîte d'envoi elle-même en copie : le mail retomberait dans la
  // boîte sondée par le pipeline email et y serait re-traité comme un message entrant.
  const senderAddress = (account.emailAddress || account.username || '').toLowerCase().trim();
  const ccList = (cc || []).filter((addr) => addr && String(addr).toLowerCase().trim() !== senderAddress);
  const ccRecipientsPayload = ccList.length > 0 ? ccList.map((addr) => ({ emailAddress: { address: addr } })) : [];

  const isSimulatedId = typeof inReplyToGraphMessageId === 'string' && inReplyToGraphMessageId.startsWith('SIM-');

  // Pièces jointes additionnelles ({ filename, content: Buffer, contentType }) converties au
  // format fileAttachment de Graph (contentBytes en base64), avec le logo inline éventuel.
  const graphAttachments = [
    ...logoAttachments,
    ...(attachments || []).map((a) => ({
      '@odata.type': '#microsoft.graph.fileAttachment',
      name: a.filename,
      contentType: a.contentType || 'application/octet-stream',
      contentBytes: (Buffer.isBuffer(a.content) ? a.content : Buffer.from(a.content)).toString('base64'),
    })),
  ];

  const buildNewMessage = (target = account) => {
    const message = {
      subject,
      body: { contentType: 'HTML', content: effectiveBodyHtml },
      toRecipients,
      ...(ccRecipientsPayload.length > 0 ? { ccRecipients: ccRecipientsPayload } : {}),
      ...(graphAttachments.length > 0 ? { attachments: graphAttachments } : {}),
    };
    return graphFetch(target, '/me/messages', { method: 'POST', body: JSON.stringify(message) });
  };

  let draft;
  // Compte réellement utilisé : peut changer si la référence de fil appartient à une
  // autre boîte que celle résolue au départ.
  let sendingAccount = account;
  // true quand la réponse part en message neuf (aucun fil exploitable) : tracé dans
  // l'événement EMAIL_SENT pour compter ces cas sans fouiller les logs.
  let outOfThread = false;

  if (inReplyToGraphMessageId && !isSimulatedId) {
    const replyPayload = {
      sourceMessageId: inReplyToGraphMessageId,
      subject,
      bodyHtml: effectiveBodyHtml,
      toRecipients,
      ccRecipients: ccRecipientsPayload,
      graphAttachments,
    };
    try {
      draft = await buildReplyDraft(sendingAccount, replyPayload);
    } catch (err) {
      if (!isUnusableSourceMessageError(err)) throw err;
      // L'id peut appartenir à une AUTRE boîte sondée (tickets antérieurs au stockage
      // de emailAccountId) : on tente /createReply sur chaque autre compte Outlook
      // actif avant de renoncer au fil de conversation.
      for (const other of await listOtherOutlookAccounts(sendingAccount.id)) {
        try {
          draft = await buildReplyDraft(other, replyPayload);
          sendingAccount = other;
          // Auto-réparation : mémoriser la boîte propriétaire du message pour que
          // les envois suivants du ticket ne repaient pas ce 404 + ces essais.
          await rememberInboundAccount(ticketId, inReplyToGraphMessageId, other.id);
          break;
        } catch (otherErr) {
          if (!isUnusableSourceMessageError(otherErr)) throw otherErr;
        }
      }
      if (!draft) {
        // Message source introuvable partout (purgé, rétention, supprimé) → email neuf.
        outOfThread = true;
        console.warn(
          `[emailSender] Message source ${inReplyToGraphMessageId} introuvable dans les boîtes actives `
          + `(ticket ${ticketId || '—'}) — envoi en message neuf, donc nouvelle conversation Outlook`,
        );
        draft = await buildNewMessage(sendingAccount);
      }
    }
  } else {
    draft = await buildNewMessage(sendingAccount);
  }
  await graphFetch(sendingAccount, `/me/messages/${draft.id}/send`, { method: 'POST' });
  // Id archivé = celui de l'élément envoyé, jamais celui du brouillon (invalidé par
  // /send) : sinon toute réponse ultérieure ou tout transfert qui s'appuie dessus
  // repartait en 404, donc dans une nouvelle conversation.
  const sentItem = await resolveSentMessageId(sendingAccount, draft.internetMessageId);
  const sentMessageId = sentItem?.id || null;
  const finalConversationId = sentItem?.conversationId || draft.conversationId || conversationId || null;
  await rememberTicketThread(ticketId, {
    outlookMessageId: sentMessageId,
    internetMessageId: draft.internetMessageId || null,
    conversationId: finalConversationId,
  });

  if (saveAsMessage && ticketId) {
    // Récupérer le statut actuel du ticket pour le suivi
    const currentTicket = await prisma.ticket.findUnique({ where: { id: ticketId }, select: { status: true, title: true } }).catch(() => null);
    const plainBody = bodyHtml.replace(/<[^>]+>/g, ' ');
    const sentMsg = await prisma.ticketMessage.create({
      data: {
        ticketId,
        direction: 'OUTBOUND',
        sender: sendingAccount.emailAddress,
        recipients: finalToList,
        ccRecipients: ccList,
        subject,
        body: plainBody,
        bodyHtml,
        outlookMessageId: sentMessageId,
        internetMessageId: draft.internetMessageId,
        inReplyTo,
        conversationId,
        timestamp: new Date(),
        ticketStatusAtTime: currentTicket?.status || null,
      },
    });
    // RAG mails : indexer la réponse sortante
    if (sentMsg?.id) indexTicketMessage(sentMsg.id).catch((e) => console.warn('[emailRag] indexTicketMessage failed', e.message));
    // Réponse envoyée = ticket modifié (même si les ancres du fil étaient déjà posées).
    await touchTicket(ticketId, prisma);
    // Générer le résumé IA en arrière-plan
    generateEmailSummary({ body: plainBody, direction: 'OUTBOUND', ticketTitle: currentTicket?.title })
      .then((summary) => {
        if (summary) {
          return prisma.ticketMessage.updateMany({ where: { ticketId, direction: 'OUTBOUND', body: plainBody }, data: { summary } })
            // RAG : réindexer pour intégrer le résumé IA au corpus
            .then(() => (sentMsg?.id ? indexTicketMessage(sentMsg.id) : null));
        }
      })
      .catch(() => {});

    await logEvent(ticketId, 'EMAIL_SENT', 'SYSTEM', {
      to, cc, subject, method: 'OUTLOOK',
      thread: outOfThread ? 'NEW_MESSAGE' : 'REPLY',
      sender: sendingAccount.emailAddress,
    });
  }

  return {
    provider: 'OUTLOOK',
    internetMessageId: draft.internetMessageId || null,
    outlookMessageId: sentMessageId,
    conversationId: finalConversationId,
  };
}

const DEFAULT_ACKNOWLEDGEMENT_MESSAGE = 'Nous avons bien reçu votre demande de support et un ticket a été créé automatiquement.';
const DEFAULT_ACKNOWLEDGEMENT_OFF_HOURS_MESSAGE = 'Nous avons bien reçu votre demande. Nos bureaux sont actuellement fermés : votre demande sera prise en charge à partir du prochain jour ouvré, dès 8h00.';
const DEFAULT_EMAIL_SIGNATURE = '<p>Cordialement,<br>Support IT</p>';

// Fuseau de référence pour le calcul horaires/hors horaires de l'accusé de réception :
// Africa/Abidjan (UTC+0, pas de changement d'heure) — cohérent avec les sites Prosuma.
const ACK_TIMEZONE = 'Africa/Abidjan';

// Indique si l'instant `date` tombe dans la plage d'ouverture configurée
// (SystemSettings.acknowledgementBusinessDays/StartTime/EndTime). Le calcul est fait en
// Africa/Abidjan via Intl.DateTimeFormat (le conteneur est en UTC, ce qui donne le même résultat
// ici, mais on reste explicite). En cas de config invalide, on considère "dans les horaires".
function isWithinBusinessHours(date = new Date(), { days, startTime, endTime } = {}) {
  try {
    const fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone: ACK_TIMEZONE, weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false,
    });
    const parts = Object.fromEntries(fmt.formatToParts(date).filter((p) => p.type !== 'literal').map((p) => [p.type, p.value]));
    const weekdayIndex = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }[parts.weekday];
    const minutes = parseInt(parts.hour, 10) % 24 * 60 + parseInt(parts.minute, 10);
    // Fallback sûr : une config incomplète/invalide est ignorée (on considère "dans les horaires"),
    // seule une config valide et explicite peut déclarer l'instant hors horaires.
    const dayList = Array.isArray(days) ? days.filter((d) => Number.isInteger(d)) : null;
    if (dayList && dayList.length > 0 && !dayList.includes(weekdayIndex)) return false;
    const parseHm = (v) => {
      const m = String(v || '').match(/^(\d{1,2}):(\d{2})$/);
      return m ? parseInt(m[1], 10) * 60 + parseInt(m[2], 10) : null;
    };
    const start = parseHm(startTime);
    const end = parseHm(endTime);
    if (start != null && end != null && !(minutes >= start && minutes < end)) return false;
    return true;
  } catch {
    return true;
  }
}

const STATUS_LABELS = {
  NEW: 'Nouveau',
  OPEN: 'En cours (Attribué)',
  PLANNED: 'En cours (Planifié)',
  PENDING: 'En attente',
  WAITING_FOR_USER: 'En attente de votre réponse',
  SOLVED: 'Résolu',
  CLOSED: 'Fermé',
};
const STATUS_COLORS = {
  NEW: '#2563eb', OPEN: '#2563eb', PLANNED: '#7c3aed',
  PENDING: '#d97706', WAITING_FOR_USER: '#d97706',
  SOLVED: '#16a34a', CLOSED: '#6b7280',
};

// ── Helpers email ───────────────────────────────────────────────────────────
function buildStyledTable(rows) {
  const cells = rows.filter(Boolean).map((r, i) => {
    const bg = i % 2 === 1 ? 'background:#f9fafb;' : '';
    const fontWeight = r.bold ? 'font-weight:600;' : '';
    const color = r.color ? `color:${r.color};` : '';
    const extra = r.preWrap ? 'white-space:pre-wrap;vertical-align:top;' : '';
    return `<tr style="${bg}"><td style="padding:8px 12px;color:#4b5563;font-weight:600;width:180px;vertical-align:top">${r.label}</td><td style="padding:8px 12px;${fontWeight}${color}${extra}">${r.value}</td></tr>`;
  }).join('\n  ');
  return `<table style="border-collapse:collapse;margin:16px 0;width:100%;max-width:600px;border:1px solid #e5e7eb;border-radius:8px;overflow:hidden;font-size:14px;font-family:sans-serif">
  ${cells}
</table>`;
}

// Échappe le HTML des valeurs injectées dans un gabarit (titres de ticket,
// catégories… peuvent contenir « < », « & » saisis par les utilisateurs).
function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function buildActionLink(url, label) {
  return `<p style="margin:20px 0"><a href="${url}" style="background:#2563eb;color:#ffffff;padding:10px 20px;text-decoration:none;display:inline-block;border-radius:8px;font-weight:bold;font-size:14px;font-family:sans-serif">${label}</a></p>`;
}

function buildPriorityLabel(priority) {
  return { P1: 'Critique', P2: 'Haute', P3: 'Moyenne', P4: 'Basse' }[priority] || priority;
}

function buildPriorityColor(priority) {
  return { P1: '#dc2626', P2: '#d97706', P3: '#2563eb', P4: '#16a34a' }[priority] || '#666';
}

// Enveloppe le contenu d'un email dans le gabarit commun : conteneur centré, bandeau d'en-tête
// bleu, corps et signature. Tous les templates l'utilisent pour un rendu homogène et soigné.
function buildEmailLayout({ headerTitle, headerSubtitle, children, signature }) {
  return `
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f3f4f6;padding:24px 16px">
  <tr>
    <td align="center">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:#ffffff;border-radius:12px;overflow:hidden;border:1px solid #e5e7eb;font-family:sans-serif">
        <tr>
          <td style="background:#2563eb;padding:20px 24px">
            <div style="color:#ffffff;font-size:18px;font-weight:bold;line-height:1.3">${headerTitle}</div>
            ${headerSubtitle ? `<div style="color:#dbeafe;font-size:14px;margin-top:4px">${headerSubtitle}</div>` : ''}
          </td>
        </tr>
        <tr>
          <td style="padding:24px 24px 0;color:#1f2937;font-size:14px;line-height:1.6">
            ${children}
          </td>
        </tr>
        <tr>
          <td style="padding:0 24px 24px">
            ${signature || DEFAULT_EMAIL_SIGNATURE}
          </td>
        </tr>
      </table>
    </td>
  </tr>
</table>
`.trim();
}

// Récupère la signature configurée (Paramètres > Automatisation), avec toutes les images
// uploadées ajoutées dessous s'il y en a, et l'espace toujours du corps du message via une marge
// dédiée. Chaque image est référencée par son propre cid (logo-signature, logo-signature-1, ...)
// et dispose de sa propre hauteur ; les images se suivent horizontalement dans un même paragraphe.
async function getEmailSignature() {
  const settings = await getSystemSettings();
  const base = settings.emailSignature || DEFAULT_EMAIL_SIGNATURE;
  const logos = Array.isArray(settings.signatureLogos) && settings.signatureLogos.length > 0
    ? settings.signatureLogos
    : settings.signatureLogoUrl
      ? [{ url: settings.signatureLogoUrl, height: settings.signatureLogoHeight || 60 }]
      : [];
  const imgs = logos
    .map((logo, index) => {
      const cid = index === 0 ? LOGO_CONTENT_ID : `${LOGO_CONTENT_ID}-${index}`;
      const height = Number.isFinite(Number(logo.height)) && Number(logo.height) >= 16 ? Math.round(Number(logo.height)) : 60;
      return `<img src="cid:${cid}" alt="Logo" style="height:${height}px;margin-right:12px;vertical-align:middle">`;
    })
    .join('');
  const logoHtml = imgs ? `<p style="margin-top:8px">${imgs}</p>` : '';
  return `<div style="margin-top:24px">${base}${logoHtml}</div>`;
}

// ── Template : Accusé de réception ──────────────────────────────────────────
// Génère le HTML de l'accusé de réception (fonction pure, sans envoi).
// `customMessage` vient de SystemSettings.acknowledgementMessage ou acknowledgementOffHoursMessage
// (Paramètres > Automatisation > Emails) ; placeholders supportés : {ticketId}, {subject}, {toName}.
// `withTicketBlock` = false → n'affiche ni numéro de ticket, ni bouton "Suivre mon ticket" (accusé
// de réception de la simple demande, avant toute approbation / création de ticket GLPI).
// `ticketLink` : lien vers le ticket dans l'application (bouton "Suivre mon ticket").
function buildAcknowledgementHtml({ toName, glpiTicketId, ticketId, originalSubject, customMessage, signature, ticketLink, withTicketBlock = true }) {
  const displayId = glpiTicketId || ticketId || 'N/A';
  const introMessage = (customMessage || DEFAULT_ACKNOWLEDGEMENT_MESSAGE)
    .replaceAll('{ticketId}', displayId)
    .replaceAll('{subject}', originalSubject)
    .replaceAll('{toName}', toName || '');
  const showTicketBlock = withTicketBlock && (glpiTicketId || ticketId) != null;
  return buildEmailLayout({
    headerTitle: 'Votre demande a bien été enregistrée',
    headerSubtitle: showTicketBlock ? `Ticket #${displayId}` : 'Accusé de réception',
    signature,
    children: `
<p style="margin:0 0 12px">Bonjour ${toName || ''},</p>
<p style="margin:0 0 12px">${introMessage}</p>
${showTicketBlock ? buildStyledTable([
  { label: 'Numéro de ticket', value: `<strong>#${displayId}</strong>` },
  { label: 'Sujet', value: originalSubject },
]) : ''}
${showTicketBlock ? '<p style="margin:0 0 12px">Notre équipe va analyser votre demande et vous contactera dans les meilleurs délais.</p>' : ''}
${showTicketBlock && ticketLink ? buildActionLink(ticketLink, 'Suivre mon ticket') : ''}
<p style="margin:0 0 12px">Vous pouvez aussi répondre directement à cet email pour ajouter des informations à votre demande.</p>`,
  });
}

// Détermine quel message d'accusé de réception utiliser selon l'heure d'envoi : si la variante
// horaire est activée et que l'instant est hors plage d'ouverture (jours + heures configurées),
// on prend acknowledgementOffHoursMessage (défaut dédié), sinon acknowledgementMessage.
function pickAcknowledgementMessage(settings, date = new Date()) {
  if (settings.acknowledgementBusinessHoursEnabled === false) {
    return { message: settings.acknowledgementMessage || DEFAULT_ACKNOWLEDGEMENT_MESSAGE, offHours: false };
  }
  const offHours = !isWithinBusinessHours(date, {
    days: settings.acknowledgementBusinessDays,
    startTime: settings.acknowledgementBusinessStartTime,
    endTime: settings.acknowledgementBusinessEndTime,
  });
  const message = offHours
    ? (settings.acknowledgementOffHoursMessage || DEFAULT_ACKNOWLEDGEMENT_OFF_HOURS_MESSAGE)
    : (settings.acknowledgementMessage || DEFAULT_ACKNOWLEDGEMENT_MESSAGE);
  return { message, offHours };
}

// Envoie un accusé de réception automatique lors de la création d'un nouveau ticket.
// cc + inReplyToGraphMessageId : pour un ticket né d'un email, l'accusé part en RÉPONSE
// dans le fil d'origine avec les personnes en copie de la demande — pas en email isolé.
async function sendAcknowledgement({ ticketId, glpiTicketId, toEmail, toName, originalSubject, cc = [], to = null, inReplyToGraphMessageId = null, conversationId = null, inReplyTo = null }) {
  const settings = await getSystemSettings();
  if (settings.emailAcknowledgementEnabled === false) return null;
  // Sélection du message selon la plage d'ouverture (variante horaires / hors horaires).
  const { message: ackMessage, offHours } = pickAcknowledgementMessage(settings);
  // Le numéro de ticket n'est affiché que s'il existe réellement (GLPI) ou si le message
  // personnalisé mentionne {ticketId} — un simple accusé de demande part sans référence ticket.
  const referencesTicket = Boolean(glpiTicketId) || (typeof ackMessage === 'string' && ackMessage.includes('{ticketId}'));
  const displayId = glpiTicketId || ticketId || 'N/A';
  const subject = referencesTicket ? `[Ticket #${displayId}] ${originalSubject}` : `Accusé de réception — ${originalSubject}`;
  const signature = await getEmailSignature();
  const frontendUrl = resolveFrontendUrl(settings);
  const ticketLink = referencesTicket && ticketId ? `${frontendUrl}/tickets/${ticketId}` : null;
  const bodyHtml = buildAcknowledgementHtml({ toName, glpiTicketId, ticketId, originalSubject, customMessage: ackMessage, signature, ticketLink, withTicketBlock: referencesTicket });
  if (process.env.NODE_ENV !== 'test') {
    console.log(`[emailSender] Accusé de réception (${offHours ? 'HORS horaires' : 'dans les horaires'}) → ${toEmail}`);
  }
  // `to` = liste To du message d'origine (boîtes de diffusion comprises) : on la remet dans la
  // boucle derrière le destinataire principal, sans doublon, pour une sémantique « Répondre à tous ».
  const seenTo = new Set([String(toEmail || '').toLowerCase().trim()]);
  const ackTo = [toEmail];
  for (const addr of (Array.isArray(to) ? to : [])) {
    const norm = String(addr || '').toLowerCase().trim();
    if (norm && !seenTo.has(norm)) {
      seenTo.add(norm);
      ackTo.push(addr);
    }
  }
  // Copies (CC) configurables (Paramètres > Avancé) : toggle dédié pour l'accusé,
  // souvent on ne veut prévenir les autres qu'à partir de la vraie réponse IA.
  let finalCc = cc;
  if (ticketId) {
    try {
      finalCc = await resolveAiReplyCc({ ticketId, toEmail, existingCc: cc, channel: 'ACK' });
    } catch (err) {
      console.error(`[emailSender] Échec résolution CC IA (ticket ${ticketId}):`, err.message);
    }
  }
  return sendEmail({ ticketId, to: ackTo, cc: finalCc, subject, bodyHtml, saveAsMessage: true, inReplyToGraphMessageId, conversationId, inReplyTo });
}

// ── Template : Relance demandeur ─────────────────────────────────────────────
function buildReminderHtml({ toName, glpiTicketId, ticketId, subject, isPreClose, signature, ticketLink }) {
  const displayId = glpiTicketId || ticketId || 'N/A';
  const content = isPreClose
    ? `
<p style="margin:0 0 12px">Sans réponse de votre part dans les 5 prochains jours, votre ticket sera automatiquement clôturé.</p>
${buildStyledTable([
  { label: 'Numéro de ticket', value: `<strong>#${displayId}</strong>` },
  { label: 'Sujet', value: subject },
  { label: 'Action requise', value: `<strong style="color:#d97706">Répondre avant clôture automatique</strong>` },
])}
<p style="margin:0 0 12px">Si le problème est résolu, vous n'avez rien à faire. Sinon, répondez à cet email.</p>
${buildActionLink(ticketLink, 'Répondre au ticket')}`
    : `
<p style="margin:0 0 12px">Nous revenons vers vous concernant votre ticket en cours :</p>
${buildStyledTable([
  { label: 'Numéro de ticket', value: `<strong>#${displayId}</strong>` },
  { label: 'Sujet', value: subject },
])}
<p style="margin:0 0 12px">Votre demande est toujours en attente. Pouvez-vous nous confirmer si le problème est résolu ou s'il persiste ?</p>
<p style="margin:0 0 12px">Répondez simplement à cet email ou cliquez sur le bouton ci-dessous :</p>
${buildActionLink(ticketLink, 'Suivre mon ticket')}`;
  return buildEmailLayout({
    headerTitle: isPreClose ? 'Clôture automatique prochaine' : 'Votre ticket est toujours en attente',
    headerSubtitle: `Ticket #${displayId}`,
    signature,
    children: `<p style="margin:0 0 12px">Bonjour ${toName || ''},</p>${content}`,
  });
}

// ── Template : Incident déjà connu ───────────────────────────────────────────
// Génère le HTML de la notification "incident déjà connu" (fonction pure, sans envoi)
function buildKnownIncidentNotificationHtml({ toName, glpiTicketId, ticketId, originalSubject, isMajor, impactedCount, signature, ticketLink, customMessage }) {
  const displayId = glpiTicketId || ticketId || 'N/A';
  const majorNote = isMajor
    ? `<p style="margin:0 0 12px;color:#d97706;font-weight:600">Cet incident a été promu en <strong>incident majeur</strong> (${impactedCount} sites impactés). Notre équipe est mobilisée en priorité.</p>`
    : '';
  return buildEmailLayout({
    headerTitle: 'Incident déjà identifié',
    headerSubtitle: `Ticket #${displayId}`,
    signature,
    children: `
<p style="margin:0 0 12px">Bonjour ${toName || ''},</p>
${customMessage || `<p style="margin:0 0 12px">Votre demande a bien été prise en compte.</p>
<p style="margin:0 0 12px">Un incident déjà identifié est actuellement en cours d'investigation par nos équipes :</p>`}
${buildStyledTable([
  { label: 'Sujet', value: `<strong>${originalSubject}</strong>` },
  { label: 'Sites impactés', value: `${impactedCount}` },
])}
${majorNote}
<p style="margin:0 0 12px">Votre site a été ajouté à la liste des sites impactés. Nous vous informerons dès que le service sera rétabli.</p>
${ticketLink ? buildActionLink(ticketLink, 'Suivre mon ticket') : ''}`,
  });
}

// Envoie une notification "incident déjà connu" quand un site est rattaché à un incident existant
async function sendKnownIncidentNotification({ ticketId, glpiTicketId, toEmail, toName, originalSubject, isMajor, impactedCount }) {
  const settings = await getSystemSettings();
  if (settings.emailKnownIncidentEnabled === false) return null;
  const displayId = glpiTicketId || ticketId || 'N/A';
  const tpl = await resolveTemplate('known_incident', {
    ticketId: displayId, subject: originalSubject, toName, impactedCount: impactedCount ?? '',
  });
  const subject = tpl.subject || `[Ticket #${displayId}] ${originalSubject}`;
  const signature = await getEmailSignature();
  const frontendUrl = resolveFrontendUrl(settings);
  const ticketLink = ticketId ? `${frontendUrl}/tickets/${ticketId}` : null;
  const bodyHtml = buildKnownIncidentNotificationHtml({ toName, glpiTicketId, ticketId, originalSubject, isMajor, impactedCount, signature, ticketLink, customMessage: tpl.message || undefined });
  // Demande née d'un email : la notification reste dans la conversation du demandeur.
  return sendRequesterFacingEmail({ ticketId, to: toEmail, subject, bodyHtml });
}

// ── Template : Résolution d'incident majeur ──────────────────────────────────
function buildMajorIncidentResolvedHtml({ glpiTicketId, ticketTitle, signature, customMessage }) {
  return buildEmailLayout({
    headerTitle: 'Incident majeur résolu',
    headerSubtitle: `Ticket #${glpiTicketId}`,
    signature,
    children: `
<p style="margin:0 0 12px">Bonjour,</p>
${customMessage || `<p style="margin:0 0 12px">L'incident <strong>#${glpiTicketId} — ${ticketTitle}</strong> a été résolu.</p>
<p style="margin:0 0 12px">Le service est maintenant rétabli. Merci de votre patience.</p>`}`,
  });
}

// Notifie tous les sites impactés lors de la résolution d'un incident majeur
async function notifyMajorIncidentResolved({ ticketId, glpiTicketId, ticketTitle, impactedSites }) {
  const settings = await getSystemSettings();
  if (settings.emailMajorIncidentResolvedEnabled === false) return null;
  const tpl = await resolveTemplate('major_incident_resolved', { ticketId: glpiTicketId, subject: ticketTitle });
  const subject = tpl.subject || `[Ticket #${glpiTicketId}] ${ticketTitle}`;
  const signature = await getEmailSignature();
  const bodyHtml = buildMajorIncidentResolvedHtml({ glpiTicketId, ticketTitle, signature, customMessage: tpl.message || undefined });

  for (const site of impactedSites) {
    if (!site.includes('@')) continue; // ignorer les noms sans email
    try {
      await sendEmail({ ticketId, to: site, subject, bodyHtml, saveAsMessage: false });
    } catch (err) {
      console.error(`[emailSender] Échec notification résolution incident majeur vers ${site} (ticket ${ticketId}):`, err.message);
    }
  }
}

// ── Template : Assignation technicien ────────────────────────────────────────
function buildAssignmentNotificationHtml({ technicianName, glpiTicketId, ticketId, ticketTitle, priority, category, teamName, signature, ticketLink, customMessage }) {
  const priorityLabel = buildPriorityLabel(priority);
  const priorityColor = buildPriorityColor(priority);
  return buildEmailLayout({
    headerTitle: 'Nouvelle assignation',
    headerSubtitle: `Ticket #${glpiTicketId || ticketId}`,
    signature,
    children: `
<p style="margin:0 0 12px">Bonjour ${technicianName || ''},</p>
${customMessage || `<p style="margin:0 0 12px">Un nouveau ticket vient de vous être <strong>assigné automatiquement</strong> par notre système d'analyse IA.</p>`}
${buildStyledTable([
  { label: 'Numéro de ticket', value: `<strong>#${glpiTicketId || ticketId}</strong>` },
  { label: 'Sujet', value: `<strong>${ticketTitle}</strong>` },
  category ? { label: 'Catégorie', value: category } : null,
  { label: 'Priorité', value: `<strong style="color:${priorityColor}">${priorityLabel}</strong>`, bold: true, color: priorityColor },
  teamName ? { label: 'Équipe', value: teamName } : null,
].filter(Boolean))}
${buildActionLink(ticketLink, 'Prendre en charge le ticket')}
<p style="margin:0 0 12px;color:#6b7280;font-size:12px">Connectez-vous à l'application pour consulter le détail et intervenir sur ce ticket.</p>`,
  });
}

// Envoie un email de notification au technicien quand un ticket lui est automatiquement assigné.
// Utilisé par glpiTicketCreator.js et emailPipeline.js après autoAssignTechnicianWithAI,
// uniquement si le réglage notifyTechnicianOnAssignment est activé.
async function sendAssignmentNotificationEmail({ ticketId, glpiTicketId, ticketTitle, priority, technicianEmail, technicianName, category, teamName }) {
  const settings = await getSystemSettings();
  if (settings.emailAssignmentEnabled === false) return null;
  const displayId = glpiTicketId || ticketId;
  const tpl = await resolveTemplate('assignment', {
    ticketId: displayId, subject: ticketTitle, toName: technicianName,
    priority, category: category ?? '', teamName: teamName ?? '',
  });
  const subject = tpl.subject || `[Ticket #${displayId}] Nouvelle assignation — ${ticketTitle}`;
  const signature = await getEmailSignature();
  const frontendUrl = resolveFrontendUrl(settings);
  const ticketLink = `${frontendUrl}/tickets/${ticketId}`;
  const bodyHtml = buildAssignmentNotificationHtml({ technicianName, glpiTicketId, ticketId, ticketTitle, priority, category, teamName, signature, ticketLink, customMessage: tpl.message || undefined });

  return sendEmail({ ticketId, to: technicianEmail, subject, bodyHtml, saveAsMessage: false });
}

// ── Template : Dépassement SLA ───────────────────────────────────────────────
function buildSlaBreachHtml({ technicianName, glpiTicketId, ticketId, ticketTitle, priority, slaResponseDueAt, signature, ticketLink, customMessage }) {
  const priorityLabel = buildPriorityLabel(priority);
  const priorityColor = buildPriorityColor(priority);
  const dueAt = slaResponseDueAt
    ? new Date(slaResponseDueAt).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })
    : '—';
  return buildEmailLayout({
    headerTitle: 'Dépassement du délai SLA',
    headerSubtitle: `Ticket #${glpiTicketId || ticketId}`,
    signature,
    children: `
<p style="margin:0 0 12px">Bonjour ${technicianName || ''},</p>
${customMessage || `<p style="margin:0 0 12px">Le ticket <strong>#${glpiTicketId || ticketId} — ${ticketTitle}</strong> a dépassé son délai de réponse SLA.</p>`}
${buildStyledTable([
  { label: 'Numéro de ticket', value: `<strong>#${glpiTicketId || ticketId}</strong>` },
  { label: 'Sujet', value: ticketTitle },
  { label: 'Priorité', value: `<strong style="color:${priorityColor}">${priorityLabel}</strong>` },
  { label: 'Délai de réponse attendu', value: `<strong style="color:#dc2626">${dueAt}</strong>` },
])}
${buildActionLink(ticketLink, 'Prendre en charge le ticket')}
<p style="margin:0 0 12px;color:#6b7280;font-size:12px">Ce ticket doit être pris en charge rapidement — connectez-vous pour répondre au demandeur.</p>`,
  });
}

// Notifie le technicien assigné qu'un ticket a dépassé son délai de réponse SLA.
async function sendSlaBreachEmail({ ticketId, glpiTicketId, ticketTitle, priority, slaResponseDueAt, technicianEmail, technicianName }) {
  const settings = await getSystemSettings();
  if (settings.emailSlaBreachEnabled === false) return null;
  const displayId = glpiTicketId || ticketId;
  const tpl = await resolveTemplate('sla_breach', {
    ticketId: displayId, subject: ticketTitle, toName: technicianName, priority,
  });
  const subject = tpl.subject || `[SLA] Dépassement — Ticket #${displayId} : ${ticketTitle}`;
  const signature = await getEmailSignature();
  const frontendUrl = resolveFrontendUrl(settings);
  const ticketLink = `${frontendUrl}/tickets/${ticketId}`;
  const bodyHtml = buildSlaBreachHtml({ technicianName, glpiTicketId, ticketId, ticketTitle, priority, slaResponseDueAt, signature, ticketLink, customMessage: tpl.message || undefined });

  return sendEmail({ ticketId, to: technicianEmail, subject, bodyHtml, saveAsMessage: false });
}

// ── Template : Rappel technicien (ticket ouvert sans prise en charge) ────────
// Utilisé par technicianReminderScheduler (Paramètres > Automatisation > Rappels
// techniciens) : email DIRECT au technicien assigné — ou aux membres de l'équipe
// si le ticket n'est pas assigné — dès qu'un ticket ouvert dépasse le délai
// configuré (ex. 24 h). Contrairement aux relances destinées au demandeur, il n'y
// a ici ni brouillon ni validation : le réglage posé dans les Paramètres EST la
// décision de l'admin, d'où l'envoi immédiat (saveAsMessage: false, comme les
// notifications SLA/échéance voisines).
function buildTechnicianReminderHtml({ technicianName, ticketId, ticketTitle, priority, category, teamName, hoursWaiting, criteriaLabels, signature, ticketLink }) {
  const priorityLabel = buildPriorityLabel(priority);
  const priorityColor = buildPriorityColor(priority);
  return buildEmailLayout({
    headerTitle: 'Rappel — ticket ouvert sans prise en charge',
    headerSubtitle: `Ticket #${ticketId}`,
    signature,
    children: `
<p style="margin:0 0 12px">Bonjour ${technicianName || ''},</p>
<p style="margin:0 0 12px">Le ticket suivant est resté ouvert <strong>plus de ${hoursWaiting} h</strong> sans prise en charge :</p>
${buildStyledTable([
  { label: 'Numéro de ticket', value: `<strong>#${ticketId}</strong>` },
  { label: 'Sujet', value: `<strong>${ticketTitle}</strong>` },
  category ? { label: 'Catégorie', value: category } : null,
  priority ? { label: 'Priorité', value: `<strong style="color:${priorityColor}">${priorityLabel}</strong>`, bold: true, color: priorityColor } : null,
  teamName ? { label: 'Équipe', value: teamName } : null,
  (criteriaLabels && criteriaLabels.length) ? { label: 'Motif du rappel', value: criteriaLabels.join(', ') } : null,
].filter(Boolean))}
${buildActionLink(ticketLink, 'Traiter le ticket')}
<p style="margin:0 0 12px;color:#6b7280;font-size:12px">Dès que le ticket avance (prise en charge, suivi, réponse sortante), ce rappel cesse automatiquement.</p>`,
  });
}

// Envoie le rappel technicien pour un ticket. `to` est une adresse unique : pour un
// ticket non assigné, le scheduler envoie un email par membre de l'équipe concerné.
async function sendTechnicianReminderEmail({ ticketId, ticketTitle, priority, category, teamName, to, technicianName, hoursWaiting, criteriaLabels }) {
  const settings = await getSystemSettings();
  // Double garde avec le scheduler : si l'admin coupe le réglage entre deux passes,
  // le dernier envoi ne part pas.
  if (!settings.techReminderEnabled) return null;
  const subject = `[Rappel #${ticketId}] Ticket ouvert depuis ${hoursWaiting} h — ${ticketTitle}`;
  const signature = await getEmailSignature();
  const frontendUrl = resolveFrontendUrl(settings);
  const ticketLink = `${frontendUrl}/tickets/${ticketId}`;
  const bodyHtml = buildTechnicianReminderHtml({ technicianName, ticketId, ticketTitle, priority, category, teamName, hoursWaiting, criteriaLabels: criteriaLabels || [], signature, ticketLink });

  return sendEmail({ ticketId, to, subject, bodyHtml, saveAsMessage: false });
}

// ── Template : Récapitulatif des rappels techniciens (mode « tableau ») ──────
// Mode DIGEST (Paramètres > Automatisation > Rappels techniciens) : UN SEUL
// email par destinataire, avec un tableau regroupant TOUS ses tickets ouverts
// dépassant le délai — au lieu d'un email par ticket qui noie la boîte.
function buildTechnicianReminderDigestHtml({ recipientName, rows, delayHours, signature }) {
  const tableRows = rows.map((r, i) => {
    const bg = i % 2 === 1 ? 'background:#f9fafb;' : '';
    const priorityColor = buildPriorityColor(r.priority);
    const priorityLabel = buildPriorityLabel(r.priority);
    const motive = (r.criteriaLabels || []).join(', ') || '—';
    const teamOrCategory = r.teamName || r.category || '—';
    return `<tr style="${bg}">
      <td style="padding:8px 10px;border-top:1px solid #e5e7eb;white-space:nowrap"><a href="${r.ticketLink}" style="color:#2563eb;font-weight:600;text-decoration:none">#${r.ticketId}</a></td>
      <td style="padding:8px 10px;border-top:1px solid #e5e7eb;color:#1f2937">${escapeHtml(r.ticketTitle || '')}</td>
      <td style="padding:8px 10px;border-top:1px solid #e5e7eb;white-space:nowrap;color:${priorityColor};font-weight:600">${priorityLabel}</td>
      <td style="padding:8px 10px;border-top:1px solid #e5e7eb;color:#4b5563">${escapeHtml(teamOrCategory)}</td>
      <td style="padding:8px 10px;border-top:1px solid #e5e7eb;color:#4b5563">${escapeHtml(motive)}</td>
      <td style="padding:8px 10px;border-top:1px solid #e5e7eb;text-align:right;white-space:nowrap;color:#1f2937;font-weight:600">${r.hoursWaiting} h</td>
    </tr>`;
  }).join('\n');

  return buildEmailLayout({
    headerTitle: 'Rappel — tickets ouverts sans prise en charge',
    headerSubtitle: `${rows.length} ticket${rows.length > 1 ? 's' : ''} vous concernant`,
    signature,
    children: `
<p style="margin:0 0 12px">Bonjour ${recipientName || ''},</p>
<p style="margin:0 0 12px">Les tickets suivants sont restés ouverts <strong>plus de ${delayHours} h</strong> sans prise en charge :</p>
<table style="border-collapse:collapse;margin:16px 0;width:100%;border:1px solid #e5e7eb;border-radius:8px;overflow:hidden;font-size:13px;font-family:sans-serif">
  <thead>
    <tr style="background:#2563eb;color:#ffffff;text-align:left">
      <th style="padding:8px 10px">Ticket</th>
      <th style="padding:8px 10px">Sujet</th>
      <th style="padding:8px 10px">Priorité</th>
      <th style="padding:8px 10px">Équipe / catégorie</th>
      <th style="padding:8px 10px">Motif</th>
      <th style="padding:8px 10px;text-align:right">Attente</th>
    </tr>
  </thead>
  <tbody>
${tableRows}
  </tbody>
</table>
<p style="margin:0 0 12px;color:#6b7280;font-size:12px">Dès qu'un ticket avance (prise en charge, suivi, réponse sortante), il disparaît de ce récapitulatif.</p>`,
  });
}

// Envoie le récapitulatif (mode DIGEST) à UN destinataire pour N tickets.
async function sendTechnicianReminderDigestEmail({ to, recipientName, tickets, delayHours }) {
  const settings = await getSystemSettings();
  // Double garde avec le scheduler : si l'admin coupe le réglage entre deux passes,
  // le dernier envoi ne part pas.
  if (!settings.techReminderEnabled) return null;
  const count = tickets.length;
  const subject = `[Rappel] ${count} ticket${count > 1 ? 's' : ''} ouvert${count > 1 ? 's' : ''} sans prise en charge`;
  const signature = await getEmailSignature();
  const frontendUrl = resolveFrontendUrl(settings);
  const rows = tickets.map((t) => ({ ...t, ticketLink: `${frontendUrl}/tickets/${t.ticketId}` }));
  const bodyHtml = buildTechnicianReminderDigestHtml({ recipientName, rows, delayHours, signature });

  return sendEmail({ to, subject, bodyHtml, saveAsMessage: false });
}

// ── Template : Dépassement d'échéance manuelle ───────────────────────────────
function buildDueDateHtml({ technicianName, glpiTicketId, ticketId, ticketTitle, priority, dueDate, signature, ticketLink, customMessage }) {
  const priorityLabel = buildPriorityLabel(priority);
  const priorityColor = buildPriorityColor(priority);
  const dueAt = dueDate
    ? new Date(dueDate).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })
    : '—';
  return buildEmailLayout({
    headerTitle: 'Échéance dépassée',
    headerSubtitle: `Ticket #${glpiTicketId || ticketId}`,
    signature,
    children: `
<p style="margin:0 0 12px">Bonjour ${technicianName || ''},</p>
${customMessage || `<p style="margin:0 0 12px">Le ticket <strong>#${glpiTicketId || ticketId} — ${ticketTitle}</strong> a dépassé son <strong>échéance manuelle</strong>.</p>`}
${buildStyledTable([
  { label: 'Numéro de ticket', value: `<strong>#${glpiTicketId || ticketId}</strong>` },
  { label: 'Sujet', value: ticketTitle },
  { label: 'Priorité', value: `<strong style="color:${priorityColor}">${priorityLabel}</strong>` },
  { label: 'Échéance prévue', value: `<strong style="color:#dc2626">${dueAt}</strong>` },
])}
${buildActionLink(ticketLink, 'Traiter le ticket')}
<p style="margin:0 0 12px;color:#6b7280;font-size:12px">Ce ticket doit être pris en charge rapidement — connectez-vous pour le traiter.</p>`,
  });
}

// Notifie le technicien assigné qu'un ticket a dépassé son échéance manuelle (dueDate).
async function sendDueDateEmail({ ticketId, glpiTicketId, ticketTitle, priority, dueDate, technicianEmail, technicianName }) {
  const settings = await getSystemSettings();
  if (settings.emailDueDateBreachEnabled === false) return null;
  const displayId = glpiTicketId || ticketId;
  const tpl = await resolveTemplate('due_date', {
    ticketId: displayId, subject: ticketTitle, toName: technicianName, priority,
  });
  const subject = tpl.subject || `[Échéance] Dépassement — Ticket #${displayId} : ${ticketTitle}`;
  const signature = await getEmailSignature();
  const frontendUrl = resolveFrontendUrl(settings);
  const ticketLink = `${frontendUrl}/tickets/${ticketId}`;
  const bodyHtml = buildDueDateHtml({ technicianName, glpiTicketId, ticketId, ticketTitle, priority, dueDate, signature, ticketLink, customMessage: tpl.message || undefined });

  return sendEmail({ ticketId, to: technicianEmail, subject, bodyHtml, saveAsMessage: false });
}

// ── Template : Changement de statut ──────────────────────────────────────────
function buildStatusChangeHtml({ recipientName, glpiTicketId, ticketId, ticketTitle, status, priority, category, signature, ticketLink, customMessage }) {
  const displayId = glpiTicketId || ticketId || 'N/A';
  const priorityLabel = buildPriorityLabel(priority);
  const priorityColor = buildPriorityColor(priority);
  const statusLabel = STATUS_LABELS[status] || status;
  const statusColor = STATUS_COLORS[status] || '#2563eb';
  return buildEmailLayout({
    headerTitle: 'Changement de statut de votre demande',
    headerSubtitle: `Ticket #${displayId}`,
    signature,
    children: `
<p style="margin:0 0 12px">Bonjour ${recipientName || ''},</p>
${customMessage || `<p style="margin:0 0 12px">Le statut de votre demande a changé :</p>`}
${buildStyledTable([
  { label: 'Numéro de ticket', value: `<strong>#${displayId}</strong>` },
  { label: 'Sujet', value: `<strong>${ticketTitle}</strong>` },
  { label: 'Nouveau statut', value: `<strong style="color:${statusColor}">${statusLabel}</strong>` },
  category ? { label: 'Catégorie', value: category } : null,
  { label: 'Priorité', value: `<strong style="color:${priorityColor}">${priorityLabel}</strong>` },
].filter(Boolean))}
${buildActionLink(ticketLink, 'Suivre mon ticket')}
<p style="margin:0 0 12px">Vous pouvez suivre votre demande et ajouter des informations directement dans le portail.</p>`,
  });
}

// Notifie le demandeur par email du changement de statut de son ticket (portail REQUESTER + suivi).
async function sendTicketStatusNotification({ ticketId, glpiTicketId, ticketTitle, status, priority, category, recipientEmail, recipientName }) {
  const settings = await getSystemSettings();
  if (settings.emailStatusChangeEnabled === false) return null;
  const displayId = glpiTicketId || ticketId || 'N/A';
  const statusLabel = STATUS_LABELS[status] || status;
  const tpl = await resolveTemplate('status_change', {
    ticketId: displayId, subject: ticketTitle, toName: recipientName,
    statusLabel, priority, category: category ?? '',
  });
  const subject = tpl.subject || `[Ticket #${displayId}] ${statusLabel} — ${ticketTitle}`;
  const signature = await getEmailSignature();
  const frontendUrl = resolveFrontendUrl(settings);
  const ticketLink = `${frontendUrl}/tickets/${ticketId}`;
  const bodyHtml = buildStatusChangeHtml({ recipientName, glpiTicketId, ticketId, ticketTitle, status, priority, category, signature, ticketLink, customMessage: tpl.message || undefined });

  // Demande née d'un email : notification DANS le fil (sinon une conversation
  // Outlook de plus par changement de statut) et archivée dans l'historique.
  return sendRequesterFacingEmail({ ticketId, to: recipientEmail, subject, bodyHtml });
}

// ── Template : Escalade interne ──────────────────────────────────────────────
// Alerte un destinataire interne (équipe cible, admin, technicien sortant) qu'un ticket a été
// escaladé — c'est-à-dire TRANSFÉRÉ à une autre équipe responsable (ou signalé comme prioritaire
// quand l'escalade se fait au sein de la même équipe). Lien direct vers le ticket.
function buildEscalationEmailHtml({ recipientName, ticketId, ticketTitle, priority, reason, targetTeamName, signature, ticketLink, customMessage }) {
  const priorityLabel = buildPriorityLabel(priority);
  const transferLine = targetTeamName
    ? `<p style="margin:0 0 12px">Le ticket <strong>#${ticketId} — ${ticketTitle}</strong> vient d'être <strong>transféré à l'équipe ${targetTeamName}</strong>, désormais responsable de sa prise en charge.</p>`
    : `<p style="margin:0 0 12px">Le ticket <strong>#${ticketId} — ${ticketTitle}</strong> a été <strong>escaladé</strong> : une prise en charge prioritaire est requise.</p>`;
  return buildEmailLayout({
    headerTitle: targetTeamName ? 'Ticket transféré' : 'Ticket escaladé',
    headerSubtitle: `Ticket #${ticketId}`,
    signature,
    children: `
<p style="margin:0 0 12px">Bonjour ${recipientName || ''},</p>
${customMessage || transferLine}
${buildStyledTable([
  { label: 'Numéro de ticket', value: `<strong>#${ticketId}</strong>` },
  { label: 'Sujet', value: `<strong>${ticketTitle}</strong>` },
  targetTeamName ? { label: 'Équipe responsable', value: `<strong>${targetTeamName}</strong>` } : null,
  { label: 'Priorité', value: `<strong>${priorityLabel} (${priority})</strong>` },
  reason ? { label: 'Motif', value: reason } : null,
].filter(Boolean))}
${buildActionLink(ticketLink, 'Prendre en charge le ticket')}
<p style="margin:0 0 12px;color:#6b7280;font-size:12px">Connectez-vous à l'application pour consulter les détails et intervenir.</p>`,
  });
}

async function sendEscalationEmail({ ticketId, ticketTitle, priority, reason, escalationLevel, targetTeamName, recipientEmail, recipientName }) {
  const settings = await getSystemSettings();
  if (settings.emailEscalationEnabled === false) return null;
  const tpl = await resolveTemplate('escalation', {
    ticketId, subject: ticketTitle, toName: recipientName, priority,
    reason: reason ?? '', targetTeam: targetTeamName ?? '',
  });
  const subject = tpl.subject || (targetTeamName
    ? `[Transfert] Ticket #${ticketId} : ${ticketTitle}`
    : `[Escalade] Ticket #${ticketId} : ${ticketTitle}`);
  const signature = await getEmailSignature();
  const frontendUrl = resolveFrontendUrl(settings);
  const ticketLink = `${frontendUrl}/tickets/${ticketId}`;
  const bodyHtml = buildEscalationEmailHtml({ recipientName, ticketId, ticketTitle, priority, reason, targetTeamName, signature, ticketLink, customMessage: tpl.message || undefined });

  return sendEmail({ ticketId, to: recipientEmail, subject, bodyHtml, saveAsMessage: false });
}

// ── Template : Escalade demandeur ────────────────────────────────────────────
// Notifie le demandeur que sa demande a été transférée à l'équipe en charge du sujet
// (ou signalée comme prioritaire). Lien vers le portail REQUESTER pour suivre sa demande.
function buildRequesterEscalationEmailHtml({ recipientName, ticketId, ticketTitle, priority, reason, targetTeamName, signature, portalLink, customMessage }) {
  const priorityLabel = buildPriorityLabel(priority);
  const transferLine = targetTeamName
    ? `<p style="margin:0 0 12px">Votre demande <strong>#${ticketId} — ${ticketTitle}</strong> a été <strong>transmise à l'équipe ${targetTeamName}</strong>, spécialisée dans ce type de demande : elle est désormais prise en charge par leurs soins.</p>`
    : `<p style="margin:0 0 12px">Votre demande <strong>#${ticketId} — ${ticketTitle}</strong> a été <strong>escaladée</strong> : elle est désormais prise en charge de façon prioritaire par nos équipes.</p>`;
  return buildEmailLayout({
    headerTitle: targetTeamName ? 'Votre demande a été transmise' : 'Votre demande a été escaladée',
    headerSubtitle: `Ticket #${ticketId}`,
    signature,
    children: `
<p style="margin:0 0 12px">Bonjour ${recipientName || ''},</p>
${customMessage || transferLine}
${buildStyledTable([
  { label: 'Numéro de ticket', value: `<strong>#${ticketId}</strong>` },
  { label: 'Sujet', value: `<strong>${ticketTitle}</strong>` },
  targetTeamName ? { label: 'Équipe en charge', value: `<strong>${targetTeamName}</strong>` } : null,
  { label: 'Priorité', value: `<strong>${priorityLabel} (${priority})</strong>` },
  reason ? { label: 'Motif', value: reason } : null,
].filter(Boolean))}
${buildActionLink(portalLink, 'Suivre ma demande dans le portail')}
<p style="margin:0 0 12px;color:#6b7280;font-size:12px">Vous pouvez consulter l'état de votre demande et ajouter des informations à tout moment.</p>`,
  });
}

async function sendRequesterEscalationEmail({ ticketId, ticketTitle, priority, reason, escalationLevel, targetTeamName, recipientEmail, recipientName }) {
  const settings = await getSystemSettings();
  if (settings.emailEscalationEnabled === false) return null;
  const tpl = await resolveTemplate('escalation_requester', {
    ticketId, subject: ticketTitle, toName: recipientName, priority,
    reason: reason ?? '', targetTeam: targetTeamName ?? '',
  });
  const subject = tpl.subject || (targetTeamName
    ? `[Ticket #${ticketId}] Votre demande a été transmise à l'équipe ${targetTeamName}`
    : `[Ticket #${ticketId}] Votre demande a été escaladée`);
  const signature = await getEmailSignature();
  const frontendUrl = resolveFrontendUrl(settings);
  const portalLink = `${frontendUrl}/portal`;
  const bodyHtml = buildRequesterEscalationEmailHtml({ recipientName, ticketId, ticketTitle, priority, reason, targetTeamName, signature, portalLink, customMessage: tpl.message || undefined });

  return sendRequesterFacingEmail({ ticketId, to: recipientEmail, subject, bodyHtml });
}

// ── Template : Relance brouillon IA ──────────────────────────────────────────
// Relance un responsable (admin/technicien) qu'un brouillon AiEmailDraft attend toujours sa
// validation humaine depuis trop longtemps (Paramètres > Automatisation > Relance des brouillons).
// saveAsMessage: false car ce mail s'adresse au responsable interne, pas au demandeur d'origine
// — il ne doit pas apparaître dans le fil de conversation du ticket.
function buildDraftPendingReminderHtml({ recipientName, draftSubject, draftRecipientEmail, draftContent, minutesWaiting, approvalLink, signature }) {
  return buildEmailLayout({
    headerTitle: 'Réponse IA en attente de validation',
    signature,
    children: `
<p style="margin:0 0 12px">Bonjour ${recipientName || ''},</p>
<p style="margin:0 0 12px">Une réponse générée par l'IA attend toujours votre validation depuis <strong>${minutesWaiting} minutes</strong> :</p>
${buildStyledTable([
  { label: 'Destinataire prévu', value: draftRecipientEmail },
  { label: 'Sujet', value: draftSubject },
])}
<p style="margin:0 0 12px">Si vous êtes au bureau (réseau local), relisez et validez depuis ce lien — vous pouvez aussi y modifier le texte avant envoi :</p>
${buildActionLink(approvalLink, 'Relire et valider la réponse')}
<p style="margin:0 0 12px;color:#6b7280;font-size:12px">Ce lien est à usage unique et expire dans 24 heures.</p>
<p style="margin:0 0 12px"><strong>Si vous n'êtes pas au bureau</strong> (hors réseau local), répondez simplement à cet email avec le mot <strong>« J'approuve »</strong> pour envoyer la réponse telle quelle ci-dessous, ou <strong>« Je rejette »</strong> pour l'annuler.</p>
<blockquote style="border-left:3px solid #ccc;margin:12px 0;padding:8px 16px;color:#444">${draftContent}</blockquote>`,
  });
}

async function sendDraftPendingReminderEmail({ recipientEmail, recipientName, draftId, draftSubject, draftRecipientEmail, draftContent, minutesWaiting, approvalToken, ticketId = null }) {
  const frontendUrl = resolveFrontendUrl(await getSystemSettings());
  const approvalLink = `${frontendUrl}/approve/${approvalToken}`;
  const subject = `[Relance] Réponse IA en attente de validation depuis ${minutesWaiting} min`;
  const bodyHtml = buildDraftPendingReminderHtml({ recipientName, draftSubject, draftRecipientEmail, draftContent, minutesWaiting, approvalLink });
  return sendEmail({ ticketId, to: recipientEmail, subject, bodyHtml, saveAsMessage: false });
}

// ── Template : Réinitialisation de mot de passe ──────────────────────────────
// Envoie le lien de réinitialisation à un utilisateur qui a cliqué "mot de passe oublié"
async function sendPasswordResetLinkEmail({ recipientEmail, recipientName, resetToken }) {
  const frontendUrl = resolveFrontendUrl(await getSystemSettings());
  const resetLink = `${frontendUrl}/reset-password/${resetToken}`;
  const subject = 'Réinitialisation de votre mot de passe';
  const bodyHtml = buildEmailLayout({
    headerTitle: 'Réinitialisation de votre mot de passe',
    children: `
<p style="margin:0 0 12px">Bonjour ${recipientName || ''},</p>
<p style="margin:0 0 12px">Vous avez demandé la réinitialisation de votre mot de passe. Cliquez sur le lien ci-dessous pour en choisir un nouveau :</p>
${buildActionLink(resetLink, 'Choisir un nouveau mot de passe')}
<p style="margin:0 0 12px;color:#6b7280;font-size:12px">Ce lien est à usage unique et expire dans 1 heure. Si vous n'êtes pas à l'origine de cette demande, ignorez cet email.</p>`,
  });
  return sendEmail({ to: recipientEmail, subject, bodyHtml, saveAsMessage: false });
}

// ── Template : Mot de passe temporaire ───────────────────────────────────────
// Envoie le mot de passe temporaire généré par un admin lors d'une réinitialisation forcée
async function sendTemporaryPasswordEmail({ recipientEmail, recipientName, temporaryPassword }) {
  const frontendUrl = resolveFrontendUrl(await getSystemSettings());
  const subject = 'Votre mot de passe a été réinitialisé';
  const bodyHtml = buildEmailLayout({
    headerTitle: 'Votre mot de passe a été réinitialisé',
    children: `
<p style="margin:0 0 12px">Bonjour ${recipientName || ''},</p>
<p style="margin:0 0 12px">Un administrateur a réinitialisé votre mot de passe. Voici votre mot de passe temporaire :</p>
<p style="margin:16px 0;padding:12px 16px;background:#f4f4f4;font-family:monospace;font-size:16px;font-weight:bold;display:inline-block">${temporaryPassword}</p>
<p style="margin:0 0 12px"><strong>Vous devrez le changer dès votre prochaine connexion</strong> — l'application vous le demandera automatiquement.</p>
<p style="margin:0 0 12px">Connectez-vous ici : <a href="${frontendUrl}/login" style="color:#2563eb">${frontendUrl}/login</a></p>`,
  });
  return sendEmail({ to: recipientEmail, subject, bodyHtml, saveAsMessage: false });
}

// ── Template : Approbation Hotline ───────────────────────────────────────────
// Envoie une notification / relance aux membres de la Hotline pour un ticket en attente d'approbation (PENDING)
function buildHotlineApprovalReminderHtml({ recipientName, ticketId, ticketTitle, priority, category, requesterName, reminderCount, minutesWaiting, signature, ticketLink }) {
  const priorityLabel = buildPriorityLabel(priority);
  const priorityColor = buildPriorityColor(priority);
  return buildEmailLayout({
    headerTitle: 'Approbation requise',
    headerSubtitle: `Ticket #${ticketId}`,
    signature,
    children: `
<p style="margin:0 0 12px">Bonjour ${recipientName || 'l\'équipe Hotline'},</p>
<p style="margin:0 0 12px">Un ticket est actuellement <strong>en attente d'approbation Hotline</strong> avant d'être transmis pour traitement (en attente depuis ${minutesWaiting} minute${minutesWaiting > 1 ? 's' : ''}).</p>
${buildStyledTable([
  { label: 'Numéro de ticket', value: `<strong>#${ticketId}</strong>` },
  { label: 'Sujet', value: ticketTitle },
  { label: 'Demandeur', value: requesterName || 'Non spécifié' },
  category ? { label: 'Catégorie', value: category } : null,
  { label: 'Priorité', value: `<strong style="color:${priorityColor}">${priorityLabel}</strong>` },
  reminderCount > 0 ? { label: 'Relance n°', value: `<strong>${reminderCount}</strong>` } : null,
].filter(Boolean))}
${buildActionLink(ticketLink, 'Examiner et approuver le ticket')}
<p style="margin:0 0 12px">Vous pouvez corriger les champs (catégorie, priorité, technicien, etc.) avant de cliquer sur "Approuver".</p>`,
  });
}

async function sendHotlineApprovalReminderEmail({ recipientEmail, recipientName, ticketId, ticketTitle, priority, category, requesterName, reminderCount, minutesWaiting }) {
  const frontendUrl = resolveFrontendUrl(await getSystemSettings());
  const ticketLink = `${frontendUrl}/tickets/${ticketId}`;
  const subject = reminderCount > 0
    ? `[Relance #${reminderCount}] Ticket #${ticketId} en attente d'approbation Hotline depuis ${minutesWaiting} min`
    : `[Validation Hotline] Nouveau ticket #${ticketId} en attente d'approbation`;
  const signature = await getEmailSignature();
  const bodyHtml = buildHotlineApprovalReminderHtml({ recipientName, ticketId, ticketTitle, priority, category, requesterName, reminderCount, minutesWaiting, signature, ticketLink });

  return sendEmail({ ticketId, to: recipientEmail, subject, bodyHtml, saveAsMessage: false });
}

// ── Notifications demandeur : Approbation & Résolution ──────────────────────

// ── Template : Approbation ticket ────────────────────────────────────────────
// Envoie un email au demandeur quand son ticket est APPROUVÉ (comme GLPI)
function buildApprovalNotificationHtml({ requesterName, ticketId, ticketTitle, status, priority, category, assignedToName, content, signature, ticketLink, customMessage }) {
  const priorityLabel = { P1: 'Critique', P2: 'Haute', P3: 'Moyenne', P4: 'Basse' }[priority] || priority || 'Moyenne';
  const priorityColor = { P1: '#dc2626', P2: '#d97706', P3: '#2563eb', P4: '#16a34a' }[priority] || '#2563eb';
  return buildEmailLayout({
    headerTitle: 'Votre demande a bien été prise en compte',
    headerSubtitle: `Ticket #${ticketId}`,
    signature,
    children: `
<p style="margin:0 0 12px">Bonjour ${requesterName || ''},</p>
${customMessage || `<p style="margin:0 0 12px">Nous vous confirmons que votre demande a bien été <strong style="color:#16a34a">prise en compte</strong> et votre ticket est validé par notre équipe support.</p>`}
${buildStyledTable([
  { label: 'Numéro de ticket', value: `<strong>#${ticketId}</strong>` },
  { label: 'Sujet', value: `<strong>${ticketTitle}</strong>` },
  { label: 'Statut', value: `<strong style="color:#16a34a">Approuvé & Pris en charge</strong>` },
  category ? { label: 'Catégorie', value: category } : null,
  { label: 'Priorité', value: `<strong style="color:${priorityColor}">${priorityLabel}</strong>` },
  assignedToName ? { label: 'Technicien assigné', value: `<strong>${assignedToName}</strong>` } : null,
  content ? { label: 'Description', value: `${content.substring(0, 500)}${content.length > 500 ? '…' : ''}`, preWrap: true } : null,
].filter(Boolean))}
<p style="margin:0 0 12px">Vous pouvez suivre l'avancement de votre demande et échanger avec le support directement depuis le portail.</p>
${buildActionLink(ticketLink, 'Consulter mon ticket')}`,
  });
}

// inReplyToGraphMessageId + conversationId + inReplyTo : quand le ticket provient d'un email,
// la confirmation part en RÉPONSE dans le fil Outlook d'origine (createReply) plutôt qu'en email
// isolé — les personnes en copie de la demande d'origine (cc) restent dans la boucle.
// Enveloppe le contenu d'un brouillon IA au moment de l'ENVOI dans le gabarit commun
// (bandeau « Réponse à votre demande » + signature FRAÎCHE lue en base).
//
// Contexte : les brouillons CONVERSATION_FOLLOWUP sont désormais stockés BRUTS (replyHtml de
// l'IA, sans gabarit) pour que la signature configurée dans Paramètres soit toujours celle du
// jour de l'envoi — même pour un brouillon généré avant un changement de signature.
//
// Compat : les brouillons plus anciens (ou créés via le webhook n8n) contiennent déjà le
// gabarit complet avec une signature figée. On les détecte et on les laisse tels quels pour
// ne jamais envelopper deux fois (pas de double bandeau ni de double signature).
// Heuristique de détection (sans dépendre du libellé du bandeau) :
//  - le gabarit insère la signature en cid:logo-signature → présent = déjà enveloppé ;
//  - le contenu brut de l'IA ne contient jamais la signature configurée (ni la par défaut),
//    donc leur présence = déjà enveloppé aussi.
function isDraftContentAlreadyWrapped(content, signature) {
  if (!content) return false;
  // Multi-images : cid:logo-signature ou cid:logo-signature-1, -2, ...
  if (/cid:logo-signature(-\d+)?/.test(content)) return true;
  const plainSignature = (signature || DEFAULT_EMAIL_SIGNATURE || '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
  if (plainSignature.length > 10) {
    const plainContent = content.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ');
    if (plainContent.includes(plainSignature)) return true;
  }
  return false;
}

// À appeler par tous les points d'envoi d'un brouillon IA (approbation locale, distante, par
// réponse email ou approbation de ticket). Retourne le HTML final à mettre dans bodyHtml.
async function wrapDraftContentForSend({ content, ticketId }) {
  if (!content) return content;
  const signature = await getEmailSignature();
  if (isDraftContentAlreadyWrapped(content, signature)) return content;
  return buildEmailLayout({
    headerTitle: 'Réponse à votre demande',
    headerSubtitle: ticketId ? `Ticket #${ticketId}` : undefined,
    children: content,
    signature,
  });
}

// Envoi UNIFIÉ d'un brouillon IA approuvé — utilisé par tous les chemins d'approbation
// (locale depuis /email-drafts, approbation de ticket, lien public, réponse email) pour un
// comportement homogène :
//  - contenu enveloppé À L'ENVOI dans le gabarit commun avec la signature FRAÎCHE (jour) ;
//  - placeholder #EN_ATTENTE remplacé par le vrai numéro (sujet + corps) ;
//  - réponse dans le fil Outlook d'origine (inReplyToGraphMessageId du brouillon, sinon
//    en secours le dernier message entrant du ticket) ;
//  - CC = personnes en copie de la demande d'origine : celui fourni par l'appelant, sinon
//    celui stocké sur le brouillon, sinon celui du dernier message entrant. Le destinataire
//    principal et la boîte support (expéditeur) ne sont jamais dupliqués (géré par sendEmail).
async function sendAiDraftEmailCore({
  ticketId,
  draft = null,
  to,
  cc = null,
  subject = null,
  content = null,
  inReplyToGraphMessageId = null,
  conversationId = null,
  inReplyTo = null,
}) {
  const effectiveTicketId = ticketId || draft?.ticketId || null;
  const displayId = effectiveTicketId || 'N/A';
  const finalContent = (content !== null && content !== undefined ? content : draft?.proposedContent || '')
    .replaceAll('#EN_ATTENTE', `#${displayId}`);
  const finalSubject = (subject !== null && subject !== undefined ? subject : draft?.subject || '')
    .replaceAll('#EN_ATTENTE', `#${displayId}`);

  let replyId = inReplyToGraphMessageId || draft?.inReplyToGraphMessageId || null;
  let convId = conversationId || draft?.outlookConversationId || null;
  let replyHeader = inReplyTo || null;
  // CC effectif : explicite (même vide = choix de l'appelant) → brouillon.
  // ⚠️ Le repli sur le message entrant est TOUJOURS évalué ci-dessous (fusion), car les CC
  // pertinents sont ceux de la DEMANDE D'ORIGINE, pas ceux du dernier email du fil (un
  // brouillon de relance stocke les CC du message de relance, souvent vide).
  let effectiveCc = Array.isArray(cc) ? cc : (Array.isArray(draft?.ccRecipients) ? draft.ccRecipients : []);
  // Destinataires « To » additionnels : la liste To du message d'origine (celle du brouillon
  // si elle a été capturée, sinon celle du premier message entrant) — c'est là que vivent les
  // adresses des BOÎTES DE DIFFUSION par lesquelles la demande est arrivée. Une réponse « Répondre
  // à tous » doit remettre le groupe dans la boucle, sinon le canal (ex. hotline@…) ne voit
  // jamais la réponse. Le destinataire principal reste `to` (l'expéditeur d'origine).
  let extraTo = Array.isArray(draft?.recipients) ? draft.recipients : null;

  const needFirstInbound = !!effectiveTicketId && (!replyId || !extraTo);
  const lastInbound = needFirstInbound || !!effectiveTicketId
    ? await prisma.ticketMessage.findFirst({
        where: { ticketId: effectiveTicketId, direction: 'INBOUND', outlookMessageId: { not: null } },
        orderBy: { timestamp: 'desc' },
        select: { outlookMessageId: true, ccRecipients: true, recipients: true, conversationId: true, internetMessageId: true },
      })
    : null;
  // Premier message entrant = la demande d'origine : source de vérité des CC et de la liste To
  // (boîtes de diffusion comprises) — le dernier message entrant ne porte que le fil récent.
  const firstInbound = effectiveTicketId
    ? await prisma.ticketMessage.findFirst({
        where: { ticketId: effectiveTicketId, direction: 'INBOUND', outlookMessageId: { not: null } },
        orderBy: { timestamp: 'asc' },
        select: { outlookMessageId: true, ccRecipients: true, recipients: true, conversationId: true, internetMessageId: true },
      })
    : null;

  if (!replyId && lastInbound) {
    replyId = lastInbound.outlookMessageId || null;
    convId = convId || lastInbound.conversationId || null;
    replyHeader = replyHeader || lastInbound.internetMessageId || null;
  }

  // Fusion des CC : CC explicites/brouillon + CC de la demande d'origine (sans doublons).
  // Le destinataire principal et la boîte support sont exclus plus bas (toNorm + filtre sendEmail).
  const ccMerge = (list) => (list || [])
    .map((a) => String(a || '').toLowerCase().trim())
    .filter(Boolean);
  const toNorm = ccMerge(Array.isArray(to) ? to : [to]);
  const seen = new Set(toNorm);
  const mergedCc = [];
  for (const addr of [...ccMerge(effectiveCc), ...ccMerge(firstInbound?.ccRecipients), ...ccMerge(lastInbound?.ccRecipients)]) {
    if (!seen.has(addr)) {
      seen.add(addr);
      mergedCc.push(addr);
    }
  }
  effectiveCc = mergedCc;

  // Fusion des To additionnels : To du brouillon (si capturé) + To de la demande d'origine,
  // en excluant tout ce qui est déjà destinataire principal ou CC (le groupe peut arriver
  // dans les deux selon la façon dont le demandeur a adressé son mail).
  const extraToMerged = [];
  for (const addr of [...ccMerge(extraTo), ...ccMerge(firstInbound?.recipients)]) {
    if (!addr || seen.has(addr)) continue;
    seen.add(addr);
    extraToMerged.push(addr);
  }
  const finalTo = Array.isArray(to) ? [...to, ...extraToMerged] : [to, ...extraToMerged];

  return sendEmail({
    ticketId: effectiveTicketId,
    to: finalTo,
    cc: effectiveCc,
    subject: finalSubject,
    bodyHtml: await wrapDraftContentForSend({ content: finalContent, ticketId: effectiveTicketId }),
    saveAsMessage: true,
    inReplyToGraphMessageId: replyId,
    conversationId: convId,
    inReplyTo: replyHeader,
  });
}

async function sendApprovalNotificationEmail({ ticketId, ticketTitle, status, priority, category, assignedToName, requesterEmail, requesterName, content, cc = [], toExtra = [], inReplyToGraphMessageId = null, conversationId = null, inReplyTo = null }) {
  const settings = await getSystemSettings();
  if (settings.emailApprovalEnabled === false) return null;
  const frontendUrl = resolveFrontendUrl(settings);
  const ticketLink = `${frontendUrl}/tickets/${ticketId}`;
  const signature = await getEmailSignature();
  const tpl = await resolveTemplate('approval', {
    ticketId, subject: ticketTitle, toName: requesterName,
    priority, category: category ?? '', assignedToName: assignedToName ?? '',
  });
  const subject = tpl.subject || `[Ticket #${ticketId}] Prise en compte — ${ticketTitle}`;
  const bodyHtml = buildApprovalNotificationHtml({ requesterName, ticketId, ticketTitle, status, priority, category, assignedToName, content, signature, ticketLink, customMessage: tpl.message || undefined });

  // Sémantique « Répondre à tous » : derrière le demandeur, on remet la liste To d'origine
  // (boîtes de diffusion comprises) — sans doublon avec le demandeur ni avec les CC.
  const seen = new Set([String(requesterEmail || '').toLowerCase().trim()]);
  const ccNorm = (cc || []).map((a) => String(a || '').toLowerCase().trim()).filter(Boolean);
  ccNorm.forEach((a) => seen.add(a));
  const approvalTo = [requesterEmail];
  for (const addr of (Array.isArray(toExtra) ? toExtra : [])) {
    const norm = String(addr || '').toLowerCase().trim();
    if (norm && !seen.has(norm)) {
      seen.add(norm);
      approvalTo.push(addr);
    }
  }

  return sendEmail({ ticketId, to: approvalTo, cc, subject, bodyHtml, saveAsMessage: true, inReplyToGraphMessageId, conversationId, inReplyTo });
}

// ── Template : Résolution ticket ─────────────────────────────────────────────
// Envoie un email au demandeur 10 minutes après la résolution (comme GLPI)
function buildResolvedNotificationHtml({ requesterName, ticketId, ticketTitle, priority, category, assignedToName, content, signature, ticketLink, customMessage }) {
  const priorityLabel = { P1: 'Critique', P2: 'Haute', P3: 'Moyenne', P4: 'Basse' }[priority] || priority;
  const priorityColor = { P1: '#dc2626', P2: '#d97706', P3: '#2563eb', P4: '#16a34a' }[priority] || '#666';
  return buildEmailLayout({
    headerTitle: 'Votre demande a été résolue',
    headerSubtitle: `Ticket #${ticketId}`,
    signature,
    children: `
<p style="margin:0 0 12px">Bonjour ${requesterName || ''},</p>
${customMessage || `<p style="margin:0 0 12px">Votre demande a été <strong style="color:#2563eb">résolue</strong> par notre équipe support.</p>`}
${buildStyledTable([
  { label: 'Numéro de ticket', value: `<strong>#${ticketId}</strong>` },
  { label: 'Sujet', value: `<strong>${ticketTitle}</strong>` },
  { label: 'Statut', value: `<strong style="color:#2563eb">Résolu</strong>` },
  category ? { label: 'Catégorie', value: category } : null,
  { label: 'Priorité', value: `<strong style="color:${priorityColor}">${priorityLabel}</strong>` },
  assignedToName ? { label: 'Technicien', value: assignedToName } : null,
  content ? { label: 'Description', value: `${content.substring(0, 500)}${content.length > 500 ? '…' : ''}`, preWrap: true } : null,
].filter(Boolean))}
<p style="margin:0 0 12px">Si vous pensez que le problème n'est pas entièrement résolu, vous pouvez rouvrir le ticket depuis le portail.</p>
${buildActionLink(ticketLink, 'Voir mon ticket')}`,
  });
}

async function sendResolvedNotificationEmail({ ticketId, ticketTitle, priority, category, assignedToName, requesterEmail, requesterName, content }) {
  const settings = await getSystemSettings();
  if (settings.emailResolvedEnabled === false) return null;
  const frontendUrl = resolveFrontendUrl(settings);
  const ticketLink = `${frontendUrl}/tickets/${ticketId}`;
  const signature = await getEmailSignature();
  const tpl = await resolveTemplate('resolved', {
    ticketId, subject: ticketTitle, toName: requesterName,
    priority, category: category ?? '', assignedToName: assignedToName ?? '',
  });
  const subject = tpl.subject || `[Ticket #${ticketId}] Résolu — ${ticketTitle}`;
  const bodyHtml = buildResolvedNotificationHtml({ requesterName, ticketId, ticketTitle, priority, category, assignedToName, content, signature, ticketLink, customMessage: tpl.message || undefined });

  // Résolution : DANS le fil du demandeur (sinon la résolution arrive comme une
  // conversation Outlook séparée, après les réponses IA du même ticket).
  return sendRequesterFacingEmail({ ticketId, to: requesterEmail, subject, bodyHtml });
}

// ── Template : Notification création de ticket ───────────────────────────────
function buildTicketCreationNotificationHtml({ displayId, ticketTitle, requesterName, requesterEmail, category, priority, locationName, content, signature, ticketLink }) {
  const PRIORITY_LABEL = { P1: 'Critique', P2: 'Haute', P3: 'Moyenne', P4: 'Basse' };
  return buildEmailLayout({
    headerTitle: 'Nouveau ticket créé',
    headerSubtitle: `Ticket #${displayId}`,
    signature,
    children: `
<p style="margin:0 0 12px">Bonjour,</p>
<p style="margin:0 0 12px">Un nouveau ticket vient d'être créé par un demandeur.</p>
${buildStyledTable([
  { label: 'Numéro de ticket', value: `<strong>#${displayId}</strong>` },
  { label: 'Sujet', value: `<strong>${ticketTitle}</strong>` },
  { label: 'Demandeur', value: `${requesterName || 'Inconnu'}${requesterEmail ? ` (${requesterEmail})` : ''}` },
  category ? { label: 'Catégorie', value: category } : null,
  priority ? { label: 'Priorité', value: PRIORITY_LABEL[priority] || priority } : null,
  locationName ? { label: 'Lieu', value: locationName } : null,
  content ? { label: 'Description', value: `${content.substring(0, 500)}${content.length > 500 ? '…' : ''}`, preWrap: true } : null,
].filter(Boolean))}
${buildActionLink(ticketLink, 'Voir le ticket')}`,
  });
}

// Notifie les boîtes mail configurées (SystemSettings.ticketCreationEmailRecipients) quand un
// ticket est créé par un demandeur. Désactivable via ticketCreationEmailEnabled ; best-effort :
// un échec d'envoi ne doit jamais faire échouer la création du ticket.
async function sendTicketCreationNotification(ticket) {
  try {
    const settings = await getSystemSettings();
    if (settings.ticketCreationEmailEnabled === false) return null;

    const recipients = (settings.ticketCreationEmailRecipients || []).filter(Boolean);
    if (recipients.length === 0) return null;

    const requester = ticket.requester
      ? ticket.requester
      : ticket.requesterId
        ? await prisma.user.findUnique({ where: { id: ticket.requesterId }, select: { fullName: true, email: true } })
        : null;

    const displayId = ticket.glpiTicketId || ticket.id || 'N/A';
    const subject = `[Ticket #${displayId}] ${ticket.title || 'Nouveau ticket'}`;
    const signature = await getEmailSignature();
    const frontendUrl = resolveFrontendUrl(settings);
    const ticketLink = `${frontendUrl}/tickets/${ticket.id}`;

    const content = (ticket.content || '').replace(/<[^>]+>/g, ' ').trim();

    const bodyHtml = buildTicketCreationNotificationHtml({
      displayId,
      ticketTitle: ticket.title || '',
      requesterName: requester?.fullName,
      requesterEmail: requester?.email,
      category: ticket.category,
      priority: ticket.priority,
      locationName: ticket.locationName,
      content,
      signature,
      ticketLink,
    });

    await sendEmail({ ticketId: ticket.id, to: recipients, subject, bodyHtml, saveAsMessage: false });
    return { sent: true, recipients };
  } catch (err) {
    console.error('[emailSender] Notification création ticket échouée:', err.message);
    return null;
  }
}

// ── Template : Révision humaine requise ─────────────────────────────────────
function buildNeedsHumanReviewNotificationHtml({ senderEmail, senderName, subject, category, priority, confidence, reason, aiSummary, signature, inboxLink, customMessage }) {
  return buildEmailLayout({
    headerTitle: 'Révision humaine requise',
    headerSubtitle: 'Email nécessitant une validation',
    signature,
    children: `
<p style="margin:0 0 12px">Bonjour,</p>
${customMessage || `<p style="margin:0 0 12px">Un email entrant nécessite une <strong style="color:#f59e0b">révision humaine</strong>. L'IA n'a pas pu traiter automatiquement ce message.</p>`}
${buildStyledTable([
  { label: 'Expéditeur', value: senderName ? `${senderName} (${senderEmail})` : (senderEmail || 'Inconnu') },
  { label: 'Sujet', value: `<strong>${subject || 'Sans objet'}</strong>` },
  category ? { label: 'Catégorie IA', value: category } : null,
  priority ? { label: 'Priorité IA', value: priority } : null,
  confidence != null ? { label: 'Confiance IA', value: `${Math.round(confidence * 100)}%` } : null,
  reason ? { label: 'Raison', value: reason } : null,
  aiSummary ? { label: 'Résumé IA', value: aiSummary, preWrap: true } : null,
].filter(Boolean))}
${buildActionLink(inboxLink, 'Ouvrir l\'Inbox')}`,
  });
}

// Notifie les destinataires configurés (SystemSettings.needsHumanReviewRecipients) quand un email
// entrant est marqué NEEDS_REVIEW (confiance IA faible, spam ambigu, etc.). Désactivable via
// needsHumanReviewNotificationEnabled ; best-effort : un échec d'envoi ne doit jamais bloquer le pipeline.
async function sendNeedsHumanReviewNotification({ incomingEmailId, senderEmail, senderName, subject, category, priority, confidence, reason, aiSummary }) {
  try {
    const settings = await getSystemSettings();
    if (settings.needsHumanReviewNotificationEnabled === false) return null;

    const recipients = (settings.needsHumanReviewRecipients || []).filter(Boolean);
    if (recipients.length === 0) return null;

    const frontendUrl = resolveFrontendUrl(settings);
    const inboxLink = `${frontendUrl}/inbox`;
    const signature = await getEmailSignature();

    const displayReason = {
      'SPAM': 'Email classé comme spam',
      'INFORMATION': 'Email d\'information sans action requise',
      'NEEDS_REVIEW': 'Confiance IA insuffisante',
      'AMBIGUOUS': 'Décision ambiguë',
    }[reason] || reason || 'Révision requise';

    const subjectLine = `[Révision requise] ${subject || 'Email sans objet'}`;
    const tpl = await resolveTemplate('needs_human_review', {
      subject: subject || 'Email sans objet', category: category ?? '',
      priority: priority ?? '', reason: displayReason,
    });
    const bodyHtml = buildNeedsHumanReviewNotificationHtml({
      senderEmail, senderName, subject, category, priority, confidence,
      reason: displayReason, aiSummary, signature, inboxLink,
      customMessage: tpl.message || undefined,
    });

    await sendEmail({ to: recipients, subject: tpl.subject || subjectLine, bodyHtml, saveAsMessage: false });
    return { sent: true, recipients };
  } catch (err) {
    console.error('[emailSender] Notification révision humaine échouée:', err.message);
    return null;
  }
}

// ── Template : Réouverture de ticket ─────────────────────────────────────────
function buildReopenNotificationHtml({ technicianName, glpiTicketId, ticketId, ticketTitle, priority, category, requesterName, signature, ticketLink }) {
  const displayId = glpiTicketId || ticketId || 'N/A';
  const priorityLabel = buildPriorityLabel(priority);
  const priorityColor = buildPriorityColor(priority);
  return buildEmailLayout({
    headerTitle: 'Ticket rouvert',
    headerSubtitle: `Ticket #${displayId}`,
    signature,
    children: `
<p style="margin:0 0 12px">Bonjour ${technicianName || ''},</p>
<p style="margin:0 0 12px">Le ticket <strong>#${displayId} — ${ticketTitle}</strong> a été <strong>rouvert</strong> par ${requesterName || 'le demandeur'}.</p>
<p style="margin:0 0 12px">Le demandeur a répondu à l'email de résolution — le problème semble toujours présent.</p>
${buildStyledTable([
  { label: 'Numéro de ticket', value: `<strong>#${displayId}</strong>` },
  { label: 'Sujet', value: ticketTitle },
  { label: 'Demandeur', value: requesterName || '—' },
  category ? { label: 'Catégorie', value: category } : null,
  { label: 'Priorité', value: `<strong style="color:${priorityColor}">${priorityLabel}</strong>` },
  { label: 'Nouveau statut', value: '<strong style="color:#2563eb">Réouvert</strong>' },
].filter(Boolean))}
${buildActionLink(ticketLink, 'Reprendre le ticket')}
<p style="margin:0 0 12px;color:#6b7280;font-size:12px">Connectez-vous pour prendre en charge le ticket et répondre au demandeur.</p>`,
  });
}

// ── Template : Mention dans un suivi ─────────────────────────────────────────
function buildFollowupMentionHtml({ recipientName, ticketId, ticketTitle, followupContent, followupAuthor, signature, ticketLink }) {
  // Le contenu du suivi contient des <span class="mention">@Nom</span> — en email on inline le style
  // (les clients mail ignorent les classes externes). On garde le HTML sanitizé mais on remplace
  // la pastille par un style email-safe (Flat, Calm Blue).
  let safeContent = followupContent || '';
  // Inline-style pour les mentions : pastille bleu clair lisible sur fond blanc
  safeContent = safeContent.replace(
    /<span[^>]*class="mention"[^>]*>(.*?)<\/span>/gi,
    '<span style="display:inline-block;padding:2px 10px;border-radius:9999px;background:#DBEAFE;border:1px solid #93C5FD;color:#1E40AF;font-weight:700;font-size:13px;line-height:1.4;white-space:nowrap;">$1</span>'
  );
  // Fallback si le span avait data-mention-id mais pas class (compat)
  safeContent = safeContent.replace(
    /<span[^>]*data-mention-id[^>]*>(.*?)<\/span>/gi,
    '<span style="display:inline-block;padding:2px 10px;border-radius:9999px;background:#DBEAFE;border:1px solid #93C5FD;color:#1E40AF;font-weight:700;font-size:13px;line-height:1.4;white-space:nowrap;">$1</span>'
  );
  const textFallback = safeContent.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  return buildEmailLayout({
    headerTitle: 'Vous avez été mentionné dans un suivi',
    headerSubtitle: `Ticket #${ticketId} — ${ticketTitle}`,
    signature,
    children: `
<p style="margin:0 0 12px">Bonjour ${recipientName || ''},</p>
<p style="margin:0 0 12px"><strong style="color:#2563EB">${followupAuthor || 'Un utilisateur'}</strong> vous a mentionné <span style="display:inline-block;padding:1px 8px;border-radius:9999px;background:#EFF6FF;border:1px solid #BFDBFE;color:#1E40AF;font-weight:700;font-size:12px;">@${recipientName || ''}</span> dans un suivi du ticket <strong>#${ticketId}</strong> :</p>
${buildStyledTable([
  { label: 'Ticket', value: `<strong>#${ticketId} — ${ticketTitle}</strong>` },
  { label: 'Auteur', value: followupAuthor || '—' },
])}
<div style="margin:16px 0;padding:16px;background:linear-gradient(135deg,#EFF6FF 0%,#F8FAFC 100%);border:1px solid #DBEAFE;border-radius:12px;font-size:14px;line-height:1.6;color:#1E293B;box-shadow:0 1px 3px rgba(37,99,235,0.06);">
  <div style="display:flex;align-items:center;gap:8px;margin-bottom:10px;padding-bottom:10px;border-bottom:1px solid #DBEAFE;">
    <span style="width:28px;height:28px;border-radius:8px;background:#2563EB;display:inline-flex;align-items:center;justify-content:center;color:white;font-weight:800;font-size:12px;">@</span>
    <span style="font-weight:700;color:#1E40AF;font-size:12px;letter-spacing:0.04em;text-transform:uppercase;">Suivi</span>
    <span style="margin-left:auto;font-size:11px;color:#64748B;">Ticket #${ticketId}</span>
  </div>
  ${safeContent || `<p style="margin:0">${textFallback}</p>`}
</div>
${buildActionLink(ticketLink, 'Voir le ticket')}
<p style="margin:12px 0 0;color:#64748B;font-size:11px;line-height:1.5;background:#F8FAFC;border:1px solid #E2E8F0;border-radius:8px;padding:10px 12px;">💡 Vous recevez cet email car vous avez été mentionné avec <strong style="color:#2563EB">@${recipientName || ''}</strong> dans le suivi. Répondez au ticket pour continuer la discussion.</p>`,
  });
}

async function sendFollowupMentionEmail({ ticketId, ticketTitle, followupContent, followupAuthor, recipientEmail, recipientName }) {
  const settings = await getSystemSettings();
  const frontendUrl = resolveFrontendUrl(settings);
  const ticketLink = `${frontendUrl}/tickets/${ticketId}`;
  const signature = await getEmailSignature();
  const subject = `[Ticket #${ticketId}] Vous avez été mentionné — ${ticketTitle}`;
  const bodyHtml = buildFollowupMentionHtml({ recipientName, ticketId, ticketTitle, followupContent, followupAuthor, signature, ticketLink });
  return sendEmail({ ticketId, to: recipientEmail, subject, bodyHtml, saveAsMessage: false });
}

// Notifie le technicien assigné qu'un ticket résolu/fermé a été rouvert par le demandeur.
async function sendReopenNotificationEmail({ ticketId, glpiTicketId, ticketTitle, priority, category, technicianEmail, technicianName, requesterName }) {
  const settings = await getSystemSettings();
  if (settings.emailStatusChangeEnabled === false) return null;
  const displayId = glpiTicketId || ticketId || 'N/A';
  const subject = `[Réouvert] Ticket #${displayId} — ${ticketTitle}`;
  const signature = await getEmailSignature();
  const frontendUrl = resolveFrontendUrl(settings);
  const ticketLink = `${frontendUrl}/tickets/${ticketId}`;
  const bodyHtml = buildReopenNotificationHtml({ technicianName, glpiTicketId, ticketId, ticketTitle, priority, category, requesterName, signature, ticketLink });

  return sendEmail({ ticketId, to: technicianEmail, subject, bodyHtml, saveAsMessage: false });
}

// Enveloppe idempotente de l'envoi d'un brouillon IA : un double clic, un retry réseau ou
// un crash entre l'envoi SMTP/Graph et la mise à jour du statut du brouillon ne peut pas
// produire un second envoi. La clé est l'identifiant du brouillon, le hash couvre le contenu.
async function sendAiDraftEmail(options = {}) {
  const draftId = options?.draft?.id;
  if (!draftId) return sendAiDraftEmailCore(options);

  const { value } = await runIdempotent(
    {
      scope: 'ai-draft-send',
      key: draftId,
      payload: {
        to: options.to || options.draft?.recipientEmail || null,
        cc: Array.isArray(options.cc) ? options.cc : null,
        subject: options.subject ?? options.draft?.subject ?? null,
        content: options.content ?? options.draft?.proposedContent ?? null,
      },
    },
    () => sendAiDraftEmailCore(options)
  );
  return value;
}


module.exports = {
  sendEmail,
  sendEmailViaSmtp,
  getActiveEmailAccount,
  sendAcknowledgement,
  sendKnownIncidentNotification,
  notifyMajorIncidentResolved,
  sendDraftPendingReminderEmail,
  sendPasswordResetLinkEmail,
  sendTemporaryPasswordEmail,
  sendAssignmentNotificationEmail,
  sendHotlineApprovalReminderEmail,
  sendSlaBreachEmail,
  sendTechnicianReminderEmail,
  sendTechnicianReminderDigestEmail,
  sendDueDateEmail,
  sendEscalationEmail,
  sendRequesterEscalationEmail,
  sendTicketStatusNotification,
  sendApprovalNotificationEmail,
  sendResolvedNotificationEmail,
  sendTicketCreationNotification,
  sendNeedsHumanReviewNotification,
  buildActionLink,
  buildEmailLayout,
  buildAcknowledgementHtml,
  buildReminderHtml,
  buildKnownIncidentNotificationHtml,
  buildMajorIncidentResolvedHtml,
  buildAssignmentNotificationHtml,
  buildSlaBreachHtml,
  buildTechnicianReminderHtml,
  buildTechnicianReminderDigestHtml,
  buildDueDateHtml,
  buildStatusChangeHtml,
  buildEscalationEmailHtml,
  buildRequesterEscalationEmailHtml,
  buildDraftPendingReminderHtml,
  buildHotlineApprovalReminderHtml,
  buildApprovalNotificationHtml,
  buildResolvedNotificationHtml,
  buildNeedsHumanReviewNotificationHtml,
  buildTicketCreationNotificationHtml,
  buildReopenNotificationHtml,
  buildFollowupMentionHtml,
  sendReopenNotificationEmail,
  sendFollowupMentionEmail,
  getEmailSignature,
  wrapDraftContentForSend,
  sendAiDraftEmail,
  // Helpers accusé de réception (variante horaires / hors horaires)
  isWithinBusinessHours,
  pickAcknowledgementMessage,
  DEFAULT_ACKNOWLEDGEMENT_OFF_HOURS_MESSAGE,
};