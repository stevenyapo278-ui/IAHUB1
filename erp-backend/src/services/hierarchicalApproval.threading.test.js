// Parcours complet de validation hiérarchique avec le VRAI emailSender :
// un ticket né d'un formulaire (aucun e-mail entrant) doit regrouper la demande
// de validation au supérieur, la notification de décision au demandeur et la
// notification d'équipe dans UNE seule conversation Outlook (createReply sur
// l'ancre posée par le premier envoi).
jest.mock('../prismaClient', () => ({
  emailAccount: { findFirst: jest.fn(), findUnique: jest.fn(), findMany: jest.fn() },
  ticket: { findUnique: jest.fn(), update: jest.fn(), updateMany: jest.fn() },
  ticketApproval: { findMany: jest.fn(), update: jest.fn(), updateMany: jest.fn() },
  ticketMessage: { findFirst: jest.fn(), create: jest.fn(), updateMany: jest.fn() },
  followup: { create: jest.fn() },
  emailTemplate: { findUnique: jest.fn(), findMany: jest.fn() },
}));
jest.mock('../utils/graphClient', () => ({ graphFetch: jest.fn() }));
jest.mock('./systemSettings', () => ({
  getSystemSettings: jest.fn(),
  resolveFrontendUrl: jest.fn(() => 'https://hub.example'),
}));
jest.mock('./emailSummaryGenerator', () => ({ generateEmailSummary: jest.fn().mockResolvedValue(null) }));
jest.mock('./emailRagService', () => ({ indexTicketMessage: jest.fn().mockResolvedValue(undefined) }));
jest.mock('./ticketEvent', () => ({ logEvent: jest.fn().mockResolvedValue(undefined) }));
jest.mock('../utils/socket', () => ({ emitTicketUpdated: jest.fn() }));
jest.mock('./slaService', () => ({ applySla: jest.fn(async (ticket) => ticket) }));

const prisma = require('../prismaClient');
const { graphFetch } = require('../utils/graphClient');
const { getSystemSettings } = require('./systemSettings');
const { sendManagerApprovalEmail, decideApproval } = require('./hierarchicalApproval');

