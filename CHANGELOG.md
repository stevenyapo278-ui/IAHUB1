# Journal des modifications

<!-- Fichier généré par `npm run release:sync` depuis erp-backend/src/data/releases.json.
     Ne pas éditer à la main : modifier le JSON puis relancer la commande. -->

## 1.37.4 — 2026-12-30

**Colonne SLA résolution dans les extractions**

Les extractions de tickets indiquent désormais si le SLA de résolution est respecté, avec une colonne OUI/NON dans les fichiers Excel, CSV et l'export JSON.

### Nouveautés

- Nouvelle colonne « SLA résolution respecté » (OUI/NON) dans les extractions XLSX, CSV et JSON : OUI lorsque le ticket est résolu dans les délais ou encore dans les temps, NON lorsque l'échéance de résolution est dépassée.

## 1.37.3 — 2026-12-30

**Escalade des tickets rétablie pour les techniciens**

Les techniciens peuvent désormais escalader les tickets actifs de leur équipe vers une autre équipe, depuis la fiche ticket ou l'assistant IA.

### Corrections

- Escalade rétablie pour les techniciens : le bouton « Escalader » est de nouveau visible sur les tickets actifs de leur équipe et la permission tickets.escalate fait partie de leur groupe de droits par défaut.
- Les techniciens ne peuvent escalader que les tickets de leur propre équipe ; les tickets hors équipe restent en lecture seule, y compris via l'assistant IA.

## 1.37.2 — 2026-12-30

**Correctif du réglage global du décor de Nouvel An**

Le SUPERADMIN peut de nouveau activer ou désactiver le décor de Nouvel An pour tous les utilisateurs depuis Paramètres > Effets.

### Corrections

- Réglage global du décor de Nouvel An : correction de l'appel au journal d'audit qui faisait échouer la requête et laissait le bouton sans effet. Un message de confirmation ou d'erreur s'affiche désormais après chaque action.

## 1.37.1 — 2026-12-30

**Refonte visuelle premium du décor de Nouvel An**

Le décor de Nouvel An adopte une direction artistique « Midnight Gala » : feux d'artifice réalistes avec fusées et traînées soyeuses, palette champagne et or sur bleu nuit, poussière d'or et scène de connexion éditoriale.

### Améliorations

- Nouveaux feux d'artifice réalistes : fusées qui s'élèvent puis éclatent en cinq styles de bouquets (pivoine, chrysanthème, anneau, saule, palmier) avec traînées lumineuses, cœurs incandescents et ondes de choc discrètes.
- Direction artistique repensée : palette champagne, or et ivoire sur bleu nuit, poussière d'or flottante et fines feuilles d'or à la place des confettis multicolores.
- Page de connexion Nouvel An entièrement revue : skyline illuminée en deux plans, aurores douces, grand millésime en contour doré et typographie éditoriale.
- Accents d'interface affinés : liserés lumineux très fins sur les cartes, badge de compte à rebours épuré et logo décoré d'une étoile scintillante à la place de l'emoji.

## 1.37.0 — 2026-12-29

**Décor de Nouvel An et colonne SLA dans les extractions**

