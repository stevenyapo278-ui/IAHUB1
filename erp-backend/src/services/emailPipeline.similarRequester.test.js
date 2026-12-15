// Régression : une demande envoyée par un AUTRE utilisateur ne doit jamais être absorbée
// dans le suivi d'un ticket existant, même si l'IA juge le problème identique (incident
// similaire multi-site). Elle crée son propre ticket, lié à l'incident d'origine.

const mockIncomingEmailFindUnique = jest.fn();
const mockIncomingEmailCreate = jest.fn();
const mockIncomingEmailUpdate = jest.fn();
const mockTicketLinkCreateMany = jest.fn();
const mockTicketMessageCreate = jest.fn();
const mockTicketUpdate = jest.fn();

jest.mock('../prismaClient', () => ({
  incomingEmail: {
    findUnique: (...args) => mockIncomingEmailFindUnique(...args),
    create: (...args) => mockIncomingEmailCreate(...args),
    update: (...args) => mockIncomingEmailUpdate(...args),
  },
  ticket: {
    findUnique: jest.fn(),
    findFirst: jest.fn().mockResolvedValue(null),
    update: (...args) => mockTicketUpdate(...args),
  },
  ticketMessage: {
    findFirst: jest.fn().mockResolvedValue(null),
    findUnique: jest.fn().mockResolvedValue(null),
    create: (...args) => mockTicketMessageCreate(...args),
    update: jest.fn(),
  },
  ticketLink: {
    createMany: (...args) => mockTicketLinkCreateMany(...args),
  },
  user: { findUnique: jest.fn().mockResolvedValue(null) },
  followup: { findMany: jest.fn().mockResolvedValue([]) },
  requesterLocation: {
    findMany: jest.fn().mockResolvedValue([]),
    upsert: jest.fn().mockResolvedValue({}),
  },
  location: {
    findMany: jest.fn().mockResolvedValue([]),
    findFirst: jest.fn().mockResolvedValue(null),
  },
}));

jest.mock('../utils/socket', () => ({
  getIO: () => null,
  emitTicketCreated: jest.fn(),
  emitTicketAssigned: jest.fn(),
  persistNotification: jest.fn(),
  userHasPermission: jest.fn().mockResolvedValue(true),
}));
jest.mock('./emailPoller', () => ({ pollAllAccounts: jest.fn() }));
jest.mock('./mailAnalyzer', () => ({
  analyzeEmail: jest.fn(),
  analyzeImageAttachments: jest.fn().mockResolvedValue(null),
}));
jest.mock('./ticketCreator', () => ({ createTicketFromEmail: jest.fn() }));
jest.mock('./slaService', () => ({ applySla: jest.fn(), recordFirstResponse: jest.fn() }));

const mockFindExistingTicket = jest.fn();
jest.mock('./conversationMatcher', () => ({
  findExistingTicket: (...args) => mockFindExistingTicket(...args),
}));

const mockFindSimilarOpenTicket = jest.fn();
const mockAttachSiteToTicket = jest.fn().mockResolvedValue(false);
jest.mock('./similarIncidentDetector', () => ({
  findSimilarOpenTicket: (...args) => mockFindSimilarOpenTicket(...args),
  attachSiteToTicket: (...args) => mockAttachSiteToTicket(...args),
  saveTicketEmbedding: jest.fn(),
}));

