// ── Budget de temps des appels IA ───────────────────────────────────────────
// Les analyses déclenchées par une action utilisateur (ex. classification des
// comptes applicatifs à la résolution) passent un `timeoutMs` court. Ce budget
// doit être appliqué à la requête réseau, sinon un provider lent bloque l'action
// jusqu'au timeout par défaut (60 s par tentative et par modèle de secours).
const { makeAIRequest } = require('./aiTicketComparison');

describe('makeAIRequest — budget de temps', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('avorte la requête quand le budget timeoutMs est dépassé', async () => {
    global.fetch = jest.fn((url, opts) => new Promise((resolve, reject) => {
      const signal = opts?.signal;
      if (!signal) return; // ne devrait pas arriver : un signal est toujours fourni
      signal.addEventListener('abort', () => {
        const err = new Error('The operation was aborted due to timeout');
        err.name = 'TimeoutError';
        reject(err);
      });
    }));

    const startedAt = Date.now();
    await expect(
      makeAIRequest('openai', 'https://example.invalid/v1', 'test-key', 'test-model', 'prompt', 10, { timeoutMs: 120 })
    ).rejects.toThrow(/abort/i);

    // Large marge : on vérifie surtout que l'on n'attend pas les 60 s par défaut.
    expect(Date.now() - startedAt).toBeLessThan(2000);
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  it('transmet thinkingConfig quand thinkingBudget est fourni (Gemini)', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ candidates: [{ content: { parts: [{ text: '{}' }] } }] }),
    });

    await makeAIRequest('gemini', 'https://example.invalid/v1beta', 'test-key', 'gemini-test', 'prompt', 64, {
      timeoutMs: 1000,
      thinkingBudget: 0,
    });

    const [, opts] = global.fetch.mock.calls[0];
    const body = JSON.parse(opts.body);
    expect(body.generationConfig.thinkingConfig).toEqual({ thinkingBudget: 0 });
    expect(body.generationConfig.maxOutputTokens).toBe(64);
  });
});