Le décor de Noël cède la place à un décor de Nouvel An (feux d'artifice, confettis, étoiles et compte à rebours), dont l'activation globale est réservée au super-administrateur. Les extractions de tickets indiquent désormais clairement si le SLA de réponse est dépassé.

### Nouveautés

- Extraction des tickets : nouvelle colonne « SLA réponse dépassé » avec les valeurs OUI ou NON dans les fichiers Excel et CSV, ainsi que dans l'export JSON.
- Décor de Nouvel An à la place du décor de Noël : feux d'artifice, pluie de confettis, étoiles scintillantes, ambiance nocturne, palette dorée et compte à rebours avant le 1er janvier.
- Activation ou désactivation globale du décor réservée au seul rôle SUPERADMIN : choix laissé à chaque utilisateur, activé pour tous ou désactivé pour tous. Les administrateurs et les autres rôles ne peuvent pas modifier ce réglage global.

### Améliorations

- La variante de page de connexion « Noël » est remplacée par une variante « Nouvel An » (ciel étoilé, feux d'artifice et vœux de bonne année).

## 1.36.1 — 2026-12-25

**Ouverture des tickets accélérée**

L’ouverture d’un ticket depuis la liste est plus rapide : le module de la fiche et ses données sont préchargés dès le clic, et la fiche s’affiche immédiatement quand les données sont déjà prêtes.

### Améliorations

- Le module de la fiche ticket est téléchargé en arrière-plan dès l’ouverture de la liste des tickets : le premier clic n’attend plus le chargement du code de la page.
- Un clic sur un ticket lance immédiatement le chargement de ses informations (détail, historique et problèmes liés) pendant le court délai du double-clic : la fiche s’affiche plus vite, sans attendre le réseau.
- Le survol des liens de ticket (numéro, titre, flèche) et des cartes Kanban prépare la page cible ; les requêtes déjà en cours sont partagées pour éviter tout doublon.

## 1.36.0 — 2026-12-25

**Navigation plus fluide et thème Liquid Glass allégé**

L’ERP gagne en réactivité au quotidien : les pages se préchargent, les retours sur les listes et fiches déjà consultées sont instantanés, les transitions sont plus légères et le thème Liquid Glass réserve ses effets de flou aux surfaces fixes.

### Nouveautés

- Pendant le chargement d’une page, un squelette discret s’affiche dans la zone de contenu : la barre latérale et l’en-tête restent visibles et utilisables.

### Améliorations

- Les pages sont préchargées dès le survol, le focus clavier ou le contact d’un lien de navigation, ainsi qu’en arrière-plan pour les pages les plus consultées : le premier clic s’ouvre sans attendre le téléchargement du code.
- Revenir sur la liste des tickets, une fiche ticket ou le tableau de bord réaffiche immédiatement le dernier état connu, puis le met à jour en arrière-plan sans écran de chargement.
- Les transitions de pages sont plus fluides : elles n’utilisent plus que le déplacement et l’opacité, sans flou plein écran, et restent un simple fondu si « Réduire les animations » est activé.
- Le thème Liquid Glass est allégé : le flou de fond est réservé à la barre latérale, à l’en-tête et aux modales ; les cartes et widgets gardent leur verre teinté et leurs reflets sans ralentir le défilement.
- Sur les appareils modestes, en mode économie de données ou avec la transparence réduite, les effets lourds sont automatiquement remplacés par des surfaces opaques ; les animations de fond se mettent en pause quand l’onglet est masqué.
- Les compteurs de la barre latérale regroupent les rafales d’événements temps réel en un seul rafraîchissement et ne sollicitent plus le serveur lorsque l’onglet est caché.

## 1.35.0 — 2026-12-25

**Transitions de pages fluides et thème Liquid Glass**

L’ERP gagne des transitions de pages fluides inspirées d’HyperOS et un nouveau thème « Liquid Glass » : surfaces en verre dépoli, lumière ambiante douce, palette bleu profond et champs arrondis, disponibles dans Personnaliser > Skins.

### Nouveautés

- Chaque changement de page anime la vue sortante en léger zoom/flou et fait entrer la nouvelle depuis la bonne direction (avant ou retour arrière), sans retarder le chargement des données.
- Nouveau thème « Liquid Glass » dans Personnaliser > Skins : sidebar, header, cartes, modales et tiroir mobile passent en verre dépoli avec reflets subtils et dégradés bleu profond.
- La lumière ambiante se déploie en arrière-plan du thème Liquid Glass (orbes bleu/cyan/violet en dérive lente) et les champs de formulaire deviennent plus arrondis avec un halo de focus doux.

### Améliorations

- Le thème fonctionne en mode sombre comme en mode clair, avec un repli lisible si le flou d’arrière-plan n’est pas pris en charge par le navigateur.
- Les animations sont réduites automatiquement si l’utilisateur a activé « Réduire les animations » dans son système.

## 1.34.0 — 2026-12-24

**Extraction des tickets : colonne « Tous les suivis »**

L’extraction des tickets (Excel, CSV, JSON et envois programmés) propose une nouvelle colonne qui reprend tous les échanges d’un ticket — commentaires et emails entrants/sortants — dans l’ordre chronologique. Les images intégrées y sont signalées par le marqueur [image].

### Nouveautés

- Dans le volet d’export et les envois programmés, cochez la nouvelle colonne « Tous les suivis (échanges) » pour obtenir l’historique complet du ticket dans une seule colonne.
- Commentaires et emails (reçus et envoyés) sont fusionnés chronologiquement, une ligne par échange avec la date, l’auteur ou le sens, l’objet et le texte complet.
- Les images intégrées aux suivis et aux emails sont remplacées par le marqueur [image], sans balise HTML ni URL.
- L’API d’export accepte la colonne `suivis` (`columns=suivis`) en JSON, CSV et XLSX.

### Améliorations

- Les notes internes privées ne sont incluses que pour les rôles équipe ; elles restent masquées pour les demandeurs.

## 1.33.0 — 2026-12-24

**Suivi des tickets : mode bulles de conversation**

Le suivi d’un ticket peut désormais s’afficher comme une conversation de messagerie : les échanges de l’équipe à droite, les emails des demandeurs à gauche et les événements système au centre. Chaque utilisateur bascule entre le fil chronologique et le mode bulles, et son choix est mémorisé.

### Nouveautés

- Un sélecteur « Fil / Bulles » dans la carte « Suivi & Échanges » permet de passer d’un historique chronologique à une présentation en bulles de conversation.
- Les commentaires et emails envoyés apparaissent à droite, les emails reçus à gauche, avec avatar, nom de l’expéditeur, sujet, aperçu et bouton « Voir le message » pour déplier le contenu complet.
- Les événements système (statuts, assignations, fusions, modifications) restent lisibles au centre de la conversation.

### Améliorations

- Les filtres Tout / Commentaires / Emails / Système et le filtre Origines des tickets fusionnés restent disponibles dans les deux affichages.
- Le choix Fil ou Bulles est mémorisé par utilisateur dans le navigateur et conservé à la prochaine visite.

## 1.32.0 — 2026-12-23

**API tickets : synchronisation incrémentale fiable et lecture enrichie**

La liste JSON des tickets permet désormais à une application externe de ne relire que les tickets modifiés depuis un instant précis, avec une pagination stable par curseur, l’historique de la corbeille et les champs lisibles (catégorie hiérarchisée, description courte, dernier mail). Les suivis, emails, pièces jointes et fusions mettent désormais toujours à jour la date de modification du ticket.

### Nouveautés

- La liste JSON accepte les filtres `updatedFrom`/`updatedTo` sur la date de modification (précision à la seconde) et `dateField=updatedAt`, pour ne récupérer que les tickets changés depuis la dernière synchronisation.
- La pagination devient stable avec un tri secondaire par identifiant et un curseur `after`/`nextCursor` : aucun ticket n’est sauté ni renvoyé en double lorsqu’un ticket est modifié en cours de parcours.
- La liste expose la catégorie racine et la sous-catégorie séparément, avec leurs identifiants stables et le chemin complet, ainsi que la nomenclature des statuts (dont « En attente » = `PENDING`) et les groupes de statuts.
- `columns=` ou `fields=` ajoute à la demande la description complète, la description courte et le dernier mail (avec les derniers messages du fil), lisibles directement sans passer par l’export CSV.

### Améliorations

- `includeDeleted=true` (ou `onlyDeleted=true`) permet de détecter les tickets passés à la corbeille ou restaurés, et `deletedAt` indique leur état.

### Corrections

- La date de modification d’un ticket avance désormais aussi après l’ajout, la modification ou la suppression d’un suivi, un email entrant ou sortant, une pièce jointe ou une fusion de tickets.

## 1.31.0 — 2026-12-22

**Tickets fusionnés : historique par ticket d'origine et suivi clair**

Un ticket fusionné se distingue désormais clairement : bandeau dédié, couleur et pastille d'origine sur chaque élément, filtre pour revoir l'historique de chaque ticket avant la fusion. Les commentaires, emails, pièces jointes et événements des tickets absorbés sont conservés, et les échanges comme les réponses email continuent dans le suivi du ticket cible.

### Nouveautés

- Un bandeau « Ticket fusionné » présente les tickets d'origine réunis dans le ticket : titre, description d'origine, volume d'éléments repris (commentaires, emails, pièces jointes, événements) et demandeurs ajoutés. Un clic sur un ticket source filtre l'historique sur celui-ci.
- Dans le suivi, chaque commentaire, email ou événement provenant d'un ticket fusionné est repérable par sa couleur d'origine et une pastille #numéro ; un filtre « Origines » permet de voir soit l'historique complet, soit le ticket initial, soit un ticket fusionné précis.
- Le point de fusion dans la chronologie récapitule le ticket absorbé (titre, description, compteurs, demandeurs ajoutés), et l'historique d'origine de chaque ticket (création, changements de statut, etc.) reste visible avec son repère de couleur.

### Améliorations

- Les échanges et emails continuent dans le suivi du ticket fusionné : les réponses aux anciens fils sont rattachées au ticket cible grâce aux messages conservés, et les nouveaux envois rejoignent le fil de conversation du ticket cible (ou celui de la source s'il n'en avait pas).

## 1.30.4 — 2026-12-22

**Fusion de tickets : les demandeurs des tickets sources sont conservés**

Lorsqu'un ticket est fusionné dans un autre, les demandeurs des tickets sources sont désormais reportés sur le ticket cible. Le demandeur principal de la cible reste inchangé et les doublons sont automatiquement écartés.

### Améliorations

- Le demandeur principal du ticket cible reste le demandeur principal après la fusion ; les autres demandeurs sont ajoutés à la suite, sans doublon lorsqu'une même personne figure sur plusieurs tickets.
- Les tickets historiques qui n'avaient que les champs demandeur principal/secondaire sont également pris en compte lors de la fusion.

### Corrections

- La fusion ne perd plus les demandeurs des tickets absorbés : chaque demandeur est ajouté à la liste des demandeurs du ticket cible et conserve donc l'accès au suivi de sa demande.

## 1.30.3 — 2026-12-22

**Validation hiérarchique et emails de ticket regroupés dans un même fil Outlook**

Tous les emails liés à un ticket — demande de validation hiérarchique, décision au demandeur, notification à l'équipe et alertes de suivi — partent désormais dans la même conversation Outlook, y compris pour les tickets créés par formulaire ou portail sans email entrant.

### Améliorations

- Pour les tickets créés manuellement, par formulaire ou via le portail (sans email entrant), le premier email envoyé sert d'ancre au fil de conversation et les envois suivants le réutilisent.
- Le regroupement fonctionne avec Outlook/Microsoft Graph (createReply) comme avec les comptes SMTP (en-têtes In-Reply-To et References), sans modifier les destinataires ni le contenu des emails.

### Corrections

- La demande de validation envoyée au supérieur, la notification de décision au demandeur et le récapitulatif destiné à l'équipe ne créent plus des conversations séparées : ils s'enchaînent en réponse dans le fil du ticket.
- Les autres notifications liées à un ticket (assignation, dépassement SLA, échéance, escalade, réouverture, mention dans un suivi, relance Hotline ou relance de brouillon) rejoignent elles aussi la conversation existante au lieu d'en ouvrir une nouvelle.

## 1.30.2 — 2026-12-21

**Tickets fermés : plus aucune réouverture automatique sur une réponse**

Une réponse reçue sur un ticket résolu ou fermé reste désormais dans l’état où la Hotline l’a laissé, en attente de sa décision dans le Centre de validation. Les deux traitements automatiques qui pouvaient modifier ce statut — la conversation IA de suivi et l’assignation automatique par règle inbox — respectent maintenant les tickets fermés.

### Améliorations

- Les tickets fermés restent visibles comme tels jusqu’à la décision manuelle de réouverture ou de création d’une nouvelle demande, sans changement de statut inattendu lors des réponses des demandeurs.

### Corrections

- Une réponse email sur un ticket résolu ou fermé ne le rebascule plus automatiquement en « Attente demandeur » ni ne déclenche de brouillon IA : la suggestion « Réponse sur ticket fermé » reste soumise à la décision de la Hotline dans le Centre de validation.
- Les règles inbox d’assignation automatique ne modifient plus les tickets résolus ou fermés et ne forcent plus le statut « Ouvert » que pour les tickets nouveaux ; les autres statuts actifs sont conservés.

## 1.30.1 — 2026-12-21

**Correctif : emails entrants issus d’un ticket fermé ou similaire**

Les emails entrants qui donnent lieu à une nouvelle demande à partir d’un ticket fermé ou d’un incident similaire sont de nouveau traités : les types d’événements manquants ont été ajoutés à la base, avec un contrôle automatique pour éviter toute nouvelle divergence entre le code et le schéma.

### Améliorations

- Les événements « Nouvelle demande issue d’un ticket fermé » et « Nouvelle demande liée à un incident similaire » sont désormais visibles dans l’historique des tickets et le journal d’activité.
- Un test de contrat vérifie automatiquement que chaque type d’événement écrit par l’application existe bien dans l’énumération Prisma, pour prévenir tout nouvel oubli.

### Corrections

- Corrige l’échec définitif du traitement des emails entrants « Besoin d’aide » lorsqu’une nouvelle demande est créée depuis un ticket fermé ou rattachée à un incident similaire (erreur « Invalid value for TicketEventType »).

## 1.30.0 — 2026-12-21

**Marie planifie, agit et rend des comptes**

L'assistant IA passe à la vitesse supérieure : il programme des rapports récurrents, modifie et escalade les tickets, répond aux demandeurs, clôture en masse après récapitulatif et crée des articles de connaissance. Un même registre d'outils alimente le chat et la voix, avec une gouvernance complète (activation par rôle, mode aperçu, quotas, expiration des confirmations) et un journal d'actions consultable.

### Nouveautés

- Programmez un rapport de tickets récurrent (chaque lundi à 8h, tous les jours…) directement depuis le chat ou la voix : les périodes relatives sont recalculées à chaque exécution et l'envoi reste soumis à confirmation.
- Marie agit sur les tickets : modifier priorité, catégorie, équipe, technicien ou lieu ; escalader ; ajouter du temps passé ; lier deux tickets ; répondre au demandeur par email ; clôturer en masse avec un récapitulatif détaillé avant validation.
- Créez un article de base de connaissances depuis une conversation ou un ticket résolu, et interrogez les tickets dont le SLA est à risque.
- La carte de confirmation s'enrichit : détail structuré de l'action, destinataires et copie, format XLSX ou CSV, compte à rebours d'expiration et libellés adaptés à chaque outil.
- Parité complète chat/vocal : les nouveaux outils sont disponibles à l'oral comme à l'écrit, avec une confirmation en deux temps et une carte visuelle enrichie.
- Nouvelles actions rapides dans le chat : « Rapport de la semaine », « Tickets en attente » et « SLA à risque » ; après l'envoi d'un rapport, Marie propose de le programmer chaque lundi.

### Améliorations

- Gouvernance IA dans Paramètres : activation des outils par rôle, mode aperçu seul (dry-run), quota journalier et débit par minute par utilisateur, durée de vie configurable des confirmations.
- Journal des actions de Marie : exécutions d'outils, refus et confirmations d'enchaînement sont consultables et filtrables (domaine IA du journal d'audit).

### Sécurité

- Les demandes en attente de confirmation n'expirent plus silencieusement : au-delà du délai configuré, l'action est oubliée et ne peut plus être déclenchée. Les quotas ne comptent que les actions réellement exécutées.

## 1.29.1 — 2026-12-20

**Rapports par email : adresses masquées par la sécurité (DLP)**

Les rapports de tickets demandés à Marie par email fonctionnent à nouveau : les adresses masquées par le filtre de sécurité (ex. s******@prosuma.ci) sont résolues côté serveur, et Marie ne transmet plus jamais une adresse masquée à l'envoi.

### Améliorations

- Si l'adresse masquée correspond à l'utilisateur connecté, son adresse réelle est utilisée automatiquement ; pour un tiers, le nom complet du contact est résolu dans l'annuaire côté serveur.

### Corrections

- Corrige l'échec d'envoi des rapports par email quand l'adresse du destinataire était masquée par la mesure de sécurité DLP (ex. s******@prosuma.ci).

### Sécurité

- Une adresse masquée ambiguë ou illisible n'est jamais utilisée pour l'envoi : l'assistant demande l'adresse complète ou le nom exact, et les instructions de l'assistant (texte et vocal) interdisent de recopier un masque.

## 1.29.0 — 2026-12-20

**Demandes : favoris et formulaires récemment utilisés**

La liste des formulaires de demande (accès et reporting) permet désormais de mettre un formulaire en favori et de retrouver les formulaires récemment utilisés. Deux filtres rapides « Favoris » et « Récents » complètent la recherche et le filtre par catégorie, en mode liste comme en mode cartes.

### Nouveautés

- Favoris : une étoile sur chaque formulaire (liste et cartes) permet de l'ajouter ou de le retirer des favoris. Le filtre « Favoris » n'affiche que les formulaires étoilés.
- Récents : les 10 derniers formulaires ouverts sont mémorisés. Le filtre « Récents » les affiche du plus récent au plus ancien.

### Améliorations

- Les favoris et l'historique récent sont conservés dans le navigateur, séparément pour les demandes d'accès et les demandes de reporting, et se combinent avec la recherche et les catégories.

## 1.28.0 — 2026-12-20

**Demandes d'accès : affichage en liste ou en cartes**

La page des demandes (Demandes d'accès et Demandes de reporting) propose désormais deux modes d'affichage pour choisir son formulaire : une liste compacte, sélectionnée par défaut, ou une grille de cartes. Le choix est mémorisé dans le navigateur.

### Nouveautés

- Nouveau sélecteur « Liste / Cartes » sur la page des demandes : la liste est le mode par défaut, avec une ligne par formulaire (icône, nom, catégorie, description et action Remplir).
- Le mode Cartes conserve la grille visuelle existante en 2 ou 3 colonnes ; le mode choisi est mémorisé localement pour chaque type de demande (accès ou reporting).

### Améliorations

- Les deux modes respectent la recherche, le filtre par catégorie et le compteur de formulaires affiché en en-tête.

## 1.27.0 — 2026-12-19

**Envois planifiés : périodes dynamiques (semaine, mois, X derniers jours)**

Les tâches planifiées d'extraction de tickets peuvent désormais utiliser une période dynamique, recalculée à chaque exécution (aujourd'hui, hier, 7/30/90 derniers jours, semaine en cours ou précédente, mois en cours ou précédent) au lieu de figer les dates de la vue. Une planification mensuelle avec « 7 derniers jours » envoie ainsi les 7 derniers jours au moment de chaque envoi.

### Nouveautés

- Nouveau sélecteur « Période des tickets » dans l'onglet Programmer un envoi : conserver les dates de la vue, retirer toute limite de date, ou choisir une période dynamique recalculée à chaque envoi.
- Périodes dynamiques disponibles : aujourd'hui, hier, 7, 30 ou 90 derniers jours, semaine en cours (lundi → dimanche), semaine précédente, mois en cours et mois précédent.

### Améliorations

- Les filtres enregistrés affichent la période choisie et un encart explique que les dates sont recalculées au moment de l'exécution, évitant d'envoyer les mêmes tickets à chaque échéance.

## 1.26.0 — 2026-12-19

**Volet d'export repensé : programmation des envois directement depuis la vue Tickets**

Le volet d'export de la vue Tickets a été entièrement redessiné : plus large, plus lisible et organisé en trois onglets (Exporter maintenant, Programmer un envoi, Tâches planifiées). La programmation des envois automatiques d'extractions de tickets se fait désormais directement depuis ce volet, avec les filtres, colonnes et le format de la vue courante.

### Nouveautés

- Volet d'export redessiné dans la vue Tickets : format choisi (Excel, CSV, JSON, PDF), filtres actifs affichés, colonnes supplémentaires cochables, pied de page récapitulatif et fenêtre agrandie pour travailler confortablement.
- Nouvel onglet « Programmer un envoi » dans le volet d'export : créez un envoi automatique par email (ponctuel ou récurrent) qui reprend automatiquement les filtres, la recherche, les colonnes et le format de la vue en cours.
- Onglet « Tâches planifiées » intégré au volet d'export : suivez les tâches, leur prochaine exécution, leur historique, et agissez (envoyer maintenant, mettre en pause, modifier, supprimer) sans quitter la vue Tickets.

### Améliorations

- Les envois planifiés reprennent l'ensemble des filtres de la vue Tickets (statut, priorité, catégorie, équipe, assigné, source, origine, approbation, traité IA, fermeture suggérée, SLA dépassé, « mes tickets », recherche, dates) et les colonnes supplémentaires (description, mails).
- Les envois planifiés sont accessibles aux profils autorisés à gérer les tickets en plus de ceux qui gèrent l'automatisation, et la rubrique correspondante a été retirée des Paramètres.

## 1.25.0 — 2026-12-19

**Tâches planifiées : envoi automatique d'extractions de tickets**

Une nouvelle rubrique « Tâches planifiées » permet de programmer l'envoi d'extractions de tickets par email, à une date précise ou de façon récurrente. Chaque tâche choisit ses destinataires, ses filtres, son format (Excel ou CSV), son fuseau horaire, et conserve l'historique de ses exécutions.

### Nouveautés

- Paramètres > Tâches planifiées : créez des envois automatiques d'extractions de tickets, ponctuels ou récurrents (toutes les X minutes, chaque jour, chaque semaine ou chaque mois), avec fuseau horaire et aperçu des prochaines exécutions.
- Chaque tâche définit ses destinataires et copies, son format (XLSX ou CSV), l'objet et le message de l'email (variables {count}, {date}, {filters}) ainsi que les filtres de tickets : période ou dates personnalisées, statut, priorité, catégorie, équipe et mot-clé.
- Bouton « Envoyer maintenant » pour tester immédiatement une tâche, interrupteur actif/inactif, et historique des 30 dernières exécutions avec statut, nombre de tickets et message d'erreur éventuel.

### Améliorations

- Les rapports de tickets par email acceptent désormais plusieurs destinataires, un objet personnalisé, un message d'introduction et une pièce jointe CSV en plus du format Excel.

## 1.24.0 — 2026-12-17

**SLA avancé : horaires personnalisables jour par jour**

Le moteur SLA avancé se configure désormais jour par jour : chaque journée ouvrée peut avoir ses propres heures d'ouverture, avec gestion des jours fériés sous forme de puces et calcul immédiat du volume hebdomadaire. L'interface de réglage a été entièrement redessinée.

### Nouveautés

- Horaires personnalisables pour chaque jour : activez ou désactivez un jour et définissez ses propres heures de début et de fin (par exemple lundi–jeudi 08:00–17:00 et vendredi 08:00–12:00).
- Jours fériés : ajout via un sélecteur de date et affichage sous forme de puces supprimables, avec libellé lisible en français.

### Améliorations

- Nouvelle interface du moteur SLA : en-tête avec statut actif/inactif, sélecteur de fuseau horaire, volume hebdomadaire calculé en direct, lignes de jours claires et cartes de seuils par priorité avec code couleur.

## 1.23.0 — 2026-12-17

**Moteur SLA avancé avec horaires ouvrés**

Le moteur SLA dispose d'un mode avancé : les délais de réponse et de résolution ne s'écoulent que pendant les heures ouvrées (lundi–vendredi, 08:00–17:00 par défaut). Fuseau horaire, jours ouvrés et jours fériés sont configurables, et un bouton applique immédiatement la configuration aux tickets existants.

### Nouveautés

- Paramètres > Avancé > Moteur SLA : nouvel interrupteur « Moteur SLA avancé (horaires ouvrés) ». Une fois activé, le temps de réponse et de résolution ne s'écoule que pendant les plages d'ouverture ; les soirs, week-ends et jours fériés sont ignorés.
- Configuration complète : fuseau horaire, heure de début et de fin, jours ouvrés (lundi à dimanche) et liste des jours fériés. Les valeurs par défaut sont lundi–vendredi, 08:00–17:00, fuseau Africa/Abidjan.
- Bouton « Recalculer les tickets existants » : applique la configuration SLA courante aux tickets en cours, remplace les échéances déjà calculées et nettoie les dépassements devenus obsolètes.

### Améliorations

- Le rapport d'analyse SLA par technicien utilise le même moteur de calcul (mode simple ou avancé), pour des échéances cohérentes avec les tickets.

## 1.22.0 — 2026-12-17

**Exports : colonne « Attribué le »**

Les exports de tickets disposent désormais d'une colonne « Attribué le » qui indique quand le ticket a été attribué à son technicien actuel, à partir de l'historique des assignations et du journal des réassignations.

### Nouveautés

- Export des tickets (XLSX, CSV et JSON) : nouvelle colonne « Attribué le » (CSV attribue_le), placée entre « Approuvé le » et « Résolu le ». Elle utilise l'assignation au technicien actuel, y compris l'auto-assignation IA, ou la date de création pour un ticket créé déjà assigné.

## 1.21.0 — 2026-12-17

**Exports : dates d'approbation et de résolution**

Les exports de tickets affichent désormais la date d'approbation à côté de la date de résolution, pour suivre le délai entre validation et traitement. La date d'approbation est aussi disponible comme colonne et comme filtre de période dans le tableau personnalisé du tableau de bord.

### Nouveautés

- Export des tickets (XLSX, CSV et JSON) : nouvelle colonne « Approuvé le », placée juste avant « Résolu le ». Les deux dates permettent de mesurer le délai entre l'approbation et la résolution.
- Tableau personnalisé du tableau de bord : ajout du champ « Approuvé le » (colonnes, regroupements, tri et période), en complément de « Résolu le » et « Clôturé le ».

## 1.20.0 — 2026-12-17

**Exports et stats : résolveur, escalades et rapports d'intervention**

Les exports de tickets indiquent maintenant qui a résolu chaque ticket, retracent les escalades (date, auteur, de quelle équipe/technicien vers quelle équipe/technicien, motif, historique) et signalent si un rapport d'intervention a été rédigé. Les statistiques attribuent la résolution au technicien qui l'a réellement effectuée.

### Nouveautés

- Export des tickets (XLSX, CSV et JSON) : nouvelle colonne « Résolu par » qui identifie l'auteur réel du passage en Résolu/Fermé, y compris lorsqu'un ticket a plusieurs techniciens affectés (repli sur le technicien unique pour les anciens tickets sans historique).
- Export des tickets : colonnes d'escalade « Escaladé », « Nombre d'escalades », « Dernière escalade le », « Escaladé par », « Escalade de », « Escalade vers », « Motif d'escalade » et « Historique des escalades » (plusieurs escalades détaillées avec dates, auteurs et trajets de qui à qui).
- Rapports d'intervention : les exports indiquent « Rapport d'intervention » (Oui/Non), l'auteur du rapport et sa date ; dans la vue ticket, un badge « RAPPORT » repère le suivi correspondant. Les rapports antérieurs sont détectés par leur format Constat/Cause/Action/Résultat.

### Améliorations

- Statistiques de performance des techniciens : le compteur « Résolus » est attribué à la personne qui a passé le ticket en Résolu/Fermé (d'après l'historique), et non plus à tous les techniciens co-affectés. Les anciens tickets sans historique conservent l'ancien calcul.
- Historique du ticket : une escalade affiche désormais le trajet complet avec les techniciens concernés (ex. « Support / Tech A → Réseau / Tech B ») et l'auteur de l'escalade est enregistré correctement.

## 1.19.0 — 2026-12-17

**Exports : tickets résolus puis rouverts ; droits fiabilisés**

L'export des tickets (XLSX, CSV et JSON) indique désormais quels tickets ont déjà été résolus puis rouverts, avec la date de réouverture et le nombre de réouvertures. La gestion des groupes de droits est réparée : les anciennes permissions obsolètes ne bloquent plus l'enregistrement et l'attribution de « Escalader un ticket » fonctionne.

### Nouveautés

- Export des tickets : nouvelles colonnes « Résolu puis rouvert » (Oui/Non), « Date de réouverture » et « Nombre de réouvertures », disponibles en XLSX, CSV et JSON, déduites de l'historique des changements de statut.

### Corrections

- Groupes de droits : les permissions obsolètes encore stockées (tickets.create, dashboard.view, glpi.manage…) sont ignorées et nettoyées automatiquement ; elles ne bloquent plus l'enregistrement, ce qui permet enfin d'accorder « Escalader un ticket » (tickets.escalate) et les autres droits.
- Droits des tickets : la suppression unitaire et la suppression en masse respectent réellement les permissions tickets.delete et tickets.bulkDelete (accordées par défaut aux groupes Administrateurs et Équipe Hotline), et l'écran de détail n'exige plus la permission inexistante tickets.edit.
- Statistiques d'apprentissage des compétences : la route n'exige plus la permission inexistante skills.view et reste protégée par settings.ai.

## 1.18.1 — 2026-12-17

**API & exports : exemples d'appel HTTPS complets**

L'onglet API & exports affiche maintenant des URL complètes prêtes à copier (https://…/api/tickets) et rappelle que le serveur répond en HTTPS : une requête en http:// est fermée sans réponse, ce qui donnait l'impression que l'API ne retournait rien.

### Améliorations

- Documentation et interface précisent que l'export accepte aussi format=json (en plus de csv et xlsx).

### Corrections

- Paramètres > API & exports : les exemples curl utilisent l'adresse complète du serveur (au lieu d'un chemin relatif /api/...) et signalent l'obligation d'appeler l'API en HTTPS ainsi que le réglage CORS pour un appel depuis un navigateur externe.

## 1.18.0 — 2026-12-17

**Validation : plusieurs adresses en copie**

Les échanges de validation hiérarchique (demande au supérieur et notification de décision) peuvent désormais mettre plusieurs adresses en copie, dans le même fil de conversation. Les adresses déjà configurées sont conservées automatiquement.

### Nouveautés

- Paramètres > Types de demande : ajoutez autant d'adresses que nécessaire (jusqu'à 20) en copie des demandes de validation et de leur décision — tapez une adresse puis Entrée, ou collez plusieurs adresses séparées par des virgules. Chaque adresse se retire d'un clic.

### Améliorations

- Toutes les adresses en copie restent dans la même conversation : l'e-mail au supérieur et la notification de décision partent dans le même fil, et les copies s'appliquent aux deux messages.

## 1.17.2 — 2026-12-17

**Copie des mails de validation : enregistrement pour les gestionnaires de demandes**

L'adresse de suivi en copie des demandes de validation (Paramètres > Types de demande) peut désormais être enregistrée par toute personne autorisée à gérer les types de demande, sans exiger en plus le droit d'automatisation.

### Corrections

- Paramètres > Types de demande : le champ « Copie des mails de validation » s'enregistre maintenant pour les gestionnaires de types de demande (ex. Hotline) qui n'avaient pas la permission Automatisation — le bouton répondait « Accès refusé ».

## 1.17.1 — 2026-12-16

**Cartes : un clic ouvre le bon lieu**

Sur la carte des lieux et les cartes d'itinéraire, un clic ouvre désormais toujours le marqueur visé. Une liste des lieux sous la carte permet de zoomer sur un lieu précis, même quand plusieurs lieux sont proches.

### Nouveautés

- Liste des lieux géolocalisés sous la carte : un clic sur un nom zoome sur son point et ouvre sa fiche (tickets à planifier).

### Corrections

- Carte des lieux : un clic sur un marqueur ouvre sa propre bulle. Avant, deux lieux proches (ex. Abidjan) pouvaient se recouvrir et le clic ouvrait le lieu voisin.
- Le nom d'un lieu n'apparaît qu'au survol ou quand il est sélectionné : fini les étiquettes mélangées quand plusieurs lieux sont au même endroit. Seule la pastille du marqueur est cliquable.

## 1.17.0 — 2026-12-16

**Validation hiérarchique : adresse en copie et suivi dans un seul fil**

Paramètres > Types de demande : vous pouvez définir une adresse e-mail mise en copie des échanges de validation. La décision du supérieur part dans le même fil de conversation, avec les mêmes personnes en copie.

### Nouveautés

- Nouveau réglage « Copie des mails de validation » : une adresse de suivi reçoit en copie le mail envoyé au supérieur et la notification de décision.

### Améliorations

- La notification de décision part en réponse dans le fil du premier mail : demande et validation restent dans la même conversation, avec les mêmes copies.

### Corrections

- L'adresse de suivi est enregistrée sur chaque demande : un changement de réglage ne modifie pas les demandes déjà en attente.

## 1.16.0 — 2026-12-16

**Demandes : choix des formulaires repensé avec recherche**

L'écran de choix des formulaires de demande d'accès et de reporting est modernisé : en-tête clair, barre de recherche instantanée, filtre par catégorie et grille de cartes lisibles.

### Nouveautés

- Filtres par catégorie en un clic et compteur de résultats (« 3 sur 12 »).

### Améliorations

- Demande d'accès et demande de reporting : barre de recherche pour trouver un formulaire par nom, description ou catégorie, avec bouton pour effacer.
- Grille de cartes modernisée : icône colorée, description, catégorie, bouton « Remplir » et message clair quand aucun formulaire ne correspond.

## 1.15.0 — 2026-12-16

**Barre latérale ouverte par défaut et menus regroupés**

La barre latérale s'ouvre par défaut pour tous les utilisateurs (repli possible à tout moment) et les menus sont rangés en sous-groupes repliables : Pilotage, Support, Assistance, Ressources, Terrain, Performance, IA et Système.

### Nouveautés

- Menus regroupés en sous-groupes repliables : Plateforme (Pilotage, Support, Assistance), Organisation (Ressources, Terrain, Performance) et Administration (IA, Système). Le sous-groupe de la page active s'ouvre automatiquement.

### Améliorations

- Barre latérale ouverte par défaut pour tous les utilisateurs : les libellés des menus sont visibles dès l'ouverture. Le bouton du logo permet toujours de la replier ; le choix est mémorisé.

## 1.14.0 — 2026-12-16

**Lieux : aide à la localisation par IA et recherche web**

Un bouton « Localiser avec IA » dans la vue Lieux analyse les lieux sans coordonnées GPS en combinant l'IA, la recherche web et OpenStreetMap. Rien n'est enregistré sans validation : les propositions sûres sont présélectionnées, les incertaines restent à vérifier par un administrateur.

### Nouveautés

- Vue Lieux : bouton « Localiser avec IA » pour les administrateurs. Il analyse chaque lieu actif sans coordonnées GPS et propose une position avec adresse, score de confiance, explication et lien vers la source.
- Couplage IA + recherche web + géocodage OpenStreetMap : l'IA compare le nom et l'adresse du lieu avec les résultats web (si une clé Tavily ou Serper est configurée) et les candidats OpenStreetMap pour choisir les coordonnées.
- Validation par un administrateur : les propositions sûres sont présélectionnées et appliquées en un clic après contrôle ; les lieux incertains sont marqués « À vérifier » et laissés à un administrateur (case à cocher ou modification manuelle).

## 1.13.0 — 2026-12-16

**Analyses SLA : espace dédié et historique**

L'analyse SLA par IA quitte la vue Performance des membres pour un espace dédié, avec un historique de toutes les analyses lancées : chaque analyse est conservée avec sa période, ses métriques, la lecture IA et la chronologie des tickets, et reste consultable et exportable même si les tickets évoluent ensuite.

### Nouveautés

- Nouvelle page « Analyses SLA » (menu latéral) : sélection de l'équipe et de la période, lancement de l'analyse IA, puis consultation d'une analyse de l'historique — la vue Performance des membres reste ainsi allégée.
- Historique des analyses : chaque lancement est archivé (équipe, période, auteur, nombre de tickets, score et niveau IA). Un clic rouvre l'analyse complète : synthèse IA, métriques, évaluation des membres et chronologie des tickets.
- Chaque analyse est une photo figée : elle reste lisible à l'identique même si les tickets changent d'équipe, sont résolus ou supprimés par la suite — utile pour comparer les périodes et justifier les décisions.

### Améliorations

- Les analyses sont filtrables par équipe et supprimables par leur auteur ou par un administrateur, avec un contrôle des droits : un technicien ne voit que ses propres analyses.
- Exports conservés depuis chaque analyse de l'historique : fichier Excel (Synthèse IA, Métriques, Tickets) ou CSV des tickets concernés.

## 1.12.0 — 2026-12-16

**Sorties : carte plus lisible et carte des lieux par tickets**

Les marqueurs de la carte affichent le nom du magasin et la priorité, la feuille de route est reliée à la carte au survol, le trajet est fléché, et un nouvel onglet « Carte des lieux » montre chaque lieu géolocalisé avec son nombre de tickets ouverts.

### Nouveautés

- Carte des sorties : chaque arrêt affiche le nom du magasin à côté de son numéro, coloré par priorité (rouge P1, orange P2, bleu P3, gris P4) ou par état (vert fait, barré ignoré).
- Survol croisé : passer la souris sur un arrêt de la feuille de route le met en évidence et centre la carte sur son point, et inversement.
- Info-bulle enrichie : nom du magasin, adresse, numéro de ticket, priorité, demandeur, heure d'arrivée estimée et état de l'arrêt.
- Flèches de sens le long du trajet réel pour voir le sens de la tournée.
- Nouvel onglet « Carte des lieux » dans Sorties : chaque lieu géolocalisé affiche le nombre de tickets ouverts à planifier (couleur selon le volume). Cliquez sur un lieu pour voir ses tickets et les envoyer dans le planificateur.

## 1.11.0 — 2026-12-16

**Analyse SLA réelle des équipes par IA**

La vue Performance des membres propose une analyse SLA réelle d'une équipe sur une période : date et heure de création, de validation, d'assignation, de prise en charge (premier suivi ou mail d'un technicien) et de résolution de chaque ticket, évaluation par l'IA et export complet.

### Nouveautés

- Nouveau bloc « Analyse SLA réelle par IA » : choisissez une équipe et une période, puis lancez l'analyse. Chaque ticket est daté à l'heure près : création, validation, assignation au technicien, prise en charge (premier suivi ou mail d'un membre du support) et résolution.
- L'IA produit une évaluation argumentée de l'équipe : score global, points forts, points faibles, alertes sur les tickets en difficulté et recommandations priorisées. Chaque membre reçoit une note et un commentaire factuel.
- Export de l'analyse : un fichier Excel avec trois onglets (Synthèse IA, Métriques, Tickets) ou un CSV du tableau des tickets concernés, filtrable et horodaté.

### Améliorations

- Les délais réels (validation, assignation, prise en charge, résolution) et le respect des SLA de prise en charge et de résolution sont mesurés par priorité et par technicien, avec moyennes, médianes et tickets jamais pris en charge.

## 1.10.0 — 2026-12-15

**Sorties : vrais itinéraires routiers, trafic et navigation**

La vue Sorties calcule désormais de vraies routes (distance, durée, tracé sur les rues) avec le trafic à l'heure de départ, affiche l'heure d'arrivée estimée par arrêt, propose l'ouverture dans Google Maps ou Waze et peut prioriser les tickets P1/P2.

### Nouveautés

- Le planificateur suit les vraies rues : la ligne sur la carte épouse les routes, la distance et la durée de conduite sont réelles au lieu d'une distance à vol d'oiseau. Sans réponse du service, l'estimation à vol d'oiseau reste utilisée en secours.
- Heure de départ et trafic : choisissez l'heure de départ de la tournée ; avec un fournisseur compatible (TomTom, clé à saisir dans Paramètres > Autres intégrations), la durée inclut le trafic prévu et le retard est affiché. Le fournisseur se règle dans « Itinéraires — Sorties ».
- Heure d'arrivée estimée à chaque arrêt (départ + trajets + temps sur place), recalculée quand un arrêt est marqué fait ou ignoré.
- Navigation chauffeur : depuis le détail d'une sortie, ouvrir les arrêts restants dans Google Maps (multi-arrêts) ou lancer le prochain arrêt dans Waze, et ré-optimiser la suite de la tournée en un clic.
- Option « Prioriser P1 / P2 » : les tickets de priorité haute sont visités en premier, puis P3 et P4.

## 1.9.3 — 2026-12-15

**SLA : seules les vraies réponses valident le délai**

Assigner un ticket ou écrire une note interne ne valide plus la première réponse. Seuls un suivi public ou un email d'un technicien, de la hotline ou d'un administrateur comptent.

### Corrections

- Assigner un ticket (y compris automatiquement) ne valide plus la première réponse : le délai de réponse SLA continue de courir tant que le demandeur n'a reçu aucun suivi public ni email du support.
- Un suivi privé (note interne visible seulement par l'équipe) ne valide plus la première réponse, envoyé depuis l'interface ou depuis l'assistant.

## 1.9.2 — 2026-12-15

**SLA : la première réponse est un suivi ou un mail du support**

Le délai de première réponse s'arrête dès qu'un technicien, la hotline ou un administrateur répond par un suivi ou par un email. Un ticket déjà répondu n'est plus signalé en dépassement SLA.

### Améliorations

- Les emails envoyés au demandeur depuis l'ERP (brouillons approuvés) et les emails reçus d'un technicien ou d'un administrateur dans le fil du ticket comptent désormais comme première réponse, au même titre qu'un suivi. Les messages des demandeurs ne comptent pas.

### Corrections

- Un ticket qui a reçu une première réponse (suivi ou email d'un technicien, de la hotline ou d'un administrateur) n'est plus marqué « Délai de réponse dépassé » et son badge SLA disparaît.

## 1.9.1 — 2026-12-15

**Cartes : correctif d'affichage des tuiles**

Les cartes Sorties et Lieux s'affichent à nouveau avec tous les fournisseurs de fond de carte, y compris OpenStreetMap.

### Améliorations

- Si un fournisseur de tuiles ne répond pas, la carte bascule automatiquement sur le fond CARTO pour rester lisible.

### Corrections

- Correction de l'erreur « Cannot read properties of undefined (reading 'length') » qui empêchait la carte de s'afficher lorsque le fournisseur choisi ne définit pas de sous-domaines (OpenStreetMap, MapTiler).
- Les tuiles OpenStreetMap ne sont plus bloquées (erreur 403 « Access blocked ») : l'application transmet désormais son origine aux serveurs de tuiles.

## 1.9.0 — 2026-12-15

**La centrale comme point de départ des sorties**

Vous choisissez un lieu comme « centrale » dans la page Lieux ; le planificateur de sorties l'utilise automatiquement comme point de départ.

### Nouveautés

- Page Lieux : une case « Centrale » dans la fiche d'un lieu (et un badge dans le tableau) permet de désigner le point de départ des tournées. Un seul lieu peut être la centrale à la fois.
- Vue Sorties : si la centrale est géolocalisée, elle est présélectionnée comme point de départ du trajet et apparaît sur la carte comme point « Départ » ; vous pouvez toujours choisir un autre départ ou repartir du premier arrêt.

## 1.8.0 — 2026-12-15

**Fond de carte au choix et plein écran**

Le fond des cartes (Sorties et Lieux) se choisit dans les paramètres, et chaque carte s'affiche en plein écran d'un clic.

### Nouveautés

- Paramètres > Autres intégrations : choisissez le fournisseur de tuiles des cartes (CARTO par défaut, OpenStreetMap, MapTiler ou votre propre serveur), saisissez une clé API si le fournisseur en demande une et testez le rendu avant d'enregistrer.
- Bouton « Plein écran » sur les cartes des Sorties et des Lieux : la carte occupe tout l'écran pour mieux lire l'itinéraire ; un second clic (ou Échap) revient à la vue normale.

### Améliorations

- Si le fournisseur choisi exige une clé absente, la carte bascule automatiquement sur CARTO pour rester utilisable.

## 1.7.0 — 2026-12-15

**Carte interactive pour les sorties**

La planification de sortie s'appuie désormais sur une vraie carte OpenStreetMap : trajet, arrêts numérotés et point de départ sont visualisés, et les coordonnées d'un lieu se placent directement au clic.

### Nouveautés

- Vue Sorties : l'itinéraire optimisé s'affiche sur une carte interactive (OpenStreetMap via CARTO) avec le tracé, les arrêts numérotés, le point de départ et une bulle d'information au clic sur chaque étape.
- La carte s'adapte automatiquement à la zone du trajet, propose le zoom et le déplacement, et bascule sur un fond sombre quand l'interface est en thème sombre.
- Fiche Lieu : un aperçu cartographique permet de positionner le lieu d'un simple clic ou en faisant glisser le repère ; latitude et longitude se remplissent automatiquement.

### Améliorations

- Un jeu de données de démonstration (lieux et tickets d'Abidjan) peut être injecté en local pour tester immédiatement la planification de tournée, puis supprimé proprement.

## 1.6.0 — 2026-12-15

**Sorties optimisées pour les chauffeurs**

Nouvelle vue « Sorties » : sélectionnez les tickets à visiter, la plateforme calcule l'itinéraire le plus court, puis enregistrez la tournée et suivez son avancement arrêt par arrêt.

### Nouveautés

- Vue « Sorties » : cochez les tickets ouverts, choisissez un point de départ et la plateforme ordonne automatiquement les visites pour minimiser la distance parcourue (optimisation par plus proche voisin + 2-opt, calcul local sans service externe).
- Chaque itinéraire affiche la distance totale, le temps de conduite, le temps passé sur chaque arrêt et l'heure d'arrivée estimée sur une carte schématique — utilisable même sans connexion à un service de cartographie.
- Lieu : les coordonnées GPS (latitude / longitude) sont désormais saisissables dans la vue Lieux, avec un indicateur « Localisé » et un compteur de lieux géolocalisés. Les lieux sans coordonnées sont signalés et renvoient directement vers la fiche à compléter.
- Les sorties enregistrées apparaissent dans un historique : chauffeur, date, distance, durée, avancement, démarrage, clôture ou annulation de la tournée, et validation de chaque arrêt (fait, ignoré ou à refaire).

### Améliorations

- Le trajet peut être ajusté manuellement (monter/descendre un arrêt) ou recalculé à tout moment ; un retour au point de départ, la vitesse moyenne et le temps par arrêt sont paramétrables.

## 1.5.0 — 2026-12-15

**Cases à cocher avec précision**

Nouveau type de champ « Case + texte » : quand le demandeur coche, il peut saisir une précision (identifiant, version, motif…) reprise dans le ticket.

### Nouveautés

- Nouveau type de champ « Case + texte » dans l'éditeur de formulaires : une case à cocher accompagnée d'un champ de saisie libre, à choisir champ par champ.
- Côté demandeur, le champ texte apparaît dès que la case est cochée (et disparaît si on la décoche) : il est directement prêt à la saisie, avec le « Texte d'aide » du champ comme exemple.

### Améliorations

- La réponse est enregistrée sous la forme « OUI — précision » et s'affiche telle quelle dans le contenu du ticket et le suivi de la demande, sans changer les cases à cocher simples existantes.
- L'aperçu de l'éditeur montre la case et son champ de précision, et le résumé du champ rappelle le format enregistré.

## 1.4.0 — 2026-12-15

**Types de demande : éditeur repensé**

Créer un type de demande devient simple et visuel : champs en cartes compactes, options en pastilles, aperçu en direct côté demandeur et réorganisation au glisser-déposer.

### Nouveautés

- L'éditeur de types de demande est entièrement repensé : chaque champ devient une carte compacte où le type se choisit dans une palette illustrée (texte, liste, date, acteur…) et où « obligatoire » se bascule d'un clic.
- Un aperçu « côté demandeur » accompagne la saisie : sections, champs, options et astérisques se mettent à jour en direct, avec un résumé du nombre de sections, de champs et de champs requis.

### Améliorations

- Les options des listes déroulantes et listes multiples s'ajoutent en pastilles (Entrée ou virgule) et se retirent d'un clic sur la croix.
- Sections et champs se réordonnent au glisser-déposer ou avec les flèches, se dupliquent et se replient ; renommer un champ met à jour automatiquement les conditions « obligatoire si… » et la validation supérieure qui le ciblent.
- Éditeur confortable sur mobile et tablette (barre d'actions collante, commandes accessibles au tactile), avec Ctrl+S pour enregistrer et une confirmation avant d'abandonner des modifications.

### Corrections

- Le choix du type de champ ne sort plus de l'écran : la palette s'ouvre vers le haut quand la place manque au-dessous et défile si besoin.

## 1.3.1 — 2026-12-14

**Listes déroulantes plus fiables**

Les menus de sélection des formulaires restent visibles, s'ouvrent du bon côté et défilent quand la liste est longue.

### Améliorations

- La ligne survolée ou sélectionnée est désormais réellement mise en évidence, la rendant plus facile à repérer dans une longue liste.

### Corrections

- Les listes déroulantes des formulaires ne dépassent plus du bas de l'écran : elles s'ouvrent vers le haut quand la place manque en dessous et gardent une marge avec les bords de la fenêtre.
- Les listes longues (fonctions, équipes, utilisateurs…) défilent maintenant dans le menu, avec le champ de recherche toujours visible et un défilement automatique pendant la navigation au clavier.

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
