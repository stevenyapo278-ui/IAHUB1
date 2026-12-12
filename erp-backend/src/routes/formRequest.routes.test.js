// POST /api/form-requests/:id/submit — soumission du formulaire de demande de
// reporting -> Ticket. Vérifie les valeurs par défaut, l'application du bloc
// d'affectation configuré dans Paramètres (jamais saisi par le demandeur) et
// les rejets. Prisma + SLA mockés ; authenticate est appelé avec un vrai JWT
// (utilisateur mocké en DB).

jest.mock('../prismaClient', () => ({
  formDefinition: { findMany: jest.fn(), findUnique: jest.fn() },
  ticket: { create: jest.fn() },
  formSubmission: { create: jest.fn() },
  ticketEvent: { create: jest.fn() },
  ticketApproval: { create: jest.fn() },
  user: { findUnique: jest.fn(), findFirst: jest.fn(), findMany: jest.fn() },
  authSession: { findUnique: jest.fn(), update: jest.fn().mockResolvedValue({}), updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
  team: { findUnique: jest.fn(), findFirst: jest.fn() },
  location: { findUnique: jest.fn(), findMany: jest.fn() },
  requesterLocation: { findMany: jest.fn(), upsert: jest.fn() },
}));
jest.mock('../services/slaService', () => ({ applySla: jest.fn() }));
// Le service d'e-mail n'est pas chargé : on ne teste ici que son déclenchement.
jest.mock('../services/hierarchicalApproval', () => ({
  MANAGER_KEY: 'VALIDATION - E-MAIL DU SUPERIEUR HIERARCHIQUE',
  CC_KEY: 'VALIDATION - COPIE (CC)',
  sendManagerApprovalEmail: jest.fn().mockResolvedValue(undefined),
}));

const jwt = require('jsonwebtoken');
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test_jwt_secret_for_ci';
const router = require('./formRequest.routes');
const prisma = require('../prismaClient');
const { applySla } = require('../services/slaService');
const { sendManagerApprovalEmail, MANAGER_KEY, CC_KEY } = require('../services/hierarchicalApproval');

const TOKEN = jwt.sign(
  { sub: 1, role: 'SUPERADMIN', sid: 'test-session', tv: 0, sst: Math.floor(Date.now() / 1000) },
  process.env.JWT_SECRET
);
const AUTH_USER = {
  id: 1, email: 'super@prosuma.ci', fullName: 'Super Admin',
  role: 'SUPERADMIN', roles: [], teamId: null, isActive: true, tokenVersion: 0,
};

const SIMPLE_FORM = {
  id: 1, name: 'FORMULAIRE DE DEMANDE DE REPORTING CYRUS',
  sections: [{
    name: 'DEMANDEUR', order: 1, uuid: 's1',
    questions: [{ name: 'OBJET DE LA DEMANDE', fieldtype: 'text', required: true, uuid: 'q1' }],
  }],
};

// Même formulaire, avec le bloc d'affectation configuré côté Paramètres
// (aucune question spéciale : le demandeur ne voit que des champs classiques).
const ASSIGNED_FORM = {
  id: 2, name: 'F-REPORTING',
  assignment: {
    teamId: 1, assignedToId: 2, priority: 'P1', type: 'INCIDENT',
    urgency: 'HIGH', locationId: 3, source: 'Phone',
  },
  sections: [{
    name: 'DEMANDEUR', order: 1, uuid: 's1',
    questions: [{ name: 'OBJET DE LA DEMANDE', fieldtype: 'text', required: true, uuid: 'q1' }],
  }],
};

// Formulaire avec conditions « obligatoire si » (case cochée / liste multiple)
const CONDITIONAL_FORM = {
  id: 3, name: 'F-COND',
  sections: [{
    name: 'DEMANDEUR', order: 1, uuid: 's1',
    questions: [
      { name: 'OBJET DE LA DEMANDE', fieldtype: 'text', required: true, uuid: 'q0' },
      { name: 'VALIDATION DIRECTEUR', fieldtype: 'checkboxes', required: false, uuid: 'q1' },
      { name: 'MOTIF', fieldtype: 'text', required: false, requiredIf: { question: 'VALIDATION DIRECTEUR' }, uuid: 'q2' },
      { name: 'STATUT ARTICLE', fieldtype: 'multiselect', required: false, uuid: 'q3' },
      { name: 'COMMENTAIRE', fieldtype: 'text', required: false, requiredIf: { question: 'STATUT ARTICLE', equals: 'AC ACTIF' }, uuid: 'q4' },
    ],
  }],
};

// Formulaire avec validation hiérarchique conditionnelle (bloc « Validation
// supérieure » de l'éditeur) : case cochée → e-mail du supérieur exigé.
const APPROVAL_FORM = {
  id: 4, name: 'F-APPROVAL',
  approval: { enabled: true, trigger: { question: 'VALIDATION DIRECTEUR' } },
  sections: [{
    name: 'DEMANDEUR', order: 1, uuid: 's1',
    questions: [
      { name: 'OBJET DE LA DEMANDE', fieldtype: 'text', required: true, uuid: 'q0' },
      { name: 'VALIDATION DIRECTEUR', fieldtype: 'checkboxes', required: false, uuid: 'q1' },
    ],
  }],
};

// Formulaire avec validation hiérarchique SYSTÉMATIQUE (mode « always ») :// toute demande doit être validée par le supérieur, sans champ déclencheur.
const ALWAYS_APPROVAL_FORM = {
  id: 5, name: 'F-ALWAYS',
  approval: { enabled: true, mode: 'always' },
  sections: [{
    name: 'DEMANDEUR', order: 1, uuid: 's1',
    questions: [{ name: 'OBJET DE LA DEMANDE', fieldtype: 'text', required: true, uuid: 'q0' }],
  }],
};

function findRoute(method, path) {
  return router.stack.find((l) => l.route && l.route.path === path && l.route.methods[method]);
}

function makeRes() {
  return {
    statusCode: 200,
    body: undefined,
    headers: {},
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; },
    set(key, value) { this.headers[key] = value; return this; },
  };
}

