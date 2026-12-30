// Service de rapport de tickets par email (chatbot texte/vocal) :
// périodes en langage naturel, résolution d'équipe, périmètre RBAC partagé
// avec l'export, génération XLSX et envoi avec copie CC.
jest.mock('../prismaClient', () => ({
  team: { findFirst: jest.fn(async () => null) },
  ticket: { findMany: jest.fn(async () => []) },
  // Requête brute utilisée pour reconstruire l'objet du mail d'origine.
  $queryRaw: jest.fn(async () => []),
  // Historique des réouvertures / résolution / escalades (TicketEvent).
  ticketEvent: { findMany: jest.fn(async () => []) },
  // Journal des (ré)assignations pour la date d'attribution.
  reassignmentLog: { findMany: jest.fn(async () => []) },
  // Rapports d'intervention (Followup), historique des échanges (Followup + TicketMessage)
  // et résolution des acteurs (User).
  followup: { findMany: jest.fn(async () => []) },
  ticketMessage: { findMany: jest.fn(async () => []) },
  user: { findMany: jest.fn(async () => []) },
  // Arbre minimal : « Système » est une sous-catégorie de « Matériel » →
  // l'extraction doit sortir racine + sous-chemin dans deux colonnes distinctes.
  ticketCategory: {
    findMany: jest.fn(async () => [
      { id: 1, name: 'Matériel', parentId: null },
      { id: 2, name: 'Système', parentId: 1 },
    ]),
  },
}));
jest.mock('./emailSender', () => ({
  sendEmail: jest.fn(async () => undefined),
  sendEmailViaSmtp: jest.fn(async () => undefined),
  getActiveEmailAccount: jest.fn(async () => ({ provider: 'SMTP', id: 1, name: 'defaut' })),
  buildEmailLayout: jest.fn(({ children }) => `<html><body>${children}</body></html>`),
}));

const ExcelJS = require('exceljs');
const prisma = require('../prismaClient');
const { sendEmail, sendEmailViaSmtp, getActiveEmailAccount } = require('./emailSender');
const {
  periodToRange,
  periodLabel,
  resolveReportQuery,
  resolveCcEmails,
  describeFilters,
  buildTicketsXlsxBuffer,
  buildTicketsCsv,
  isResponseSlaBreached,
  isResolutionSlaRespected,
  attachReopeningInfo,
  attachExchangeHistory,
  computeReopeningInfo,
  fetchReportTickets,
  previewReport,
  sendTicketReportEmail,
} = require('./ticketReportService');

const requester = { sub: 'u1', email: 'demandeur@prosuma.ci', role: 'SUPERADMIN', roles: ['SUPERADMIN'] };

beforeEach(() => {
  jest.clearAllMocks();
});

describe('periodToRange — périodes en langage naturel', () => {
  it('today borne la journée courante', () => {
    const range = periodToRange('today');
    expect(range.dateFrom).toBe(range.dateTo);
    expect(range.dateTo).toBe(new Date().toISOString().slice(0, 10));
  });

  it('7d couvre 7 jours glissants (jour inclus + 6 précédents)', () => {
    const range = periodToRange('7d');
    const diff = (new Date(range.dateTo) - new Date(range.dateFrom)) / 86400000;
    expect(diff).toBe(6);
  });

  it('this_month va du 1er au dernier jour du mois courant', () => {
    const { dateFrom, dateTo } = periodToRange('this_month');
    expect(dateFrom.endsWith('-01')).toBe(true);
    expect(new Date(dateFrom).getMonth()).toBe(new Date().getMonth());
    expect(new Date(dateTo).getMonth()).toBe(new Date(dateTo).getMonth());
    expect(Number(dateTo.slice(8))).toBe(new Date(Number(dateTo.slice(0, 4)), Number(dateTo.slice(5, 7)), 0).getDate());
  });

  it('this_week couvre le lundi au dimanche de la semaine courante', () => {
    const { dateFrom, dateTo } = periodToRange('this_week');
    const from = new Date(`${dateFrom}T00:00:00`);
    const to = new Date(`${dateTo}T00:00:00`);
    expect((from.getDay() + 6) % 7).toBe(0); // lundi
    expect((to.getDay() + 6) % 7).toBe(6); // dimanche
    expect((to - from) / 86400000).toBe(6);
    const now = new Date();
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    expect(dateFrom <= today && today <= dateTo).toBe(true);
  });

  it('last_week précède immédiatement this_week', () => {
    const current = periodToRange('this_week');
    const previous = periodToRange('last_week');
    expect(previous.dateTo < current.dateFrom).toBe(true);
    expect((new Date(current.dateFrom) - new Date(previous.dateFrom)) / 86400000).toBe(7);
  });

  it('last_month est strictement antérieur à ce mois', () => {
    const { dateFrom, dateTo } = periodToRange('last_month');
    expect(dateTo < periodToRange('this_month').dateFrom).toBe(true);
    expect(dateFrom < dateTo).toBe(true);
  });

  it('période inconnue ou absente retourne null', () => {
    expect(periodToRange('n_importe_quoi')).toBeNull();
    expect(periodToRange(undefined)).toBeNull();
    expect(periodLabel('n_importe_quoi')).toBeNull();
  });

  it('periodLabel rend une étiquette lisible', () => {
    expect(periodLabel('today')).toBe("aujourd'hui");
    expect(periodLabel('7d')).toBe('les 7 derniers jours');
    expect(periodLabel('last_month')).toBe('le mois dernier');
    expect(periodLabel('this_week')).toBe('cette semaine');
    expect(periodLabel('last_week')).toBe('la semaine dernière');
  });
});

describe('resolveReportQuery — filtres → paramètres Prisma', () => {
  it('applique période, statut, priorité, catégorie et mot-clé', async () => {
    const query = await resolveReportQuery({
      period: '30d', status: 'OPEN', priority: 'P2', category: 'Réseau', search: 'incident',
    });
    expect(query.dateFrom && query.dateTo).toBeTruthy();
    // « OPEN » issu du langage naturel = groupe Ouverts (NEW/OPEN/PLANNED/PENDING/WAITING)
    expect(query.status).toBe('OPEN_GROUP');
    expect(query.priority).toBe('P2');
    expect(query.category).toBe('Réseau');
    expect(query.search).toBe('incident');
  });

  it('conserve un statut déjà explicite (OPEN_GROUP, NEW, SOLVED…)', async () => {
    expect((await resolveReportQuery({ status: 'OPEN_GROUP' })).status).toBe('OPEN_GROUP');
    expect((await resolveReportQuery({ status: 'NEW' })).status).toBe('NEW');
    expect((await resolveReportQuery({ status: 'CLOSED_GROUP' })).status).toBe('CLOSED_GROUP');
  });

  it('normalise la casse sans réécrire une valeur inconnue', async () => {
    expect((await resolveReportQuery({ status: 'solved' })).status).toBe('SOLVED');
    expect((await resolveReportQuery({ status: 'valeur_inconnue' })).status).toBe('valeur_inconnue');
  });

  it("dateFrom/dateTo explicites priment sur la période", async () => {
    const query = await resolveReportQuery({ period: 'today', dateFrom: '2026-01-01', dateTo: '2026-01-31' });
    expect(query.dateFrom).toBe('2026-01-01');
    expect(query.dateTo).toBe('2026-01-31');
  });

  it("résout le nom d'équipe (insensible à la casse)", async () => {
    prisma.team.findFirst.mockResolvedValueOnce({ id: 7, name: 'Système' });
    const query = await resolveReportQuery({ team: 'système' });
    expect(query.teamId).toBe(7);
    expect(query._teamName).toBe('Système');
    expect(prisma.team.findFirst).toHaveBeenCalled();
  });

  it("échoue avec code TEAM_NOT_FOUND si l'équipe n'existe pas", async () => {
    prisma.team.findFirst.mockResolvedValue(null);
    await expect(resolveReportQuery({ team: 'inexistante' })).rejects.toMatchObject({ code: 'TEAM_NOT_FOUND' });
  });

  it('sans équipe ne touche pas au modèle team', async () => {
    const query = await resolveReportQuery({});
    expect(query.teamId).toBeUndefined();
    expect(prisma.team.findFirst).not.toHaveBeenCalled();
  });
});