jest.mock('./intentAnalyzer', () => ({ analyzeIntent: jest.fn(), applyIntentActions: jest.fn() }));
jest.mock('./followupEscalation', () => ({ decideFollowupAction: jest.fn() }));
jest.mock('./followupReplyGenerator', () => ({ generateFollowupReply: jest.fn() }));
jest.mock('./emailSender', () => ({
  sendAcknowledgement: jest.fn().mockResolvedValue(undefined),
  sendKnownIncidentNotification: jest.fn().mockResolvedValue(undefined),
  sendEmail: jest.fn(),
  sendNeedsHumanReviewNotification: jest.fn().mockResolvedValue(undefined),
  buildAcknowledgementHtml: jest.fn(),
  buildKnownIncidentNotificationHtml: jest.fn(),
  buildEmailLayout: ({ children }) => children,
  getEmailSignature: jest.fn().mockResolvedValue(''),
  sendReopenNotificationEmail: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('./approvalReminderScheduler', () => ({
  notifyNewPendingTicket: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('./emailAttachmentProcessor', () => ({
  processIncomingAttachments: jest.fn().mockResolvedValue({ saved: [], cidMap: {} }),
}));
jest.mock('./signatureStripper', () => ({ stripSignature: jest.fn(async (body) => body) }));
jest.mock('./ticketEvent', () => ({ logEvent: jest.fn().mockResolvedValue(undefined) }));
jest.mock('./systemSettings', () => ({
  getSystemSettings: jest.fn().mockResolvedValue({ autoSendAiEmails: false }),
  resolveFrontendUrl: jest.fn().mockResolvedValue('http://localhost'),
}));
jest.mock('./aiReplyCc', () => ({ resolveAiReplyCc: jest.fn().mockResolvedValue([]) }));
jest.mock('./draftReplyApproval', () => ({ tryHandleReminderReply: jest.fn().mockResolvedValue(false) }));
jest.mock('../utils/circuitBreaker', () => ({
  getBreaker: jest.fn(() => ({ fire: async (fn) => fn() })),
}));
jest.mock('./emailRagService', () => ({
  indexIncomingEmail: jest.fn().mockResolvedValue(undefined),
  indexTicketMessage: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('./senderReputation', () => ({ isLowTrustSender: jest.fn().mockResolvedValue(false) }));
jest.mock('./emailHtml', () => ({ applyCidMap: jest.fn((html) => html) }));
jest.mock('./emailSummaryGenerator', () => ({ generateEmailSummary: jest.fn().mockResolvedValue(null) }));

const mockResolveSenderIdentity = jest.fn();
jest.mock('./senderIdentity', () => ({
  resolveSenderIdentity: (...args) => mockResolveSenderIdentity(...args),
  ROLE_LABELS: {},
}));

jest.mock('./conversationContext', () => ({
  loadConversationItems: jest.fn().mockResolvedValue([]),
  stripHtml: jest.fn((value) => value || ''),
}));
jest.mock('./inboxRuleEngine', () => ({ applyRulesToEmail: jest.fn().mockResolvedValue(null) }));
jest.mock('./locationDetector', () => ({
  detectLocationFromSender: jest.fn().mockReturnValue(null),
  extractSignatureZone: jest.fn().mockReturnValue(''),
  resolveLocationFromRequesterLinks: jest.fn().mockReturnValue(null),
}));
jest.mock('./emailSpamFilter', () => ({ checkEmailSpam: jest.fn().mockReturnValue({ isSpam: false }) }));
jest.mock('./emailRuleEngine', () => ({ evaluateRules: jest.fn().mockResolvedValue(null) }));
jest.mock('./emailAnalysisValidator', () => ({
  validateAndCleanAnalysis: jest.fn(async (analysis) => analysis),
}));

const prisma = require('../prismaClient');
const { analyzeEmail } = require('./mailAnalyzer');
const { createTicketFromEmail } = require('./ticketCreator');
const { sendKnownIncidentNotification } = require('./emailSender');
const { logEvent } = require('./ticketEvent');
const { processMessage } = require('./emailPipeline');

const SIMILAR_TICKET = {
  id: 42,
  title: 'Perte de connexion ERP — site Plateau',
  status: 'OPEN',
  requesterId: 7,
  secondaryRequesterId: null,
  requesterIds: [7],
  sourceEmail: 'premier.demandeur@prosuma.ci',
};

function buildMessage(overrides = {}) {
  return {
    id: 'graph-similar-1',
    from: { emailAddress: { address: 'second.demandeur@prosuma.ci', name: 'Second Demandeur' } },
    subject: "Impossible d'accéder à l'ERP depuis le site Yopougon",
    bodyPreview: "Même panne que Plateau : plus d'accès à l'ERP depuis ce matin.",
    body: { content: "<p>Même panne que Plateau : plus d'accès à l'ERP depuis ce matin.</p>" },
    receivedDateTime: new Date().toISOString(),
    conversationId: 'conv-similar-1',
    internetMessageHeaders: [],
    toRecipients: [],
    ccRecipients: [],
    ...overrides,
  };
}

function mockSenderIdentity({ isRequester }) {
  mockResolveSenderIdentity.mockImplementation(async ({ fromEmail }) => ({
    known: false,
    role: 'inconnu',
    teams: [],
    skills: [],
    fullName: null,
    email: fromEmail,
    isRequester,
  }));
}

describe('emailPipeline — incident similaire envoyé par un autre demandeur', () => {
  beforeEach(() => {
    jest.clearAllMocks();

    mockIncomingEmailFindUnique.mockResolvedValue(null);
    mockIncomingEmailCreate.mockResolvedValue({
      id: 1,
      bodyHtml: "<p>Même panne que Plateau : plus d'accès à l'ERP depuis ce matin.</p>",
    });
    mockIncomingEmailUpdate.mockImplementation(async ({ data }) => ({ id: 1, ...data }));
    mockTicketLinkCreateMany.mockResolvedValue({ count: 1 });
    mockTicketMessageCreate.mockResolvedValue({ id: 801, bodyHtml: '<p>message</p>' });
    mockTicketUpdate.mockResolvedValue({ impactedSites: ['Second Demandeur'], isMajorIncident: false });

    mockFindExistingTicket.mockResolvedValue(null);
    mockFindSimilarOpenTicket.mockResolvedValue({
      ticketId: SIMILAR_TICKET.id,
      ticketTitle: SIMILAR_TICKET.title,
      similarity: 1,
      method: 'SIMILAR_INCIDENT',
    });

    analyzeEmail.mockResolvedValue({
      summary: 'Perte de connexion ERP sur un second site',
      category: 'Réseau',
      priority: 'P2',
      isSpam: false,
      isInformational: false,
      requiresAction: true,
      confidence: 0.92,
      suggestedTitle: "Impossible d'accéder à l'ERP depuis le site Yopougon",
    });

    createTicketFromEmail.mockResolvedValue({ erpTicketId: 501 });
    prisma.ticket.findUnique.mockImplementation(async ({ where }) =>
      where.id === SIMILAR_TICKET.id
        ? SIMILAR_TICKET
        : {
            id: 501,
            title: "Impossible d'accéder à l'ERP depuis le site Yopougon",
            priority: 'P2',
            status: 'NEW',
            category: 'Réseau',
            createdAt: new Date(),
            assignedToId: null,
          }
    );
    prisma.$transaction = jest.fn(async (cb) => cb({
      ticket: { update: jest.fn() },
      ticketMessage: { create: jest.fn().mockResolvedValue({ id: 801 }) },
    }));
  });

  it("crée un ticket distinct, le lie à l'incident et n'absorbe pas le message", async () => {
    mockSenderIdentity({ isRequester: false });

    await processMessage(buildMessage(), { id: 1, emailAddress: 'support@prosuma.ci' });

    // Le message ne doit PAS être ajouté au suivi du ticket du premier demandeur.
    expect(mockTicketMessageCreate).not.toHaveBeenCalled();
    expect(sendKnownIncidentNotification).not.toHaveBeenCalled();

    // Une demande propre est bien créée.
    expect(createTicketFromEmail).toHaveBeenCalledTimes(1);

    // Elle est liée à l'incident d'origine (et le site reste comptabilisé).
    expect(mockTicketLinkCreateMany).toHaveBeenCalledWith({
      data: [{ ticketAId: SIMILAR_TICKET.id, ticketBId: 501, type: 'RELATED' }],
      skipDuplicates: true,
    });
    expect(mockAttachSiteToTicket).toHaveBeenCalledWith(
      SIMILAR_TICKET.id,
      'second.demandeur@prosuma.ci',
      'Second Demandeur'
    );

    expect(mockIncomingEmailUpdate).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 1 },
      data: expect.objectContaining({
        erpTicketId: 501,
        isNewTicket: true,
        aiIntent: 'NEW_TICKET_SIMILAR_INCIDENT',
      }),
    }));

    expect(logEvent).toHaveBeenCalledWith(
      501,
      'CREATED_FROM_SIMILAR_INCIDENT',
      'SYSTEM',
      expect.objectContaining({ originTicketId: SIMILAR_TICKET.id }),
    );
    expect(logEvent).toHaveBeenCalledWith(
      SIMILAR_TICKET.id,
      'SIMILAR_REQUEST_NEW_TICKET',
      'SYSTEM',
      expect.objectContaining({ targetTicketId: 501 }),
    );
  });

  it("rattache le message quand l'expéditeur est déjà demandeur du ticket similaire", async () => {
    mockSenderIdentity({ isRequester: true });

    await processMessage(buildMessage(), { id: 1, emailAddress: 'support@prosuma.ci' });

    // Même demandeur : le mail rejoint bien le suivi existant, aucun ticket créé.
    expect(mockTicketMessageCreate).toHaveBeenCalledTimes(1);
    expect(createTicketFromEmail).not.toHaveBeenCalled();
    expect(mockTicketLinkCreateMany).not.toHaveBeenCalled();
    expect(sendKnownIncidentNotification).toHaveBeenCalledTimes(1);
  });
});