const call = async (method, path, req) => {
  const route = findRoute(method, path);
  expect(route).toBeTruthy();
  const res = makeRes();
  req.method = method.toUpperCase();
  req.query = req.query || {};
  req.headers = { authorization: `Bearer ${TOKEN}` };
  req.originalUrl = `${path}?${JSON.stringify({ params: req.params || {}, query: req.query || {} })}`;
  const stack = route.route.stack.map((l) => l.handle);
  let responded = false;
  const origJson = res.json.bind(res);
  res.json = (payload) => { responded = true; origJson(payload); return res; };
  for (let i = 0; i < stack.length && !responded; i += 1) {
    const fn = stack[i];
    if (fn.length >= 3) {
      await new Promise((resolve, reject) => {
        const onNext = (err) => (err ? reject(err) : resolve());
        const jsonBefore = res.json;
        res.json = (payload) => { responded = true; jsonBefore(payload); resolve(); return res; };
        try { fn(req, res, onNext); } catch (e) { reject(e); }
      });
    } else {
      await fn(req, res);
    }
  }
  return res;
};

const ticketData = () => prisma.ticket.create.mock.calls[0][0].data;

beforeEach(() => {
  jest.clearAllMocks();
  prisma.ticket.create.mockResolvedValue({ id: 42 });
  prisma.formSubmission.create.mockResolvedValue({ id: 1 });
  prisma.ticketEvent.create.mockResolvedValue({ id: 1 });
  applySla.mockResolvedValue(undefined);
  // Aucun lieu appris pour le demandeur de test et aucun lieu en base : la
  // résolution stricte échoue → le ticket reste « INDÉTERMINÉ » (défaut).
  prisma.requesterLocation.findMany.mockResolvedValue([]);
  prisma.requesterLocation.upsert.mockResolvedValue({});
  prisma.location.findMany.mockResolvedValue([]);
  prisma.authSession.findUnique.mockImplementation(async ({ where }) => ({
    id: where.id,
    userId: 1,
    revokedAt: null,
    sessionStart: new Date(),
    lastActivityAt: new Date(),
    expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    user: AUTH_USER,
  }));
  prisma.user.findUnique.mockImplementation(async ({ where, select }) => {
    if (select && select.isActive) return AUTH_USER;
    if (where.id === 999) return null;
    return { id: where.id, fullName: `Tech ${where.id}` };
  });
  // Le supérieur doit être un compte actif de la plateforme (lookup insensible à la casse).
  prisma.user.findFirst.mockImplementation(async ({ where }) => {
    const email = String(where?.email?.equals || '').toLowerCase();
    if (email === 'boss@x.ci') return { id: 9, email: 'boss@x.ci', fullName: 'Boss' };
    return null;
  });
  // Les personnes en copie doivent aussi être des comptes actifs : par défaut,
  // toutes les adresses bien formées sont considérées comme existantes.
  prisma.user.findMany.mockImplementation(async ({ where }) => {
    const emails = where?.email?.in || [];
    return emails.map((email) => ({ email }));
  });
});