describe('resolveCcEmails — CC explicites + membres d\'équipe', () => {
  it('ajoute les membres actifs et observateurs par défaut de l\'équipe citée', async () => {
    prisma.team.findFirst.mockResolvedValueOnce({
      name: 'Sécurité',
      members: [
        { email: 'fatou@prosuma.ci', isActive: true },
        { email: 'inactif@prosuma.ci', isActive: false },
      ],
      defaultObservers: [{ email: 'obs@prosuma.ci', isActive: true }],
    });
    const cc = await resolveCcEmails({ ccTeams: ['Sécurité'] }, 'moi@prosuma.ci');
    expect(cc).toEqual(['fatou@prosuma.ci', 'obs@prosuma.ci']);
    expect(prisma.team.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { name: { equals: 'Sécurité', mode: 'insensitive' } },
    }));
  });

  it('mélange adresses explicites et membres, déduplique, exclut le destinataire', async () => {
    prisma.team.findFirst.mockResolvedValueOnce({
      name: 'Sécurité',
      members: [
        { email: 'fatou@prosuma.ci', isActive: true },
        { email: 'MOI@prosuma.ci', isActive: true },
      ],
      defaultObservers: [],
    });
    const cc = await resolveCcEmails(
      { cc: ['Chef@Prosuma.ci', 'fatou@prosuma.ci'], ccTeams: ['Sécurité'] },
      'moi@prosuma.ci',
    );
    expect(cc).toEqual(['chef@prosuma.ci', 'fatou@prosuma.ci']);
  });

  it('équipe en CC introuvable → erreur TEAM_NOT_FOUND', async () => {
    prisma.team.findFirst.mockResolvedValue(null);
    await expect(resolveCcEmails({ ccTeams: ['Inexistante'] })).rejects.toMatchObject({ code: 'TEAM_NOT_FOUND' });
  });

  it('plafonne la liste à 20 adresses', async () => {
    const many = Array.from({ length: 30 }, (_, i) => ({ email: `user${i}@prosuma.ci`, isActive: true }));
    prisma.team.findFirst.mockResolvedValueOnce({ name: 'Grosse', members: many, defaultObservers: [] });
    const cc = await resolveCcEmails({ ccTeams: ['Grosse'] });
    expect(cc).toHaveLength(20);
  });

  it('sans CC renvoie une liste vide sans requête team', async () => {
    const cc = await resolveCcEmails({});
    expect(cc).toEqual([]);
    expect(prisma.team.findFirst).not.toHaveBeenCalled();
  });
});

describe('describeFilters — résumé affiché avant confirmation', () => {
  it('liste chaque filtre actif', () => {
    const label = describeFilters({
      dateFrom: '2026-09-01', dateTo: '2026-09-30', _teamName: 'Réseau',
      status: 'OPEN', priority: 'P1', search: 'print',
    });
    expect(label).toContain('période : du 2026-09-01 au 2026-09-30');
    expect(label).toContain('équipe : Réseau');
    expect(label).toContain('statut : OPEN');
    expect(label).toContain('priorité : P1');
    expect(label).toContain('mot-clé : « print »');
  });

  it('libellé lisible pour le groupe Ouverts', () => {
    expect(describeFilters({ status: 'OPEN_GROUP' })).toContain('statut : Ouverts (NEW, OPEN, PLANNED, PENDING, WAITING_FOR_USER)');
  });

  it('sans filtre renvoie la mention par défaut', () => {
    expect(describeFilters({})).toBe('tous les tickets visibles pour vous');
  });
});

// Ticket minimal conforme à TICKET_EXPORT_SELECT (champs utilisés par XLSX/CSV)
function buildTicket(overrides = {}) {
  return {
    id: 123, title: 'Ticket de test', status: 'OPEN', priority: 'P2', category: 'Système',
    type: 'incident', source: 'CHATBOT', createdAt: new Date(), approvedAt: null, solvedAt: null, closedAt: null,
    slaResponseDueAt: null, slaResolutionDueAt: null, slaBreachedAt: null, firstResponseAt: null,
    aiProcessed: true, approvalStatus: null,
    requester: { email: 'user@prosuma.ci', fullName: 'Jean Test', avatarUrl: null },
    assignedTo: { email: 'tech@prosuma.ci', fullName: 'Tech Test', avatarUrl: null },
    assignees: [], team: { name: 'Système' }, locationName: 'Abidjan', observers: [],
    ...overrides,
  };
}

