jest.mock('../prismaClient', () => ({
  emailAccount: { findFirst: jest.fn(), findUnique: jest.fn(), findMany: jest.fn() },
  ticket: { findUnique: jest.fn(), updateMany: jest.fn() },
  ticketMessage: { findFirst: jest.fn(), create: jest.fn(), updateMany: jest.fn() },
}));
jest.mock('../utils/graphClient', () => ({ graphFetch: jest.fn() }));
jest.mock('fs');
jest.mock('./systemSettings', () => ({
  getSystemSettings: jest.fn().mockResolvedValue({ emailApprovalEnabled: true, signatureLogoUrl: null }),
  resolveFrontendUrl: jest.fn(() => 'http://localhost:3000'),
}));
jest.mock('./ticketEvent', () => ({ logEvent: jest.fn().mockResolvedValue(undefined) }));
jest.mock('./emailSummaryGenerator', () => ({ generateEmailSummary: jest.fn().mockResolvedValue(null) }));
jest.mock('nodemailer', () => ({ createTransport: jest.fn(() => ({ sendMail: jest.fn(), verify: jest.fn() })) }));

const prisma = require('../prismaClient');
const nodemailer = require('nodemailer');
const fs = require('fs');
const { graphFetch } = require('../utils/graphClient');
const { getSystemSettings } = require('./systemSettings');
const {
  buildAcknowledgementHtml, buildKnownIncidentNotificationHtml, sendAiDraftEmail,
  sendTicketStatusNotification, sendResolvedNotificationEmail,
} = require('./emailSender');

describe('buildAcknowledgementHtml', () => {
  it('utilise le message par défaut quand customMessage est vide', () => {
    const html = buildAcknowledgementHtml({ toName: 'Jean', glpiTicketId: 1, originalSubject: 'Test' });
    expect(html).toContain('Nous avons bien reçu votre demande de support');
  });

  it('remplace les placeholders {ticketId}, {subject} et {toName} dans le message personnalisé', () => {
    const html = buildAcknowledgementHtml({
      toName: 'Jean',
      glpiTicketId: 42,
      originalSubject: 'Imprimante',
      customMessage: 'Merci {toName}, votre ticket {ticketId} sur "{subject}" est pris en charge.',
    });
    expect(html).toContain('Merci Jean, votre ticket 42 sur "Imprimante" est pris en charge.');
  });

  it("n'affiche plus de ligne de délai estimé (supprimée explicitement)", () => {
    const html = buildAcknowledgementHtml({ toName: 'Jean', glpiTicketId: 1, originalSubject: 'Test' });
    expect(html).not.toMatch(/délai estimé/i);
  });

  it('insère la signature fournie telle quelle', () => {
    const html = buildAcknowledgementHtml({
      toName: 'Jean',
      glpiTicketId: 1,
      originalSubject: 'Test',
      signature: '<div>Ma signature perso</div>',
    });
    expect(html).toContain('Ma signature perso');
  });

  it('retombe sur la signature par défaut si aucune signature fournie', () => {
    const html = buildAcknowledgementHtml({ toName: 'Jean', glpiTicketId: 1, originalSubject: 'Test' });
    expect(html).toContain('Cordialement');
  });

  it('masque le bloc numéro de ticket quand withTicketBlock est false', () => {
    const html = buildAcknowledgementHtml({ toName: 'Jean', glpiTicketId: 1, originalSubject: 'Test', withTicketBlock: false });
    expect(html).not.toContain('Numéro de ticket');
    expect(html).not.toContain('Suivre mon ticket');
    expect(html).toContain('Accusé de réception');
  });

  it('masque le bloc ticket quand aucun identifiant n\'est fourni', () => {
    const html = buildAcknowledgementHtml({ toName: 'Jean', originalSubject: 'Test' });
    expect(html).not.toContain('Numéro de ticket');
    expect(html).toContain('Accusé de réception');
  });
});

describe('isWithinBusinessHours', () => {
  const { isWithinBusinessHours } = require('./emailSender');

  // Mardi 13:10 UTC = 13:10 à Abidjan (UTC+0) → dans les horaires 8h-17h lun-ven
  const mardiApresMidi = new Date('2026-09-29T13:10:00Z');
  // Mardi 18:30 UTC = 18:30 à Abidjan → hors horaires
  const mardiSoir = new Date('2026-09-29T18:30:00Z');
  // Dimanche 10:00 UTC = dimanche à Abidjan → hors horaires
  const dimanche = new Date('2026-09-27T10:00:00Z');

  it('considère un jour ouvré dans la plage comme dans les horaires', () => {
    expect(isWithinBusinessHours(mardiApresMidi, { days: [1, 2, 3, 4, 5], startTime: '08:00', endTime: '17:00' })).toBe(true);
  });

  it('considère le soir comme hors horaires', () => {
    expect(isWithinBusinessHours(mardiSoir, { days: [1, 2, 3, 4, 5], startTime: '08:00', endTime: '17:00' })).toBe(false);
  });

  it('considère le week-end comme hors horaires', () => {
    expect(isWithinBusinessHours(dimanche, { days: [1, 2, 3, 4, 5], startTime: '08:00', endTime: '17:00' })).toBe(false);
  });

  it('accepte une plage incluant le dimanche quand configurée', () => {
    expect(isWithinBusinessHours(dimanche, { days: [0, 1, 2, 3, 4, 5, 6], startTime: '08:00', endTime: '17:00' })).toBe(true);
  });

  it('considère une config invalide comme dans les horaires (fallback sûr)', () => {
    expect(isWithinBusinessHours(mardiSoir, { days: 'nonsense', startTime: 'x', endTime: 'y' })).toBe(true);
  });
});