describe('POST /:id/submit — basique', () => {
  it('formulaire introuvable → 404', async () => {
    prisma.formDefinition.findUnique.mockResolvedValue(null);
    const res = await call('post', '/:id/submit', { params: { id: '77' }, body: { answers: {} } });
    expect(res.statusCode).toBe(404);
    expect(prisma.ticket.create).not.toHaveBeenCalled();
  });

  it('champ obligatoire manquant → 400', async () => {
    prisma.formDefinition.findUnique.mockResolvedValue(SIMPLE_FORM);
    const res = await call('post', '/:id/submit', { params: { id: '1' }, body: { answers: {} } });
    expect(res.statusCode).toBe(400);
    expect(res.body.error).toContain('obligatoires manquants');
    expect(res.body.error).toContain('OBJET DE LA DEMANDE');
    expect(prisma.ticket.create).not.toHaveBeenCalled();
  });

  it('soumission simple → ticket avec valeurs par défaut + SLA', async () => {
    prisma.formDefinition.findUnique.mockResolvedValue(SIMPLE_FORM);
    const answers = { 'OBJET DE LA DEMANDE': 'État des ventes' };
    const res = await call('post', '/:id/submit', { params: { id: '1' }, body: { answers } });

    expect(res.statusCode).toBe(201);
    expect(res.body.ticketId).toBe(42);
    expect(ticketData()).toMatchObject({
      title: 'INDÉTERMINÉ : ÉTAT DES VENTES',
      status: 'NEW',
      priority: 'P3',
      type: 'REQUEST',
      urgency: 'MEDIUM',
      impact: 'MEDIUM',
      source: 'Formulaire',
      origin: 'PORTAIL',
      category: 'Demande reporting',
      teamId: null,
      assignedToId: null,
      locationId: null,
      locationName: 'INDÉTERMINÉ',
      requesterIds: [1],
    });
    expect(ticketData().assignees).toBeUndefined();
    expect(ticketData().observers).toBeUndefined();
    expect(applySla).toHaveBeenCalledWith(expect.objectContaining({ id: 42 }));
    expect(prisma.formSubmission.create).toHaveBeenCalledWith({
      data: { formId: 1, ticketId: 42, submittedById: 1, answers },
    });
  });
});