describe('buildTicketsXlsxBuffer — fichier Excel généré', () => {
  it('produit un buffer XLSX valide avec les tickets fournis', async () => {
    const buffer = await buildTicketsXlsxBuffer([
      {
        id: 123, title: 'Ticket de test', status: 'OPEN', priority: 'P2', category: 'Système',
        type: 'incident', source: 'CHATBOT', createdAt: new Date(), solvedAt: null, closedAt: null,
        slaResponseDueAt: null, slaResolutionDueAt: null, slaBreachedAt: null, firstResponseAt: null,
        aiProcessed: true, approvalStatus: null,
        requester: { email: 'user@prosuma.ci', fullName: 'Jean Test', avatarUrl: null },
        assignedTo: { email: 'tech@prosuma.ci', fullName: 'Tech Test', avatarUrl: null },
        assignees: [], team: { name: 'Système' }, locationName: 'Abidjan', observers: [],
      },
    ]);
    expect(Buffer.isBuffer(buffer)).toBe(true);
    expect(buffer.length).toBeGreaterThan(1000);
    // Signature ZIP du format OOXML
    expect(buffer.slice(0, 2).toString('latin1')).toBe('PK');
  });

  it('sépare la catégorie racine de la sous-catégorie (colonnes dédiées)', async () => {
    const buffer = await buildTicketsXlsxBuffer([buildTicket({ category: 'Système' })]);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer);
    const sheet = workbook.getWorksheet('Tickets');

    const headers = sheet.getRow(1).values.slice(1);
    expect(headers).toContain('Catégorie');
    expect(headers).toContain('Sous-catégorie');

    const row = sheet.getRow(2).values;
    expect(row[headers.indexOf('Catégorie') + 1]).toBe('Matériel');
    expect(row[headers.indexOf('Sous-catégorie') + 1]).toBe('Système');
  });

  it('garde le nom brut en catégorie racine quand il est absent de l\'arbre', async () => {
    const buffer = await buildTicketsXlsxBuffer([buildTicket({ category: 'Catégorie orpheline' })]);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer);
    const sheet = workbook.getWorksheet('Tickets');
    const headers = sheet.getRow(1).values.slice(1);
    const row = sheet.getRow(2).values;
    expect(row[headers.indexOf('Catégorie') + 1]).toBe('Catégorie orpheline');
    expect(row[headers.indexOf('Sous-catégorie') + 1]).toBe('');
  });

  it('une seule colonne « Technicien » quand un seul technicien (porteur seul)', async () => {
    const buffer = await buildTicketsXlsxBuffer([buildTicket()]);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer);
    const headers = workbook.getWorksheet('Tickets').getRow(1).values.slice(1);
    expect(headers).toContain('Technicien');
    expect(headers).not.toContain('Technicien 1');
    expect(headers).not.toContain('Technicien 2');
  });

  it('découpe en Technicien 1..N quand plusieurs co-affectés (principal + m2m)', async () => {
    const buffer = await buildTicketsXlsxBuffer([buildTicket({
      assignees: [
        { id: 1, email: 'tech@prosuma.ci', fullName: 'Tech Test', avatarUrl: null },
        { id: 2, email: 'fatou@prosuma.ci', fullName: 'Fatou Co', avatarUrl: null },
        { id: 3, email: 'ali@prosuma.ci', fullName: 'Ali Co', avatarUrl: null },
      ],
    })]);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer);
    const sheet = workbook.getWorksheet('Tickets');
    const headers = sheet.getRow(1).values.slice(1);
    expect(headers).toContain('Technicien 1');
    expect(headers).toContain('Technicien 2');
    expect(headers).toContain('Technicien 3');
    expect(headers).not.toContain('Technicien');

    const row = sheet.getRow(2).values;
    // Le porteur principal (assignedTo) est Technicien 1, les co-affectés à la suite
    expect(row[headers.indexOf('Technicien 1') + 1]).toBe('Tech Test (tech@prosuma.ci)');
    expect(row[headers.indexOf('Technicien 2') + 1]).toBe('Fatou Co (fatou@prosuma.ci)');
    expect(row[headers.indexOf('Technicien 3') + 1]).toBe('Ali Co (ali@prosuma.ci)');
  });

  it('fusionne assignedTo absent + assignees m2m (pas de trou en Technicien 1)', async () => {
    const buffer = await buildTicketsXlsxBuffer([buildTicket({
      assignedTo: null,
      assignees: [
        { id: 5, email: 'a@prosuma.ci', fullName: 'A Co', avatarUrl: null },
        { id: 6, email: 'b@prosuma.ci', fullName: 'B Co', avatarUrl: null },
      ],
    })]);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer);
    const sheet = workbook.getWorksheet('Tickets');
    const headers = sheet.getRow(1).values.slice(1);
    const row = sheet.getRow(2).values;
    expect(row[headers.indexOf('Technicien 1') + 1]).toBe('A Co (a@prosuma.ci)');
    expect(row[headers.indexOf('Technicien 2') + 1]).toBe('B Co (b@prosuma.ci)');
  });
});

describe('buildTicketsCsv — extraction CSV', () => {
  it('reprend les colonnes categorie / sous_categorie du XLSX', async () => {
    const csv = await buildTicketsCsv([buildTicket({ category: 'Système' })]);
    const [header, line] = csv.split('\n');
    const cols = header.split(';');
    expect(cols).toEqual(expect.arrayContaining(['categorie', 'sous_categorie']));
    // Les deux colonnes se suivent
    expect(cols[cols.indexOf('categorie') + 1]).toBe('sous_categorie');
    expect(line).toContain('"Matériel"');
    expect(line).toContain('"Système"');
  });

  it('traduit les codes techniques en libellés français', async () => {
    const csv = await buildTicketsCsv([
      buildTicket({ status: 'OPEN', type: 'INCIDENT', source: 'Phone', approvalStatus: 'NOT_REQUIRED' }),
    ]);
    const [, line] = csv.split('\n');
    expect(line).toContain(';En cours;');
    expect(line).toContain(';Incident;');
    expect(line).toContain(';"Téléphone";');
    expect(line).toContain('Non requise');
    // Plus aucune valeur technique brute dans la ligne
    expect(line).not.toContain('OPEN');
    expect(line).not.toContain('INCIDENT');
    expect(line).not.toContain('NOT_REQUIRED');
  });

  it('génère technicien_1..N quand plusieurs techniciens, technicien simple sinon', async () => {
    const single = await buildTicketsCsv([buildTicket()]);
    expect(single.split('\n')[0]).toContain('technicien;');
    expect(single.split('\n')[0]).not.toContain('technicien_1');

    const multi = await buildTicketsCsv([buildTicket({
      assignees: [
        { id: 1, email: 'tech@prosuma.ci', fullName: 'Tech Test', avatarUrl: null },
        { id: 2, email: 'fatou@prosuma.ci', fullName: 'Fatou Co', avatarUrl: null },
      ],
    })]);
    const [header, line] = multi.split('\n');
    expect(header).toContain('technicien_1');
    expect(header).toContain('technicien_2');
    expect(line).toContain('Tech Test (tech@prosuma.ci)');
    expect(line).toContain('Fatou Co (fatou@prosuma.ci)');
  });
});

describe("objet du mail d'origine", () => {
  it('ajoute la colonne dans le XLSX et le CSV', async () => {
    const ticket = buildTicket({ sourceSubject: 'Imprimante HS au 2e étage' });

    const buffer = await buildTicketsXlsxBuffer([ticket]);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer);
    const sheet = workbook.getWorksheet('Tickets');
    const headers = sheet.getRow(1).values.slice(1);
    expect(headers).toContain("Objet du mail d'origine");
    expect(sheet.getRow(2).values[headers.indexOf("Objet du mail d'origine") + 1])
      .toBe('Imprimante HS au 2e étage');

    const csv = await buildTicketsCsv([buildTicket({ sourceSubject: 'Imprimante HS au 2e étage' })]);
    const [header, line] = csv.split('\n');
    expect(header.split(';')).toContain('objet_mail_origine');
    expect(line).toContain('"Imprimante HS au 2e étage"');
  });

  it("reconstruit l'objet depuis le premier mail entrant quand sourceSubject est absent", async () => {
    prisma.$queryRaw.mockResolvedValueOnce([{ ticketId: 123, subject: 'Demande initiale par email' }]);
    const csv = await buildTicketsCsv([buildTicket()]);
    expect(csv.split('\n')[1]).toContain('"Demande initiale par email"');
  });
});


describe('SLA réponse dépassé — colonne d\'export OUI/NON', () => {
  it('ajoute la colonne dans le XLSX et le CSV avec la bonne valeur', async () => {
    const lateTicket = buildTicket({
      id: 201,
      slaResponseDueAt: new Date(Date.now() - 3600000),
    });
    const buffer = await buildTicketsXlsxBuffer([lateTicket]);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer);
    const sheet = workbook.getWorksheet('Tickets');
    const headers = sheet.getRow(1).values.slice(1);
    expect(headers).toContain('SLA réponse dépassé');
    const row = sheet.getRow(2).values;
    expect(row[headers.indexOf('SLA réponse dépassé') + 1]).toBe('OUI');

    const csv = await buildTicketsCsv([lateTicket]);
    const [header, line] = csv.split('\n');
    expect(header.split(';')).toContain('sla_reponse_depasse');
    const values = line.split(';').map((v) => v.replace(/^"|"$/g, ''));
    expect(values[header.split(';').indexOf('sla_reponse_depasse')]).toBe('OUI');
  });

  it('renvoie NON quand le SLA est respecté ou sans échéance', () => {
    const now = new Date();
    expect(isResponseSlaBreached({})).toBe(false);
    expect(isResponseSlaBreached({
      slaResponseDueAt: new Date(now.getTime() - 1000),
      firstResponseAt: new Date(now.getTime() - 2000),
    })).toBe(false);
    expect(isResponseSlaBreached({
      slaResponseDueAt: new Date(now.getTime() - 2000),
      firstResponseAt: new Date(now.getTime() - 1000),
    })).toBe(true);
    expect(isResponseSlaBreached({ slaBreachedAt: now })).toBe(true);
  });
});