describe('pickAcknowledgementMessage', () => {
  const { pickAcknowledgementMessage, DEFAULT_ACKNOWLEDGEMENT_OFF_HOURS_MESSAGE } = require('./emailSender');

  // Mardi 18:30 UTC = hors horaires 8h-17h lun-ven (Abidjan) ; mardi 13:10 = dans les horaires
  const dansHoraires = new Date('2026-09-29T13:10:00Z');
  const horsHoraires = new Date('2026-09-29T18:30:00Z');
  // Forme identique à un enregistrement SystemSettings réel
  const base = { acknowledgementBusinessDays: [1, 2, 3, 4, 5], acknowledgementBusinessStartTime: '08:00', acknowledgementBusinessEndTime: '17:00' };

  it('prend le message standard pendant les horaires', () => {
    const { message, offHours } = pickAcknowledgementMessage({ acknowledgementMessage: 'MSG_JOUR', acknowledgementOffHoursMessage: 'MSG_SOIR', ...base }, dansHoraires);
    expect(message).toBe('MSG_JOUR');
    expect(offHours).toBe(false);
  });

  it('prend la variante hors horaires en dehors de la plage', () => {
    const { message, offHours } = pickAcknowledgementMessage({ acknowledgementMessage: 'MSG_JOUR', acknowledgementOffHoursMessage: 'MSG_SOIR', ...base }, horsHoraires);
    expect(message).toBe('MSG_SOIR');
    expect(offHours).toBe(true);
  });

  it('retombe sur le défaut hors horaires si la variante est vide', () => {
    const { message } = pickAcknowledgementMessage({ acknowledgementMessage: 'MSG_JOUR', ...base }, horsHoraires);
    expect(message).toBe(DEFAULT_ACKNOWLEDGEMENT_OFF_HOURS_MESSAGE);
  });

  it('ignore la variante horaire quand acknowledgementBusinessHoursEnabled est false', () => {
    const { message, offHours } = pickAcknowledgementMessage({ acknowledgementMessage: 'MSG_JOUR', acknowledgementOffHoursMessage: 'MSG_SOIR', acknowledgementBusinessHoursEnabled: false, ...base }, horsHoraires);
    expect(message).toBe('MSG_JOUR');
    expect(offHours).toBe(false);
  });
});

describe('buildKnownIncidentNotificationHtml', () => {
  it('mentionne le nombre de sites impactés', () => {
    const html = buildKnownIncidentNotificationHtml({
      toName: 'Jean',
      glpiTicketId: 1,
      originalSubject: 'Panne réseau',
      isMajor: false,
      impactedCount: 3,
    });
    expect(html).toContain('3');
  });

  it('ajoute la mention "incident majeur" uniquement si isMajor est vrai', () => {
    const minor = buildKnownIncidentNotificationHtml({
      toName: 'Jean', glpiTicketId: 1, originalSubject: 'Panne', isMajor: false, impactedCount: 1,
    });
    const major = buildKnownIncidentNotificationHtml({
      toName: 'Jean', glpiTicketId: 1, originalSubject: 'Panne', isMajor: true, impactedCount: 5,
    });
    expect(minor).not.toMatch(/incident majeur/i);
    expect(major).toMatch(/incident majeur/i);
  });
});