describe('POST /:id/submit — affectation configurée dans Paramètres', () => {
  const answers = { 'OBJET DE LA DEMANDE': 'État des ventes' };

  function mockAssigned() {
    prisma.formDefinition.findUnique.mockResolvedValue(ASSIGNED_FORM);
    prisma.team.findUnique.mockResolvedValue({ id: 1, name: 'Niveau 1', defaultObservers: [{ id: 9 }] });
    prisma.location.findUnique.mockResolvedValue({ id: 3, name: 'Siège', completename: 'Siège > Accueil' });
  }

  it('applique équipe/technicien/priorité/type/urgence/lieu/source sur le ticket', async () => {
    mockAssigned();
    const res = await call('post', '/:id/submit', { params: { id: '2' }, body: { answers } });

    expect(res.statusCode).toBe(201);
    expect(ticketData()).toMatchObject({
      title: 'SIÈGE > ACCUEIL : ÉTAT DES VENTES',
      priority: 'P1',
      type: 'INCIDENT',
      urgency: 'HIGH',
      impact: 'MEDIUM',
      source: 'Phone',
      teamId: 1,
      assignedToId: 2,
      locationId: 3,
      locationName: 'Siège > Accueil',
      assignees: { connect: [{ id: 2 }] },
      observers: { connect: [{ id: 9 }] },
    });
    expect(prisma.team.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 1 } }));
    expect(prisma.user.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 2 } }));
  });

  it("le corps du ticket ne contient que les réponses du demandeur (pas l'affectation)", async () => {
    mockAssigned();
    await call('post', '/:id/submit', { params: { id: '2' }, body: { answers } });
    const { content, teamId, assignedToId } = ticketData();
    expect(content).toContain('OBJET DE LA DEMANDE : État des ventes');
    expect(content).not.toContain('Niveau 1');
    expect(content).not.toContain('Tech 2');
    expect(teamId).toBe(1);
    expect(assignedToId).toBe(2);
  });

  it('sans affectation configurée → défauts conservés (aucune requête ressource)', async () => {
    prisma.formDefinition.findUnique.mockResolvedValue(SIMPLE_FORM);
    const res = await call('post', '/:id/submit', { params: { id: '1' }, body: { answers } });
    expect(res.statusCode).toBe(201);
    expect(ticketData()).toMatchObject({
      priority: 'P3', type: 'REQUEST', source: 'Formulaire', teamId: null, assignedToId: null,
    });
    expect(prisma.team.findUnique).not.toHaveBeenCalled();
    expect(prisma.location.findUnique).not.toHaveBeenCalled();
  });

  it('ressource supprimée depuis la configuration → ticket créé sans elle (non bloquant)', async () => {
    prisma.formDefinition.findUnique.mockResolvedValue(ASSIGNED_FORM);
    prisma.team.findUnique.mockResolvedValue(null);
    prisma.location.findUnique.mockResolvedValue(null);
    prisma.user.findUnique.mockImplementation(async ({ where, select }) => {
      if (select && select.isActive) return AUTH_USER;
      return null; // technicien supprimé
    });
    const res = await call('post', '/:id/submit', { params: { id: '2' }, body: { answers } });
    expect(res.statusCode).toBe(201);
    expect(ticketData()).toMatchObject({
      priority: 'P1', teamId: null, assignedToId: null, locationId: null, locationName: 'INDÉTERMINÉ',
    });
    expect(ticketData().assignees).toBeUndefined();
    expect(ticketData().observers).toBeUndefined();
  });

  it('valeur d’affectation invalide en base → défaut appliqué (plutôt que de bloquer)', async () => {
    prisma.formDefinition.findUnique.mockResolvedValue({
      ...ASSIGNED_FORM, assignment: { priority: 'P9', teamId: 'abc' },
    });
    const res = await call('post', '/:id/submit', { params: { id: '2' }, body: { answers } });
    expect(res.statusCode).toBe(201);
    expect(ticketData()).toMatchObject({ priority: 'P3', type: 'REQUEST', teamId: null });
    expect(prisma.team.findUnique).not.toHaveBeenCalled();
  });

  it('aucune équipe configurée → rattache le service dont la catégorie est le domaine', async () => {
    prisma.formDefinition.findUnique.mockResolvedValue({ ...SIMPLE_FORM, category: 'Réseau' });
    prisma.team.findFirst.mockResolvedValue({ id: 5, defaultObservers: [{ id: 9 }] });
    const res = await call('post', '/:id/submit', { params: { id: '1' }, body: { answers } });

    expect(res.statusCode).toBe(201);
    expect(prisma.team.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { category: { equals: 'Réseau', mode: 'insensitive' } },
    }));
    expect(ticketData()).toMatchObject({
      category: 'Réseau',
      teamId: 5,
      observers: { connect: [{ id: 9 }] },
    });
  });
});

