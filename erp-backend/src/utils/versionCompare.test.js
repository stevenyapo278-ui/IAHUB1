const {
    isValidVersion,
    parseVersion,
    compareVersions,
    isNewerThan,
    maxVersion,
} = require('./versionCompare');

describe('isValidVersion', () => {
    it('accepte MAJOR.MINOR.PATCH', () => {
        expect(isValidVersion('1.0.0')).toBe(true);
        expect(isValidVersion('12.34.56')).toBe(true);
        expect(isValidVersion(' 1.2.3 ')).toBe(true);
    });

    it('refuse les formats non SemVer', () => {
        expect(isValidVersion('1.0')).toBe(false);
        expect(isValidVersion('v1.0.0')).toBe(false);
        expect(isValidVersion('1.0.0-beta')).toBe(false);
        expect(isValidVersion('')).toBe(false);
        expect(isValidVersion(null)).toBe(false);
        expect(isValidVersion(undefined)).toBe(false);
    });
});

describe('parseVersion', () => {
    it('retourne le triplet numérique', () => {
        expect(parseVersion('2.10.3')).toEqual([2, 10, 3]);
    });

    it('lève une erreur sur une version invalide', () => {
        expect(() => parseVersion('1.0')).toThrow(/Version invalide/);
    });
});

describe('compareVersions', () => {
    it('compare numériquement chaque segment (pas lexicalement)', () => {
        expect(compareVersions('1.10.0', '1.9.0')).toBe(1);
        expect(compareVersions('1.9.0', '1.10.0')).toBe(-1);
        expect(compareVersions('2.0.0', '1.99.99')).toBe(1);
        expect(compareVersions('1.0.10', '1.0.9')).toBe(1);
    });

    it('retourne 0 pour des versions identiques', () => {
        expect(compareVersions('1.2.0', '1.2.0')).toBe(0);
    });
});

describe('isNewerThan', () => {
    it('considère une référence absente comme « jamais vu »', () => {
        expect(isNewerThan('1.0.0', null)).toBe(true);
        expect(isNewerThan('1.0.0', undefined)).toBe(true);
        expect(isNewerThan('1.0.0', '')).toBe(true);
    });

    it('compare à la référence fournie', () => {
        expect(isNewerThan('1.2.0', '1.1.0')).toBe(true);
        expect(isNewerThan('1.2.0', '1.2.0')).toBe(false);
        expect(isNewerThan('1.1.0', '1.2.0')).toBe(false);
    });
});

describe('maxVersion', () => {
    it('renvoie la version la plus haute', () => {
        expect(maxVersion(['1.0.0', '1.10.0', '1.2.0'])).toBe('1.10.0');
    });

    it('ignore les valeurs invalides et gère une liste vide', () => {
        expect(maxVersion(['1.0.0', 'oops', null])).toBe('1.0.0');
        expect(maxVersion([])).toBeNull();
        expect(maxVersion(null)).toBeNull();
    });
});
