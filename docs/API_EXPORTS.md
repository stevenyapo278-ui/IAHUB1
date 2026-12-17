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

Même réponse que la liste du navigateur : `items`, `total`, `page`, `pages` et `stats`
(compteurs par statut/priorité). Aucune écriture n'est possible avec une clé d'API.

| Paramètre | Valeurs |
|-----------|---------|
| `page`, `limit` | pagination (`limit` max 500, défaut 50) |
| `sortBy`, `sortOrder` | `id`, `createdAt`, `updatedAt`, `title`, `priority`, `status`, `assignedTo`, `requester` ; `asc`/`desc` |
| `status` | statut exact (`NEW`, `OPEN`, `PENDING`, `SOLVED`, `CLOSED`…) ou groupe (`OPEN_GROUP`, `PENDING_GROUP`, `CLOSED_GROUP`, `NOT_CLOSED`) |
| `priority`, `teamId`, `assignedToId`, `category`, `locationId`, `source` | filtres |
| `dateFrom`, `dateTo` | bornes de création (ISO) |
| `search` (ou `q`, `title`) + `field` | recherche plein texte, éventuellement ciblée sur un champ |
| `slaBreached`, `due`, `approvalStatus`, `aiProcessed` | filtres avancés |

```bash
curl -H "X-API-Key: iah_votre_cle" \
  "https://erp.exemple.ci/api/tickets?status=OPEN_GROUP&limit=100&page=1"
```

```js
const res = await fetch('https://erp.exemple.ci/api/tickets?status=OPEN_GROUP', {
  headers: { 'X-API-Key': process.env.ERP_API_KEY },
});
const { items, total, pages, stats } = await res.json();
```

### `GET /api/tickets/export`

Mêmes filtres et colonnes que l'export du navigateur.

| Paramètre | Valeurs |
|-----------|---------|
| `format` | `json` (défaut), `csv` ou `xlsx` |
| `columns` | colonnes supplémentaires : `description`, `description_courte`, `dernier_mail`, `deuxieme_mail`, `troisieme_mail`, `quatrieme_mail` |
| `status`, `priority`, `teamId`, `assignedToId`, `category`, `search` | filtres de la liste des tickets |
| `dateFrom`, `dateTo` | bornes de création (ISO) |
| `slaBreached`, `due`, `approvalStatus` | filtres avancés |

Les colonnes standard (numéro, titre, objet du mail d'origine, statut, priorité, dates, SLA…) sont **toujours**
exportées ; `columns` s'y ajoute à la fin.

```bash
curl -H "X-API-Key: iah_votre_cle" \
  "https://erp.exemple.ci/api/tickets/export?format=xlsx&columns=description_courte,dernier_mail" \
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