describe('POST /:id/submit — lieu du demandeur (nomenclature « LIEU : ACTION »)', () => {
  const answers = { 'OBJET DE LA DEMANDE': 'État des ventes' };

  it('un seul lieu associé au demandeur → repris sur le ticket et dans le titre', async () => {
    prisma.formDefinition.findUnique.mockResolvedValue(SIMPLE_FORM);
    prisma.requesterLocation.findMany.mockResolvedValue([
      { locationId: 7, location: { id: 7, name: 'Marcory', completename: 'Siège > Marcory' } },
    ]);
    const res = await call('post', '/:id/submit', { params: { id: '1' }, body: { answers } });

    expect(res.statusCode).toBe(201);
    expect(prisma.requesterLocation.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { email: 'super@prosuma.ci', location: { isActive: true } },
    }));
    expect(ticketData()).toMatchObject({
      locationId: 7,
      locationName: 'Marcory',
      title: 'MARCORY : ÉTAT DES VENTES',
    });
  });

  it('plusieurs lieux associés → ambigu, aucun lieu deviné (INDÉTERMINÉ)', async () => {
    prisma.formDefinition.findUnique.mockResolvedValue(SIMPLE_FORM);
    prisma.requesterLocation.findMany.mockResolvedValue([
      { locationId: 7, location: { id: 7, name: 'Marcory', completename: 'Siège > Marcory' } },
      { locationId: 8, location: { id: 8, name: 'Cocody', completename: 'Siège > Cocody' } },
    ]);
    const res = await call('post', '/:id/submit', { params: { id: '1' }, body: { answers } });

    expect(res.statusCode).toBe(201);
    expect(ticketData()).toMatchObject({
      locationId: null,
      locationName: 'INDÉTERMINÉ',
      title: 'INDÉTERMINÉ : ÉTAT DES VENTES',
    });
    // Ambigu → on ne tente même pas la détection e-mail/nom.
    expect(prisma.location.findMany).not.toHaveBeenCalled();
  });

  it('aucun lien → détection stricte e-mail/nom, puis apprentissage du lien', async () => {
    prisma.formDefinition.findUnique.mockResolvedValue(SIMPLE_FORM);
    prisma.location.findMany.mockResolvedValue([
      { id: 11, name: 'Prosuma', completename: 'Prosuma' },
    ]);
    const res = await call('post', '/:id/submit', { params: { id: '1' }, body: { answers } });

    expect(res.statusCode).toBe(201);
    expect(ticketData()).toMatchObject({
      locationId: 11,
      locationName: 'Prosuma',
      title: 'PROSUMA : ÉTAT DES VENTES',
    });
    // La détection alimente RequesterLocation pour les prochaines demandes.
    expect(prisma.requesterLocation.upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { email_locationId: { email: 'super@prosuma.ci', locationId: 11 } },
      create: { email: 'super@prosuma.ci', locationId: 11 },
    }));
  });

  it('le lieu configuré dans le formulaire reste prioritaire sur celui du demandeur', async () => {
    mockAssignedLocationOnly();
    const res = await call('post', '/:id/submit', { params: { id: '2' }, body: { answers } });

    expect(res.statusCode).toBe(201);
    expect(ticketData()).toMatchObject({
      locationId: 3,
      locationName: 'Siège > Accueil',
      title: 'SIÈGE > ACCUEIL : ÉTAT DES VENTES',
    });
    expect(prisma.requesterLocation.findMany).not.toHaveBeenCalled();
  });

  function mockAssignedLocationOnly() {
    prisma.formDefinition.findUnique.mockResolvedValue({
      ...ASSIGNED_FORM, assignment: { locationId: 3 },
    });
    prisma.location.findUnique.mockResolvedValue({ id: 3, name: 'Siège', completename: 'Siège > Accueil' });
  }
});