describe('sendAiDraftEmail — envoi unifié des brouillons IA', () => {
  // Prépare le chemin Outlook réel de sendEmail (createReply/PATCH/send) sur des mocks Graph
  const setupOutlook = () => {
    prisma.emailAccount.findFirst.mockResolvedValue({ provider: 'OUTLOOK', emailAddress: 'support@prosuma.ci', refreshToken: 'r' });
    prisma.ticket.findUnique.mockResolvedValue({ status: 'APPROVED' });
    prisma.ticketMessage.create.mockResolvedValue({});
    graphFetch.mockImplementation(async (_account, p) => {
      if (String(p).includes('/createReply')) return { id: 'draft-1' };
      return { internetMessageId: '<sent@prosuma.ci>' };
    });
  };
  const findGraphCall = (path) => graphFetch.mock.calls.find(([_, p]) => String(p) === path);
  const parseBody = (call) => JSON.parse(call[2].body);

  beforeEach(() => {
    jest.clearAllMocks();
    setupOutlook();
  });

  it('résout #EN_ATTENTE dans le sujet, enveloppe le contenu brut avec la signature, garde les CC du brouillon', async () => {
    prisma.ticketMessage.findFirst.mockResolvedValue(null);
    await sendAiDraftEmail({
      ticketId: 42,
      draft: { ticketId: 42, subject: '[Ticket #EN_ATTENTE] Re: Panne', proposedContent: '<p>Bonjour, voici la réponse.</p>', ccRecipients: ['copie@ex.com'] },
      to: 'demandeur@ex.com',
    });
    const newMsg = findGraphCall('/me/messages');
    expect(newMsg).toBeTruthy(); // pas de threading → nouveau message
    const body = parseBody(newMsg);
    expect(body.subject).toBe('[Ticket #42] Re: Panne');
    expect(body.body.content).toContain('Bonjour, voici la réponse.');
    expect(body.body.content).toContain('Ticket #42'); // sous-titre du bandeau
    expect(body.ccRecipients.map((r) => r.emailAddress.address)).toEqual(['copie@ex.com']);
  });

  it('ne ré-enveloppe PAS un brouillon legacy contenant déjà le gabarit + signature', async () => {
    prisma.ticketMessage.findFirst.mockResolvedValue(null);
    const legacyHtml = '<table><tr><td style="background:#2563eb">Réponse à votre demande</td></tr><tr><td>Corps</td></tr><tr><td>Cordialement,<br>Support IT</td></tr></table>';
    await sendAiDraftEmail({
      ticketId: 7,
      draft: { ticketId: 7, subject: 'S', proposedContent: legacyHtml, ccRecipients: [] },
      to: 'a@b.c',
    });
    const newMsg = findGraphCall('/me/messages');
    expect(parseBody(newMsg).body.content).toBe(legacyHtml);
  });

  it('met en CC les personnes de la demande d\'ORIGINE (1er entrant) même si le dernier message du fil n\'en a pas', async () => {
    prisma.ticketMessage.findFirst
      .mockResolvedValueOnce({ outlookMessageId: 'AAQk-Graph-Id', ccRecipients: [], recipients: ['groupe-hotline@prosuma.ci'], conversationId: 'conv-9', internetMessageId: '<original@ex.com>' })
      .mockResolvedValueOnce({ ccRecipients: ['chef@ex.com', 'boss2@ex.com'], recipients: ['groupe-hotline@prosuma.ci'], internetMessageId: '<original@ex.com>' });
    await sendAiDraftEmail({
      ticketId: 42,
      draft: { ticketId: 42, subject: 'S', proposedContent: '<p>Corps</p>', ccRecipients: [] },
      to: 'demandeur@ex.com',
    });
    expect(findGraphCall('/me/messages/AAQk-Graph-Id/createReply')).toBeTruthy();
    const patch = findGraphCall('/me/messages/draft-1');
    const body = parseBody(patch);
    expect(body.ccRecipients.map((r) => r.emailAddress.address)).toEqual(['chef@ex.com', 'boss2@ex.com']);
    // La boîte de diffusion du message d'origine est remise en To (sémantique « Répondre à tous »)
    expect(body.toRecipients.map((r) => r.emailAddress.address).sort()).toEqual(['demandeur@ex.com', 'groupe-hotline@prosuma.ci']);
    // Le message OUTBOUND archivé porte bien le header In-Reply-To RFC
    const saved = prisma.ticketMessage.create.mock.calls[0][0].data;
    expect(saved.direction).toBe('OUTBOUND');
    expect(saved.inReplyTo).toBe('<original@ex.com>');
  });

  it('respecte un ccRecipients explicite vide, sans hériter des CC du brouillon, mais garde la liste To d\'origine (groupe)', async () => {
    prisma.ticketMessage.findFirst
      .mockResolvedValueOnce({ outlookMessageId: null, ccRecipients: [], recipients: [], conversationId: null, internetMessageId: null })
      .mockResolvedValueOnce({ ccRecipients: ['chef@ex.com'], recipients: ['groupe@prosuma.ci'], internetMessageId: null });
    await sendAiDraftEmail({
      ticketId: 42,
      draft: { ticketId: 42, subject: 'S', proposedContent: '<p>Corps</p>', ccRecipients: ['x@y.z'] },
      to: 'demandeur@ex.com',
      cc: [],
    });
    const newMsg = findGraphCall('/me/messages');
    const body = parseBody(newMsg);
    // CC explicite vide respecté (pas de x@y.z), mais la fusion avec la demande d'origine s'applique
    expect(body.ccRecipients.map((r) => r.emailAddress.address)).toEqual(['chef@ex.com']);
    expect(JSON.stringify(body)).not.toContain('x@y.z');
    // Le groupe du message d'origine est en To
    expect(body.toRecipients.map((r) => r.emailAddress.address)).toContain('groupe@prosuma.ci');
  });

  it('exclut la boîte support elle-même de la liste To (demande adressée directement à la boîte)', async () => {
    prisma.ticketMessage.findFirst.mockResolvedValue(null);
    await sendAiDraftEmail({
      ticketId: 42,
      draft: { ticketId: 42, subject: 'S', proposedContent: '<p>Corps</p>', ccRecipients: [] },
      to: 'demandeur@ex.com',
    });
    // setupOutlook() déclare support@prosuma.ci comme boîte d'envoi ; simule un To d'origine
    // contenant la boîte elle-même + le groupe → la boîte doit disparaître, pas le groupe.
    prisma.ticketMessage.findFirst.mockResolvedValue(null);
    const { sendEmail } = require('./emailSender');
    // Envoi direct via sendEmail pour tester le filtre To indépendamment du repli DB
    await sendEmail({ ticketId: 42, to: ['demandeur@ex.com', 'support@prosuma.ci'], cc: [], subject: 'T', bodyHtml: '<p>x</p>' });
    const newMsg = findGraphCall('/me/messages');
    const body = parseBody(newMsg);
    expect(body.toRecipients.map((r) => r.emailAddress.address)).toEqual(['demandeur@ex.com']);
  });
});

