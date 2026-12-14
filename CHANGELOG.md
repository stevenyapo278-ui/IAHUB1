# Journal des modifications

<!-- Fichier généré par `npm run release:sync` depuis erp-backend/src/data/releases.json.
     Ne pas éditer à la main : modifier le JSON puis relancer la commande. -->

## 1.3.0 — 2026-12-14

**Journal des nouveautés repensé**

Une chronologie pleine largeur, des filtres par type et un sommaire pour parcourir les évolutions de la plateforme.

### Améliorations

- Page « Nouveautés » entièrement repensée : chronologie pleine largeur, dates alignées à gauche, filtres par type (nouveautés, améliorations, corrections, sécurité) et sommaire des versions.
- Navigation plus claire dans l'historique : la version en cours de lecture est mise en évidence et les versions non encore consultées sont signalées.

## 1.2.0 — 2026-12-13

**Demandes, validations et fiabilité**

Un espace dédié aux demandes et à leur validation hiérarchique, un menu simplifié et une application qui se rétablit seule après un déploiement.

### Nouveautés

- Nouvelle fenêtre « Quoi de neuf ? » à la connexion : les évolutions de la plateforme sont présentées une seule fois, avec un historique complet accessible depuis votre profil.
- Nouvel espace « Validations » : les supérieurs retrouvent toutes les demandes en attente de leur décision, sans rechercher l'e-mail de notification.
- Formulaires de demande : validation hiérarchique systématique, supérieur choisi parmi les comptes de la plateforme, décision réservée au destinataire connecté.
- « Personnes en copie » sélectionnées dans la liste des comptes : elles reçoivent l'information sans pouvoir décider.
- Les demandes créées par formulaire suivent la nomenclature « LIEU : ACTION » et sont rattachées au service du demandeur.

### Améliorations

- Menu latéral unifié « Demandes » : un seul point d'entrée vers les formulaires et les suivis.
- Page de décision de validation entièrement redessinée, avec le contenu du formulaire présenté en sections lisibles.
- Recherche documentaire plus pertinente : fusion des résultats vectoriels et plein texte.

### Corrections

- Après un déploiement, l'application se recharge automatiquement au lieu d'afficher une erreur de fichier introuvable.
- Les options des champs de formulaire acceptent de nouveau les espaces et les retours à la ligne.

## 1.1.0 — 2026-12-01

**Sécurité et exploitation**

Renforcement des sessions, protection des secrets stockés et outils de mesure de la recherche.

### Nouveautés

- Évaluation de la qualité de la recherche documentaire (hit@k, rappel, MRR, nDCG) avec comparaison à une référence.

### Sécurité

- Sessions renforcées : rotation du jeton de rafraîchissement, plafond de sessions simultanées et expiration automatique après inactivité.
- Chiffrement au repos des secrets techniques (clés API, identifiants des comptes de messagerie).

## 1.0.0 — 2026-11-15

**Mise en service de l'IA Hub**

Première version exploitable de la plateforme.

### Nouveautés

- Gestion des tickets, synchronisation GLPI, boîte de messagerie unifiée et assistance IA.
- Rôles et permissions fines, journal d'audit et tableaux de bord.