describe('POST /:id/submit — conditionnel « obligatoire si »', () => {
  const base = { 'OBJET DE LA DEMANDE': 'Demande' };

  beforeEach(() => {
    prisma.formDefinition.findUnique.mockResolvedValue(CONDITIONAL_FORM);
  });

  it('case décochée (jamais touchée) → le champ conditionnel reste facultatif', async () => {
    const res = await call('post', '/:id/submit', { params: { id: '3' }, body: { answers: base } });
    expect(res.statusCode).toBe(201);
  });

  it('case cochée → champ conditionnel exigé (400 avec son intitulé)', async () => {
    const res = await call('post', '/:id/submit', {
      params: { id: '3' },
      body: { answers: { ...base, 'VALIDATION DIRECTEUR': 'OUI' } },
    });
    expect(res.statusCode).toBe(400);
    expect(res.body.error).toContain('Champs obligatoires manquants');
    expect(res.body.error).toContain('MOTIF');
    expect(prisma.ticket.create).not.toHaveBeenCalled();
  });

  it('case cochée + champ rempli → soumission acceptée', async () => {
    const res = await call('post', '/:id/submit', {
      params: { id: '3' },
      body: { answers: { ...base, 'VALIDATION DIRECTEUR': 'OUI', 'MOTIF': 'Budget validé' } },
    });
    expect(res.statusCode).toBe(201);
    expect(ticketData().content).toContain('MOTIF : Budget validé');
  });

  it('liste multiple contenant la valeur attendue → champ exigé', async () => {
    const res = await call('post', '/:id/submit', {
      params: { id: '3' },
      body: { answers: { ...base, 'STATUT ARTICLE': ['NA NON ACTIF', 'AC ACTIF'] } },
    });
    expect(res.statusCode).toBe(400);
    expect(res.body.error).toContain('COMMENTAIRE');
  });

  it('liste multiple sans la valeur attendue → champ facultatif', async () => {
    const res = await call('post', '/:id/submit', {
      params: { id: '3' },
      body: { answers: { ...base, 'STATUT ARTICLE': ['NA NON ACTIF'] } },
    });
    expect(res.statusCode).toBe(201);
  });

  it('case vidée (\'\') → règle non satisfaite', async () => {
    const res = await call('post', '/:id/submit', {
      params: { id: '3' },
      body: { answers: { ...base, 'VALIDATION DIRECTEUR': '' } },
    });
    expect(res.statusCode).toBe(201);
  });
});