describe('SLA résolution respecté — colonne d\'export OUI/NON', () => {
  it('ajoute la colonne dans le XLSX et le CSV (OUI si résolu avant échéance, NON sinon)', async () => {
    const now = Date.now();
    const onTime = buildTicket({
      id: 301,
      solvedAt: new Date(now - 7200000),
      slaResolutionDueAt: new Date(now - 3600000),
    });
    const late = buildTicket({
      id: 302,
      solvedAt: new Date(now - 60000),
      slaResolutionDueAt: new Date(now - 3600000),
    });

    const buffer = await buildTicketsXlsxBuffer([onTime, late]);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer);
    const sheet = workbook.getWorksheet('Tickets');
    const headers = sheet.getRow(1).values.slice(1);
    expect(headers).toContain('SLA résolution respecté');
    const col = headers.indexOf('SLA résolution respecté') + 1;
    expect(sheet.getRow(2).values[col]).toBe('OUI');
    expect(sheet.getRow(3).values[col]).toBe('NON');

    const csv = await buildTicketsCsv([onTime, late]);
    const [header, first, second] = csv.split('\n');
    const keys = header.split(';');
    expect(keys).toContain('sla_resolution_respecte');
    const index = keys.indexOf('sla_resolution_respecte');
    const valuesOf = (line) => line.split(';').map((v) => v.replace(/^"|"$/g, ''));
    expect(valuesOf(first)[index]).toBe('OUI');
    expect(valuesOf(second)[index]).toBe('NON');
  });

  it('respecte les règles : résolu/fermé, actif avant ou après échéance, sans échéance', () => {
    const now = new Date('2026-12-30T12:00:00.000Z');
    const due = new Date('2026-12-30T10:00:00.000Z');
    // Ticket résolu avant l'échéance → respecté
    expect(isResolutionSlaRespected({ solvedAt: new Date('2026-12-30T09:00:00.000Z'), slaResolutionDueAt: due }, now)).toBe(true);
    // Ticket fermé sans solvedAt : closedAt fait foi
    expect(isResolutionSlaRespected({ closedAt: new Date('2026-12-30T11:00:00.000Z'), slaResolutionDueAt: due }, now)).toBe(false);
    // Ticket actif : respecté tant que l'échéance n'est pas dépassée
    expect(isResolutionSlaRespected({ slaResolutionDueAt: new Date('2026-12-30T13:00:00.000Z') }, now)).toBe(true);
    expect(isResolutionSlaRespected({ slaResolutionDueAt: due }, now)).toBe(false);
    // Sans échéance : pas de dépassement
    expect(isResolutionSlaRespected({}, now)).toBe(true);
    expect(isResolutionSlaRespected(null, now)).toBe(false);
  });
});

describe('tickets résolus puis rouverts — colonnes d\'export', () => {
  const solvedAt = new Date('2026-10-01T10:00:00.000Z');
  const reopenedAt = new Date('2026-10-02T08:30:00.000Z');

  it('détecte un passage SOLVED → OPEN via STATUS_CHANGED', () => {
    const info = computeReopeningInfo(
      { status: 'OPEN', solvedAt },
      [
        { type: 'STATUS_CHANGED', createdAt: new Date('2026-10-01T09:00:00.000Z'), payload: { from: 'OPEN', to: 'SOLVED' } },
        { type: 'STATUS_CHANGED', createdAt: reopenedAt, payload: { from: 'SOLVED', to: 'OPEN' } },
      ],
    );
    expect(info).toEqual({ resolvedThenReopened: true, reopenedAt, reopenedCount: 1 });
  });

  it('compte plusieurs réouvertures et garde la première date', () => {
    const info = computeReopeningInfo(
      { status: 'OPEN', solvedAt },
      [
        { type: 'CLOSURE_VALIDATED', createdAt: new Date('2026-10-01T10:00:00.000Z'), payload: {} },
        { type: 'STATUS_CHANGED', createdAt: reopenedAt, payload: { oldStatus: 'SOLVED', newStatus: 'OPEN' } },
        { type: 'STATUS_CHANGED', createdAt: new Date('2026-10-03T10:00:00.000Z'), payload: { from: 'OPEN', to: 'CLOSED' } },
        { type: 'REPLY_ON_CLOSED_REOPENED', createdAt: new Date('2026-10-04T11:00:00.000Z'), payload: { originalStatus: 'CLOSED' } },
      ],
    );
    expect(info.resolvedThenReopened).toBe(true);
    expect(info.reopenedCount).toBe(2);
    expect(info.reopenedAt).toEqual(reopenedAt);
  });

  it('ignore un événement REOPENED sur un ticket jamais résolu', () => {
    const info = computeReopeningInfo(
      { status: 'OPEN', solvedAt: null },
      [{ type: 'REOPENED', createdAt: reopenedAt, payload: { via: 'ai' } }],
    );
    expect(info).toEqual({ resolvedThenReopened: false, reopenedAt: null, reopenedCount: 0 });
  });

  it('repli sans historique : solvedAt + statut non clôturé = rouvert', () => {
    const info = computeReopeningInfo({ status: 'OPEN', solvedAt }, []);
    expect(info.resolvedThenReopened).toBe(true);
    expect(info.reopenedCount).toBe(1);
  });

  it('ajoute les colonnes dans le XLSX et le CSV', async () => {
    prisma.ticketEvent.findMany.mockResolvedValueOnce([
      { ticketId: 123, type: 'CLOSURE_VALIDATED', createdAt: new Date('2026-10-01T10:00:00.000Z'), payload: {} },
      { ticketId: 123, type: 'STATUS_CHANGED', createdAt: reopenedAt, payload: { from: 'SOLVED', to: 'OPEN' } },
    ]);
    prisma.ticketEvent.findMany.mockResolvedValueOnce([
      { ticketId: 123, type: 'CLOSURE_VALIDATED', createdAt: new Date('2026-10-01T10:00:00.000Z'), payload: {} },
      { ticketId: 123, type: 'STATUS_CHANGED', createdAt: reopenedAt, payload: { from: 'SOLVED', to: 'OPEN' } },
    ]);

    const buffer = await buildTicketsXlsxBuffer([buildTicket({ status: 'OPEN', solvedAt })]);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer);
    const sheet = workbook.getWorksheet('Tickets');
    const headers = sheet.getRow(1).values.slice(1);
    expect(headers).toContain('Résolu puis rouvert');
    expect(headers).toContain('Date de réouverture');
    const row = sheet.getRow(2).values;
    expect(row[headers.indexOf('Résolu puis rouvert') + 1]).toBe('Oui');

    const csv = await buildTicketsCsv([buildTicket({ status: 'OPEN', solvedAt })]);
    const [header, line] = csv.split('\n');
    expect(header.split(';')).toEqual(expect.arrayContaining(['resolu_puis_rouvert', 'date_reouverture', 'nombre_reouvertures']));
    expect(line).toContain(';Oui;');
    expect(line).toContain(reopenedAt.toISOString());
  });

  it('exporte Non et date vide pour un ticket jamais rouvert', async () => {
    prisma.ticketEvent.findMany.mockResolvedValueOnce([]);
    const tickets = [buildTicket({ status: 'SOLVED', solvedAt })];
    await attachReopeningInfo(tickets);
    expect(tickets[0]).toMatchObject({ resolvedThenReopened: false, reopenedAt: null, reopenedCount: 0 });
  });
});

