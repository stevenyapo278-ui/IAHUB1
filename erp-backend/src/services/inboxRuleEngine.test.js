const mockIncomingEmailFindUnique = jest.fn();
const mockIncomingEmailUpdate = jest.fn();
const mockTicketFindUnique = jest.fn();
const mockTicketUpdate = jest.fn();

jest.mock('../prismaClient', () => ({
  incomingEmail: {
    findUnique: (...args) => mockIncomingEmailFindUnique(...args),
    update: (...args) => mockIncomingEmailUpdate(...args),
  },
  ticket: {
    findUnique: (...args) => mockTicketFindUnique(...args),
    update: (...args) => mockTicketUpdate(...args),
  },
}));

const { applyRuleAction } = require('./inboxRuleEngine');

const autoAssignRule = {
  action: 'auto_assign',
  actionConfig: { assigneeId: 7 },
};

describe('inboxRuleEngine — auto_assign', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockIncomingEmailFindUnique.mockResolvedValue({ erpTicketId: 42 });
    mockTicketUpdate.mockResolvedValue({});
  });

  it('assigne le technicien et passe un ticket NEW en OPEN', async () => {
    mockTicketFindUnique.mockResolvedValue({ status: 'NEW' });

    await applyRuleAction(autoAssignRule, 1);

    expect(mockTicketUpdate).toHaveBeenCalledWith({
      where: { id: 42 },
      data: {
        assignedToId: 7,
        assignees: { connect: { id: 7 } },
        status: 'OPEN',
      },
    });
  });

  it.each(['SOLVED', 'CLOSED'])('ne modifie pas un ticket %s (jamais de réouverture par une règle inbox)', async (status) => {
    mockTicketFindUnique.mockResolvedValue({ status });

    await applyRuleAction(autoAssignRule, 1);

    expect(mockTicketUpdate).not.toHaveBeenCalled();
  });

  it.each(['OPEN', 'PLANNED', 'PENDING', 'WAITING_FOR_USER'])('conserve le statut %s lors de l\'assignation', async (status) => {
    mockTicketFindUnique.mockResolvedValue({ status });

    await applyRuleAction(autoAssignRule, 1);

    expect(mockTicketUpdate).toHaveBeenCalledWith({
      where: { id: 42 },
      data: {
        assignedToId: 7,
        assignees: { connect: { id: 7 } },
      },
    });
    expect(mockTicketUpdate.mock.calls[0][0].data.status).toBeUndefined();
  });
});
