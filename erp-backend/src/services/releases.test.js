// Journal des nouveautés : le fichier de données doit rester cohérent et
// l'API ne doit présenter que les versions postérieures à la dernière visite.
const fs = require('fs');
const {
    assertValidReleases,
    getCurrentVersion,
    getReleases,
    getRelease,
    getUnseenReleases,
    RELEASES_FILE,
} = require('./releases');

const raw = JSON.parse(fs.readFileSync(RELEASES_FILE, 'utf8'));

describe('releases.json', () => {
    it('est valide', () => {
        expect(() => assertValidReleases(raw)).not.toThrow();
    });

    it('expose la version courante en tête', () => {
        const releases = getReleases();
        expect(releases.length).toBeGreaterThan(0);
        expect(releases[0].version).toBe(getCurrentVersion());
        expect(raw.currentVersion).toBe(getCurrentVersion());
    });

    it('rejette une version courante incohérente', () => {
        const broken = { ...raw, currentVersion: '0.0.1' };
        expect(() => assertValidReleases(broken)).toThrow(/currentVersion/);
    });

    it('rejette un type de nouveauté inconnu', () => {
        const broken = {
            currentVersion: '9.9.9',
            releases: [{
                version: '9.9.9',
                date: '2026-01-01',
                title: 'Test',
                highlights: [{ type: 'inconnu', text: 'x' }],
            }],
        };
        expect(() => assertValidReleases(broken)).toThrow(/type invalide/);
    });

    it('rejette un tri incorrect', () => {
        const broken = {
            currentVersion: '1.0.0',
            releases: [
                { version: '1.0.0', date: '2026-01-01', title: 'A', highlights: [{ type: 'feat', text: 'a' }] },
                { version: '2.0.0', date: '2026-01-02', title: 'B', highlights: [{ type: 'feat', text: 'b' }] },
            ],
        };
        expect(() => assertValidReleases(broken)).toThrow(/triées/);
    });
});

describe('getRelease / getUnseenReleases', () => {
    const currentVersion = getCurrentVersion();
    const releases = getReleases();

    it('retrouve une release par sa version', () => {
        expect(getRelease(currentVersion)?.version).toBe(currentVersion);
        expect(getRelease('0.0.0')).toBeNull();
    });

    it('ne renvoie que la dernière version à un utilisateur jamais informé', () => {
        const unseen = getUnseenReleases(null);
        expect(unseen).toHaveLength(1);
        expect(unseen[0].version).toBe(currentVersion);
    });

    it('renvoie toutes les versions postérieures à la dernière visite', () => {
        const previous = releases[1]?.version;
        if (!previous) return; // un seul release publié
        const unseen = getUnseenReleases(previous);
        expect(unseen.every((release) => release.version !== previous)).toBe(true);
        expect(unseen[0].version).toBe(currentVersion);
        expect(unseen.length).toBeLessThan(releases.length);
    });

    it('ne renvoie rien si la version courante a déjà été vue', () => {
        expect(getUnseenReleases(currentVersion)).toEqual([]);
    });

    it('ignore une référence invalide (retombe sur la dernière version)', () => {
        expect(getUnseenReleases('pas-une-version')).toHaveLength(1);
    });
});