describe('résolution, escalades et rapports d\'intervention — colonnes d\'export', () => {
  const solvedAt = new Date('2026-10-01T10:00:00.000Z');
  const escalatedAt = new Date('2026-10-01T11:00:00.000Z');

  it('exporte « Résolu par » à partir de l\'acteur de l\'événement de résolution', async () => {
    const actorEmail = 'tech@prosuma.ci'; // présent dans le technicien du ticket de test
    const resolutionEvents = [
      { ticketId: 123, type: 'STATUS_CHANGED', actor: actorEmail, createdAt: solvedAt, payload: { from: 'OPEN', to: 'SOLVED' } },
    ];
    prisma.ticketEvent.findMany.mockResolvedValueOnce(resolutionEvents);
    prisma.ticketEvent.findMany.mockResolvedValueOnce(resolutionEvents);
    prisma.followup.findMany.mockResolvedValue([]);

    const buffer = await buildTicketsXlsxBuffer([buildTicket({ status: 'SOLVED', solvedAt })]);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer);
    const sheet = workbook.getWorksheet('Tickets');
    const headers = sheet.getRow(1).values.slice(1);
    const row = sheet.getRow(2).values;
    expect(headers).toContain('Résolu par');
    expect(row[headers.indexOf('Résolu par') + 1]).toBe('Tech Test (tech@prosuma.ci)');

    const csv = await buildTicketsCsv([buildTicket({ status: 'SOLVED', solvedAt })]);
    const [header, line] = csv.split('\n');
    expect(header.split(';')).toContain('resolu_par');
    expect(line).toContain('"Tech Test (tech@prosuma.ci)"');
  });

  it('exporte la date d\'approbation et la date de résolution', async () => {
    const approvedAt = new Date('2026-09-30T09:00:00.000Z');
    const solvedAt = new Date('2026-10-01T10:00:00.000Z');
    prisma.ticketEvent.findMany.mockResolvedValueOnce([]);
    prisma.ticketEvent.findMany.mockResolvedValueOnce([]);
    prisma.followup.findMany.mockResolvedValueOnce([]);
    prisma.followup.findMany.mockResolvedValueOnce([]);

    const ticket = buildTicket({ status: 'SOLVED', approvalStatus: 'APPROVED', approvedAt, solvedAt });
    const buffer = await buildTicketsXlsxBuffer([ticket]);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer);
    const sheet = workbook.getWorksheet('Tickets');
    const headers = sheet.getRow(1).values.slice(1);
    const row = sheet.getRow(2).values;
    expect(headers).toContain('Approuvé le');
    expect(headers).toContain('Résolu le');
    expect(row[headers.indexOf('Approuvé le') + 1]).toEqual(approvedAt);
    expect(row[headers.indexOf('Résolu le') + 1]).toEqual(solvedAt);

    const csv = await buildTicketsCsv([buildTicket({ status: 'SOLVED', approvalStatus: 'APPROVED', approvedAt, solvedAt })]);
    const [header, line] = csv.split('\n');
    expect(header.split(';')).toEqual(expect.arrayContaining(['approuve_le', 'resolu_le']));
    expect(line).toContain('2026-09-30T09:00:00.000Z');
    expect(line).toContain('2026-10-01T10:00:00.000Z');
  });

  it('exporte la date d\'attribution « Attribué le » (journal de réassignation)', async () => {
    const assignedAt = new Date('2026-09-30T11:00:00.000Z');
    const createdAt = new Date('2026-09-29T08:00:00.000Z');
    prisma.ticketEvent.findMany.mockResolvedValueOnce([]);
    prisma.ticketEvent.findMany.mockResolvedValueOnce([]);
    prisma.reassignmentLog.findMany.mockResolvedValueOnce([
      { id: 1, ticketId: 123, newTechnicianId: 10, createdAt: assignedAt },
    ]);
    prisma.reassignmentLog.findMany.mockResolvedValueOnce([
      { id: 1, ticketId: 123, newTechnicianId: 10, createdAt: assignedAt },
    ]);
    prisma.followup.findMany.mockResolvedValueOnce([]);
    prisma.followup.findMany.mockResolvedValueOnce([]);

    const ticket = buildTicket({ status: 'OPEN', createdAt, assignedToId: 10, solvedAt: null });
    const buffer = await buildTicketsXlsxBuffer([ticket]);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer);
    const sheet = workbook.getWorksheet('Tickets');
    const headers = sheet.getRow(1).values.slice(1);
    const row = sheet.getRow(2).values;
    expect(headers).toContain('Attribué le');
    expect(row[headers.indexOf('Attribué le') + 1]).toEqual(assignedAt);

    const csv = await buildTicketsCsv([buildTicket({ status: 'OPEN', createdAt, assignedToId: 10, solvedAt: null })]);
    const [header, line] = csv.split('\n');
    expect(header.split(';')).toContain('attribue_le');
    expect(line).toContain('2026-09-30T11:00:00.000Z');
  });

  it('retombe sur le technicien unique quand l\'historique est absent', async () => {
    prisma.ticketEvent.findMany.mockResolvedValueOnce([]);
    const csv = await buildTicketsCsv([buildTicket({ status: 'SOLVED', solvedAt })]);
    const [header, line] = csv.split('\n');
    expect(header.split(';')).toContain('resolu_par');
    expect(line).toContain('"Tech Test (tech@prosuma.ci)"');
  });

  it('exporte une escalade : Oui, date, acteur, de → à, motif et historique', async () => {
    const escalationEvents = [
      {
        ticketId: 123, type: 'ESCALATED', actor: 'admin@prosuma.ci', createdAt: escalatedAt,
        payload: {
          source: 'manual', reason: 'Panne réseau', escalationLevel: 1,
          fromTeam: { id: 1, name: 'Support' }, toTeam: { id: 2, name: 'Réseau' },
          fromTechnician: { id: 10, fullName: 'Tech Test', email: 'tech@prosuma.ci' },
          toTechnician: { id: 20, fullName: 'Fatou Reseau', email: 'fatou@prosuma.ci' },
          technicianChanged: true,
        },
      },
    ];
    prisma.ticketEvent.findMany.mockResolvedValueOnce(escalationEvents);
    prisma.ticketEvent.findMany.mockResolvedValueOnce(escalationEvents);
    prisma.followup.findMany.mockResolvedValue([]);

    const buffer = await buildTicketsXlsxBuffer([buildTicket({ status: 'SOLVED', solvedAt })]);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer);
    const sheet = workbook.getWorksheet('Tickets');
    const headers = sheet.getRow(1).values.slice(1);
    const row = sheet.getRow(2).values;
    const cell = (name) => row[headers.indexOf(name) + 1];
    expect(cell('Escaladé')).toBe('Oui');
    expect(cell("Nombre d'escalades")).toBe(1);
    expect(cell('Dernière escalade le')).toEqual(escalatedAt);
    expect(cell('Escaladé par')).toBe('admin@prosuma.ci');
    expect(cell('Escalade de')).toBe('Support — Tech Test (tech@prosuma.ci)');
    expect(cell('Escalade vers')).toBe('Réseau — Fatou Reseau (fatou@prosuma.ci)');
    expect(cell("Motif d'escalade")).toBe('Panne réseau');
    expect(cell('Historique des escalades')).toContain('Support — Tech Test');
    expect(cell('Historique des escalades')).toContain('Réseau — Fatou Reseau');

    const csv = await buildTicketsCsv([buildTicket({ status: 'SOLVED', solvedAt })]);
    const [header, line] = csv.split('\n');
    expect(header.split(';')).toEqual(expect.arrayContaining([
      'escalade', 'nombre_escalades', 'derniere_escalade_le', 'escalade_par',
      'escalade_de', 'escalade_vers', 'motif_escalade', 'historique_escalades',
    ]));
    expect(line).toContain(';Oui;');
    expect(line).toContain('"Support — Tech Test (tech@prosuma.ci)"');
  });

  it('exporte Non pour un ticket sans escalade', async () => {
    prisma.ticketEvent.findMany.mockResolvedValueOnce([]);
    const csv = await buildTicketsCsv([buildTicket()]);
    const [header, line] = csv.split('\n');
    expect(header.split(';')).toContain('escalade');
    expect(line).toContain(';Non;');
  });

  it('détecte un rapport d\'intervention marqué ou par son contenu (anciens suivis)', async () => {
    const reportAt = new Date('2026-10-01T12:00:00.000Z');
    prisma.ticketEvent.findMany.mockResolvedValueOnce([]);
    prisma.followup.findMany.mockResolvedValueOnce([
      {
        id: 5, ticketId: 123, authorId: 7, isInterventionReport: true,
        content: '<p><strong>Constat :</strong> HS</p>', createdAt: reportAt,
        author: { id: 7, fullName: 'Tech Test', email: 'tech@prosuma.ci' },
      },
    ]);
    const tickets = [buildTicket({ status: 'SOLVED', solvedAt })];
    const { attachInterventionReports } = require('./ticketReportService');
    await attachInterventionReports(tickets);
    expect(tickets[0]).toMatchObject({
      hasInterventionReport: true,
      interventionReportCount: 1,
      interventionReportAuthors: 'Tech Test (tech@prosuma.ci)',
      interventionReportLastAt: reportAt,
    });

    // Ancien suivi non marqué mais au format du bouton « Rapport d'intervention »
    prisma.followup.findMany.mockResolvedValueOnce([
      {
        id: 6, ticketId: 123, authorId: null, isInterventionReport: false,
        content: '<p><strong>Cause :</strong> pièce usée</p><p><strong>Action :</strong> remplacement</p>',
        createdAt: reportAt, author: null,
      },
    ]);
    const legacy = [buildTicket({ status: 'SOLVED', solvedAt })];
    await attachInterventionReports(legacy);
    expect(legacy[0].hasInterventionReport).toBe(true);
  });

  it('ajoute les colonnes rapport d\'intervention dans le XLSX et le CSV', async () => {
    const reportRows = [
      {
        id: 5, ticketId: 123, authorId: 7, isInterventionReport: true,
        content: '<p><strong>Constat :</strong> HS</p>', createdAt: new Date('2026-10-01T12:00:00.000Z'),
        author: { id: 7, fullName: 'Tech Test', email: 'tech@prosuma.ci' },
      },
    ];
    prisma.ticketEvent.findMany.mockResolvedValueOnce([]);
    prisma.ticketEvent.findMany.mockResolvedValueOnce([]);
    prisma.followup.findMany.mockResolvedValueOnce(reportRows);
    prisma.followup.findMany.mockResolvedValueOnce(reportRows);
    const buffer = await buildTicketsXlsxBuffer([buildTicket({ status: 'SOLVED', solvedAt })]);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer);
    const sheet = workbook.getWorksheet('Tickets');
    const headers = sheet.getRow(1).values.slice(1);
    const row = sheet.getRow(2).values;
    expect(row[headers.indexOf("Rapport d'intervention") + 1]).toBe('Oui');
    expect(row[headers.indexOf("Rapport d'intervention par") + 1]).toBe('Tech Test (tech@prosuma.ci)');

    const csv = await buildTicketsCsv([buildTicket({ status: 'SOLVED', solvedAt })]);
    const [header, line] = csv.split('\n');
    expect(header.split(';')).toEqual(expect.arrayContaining([
      'rapport_intervention', 'rapport_intervention_par', 'date_rapport_intervention',
    ]));
    expect(line).toContain(';Oui;');
  });
});

