// Service de validation hiérarchique : e-mail au supérieur (lien + copies CC)
// et décision (approuver / refuser) appliquée au ticket + à TicketApproval.

jest.mock('../prismaClient', () => ({
  ticket: { update: jest.fn() },
  ticketApproval: { updateMany: jest.fn(), findMany: jest.fn(), update: jest.fn().mockResolvedValue({}) },
  followup: { create: jest.fn() },
}));
jest.mock('./emailSender', () => ({
  sendEmail: jest.fn().mockResolvedValue(undefined),
  buildEmailLayout: jest.fn(({ headerTitle, children }) => `<layout>${headerTitle}${children}</layout>`),
  buildActionLink: jest.fn((url, label) => `<a href="${url}">${label}</a>`),
}));
jest.mock('./systemSettings', () => ({
  getSystemSettings: jest.fn().mockResolvedValue({}),
  resolveFrontendUrl: jest.fn(() => 'https://hub.example'),
}));
jest.mock('./ticketEvent', () => ({ logEvent: jest.fn().mockResolvedValue(undefined) }));
jest.mock('../utils/socket', () => ({ emitTicketUpdated: jest.fn() }));
jest.mock('./slaService', () => ({ applySla: jest.fn(async (ticket) => ticket) }));

const prisma = require('../prismaClient');
const { sendEmail } = require('./emailSender');
const { logEvent } = require('./ticketEvent');
const { emitTicketUpdated } = require('../utils/socket');
const { applySla } = require('./slaService');
const { MANAGER_KEY, CC_KEY, sendManagerApprovalEmail, decideApproval, tryHandleApprovalReply, extractReplyDecision, replyRefOf } = require('./hierarchicalApproval');

const TICKET = { id: 42, title: 'DEMANDE CYRUS', content: '<p>Corps du ticket</p>', priority: 'P3' };
const RECORD = {
  id: 7, token: 'tok-abc', ticketId: 42, formId: 4,
  managerEmail: 'boss@x.ci', cc: ['copie@x.ci'], status: 'PENDING',
};

const INITIAL_REPLY_FLAG = process.env.APPROVAL_EMAIL_REPLY_ENABLED;

beforeEach(() => {
  jest.clearAllMocks();
  delete process.env.APPROVAL_EMAIL_REPLY_ENABLED;
  prisma.ticket.update.mockResolvedValue({
    id: 42, status: 'NEW', approvalStatus: 'APPROVED',
    requester: { email: 'dem@x.ci', fullName: 'Aimee' },
  });
  prisma.ticketApproval.updateMany.mockResolvedValue({ count: 1 });
  prisma.ticketApproval.findMany.mockResolvedValue([]);
  prisma.followup.create.mockResolvedValue({ id: 1 });
});

afterAll(() => {
  if (INITIAL_REPLY_FLAG === undefined) delete process.env.APPROVAL_EMAIL_REPLY_ENABLED;
  else process.env.APPROVAL_EMAIL_REPLY_ENABLED = INITIAL_REPLY_FLAG;
});