describe('sendEmail — routage par provider + pièces jointes', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    graphFetch.mockImplementation(async (_account, p) => {
      if (String(p).includes('/createReply')) return { id: 'draft-1' };
      return { id: 'draft-2', internetMessageId: '<sent@prosuma.ci>' };
    });
  });

  const setupOutlookAccount = () => {
    prisma.emailAccount.findFirst.mockResolvedValue({ provider: 'OUTLOOK', emailAddress: 'support@prosuma.ci', refreshToken: 'r' });
  };

  // Compte actif IMAP_SMTP : les deux recherches OUTLOOK ne retournent rien, la 3e oui.
  const setupSmtpAccount = (overrides = {}) => {
    prisma.emailAccount.findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        provider: 'IMAP_SMTP',
        label: 'SMTP Pro',
        emailAddress: 'smtp@prosuma.ci',
        smtpHost: 'mail.prosuma.ci',
        smtpPort: 587,
        username: 'smtp@prosuma.ci',
        password: 'secret',
        useTls: true,
        ...overrides,
      });
  };

  it('joint le fichier à la création Graph (fileAttachment base64) pour un compte Outlook', async () => {
    setupOutlookAccount();
    const { sendEmail } = require('./emailSender');
    const buffer = Buffer.from('PK\u0003\u0004contenu-xlsx');
    await sendEmail({
      to: 'demandeur@prosuma.ci',
      subject: 'Rapport de tickets',
      bodyHtml: '<p>rapport</p>',
      saveAsMessage: false,
      attachments: [{ filename: 'rapport_tickets.xlsx', content: buffer, contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }],
    });
    const call = graphFetch.mock.calls.find(([_, p]) => String(p) === '/me/messages');
    expect(call).toBeTruthy();
    const body = JSON.parse(call[2].body);
    expect(body.attachments).toHaveLength(1);
    expect(body.attachments[0]).toMatchObject({
      '@odata.type': '#microsoft.graph.fileAttachment',
      name: 'rapport_tickets.xlsx',
      contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      contentBytes: buffer.toString('base64'),
    });
    // Jamais de tentative SMTP pour un compte Outlook
    expect(nodemailer.createTransport).not.toHaveBeenCalled();
  });

  it('utilise nodemailer (SMTP) pour un compte IMAP_SMTP et transmet les pièces jointes', async () => {
    setupSmtpAccount();
    const sendMail = jest.fn().mockResolvedValue({ accepted: ['demandeur@prosuma.ci'] });
    nodemailer.createTransport.mockReturnValue({ sendMail });
    const { sendEmail } = require('./emailSender');
    const buffer = Buffer.from('xlsx');
    await sendEmail({
      to: 'demandeur@prosuma.ci',
      subject: 'Rapport de tickets',
      bodyHtml: '<p>rapport</p>',
      saveAsMessage: false,
      attachments: [{ filename: 'rapport.xlsx', content: buffer, contentType: 'application/octet-stream' }],
    });
    expect(nodemailer.createTransport).toHaveBeenCalledWith(expect.objectContaining({
      host: 'mail.prosuma.ci',
      port: 587,
    }));
    const mail = sendMail.mock.calls[0][0];
    expect(mail.to).toBe('demandeur@prosuma.ci');
    expect(mail.attachments).toEqual([{ filename: 'rapport.xlsx', content: buffer, contentType: 'application/octet-stream' }]);
    expect(graphFetch).not.toHaveBeenCalled();
  });

  it("refuse un compte sans hôte SMTP au lieu de retomber sur localhost:587", async () => {
    const { sendEmailViaSmtp } = require('./emailSender');
    await expect(sendEmailViaSmtp({
      to: 'a@b.c',
      subject: 'S',
      bodyHtml: '<p>x</p>',
      account: { label: 'Boîte principale', emailAddress: 'support@prosuma.ci' },
    })).rejects.toThrow(/n'a pas d'hôte SMTP configuré/);
    expect(nodemailer.createTransport).not.toHaveBeenCalled();
  });

  it('getEmailSignature référence une image cid par image de la liste (multi-images)', async () => {
    getSystemSettings.mockResolvedValueOnce({
      emailSignature: null,
      signatureLogos: [
        { url: 'http://x/uploads/signature-logo/logo-a.png', height: 60 },
        { url: 'http://x/uploads/signature-logo/logo-b.png', height: 40 },
      ],
    });
    const { getEmailSignature } = require('./emailSender');
    const signature = await getEmailSignature();
    expect(signature).toContain('cid:logo-signature"');
    expect(signature).toContain('cid:logo-signature-1"');
    expect(signature).toContain('height:60px');
    expect(signature).toContain('height:40px');
  });

  it('getEmailSignature retombe sur l\'ancien champ unique si signatureLogos est vide', async () => {
    getSystemSettings.mockResolvedValueOnce({
      emailSignature: null,
      signatureLogos: null,
      signatureLogoUrl: 'http://x/uploads/signature-logo/legacy.png',
      signatureLogoHeight: 72,
    });
    const { getEmailSignature } = require('./emailSender');
    const signature = await getEmailSignature();
    expect(signature).toContain('cid:logo-signature"');
    expect(signature).toContain('height:72px');
    expect(signature).not.toContain('cid:logo-signature-1');
  });

  it('sendEmail joint uniquement les images de signature référencées dans le corps', async () => {
    getSystemSettings.mockResolvedValueOnce({
      signatureLogos: [
        { url: 'http://x/uploads/signature-logo/logo-a.png', height: 60 },
        { url: 'http://x/uploads/signature-logo/logo-b.png', height: 40 },
      ],
    });
    const mod = require('./emailSender');
    prisma.emailAccount.findFirst.mockResolvedValue({
      provider: 'OUTLOOK', emailAddress: 'support@prosuma.ci', refreshToken: 'tok',
    });
    graphFetch
      .mockResolvedValueOnce({ id: 'MSG-1', internetMessageId: '<m@x>' }) // création du draft
      .mockResolvedValueOnce({}); // envoi
    fs.existsSync.mockReturnValue(true);
    fs.readFileSync.mockReturnValue(Buffer.from('img'));
    await mod.sendEmail({
      ticketId: 1,
      to: ['client@ext.com'],
      subject: 'S',
      bodyHtml: '<p>Bonjour</p><img src="cid:logo-signature"><img src="cid:logo-signature-1">',
      saveAsMessage: false,
    });
    const createCall = graphFetch.mock.calls.find(([, p, opts]) => String(p) === '/me/messages' && opts?.method === 'POST');
    expect(createCall).toBeTruthy();
    const payload = JSON.parse(createCall[2].body);
    const inline = (payload.attachments || []).filter((a) => a.isInline);
    expect(inline).toHaveLength(2);
    expect(inline.map((a) => a.contentId).sort()).toEqual(['logo-signature', 'logo-signature-1']);
  });

  it('sendEmail ignore les images de signature non référencées dans le corps', async () => {
    getSystemSettings.mockResolvedValueOnce({
      signatureLogos: [
        { url: 'http://x/uploads/signature-logo/logo-a.png', height: 60 },
        { url: 'http://x/uploads/signature-logo/logo-b.png', height: 40 },
      ],
    });
    const mod = require('./emailSender');
    prisma.emailAccount.findFirst.mockResolvedValue({
      provider: 'OUTLOOK', emailAddress: 'support@prosuma.ci', refreshToken: 'tok',
    });
    graphFetch
      .mockResolvedValueOnce({ id: 'MSG-2', internetMessageId: '<m2@x>' })
      .mockResolvedValueOnce({});
    fs.existsSync.mockReturnValue(true);
    fs.readFileSync.mockReturnValue(Buffer.from('img'));
    await mod.sendEmail({
      ticketId: 1,
      to: ['client@ext.com'],
      subject: 'S',
      bodyHtml: '<p>Bonjour</p>', // aucune image référencée
      saveAsMessage: false,
    });
    const createCall = graphFetch.mock.calls.find(([, p, opts]) => String(p) === '/me/messages' && opts?.method === 'POST');
    expect(createCall).toBeTruthy();
    const payload = JSON.parse(createCall[2].body);
    const inline = (payload.attachments || []).filter((a) => a.isInline);
    expect(inline).toHaveLength(0);
  });

  it("contextualise l'erreur de connexion SMTP en français avec hôte:port", async () => {
    const connErr = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:587'), { code: 'ESOCKET' });
    nodemailer.createTransport.mockReturnValue({ sendMail: jest.fn().mockRejectedValue(connErr) });
    const { sendEmailViaSmtp } = require('./emailSender');
    await expect(sendEmailViaSmtp({
      to: 'a@b.c',
      subject: 'S',
      bodyHtml: '<p>x</p>',
      account: { label: 'SMTP Pro', emailAddress: 'smtp@prosuma.ci', smtpHost: 'mail.prosuma.ci', smtpPort: 587 },
    })).rejects.toThrow(/Échec de connexion au serveur SMTP mail\.prosuma\.ci:587/);
  });

  it('pose In-Reply-To et References en SMTP (sinon Outlook ouvre une nouvelle conversation)', async () => {
    const smtpAccount = {
      id: 3, provider: 'IMAP_SMTP', label: 'SMTP', emailAddress: 'smtp@prosuma.ci',
      username: 'smtp@prosuma.ci', password: 'x', smtpHost: 'mail.prosuma.ci', smtpPort: 587, isActive: true,
    };
    prisma.emailAccount.findFirst.mockResolvedValue(smtpAccount);
    const sendMail = jest.fn().mockResolvedValue({ accepted: ['a@b.c'] });
    nodemailer.createTransport.mockReturnValue({ sendMail, verify: jest.fn() });
    const { sendEmail } = require('./emailSender');
    await sendEmail({
      to: 'a@b.c', subject: 'S', bodyHtml: '<p>x</p>', inReplyTo: '<src@ex.com>', saveAsMessage: false,
    });
    expect(sendMail.mock.calls[0][0]).toMatchObject({
      inReplyTo: '<src@ex.com>',
      references: '<src@ex.com>',
    });
  });

});