describe('colonne « Tous les suivis » (suivis) — historique complet des échanges', () => {
  const at = (iso) => new Date(iso);

  it('fusionne commentaires et emails par date croissante et marque les images [image]', async () => {
    prisma.followup.findMany.mockResolvedValueOnce([
      {
        id: 1, ticketId: 123, isPrivate: false, mergedFromTicketId: null,
        content: '<p>Bonjour</p><p><img src="/uploads/followup-images/a.png" /></p>',
        createdAt: at('2026-10-01T09:00:00.000Z'),
        author: { fullName: 'Tech Test', email: 'tech@prosuma.ci' },
      },
      {
        id: 2, ticketId: 123, isPrivate: true, mergedFromTicketId: null,
        content: '<p>Note interne</p>',
        createdAt: at('2026-10-01T11:00:00.000Z'),
        author: { fullName: 'Admin', email: 'admin@prosuma.ci' },
      },
    ]);
    prisma.ticketMessage.findMany.mockResolvedValueOnce([
      {
        id: 3, ticketId: 123, direction: 'INBOUND',
        sender: 'client@prosuma.ci', recipients: ['support@prosuma.ci'],
        subject: 'Panne imprimante', body: 'Aperçu tronqué',
        bodyHtml: '<p>Le papier est coincé</p><p><img src="cid:logo" /></p>',
        timestamp: at('2026-10-01T10:00:00.000Z'), mergedFromTicketId: null,
      },
      {
        id: 4, ticketId: 123, direction: 'OUTBOUND',
        sender: 'support@prosuma.ci', recipients: ['client@prosuma.ci'],
        subject: 'RE: Panne imprimante', body: 'Nous intervenons',
        bodyHtml: null,
        timestamp: at('2026-10-01T10:30:00.000Z'), mergedFromTicketId: null,
      },
    ]);

    const tickets = [buildTicket()];
    await attachExchangeHistory(tickets, { includePrivate: true });
    const lines = tickets[0].suivis.split('\n');
    expect(lines).toHaveLength(4);
    expect(lines[0]).toContain('Commentaire — Tech Test');
    expect(lines[0]).toContain('[image]');
    expect(lines[1]).toContain('Email reçu');
    expect(lines[1]).toContain('De: client@prosuma.ci');
    expect(lines[1]).toContain('Objet : Panne imprimante');
    expect(lines[1]).toContain('Le papier est coincé');
    expect(lines[1]).toContain('[image]');
    expect(lines[2]).toContain('Email envoyé');
    expect(lines[2]).toContain('À: client@prosuma.ci');
    expect(lines[2]).toContain('Nous intervenons');
    expect(lines[3]).toContain('Commentaire — Admin (Note interne)');
    expect(lines[3]).toContain('Note interne');
  });

  it('masque les notes internes quand includePrivate=false (demandeur)', async () => {
    prisma.followup.findMany.mockResolvedValueOnce([]);
    prisma.ticketMessage.findMany.mockResolvedValueOnce([]);
    const tickets = [buildTicket()];
    await attachExchangeHistory(tickets, { includePrivate: false });
    expect(prisma.followup.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { ticketId: { in: [123] }, isPrivate: false },
    }));
    expect(tickets[0].suivis).toBe('');
  });

  it('attache la colonne via fetchReportTickets selon le rôle (privé réservé au staff)', async () => {
    prisma.ticket.findMany.mockResolvedValueOnce([buildTicket({ id: 123 })]);
    prisma.followup.findMany.mockResolvedValueOnce([]);
    prisma.ticketMessage.findMany.mockResolvedValueOnce([]);
    await fetchReportTickets(requester, {}, ['suivis']);
    expect(prisma.followup.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { ticketId: { in: [123] } },
    }));

    prisma.ticket.findMany.mockResolvedValueOnce([buildTicket({ id: 123 })]);
    prisma.followup.findMany.mockResolvedValueOnce([]);
    prisma.ticketMessage.findMany.mockResolvedValueOnce([]);
    await fetchReportTickets({ ...requester, role: 'REQUESTER' }, {}, ['suivis']);
    expect(prisma.followup.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { ticketId: { in: [123] }, isPrivate: false },
    }));
  });

  it('ajoute la colonne « Tous les suivis » dans le XLSX et le CSV', async () => {
    const history = '[24/12/2026 10:00] Commentaire — Tech Test : Bonjour [image]\n[24/12/2026 10:05] Email reçu — De: client@prosuma.ci · Objet : Panne : Aperçu';
    const ticket = buildTicket({ suivis: history });

    const buffer = await buildTicketsXlsxBuffer([ticket], { extraColumns: ['suivis'] });
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer);
    const sheet = workbook.getWorksheet('Tickets');
    const headers = sheet.getRow(1).values.slice(1);
    expect(headers).toContain('Tous les suivis');
    const row = sheet.getRow(2).values;
    expect(row[headers.indexOf('Tous les suivis') + 1]).toBe(history);
    const suivisCol = sheet.getColumn(headers.indexOf('Tous les suivis') + 1);
    expect(suivisCol.alignment).toEqual(expect.objectContaining({ wrapText: true }));

    const csv = await buildTicketsCsv([ticket], { extraColumns: ['suivis'] });
    expect(csv.split('\n')[0].split(';')).toContain('suivis');
    expect(csv).toContain('"[');
    expect(csv).toContain('[image]');
  });
});