describe('sendManagerApprovalEmail', () => {
  it('lien de décision + destinataire + copiés + saveAsMessage false', async () => {
    await sendManagerApprovalEmail({ ticket: TICKET, approval: RECORD, requesterName: 'Aimee Toho' });
    expect(sendEmail).toHaveBeenCalledTimes(1);
    const arg = sendEmail.mock.calls[0][0];
    expect(arg.to).toBe('boss@x.ci');
    expect(arg.cc).toEqual(['copie@x.ci']);
    expect(arg.saveAsMessage).toBe(false);
    // ticketId : le premier e-mail du processus pose (ou rejoint) le fil du ticket
    expect(arg.ticketId).toBe(42);
    expect(arg.subject).toContain('#42');
    expect(arg.subject).toContain('[Validation]');
    expect(arg.subject).toContain(`Réf: ${replyRefOf(RECORD)}`);
    expect(arg.bodyHtml).toContain('https://hub.example/approvals/tok-abc');
    expect(arg.bodyHtml).toContain('Aimee Toho');
    expect(arg.bodyHtml).toContain('copie@x.ci');
    // Connexion obligatoire : la réponse par e-mail n'est pas proposée par défaut
    expect(arg.bodyHtml).toContain('Se connecter pour valider');
    expect(arg.bodyHtml).toContain('boss@x.ci');
    expect(arg.bodyHtml).toContain("n'est pas acceptée");
    expect(arg.bodyHtml).not.toContain('répondre directement');
  });

  it('réponse par e-mail proposée uniquement si APPROVAL_EMAIL_REPLY_ENABLED=true', async () => {
    process.env.APPROVAL_EMAIL_REPLY_ENABLED = 'true';
    await sendManagerApprovalEmail({ ticket: TICKET, approval: RECORD, requesterName: 'Aimee Toho' });
    const arg = sendEmail.mock.calls[0][0];
    expect(arg.bodyHtml).toContain('répondre directement');
    expect(arg.bodyHtml).toContain('VALIDER');
    expect(arg.bodyHtml).toContain('REFUSER');
    expect(arg.bodyHtml).toContain(`Réf: ${replyRefOf(RECORD)}`);
  });

  it('ajoute les adresses de suivi configurées en copie et mémorise le fil de l\'e-mail', async () => {
    const { getSystemSettings } = require('./systemSettings');
    getSystemSettings.mockResolvedValueOnce({ approvalCopyEmails: ['Suivi@x.ci', 'suivi2@x.ci'] });
    sendEmail.mockResolvedValueOnce({
      provider: 'OUTLOOK', internetMessageId: '<thread@x.ci>', outlookMessageId: 'AAQk-1', conversationId: 'conv-1',
    });
    await sendManagerApprovalEmail({ ticket: TICKET, approval: RECORD, requesterName: 'Aimee Toho' });
    const arg = sendEmail.mock.calls[0][0];
    expect(arg.cc).toEqual(['copie@x.ci', 'Suivi@x.ci', 'suivi2@x.ci']);
    expect(prisma.ticketApproval.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 7 },
      data: { cc: ['copie@x.ci', 'Suivi@x.ci', 'suivi2@x.ci'] },
    }));
    expect(prisma.ticketApproval.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 7 },
      data: {
        threadInternetMessageId: '<thread@x.ci>',
        threadOutlookMessageId: 'AAQk-1',
        threadConversationId: 'conv-1',
      },
    }));
  });

  it('échec d\'envoi SMTP → propagé (le soumitteur le journalise en best effort)', async () => {
    sendEmail.mockRejectedValueOnce(new Error('Aucun compte email configuré'));
    await expect(sendManagerApprovalEmail({ ticket: TICKET, approval: RECORD, requesterName: '' }))
      .rejects.toThrow('Aucun compte email configuré');
  });
});

describe('decideApproval — approbation', () => {
  it('ticket APPROVED + enregistrement mis à jour + suivi public + notification demandeur', async () => {
    const record = { ...RECORD, ticket: { requester: { email: 'dem@x.ci', fullName: 'Aimee' } } };
    await decideApproval({ record, decision: 'APPROVED', comment: 'Validé', actorEmail: 'boss@x.ci' });

    expect(prisma.ticket.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 42 },
      data: expect.objectContaining({
        approvalStatus: 'APPROVED', approvedById: null, approvalNote: 'Validé',
      }),
    }));
    expect(prisma.ticketApproval.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 7, status: 'PENDING' },
      data: expect.objectContaining({ status: 'APPROVED', decidedBy: 'boss@x.ci', decisionComment: 'Validé' }),
    }));
    expect(prisma.followup.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        ticketId: 42, authorId: null,
        content: expect.stringContaining('Validation hiérarchique accordée par boss@x.ci'),
      }),
    }));
    expect(logEvent).toHaveBeenCalledWith(42, 'APPROVED', 'boss@x.ci', expect.objectContaining({ via: 'validation-hierarchique' }));
    expect(emitTicketUpdated).toHaveBeenCalled();
    // Le SLA démarre à l'approbation : les échéances sont recalculées ici
    expect(applySla).toHaveBeenCalledWith(expect.objectContaining({ id: 42, approvalStatus: 'APPROVED' }));
    // Notification : au demandeur, copie = supérieur + personnes en copie
    const mail = sendEmail.mock.calls[sendEmail.mock.calls.length - 1][0];
    expect(mail.to).toBe('dem@x.ci');
    expect(mail.cc).toEqual(['boss@x.ci', 'copie@x.ci']);
    expect(mail.ticketId).toBe(42);
    expect(mail.subject).toContain('validée');
  });

  it('réponse dans le même fil de conversation (références + copies conservées)', async () => {
    const { getSystemSettings } = require('./systemSettings');
    getSystemSettings.mockResolvedValueOnce({ approvalCopyEmails: ['Suivi@x.ci', 'suivi2@x.ci'] });
    const record = {
      ...RECORD,
      ticket: { requester: { email: 'dem@x.ci', fullName: 'Aimee' } },
      threadInternetMessageId: '<thread@x.ci>',
      threadOutlookMessageId: 'AAQk-1',
      threadConversationId: 'conv-1',
    };
    await decideApproval({ record, decision: 'APPROVED', comment: 'OK', actorEmail: 'boss@x.ci' });
    const mail = sendEmail.mock.calls.find(([arg]) => arg.to === 'dem@x.ci')[0];
    expect(mail.cc).toEqual(['boss@x.ci', 'copie@x.ci', 'Suivi@x.ci', 'suivi2@x.ci']);
    expect(mail.subject).toMatch(/^RE: \[Validation\]/);
    expect(mail.inReplyToGraphMessageId).toBe('AAQk-1');
    expect(mail.inReplyTo).toBe('<thread@x.ci>');
    expect(mail.conversationId).toBe('conv-1');
  });

  it('sans commentaire → approuvé quand même (commentaire facultatif à l\'approbation)', async () => {
    const record = { ...RECORD, ticket: {} };
    await decideApproval({ record, decision: 'APPROVED', comment: '  ', actorEmail: 'boss@x.ci' });
    expect(prisma.ticket.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ approvalStatus: 'APPROVED', approvalNote: null }),
    }));
    expect(prisma.ticketApproval.updateMany).toHaveBeenCalled();
  });
});

