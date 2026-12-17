const { PERMISSION_KEYS, PERMISSION_LABELS, sanitizePermissions } = require('./permissions');

describe('permissions — registre et nettoyage', () => {
  it('chaque clé du registre a un libellé affichable', () => {
    expect(Object.keys(PERMISSION_LABELS).sort()).toEqual([...PERMISSION_KEYS].sort());
  });

  it('retire les clés obsolètes/inconnues et déduplique en conservant l\'ordre', () => {
    expect(sanitizePermissions([
      'tickets.create', 'tickets.view', 'dashboard.view',
      'tickets.escalate', 'tickets.view', 'glpi.manage', null, 42,
    ])).toEqual(['tickets.view', 'tickets.escalate']);
  });

  it('tolère une valeur non tableau', () => {
    expect(sanitizePermissions(undefined)).toEqual([]);
    expect(sanitizePermissions(null)).toEqual([]);
    expect(sanitizePermissions('tickets.view')).toEqual([]);
  });
});