describe('previewReport — compte sans rien envoyer', () => {
  it('retourne le nombre de tickets, le résumé des filtres et les CC résolus', async () => {
    prisma.ticket.findMany.mockResolvedValueOnce([{ id: 1 }, { id: 2 }]);
    const preview = await previewReport(requester, { period: '7d', status: 'OPEN' });
    expect(preview.count).toBe(2);
    expect(preview.filtersLabel).toContain('statut : Ouverts');
    expect(preview.to).toBe('demandeur@prosuma.ci');
    expect(preview.cc).toEqual([]);
    expect(sendEmail).not.toHaveBeenCalled();
    expect(prisma.ticket.findMany).toHaveBeenCalled();
  });

  it('prévient le destinataire explicite (paramètre to)', async () => {
    prisma.ticket.findMany.mockResolvedValueOnce([{ id: 1 }]);
    const preview = await previewReport(requester, { status: 'OPEN_GROUP', to: 'steven.yapo@prosuma.ci' });
    expect(preview.to).toBe('steven.yapo@prosuma.ci');
  });

  it('rejette un destinataire invalide avant tout envoi', async () => {
    await expect(previewReport(requester, { to: 'pas-une-adresse' })).rejects.toMatchObject({ code: 'INVALID_RECIPIENT' });
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('résout les membres d\'équipe en CC pendant le preview', async () => {
    prisma.ticket.findMany.mockResolvedValueOnce([{ id: 1 }]);
    prisma.team.findFirst.mockResolvedValueOnce({
      name: 'Sécurité',
      members: [{ email: 'fatou@prosuma.ci', isActive: true }, { email: 'yapo@prosuma.ci', isActive: true }],
      defaultObservers: [],
    });
    const preview = await previewReport(requester, { ccTeams: ['Sécurité'] });
    expect(preview.cc).toEqual(['fatou@prosuma.ci', 'yapo@prosuma.ci']);
  });
});

describe('previewReport — adresses masquées par le filtre DLP (mesure ANSSI)', () => {
  const { maskEmailAddress } = require('./dlpFilter');

  it('retrouve l\'adresse de l\'utilisateur courant quand le LLM renvoie son adresse masquée', async () => {
    prisma.ticket.findMany.mockResolvedValueOnce([{ id: 1 }]);
    const masked = maskEmailAddress(requester.email);
    expect(masked).toContain('*');
    const preview = await previewReport(requester, { status: 'OPEN_GROUP', to: masked });
    expect(preview.to).toBe(requester.email);
  });

  it('résout une adresse masquée unique dans l\'annuaire des utilisateurs', async () => {
    prisma.user.findMany.mockResolvedValueOnce([{ email: 'steven.yapo@prosuma.ci' }]);
    prisma.ticket.findMany.mockResolvedValueOnce([{ id: 1 }]);
    const masked = maskEmailAddress('steven.yapo@prosuma.ci');
    const preview = await previewReport(requester, { to: masked });
    expect(preview.to).toBe('steven.yapo@prosuma.ci');
    expect(prisma.user.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ email: { endsWith: '@prosuma.ci', mode: 'insensitive' } }),
    }));
  });

  it('refuse explicitement une adresse masquée ambiguë sans envoyer d\'email', async () => {
    prisma.user.findMany.mockResolvedValueOnce([
      { email: 'steven.yapo@prosuma.ci' },
      { email: 'sophie.koffi@prosuma.ci' },
    ]);
    await expect(previewReport(requester, { to: 's******@prosuma.ci' }))
      .rejects.toMatchObject({ code: 'MASKED_RECIPIENT' });
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('accepte le nom complet d\'un contact comme destinataire (repli quand l\'email est masqué)', async () => {
    prisma.user.findMany.mockResolvedValueOnce([
      { email: 'steven.yapo@prosuma.ci', fullName: 'Steven Yapo' },
    ]);
    prisma.ticket.findMany.mockResolvedValueOnce([{ id: 1 }]);
    const preview = await previewReport(requester, { to: 'Steven Yapo' });
    expect(preview.to).toBe('steven.yapo@prosuma.ci');
  });
});

