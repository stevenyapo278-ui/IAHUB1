# API d'export des tickets (comptes API)

Permet à une **autre application web** (portail RH, BI, script de sauvegarde…) de
récupérer les tickets en CSV/XLSX, sans compte utilisateur ni session navigateur.

## 1. Créer un compte API

**Paramètres > API & exports** (réservé SUPERADMIN) → *Nouveau compte API* :

| Champ | Rôle |
|-------|------|
| Nom | Libellé lisible, ex. « Portail RH » |
| Expiration | Sans expiration, 30 j, 90 j ou 1 an |
| Droits | `tickets.read` (liste JSON) et/ou `tickets.export` (export CSV/XLSX) |

La clé (`iah_…`) est affichée **une seule fois** : seul son hash SHA-256 est stocké en
base (`ApiCredential.keyHash`), comme pour les refresh tokens. En cas de perte, révoquez
la clé et créez-en une nouvelle.

Statuts : `ACTIVE`, `EXPIRED` (date d'expiration dépassée), `REVOKED` (révoquée
manuellement). Une clé révoquée ou expirée est refusée immédiatement (401).

## 2. Appeler l'API

En-tête au choix :

```http
X-API-Key: iah_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
```

```http
Authorization: Bearer iah_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
```

### `GET /api/tickets` — liste JSON (lecture seule)

Réponse : `items`, `total`, `page`, `pages`, `hasMore`, `nextCursor`, `stats`
(compteurs par statut/priorité), ainsi que la nomenclature stable des statuts :
`statuses` (`[{ code, label }]`), `statusCodes` et `statusGroups`
(`OPEN_GROUP`, `PENDING_GROUP`, `CLOSED_GROUP`, `SOLVED_GROUP`). Aucune écriture
n'est possible avec une clé d'API.

Chaque ticket expose notamment `id`, `title`, `content` (HTML brut), `status`,
`priority`, `requester`, `assignedTo`/`assignees`, `team`, `createdAt`, `updatedAt`,
`firstResponseAt`, `solvedAt`, `closedAt`, `slaBreachedAt`, `sourceSubject`, `deletedAt`,
et la catégorie décomposée avec des identifiants stables :
`categoryRoot` (racine), `categorySub` (sous-chemin), `categoryRootId`, `categorySubId`,
`categoryId` (feuille) et `categoryPath` (`[{ id, name }, …]` de la racine vers la feuille).

| Paramètre | Valeurs |
|-----------|---------|
| `page`, `limit` | pagination classique (`limit` max 500, défaut 50) |
| `after` | curseur stable renvoyé par `nextCursor` : `<updatedAt ISO>,<id>` (ou `<id>` pour `sortBy=id`) ; ignore `page` |
| `sortBy`, `sortOrder` | `id`, `createdAt`, `updatedAt`, `title`, `priority`, `status`, `assignedTo`, `requester` ; `asc`/`desc`. Tri secondaire toujours par `id` |
| `updatedFrom`, `updatedTo` | borne(s) ISO 8601 sur `updatedAt` (précision seconde ou milliseconde) pour ne relire que les tickets modifiés |
| `dateFrom`, `dateTo`, `dateField` | bornes ISO ; `dateField=updatedAt` cible `updatedAt`, sinon `createdAt` |
| `includeDeleted`, `onlyDeleted` | `true` inclut la corbeille (`deletedAt` renseigné) ; `onlyDeleted=true` ne renvoie que les tickets supprimés |
| `status` | code exact (`NEW`, `OPEN`, `PLANNED`, `PENDING` = « En attente », `WAITING_FOR_USER`, `SOLVED`, `CLOSED`) ou groupe (`OPEN_GROUP`, `PENDING_GROUP`, `CLOSED_GROUP`, `SOLVED_GROUP`, `NOT_CLOSED`) |
| `columns` / `fields` | champs calculés optionnels : `description` (texte complet compacté de `content`), `description_courte`/`shortDescription` (140 car. max), `dernier_mail`/`lastMail`, `deuxieme_mail`, `troisieme_mail`, `quatrieme_mail`, `recentMessages` ; `all` ou `*` pour tout |
| `priority`, `teamId`, `assignedToId`, `category`, `locationId`, `source`, `origin` | filtres |
| `search` (ou `q`, `title`) + `field` | recherche plein texte, éventuellement ciblée sur un champ |
| `slaBreached`, `due`, `closeSuggested`, `approvalStatus`, `aiProcessed`, `mine` | filtres avancés |

