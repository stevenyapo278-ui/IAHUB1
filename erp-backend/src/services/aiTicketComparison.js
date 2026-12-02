const prisma = require('../prismaClient');
const { formatProviderHttpError, compactErrorMessage } = require('../utils/aiErrorFormatter');
const { trackAiUsage } = require('./aiUsageTracker');


/* ── Helper : décoder les entités HTML provenant de GLPI ────────────── */
// Note : GLPI stocke souvent les caractères > < & sous forme d'entités HTML
// (&#62; = >, &#60; = <, &#38; = &). Parfois même double-encodées (ex: &amp;#62;).
// On boucle jusqu'à stabilisation pour gérer tous les niveaux d'encodage.

function decodeHtmlEntities(str) {
  if (!str || typeof str !== 'string') return str;
  let prev;
  let result = str;
  do {
    prev = result;
    result = result
      .replace(/&amp;/g, '&')   // Doit être EN PREMIER pour gérer le double-encodage (&amp;#62; -> &#62; -> >)
      .replace(/&#38;/g, '&')
      .replace(/&#62;/g, '>')
      .replace(/&gt;/g, '>')
      .replace(/&#60;/g, '<')
      .replace(/&lt;/g, '<')
      .replace(/&#39;/g, "'")
      .replace(/&quot;/g, '"')
      .replace(/&#34;/g, '"');
  } while (result !== prev); // Boucle jusqu'à ce qu'il n'y ait plus rien à décoder
  return result;
}

/* ── Récupération des tickets des deux instances ──────────────────────── */

async function fetchTicketsFromInstance(instanceName, limit = 20) {
  const config = await getGlpiConfig(instanceName);
  if (!config) return { instance: instanceName, tickets: [], error: 'Non configuré' };

  const sessionToken = await glpiInitSession(config);
  try {
    // Utilise GET /Ticket (API REST standard) avec expand_dropdowns=true
    // pour obtenir les champs avec leurs vrais noms (name, status, priority, etc.)
    // et résoudre les IDs des listes déroulantes (catégorie, etc.)
    const ticketRes = await fetch(`${config.baseUrl}/Ticket?expand_dropdowns=true&range=0-${limit - 1}`, {
      headers: {
        'App-Token': config.appToken,
        'Session-Token': sessionToken,
        'Content-Type': 'application/json',
      },
    });

    if (!ticketRes.ok) throw new Error(`HTTP ${ticketRes.status}`);

    const tickets = await ticketRes.json();
    const ticketList = Array.isArray(tickets) ? tickets : [];

    // Helper : construire un nom d'affichage à partir d'un objet utilisateur GLPI expansé
    function formatUserName(userObj) {
      if (!userObj || typeof userObj !== 'object') return null;
      // Si c'est un tableau [{...}] on prend le premier élément
      if (Array.isArray(userObj)) userObj = userObj[0];
      if (!userObj) return null;

      const realname = userObj.realname || '';
      const firstname = userObj.firstname || '';
      const login = userObj.name || '';

      // Priorité : "Prénom Nom" → login → null
      const fullName = [firstname, realname].filter(Boolean).join(' ').trim();
      return decodeHtmlEntities(fullName || login) || null;
    }

    // Helper pour résoudre un utilisateur depuis Ticket_User avec expand_dropdowns
    async function resolveUsersFromTicket(ticketId) {
      try {
        // expand_dropdowns=true sur le sous-endpoint résout les users_id en objets
        const usersRes = await fetch(
          `${config.baseUrl}/Ticket/${ticketId}/Ticket_User?expand_dropdowns=true`,
          { headers }
        );
        if (!usersRes.ok) return { requester: null, assignedTo: null, observer: null };

        const users = await usersRes.json();
        const userList = Array.isArray(users) ? users : [];

        // Avec expand_dropdowns, users_id devient un objet { id, name, realname, firstname }
        function extractUser(typeId) {
          const entry = userList.find((u) => u.type === typeId);
          if (!entry) return null;
          if (entry.users_id && typeof entry.users_id === 'object') {
            return formatUserName(entry.users_id);
          }
          // Si expand_dropdowns n'a pas fonctionné, on tombe ici (au cas où)
          return null;
        }

        return {
          requester: extractUser(1),
          assignedTo: extractUser(2),
          observer: extractUser(3),
        };
      } catch {
        return { requester: null, assignedTo: null, observer: null };
      }
    }

    // Enrichir chaque ticket avec l'assignation et le nombre de suivis
    const headers = { 'App-Token': config.appToken, 'Session-Token': sessionToken };
    const enriched = await Promise.all(ticketList.map(async (t) => {
      let assignedTo = null;
      let requester = null;
      let observer = null;
      let followupCount = 0;
      let category = null;
      let location = null;

      // Récupérer la catégorie (expand_dropdowns la met dans un champ séparé)
      // Le completename contient la hiérarchie : "Incident > Réseau"
      // GLPI stocke les entités HTML (&#62; = >) → on les décode
      if (t.itilcategories_id && typeof t.itilcategories_id === 'object') {
        const fullCat = t.itilcategories_id.completename || t.itilcategories_id.name;
        category = decodeHtmlEntities(fullCat) || String(t.itilcategories_id);
      } else if (t.itilcategories) {
        const raw = typeof t.itilcategories === 'string' ? t.itilcategories : t.itilcategories.name || t.itilcategories.completename;
        category = decodeHtmlEntities(raw);
      } else if (t.itilcategories_id) {
        category = String(t.itilcategories_id);
      }

      // Récupérer le lieu (locations_id) — expand_dropdowns renvoie un objet { id, name, completename }
      // Le completename contient la hiérarchie complète : "Headquarters > Floor 3 > Room 301"
      // GLPI stocke les entités HTML (&#62; = >) → on les décode
      if (t.locations_id && typeof t.locations_id === 'object') {
        const fullName = t.locations_id.completename || t.locations_id.name;
        location = decodeHtmlEntities(fullName) || String(t.locations_id);
      } else if (t.locations_id) {
        location = decodeHtmlEntities(String(t.locations_id));
      }

      // Récupérer les utilisateurs liés au ticket (Demandeur=1, Assigné=2, Observateur=3)
      // Via Ticket_User avec expand_dropdowns=true pour que GLPI résolve les noms
      const { requester: r, assignedTo: a, observer: o } = await resolveUsersFromTicket(t.id);
      requester = r;
      assignedTo = a;
      observer = o;

      // Nombre de suivis via Content-Range
      try {
        const fuRes = await fetch(`${config.baseUrl}/Ticket/${t.id}/ITILFollowup?range=0-0`, { headers });
        if (fuRes.ok) {
          const contentRange = fuRes.headers.get('content-range');
          followupCount = contentRange ? parseInt(contentRange.split('/')[1], 10) : 0;
        }
      } catch { /* best-effort */ }

      return {
        id: t.id,
        name: decodeHtmlEntities(t.name) || '',
        status: t.status,
        priority: t.priority,
        category,
        categoryHierarchy: category
          ? category.split(/\s*>\s*/).filter(Boolean).map((s) => s.trim())
          : null,
        type: t.type,
        date: t.date_creation || t.date,
        requester,
        assignedTo,
        observer,
        followupCount,
        location,
        locationHierarchy: location
          ? location.split(/\s*>\s*/).filter(Boolean).map((s) => s.trim())
          : null,
      };
    }));

    return { instance: instanceName, tickets: enriched, error: null };
  } catch (err) {
    return { instance: instanceName, tickets: [], error: err.message };
  } finally {
    await glpiKillSession(config, sessionToken);
  }
}

/* ── Appel IA via le provider configuré (avec fallback multi-clés) ────── */

async function callAI(prompt, maxTokens = 2048, options = {}) {
  const providers = await prisma.aiProvider.findMany({
    where: { isActive: true, isDeleted: false },
    include: {
      keys: { where: { isActive: true }, orderBy: { isDefault: 'desc' } },
      models: { where: { isActive: true, isDeleted: false, type: 'CHAT' }, orderBy: [{ isDefault: 'desc' }, { id: 'asc' }], take: 1 },
    },
    orderBy: { label: 'asc' },
  });

  const activeProviders = providers.filter((p) => p.keys.length > 0);
  if (activeProviders.length === 0) throw new Error('Aucun provider IA actif configuré');

  // Budget de temps global optionnel (ex. classification courte sur le chemin
  // d'une action utilisateur). Il couvre TOUS les providers et modèles de secours,
  // pour ne jamais enchaîner plusieurs timeouts de 60 s.
  const hasBudget = Number.isFinite(Number(options?.timeoutMs)) && Number(options.timeoutMs) > 0;
  const deadline = hasBudget ? Date.now() + Number(options.timeoutMs) : null;

  let lastError = null;
  for (const provider of activeProviders) {
    if (deadline && Date.now() >= deadline) break;
    const model = provider.models[0]?.name;
    const baseUrl = provider.baseUrl || (
      provider.name === 'openai' ? 'https://api.openai.com/v1' :
      provider.name === 'mistral' ? 'https://api.mistral.ai/v1' :
      provider.name === 'anthropic' ? 'https://api.anthropic.com' :
      provider.name === 'gemini' ? 'https://generativelanguage.googleapis.com/v1beta' :
      provider.name === 'nvidia' ? 'https://integrate.api.nvidia.com/v1' :
      null
    );
    if (!baseUrl) continue;

    for (const key of provider.keys) {
      if (deadline && Date.now() >= deadline) break;
      try {
        const providerOptions = hasBudget
          ? { ...options, timeoutMs: Math.max(300, deadline - Date.now()) }
          : options;
        return await makeAIRequest(provider.name, baseUrl, key.apiKey, model, prompt, maxTokens, providerOptions);
      } catch (err) {
        lastError = err.message;
        continue;
      }
    }
  }

  throw new Error(lastError ? compactErrorMessage(lastError, 500) : 'Tous les providers IA ont échoué');
}

async function makeAIRequest(providerName, baseUrl, apiKey, model, prompt, maxTokens, options = {}) {
  // Sortie structurée : quand un schéma est fourni, on demande au provider de
  // contraindre sa réponse (plus aucun JSON libre à parser de façon tolérante).
  const jsonSchema = options?.jsonSchema || null;
  // Budget de temps explicite (défaut : 60 s). Sur les modèles de secours Gemini,
  // c'est un budget TOTAL : on ne relance pas 4 × 60 s quand l'utilisateur attend.
  const timeoutMs = Number.isFinite(Number(options?.timeoutMs)) && Number(options.timeoutMs) > 0
    ? Number(options.timeoutMs)
    : 60000;
  const deadline = Date.now() + timeoutMs;
  const remainingMs = () => Math.max(300, deadline - Date.now());
  // `thinkingBudget: 0` coupe le raisonnement des modèles Gemini « flash » : sur
  // une tâche de classification, il coûte plusieurs secondes pour rien.
  const thinkingBudget = Number.isFinite(Number(options?.thinkingBudget))
    ? Number(options.thinkingBudget)
    : null;
  if (providerName === 'anthropic') {
    const start = Date.now();
    const res = await fetch(`${baseUrl}/v1/messages`, {
      method: 'POST',
      signal: AbortSignal.timeout(remainingMs()),
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: model || 'claude-haiku-4-5-20251001',
        max_tokens: maxTokens,
        messages: [{ role: 'user', content: prompt }],
      }),
    });
    if (!res.ok) {
      const bodyText = await res.text();
      throw new Error(formatProviderHttpError({ label: 'Anthropic', status: res.status, body: bodyText }));
    }
    const data = await res.json();
    trackComparisonUsage(providerName, model, data.usage, Date.now() - start);
    return data.content?.[0]?.text || '';
  }

  if (providerName === 'gemini') {
    // Liste de modèles de secours quand le modèle configuré n'est plus disponible
    const fallbackModels = [
      model,                                           // Modèle configuré (d'abord)
      'gemini-flash-lite-latest',                       // Fallback 1 : flash léger
      'gemini-3.5-flash',                               // Fallback 2 : 3.5 flash (actuel)
      'gemini-3.6-flash',                               // Fallback 3 : 3.6 flash
    ].filter(Boolean);

    let lastErr = null;
    for (const m of fallbackModels) {
      // Budget épuisé : inutile de tenter un modèle de secours de plus.
      if (deadline - Date.now() < 250) break;
      try {
        const start = Date.now();
        const res = await fetch(`${baseUrl}/models/${m}:generateContent`, {
          method: 'POST',
          signal: AbortSignal.timeout(remainingMs()),
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: {
              temperature: 0.1,
              maxOutputTokens: maxTokens,
              ...(thinkingBudget !== null ? { thinkingConfig: { thinkingBudget } } : {}),
              ...(jsonSchema ? { responseMimeType: 'application/json', responseSchema: jsonSchema } : {}),
            },
          }),
        });
        if (!res.ok) {
          const bodyText = await res.text();
          lastErr = formatProviderHttpError({ label: `Gemini (${m})`, status: res.status, body: bodyText });
          continue; // Essayer le prochain modèle de secours
        }
        const data = await res.json();
        trackComparisonUsage(providerName, m, data.usageMetadata, Date.now() - start);
        return data.candidates?.[0]?.content?.parts?.[0]?.text || '';
      } catch (e) {
        lastErr = e.message;
        continue;
      }
    }
    throw new Error(lastErr || 'Tous les modèles Gemini ont échoué');
  }

  // OpenAI-compatible (OpenAI, Mistral, NVIDIA, etc.)
  const start = Date.now();
  const res = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    signal: AbortSignal.timeout(remainingMs()),
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: model || 'meta/llama-3.1-8b-instruct',
      messages: [{ role: 'user', content: prompt }],
      temperature: 0.1,
      max_tokens: maxTokens,
      // `json_object` est le format structuré le plus largement supporté par les
      // API compatibles OpenAI (OpenAI, Mistral, NVIDIA…). Le schéma complet n'est
      // pas garanti partout : on s'appuie sur la validation applicative ensuite.
      ...(jsonSchema ? { response_format: { type: 'json_object' } } : {}),
    }),
  });
  if (!res.ok) {
    const bodyText = await res.text();
    throw new Error(formatProviderHttpError({ label: providerName, status: res.status, body: bodyText }));
  }
  const data = await res.json();
  trackComparisonUsage(providerName, model, data.usage, Date.now() - start);
  return data.choices?.[0]?.message?.content || '';
}