describe('sendTicketReportEmail — envoi avec pièce jointe', () => {
  it('nenvoie rien quand aucun ticket ne correspond', async () => {
    prisma.ticket.findMany.mockResolvedValue([]);
    const result = await sendTicketReportEmail({ user: requester, args: { period: '7d' }, cc: [] });
    expect(result.sent).toBe(false);
    expect(result.count).toBe(0);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("échoue explicitement sans compte email configuré", async () => {
    prisma.ticket.findMany.mockResolvedValue([{ id: 1 }]);
    getActiveEmailAccount.mockResolvedValue(null);
    await expect(sendTicketReportEmail({ user: requester, args: {} })).rejects.toThrow(/Aucun compte email/);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('envoie XLSX en pièce jointe, au demandeur, avec CC', async () => {
    getActiveEmailAccount.mockResolvedValue({ provider: 'SMTP', id: 1, name: 'defaut' });
    prisma.ticket.findMany.mockResolvedValue([
      {
        id: 42, title: 'Serveur en feu', status: 'OPEN', priority: 'P1', category: 'Système',
        type: 'incident', source: 'CHATBOT', createdAt: new Date(), solvedAt: null, closedAt: null,
        slaResponseDueAt: null, slaResolutionDueAt: null, slaBreachedAt: null, firstResponseAt: null,
        aiProcessed: false, approvalStatus: null,
        requester: { email: 'user@prosuma.ci', fullName: 'Jean', avatarUrl: null },
        assignedTo: null, assignees: [], team: { name: 'Système' }, locationName: null, observers: [],
      },
    ]);
    const result = await sendTicketReportEmail({
      user: requester,
      args: { period: 'this_month' },
      cc: ['chef@prosuma.ci'],
    });
    expect(result.sent).toBe(true);
    expect(result.count).toBe(1);
    expect(result.filename).toMatch(/^rapport_tickets_\d{4}-\d{2}-\d{2}\.xlsx$/);
    expect(sendEmail).toHaveBeenCalledTimes(1);
    const mail = sendEmail.mock.calls[0][0];
    expect(sendEmailViaSmtp).not.toHaveBeenCalled();
    expect(mail.to).toBe('demandeur@prosuma.ci');
    expect(mail.cc).toEqual(['chef@prosuma.ci']);
    expect(mail.subject).toContain('Rapport de tickets');
    expect(mail.bodyHtml).toContain('Filtres appliqués');
    expect(mail.attachments).toHaveLength(1);
    expect(mail.attachments[0].filename).toMatch(/\.xlsx$/);
    expect(mail.attachments[0].contentType).toContain('spreadsheetml');
    expect(mail.attachments[0].content.length).toBeGreaterThan(1000);
    expect(getActiveEmailAccount).toHaveBeenCalled();
  });

  it('adresse le rapport au destinataire cité et l\'exclut du CC', async () => {
    getActiveEmailAccount.mockResolvedValue({ provider: 'SMTP', id: 1, name: 'defaut' });
    prisma.ticket.findMany.mockResolvedValue([
      {
        id: 42, title: 'Serveur en feu', status: 'OPEN', priority: 'P1', category: 'Système',
        type: 'incident', source: 'CHATBOT', createdAt: new Date(), solvedAt: null, closedAt: null,
        slaResponseDueAt: null, slaResolutionDueAt: null, slaBreachedAt: null, firstResponseAt: null,
        aiProcessed: false, approvalStatus: null,
        requester: null, assignedTo: null, assignees: [], team: null, locationName: null, observers: [],
      },
    ]);
    const result = await sendTicketReportEmail({
      user: requester,
      args: { status: 'OPEN', to: 'steven.yapo@prosuma.ci' },
      cc: ['steven.yapo@prosuma.ci', 'chef@prosuma.ci'],
    });
    expect(result.sent).toBe(true);
    expect(result.to).toBe('steven.yapo@prosuma.ci');
    const mail = sendEmail.mock.calls[0][0];
    expect(mail.to).toBe('steven.yapo@prosuma.ci');
    expect(mail.cc).toEqual(['chef@prosuma.ci']);
    expect(mail.subject).toContain('1 ticket');
  });
});

describe('sendTicketReportEmail — tâches planifiées (multi-destinataires, sujet, CSV)', () => {
  const sampleTicket = {
    id: 51, title: 'Imprimante HS', status: 'OPEN', priority: 'P2', category: 'Matériel',
    type: 'incident', source: 'EMAIL', createdAt: new Date(), solvedAt: null, closedAt: null,
    slaResponseDueAt: null, slaResolutionDueAt: null, slaBreachedAt: null, firstResponseAt: null,
    aiProcessed: false, approvalStatus: null,
    requester: null, assignedTo: null, assignees: [], team: null, locationName: null, observers: [],
  };

  it('envoie à plusieurs destinataires avec un sujet personnalisé et ses variables', async () => {
    getActiveEmailAccount.mockResolvedValue({ provider: 'SMTP', id: 1, name: 'defaut' });
    prisma.ticket.findMany.mockResolvedValue([sampleTicket]);
    const result = await sendTicketReportEmail({
      user: requester,
      args: { period: '7d' },
      to: ['Dest1@Prosuma.ci', 'dest2@prosuma.ci'],
      cc: ['dest1@prosuma.ci', 'cc@prosuma.ci'],
      subject: 'Export auto {count} tickets ({date}) — {filters}',
      message: 'Bonjour,\nVoici l\'extraction <auto>.',
    });
    expect(result.sent).toBe(true);
    expect(result.to).toEqual(['dest1@prosuma.ci', 'dest2@prosuma.ci']);
    const mail = sendEmail.mock.calls[0][0];
    expect(mail.to).toEqual(['dest1@prosuma.ci', 'dest2@prosuma.ci']);
    expect(mail.cc).toEqual(['cc@prosuma.ci']);
    expect(mail.subject).toMatch(/^Export auto 1 tickets \(\d{4}-\d{2}-\d{2}\)/);
    expect(mail.subject).toContain('période : du');
    expect(mail.bodyHtml).toContain("Voici l'extraction");
    expect(mail.bodyHtml).toContain('<br/>');
    expect(mail.bodyHtml).toContain('&lt;auto&gt;');
    expect(mail.bodyHtml).not.toContain('<script');
  });

  it('génère une pièce jointe CSV (BOM UTF-8) quand format = csv', async () => {
    getActiveEmailAccount.mockResolvedValue({ provider: 'SMTP', id: 1, name: 'defaut' });
    prisma.ticket.findMany.mockResolvedValue([sampleTicket]);
    const result = await sendTicketReportEmail({
      user: requester,
      args: { period: 'today' },
      to: ['dest@prosuma.ci'],
      format: 'csv',
    });
    expect(result.sent).toBe(true);
    expect(result.format).toBe('csv');
    expect(result.filename).toMatch(/\.csv$/);
    const mail = sendEmail.mock.calls[0][0];
    expect(mail.attachments[0].filename).toMatch(/\.csv$/);
    expect(mail.attachments[0].contentType).toContain('text/csv');
    expect(mail.attachments[0].content.slice(0, 3).toString('hex')).toBe('efbbbf');
    expect(mail.bodyHtml).toContain('CSV');
  });

  it('rejette un destinataire invalide explicitement', async () => {
    await expect(sendTicketReportEmail({
      user: requester,
      args: {},
      to: ['pas-un-email'],
    })).rejects.toMatchObject({ code: 'INVALID_RECIPIENT' });
    expect(sendEmail).not.toHaveBeenCalled();
  });
});