Avec `columns=shortDescription,lastMail` (ou `fields=…`), chaque ticket porte en plus
`shortDescription`, `lastMail` (dernier message formaté comme dans l'export) et
`recentMessages` (les 4 derniers messages du fil, corps complets). `content` reste le
HTML brut ; `description` est sa version texte ; la liste compare donc `content !== description`
quand le HTML contient des balises ou des espaces multiples.

**Synchronisation incrémentale stable** (aucun doublon si un ticket est modifié entre deux
pages : le curseur `after` reprend strictement après le dernier `updatedAt,id` reçu) :

```bash
curl -H "X-API-Key: iah_votre_cle" \
  "https://erp.exemple.ci/api/tickets?sortBy=updatedAt&sortOrder=asc&updatedFrom=2026-12-23T10:00:00Z&includeDeleted=true&limit=500&columns=shortDescription,lastMail"
```

```js
const res = await fetch('https://erp.exemple.ci/api/tickets?status=OPEN_GROUP&limit=100', {
  headers: { 'X-API-Key': process.env.ERP_API_KEY },
});
const { items, total, pages, stats, statuses, nextCursor } = await res.json();
```

`updatedAt` est mis à jour par toutes les mutations visibles : changement de champ/statut,
suivi ajouté/modifié/supprimé (même privé), email entrant ou sortant, pièce jointe
ajoutée/retirée, fusion, mise à la corbeille ou restauration. Un ticket passé à la corbeille
ou restauré est donc visible via `updatedFrom` avec `includeDeleted=true` (son `deletedAt`
indique l'état courant).

### `GET /api/tickets/export`

Mêmes filtres et colonnes que l'export du navigateur (y compris `updatedFrom`, `updatedTo`,
`includeDeleted` et `dateField`).

| Paramètre | Valeurs |
|-----------|---------|
| `format` | `json` (défaut), `csv` ou `xlsx` |
| `columns` | colonnes supplémentaires : `description`, `description_courte`, `suivis`, `dernier_mail`, `deuxieme_mail`, `troisieme_mail`, `quatrieme_mail` |
| `status`, `priority`, `teamId`, `assignedToId`, `category`, `search` | filtres de la liste des tickets |
| `dateFrom`, `dateTo`, `updatedFrom`, `updatedTo`, `dateField` | bornes ISO (`dateField=updatedAt` pour cibler la dernière modification) |
| `includeDeleted`, `onlyDeleted` | inclure / isoler la corbeille |
| `slaBreached`, `due`, `approvalStatus` | filtres avancés |

Les colonnes standard (numéro, titre, objet du mail d'origine, statut, priorité, dates, SLA…) sont **toujours**
exportées ; `columns` s'y ajoute à la fin.

La colonne `suivis` (« Tous les suivis ») reprend **tous les échanges** du ticket —
commentaires (suivis) et emails entrants/sortants — dans l'ordre chronologique, une
ligne par échange : date, type, auteur/sens, objet éventuel et texte complet. Les
images intégrées sont remplacées par le marqueur `[image]` (aucune URL ni balise HTML).
Les notes internes privées ne sont incluses que pour les rôles équipe (jamais pour un
demandeur). En JSON, le champ correspondant est `suivis`.

```bash
curl -H "X-API-Key: iah_votre_cle" \
  "https://erp.exemple.ci/api/tickets/export?format=xlsx&columns=description_courte,dernier_mail,suivis" \
  -o tickets.xlsx
```

```js
// Application externe (navigateur ou serveur)
const res = await fetch('https://erp.exemple.ci/api/tickets/export?format=csv', {
  headers: { 'X-API-Key': process.env.ERP_API_KEY },
});
const csv = await res.text();
```

## 3. Limites et sécurité

- **HTTPS obligatoire en production** : le serveur écoute en TLS sur son port
  (`TLS_CERT_PATH`/`TLS_KEY_PATH`). Utilisez `https://` (avec `-k` ou, mieux, en
  installant l'autorité interne sur le poste client). Une requête `http://` est
  fermée par le serveur **sans aucune réponse** — côté client cela ressemble à
  « l'API ne retourne rien ». Vérifiez aussi que le certificat est accepté par
  votre client (navigateur, Postman, n8n…).

- **Périmètre** : une clé d'API n'accède qu'à `GET /api/tickets` et `GET /api/tickets/export`
  (et seulement aux routes couvertes par ses droits). Toute autre route des tickets répond
  `403`, et les routes d'écriture ne sont jamais ouvertes.
- **Droits** : une clé sans `tickets.read` reçoit `403` sur la liste ; une clé sans
  `tickets.export` reçoit `403` sur l'export. Les clés créées avant l'ajout du scope
  `tickets.read` doivent être recréées pour lire la liste.
- **Quota** : même plafond que les utilisateurs authentifiés (`RATE_LIMIT_MAX`,
  10 000 requêtes / 15 min par défaut), compté **par clé** et non par IP.
- **Journalisation** : l'en-tête `X-API-Key` est masqué (`[FILTERED]`) dans les journaux
  HTTP ; seul le préfixe (`iah_xxxxxxxx`) est stocké pour identifier la clé.
- **Traçabilité** : `lastUsedAt` / `lastUsedIp` sont mis à jour (au plus une fois par
  minute) et visibles dans Paramètres > API & exports. Création, révocation et
  suppression sont écrites dans le journal d'audit (`API_KEY_CREATED`,
  `API_KEY_REVOKED`, `API_KEY_DELETED`).
- **CORS** : l'API applique la liste `CORS_ORIGIN` du serveur. Pour un appel depuis un
  navigateur sur un autre domaine, ajoutez cette origine à `CORS_ORIGIN` ; un appel
  serveur à serveur n'est pas concerné.

## 4. Ajouter un nouvel endpoint API

1. Déclarer le droit dans `erp-backend/src/config/apiScopes.js` (droits existants :
   `tickets.read`, `tickets.export`).
2. Brancher `authenticateApiKey` (ou laisser le routeur des tickets le faire) puis
   `requireApiScope('mon.scope')` sur la route.
3. Ajouter le chemin dans `API_KEY_ALLOWED_PATHS` (`erp-backend/src/routes/ticket.routes.js`)
   s'il s'agit d'une route du routeur des tickets — l'accès des clés y est volontairement
   limité par liste blanche.