describe('sendEmail — fil de conversation Outlook', () => {
  const defaultAccount = { id: 1, provider: 'OUTLOOK', emailAddress: 'support@prosuma.ci', refreshToken: 'r', isActive: true };
  const receivingAccount = { id: 2, provider: 'OUTLOOK', emailAddress: 'hotline@prosuma.ci', refreshToken: 'r', isActive: true };
  const { sendEmail } = require('./emailSender');
  const { logEvent } = require('./ticketEvent');

  beforeEach(() => {
    jest.clearAllMocks();
    prisma.ticket.findUnique.mockResolvedValue({ status: 'OPEN', title: 'T' });
    prisma.ticketMessage.create.mockResolvedValue({ id: 1 });
    prisma.emailAccount.findMany.mockResolvedValue([]);
  });

  it('répond depuis la boîte qui a REÇU le message, pas depuis le compte par défaut', async () => {
    prisma.emailAccount.findFirst.mockResolvedValue(defaultAccount);
    prisma.emailAccount.findUnique.mockResolvedValue(receivingAccount);
    prisma.ticketMessage.findFirst.mockResolvedValue({ emailAccountId: receivingAccount.id });
    graphFetch.mockImplementation(async (_account, p) => {
      if (String(p).includes('/createReply')) return { id: 'draft-2' };
      return {};
    });

    await sendEmail({
      ticketId: 5, to: 'demandeur@ex.com', subject: 'S', bodyHtml: '<p>x</p>',
      inReplyToGraphMessageId: 'AAQk-src',
    });

    const replyCall = graphFetch.mock.calls.find(([, p]) => String(p).includes('/createReply'));
    expect(replyCall[0]).toBe(receivingAccount);
    const saved = prisma.ticketMessage.create.mock.calls[0][0].data;
    expect(saved.sender).toBe('hotline@prosuma.ci');
    expect(saved.direction).toBe('OUTBOUND');
  });

  it("réessaie sur une autre boîte quand /createReply renvoie 404, au lieu d'ouvrir une nouvelle conversation", async () => {
    prisma.emailAccount.findFirst.mockResolvedValue(defaultAccount);
    prisma.emailAccount.findUnique.mockResolvedValue(null); // ticket antérieur : aucune boîte mémorisée
    prisma.emailAccount.findMany.mockResolvedValue([defaultAccount, receivingAccount]);
    prisma.ticketMessage.findFirst.mockResolvedValue(null);
    graphFetch.mockImplementation(async (account, p) => {
      if (String(p).includes('/createReply')) {
        if (account.id === defaultAccount.id) {
          throw new Error('Erreur Graph API (404) sur /me/messages/AAQk-src/createReply : {}');
        }
        return { id: 'draft-other' };
      }
      return {};
    });

    await sendEmail({
      ticketId: 5, to: 'demandeur@ex.com', subject: 'S', bodyHtml: '<p>x</p>',
      inReplyToGraphMessageId: 'AAQk-src',
    });

    const replyCalls = graphFetch.mock.calls.filter(([, p]) => String(p).includes('/createReply'));
    expect(replyCalls).toHaveLength(2);
    expect(replyCalls[1][0]).toBe(receivingAccount);
    // Aucun message neuf : le fil est conservé
    expect(graphFetch.mock.calls.some(([, p, o]) => String(p) === '/me/messages' && o?.method === 'POST')).toBe(false);
    // Auto-réparation : la boîte trouvée est mémorisée sur le message entrant
    expect(prisma.ticketMessage.updateMany).toHaveBeenCalledWith({
      where: {
        ticketId: 5,
        direction: 'INBOUND',
        outlookMessageId: 'AAQk-src',
        emailAccountId: null,
      },
      data: { emailAccountId: receivingAccount.id },
    });
  });

  it('trace NEW_MESSAGE quand aucun fil exploitable et envoie un email neuf', async () => {
    prisma.emailAccount.findFirst.mockResolvedValue(defaultAccount);
    prisma.emailAccount.findUnique.mockResolvedValue(null);
    prisma.ticketMessage.findFirst.mockResolvedValue(null);
    graphFetch.mockImplementation(async (_account, p) => {
      if (String(p).includes('/createReply')) {
        throw new Error('Erreur Graph API (404) sur /me/messages/AAQk-gone/createReply : {}');
      }
      return { id: 'new-1' };
    });

    await sendEmail({
      ticketId: 5, to: 'demandeur@ex.com', subject: 'S', bodyHtml: '<p>x</p>',
      inReplyToGraphMessageId: 'AAQk-gone',
    });

    expect(graphFetch.mock.calls.some(([, p, o]) => String(p) === '/me/messages' && o?.method === 'POST')).toBe(true);
    expect(logEvent).toHaveBeenCalledWith(5, 'EMAIL_SENT', 'SYSTEM', expect.objectContaining({ thread: 'NEW_MESSAGE' }));
  });

  it("archive l'id du message réellement envoyé (Éléments envoyés), pas celui du brouillon", async () => {
    prisma.emailAccount.findFirst.mockResolvedValue(defaultAccount);
    prisma.emailAccount.findUnique.mockResolvedValue(null);
    prisma.ticketMessage.findFirst.mockResolvedValue(null);
    graphFetch.mockImplementation(async (_account, p) => {
      if (String(p).includes('/createReply')) return { id: 'draft-1', internetMessageId: '<sent@prosuma.ci>' };
      if (String(p).includes('/sentitems/messages')) return { value: [{ id: 'AAQk-REAL' }] };
      return {};
    });

    await sendEmail({
      ticketId: 5, to: 'demandeur@ex.com', subject: 'S', bodyHtml: '<p>x</p>',
      inReplyToGraphMessageId: 'AAQk-src',
    });

    const sentLookup = graphFetch.mock.calls.find(([, p]) => String(p).includes('/sentitems/messages'));
    expect(sentLookup).toBeTruthy();
    // Filtre OData encodé pour l'URL, apostrophes doublées
    expect(String(sentLookup[1])).toContain(encodeURIComponent("internetMessageId eq '<sent@prosuma.ci>'"));

    const saved = prisma.ticketMessage.create.mock.calls[0][0].data;
    expect(saved.outlookMessageId).toBe('AAQk-REAL');
    expect(saved.internetMessageId).toBe('<sent@prosuma.ci>');
  });

  it("n'échoue pas si la recherche dans Éléments envoyés est indisponible", async () => {
    prisma.emailAccount.findFirst.mockResolvedValue(defaultAccount);
    prisma.emailAccount.findUnique.mockResolvedValue(null);
    prisma.ticketMessage.findFirst.mockResolvedValue(null);
    graphFetch.mockImplementation(async (_account, p) => {
      if (String(p).includes('/createReply')) return { id: 'draft-1', internetMessageId: '<sent@prosuma.ci>' };
      if (String(p).includes('/sentitems/messages')) throw new Error('Erreur Graph API (503) sur /me/mailFolders/sentitems/messages : {}');
      return {};
    });

    await sendEmail({
      ticketId: 5, to: 'demandeur@ex.com', subject: 'S', bodyHtml: '<p>x</p>',
      inReplyToGraphMessageId: 'AAQk-src',
    });

    // L'envoi reste un succès ; l'id est absent plutôt que périmé.
    const saved = prisma.ticketMessage.create.mock.calls[0][0].data;
    expect(saved.direction).toBe('OUTBOUND');
    expect(saved.outlookMessageId).toBeNull();
  });
});

