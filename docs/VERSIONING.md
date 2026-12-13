# Versionnement et journal des nouveautés

Chaque déploiement est identifié par une **version** et accompagné d'une note visible
par les utilisateurs. Le système couvre toute la chaîne : source de vérité, validation
en CI, API, stockage par utilisateur et fenêtre « Quoi de neuf ? ».

## Source de vérité

`erp-backend/src/data/releases.json`

```json
{
  "currentVersion": "1.2.0",
  "releases": [
    {
      "version": "1.2.0",
      "date": "2026-12-13",
      "title": "Titre court de la version",
      "summary": "Une phrase de contexte (facultative).",
      "highlights": [
        { "type": "feat", "text": "Nouveauté visible par l'utilisateur." },
        { "type": "fix", "text": "Correction." }
      ]
    }
  ]
}
```

- `releases` est trié **du plus récent au plus ancien**.
- `currentVersion` doit être égal à `releases[0].version`.
- Types autorisés : `feat` (nouveauté), `improve` (amélioration), `fix` (correction),
  `security` (sécurité).
- `CHANGELOG.md` (racine) est **généré** depuis ce fichier.

## Règle obligatoire

Toute modification livrable (fonctionnalité, correction, changement de comportement)
doit, **dans le même commit** :

1. ajouter/compléter une entrée dans `releases.json` ;
2. incrémenter la version selon SemVer :
   - `PATCH` — correction ou ajustement sans nouveau comportement ;
   - `MINOR` — nouvelle fonctionnalité rétrocompatible ;
   - `MAJOR` — rupture (migration de données, changement d'API incompatible) ;
3. exécuter `npm run release:sync` (aligne les trois `package.json` et régénère
   `CHANGELOG.md`) ;
4. lancer les tests du journal (`npm test -- releases versionCompare`) si le format change.

Le commit doit mentionner la version, par exemple :
`feat(validations): espace de validation supérieure (v1.3.0)`.

## Commandes

| Commande | Effet |
|---|---|
| `npm run release:new -- 1.3.0 "Titre"` | Ajoute une release vide datée d'aujourd'hui (à compléter) |
| `npm run release:sync` | Aligne les `package.json` + régénère `CHANGELOG.md` |
| `npm run release:check` | Vérifie la cohérence (exécuté en CI) |
| `npm run release:show` | Affiche la version courante et l'historique des versions |

## Fonctionnement de la fenêtre « Quoi de neuf ? »

1. À chaque connexion, le front appelle `GET /api/releases/current`.
2. Le serveur renvoie la version courante, `lastSeenVersion` et les releases
   postérieures à celle-ci.
   - `lastSeenVersion = null` (première connexion / compte jamais informé) → seule la
     **dernière** version est présentée, pas tout l'historique.
3. Si `hasUnseen` est vrai, la fenêtre s'affiche une fois.
4. La fermeture (`J'ai compris`) appelle `POST /api/releases/seen` : la version est
   enregistrée dans `User.lastSeenVersion` / `lastSeenVersionAt`.
5. L'utilisateur qui a déjà vu cette version **n'est plus interrompu**, même après
   reconnexion ou depuis un autre appareil.
6. Un garde `localStorage` (`whatsnew:seen:<userId>`) évite un double affichage si
   l'acquittement serveur échoue (réseau indisponible).

La fenêtre est ignorée tant que `mustChangePassword` est vrai (l'écran de changement de
mot de passe est prioritaire). Le badge de version de la sidebar et le lien « Nouveautés »
du menu utilisateur ouvrent la page `/nouveautes` (historique complet, accessible à tous
les rôles).

## Remise à zéro

Pour réinformer un utilisateur (support) :

```sql
UPDATE "User" SET "lastSeenVersion" = NULL, "lastSeenVersionAt" = NULL WHERE email = '...';
```

Pour réinformer tout le monde, publier une nouvelle version : le mécanisme est piloté par
la version, pas par une date.

## Fichiers concernés

| Fichier | Rôle |
|---|---|
| `erp-backend/src/data/releases.json` | Journal structuré (source de vérité) |
| `erp-backend/scripts/release.js` | CLI `new` / `sync` / `check` / `show` |
| `erp-backend/src/services/releases.js` | Lecture + validation + sélection des versions non vues |
| `erp-backend/src/routes/releases.routes.js` | `GET /`, `GET /current`, `POST /seen` |
| `erp-backend/prisma/migrations/20261213140000_user_last_seen_version` | `User.lastSeenVersion` |
| `erp-frontend/src/components/WhatsNewModal.jsx` | Fenêtre automatique |
| `erp-frontend/src/pages/WhatsNew.jsx` | Page `/nouveautes` |
| `CHANGELOG.md` | Historique généré (ne pas éditer) |
