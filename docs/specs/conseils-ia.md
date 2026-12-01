# Conseils IA — cahier des charges

Statut : **validé** · 2026-12-01

## Objectif

Aider à mieux dépenser, sans quitter Discord : un bilan mensuel commenté, des réponses à des questions libres, le signalement des dépenses inhabituelles et des propositions de classement sur les alertes. L'IA s'appuie sur des objectifs que l'utilisateur déclare.

## Principes

- **Optionnel (opt-in)** : la fonction est inactive tant que `ANTHROPIC_API_KEY` n'est pas défini. Chaque instance utilise sa propre clé, et choisit donc d'envoyer ou non ses données à Anthropic.
- **Données envoyées** : les transactions détaillées (date, montant, description, commerçant, budget, catégorie), les budgets, les soldes et les objectifs. Jamais de token, d'IBAN ni de numéro de carte.
- **Périmètre** : dépenses, budgets, abonnements et rythme d'épargne. **Aucun avis sur les placements** (choix d'un PEA, d'un CTO ou d'un PER, de produits, etc.).
- **Style** : court et actionnable, lisible sur téléphone. Des constats chiffrés et 2 ou 3 actions précises, sans pavé.
- **Langue** : celle du bot (`/config language`).
- **Lecture seule** : l'IA ne modifie jamais Firefly. Toute action (affecter un budget, créer une règle) passe par un bouton que l'utilisateur clique.
- **Données non fiables** : les descriptions de transactions viennent de la banque et de commerçants. Elles sont traitées comme des données, jamais comme des instructions (protection contre l'injection de consignes).

## U1. Bilan mensuel commenté

- **Quand** : avec le rapport du 1er du mois, et avec chaque `/report` lancé à la main (un appel à chaque fois, compté dans le plafond).
- **Forme** : un embed « Conseils » ajouté au rapport, de 1 200 caractères au plus.
- **Entrée** :
  - le rapport du mois (revenus, dépenses, épargne, budgets, catégories) ;
  - les transactions du mois ;
  - les totaux des 3 mois précédents ;
  - les objectifs et leur avancement.
- **Sortie** : 3 constats chiffrés (ce qui a changé, ce qui dérape), 2 ou 3 actions pour le mois suivant, et un point sur chaque objectif.
- **Modèle** : Claude Opus 5.5.

## U2. Questions libres : `/advice <question>` (`/conseil`)

- **Exemples** : « Je peux me permettre un week-end à 400 € ? », « Où je dépense trop ? »
- **Fonctionnement** :
  1. La commande ouvre un **fil Discord** et l'IA y répond.
  2. On **écrit directement dans le fil** pour poser une question de suite.
  3. L'IA garde le contexte de la conversation, qui est stocké en base.
- **Outils de l'IA**, tous en lecture seule sur Firefly :
  - budgets du mois ;
  - transactions filtrées (période, budget, catégorie, commerçant) ;
  - soldes ;
  - abonnements ;
  - rapport d'un mois ;
  - objectifs.
- **Taille de la réponse** : 1 500 caractères au plus par message.
- **Modèle** : Claude Opus 5.5.
- **Droits** : réservé au rôle autorisé et aux admins. Dans un fil, le bot ne répond qu'aux personnes autorisées.
- **Prérequis** : activer l'intent **Message Content** dans le portail Discord, pour que le bot lise les messages de ses fils (les autres messages sont ignorés).
- **Fin du fil** : il se clôt après 24 h sans message, et la conversation compte 20 échanges au plus.
- **Mémoire** : à la fermeture d'un fil, Haiku 5.5 résume la conversation en 5 notes au plus (« conseil donné », « décision prise »), conservées en base. Les 10 dernières notes (environ 500 tokens) sont jointes au bilan mensuel et aux nouvelles questions, pour que l'IA se souvienne des conseils passés. L'historique complet n'est jamais renvoyé, ce qui garde le coût bas. Les notes s'effacent avec `/advice forget`.

## U3. Détection d'anomalies

- **Repérage local, sans IA** : à chaque nouvelle dépense, le bot cherche :
  - un **montant inhabituel** : plus de 2,5 fois la médiane de ce commerçant, sur au moins 3 achats précédents ;
  - un **nouveau commerçant coûteux** : jamais vu, et au-dessus du seuil de grosse dépense ;
  - un **doublon probable** : même commerçant et même montant à 2 jours d'intervalle au plus ;
  - un **abonnement en hausse** : déjà couvert par F3, l'IA y ajoute son explication.
- **Rôle de l'IA** : uniquement pour les cas repérés. Elle explique en 1 ou 2 phrases et propose une action.
- **Envoi** : une alerte « Dépense inhabituelle » dans `#finances`, une seule fois par transaction.
- **Modèle** : Claude Haiku 5.5.

## U4. Suggestions sur les alertes

- **Déclenchement** : un bouton **✨ Suggérer** sur chaque alerte F1. L'IA n'est appelée qu'au clic.
- **Contenu** : l'IA propose un nom propre de commerçant, un budget et une catégorie. Sa réponse est au format structuré, puis vérifiée par rapport aux budgets et catégories qui existent vraiment.
- **Validation** :
  - le bouton **Appliquer** affecte le budget et la catégorie ;
  - le bouton **Créer la règle** ouvre le modal habituel, déjà pré-rempli.
- **Modèle** : Claude Haiku 5.5.

## Objectifs

- **Commandes** : `/goal add | list | remove` (`/objectif`).
- **Types d'objectif** :
  - **épargne mensuelle** : « 500 €/mois », au total ou vers un compte ;
  - **projet daté** : « 2 000 € pour juin 2027 ». Le bot calcule le rythme nécessaire ;
  - **réduction d'une dépense** : « Restauration sous 150 €/mois », par budget ou par catégorie ;
  - **texte libre** : pris en compte par l'IA, sans suivi chiffré.
- **Suivi** : l'avancement des objectifs chiffrés est **calculé par le bot, pas par l'IA**. Il apparaît dans le bilan, dans `/advice` et dans `/goal list`.

## Coût

- **Compteur** : le bot enregistre les tokens consommés par chaque appel (relevé de l'API) et estime le coût selon le tarif du modèle.
- **Plafond mensuel en dollars** :
  - réglage `/config ai budget`, **10 $ par mois** par défaut ;
  - un message dans `#firefly-logs` à 80 % ;
  - l'IA est coupée à 100 %, jusqu'au 1er du mois suivant.
- **Ordres de grandeur** : quelques centimes par bilan ou par question avec Opus 5.5, et une fraction de centime par suggestion ou anomalie avec Haiku 5.5.

## Résumé hebdomadaire des objectifs

Le tri du dimanche gagne une section « Objectifs » : l'avancement de chaque objectif chiffré (calculé par le bot) et une phrase de l'IA, en Haiku 5.5, sur ce qu'il faut ajuster pour la semaine suivante.

## Configuration (`/config ai`)

- activer ou désactiver chaque usage (bilan, questions, anomalies, suggestions) ;
- choisir le modèle de chaque usage. Par défaut : Opus 5.5 pour le bilan et les questions, Haiku 5.5 pour les anomalies et les suggestions ;
- régler le plafond mensuel ;
- régler les seuils des anomalies : multiplicateur de la médiane, fenêtre de détection des doublons.

## Décisions

1. Plafond mensuel par défaut : **10 $**.
2. Le bilan IA s'ajoute **aussi à `/report` lancé à la main**.
3. **Mémoire** de `/advice` sous forme de notes résumées : coût limité, voir U2.
4. **Résumé hebdomadaire** des objectifs dans le tri du dimanche.

## Découpage proposé

1. Socle : client Claude, compteur de coût et plafond, `/config ai`, objectifs (`/goal`).
2. U4 Suggestions et U1 Bilan : appels simples, valeur immédiate.
3. U3 Anomalies et résumé hebdomadaire des objectifs.
4. U2 `/advice` en fil, avec la mémoire : le plus complexe (outils, conversation, intent).