describe('decideApproval — refus', () => {
  it('ticket REJECTED + clôture + suivi avec motif', async () => {
    const record = { ...RECORD, ticket: { requester: { email: 'dem@x.ci', fullName: 'Aimee' } } };
    await decideApproval({ record, decision: 'REJECTED', comment: 'Hors périmètre', actorEmail: 'boss@x.ci' });

    expect(prisma.ticket.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        approvalStatus: 'REJECTED', status: 'CLOSED', approvalNote: 'Hors périmètre',
      }),
    }));
    expect(prisma.followup.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        content: expect.stringContaining('refusée par boss@x.ci : Hors périmètre'),
      }),
    }));
    expect(logEvent).toHaveBeenCalledWith(42, 'REJECTED', 'boss@x.ci', expect.anything());
    const mail = sendEmail.mock.calls[sendEmail.mock.calls.length - 1][0];
    expect(mail.subject).toContain('refusée');
  });

  it('refus sans motif → 400 (règle du Centre de Validation)', async () => {
    const record = { ...RECORD, ticket: {} };
    await expect(decideApproval({ record, decision: 'REJECTED', comment: '', actorEmail: 'boss@x.ci' }))
      .rejects.toMatchObject({ status: 400 });
    expect(prisma.ticket.update).not.toHaveBeenCalled();
  });
});

describe('clés de réponses', () => {
  it('les clés injectées côté front sont stables', () => {
    expect(MANAGER_KEY).toBe('VALIDATION - E-MAIL DU SUPERIEUR HIERARCHIQUE');
    expect(CC_KEY).toBe('VALIDATION - COPIE (CC)');
  });
});

describe('décision atomique', () => {
  it('enregistrement déjà décidé (count 0) → 409, ticket intact', async () => {
    prisma.ticketApproval.updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(decideApproval({
      record: { ...RECORD, ticket: {} }, decision: 'APPROVED', comment: '', actorEmail: 'boss@x.ci',
    })).rejects.toMatchObject({ status: 409 });
    expect(prisma.ticket.update).not.toHaveBeenCalled();
    expect(prisma.followup.create).not.toHaveBeenCalled();
  });
});

describe('notification de l\'équipe', () => {
  it('envoie la décision aux adresses de notification, hors demandeur/supérieur/copies', async () => {
    const { getSystemSettings } = require('./systemSettings');
    getSystemSettings.mockResolvedValueOnce({
      ticketCreationEmailRecipients: ['team@x.ci', 'dem@x.ci', 'boss@x.ci', 'copie@x.ci', 'other@x.ci'],
    });
    const record = { ...RECORD, ticket: { requester: { email: 'dem@x.ci', fullName: 'Aimee' } } };
    await decideApproval({ record, decision: 'REJECTED', comment: 'Hors périmètre', actorEmail: 'boss@x.ci' });

    const teamMail = sendEmail.mock.calls.find(([arg]) => Array.isArray(arg.to) && arg.to.includes('team@x.ci'));
    expect(teamMail).toBeTruthy();
    expect(teamMail[0].to).toEqual(['team@x.ci', 'other@x.ci']);
    expect(teamMail[0].ticketId).toBe(42);
    expect(teamMail[0].subject).toContain('[Validation]');
    expect(teamMail[0].subject).toContain('refusée');
  });
});

