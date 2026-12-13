# Évaluation du retrieval RAG

Mesurer avant de régler. Le RAG a trois étages qui peuvent chacun régresser
silencieusement — **chunking → retrieval → génération** — et un changement d'embedding,
de fusion ou de seuil ne se voit pas dans la réponse du chatbot. Ce harnais couvre
l'étage **retrieval** : « les bons fragments remontent-ils dans le top-k ? ».

## Démarrage rapide

```bash
cd erp-backend

# 1. Générer un brouillon de jeu depuis la base (documents READY + mails indexés)
npm run eval:rag -- --seed --seed-limit 30

# 2. Relire le brouillon et REFORMULER chaque requête en vraie question utilisateur
#    → scripts/fixtures/rag.eval.draft.json devient scripts/fixtures/rag.eval.json

# 3. Mesurer
npm run eval:rag -- --file scripts/fixtures/rag.eval.json --verbose

# 4. Figer une référence, puis la comparer à chaque changement de retrieval
npm run eval:rag -- --file scripts/fixtures/rag.eval.json --out scripts/fixtures/rag.eval.baseline.json
npm run eval:rag -- --file scripts/fixtures/rag.eval.json --baseline scripts/fixtures/rag.eval.baseline.json
```

Sans argument, le script utilise `scripts/fixtures/rag.eval.json`, et se rabat sur
`rag.eval.example.json` s'il n'existe pas (avec un avertissement).

Le brouillon généré est **circulaire** (les requêtes reprennent le texte indexé) : il
valide la plomberie, pas la qualité. La valeur du jeu vient de la réécriture manuelle.

## Format d'un cas

```json
{
  "id": "kb-creation-compte",
  "corpus": "knowledge",
  "query": "Comment créer un compte pour un nouvel arrivant ?",
  "expected": {
    "documentIds": [1],
    "mustMatch": ["compte"]
  }
}
```

`corpus` vaut `knowledge` (base de connaissances) ou `email` (mails, messages de ticket,
pièces jointes). `expected` accepte, par ordre de priorité :

| Critère | Type | Sert au recall |
|---|---|---|
| `chunkIds` | énumérable | oui — chaque fragment manqué fait baisser le recall |
| `documentIds` | énumérable | oui |
| `sources` (`{sourceType, sourceId}`) | énumérable | oui |
| `ticketIds` | cible unique | non (hit/miss : tout fragment du ticket compte) |
| `mustMatch` (toutes les chaînes présentes) | cible unique | non |

Un cas **sans** critère est compté « non vérifié » et n'entre dans aucune moyenne :
un jeu mal rempli ne doit jamais produire un 100 % trompeur.

Les identifiants sont propres à la base où le jeu a été construit. Pour un jeu
portable entre environnements, n'utilisez que `mustMatch`.

## Métriques

| Métrique | Question à laquelle elle répond |
|---|---|
| `hit@k` | au moins un bon fragment dans le top-k ? |
| `recall@k` | quelle proportion des cibles attendues est remontée ? |
| `MRR` | à quel rang remonte le PREMIER bon fragment ? |
| `nDCG@k` | les bons fragments sont-ils en tête, pas juste présents ? |

La nDCG crédite chaque cible une seule fois : cinq mails contenant le mot cherché ne
valent pas cinq fois la même cible.

## Codes de sortie (utilisables en CI)

| Code | Signification |
|---|---|
| `0` | tout est vert |
| `1` | régression vs baseline, cas qui ne passent plus, ou erreurs de retrieval |
| `2` | usage invalide, jeu introuvable, ou aucune évaluation possible (base/provider) |

## Options

```
--file <chemin>      Jeu d'évaluation (défaut : scripts/fixtures/rag.eval.json)
--corpus <cible>     knowledge | email | both
--k <n>              Taille du top-k évalué (défaut : "k" du fichier, sinon 5)
--limit <n>          Ne jouer que les n premiers cas
--verbose            Affiche les 3 premiers fragments de chaque cas en échec
--json               Sortie JSON (CI)
--out <chemin>       Enregistre le run comme référence
--baseline <chemin>  Compare à une référence (code 1 si régression)
--tolerance <n>      Tolérance absolue avant de crier à la régression (défaut : 0.02)
--seed               Génère un brouillon de jeu depuis la base
--seed-limit <n>     Nombre de documents/tickets proposés par corpus (défaut : 20)
--seed-out <chemin>  Fichier de sortie du brouillon
```

## En CI

Chaque question coûte un appel d'embedding et nécessite une base peuplée : le harnais
n'est pas un test unitaire. Deux usages raisonnables :

- job nocturne sur une base de recette, `--limit 30`, avec `--baseline` en sortie ;
- comparaison A/B ponctuelle avant/après un changement de chunking, de modèle
  d'embedding ou de fusion (c'est là que le harnais paie).

Les métriques pures (`src/utils/retrievalEval.js`) sont, elles, couvertes par Jest
(`retrievalEval.test.js`) : aucune dépendance à la base ni au réseau.