describe('validation hiérarchique — un seul fil Outlook de bout en bout', () => {
  let ticketState;
  let approvalState;
  let newMessages;
  let replyRequests;
  let sentIds;

  beforeEach(() => {
    jest.clearAllMocks();
    ticketState = {
      id: 42,
      title: 'DEMANDE CYRUS',
      content: '<p>Corps du ticket</p>',
      status: 'NEW',
      priority: 'P3',
      approvalStatus: 'PENDING',
      requester: { email: 'dem@x.ci', fullName: 'Aimee' },
      threadOutlookMessageId: null,
      threadInternetMessageId: null,
      threadConversationId: null,
    };
    approvalState = {
      id: 7,
      token: 'tok-abc',
      ticketId: 42,
      managerEmail: 'boss@x.ci',
      cc: ['copie@x.ci'],
      status: 'PENDING',
      threadOutlookMessageId: null,
      threadInternetMessageId: null,
      threadConversationId: null,
    };
    newMessages = [];
    replyRequests = [];
    sentIds = new Map();
    let sequence = 0;

    getSystemSettings.mockResolvedValue({
      ticketCreationEmailRecipients: ['team@x.ci'],
      approvalCopyEmails: [],
    });
    prisma.emailAccount.findFirst.mockResolvedValue({
      id: 1, provider: 'OUTLOOK', emailAddress: 'support@prosuma.ci',
      refreshToken: 'r', isActive: true,
    });
    prisma.emailAccount.findUnique.mockResolvedValue({
      id: 1, provider: 'OUTLOOK', emailAddress: 'support@prosuma.ci',
      refreshToken: 'r', isActive: true,
    });
    prisma.emailAccount.findMany.mockResolvedValue([]);
    // Ticket sans e-mail entrant : seule l'ancre sortante fait référence.
    prisma.ticketMessage.findFirst.mockResolvedValue(null);
    prisma.ticketMessage.create.mockResolvedValue({ id: 501 });

    prisma.ticket.findUnique.mockImplementation(async ({ select } = {}) => {
      if (select && ('threadOutlookMessageId' in select || 'threadInternetMessageId' in select)) {
        return {
          threadOutlookMessageId: ticketState.threadOutlookMessageId,
          threadInternetMessageId: ticketState.threadInternetMessageId,
          threadConversationId: ticketState.threadConversationId,
        };
      }
      if (select?.status) return { status: ticketState.status, title: ticketState.title };
      return { ...ticketState };
    });
    prisma.ticket.update.mockImplementation(async ({ data }) => {
      Object.assign(ticketState, data);
      return { ...ticketState };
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

    prisma.ticketApproval.update.mockImplementation(async ({ data }) => {
      Object.assign(approvalState, data);
      return { ...approvalState };
    });
    prisma.ticketApproval.updateMany.mockImplementation(async ({ where, data }) => {
      if (where.id === approvalState.id && where.status && approvalState.status !== where.status) {
        return { count: 0 };
      }
      Object.assign(approvalState, data);
      return { count: 1 };
    });
    prisma.followup.create.mockResolvedValue({ id: 1 });

    graphFetch.mockImplementation(async (_account, path, opts = {}) => {
      const p = String(path);
      const method = opts.method || 'GET';
      if (p === '/me/messages' && method === 'POST') {
        const body = JSON.parse(opts.body);
        sequence += 1;
        const draftId = `draft-new-${sequence}`;
        const internetMessageId = `<new-${sequence}@support>`;
        const sentId = `AAQk-sent-${sequence}`;
        sentIds.set(internetMessageId, sentId);
        newMessages.push({ draftId, ...body });
        return { id: draftId, internetMessageId, conversationId: 'conv-root' };
      }
      if (p.endsWith('/createReply') && method === 'POST') {
        sequence += 1;
        const sourceId = p.match(/\/me\/messages\/([^/]+)\/createReply/)[1];
        const draftId = `draft-reply-${sequence}`;
        const internetMessageId = `<reply-${sequence}@support>`;
        const sentId = `AAQk-reply-${sequence}`;
        sentIds.set(internetMessageId, sentId);
        replyRequests.push({ sourceId, draftId });
        return { id: draftId, internetMessageId, conversationId: 'conv-root' };
      }
      if (p.includes('/sentitems/messages')) {
        const decoded = decodeURIComponent(p);
        const match = decoded.match(/internetMessageId eq '([^']+)'/);
        const id = match ? sentIds.get(match[1]) : null;
        return { value: id ? [{ id, conversationId: 'conv-root' }] : [] };
      }
      return {};
    });
  });

  it('envoie validation, décision demandeur et notification équipe dans la même conversation', async () => {
    await sendManagerApprovalEmail({
      ticket: ticketState,
      approval: approvalState,
      requesterName: 'Aimee Toho',
    });

    // 1) Premier email : nouveau message, ancre mémorisée sur le ticket ET sur la validation.
    expect(newMessages).toHaveLength(1);
    expect(newMessages[0].subject).toContain('[Validation]');
    expect(ticketState.threadOutlookMessageId).toBe('AAQk-sent-1');
    expect(ticketState.threadInternetMessageId).toBe('<new-1@support>');
    expect(ticketState.threadConversationId).toBe('conv-root');
    expect(approvalState.threadOutlookMessageId).toBe('AAQk-sent-1');
    expect(approvalState.threadInternetMessageId).toBe('<new-1@support>');
    expect(approvalState.threadConversationId).toBe('conv-root');

    // 2) Décision : demandeur + équipe partent en réponse dans le fil ancré.
    await decideApproval({
      record: { ...approvalState, ticket: { requester: ticketState.requester } },
      decision: 'APPROVED',
      comment: 'Validé',
      actorEmail: 'boss@x.ci',
    });
    // Les notifications de décision sont envoyées en arrière-plan (best effort).
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(newMessages).toHaveLength(1); // aucun autre message neuf
    expect(replyRequests).toHaveLength(2);
    expect(replyRequests.map((r) => r.sourceId)).toEqual(['AAQk-sent-1', 'AAQk-sent-1']);

    const subjects = graphFetch.mock.calls
      .filter(([, p, o]) => /^\/me\/messages\/draft-reply-/.test(String(p)) && o?.method === 'PATCH')
      .map(([, p, o]) => ({ path: String(p), body: JSON.parse(o.body) }));
    const requesterPatch = subjects.find((c) => c.body.toRecipients.some((r) => r.emailAddress.address === 'dem@x.ci'));
    const teamPatch = subjects.find((c) => c.body.toRecipients.some((r) => r.emailAddress.address === 'team@x.ci'));
    expect(requesterPatch).toBeTruthy();
    expect(requesterPatch.body.subject).toMatch(/^RE: \[Validation\].*validée/);
    expect(teamPatch).toBeTruthy();
    expect(teamPatch.body.subject).toContain('[Validation]');
    expect(teamPatch.body.subject).toContain('validée');
    // L'ancre historique n'est pas déplacée par les réponses.
    expect(ticketState.threadOutlookMessageId).toBe('AAQk-sent-1');
  });
});