// Normalise la réponse `usage` (format différent par provider) et enregistre la
// consommation dans le contexte 'background' (analyse de tickets en arrière-plan).
function trackComparisonUsage(providerName, modelName, rawUsage, durationMs) {
  if (!rawUsage) return;
  let usage;
  if (providerName === 'gemini') {
    const promptTokens = rawUsage.promptTokenCount || 0;
    const completionTokens = rawUsage.candidatesTokenCount || 0;
    usage = { promptTokens, completionTokens, totalTokens: rawUsage.totalTokenCount || (promptTokens + completionTokens) };
  } else if (providerName === 'anthropic') {
    const promptTokens = rawUsage.input_tokens || 0;
    const completionTokens = rawUsage.output_tokens || 0;
    usage = { promptTokens, completionTokens, totalTokens: promptTokens + completionTokens };
  } else {
    const promptTokens = rawUsage.prompt_tokens || 0;
    const completionTokens = rawUsage.completion_tokens || 0;
    usage = { promptTokens, completionTokens, totalTokens: rawUsage.total_tokens || (promptTokens + completionTokens) };
  }
  if (!usage.totalTokens) return;
  trackAiUsage(usage, providerName, 'background', { model: modelName, durationMs, source: 'ticketComparison' }).catch(() => {});
}