describe('extraire la décision d\'une réponse e-mail', () => {
  it('VALIDER → APPROVE', () => {
    expect(extractReplyDecision('VALIDER')).toMatchObject({ action: 'APPROVE' });
    expect(extractReplyDecision('Je valide, merci')).toMatchObject({ action: 'APPROVE' });
  });

  it('REFUSER → REJECT avec motif', () => {
    expect(extractReplyDecision('REFUSER : budget insuffisant'))
      .toMatchObject({ action: 'REJECT', comment: 'budget insuffisant' });
  });

  it('négation « je ne valide pas » → REJECT', () => {
    expect(extractReplyDecision('Je ne valide pas cette demande')).toMatchObject({ action: 'REJECT' });
  });

  it('message cité ignoré (réponse vide) → aucune décision', () => {
    expect(extractReplyDecision('> VALIDER\n\nDe : Support\nObjet : [Validation]'))
      .toMatchObject({ action: null });
  });
});

describe('tryHandleApprovalReply', () => {
  const PENDING = { id: 7, token: 'tok-abc', managerEmail: 'boss@x.ci', cc: ['copie@x.ci'] };

  // La décision par e-mail n'est active que si le canal est explicitement autorisé.
  beforeEach(() => { process.env.APPROVAL_EMAIL_REPLY_ENABLED = 'true'; });

  it('validation par e-mail désactivée → message consommé, aucune décision', async () => {
    process.env.APPROVAL_EMAIL_REPLY_ENABLED = 'false';
    prisma.ticketApproval.findMany.mockResolvedValue([PENDING]);
    const handled = await tryHandleApprovalReply({
      subject: `[Validation][Réf: ${replyRefOf(PENDING)}]`, text: 'VALIDER', html: '', fromEmail: 'boss@x.ci',
    });
    expect(handled).toBe(true);
    expect(prisma.ticketApproval.updateMany).not.toHaveBeenCalled();
  });

  it('réponse du supérieur VALIDER → décision appliquée et message consommé', async () => {
    prisma.ticketApproval.findMany.mockResolvedValue([PENDING]);
    const handled = await tryHandleApprovalReply({
      subject: `RE: [Validation][Réf: ${replyRefOf(PENDING)}] Ticket #42`,
      text: 'VALIDER', html: '', fromEmail: 'boss@x.ci',
    });
    expect(handled).toBe(true);
    expect(prisma.ticketApproval.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 7, status: 'PENDING' },
      data: expect.objectContaining({ status: 'APPROVED', decidedBy: 'boss@x.ci' }),
    }));
  });

  it('réponse d\'une personne en copie → consommée sans décision', async () => {
    prisma.ticketApproval.findMany.mockResolvedValue([PENDING]);
    const handled = await tryHandleApprovalReply({
      subject: `[Validation][Réf: ${replyRefOf(PENDING)}]`, text: 'REFUSER', html: '', fromEmail: 'copie@x.ci',
    });
    expect(handled).toBe(true);
    expect(prisma.ticketApproval.updateMany).not.toHaveBeenCalled();
  });

  it('expéditeur non destinataire → consommée sans décision', async () => {
    prisma.ticketApproval.findMany.mockResolvedValue([PENDING]);
    const handled = await tryHandleApprovalReply({
      subject: `[Validation][Réf: ${replyRefOf(PENDING)}]`, text: 'VALIDER', html: '', fromEmail: 'tiers@x.ci',
    });
    expect(handled).toBe(true);
    expect(prisma.ticketApproval.updateMany).not.toHaveBeenCalled();
  });

  it('sans référence → non consommée (traitement e-mail normal)', async () => {
    const handled = await tryHandleApprovalReply({
      subject: 'Demande de congés', text: 'Bonjour', html: '', fromEmail: 'boss@x.ci',
    });
    expect(handled).toBe(false);
    expect(prisma.ticketApproval.findMany).not.toHaveBeenCalled();
  });

  it('référence inconnue → non consommée', async () => {
    prisma.ticketApproval.findMany.mockResolvedValue([]);
    const handled = await tryHandleApprovalReply({
      subject: '[Validation][Réf: ZZZZZZZZ]', text: 'VALIDER', html: '', fromEmail: 'boss@x.ci',
    });
    expect(handled).toBe(false);
  });

  it('réponse sans mot-clé → consommée, aucune décision', async () => {
    prisma.ticketApproval.findMany.mockResolvedValue([PENDING]);
    const handled = await tryHandleApprovalReply({
      subject: `[Validation][Réf: ${replyRefOf(PENDING)}]`, text: 'Merci bien', html: '', fromEmail: 'boss@x.ci',
    });
    expect(handled).toBe(true);
    expect(prisma.ticketApproval.updateMany).not.toHaveBeenCalled();
  });
});
