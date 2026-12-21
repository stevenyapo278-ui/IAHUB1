// Tests de la gouvernance avancée des outils IA : aperçu seul (dry-run),
// activation par rôle, quota/débit par utilisateur et TTL de confirmation.
// Aucune base : réglages, audit et permissions sont mockés.

jest.mock('./systemSettings', () => ({
  getSystemSettings: jest.fn(),
}));

jest.mock('./auditLogService', () => ({
  auditLog: jest.fn(async () => ({})),
}));

jest.mock('../middleware/permissions', () => ({
  hasPermission: jest.fn(async () => true),
}));

const { getSystemSettings } = require('./systemSettings');
const { auditLog } = require('./auditLogService');
const { hasPermission } = require('../middleware/permissions');
const {
  authorizeToolCall,
  invalidatePolicyCache,
  _resetToolUsage,
  getConfirmationTtlSeconds,
  getToolGovernance,
  isKnownTool,
  getToolDefinition,
  listKnownTools,
} = require('./toolPolicy');
const { NEW_AI_TOOLS, NEW_TOOL_NAMES, buildOpenAITools, buildGeminiDeclarations } = require('../config/aiTools');

const TECH = { sub: 7, email: 'tech@prosuma.ci', role: 'TECHNICIAN' };
const ADMIN = { sub: 1, email: 'admin@prosuma.ci', role: 'ADMIN' };

const baseSettings = (overrides = {}) => ({
  aiEnabled: true,
  aiKillSwitch: false,
  aiWritesEnabled: true,
  aiDisabledTools: [],
  aiDryRun: false,
  aiRoleTools: null,
  aiToolRateLimitPerMinute: 0,
  aiToolDailyQuota: 0,
  aiConfirmationTtlSeconds: 600,
  ...overrides,
});

describe('toolPolicy — gouvernance avancée', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    invalidatePolicyCache();
    _resetToolUsage();
    getSystemSettings.mockResolvedValue(baseSettings());
    hasPermission.mockResolvedValue(true);
  });

  it('mode aperçu seul : autorise l’écriture en dry-run sans la considérer comme exécutée', async () => {
    getSystemSettings.mockResolvedValue(baseSettings({ aiDryRun: true }));

    const write = await authorizeToolCall({ tool: 'update_ticket', user: TECH, source: 'chat' });
    const external = await authorizeToolCall({ tool: 'send_ticket_report', user: TECH, source: 'chat' });
    const read = await authorizeToolCall({ tool: 'search_tickets', user: TECH, source: 'chat' });

    expect(write.allowed).toBe(true);
    expect(write.dryRun).toBe(true);
    expect(external.allowed).toBe(true);
    expect(external.dryRun).toBe(true);
    expect(read.allowed).toBe(true);
    expect(read.dryRun).toBeUndefined();
    expect(auditLog).toHaveBeenCalledWith('AI_DRY_RUN_PREVIEW', expect.objectContaining({
      targetLabel: 'update_ticket',
    }));
  });

  it('activation par rôle : un rôle restreint ne peut utiliser que ses outils', async () => {
    getSystemSettings.mockResolvedValue(baseSettings({
      aiRoleTools: { TECHNICIAN: ['search_tickets'], ADMIN: ['update_ticket'] },
    }));

    const allowedRead = await authorizeToolCall({ tool: 'search_tickets', user: TECH, source: 'chat' });
    const deniedWrite = await authorizeToolCall({ tool: 'update_ticket', user: TECH, source: 'chat' });
    const adminWrite = await authorizeToolCall({ tool: 'update_ticket', user: ADMIN, source: 'chat' });

    expect(allowedRead.allowed).toBe(true);
    expect(deniedWrite.allowed).toBe(false);
    expect(deniedWrite.code).toBe('ROLE_NOT_ALLOWED');
    expect(adminWrite.allowed).toBe(true);
    expect(auditLog).toHaveBeenCalledWith('AI_TOOL_DENIED', expect.objectContaining({
      metadata: expect.objectContaining({ tool: 'update_ticket', code: 'ROLE_NOT_ALLOWED' }),
    }));
  });

  it('un rôle absent de la cartographie n’est pas restreint', async () => {
    getSystemSettings.mockResolvedValue(baseSettings({
      aiRoleTools: { REQUESTER: ['search_tickets'] },
    }));

    const write = await authorizeToolCall({ tool: 'update_ticket', user: TECH, source: 'chat' });
    expect(write.allowed).toBe(true);
  });

  it('quota journalier : seule l’exécution confirmée est décomptée, pas la demande en attente', async () => {
    getSystemSettings.mockResolvedValue(baseSettings({ aiToolDailyQuota: 1 }));

    // Demandes en attente de confirmation : ne consomment rien.
    const pending1 = await authorizeToolCall({ tool: 'send_ticket_report', user: TECH, source: 'chat' });
    const pending2 = await authorizeToolCall({ tool: 'send_ticket_report', user: TECH, source: 'chat' });
    expect(pending1.allowed).toBe(true);
    expect(pending2.allowed).toBe(true);

    const firstExec = await authorizeToolCall({ tool: 'send_ticket_report', user: TECH, source: 'chat', confirmed: true });
    expect(firstExec.allowed).toBe(true);

    const secondExec = await authorizeToolCall({ tool: 'send_ticket_report', user: TECH, source: 'chat', confirmed: true });
    expect(secondExec.allowed).toBe(false);
    expect(secondExec.code).toBe('TOOL_DAILY_QUOTA_EXCEEDED');

    // Une lecture n'est jamais décomptée.
    invalidatePolicyCache();
    getSystemSettings.mockResolvedValue(baseSettings({ aiToolDailyQuota: 0, aiToolRateLimitPerMinute: 1 }));
    const read = await authorizeToolCall({ tool: 'search_tickets', user: TECH, source: 'chat' });
    expect(read.allowed).toBe(true);
  });

  it('débit par minute : bloque au-delà de la limite', async () => {
    getSystemSettings.mockResolvedValue(baseSettings({ aiToolRateLimitPerMinute: 1 }));

    const first = await authorizeToolCall({ tool: 'create_ticket', user: TECH, source: 'chat' });
    const second = await authorizeToolCall({ tool: 'create_ticket', user: TECH, source: 'chat' });

    expect(first.allowed).toBe(true);
    expect(second.allowed).toBe(false);
    expect(second.code).toBe('TOOL_RATE_LIMITED');
    expect(second.message).toMatch(/Trop d'actions/);
  });

  it('expose le TTL configuré et la gouvernance courante', async () => {
    getSystemSettings.mockResolvedValue(baseSettings({
      aiConfirmationTtlSeconds: 120,
      aiToolDailyQuota: 50,
      aiToolRateLimitPerMinute: 5,
      aiDryRun: true,
      aiRoleTools: { HOTLINE: ['search_tickets'] },
    }));

    expect(await getConfirmationTtlSeconds()).toBe(120);
    const gov = await getToolGovernance();
    expect(gov).toEqual({
      dryRun: true,
      roleTools: { HOTLINE: ['search_tickets'] },
      rateLimitPerMinute: 5,
      dailyQuota: 50,
      confirmationTtlSeconds: 120,
    });
  });
});

