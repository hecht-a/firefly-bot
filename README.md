# firefly-bot

Bot Discord interactif pour [Firefly III](https://www.firefly-iii.org/). Il remplace les notifications ntfy de `firefly-notify.py` : chaque alerte arrive avec des boutons qui agissent directement dans Firefly via son API (budget, règle, ignorer).

- **F1** Alerte nouvelle transaction : liste des budgets, création de règle, bouton Ignorer
- **F2** Alertes de budget à 80 % et à 100 %, une seule fois par seuil et par mois
- **F3** Abonnements : prix changé, paiement manquant
- **F4** Tri hebdomadaire (dimanche 10:12) avec création de règles en un clic
- **F5** Rapport mensuel (le 1er à 08:40) dans `#rapports`
- **F6** Commandes `/balance`, `/budgets`, `/report [month]`, `/sort`, `/check`, `/expense`, `/import` (noms français : voir [Commandes slash](#commandes-slash))
- **F7** Résultat de l'import du soir, pannes de l'API, rappel du consentement bancaire

Graphiques intégrés aux embeds (PNG dessinés par le bot, thème clair) :
- `/budgets` : dépensé par rapport à la limite, avec les seuils 80 % et 100 % ;
- `/balance` : patrimoine net sur 12 mois ;
- `/report` et rapport mensuel : répartition par budget, tendance sur 6 mois ;
- alerte de budget : dépense cumulée du mois face au rythme régulier.

Stack : AdonisJS v7 (TypeScript, Node 26), discord.js v14, Lucid + SQLite, `@adonisjs/queue` (driver base de données), `@adonisjs/cache`, Chart.js rendu côté serveur avec `@napi-rs/canvas` (police Inter embarquée, licence OFL dans `resources/fonts`).

## Architecture

```
            Discord (gateway + REST)
                 ▲          ▲
                 │          │ REST (alertes, rapports)
   ┌─────────────┴──┐   ┌───┴──────────────────┐
   │ firefly-bot    │   │ firefly-bot-worker   │
   │ • gateway      │   │ • node ace queue:work│
   │ • /webhooks    │   │ • jobs différés      │
   │ • /health      │   │ • planning (cron)    │
   └───────┬────────┘   └────────┬─────────────┘
           │  SQLite (WAL) ./data │
           └──────────┬───────────┘
                      │ API /api/v1 (réseau firefly_firefly_iii)
              firefly_iii_core:8080
```

- **Détection des transactions.** Le webhook Firefly `STORE_TRANSACTION` met en file un job différé de 30 s, dédupliqué par ID de journal. Ce délai laisse les règles Firefly s'appliquer avant que le bot ne relise la transaction.
- **Filet de sécurité.** Un passage horaire (`firefly:check`) relit les 7 derniers jours. La table `seen_journals` empêche toute double alerte.
- **Planning.** Il est enregistré par le serveur (`start/scheduler.ts`) et exécuté par le worker.
- **Aucun état en mémoire.** Les boutons encodent leur cible (`budget:<journalId>`, `rule:<journalId>`…) et continuent de fonctionner après un redémarrage.
- **Organisation du code.** `app/features` contient la logique métier, sans discord.js. `app/discord` contient l'adaptateur (rendu, gateway, routage des interactions).
- **Langue.** Les messages Discord existent en français (défaut) et en anglais : réglage à chaud `/config language`, montants dans la devise de `/config currency`. Textes dans `resources/lang/<fr|en>/*.json` (syntaxe ICU, `@adonisjs/i18n`) ; `translator()` (`app/lib/i18n.ts`) fournit les textes et les formats (montants, dates, mois, pourcentages). Les commandes slash, sous-commandes et options ont des noms anglais par défaut (ceux du code, que Discord renvoie toujours dans les interactions) ; Discord affiche les noms et descriptions français (`resources/lang/fr/commands.json`) aux membres dont le client est en français. Les journaux techniques et les commandes Ace restent en français.

## 1. Créer l'application Discord

1. Sur <https://discord.com/developers/applications>, cliquer sur **New Application** (nom : `Firefly`).
2. Onglet **Bot** :
   - cliquer sur **Reset Token** et copier le token dans `DISCORD_TOKEN` ;
   - laisser **désactivés** les *Privileged Gateway Intents*, sauf **Message Content** si tu veux discuter avec l'IA dans les fils `/advice` sans mentionner le bot (à activer ici **et** avec `DISCORD_MESSAGE_CONTENT=true`, voir [Conseils IA](#8-conseils-ia)).
3. Onglet **OAuth2 → URL Generator** :
   - scopes : `bot` et `applications.commands` ;
   - permissions du bot : **Send Messages**, **Embed Links**, **Use Slash Commands** (et **View Channels**) ; pour `/advice` : **Create Public Threads**, **Send Messages in Threads**, **Read Message History** et **Add Reactions**.
   - Ouvrir l'URL générée et inviter le bot sur ton serveur privé.
4. Dans Discord, **Paramètres → Avancés → Mode développeur**. Ensuite, un clic droit sur un élément permet de copier son identifiant :
   - le serveur, pour `DISCORD_GUILD_ID` ;
   - ton profil, pour `DISCORD_OWNER_ID` ;
   - les salons `#finances`, `#rapports` et `#firefly-logs`, pour `CHANNEL_*`.

Les commandes slash sont enregistrées sur le serveur à chaque démarrage, et la mise à jour est immédiate.

## 2. Variables d'environnement

Toutes les variables sont validées au démarrage (`start/env.ts`). Si une variable manque ou est invalide, le bot s'arrête avec un message qui la nomme. Le modèle complet est dans `.env.example`.

| Variable | Exemple | Rôle |
| --- | --- | --- |
| `APP_KEY` | `node ace generate:key --show` | Clé interne AdonisJS |
| `DISCORD_TOKEN` | secret | Token du bot |
| `DISCORD_GUILD_ID` | `1234…` | Serveur des commandes slash |
| `DISCORD_OWNER_ID` | `5678…` | Seul utilisateur autorisé à agir |
| `CHANNEL_FINANCES` / `CHANNEL_REPORTS` / `CHANNEL_LOGS` | `1234…` | Salons cibles |
| `DISCORD_MESSAGE_CONTENT` | `true` | Optionnel : intent Message Content pour les fils `/advice` (à activer aussi dans le portail, sinon la connexion échoue) |
| `FIREFLY_URL` | `http://firefly_iii_core:8080` | API Firefly, en interne |
| `FIREFLY_PUBLIC_URL` | `https://firefly.axelhecht.fr` | Liens dans les embeds |
| `FIREFLY_TOKEN` | secret | Personal Access Token Firefly |
| `FIREFLY_WEBHOOK_URL` | `http://firefly-bot:3333/webhooks/firefly` | Optionnel : URL du bot vue depuis Firefly |
| `FIREFLY_WEBHOOK_SECRET` | secret | Optionnel : voir [Webhook](#4-webhook-firefly) |
| `ALERT_THRESHOLD` | `100` | Seuil des grosses dépenses (€) |
| `SAVINGS_ACCOUNTS` | `Livret A,Carré mauve (PEL),PEA,PER,CTO` | Comptes d'épargne du rapport |
| `CHECKING_ACCOUNT` | `Compte Courant Crédit Agricole` | Optionnel : compte de `/expense` |
| `CONSENT_EXPIRES` | `2027-02-25` | Expiration du consentement bancaire |
| `IMPORTER_SECRET` | secret | Optionnel : active `/import` (même valeur que `AUTO_IMPORT_SECRET` du data importer) |
| `IMPORTER_URL` | `http://firefly_iii_importer:8080` | Optionnel : data importer, en interne |
| `IMPORTER_DIRECTORY` | `/import` | Optionnel : dossier de configuration de l'import |
| `ANTHROPIC_API_KEY` | secret | Optionnel : active les [conseils IA](#8-conseils-ia) |
| `TZ` | `Europe/Paris` | Fuseau du planning |
| `DB_PATH` | `data/firefly-bot.sqlite` | Base SQLite (volume) |

Le Personal Access Token se crée dans Firefly : **Options → Profil → OAuth → Personal Access Tokens**.

## 3. Déploiement

Sur le VPS, dans `~/firefly-bot` :

```bash
curl -fsSLO https://raw.githubusercontent.com/hecht-a/firefly-bot/main/compose.yaml
```

```bash
cp .env.example .env   # puis remplir les valeurs
```

Le dossier `data` doit appartenir à l'utilisateur du conteneur (uid 1000). S'il est absent, Docker le crée en root et SQLite ne peut pas ouvrir la base.

```bash
mkdir -p data && sudo chown 1000:1000 data
```

```bash
docker compose pull && docker compose up -d
```

- Le compose démarre deux conteneurs sur le réseau externe `firefly_firefly_iii`, sans aucun port publié.
- Le serveur applique les migrations SQLite au démarrage. Le worker ne migre pas (`RUN_MIGRATIONS=false`) : s'il démarre avant la fin des migrations, il redémarre et réessaie.
- Pour vérifier :

```bash
docker compose ps && docker compose logs -f firefly-bot
```

`/health` (port 3333, réseau interne uniquement) vérifie la base, la connexion Discord et l'API Firefly.

**Image.** GitHub Actions publie `ghcr.io/hecht-a/firefly-bot` : `latest` et `sha-<commit>` sur `main`, `X.Y.Z` sur un tag `vX.Y.Z`. Pour figer une version, mettre `FIREFLY_BOT_TAG=1.0.0` dans l'environnement du compose.

## 4. Webhook Firefly

Firefly n'envoie de webhooks que si `ALLOW_WEBHOOKS=true` est défini dans l'environnement de `firefly_iii_core`. Vérifier ce point avant le déploiement.

Au démarrage puis à chaque passage horaire, le bot crée lui-même un webhook (titre `firefly-bot`) s'il n'en existe aucun pour son URL. Le webhook est configuré ainsi : trigger `STORE_TRANSACTION`, réponse `TRANSACTIONS`, livraison `JSON`.

Firefly génère le secret HMAC : le bot le lit via l'API et le garde en base. Chaque appel est vérifié via l'en-tête `Signature` (`t=…,v1=…`, HMAC-SHA3-256). Un appel sans signature valide reçoit une **401**.

Pour créer le webhook à la main :
1. Dans Firefly, ouvrir **Automatisation → Webhooks**.
2. Saisir l'URL `http://firefly-bot:3333/webhooks/firefly`, le trigger « Après création d'une transaction », la réponse « Transactions » et le format JSON.
3. Recopier le secret affiché dans `FIREFLY_WEBHOOK_SECRET`.

> Firefly résout l'hôte du webhook depuis son conteneur : `firefly-bot` doit être joignable sur le réseau `firefly_firefly_iii`. C'est le cas avec le compose fourni.

## 5. Import forcé (`/import`)

`/import` lance l'import bancaire tout de suite, sans attendre 21:30. Le bot appelle `POST /autoimport` du data importer sur le réseau interne ; le worker exécute l'import, puis poste le résultat dans `#firefly-logs` et lance un passage F1 à F3.

L'accès bancaire est limité (PSD2 : environ 4 consultations automatiques par jour et par compte, import du soir compris). La commande est donc bridée à **2 imports forcés par jour, espacés d'au moins 1 h**, un seul à la fois. Un import en échec compte aussi.

Côté data importer, ajouter à son environnement, puis recréer son conteneur :

```env
CAN_POST_AUTOIMPORT=true
AUTO_IMPORT_SECRET=<au moins 16 caractères, ex. openssl rand -hex 16>
IMPORT_DIR_ALLOWLIST=/import
```

Côté bot, mettre la même valeur dans `IMPORTER_SECRET`. Sans cette variable, `/import` répond que la fonction est désactivée.

Le conteneur `firefly_iii_importer` doit être joignable depuis le bot. Vérifier avec :

```bash
docker exec firefly-bot wget -qO- --spider http://firefly_iii_importer:8080 && echo OK
```

Si la commande échoue, connecter le data importer au réseau `firefly_firefly_iii`.

## 6. Catégories

Les catégories décrivent la nature d'une dépense (Carburant, Péage…), plus finement que les budgets (Voiture). Elles sont stockées en base et gérées depuis Discord avec `/category` (`/categorie` en français), réservée aux admins. Chaque catégorie précise :
- son budget associé (`/category budget`) ;
- les **commerçants** qui y vont (nom propre du compte de destination), les **sources** de revenus et les **abonnements** Firefly (`/category attach`, `/category detach`) ;
- éventuellement une **catégorie par défaut** du budget (`/category fallback`), appliquée seulement aux opérations encore sans catégorie.

Le bot traduit ces catégories en règles Firefly, dans un groupe **« Catégories »** placé après Libellés, Budgets et Abonnements. Seules les règles dont le titre commence par « Catégorie · » sont gérées par le bot : tes règles écrites à la main ne sont jamais touchées. Les catégories Firefly ne sont jamais supprimées.

Au premier démarrage, le bot reprend les règles « Catégorie · … » déjà présentes dans Firefly ; à défaut, il propose une liste générique (en français ou en anglais selon `/config language`).

Procédure :

1. Voir ce qui reste à classer (commerçants, revenus, abonnements sans catégorie) : `/category suggestions`.
2. Rattacher, ajouter ou modifier : `/category attach`, `/category add`, `/category budget`… Les changements sont pris en compte immédiatement par le bot, sans redéploiement.
3. Vérifier ce qui sera fait dans Firefly : `/category sync` avec `dry-run: true`.
4. Appliquer, et reclasser l'historique : `/category sync` avec `history: 12`.

Les mêmes opérations existent en ligne de commande : `node ace firefly:categories:suggest` et `node ace firefly:categories:sync [--dry-run] [--history=12]`.

Côté Discord :
- **Alertes :** deux listes de catégories (Discord limite une liste à 25 choix). Choisir une catégorie sur une opération sans budget affecte aussi le budget associé et clôt l'alerte.
- **« Créer une règle » :** le modal propose une catégorie, posée par la règle de renommage. Si un commerçant est rattaché à une autre catégorie avec `/category attach`, le groupe Catégories, exécuté après, l'emporte.
- **Rapport mensuel :** une section « Par catégorie » avec son graphique.

## 7. Bascule depuis ntfy (fin de l'étape 4)

1. Remplacer le script d'import par la version qui notifie le bot :

```bash
sudo install -m 755 deploy/firefly-import.sh /usr/local/bin/firefly-import.sh
```

   Le cron de 21:30 reste inchangé. Après l'import, le script appelle `docker exec -i firefly-bot node ace firefly:import-result …` :
   - le bot poste le résultat dans `#firefly-logs` ;
   - il lance ensuite un passage F1 à F3.
2. Retirer les crons de `firefly-notify.py` (`alerts`, `report`, `triage`) : le planning du worker les remplace.
3. Les scripts d'origine sont conservés pour référence dans `docs/legacy/`.

## 8. Conseils IA

Facultatifs : ils ne s'activent que si `ANTHROPIC_API_KEY` est défini (clé de ta propre organisation Anthropic). Sans clé, rien n'est envoyé et le reste du bot fonctionne à l'identique. Cahier des charges complet : `docs/specs/conseils-ia.md`.

- **Données envoyées à Anthropic** : transactions détaillées (date, montant, description, commerçant, budget, catégorie), budgets, soldes et objectifs. Jamais de token, d'IBAN ni de numéro de carte.
- **Plafond** : 10 $ par mois par défaut. Message dans `#firefly-logs` à 80 %, IA coupée à 100 % jusqu'au 1er du mois suivant.
- **✨ Suggérer** (Haiku 5.5) : bouton ajouté aux alertes à trier quand l'IA est configurée et l'usage `suggestions` activé (les alertes déjà postées n'en ont pas). L'IA propose un nom propre de commerçant, un budget et une catégorie choisis parmi ceux qui existent dans Firefly, en s'appuyant sur jusqu'à 8 opérations passées du même commerçant déjà classées. Réponse visible de toi seul, avec **Appliquer** (budget et catégorie, l'alerte d'origine est mise à jour) et **Créer la règle** (modal habituel pré-rempli). Coût indicatif : une fraction de centime par suggestion.
- **Bilan commenté** (Opus 5.5) : un embed « 🤖 Conseils » (1 200 caractères au plus) ajouté au rapport du 1er du mois et à chaque `/report` : 3 constats chiffrés, 2 ou 3 actions pour le mois suivant, un point par objectif. Il s'appuie sur le rapport, les transactions du mois, les 3 mois précédents et les objectifs ; aucun conseil de placement. Sans clé ou usage désactivé, le rapport part sans conseils ; plafond atteint, une mention en pied de rapport le signale. Coût indicatif : quelques centimes par bilan, la réponse peut prendre jusqu'à une minute.
- **Dépenses inhabituelles** : à chaque nouveau retrait (webhook ou passage horaire), le bot repère localement, sans IA, un **doublon probable** (même commerçant, même montant au centime, à `ai-anomalies window` jours au plus, 2 par défaut), un **montant inhabituel** (plus de 2,5 × la médiane des achats précédents du commerçant sur 12 mois, 3 achats au moins) ou un **nouveau commerçant coûteux** (jamais vu, au-dessus du seuil de grosse dépense `/config threshold`). Une seule anomalie par transaction (dans cet ordre de priorité), une seule alerte « 🔎 Dépense inhabituelle » dans `#finances`, et une seule pour les deux moitiés d'un doublon. Le commerçant est reconnu au compte de destination ou au mot-clé du libellé. L'alerte part même sans clé tant que l'usage `anomalies` est activé ; avec une clé, Haiku 5.5 y ajoute 1 ou 2 phrases d'explication et une action (300 caractères au plus). Les alertes de hausse d'abonnement (F3) reçoivent la même explication. Coût indicatif : une fraction de centime par anomalie.
- **Résumé des objectifs** : le tri du dimanche ajoute un embed « 🎯 Objectifs » (avancement de chaque objectif, comme `/goal list`) dès qu'un objectif existe, avec une phrase de l'IA (usage `goals`, Haiku 5.5) sur ce qu'il faut ajuster la semaine suivante. Sans IA, l'embed part sans la phrase.
- **Questions libres : `/advice ask`** (`/conseil poser`, Opus 5.5, rôle autorisé et admins) : la commande ouvre un fil public dans le salon et l'IA y répond (1 500 caractères environ). Elle lit Firefly elle-même avec des outils en lecture seule (budgets d'un mois, transactions filtrées par période, budget, catégorie ou commerçant, soldes, abonnements, rapport d'un mois, objectifs) et ne donne aucun conseil de placement. Les questions de suite s'écrivent directement dans le fil, une à la fois (⏳ si une réponse est en cours) ; le bot n'y répond qu'aux personnes autorisées.
  - **Prérequis** : activer l'intent **Message Content** dans le portail Discord (Bot → Privileged Gateway Intents) **et** mettre `DISCORD_MESSAGE_CONTENT=true`. Sans cela (défaut), Discord ne transmet au bot que les messages qui le mentionnent : il faut alors **mentionner le bot** dans le fil pour poser une question de suite (le premier message du fil le rappelle). N'active jamais la variable sans l'intent : Discord refuserait la connexion.
  - **Fin du fil** : 20 échanges au plus, clôture automatique après 24 h sans message (tâche horaire du worker). Un fil clos est archivé ; un message dans un fil clos reçoit une seule fois l'invitation à relancer `/advice ask`.
  - **Mémoire** : à la clôture, Haiku 5.5 résume la conversation en 5 notes au plus (conseils donnés, décisions prises) ; l'historique complet est alors effacé. Les 10 dernières notes (50 conservées au plus) sont jointes aux nouvelles questions et au bilan mensuel. `/advice forget` (`/conseil oublier`) efface toutes les notes.
  - **Coût maîtrisé** : l'historique du fil est mis en cache (relu à 5 % du prix d'Opus au tour suivant, si moins de 5 minutes séparent deux appels). Pour les sommes et classements, l'IA demande au bot des totaux déjà calculés (par commerçant, catégorie, budget ou mois) plutôt que des listes d'opérations : moins de tokens, chiffres exacts.
  - **Mise à jour du bot** : un fil ouvert avec une version antérieure des consignes ou des outils est clos au message suivant (son historique serait refusé par l'API) ; il suffit de relancer `/advice ask`.
  - **Coût indicatif** : quelques centimes par question (chaque lecture de données relance un appel, 8 au plus par question), compté dans le plafond mensuel avec l'usage `advice`.
- **Dépense en texte libre : `/expense text:`** (`/depense texte:`, usage `actions`, Haiku 5.5) : « 12 € boulangerie hier ». L'IA extrait montant, date, description, budget et catégorie (choisis parmi ceux de Firefly) ; le bot vérifie la proposition (montant entre 0,01 et 10 000, date dans les 90 derniers jours et jamais dans le futur, compte source = compte courant réglé, espèces comprises) et affiche une **carte de proposition** dans le salon. Rien n'est créé avant le clic sur **✅ Appliquer**. L'option `budget` de la commande, si elle est fournie, s'impose ; `amount` et `description` sont ignorées en mode texte. Sans `text`, `/expense` fonctionne comme avant (montant et description obligatoires). Coût indicatif : une fraction de centime par dépense. Cahier des charges : `docs/specs/actions-ia.md`.
- **Propositions d'actions** : l'IA n'écrit jamais dans Firefly, elle propose ; le bot vérifie, l'humain valide, le bot exécute. Chaque carte a deux boutons, **✅ Appliquer** et **❌ Annuler** (rôle autorisé et admins). Un seul Appliquer est pris en compte, même avec des clics simultanés ; le budget, la catégorie et le compte sont revérifiés juste avant l'exécution. Une proposition expire après 24 h (tâche horaire du worker, boutons retirés). La carte est ensuite mise à jour (✅ ajoutée avec le lien Firefly, ⚠️ échec avec l'erreur, ❌ annulée, ⌛ expirée) ; chaque proposition appliquée ou en échec est journalisée dans `#firefly-logs` (qui, quoi, résultat). Un échec n'est jamais réessayé automatiquement.
- **Actions IA dans `/advice`** : en plus de ses outils de lecture (dont les tirelires), l'IA du fil peut **proposer** une action, uniquement si tu la demandes ou acceptes sa suggestion ; la carte est postée dans le fil et rien n'est modifié avant ton clic sur ✅. Au message suivant, l'IA est informée de ta décision (appliquée, annulée, en échec, expirée). Jamais de suppression ni de renommage.
  - **A1 règle** (« fais une règle pour Picard en Courses, catégorie Alimentation ») : nom propre, mot-clé (3 caractères au moins) et budget et/ou catégorie existants ; l'aperçu donne le nombre de retraits des 12 derniers mois dont le libellé contient le mot-clé et 5 exemples. Refusée au-delà de 200 opérations (mot-clé trop large) ou si une règle du groupe « Libellés » cherche déjà ce mot-clé. Exécution comme le bouton « Créer une règle » (renommage + budget), appliquée sur 12 mois.
  - **A3 classement en lot** (« mets les Uber de novembre en Transport ») : le bot cherche lui-même les retraits selon la période (366 jours au plus), le commerçant, le budget ou la catégorie actuels, éventuellement les seuls non classés ; 50 opérations au plus, listées avec leur budget/catégorie avant → après. Au clic, chaque opération est relue : celles modifiées entre-temps sont ignorées et comptées ; un échec unitaire n'arrête pas le lot.
  - **A4 budget** (« crée un budget Vacances à 150 €/mois ») : nom nouveau (casse ignorée, budgets inactifs compris), limite du mois courant facultative.
  - **A5 limite** (« monte Restaurants à 200 € ») : mois courant ou suivant ; aperçu limite actuelle → nouvelle ; la limite du mois est mise à jour, ou créée.
  - **A6 catégorie** (« ajoute une catégorie Animaux ») : comme `/categorie ajouter` (catégorie de dépense du bot) ; lance ensuite `/categorie sync` pour la créer dans Firefly.
  - **A7 tirelire** (« tirelire Voyage Japon, 3 000 € pour juin 2027 ») : sur un compte réglé avec `/config epargne` (le premier par défaut), date cible facultative dans le futur (10 ans au plus), départ à 0.
  - Bornes communes : noms de 1 à 100 caractères sans doublon, montants entre 0,01 et 100 000 ; un budget, une catégorie ou un compte inconnu rend la proposition invalide (l'IA reçoit le motif et peut reformuler). Les fils `/advice` ouverts avant cette version gardent leur historique : l'IA y dispose des nouveaux outils dès la question suivante.
- **Réglages** (admins) : `/config ai-show` (état, usages, modèles, dépense du mois et détail par usage : appels, coût, part lue en cache), `/config ai-usage` (activer un usage, choisir son modèle), `/config ai-budget` (plafond en dollars), `/config ai-anomalies` (multiplicateur de la médiane, fenêtre des doublons).

## 9. Objectifs

`/goal` (`/objectif`) enregistre des objectifs, que l'IA prend en compte quand elle est active. L'avancement est calculé par le bot à partir de Firefly, sans IA : les objectifs fonctionnent donc aussi sans clé.

| Type | Saisie | Avancement |
| --- | --- | --- |
| `savings` (épargne mensuelle) | `amount`, `account` facultatif | Épargne nette du mois vers le compte (transferts entrants − sortants), sinon vers les comptes de `/config savings` (même calcul que le rapport) |
| `project` (projet daté) | `amount`, `due-date`, `account` facultatif | Solde du compte / montant, et somme à mettre de côté par mois jusqu'à l'échéance |
| `reduce` (plafond de dépense) | `amount`, `budget` ou `category` | Dépensé ce mois-ci / plafond, avec projection en fin de mois au rythme actuel |
| `free` (texte libre) | `label` seul | Pas de suivi chiffré |

`/goal list` affiche les objectifs et leur avancement ; `/goal remove` en supprime un. Accessible au rôle autorisé (`/config role`) et aux admins.

## Commandes slash

Nom anglais par défaut, nom affiché aux clients Discord en français entre parenthèses.

| Commande | Effet |
| --- | --- |
| `/balance` (`/solde`) | Soldes et patrimoine net |
| `/budgets` (`/budgets`) | État des budgets du mois |
| `/report [month]` (`/rapport [mois]`) | Rapport mensuel |
| `/sort` (`/trier`) | Tri hebdomadaire immédiat |
| `/check` (`/check`) | Passage F1 à F3 immédiat |
| `/expense` (`/depense`) | Retrait manuel depuis le compte courant : `amount` (`montant`) + `description`, ou `text` (`texte`) en langage naturel (« 12 € boulangerie hier »), proposé par l'IA puis validé d'un clic ; `budget` facultatif |
| `/import` (`/import`) | Import bancaire forcé |
| `/config` (`/config`) | Réglages (admins) : `show` (`voir`), `channel` (`salon`), `role`, `threshold` (`seuil`), `language` (`langue`), `currency` (`devise`), `savings` (`epargne`), `checking-account` (`compte-courant`), `consent` (`consentement`), `groups` (`groupes`), `schedule` (`horaire`), `prefixes`, `ai-show` (`ia-voir`), `ai-usage` (`ia-usage`), `ai-budget` (`ia-plafond`), `ai-anomalies` (`ia-anomalies`) |
| `/category` (`/categorie`) | Catégories (admins) : `list` (`liste`), `show` (`voir`), `add` (`ajouter`), `remove` (`supprimer`), `budget`, `fallback` (`repli`), `attach` (`rattacher`), `detach` (`detacher`), `sync`, `suggestions` |
| `/goal` (`/objectif`) | Objectifs : `add` (`ajouter`), `list` (`liste`), `remove` (`supprimer`) |
| `/advice` (`/conseil`) | Conseils IA : `ask` (`poser`) ouvre un fil de questions, `forget` (`oublier`) efface la mémoire |

## Commandes Ace

Elles sont utilisables à la main, par exemple `docker exec firefly-bot node ace firefly:report 2026-10`.

| Commande | Effet |
| --- | --- |
| `firefly:check` | Passage F1 à F3 |
| `firefly:triage` | Tri hebdomadaire dans `#finances` |
| `firefly:report [AAAA-MM]` | Rapport mensuel dans `#rapports` (défaut : mois précédent) |
| `firefly:consent-reminder` | Rappel d'expiration du consentement si dû |
| `firefly:import-result` | Résultat de l'import (appelé par `firefly-import.sh`) |
| `firefly:categories:suggest [--months=12]` | Commerçants, revenus et abonnements à classer |
| `firefly:categories:sync [--dry-run] [--history=N]` | Catégories et règles « Catégories » depuis les catégories en base (comme `/category sync`) |
| `queue:scheduler:list` | Planning enregistré |

## Développement

Tout passe par un conteneur Node 26 + pnpm, sans rien installer sur la machine :

```bash
docker build -t firefly-bot-dev -f docker/dev.Dockerfile docker
```

```bash
docker/dev.sh pnpm install
```

```bash
docker/dev.sh pnpm typecheck && docker/dev.sh pnpm lint && docker/dev.sh node ace test
```

Pour régénérer les types complets de l'API Firefly depuis la spec OpenAPI (`openapi/firefly-v1.yaml`, v6.7.8 : la plus proche publiée de Firefly 6.7.12, sans écart sur les endpoints utilisés) :

```bash
docker/dev.sh pnpm firefly:types
```

Copier `.env.example` en `.env` (non versionné) avec des valeurs factices pour le développement ; les tests utilisent `.env.test`.