/* ── Analyse principale ────────────────────────────────────────────────── */

async function analyzeTicketDifferences({ limit = 20 } = {}) {
  // 1. Récupérer les tickets de l'instance GLPI Production unique
  let prodResult = { instance: 'glpi', tickets: [], error: null };
  try { prodResult = await fetchTicketsFromInstance('glpi', limit); } catch (e) { prodResult.error = e.message; }

  // 2. Récupérer les stats ERP pour contexte
  const erpTickets = await prisma.ticket.count({
    where: {
      OR: [
        { glpiTicketId: { not: null, gt: 0 } },
        { sourceEmail: { not: null } },
      ],
    },
  });
  const erpTicketsLast30 = await prisma.ticket.count({
    where: {
      createdAt: { gte: new Date(Date.now() - 30 * 86400000) },
      OR: [
        { glpiTicketId: { not: null, gt: 0 } },
        { sourceEmail: { not: null } },
      ],
    },
  });

  // 3. Construire le prompt pour l'IA
  const prodTickets = prodResult.tickets;

  const prodTicketsText = prodTickets.map((t) =>
    `  #${t.id} "${t.name}" | Demandeur: ${t.requester || 'N/A'} | Assigné: ${t.assignedTo || 'N/A'} | Observateur: ${t.observer || 'N/A'} | Priorité: ${t.priority} | Statut: ${t.status} | Lieu: ${t.location || 'N/A'} | Suivis: ${t.followupCount}`
  ).join('\n');

  const prompt = `Tu es un consultant expert en ITIL et en qualité de données ITSM. Tu analyses les tickets de l'instance GLPI Production d'une entreprise pour détecter des anomalies, évaluer la qualité des données et proposer des améliorations.

## Contexte
- Instance active : GLPI Production
- Tickets ERP totaux : ${erpTickets} (dont ${erpTicketsLast30} dans les 30 derniers jours)
- La plateforme écoute les emails SOS et crée/synchronise les tickets automatiquement via l'IA

## Tickets GLPI PRODUCTION (${prodTickets.length} tickets)
${prodTicketsText || '  (Aucun ticket ou instance non configurée)'}

## Analyse à réaliser

Analyse la qualité des données des tickets de Production et retourne UNIQUEMENT un objet JSON valide (sans markdown, sans texte autour) avec cette structure exacte :

\`\`\`json
{
  "qualiteNoms": {
    "note": 0-10,
    "analyse": "Analyse de la qualité des noms/titres des tickets",
    "problemes": ["Problème 1", "Problème 2"],
    "recommandations": ["Recommandation 1", "Recommandation 2"]
  },
  "assignations": {
    "note": 0-10,
    "analyse": "Analyse de la répartition des assignations",
    "problemes": ["Problème 1"],
    "recommandations": ["Recommandation 1"]
  },
  "categoriesPriorites": {
    "note": 0-10,
    "analyse": "Analyse de l'utilisation des catégories et priorités",
    "problemes": ["Problème 1"],
    "recommandations": ["Recommandation 1"]
  },
  "conformiteQualite": {
    "note": 0-10,
    "analyse": "Analyse globale de conformité et de qualité des données GLPI Production",
    "problemes": ["Problème 1"],
    "recommandations": ["Recommandation 1"]
  },
  "ameliorationsCode": [
    {
      "categorie": "ex: Configuration GLPI, Règles métier, Interface utilisateur, Performance...",
      "description": "Description concise de l'amélioration",
      "impact": "HAUT/MOYEN/BAS",
      "effort": "FAIBLE/MOYEN/FORT",
      "fichiers": ["fichier1.js", "fichier2.jsx"],
      "details": "Explication technique détaillée de ce qu'il faudrait modifier dans le code"
    }
  ],
  "synthese": "Résumé global en 2-3 phrases"
}
\`\`\`

Sois très concret et précis dans tes recommandations d'amélioration du code. Propose des noms de fichiers et des modifications spécifiques quand c'est pertinent.`;

  // 4. Appel IA
  let raw;
  try {
    raw = await callAI(prompt, 4096);
  } catch (err) {
    return {
      success: false,
      error: err.message,
      prodTickets,
      erp: { total: erpTickets, last30: erpTicketsLast30 },
    };
  }

  // 5. Parser le JSON de la réponse
  const jsonMatch = raw.match(/\{[\s\S]*\}/);
  if (!jsonMatch) {
    return {
      success: false,
      error: `L'IA n'a pas retourné de JSON valide. Réponse brute: ${raw.substring(0, 500)}`,
      prodTickets,
      erp: { total: erpTickets, last30: erpTicketsLast30 },
    };
  }

  let analysis;
  try {
    analysis = JSON.parse(jsonMatch[0]);
  } catch (err) {
    return {
      success: false,
      error: `Erreur de parsing JSON: ${err.message}`,
      raw: raw.substring(0, 1000),
      prodTickets,
      erp: { total: erpTickets, last30: erpTicketsLast30 },
    };
  }

  return {
    success: true,
    analysis,
    prodTickets,
    erp: { total: erpTickets, last30: erpTicketsLast30 },
  };
}

module.exports = { analyzeTicketDifferences, makeAIRequest, callAI };