describe('aiTools — registre partagé chat/vocal', () => {
  it('chaque nouvel outil est connu de la politique avec le bon type', () => {
    for (const def of NEW_AI_TOOLS) {
      expect(isKnownTool(def.name)).toBe(true);
      const registered = getToolDefinition(def.name);
      expect(registered.kind).toBe(def.kind);
      expect(Boolean(registered.requiresConfirmation)).toBe(def.requiresConfirmation === true);
      if (def.permission) expect(registered.permission).toBe(def.permission);
    }
  });

  it('génère les déclarations OpenAI et Gemini avec des noms uniques', () => {
    const openai = buildOpenAITools();
    const gemini = buildGeminiDeclarations();
    expect(openai).toHaveLength(NEW_AI_TOOLS.length);
    expect(gemini).toHaveLength(NEW_AI_TOOLS.length);
    expect(new Set(NEW_TOOL_NAMES).size).toBe(NEW_AI_TOOLS.length);
    expect(openai[0]).toEqual(expect.objectContaining({ type: 'function', function: expect.objectContaining({ name: 'schedule_ticket_report' }) }));
    expect(gemini[0]).toEqual(expect.objectContaining({ name: 'schedule_ticket_report', parameters: expect.any(Object) }));
  });

  it('liste les outils connus avec leurs métadonnées', () => {
    const tools = listKnownTools();
    const schedule = tools.find((t) => t.name === 'schedule_ticket_report');
    expect(schedule).toEqual(expect.objectContaining({
      kind: 'write',
      permission: 'automation.manage',
      requiresConfirmation: true,
    }));
    expect(tools.find((t) => t.name === 'get_sla_risk_tickets').kind).toBe('read');
    expect(tools.find((t) => t.name === 'reply_requester').kind).toBe('external');
  });
});
