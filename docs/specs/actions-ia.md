# Actions IA — cahier des charges

Statut : **validé** · 2026-12-01

## Objectif

Demander en langage naturel des modifications dans Firefly (« fais une règle pour Picard en Courses », « j'ai payé 12 € en liquide à la boulangerie hier », « mets les Uber de novembre en Transport ») sans quitter Discord, sans risque de modification non voulue.

## Principe : l'IA propose, l'humain valide, le bot exécute

1. L'IA ne dispose d'**aucun outil d'écriture** sur Firefly. Elle n'a que des outils de **proposition**.
2. Une proposition est **vérifiée par le bot** (budget, catégorie, compte existants ; montants positifs ; dates plausibles ; périmètre borné), puis enregistrée en base.
3. Le bot affiche une **carte de proposition** : ce qui sera fait, avec un aperçu chiffré, et deux boutons **✅ Appliquer** / **❌ Annuler**.
4. Au clic sur Appliquer, le **bot exécute** avec le code existant (`RuleCreator`, `storeWithdrawal`, `updateJournal`), jamais l'IA.
5. Le résultat (succès ou erreur) remplace la carte, puis est renvoyé à l'IA au tour suivant pour qu'elle en tienne compte.

Ce principe protège contre :
- **l'injection de consignes** : un libellé bancaire piégé peut au pire faire apparaître une proposition absurde, qu'on n'applique pas ;
- **les erreurs de compréhension** : montant, date ou portée d'une règle mal lus, visibles avant d'agir.

## Où

- **Dans les fils `/advice`** : l'IA dispose des outils de proposition en plus des outils de lecture. On peut enchaîner « où je dépense trop ? » → « fais une règle pour ça ».
- **`/expense` en texte libre** (`/depense`) : nouvelle option `text` (« 12 € boulangerie hier »). Avec `text`, Haiku extrait l'opération et le bot affiche une carte de proposition ; sans `text`, le fonctionnement actuel (montant, description, budget) est inchangé. Les options `amount` et `description` deviennent facultatives : l'une des deux formes est exigée (message clair sinon).

## Actions

| # | Action | Exemple | Aperçu avant validation | Exécution |
|---|---|---|---|---|
| A1 | **Créer une règle** | « Picard en Courses, catégorie Alimentation » | nom propre, mot-clé, budget, catégorie ; **nombre et exemples d'opérations concernées** sur 12 mois | `RuleCreator.create` (règle de renommage + règle de budget, application sur la période) |
| A2 | **Ajouter une opération** | « 12 € boulangerie hier en liquide » | montant, date, description, compte source, budget, catégorie | `storeWithdrawal` (retrait) |
| A3 | **Classer en lot** | « les Uber de novembre en Transport » | **liste des opérations** (date, montant, libellé), budget et catégorie actuels → nouveaux | `updateJournal` pour chacune |

| A4 | **Créer un budget** | « crée un budget Vacances à 150 €/mois » | nom (refusé s'il existe déjà, casse ignorée), limite mensuelle facultative | création du budget, puis limite du mois courant si fournie |
| A5 | **Régler la limite d'un budget** | « monte Restaurants à 200 € » | budget, limite actuelle → nouvelle, mois concerné (courant par défaut) | mise à jour de la limite du mois, ou création si absente |
| A6 | **Créer une catégorie** | « ajoute une catégorie Animaux » | nom (refusé s'il existe déjà) | création via le dépôt de catégories du bot (`/categories`), pour rester cohérent avec la synchro des règles |
| A7 | **Créer une tirelire** | « tirelire Voyage Japon, 3 000 € pour juin 2027 » | nom, objectif, date cible facultative, compte d'épargne (parmi les comptes réglés `savings-accounts`, le premier par défaut) | création de la tirelire Firefly |

Hors périmètre de cette version (pistes ultérieures) : montant d'abonnement, virements entre comptes, dépôts, versements dans une tirelire.

**Jamais** : suppression (opération, règle, budget, catégorie, tirelire, compte), modification de montant ou de date d'une opération existante, création de compte, renommage.

## Règles de sécurité

- **Bornes** :
  - A1 : mot-clé d'au moins 3 caractères ; refus si la règle toucherait plus de 200 opérations sur 12 mois (trop large) ;
  - A2 : montant entre 0,01 et 10 000 ; date dans les 90 derniers jours, pas dans le futur ; compte source : **toujours le compte courant réglé** (`/config checking-account`), comme `/expense` aujourd'hui, y compris pour les paiements en espèces ;
  - A3 : 50 opérations au plus par proposition ; période de 366 jours au plus.
  - A4 à A7 : nom de 1 à 100 caractères, sans doublon ; montants entre 0,01 et 100 000 ; date cible d'une tirelire dans le futur, à 10 ans au plus ; mois d'une limite : mois courant ou suivant.
- **Noms** : budgets, catégories et comptes sont choisis dans les listes existantes ; un nom inconnu rend la proposition invalide (message clair, l'IA peut reformuler).
- **Droits** : boutons réservés au rôle autorisé et aux admins (comme les alertes).
- **Expiration** : une proposition expire après 24 h ; un clic après expiration ou un second clic ne fait rien (« déjà traitée »).
- **Idempotence** : application protégée par un verrou en base (un seul Appliquer, même avec des clics simultanés).
- **Traçabilité** : chaque proposition appliquée est journalisée dans `#firefly-logs` (qui, quoi, résultat).
- **Garde-fou A3** : si une opération a changé entre la proposition et le clic (budget déjà modifié à la main), elle est ignorée et signalée.

## Données

Table `ai_proposals` : id, kind (transaction | rule | bulk | budget | budget_limit | category | piggy_bank), payload (JSON validé), status (pending | applied | cancelled | expired | failed), thread_id (nullable), message_id, created_by, created_at, decided_by, decided_at, result (JSON).

## Coût

- `/expense text:` : Haiku, une fraction de centime par opération.
- Dans `/advice` : compté dans l'usage `advice` existant ; une proposition ajoute un ou deux tours d'outils.
- Nouvel usage `actions` dans `/config ai-usage` (activé par défaut, modèle Haiku) pour `/expense text:`.

## Découpage

1. Socle : table des propositions, carte + boutons, verrou, expiration, journal ; A2 via `/expense text:` (Haiku), le plus simple à tester.
2. A1 et A3 comme outils de proposition dans `/advice`, avec leurs aperçus.
3. A4 à A7 (budget, limite, catégorie, tirelire) comme outils de proposition dans `/advice`, et outil de lecture des tirelires.

## Décisions

1. Pas de nouvelle commande : `/expense` accepte le texte libre (option `text`).
2. Toutes les opérations ajoutées partent du compte courant, espèces comprises.
3. Seuils validés : 200 opérations max pour une règle, 50 pour un lot, date d'opération dans les 90 derniers jours.
4. Le classement en lot (A3) fait partie de cette version.
5. Ajout des créations de budget, catégorie et tirelire, et du réglage de limite de budget (A4 à A7). Les suppressions restent exclues.
