const { PrismaClient } = require('@prisma/client');
const bcrypt = require('bcryptjs');
const { PERMISSION_KEYS } = require('../src/config/permissions');
const { fixModelTypes, inferModelType } = require('../src/utils/modelSync');

// ── Permissions par défaut pour chaque rôle ─────────────────────────────────
// Chaque rôle a un groupe de permissions dédié qui reproduit fidèlement l'accès
// historique (avant l'introduction des groupes). Les groupes ne sont créés qu'une
// seule fois — jamais écrasés après création, pour laisser l'admin personnaliser.

const ADMIN_DEFAULT_PERMISSIONS = [
  'tickets.view',
  'tickets.delete',
  'tickets.bulkDelete',
  'tickets.assign',
  'tickets.escalate',
  'tickets.approve',
  'tickets.timesheet',
  'tickets.manage',
  'users.manage',
  'teams.manage',
  'settings.ai',
  'settings.email',
  'settings.integrations',
  'knowledge.manage',
  'inbox.sync',
  'prompts.manage',
  'emaildrafts.manage',
  'automation.manage',
  'locations.manage',
  'assets.manage',
  'aiweeklyreports.manage',
];

// RÈGLE : un technicien consulte les tickets et ajoute des suivis — il ne modifie pas les
// champs d'un ticket (titre, priorité, assignation, approbation...). Les routes de mutation
// restent verrouillées par RÔLE côté serveur (forbidTechnicianTicketEdits dans ticket.routes.js) ;
// seule exception : le statut et l'escalade d'un ticket de SON ÉQUIPE (allowTechnicianEscalation).
const TECHNICIAN_DEFAULT_PERMISSIONS = [
  'tickets.view',
  'tickets.escalate',
  'tickets.timesheet',
];

const HOTLINE_DEFAULT_PERMISSIONS = [
  'tickets.view', // indispensable : la config navigation affiche /tickets aux HOTLINE, sans ça ProtectedRoute bloquait la page
  'tickets.delete',
  'tickets.bulkDelete',
  'tickets.approve',
  'tickets.assign',
  'tickets.escalate',
  'tickets.manage',
  'teams.manage',
  'aiweeklyreports.manage',
  'emaildrafts.manage',
  'locations.manage',
];

const REQUESTER_DEFAULT_PERMISSIONS = [
  'tickets.view',
  'assets.manage',
];

const prisma = new PrismaClient();

