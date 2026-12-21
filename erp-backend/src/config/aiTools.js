// ── Registre partagé des outils IA (chat texte + assistant vocal) ────────────
// Les schémas sont écrits UNE SEULE FOIS ici puis convertis au format attendu par
// chaque fournisseur (OpenAI function calling / déclarations Gemini). Cela évite
// qu'un outil existe à l'oral mais pas à l'écrit (ou l'inverse), et garantit que
// les deux canaux appliquent exactement la même politique (toolPolicy).
//
// Les outils historiques restent déclarés dans chatbotService/voiceLive pour ne pas
// casser leurs schémas spécifiques ; tout nouvel outil doit passer par ce module.

const NEW_AI_TOOLS = Object.freeze([
  {
    name: 'schedule_ticket_report',
    kind: 'write',
    risk: 3,
    idempotent: true,
    permission: 'automation.manage',
    requiresConfirmation: true,
    description: "Programme un rapport de tickets récurrent (ou ponctuel) envoyé par email. À utiliser quand l'utilisateur dit « chaque lundi », « tous les jours à 8h », « programme ce rapport ». Le premier envoi comme les suivants sont produits par le planificateur serveur : les périodes relatives (7 derniers jours, semaine dernière…) sont recalculées à chaque exécution. Demande toujours confirmation avant de créer la tâche.",
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Nom lisible de la tâche (ex: Rapport hebdomadaire Réseau)' },
        scheduleType: { type: 'string', enum: ['ONCE', 'RECURRING'], description: 'ONCE = une seule fois, RECURRING = récurrent' },
        recurrence: { type: 'string', enum: ['DAILY', 'WEEKLY', 'MONTHLY', 'INTERVAL'], description: 'Récurrence (si RECURRING)' },
        timeOfDay: { type: 'string', description: 'Heure locale HH:mm (ex: 08:00)' },
        dayOfWeek: { type: 'integer', description: '0 = dimanche … 6 = samedi (WEEKLY)' },
        dayOfMonth: { type: 'integer', description: '1-31 (MONTHLY)' },
        intervalMinutes: { type: 'integer', description: 'Intervalle en minutes (INTERVAL)' },
        runAt: { type: 'string', description: 'Date et heure ISO pour une tâche ponctuelle' },
        timezone: { type: 'string', description: 'Fuseau horaire (défaut Africa/Abidjan)' },
        recipients: { type: 'array', items: { type: 'string' }, description: "Adresses email destinataires. Si omis, le rapport est envoyé à l'utilisateur connecté." },
        cc: { type: 'array', items: { type: 'string' }, description: 'Adresses en copie' },
        format: { type: 'string', enum: ['xlsx', 'csv'], description: 'Format du fichier (défaut xlsx)' },
        period: { type: 'string', description: 'Période relative recalculée à chaque exécution : 7d, 30d, this_week, last_week, this_month, last_month…' },
        dateFrom: { type: 'string', description: 'Date de début fixe (YYYY-MM-DD), alternative à period' },
        dateTo: { type: 'string', description: 'Date de fin fixe (YYYY-MM-DD), alternative à period' },
        team: { type: 'string', description: "Nom de l'équipe" },
        category: { type: 'string', description: 'Catégorie' },
        status: { type: 'string', description: 'Statut ou groupe (OPEN_GROUP, PENDING_GROUP, NOT_CLOSED…)' },
        priority: { type: 'string', description: 'Priorité P1..P4' },
        search: { type: 'string', description: 'Mot-clé' },
        subject: { type: 'string', description: 'Objet du mail (variables {count}, {date}, {filters})' },
        message: { type: 'string', description: 'Message introductif du mail' },
      },
      required: ['name', 'scheduleType'],
    },
  },
  {
    name: 'update_ticket',
    kind: 'write',
    risk: 3,
    permission: 'tickets.manage',
    requiresConfirmation: true,
    description: "Modifie un ticket existant : priorité, catégorie, équipe, technicien ou lieu. N'invente jamais une valeur : utilise les noms exacts fournis par l'utilisateur ou résous-les avec search_teams / search_users / search_locations avant l'appel. Demande confirmation.",
    parameters: {
      type: 'object',
      properties: {
        ticketId: { type: 'integer', description: 'Numéro du ticket' },
        priority: { type: 'string', enum: ['P1', 'P2', 'P3', 'P4'], description: 'Nouvelle priorité' },
        category: { type: 'string', description: 'Nouvelle catégorie' },
        team: { type: 'string', description: "Nom de l'équipe cible" },
        assignedTo: { type: 'string', description: 'Nom ou email du technicien cible' },
        locationName: { type: 'string', description: 'Nom du lieu' },
      },
      required: ['ticketId'],
    },
  },
  {
    name: 'escalate_ticket',
    kind: 'write',
    risk: 3,
    permission: 'tickets.escalate',
    requiresConfirmation: true,
    description: "Escalade un ticket vers une autre équipe (et éventuellement un technicien), avec un motif. Utilise search_teams pour trouver l'équipe exacte. Demande confirmation.",
    parameters: {
      type: 'object',
      properties: {
        ticketId: { type: 'integer', description: 'Numéro du ticket' },
        targetTeam: { type: 'string', description: "Nom de l'équipe cible" },
        targetTechnician: { type: 'string', description: 'Nom ou email du technicien cible (optionnel)' },
        reason: { type: 'string', description: 'Motif de l’escalade' },
      },
      required: ['ticketId'],
    },
  },
  {
    name: 'add_ticket_time',
    kind: 'write',
    risk: 2,
    idempotent: true,
    permission: 'tickets.timesheet',
    requiresConfirmation: true,
    description: "Ajoute du temps passé sur un ticket (saisie manuelle). minutes entre 1 et 1440. Demande confirmation.",
    parameters: {
      type: 'object',
      properties: {
        ticketId: { type: 'integer', description: 'Numéro du ticket' },
        minutes: { type: 'integer', description: 'Durée en minutes (1 à 1440)' },
        description: { type: 'string', description: 'Description de l’intervention' },
        entryDate: { type: 'string', description: 'Date ISO (défaut : maintenant)' },
      },
      required: ['ticketId', 'minutes'],
    },
  },
  {
    name: 'link_tickets',
    kind: 'write',
    risk: 2,
    idempotent: true,
    permission: 'tickets.manage',
    requiresConfirmation: true,
    description: "Lie deux tickets (RELATED, DUPLICATE_OF, BLOCKS, BLOCKED_BY). Demande confirmation.",
    parameters: {
      type: 'object',
      properties: {
        ticketId: { type: 'integer', description: 'Ticket source' },
        targetTicketId: { type: 'integer', description: 'Ticket à lier' },
        linkType: { type: 'string', enum: ['RELATED', 'DUPLICATE_OF', 'BLOCKS', 'BLOCKED_BY'], description: 'Type de lien (défaut RELATED)' },
      },
      required: ['ticketId', 'targetTicketId'],
    },
  },
  {
    name: 'reply_requester',
    kind: 'external',
    risk: 3,
    idempotent: true,
    permission: 'tickets.approve',
    requiresConfirmation: true,
    description: "Répond au demandeur d'un ticket par email (dans le fil du ticket). Demande confirmation et rappelle le destinataire dans le message.",
    parameters: {
      type: 'object',
      properties: {
        ticketId: { type: 'integer', description: 'Numéro du ticket' },
        subject: { type: 'string', description: 'Objet du mail' },
        message: { type: 'string', description: 'Corps du message (texte)' },
      },
      required: ['ticketId', 'message'],
    },
  },
  {
    name: 'bulk_close_tickets',
    kind: 'write',
    risk: 3,
    permission: 'tickets.approve',
    requiresConfirmation: true,
    description: "Clôture en masse des tickets correspondant à des filtres (statut, priorité, équipe, catégorie, mot-clé) ou à une liste d'identifiants. Présente TOUJOURS un récapitulatif (nombre, filtres, statut cible) avant validation. Limite 100 tickets par appel.",
    parameters: {
      type: 'object',
      properties: {
        ticketIds: { type: 'array', items: { type: 'integer' }, description: 'Identifiants explicites (alternative aux filtres)' },
        status: { type: 'string', description: 'Filtrer les tickets à clôturer par statut (OPEN_GROUP par défaut)' },
        priority: { type: 'string', description: 'Filtrer par priorité' },
        team: { type: 'string', description: "Filtrer par équipe" },
        category: { type: 'string', description: 'Filtrer par catégorie' },
        search: { type: 'string', description: 'Mot-clé dans le titre/contenu' },
        targetStatus: { type: 'string', enum: ['SOLVED', 'CLOSED'], description: 'Statut cible (défaut CLOSED)' },
        note: { type: 'string', description: 'Note de clôture ajoutée aux tickets' },
      },
    },
  },
  {
    name: 'create_knowledge_article',
    kind: 'write',
    risk: 2,
    idempotent: true,
    permission: 'knowledge.manage',
    requiresConfirmation: true,
    description: "Crée un article de base de connaissances à partir d'une conversation ou d'un ticket résolu. Structurer en Problème / Cause / Solution. Demande confirmation.",
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Titre de l’article' },
        problem: { type: 'string', description: 'Problème constaté' },
        cause: { type: 'string', description: 'Cause identifiée' },
        solution: { type: 'string', description: 'Solution / procédure' },
        category: { type: 'string', description: 'Catégorie (Réseau, Système…)' },
        tags: { type: 'array', items: { type: 'string' }, description: 'Mots-clés' },
        sourceTicketId: { type: 'integer', description: 'Ticket source (optionnel)' },
        sourceConversationId: { type: 'integer', description: 'Conversation source (optionnel)' },
      },
      required: ['title', 'problem', 'solution'],
    },
  },
  {
    name: 'get_sla_risk_tickets',
    kind: 'read',
    risk: 1,
    description: "Liste les tickets ouverts dont l'échéance SLA de résolution ou de première réponse approche (ou est dépassée). Utile pour « quels tickets risquent de dépasser le SLA », « SLA à risque ».",
    parameters: {
      type: 'object',
      properties: {
        hours: { type: 'integer', description: 'Fenêtre en heures (défaut 24)' },
        limit: { type: 'integer', description: 'Nombre max de tickets (défaut 20)' },
      },
    },
  },
]);

function toOpenAITool(def) {
  return {
    type: 'function',
    function: {
      name: def.name,
      description: def.description,
      parameters: def.parameters,
    },
  };
}

function toGeminiDeclaration(def) {
  return {
    name: def.name,
    description: def.description,
    parameters: def.parameters,
  };
}

function buildOpenAITools(defs = NEW_AI_TOOLS) {
  return defs.map(toOpenAITool);
}

function buildGeminiDeclarations(defs = NEW_AI_TOOLS) {
  return defs.map(toGeminiDeclaration);
}

const NEW_TOOL_NAMES = NEW_AI_TOOLS.map((t) => t.name);

module.exports = {
  NEW_AI_TOOLS,
  NEW_TOOL_NAMES,
  buildOpenAITools,
  buildGeminiDeclarations,
  toOpenAITool,
  toGeminiDeclaration,
};
