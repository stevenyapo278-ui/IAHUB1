// /api/releases — journal des nouveautés.
// On vérifie que l'API ne présente à chaque utilisateur que les versions
// postérieures à sa dernière visite, et que l'accusé de lecture ne régresse
// jamais (deux onglets sur des builds différents).

jest.mock('../prismaClient', () => ({
    user: { findUnique: jest.fn(), update: jest.fn() },
}));

const router = require('./releases.routes');
const prisma = require('../prismaClient');
const { getCurrentVersion, getReleases } = require('../services/releases');

function findRoute(method, path) {
    return router.stack.find((layer) => layer.route && layer.route.path === path && layer.route.methods[method]);
}

function makeRes() {
    return {
        statusCode: 200,
        body: undefined,
        status(code) { this.statusCode = code; return this; },
        json(payload) { this.body = payload; return this; },
    };
}

async function call(method, path, req = {}) {
    const route = findRoute(method, path);
    expect(route).toBeTruthy();
    const res = makeRes();
    req.method = method.toUpperCase();
    req.user = req.user || { sub: '7', email: 'user@x.ci' };
    // Le dernier handler de la route (les éventuels middlewares de route sont avant)
    await route.route.stack[route.route.stack.length - 1].handle(req, res);
    return res;
}

const CURRENT = getCurrentVersion();
const RELEASES = getReleases();
const PREVIOUS = RELEASES[1]?.version || null;

function mockUser(lastSeenVersion) {
    let state = { lastSeenVersion, lastSeenVersionAt: lastSeenVersion ? new Date('2026-12-01') : null };
    prisma.user.findUnique.mockImplementation(async () => ({ ...state }));
    prisma.user.update.mockImplementation(async ({ data }) => {
        state = { ...state, ...data };
        return { ...state };
    });
    return () => state;
}

beforeEach(() => {
    jest.clearAllMocks();
});

describe('GET /current', () => {
    it('signale les nouveautés pour un utilisateur jamais informé', async () => {
        mockUser(null);
        const res = await call('get', '/current');
        expect(res.statusCode).toBe(200);
        expect(res.body.currentVersion).toBe(CURRENT);
        expect(res.body.hasUnseen).toBe(true);
        expect(res.body.unseen).toHaveLength(1);
        expect(res.body.unseen[0].version).toBe(CURRENT);
    });

    it('ne signale rien si la version courante a déjà été vue', async () => {
        mockUser(CURRENT);
        const res = await call('get', '/current');
        expect(res.body.hasUnseen).toBe(false);
        expect(res.body.unseen).toEqual([]);
    });

    it('signale les versions intermédiaires à un utilisateur en retard', async () => {
        if (!PREVIOUS) return;
        mockUser(PREVIOUS);
        const res = await call('get', '/current');
        expect(res.body.hasUnseen).toBe(true);
        expect(res.body.unseen[0].version).toBe(CURRENT);
        expect(res.body.unseen.every((release) => release.version !== PREVIOUS)).toBe(true);
    });

    it('refuse un utilisateur sans identifiant', async () => {
        const res = await call('get', '/current', { user: {} });
        expect(res.statusCode).toBe(401);
    });
});

describe('POST /seen', () => {
    it('mémorise la version courante et renvoie l’état à jour', async () => {
        const read = mockUser(PREVIOUS);
        const res = await call('post', '/seen', { body: {} });
        expect(res.statusCode).toBe(200);
        expect(prisma.user.update).toHaveBeenCalledTimes(1);
        expect(read().lastSeenVersion).toBe(CURRENT);
        expect(res.body.hasUnseen).toBe(false);
    });

    it('accepte une version explicite connue', async () => {
        const read = mockUser(null);
        const res = await call('post', '/seen', { body: { version: PREVIOUS || CURRENT } });
        expect(res.statusCode).toBe(200);
        expect(read().lastSeenVersion).toBe(PREVIOUS || CURRENT);
    });

    it('ne régresse jamais la version déjà vue', async () => {
        if (!PREVIOUS) return;
        const read = mockUser(CURRENT);
        const res = await call('post', '/seen', { body: { version: PREVIOUS } });
        expect(res.statusCode).toBe(200);
        expect(prisma.user.update).not.toHaveBeenCalled();
        expect(read().lastSeenVersion).toBe(CURRENT);
    });

    it('rejette une version au format invalide', async () => {
        mockUser(null);
        const res = await call('post', '/seen', { body: { version: 'v1' } });
        expect(res.statusCode).toBe(400);
        expect(prisma.user.update).not.toHaveBeenCalled();
    });

    it('retombe sur la version courante si la version est inconnue du journal', async () => {
        const read = mockUser(null);
        const res = await call('post', '/seen', { body: { version: '99.0.0' } });
        expect(res.statusCode).toBe(200);
        expect(read().lastSeenVersion).toBe(CURRENT);
    });

    it('refuse un utilisateur sans identifiant', async () => {
        const res = await call('post', '/seen', { user: {}, body: {} });
        expect(res.statusCode).toBe(401);
        expect(prisma.user.update).not.toHaveBeenCalled();
    });
});

describe('GET /', () => {
    it('renvoie l’historique complet', async () => {
        const res = await call('get', '/');
        expect(res.body.currentVersion).toBe(CURRENT);
        expect(res.body.releases.length).toBe(RELEASES.length);
    });
});