async function main() {
  // Équipes par défaut : créées uniquement si la table est vide (première installation).
  // Si un admin supprime ou renomme une équipe, le seed ne la recrée PAS au redéploiement.
  const existingTeamCount = await prisma.team.count();
  if (existingTeamCount === 0) {
    const defaultTeams = ['Réseau', 'Système', 'Sécurité', 'Applicatif', 'Logiciel', 'Matériel', 'Téléphonie'];
    for (const name of defaultTeams) {
      await prisma.team.create({ data: { name } });
    }
    console.log(`Équipes par défaut créées : ${defaultTeams.join(', ')}`);
  }


  // Le mapping statique des techniciens GLPI (GLPI_TECHNICIANS) n'existe plus dans
  // src/utils/glpiMapping.js — les techniciens sont désormais créés/synchronisés via
  // glpiTicketCreator.js (syncTeamsFromGlpi/syncCategoriesFromGlpi, appelé au démarrage du serveur),
  // pas par le seed. Voir server.js.

  // Sur une base neuve, un seul compte SUPERADMIN par défaut est créé — c'est lui qui crée ensuite
  // tous les autres comptes (ADMIN, TECHNICIAN, ...) et leur attribue des droits via les groupes de
  // permissions. Cohérent avec ce que fait la migration 20260622100001 sur une base déjà peuplée
  // (promotion automatique des ADMIN existants), pour qu'il existe toujours au moins un SUPERADMIN.
  const superAdminEmail = 'superadmin@prosuma.ci';
  const existingSuperAdmin = await prisma.user.findUnique({ where: { email: superAdminEmail } });
  if (!existingSuperAdmin) {
    // Mot de passe initial surchargeable : en production, fournir SEED_ADMIN_PASSWORD (12 caractères
    // minimum, cf. PASSWORD_MIN_LENGTH) plutôt que de conserver le mot de passe de démonstration.
    const initialPassword = process.env.SEED_ADMIN_PASSWORD?.trim() || '12345678';
    const usesDefaultPassword = initialPassword === '12345678';
    const passwordHash = await bcrypt.hash(initialPassword, 10);
    await prisma.user.create({
      data: {
        email: superAdminEmail,
        passwordHash,
        fullName: 'Super Admin Prosuma',
        role: 'SUPERADMIN',
        roles: ['SUPERADMIN'], // invariant : role ∈ roles — le switch de rôle est implicite pour SUPERADMIN
        // Avec le mot de passe de démonstration, on impose son changement dès la première connexion.
        mustChangePassword: usesDefaultPassword,
      },
    });
    console.log(
      usesDefaultPassword
        ? `Super-admin créé : ${superAdminEmail} / 12345678 (changement de mot de passe imposé à la première connexion)`
        : `Super-admin créé : ${superAdminEmail} (mot de passe fourni via SEED_ADMIN_PASSWORD)`
    );
  }

  const providers = [
    {
      name: 'openai',
      label: 'OpenAI',
      baseUrl: 'https://api.openai.com/v1',
      models: ['gpt-4o', 'gpt-4o-mini', 'o3'],
    },
    {
      name: 'anthropic',
      label: 'Anthropic (Claude)',
      baseUrl: 'https://api.anthropic.com',
      models: ['claude-sonnet-4-6', 'claude-opus-4-8', 'claude-haiku-4-5'],
    },
    {
      name: 'gemini',
      label: 'Google Gemini',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      models: ['gemini-1.5-pro', 'gemini-1.5-flash'],
    },
    {
      name: 'nvidia',
      label: 'NVIDIA NIM (Nemotron)',
      baseUrl: 'https://integrate.api.nvidia.com/v1',
      models: ['nvidia/llama-3.3-nemotron-super-49b-v1.5'],
    },
    {
      name: 'mistral',
      label: 'Mistral AI',
      baseUrl: 'https://api.mistral.ai/v1',
      models: ['mistral-large-latest', 'mistral-small-latest'],
    },
  ];

  // Les fournisseurs et modèles par défaut ne sont créés qu'une seule fois s'ils n'existent pas du tout en base.
  // Si un admin supprime un fournisseur ou un modèle (isDeleted: true), le seed ne le recrée PAS lors des redéploiements Dokploy.
  for (const p of providers) {
    let provider = await prisma.aiProvider.findUnique({
      where: { name: p.name },
    });

    if (!provider) {
      provider = await prisma.aiProvider.create({
        data: { name: p.name, label: p.label, baseUrl: p.baseUrl },
      });
    }

    for (let i = 0; i < p.models.length; i++) {
      const modelName = p.models[i];
      const existingModel = await prisma.aiModel.findUnique({
        where: { providerId_name: { providerId: provider.id, name: modelName } },
      });

      if (!existingModel) {
        await prisma.aiModel.create({
          data: { providerId: provider.id, name: modelName, type: inferModelType(modelName), isDefault: i === 0 },
        });
      }
    }
  }

  // Les API de synchronisation ne exposent pas le type des modèles : tout arrive en CHAT,
  // y compris les modèles d'embedding (gemini-embedding-001) — qui deviennent alors
  // invisibles pour la recherche vectorielle et proposés à tort dans les sélecteurs de
  // chat, où ils échouent en 404. Correction idempotente à chaque seed.
  const typeFix = await fixModelTypes();
  if (typeFix.fixed > 0) {
    console.log(`${typeFix.fixed} modèle(s) de type incorrect corrigé(s) (embedding/rerank).`);
  }

  // Catégories de tickets par défaut (mode autonome : la plateforme fonctionne sans GLPI).
  // Upsert par nom — idempotent. Si GLPI est connecté plus tard, syncCategoriesFromGlpi lie ces
  // catégories aux ITILCategory GLPI par nom (glpiCategoryId prend la valeur GLPI).
  const defaultCategories = ['Logiciel', 'Matériel', 'Réseau', 'Téléphonie', 'Système'];
  for (const name of defaultCategories) {
    await prisma.ticketCategory.upsert({
      where: { name },
      update: {},
      create: { name, isCustom: true },
    });
  }

  // ── Groupes de permissions par défaut ──────────────────────────────────────
  // Chaque rôle (hors SUPERADMIN) a un groupe de permissions dédié. Les groupes ne
  // sont créés qu'une seule fois (idempotent) et jamais écrasés après création.
  // Tout utilisateur existant sans groupe est automatiquement ajouté au groupe de son rôle.

  const defaultGroups = [
    { name: 'Administrateurs', description: 'Groupe par défaut pour le rôle Administrateur. Accès complet à la gestion utilisateur, équipe, paramètres.', permissions: ADMIN_DEFAULT_PERMISSIONS },
    { name: 'Techniciens', description: 'Consultation des tickets et ajout de suivis uniquement.', permissions: TECHNICIAN_DEFAULT_PERMISSIONS },
    { name: 'Équipe Hotline', description: 'Groupe par défaut pour le rôle Hotline. Validation de tickets, rapports IA, gestion des lieux.', permissions: HOTLINE_DEFAULT_PERMISSIONS },
    { name: 'Demandeurs', description: 'Groupe par défaut pour le rôle Demandeur. Création de tickets et consultation de l\'inventaire.', permissions: REQUESTER_DEFAULT_PERMISSIONS },
  ];

  for (const { name, description, permissions } of defaultGroups) {
    let group = await prisma.permissionGroup.findUnique({ where: { name } });
    if (!group) {
      group = await prisma.permissionGroup.create({
        data: { name, description, permissions },
      });
      console.log(`Groupe de droits "${name}" créé avec ${permissions.length} permissions.`);
    }
  }

  // Auto-assigner les utilisateurs sans groupe à leur groupe de rôle
  const roleGroupMap = [
    { role: 'ADMIN', groupName: 'Administrateurs' },
    { role: 'TECHNICIAN', groupName: 'Techniciens' },
    { role: 'HOTLINE', groupName: 'Équipe Hotline' },
    { role: 'REQUESTER', groupName: 'Demandeurs' },
  ];

  for (const { role, groupName } of roleGroupMap) {
    const group = await prisma.permissionGroup.findUnique({ where: { name: groupName } });
    if (!group) continue;
    const usersWithoutGroup = await prisma.user.findMany({
      where: { role, permissionGroups: { none: {} } },
      select: { id: true },
    });
    if (usersWithoutGroup.length > 0) {
      await prisma.permissionGroup.update({
        where: { id: group.id },
        data: { members: { connect: usersWithoutGroup.map((u) => ({ id: u.id })) } },
      });
      console.log(`${usersWithoutGroup.length} utilisateur(s) ${role} ajouté(s) au groupe "${groupName}".`);
    }
  }

  // ── Catalogue des applications (module « Création de comptes applicatifs ») ─
  // Amorçage uniquement : si le catalogue contient déjà au moins une ligne, on ne
  // touche à rien. Sinon une application supprimée définitivement par le
  // SUPERADMIN serait recréée à chaque redéploiement (le seed tourne au démarrage).
  const catalogCount = await prisma.applicationCatalog.count();
  if (catalogCount === 0) {
    const DEFAULT_APPLICATIONS = [
      { name: 'Microsoft 365', aliases: ['m365', 'office 365', 'o365', 'outlook', 'exchange', 'teams'] },
      { name: 'Sage X3', aliases: ['x3', 'sage x3'] },
      { name: 'Sage Paie', aliases: ['sage paie', 'paie'] },
      { name: 'Odoo', aliases: ['odoo', 'erp odoo'] },
      { name: 'GLPI', aliases: ['glpi'] },
      { name: 'Active Directory', aliases: ['ad', 'active directory', 'annuaire', 'domaine'] },
    ];
    for (const app of DEFAULT_APPLICATIONS) {
      await prisma.applicationCatalog.create({
        data: { name: app.name, aliases: app.aliases, fields: [] },
      });
    }
    console.log(`${DEFAULT_APPLICATIONS.length} applications par défaut créées.`);
  }

  console.log('Seed terminé.');
  // ── Import formulaire GLPI FormCreator (idempotent) ────────────────────────
  try {
    const fs = require('fs');
    const path = require('path');
    const formJsonPath = path.join(__dirname, 'formcreator.json');
    if (fs.existsSync(formJsonPath)) {
      const raw = fs.readFileSync(formJsonPath, 'utf8');
      const data = JSON.parse(raw);
      for (const form of data.forms || []) {
        const sections = (form._sections || []).map((sec) => ({
          name: sec.name, order: sec.order, uuid: sec.uuid, showRule: sec.show_rule,
          questions: (sec._questions || []).map((q) => ({
            name: q.name, fieldtype: q.fieldtype, required: !!q.required, showEmpty: !!q.show_empty,
            defaultValues: q.default_values, values: q.values, description: q.description || '',
            row: q.row, col: q.col, width: q.width, uuid: q.uuid, showRule: q.show_rule,
          })),
        }));
        const existing = await prisma.formDefinition.findUnique({ where: { glpiUuid: form.uuid } });
        if (!existing) {
          await prisma.formDefinition.create({
            data: {
              name: form.name.trim(), description: form.description || null, icon: form.icon || null,
              iconColor: form.icon_color || null, bgColor: form.background_color || null,
              category: form._plugin_formcreator_category || null, glpiUuid: form.uuid, sections,
            },
          });
          console.log(`Formulaire importé: ${form.name.trim()}`);
        }
      }
    }
  } catch (e) { console.warn('Import formcreator ignoré:', e.message); }
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