describe('notifications demandeur — dans le fil du ticket', () => {
  const account = { id: 1, provider: 'OUTLOOK', emailAddress: 'support@prosuma.ci', refreshToken: 'r', isActive: true };
  const inbound = {
    outlookMessageId: 'AAQk-in',
    conversationId: 'conv-1',
    internetMessageId: '<in@ex.com>',
    emailAccountId: 1,
  };

  beforeEach(() => {
    jest.clearAllMocks();
    prisma.emailAccount.findFirst.mockResolvedValue(account);
    prisma.emailAccount.findUnique.mockResolvedValue(null);
    prisma.ticketMessage.findFirst.mockResolvedValue(inbound);
    prisma.ticketMessage.create.mockResolvedValue({ id: 9 });
    prisma.ticket.findUnique.mockResolvedValue({ status: 'OPEN', title: 'T' });
    graphFetch.mockImplementation(async (_account, p) => {
      if (String(p).includes('/createReply')) return { id: 'draft-9' };
      return {};
    });
  });

  it('changement de statut : réponse dans le fil, sujet RE: et message archivé', async () => {
    await sendTicketStatusNotification({
      ticketId: 42, ticketTitle: 'Panne', status: 'OPEN', priority: 'P2',
      category: 'Réseau', recipientEmail: 'demandeur@ex.com', recipientName: 'Jean',
    });

    const replyCall = graphFetch.mock.calls.find(([, p]) => String(p) === '/me/messages/AAQk-in/createReply');
    expect(replyCall).toBeTruthy();
    const patch = graphFetch.mock.calls.find(([, p]) => String(p) === '/me/messages/draft-9');
    expect(JSON.parse(patch[2].body).subject).toBe('RE: [Ticket #42] En cours (Attribué) — Panne');

    const saved = prisma.ticketMessage.create.mock.calls[0][0].data;
    expect(saved.direction).toBe('OUTBOUND');
    expect(saved.inReplyTo).toBe('<in@ex.com>');
    expect(saved.conversationId).toBe('conv-1');
  });

  it("résolution : réponse dans le fil au lieu d'une nouvelle conversation", async () => {
    await sendResolvedNotificationEmail({
      ticketId: 42, ticketTitle: 'Panne', priority: 'P2', category: 'Réseau',
      requesterEmail: 'demandeur@ex.com', requesterName: 'Jean',
    });

    const replyCall = graphFetch.mock.calls.find(([, p]) => String(p) === '/me/messages/AAQk-in/createReply');
    expect(replyCall).toBeTruthy();
    const patch = graphFetch.mock.calls.find(([, p]) => String(p) === '/me/messages/draft-9');
    expect(JSON.parse(patch[2].body).subject).toMatch(/^RE: \[Ticket #42\] Résolu/);
  });

  it("ticket sans email d'origine : email neuf, sans createReply", async () => {
    prisma.ticketMessage.findFirst.mockResolvedValue(null);
    await sendTicketStatusNotification({
      ticketId: 43, ticketTitle: 'Portail', status: 'OPEN', priority: 'P3',
      recipientEmail: 'demandeur@ex.com', recipientName: 'Awa',
    });

    expect(graphFetch.mock.calls.some(([, p]) => String(p).includes('/createReply'))).toBe(false);
    const createCall = graphFetch.mock.calls.find(([, p, o]) => String(p) === '/me/messages' && o?.method === 'POST');
    expect(createCall).toBeTruthy();
  });
});

describe('sendEmail — ancrage de fil d\'un ticket sans message entrant', () => {
  const account = { id: 1, provider: 'OUTLOOK', emailAddress: 'support@prosuma.ci', refreshToken: 'r', isActive: true };

  beforeEach(() => {
    jest.clearAllMocks();
    prisma.emailAccount.findFirst.mockResolvedValue(account);
    prisma.emailAccount.findUnique.mockResolvedValue(null);
    prisma.emailAccount.findMany.mockResolvedValue([]);
    prisma.ticketMessage.findFirst.mockResolvedValue(null);
    prisma.ticketMessage.create.mockResolvedValue({ id: 1 });
    prisma.ticket.updateMany.mockResolvedValue({ count: 1 });
  });

  it('pose l\'ancre du premier message sortant puis répond dans ce fil aux notifications suivantes', async () => {
    const ticketState = {
      id: 77, status: 'OPEN', title: 'Formulaire',
      threadOutlookMessageId: null, threadInternetMessageId: null, threadConversationId: null,
    };
    prisma.ticket.findUnique.mockImplementation(async ({ select } = {}) => {
      if (select && ('threadOutlookMessageId' in select || 'threadInternetMessageId' in select)) {
        return { ...ticketState };
      }
      return { status: ticketState.status, title: ticketState.title };
    });
    prisma.ticket.updateMany.mockImplementation(async ({ where, data }) => {
      if (where.id !== ticketState.id) return { count: 0 };
      if ('threadOutlookMessageId' in where && where.threadOutlookMessageId === null && ticketState.threadOutlookMessageId !== null) {
        return { count: 0 };
      }
      if ('threadInternetMessageId' in where && where.threadInternetMessageId === null && ticketState.threadInternetMessageId !== null) {
        return { count: 0 };
      }
      Object.assign(ticketState, data);
      return { count: 1 };
    });

    let newMessageCount = 0;
    graphFetch.mockImplementation(async (_account, path, opts = {}) => {
      const p = String(path);
      if (p === '/me/messages' && opts.method === 'POST') {
        newMessageCount += 1;
        return { id: 'draft-new-1', internetMessageId: '<new1@support>' };
      }
      if (p.includes('/createReply')) {
        return { id: 'draft-reply-1', conversationId: 'conv-1', internetMessageId: '<reply1@support>' };
      }
      if (p.includes('/sentitems/messages')) {
        const decoded = decodeURIComponent(p);
        if (decoded.includes('<new1@support>')) return { value: [{ id: 'AAQk-anchor', conversationId: 'conv-1' }] };
        return { value: [{ id: 'AAQk-reply', conversationId: 'conv-1' }] };
      }
      return {};
    });

    await sendTicketStatusNotification({
      ticketId: 77, ticketTitle: 'Formulaire', status: 'OPEN', priority: 'P3',
      recipientEmail: 'dem@x.ci', recipientName: 'Awa',
    });

    expect(newMessageCount).toBe(1);
    expect(prisma.ticket.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 77, threadOutlookMessageId: null },
      data: expect.objectContaining({
        threadOutlookMessageId: 'AAQk-anchor',
        threadInternetMessageId: '<new1@support>',
        threadConversationId: 'conv-1',
      }),
    }));
    expect(ticketState.threadOutlookMessageId).toBe('AAQk-anchor');

    await sendTicketStatusNotification({
      ticketId: 77, ticketTitle: 'Formulaire', status: 'SOLVED', priority: 'P3',
      recipientEmail: 'dem@x.ci', recipientName: 'Awa',
    });

    // Le second envoi reste dans la conversation : un seul message neuf au total.
    expect(newMessageCount).toBe(1);
    const replyCall = graphFetch.mock.calls.find(([, p]) => String(p) === '/me/messages/AAQk-anchor/createReply');
    expect(replyCall).toBeTruthy();
    const patches = graphFetch.mock.calls.filter(([, p, o]) => String(p) === '/me/messages/draft-reply-1' && o?.method === 'PATCH');
    expect(JSON.parse(patches[patches.length - 1][2].body).subject).toMatch(/^RE: \[Ticket #77\]/);
    expect(ticketState.threadOutlookMessageId).toBe('AAQk-anchor');
  });

  it('en SMTP, pose le Message-ID comme ancre et le réutilise en In-Reply-To/References', async () => {
    const smtpAccount = {
      id: 3, provider: 'IMAP_SMTP', label: 'SMTP', emailAddress: 'smtp@prosuma.ci',
      username: 'smtp@prosuma.ci', password: 'x', smtpHost: 'mail.prosuma.ci', smtpPort: 587, isActive: true,
    };
    const ticketState = {
      id: 78, status: 'OPEN', title: 'Portail',
      threadOutlookMessageId: null, threadInternetMessageId: null, threadConversationId: null,
    };
    prisma.emailAccount.findFirst.mockResolvedValue(smtpAccount);
    prisma.ticket.findUnique.mockImplementation(async ({ select } = {}) => {
      if (select && ('threadOutlookMessageId' in select || 'threadInternetMessageId' in select)) {
        return { ...ticketState };
      }
      return { status: ticketState.status, title: ticketState.title };
    });
    prisma.ticket.updateMany.mockImplementation(async ({ where, data }) => {
      if (where.id !== ticketState.id) return { count: 0 };
      if ('threadInternetMessageId' in where && where.threadInternetMessageId === null && ticketState.threadInternetMessageId !== null) {
        return { count: 0 };
      }
      Object.assign(ticketState, data);
      return { count: 1 };
    });
    const sendMail = jest.fn()
      .mockResolvedValueOnce({ messageId: '<root@smtp.local>' })
      .mockResolvedValueOnce({ messageId: '<second@smtp.local>' });
    nodemailer.createTransport.mockReturnValue({ sendMail, verify: jest.fn() });

    await sendTicketStatusNotification({
      ticketId: 78, ticketTitle: 'Portail', status: 'OPEN', priority: 'P3',
      recipientEmail: 'dem@x.ci', recipientName: 'Awa',
    });
    expect(ticketState.threadInternetMessageId).toBe('<root@smtp.local>');
    expect(prisma.ticket.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 78, threadInternetMessageId: null },
      data: { threadInternetMessageId: '<root@smtp.local>' },
    }));

    await sendTicketStatusNotification({
      ticketId: 78, ticketTitle: 'Portail', status: 'SOLVED', priority: 'P3',
      recipientEmail: 'dem@x.ci', recipientName: 'Awa',
    });
    expect(graphFetch).not.toHaveBeenCalled();
    expect(sendMail.mock.calls[1][0]).toMatchObject({
      subject: expect.stringMatching(/^RE: \[Ticket #78\]/),
      inReplyTo: '<root@smtp.local>',
      references: '<root@smtp.local>',
    });
    // L'ancre historique n'est jamais déplacée par les envois suivants.
    expect(ticketState.threadInternetMessageId).toBe('<root@smtp.local>');
  });

  it('un ticket avec email entrant rejoint son fil même pour un envoi direct sans référence', async () => {
    prisma.ticketMessage.findFirst.mockResolvedValue({
      emailAccountId: account.id,
      outlookMessageId: 'AAQk-in',
      conversationId: 'conv-1',
      internetMessageId: '<in@ex.com>',
    });
    prisma.emailAccount.findUnique.mockResolvedValue(account);
    prisma.ticket.findUnique.mockResolvedValue({ status: 'OPEN', title: 'T' });
    graphFetch.mockImplementation(async (_account, path) => {
      if (String(path).includes('/createReply')) return { id: 'draft-reply', conversationId: 'conv-1', internetMessageId: '<reply@x>' };
      if (String(path).includes('/sentitems/messages')) return { value: [{ id: 'AAQk-reply', conversationId: 'conv-1' }] };
      return {};
    });

    const { sendEmail } = require('./emailSender');
    await sendEmail({
      ticketId: 42, to: 'tech@x.ci', subject: '[SLA] Dépassement',
      bodyHtml: '<p>x</p>', saveAsMessage: false,
    });

    expect(graphFetch.mock.calls.find(([, p]) => String(p) === '/me/messages/AAQk-in/createReply')).toBeTruthy();
    expect(graphFetch.mock.calls.some(([, p, o]) => String(p) === '/me/messages' && o?.method === 'POST')).toBe(false);
  });
});