describe('POST /:id/submit — validation supérieure conditionnelle', () => {
  const base = { 'OBJET DE LA DEMANDE': 'Demande', 'VALIDATION DIRECTEUR': 'OUI' };

  beforeEach(() => {
    prisma.formDefinition.findUnique.mockResolvedValue(APPROVAL_FORM);
    prisma.ticketApproval.create.mockResolvedValue({
      id: 1, token: 'tok-123', ticketId: 42, managerEmail: 'boss@x.ci', cc: [], status: 'PENDING',
    });
  });

  it('déclencheur non atteint → aucun ticketApproval, ticket sans approvalStatus', async () => {
    const res = await call('post', '/:id/submit', {
      params: { id: '4' },
      body: { answers: { 'OBJET DE LA DEMANDE': 'Demande', 'VALIDATION DIRECTEUR': '' } },
    });
    expect(res.statusCode).toBe(201);
    expect(prisma.ticketApproval.create).not.toHaveBeenCalled();
    expect(ticketData().approvalStatus).toBeUndefined();
    expect(sendManagerApprovalEmail).not.toHaveBeenCalled();
  });

  it('déclencheur atteint sans e-mail supérieur → 400, aucun ticket créé', async () => {
    const res = await call('post', '/:id/submit', { params: { id: '4' }, body: { answers: base } });
    expect(res.statusCode).toBe(400);
    expect(res.body.error).toContain('supérieur hiérarchique');
    expect(prisma.ticket.create).not.toHaveBeenCalled();
    expect(prisma.ticketApproval.create).not.toHaveBeenCalled();
  });

  it('e-mail supérieur invalide → 400', async () => {
    const res = await call('post', '/:id/submit', {
      params: { id: '4' },
      body: { answers: { ...base, [MANAGER_KEY]: 'pas-un-email' } },
    });
    expect(res.statusCode).toBe(400);
    expect(res.body.error).toContain('invalide');
    expect(prisma.ticket.create).not.toHaveBeenCalled();
  });

  it('supérieur hors plateforme → 400, aucun ticket créé', async () => {
    const res = await call('post', '/:id/submit', {
      params: { id: '4' },
      body: { answers: { ...base, [MANAGER_KEY]: 'externe@x.ci' } },
    });
    expect(res.statusCode).toBe(400);
    expect(res.body.error).toContain('aucun compte actif');
    expect(prisma.ticket.create).not.toHaveBeenCalled();
  });

  it('copie invalide → 400 avec l\'adresse fautive', async () => {
    const res = await call('post', '/:id/submit', {
      params: { id: '4' },
      body: { answers: { ...base, [MANAGER_KEY]: 'boss@x.ci', [CC_KEY]: 'a@x.ci, invalid' } },
    });
    expect(res.statusCode).toBe(400);
    expect(res.body.error).toContain('copie invalide');
    expect(res.body.error).toContain('invalid');
    expect(prisma.ticket.create).not.toHaveBeenCalled();
  });

  it('copie hors plateforme → 400 avec l\'adresse inconnue', async () => {
    prisma.user.findMany.mockResolvedValue([]);
    const res = await call('post', '/:id/submit', {
      params: { id: '4' },
      body: { answers: { ...base, [MANAGER_KEY]: 'boss@x.ci', [CC_KEY]: 'externe@x.ci' } },
    });
    expect(res.statusCode).toBe(400);
    expect(res.body.error).toContain('aucun compte actif');
    expect(res.body.error).toContain('externe@x.ci');
    expect(prisma.ticket.create).not.toHaveBeenCalled();
  });

  it('le supérieur présent en copie est retiré (déjà destinataire)', async () => {
    const answers = { ...base, [MANAGER_KEY]: 'boss@x.ci', [CC_KEY]: 'boss@x.ci, a@x.ci' };
    const res = await call('post', '/:id/submit', { params: { id: '4' }, body: { answers } });

    expect(res.statusCode).toBe(201);
    expect(ticketData().content).toContain(`${CC_KEY} : a@x.ci`);
    expect(ticketData().content).not.toContain(`${CC_KEY} : boss@x.ci`);
    expect(prisma.ticketApproval.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ cc: ['a@x.ci'] }),
    }));
  });

  it('déclencheur atteint + e-mails valides → ticket PENDING + TicketApproval + e-mail envoyé', async () => {
    const answers = { ...base, [MANAGER_KEY]: 'boss@x.ci', [CC_KEY]: 'a@x.ci, b@y.ci' };
    const res = await call('post', '/:id/submit', { params: { id: '4' }, body: { answers } });

    expect(res.statusCode).toBe(201);
    expect(ticketData().approvalStatus).toBe('PENDING');
    expect(ticketData().content).toContain('━━━ VALIDATION SUPÉRIEURE ━━━');
    expect(ticketData().content).toContain(`${MANAGER_KEY} : boss@x.ci`);
    expect(ticketData().content).toContain(`${CC_KEY} : a@x.ci, b@y.ci`);
    expect(prisma.ticketApproval.create).toHaveBeenCalledWith({
      data: { ticketId: 42, formId: 4, managerEmail: 'boss@x.ci', cc: ['a@x.ci', 'b@y.ci'], status: 'PENDING' },
    });
    expect(sendManagerApprovalEmail).toHaveBeenCalledWith({
      ticket: expect.objectContaining({ id: 42 }),
      approval: expect.objectContaining({ token: 'tok-123' }),
      requesterName: '',
    });
  });

  it('e-mail supérieur seul (sans copie) → TicketApproval avec cc vide', async () => {
    const res = await call('post', '/:id/submit', {
      params: { id: '4' },
      body: { answers: { ...base, [MANAGER_KEY]: 'boss@x.ci' } },
    });
    expect(res.statusCode).toBe(201);
    expect(prisma.ticketApproval.create.mock.calls[0][0].data.cc).toEqual([]);
    expect(sendManagerApprovalEmail).toHaveBeenCalled();
  });
});

describe('POST /:id/submit — validation supérieure systématique (mode always)', () => {
  const answers = { 'OBJET DE LA DEMANDE': 'Demande de congés' };

  beforeEach(() => {
    prisma.formDefinition.findUnique.mockResolvedValue(ALWAYS_APPROVAL_FORM);
    prisma.ticketApproval.create.mockResolvedValue({
      id: 2, token: 'tok-456', ticketId: 42, managerEmail: 'boss@x.ci', cc: [], status: 'PENDING',
    });
  });

  it('sans e-mail supérieur → 400 même sans champ déclencheur', async () => {
    const res = await call('post', '/:id/submit', {
      params: { id: '5' },
      body: { answers },
    });
    expect(res.statusCode).toBe(400);
    expect(res.body.error).toContain('supérieur hiérarchique');
    expect(prisma.ticket.create).not.toHaveBeenCalled();
  });

  it('e-mail valide → ticket PENDING + TicketApproval + e-mail envoyé', async () => {
    const res = await call('post', '/:id/submit', {
      params: { id: '5' },
      body: { answers: { ...answers, [MANAGER_KEY]: 'boss@x.ci' } },
    });
    expect(res.statusCode).toBe(201);
    expect(ticketData().approvalStatus).toBe('PENDING');
    expect(prisma.ticketApproval.create).toHaveBeenCalledWith({
      data: { ticketId: 42, formId: 5, managerEmail: 'boss@x.ci', cc: [], status: 'PENDING' },
    });
    expect(sendManagerApprovalEmail).toHaveBeenCalled();
  });

  it('normalise l\'adresse du supérieur sur celle du compte plateforme', async () => {
    const res = await call('post', '/:id/submit', {
      params: { id: '5' },
      body: { answers: { ...answers, [MANAGER_KEY]: 'BOSS@X.CI' } },
    });
    expect(res.statusCode).toBe(201);
    expect(prisma.user.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { email: { equals: 'BOSS@X.CI', mode: 'insensitive' }, isActive: true },
    }));
    expect(prisma.ticketApproval.create.mock.calls[0][0].data.managerEmail).toBe('boss@x.ci');
  });

  it('supérieur = demandeur lui-même → 400, aucun ticket créé', async () => {
    prisma.user.findFirst.mockResolvedValueOnce({ id: 1, email: 'super@prosuma.ci', fullName: 'Super Admin' });
    const res = await call('post', '/:id/submit', {
      params: { id: '5' },
      body: { answers: { ...answers, [MANAGER_KEY]: 'super@prosuma.ci' } },
    });
    expect(res.statusCode).toBe(400);
    expect(res.body.error).toContain('votre propre compte');
    expect(prisma.ticket.create).not.toHaveBeenCalled();
  });
});

describe('GET / — rubriques', () => {
  it('?kind=REQUEST → seuls les types de demande actifs', async () => {
    prisma.formDefinition.findMany.mockResolvedValue([]);
    const res = await call('get', '/', { query: { kind: 'REQUEST' } });
    expect(res.statusCode).toBe(200);
    expect(prisma.formDefinition.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { isActive: true, kind: 'REQUEST' },
    }));
  });

  it('sans kind → tous les formulaires actifs (rétrocompatible)', async () => {
    prisma.formDefinition.findMany.mockResolvedValue([]);
    const res = await call('get', '/', {});
    expect(res.statusCode).toBe(200);
    expect(prisma.formDefinition.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { isActive: true },
    }));
  });
});

describe('POST /:id/submit — type de demande générique', () => {
  it('catégorie du ticket = « Demande » (pas « Demande reporting »)', async () => {
    prisma.formDefinition.findUnique.mockResolvedValue({
      id: 6, name: 'DEMANDE DE CONGES', kind: 'REQUEST',
      sections: [{
        name: 'DEMANDEUR', order: 1, uuid: 's1',
        questions: [{ name: 'OBJET DE LA DEMANDE', fieldtype: 'text', required: true, uuid: 'q0' }],
      }],
    });
    const res = await call('post', '/:id/submit', {
      params: { id: '6' },
      body: { answers: { 'OBJET DE LA DEMANDE': 'Congés du 20 au 24' } },
    });
    expect(res.statusCode).toBe(201);
    expect(ticketData().category).toBe('Demande');
  });
});
