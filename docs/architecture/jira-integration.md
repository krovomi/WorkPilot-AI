---
feature: Intégration Jira
summary: >-
  Les tickets Jira d'un projet dans le Kanban, sur Jira Cloud comme sur Data Center, par le
  runner `runners/jira/connector_call.py` (identifiants dans l'environnement) : recherche et import
  riche (points, sprint, épopée) ; une carte renvoie lien de PR, commentaire et statut à son ticket ;
  les agents ont un serveur MCP Jira construit depuis les mêmes réglages.
---

# Intégration Jira

Réglages du projet (`.workpilot/.env`) : `JIRA_ENABLED`, `JIRA_INSTANCE_URL`, `JIRA_EMAIL`,
`JIRA_API_TOKEN` (chiffré, voir [secrets-at-rest.md](secrets-at-rest.md)), `JIRA_PROJECT_KEY` et
`JIRA_DEPLOYMENT` (`cloud`, `datacenter`, absent = `auto`). Ou un compte Jira enregistré une fois
pour l'app (Réglages, Comptes des forges et Jira) que le projet nomme par `JIRA_ACCOUNT_ID` :
`withJiraAccount` met alors son adresse, son type, son e-mail et son jeton à la place des champs
du projet, pour les appels Jira seulement ([forge-accounts.md](forge-accounts.md#les-comptes-jira)).
Retour vers Jira et serveur MCP des agents : `JIRA_PR_COMMENT`, `JIRA_STATUS_ON_PR`,
`JIRA_STATUS_ON_MERGE`, `JIRA_MCP_SERVER`, `JIRA_MCP_WRITE` (plus bas).

## Cloud ou Data Center

| | Jira Cloud | Jira Data Center / Server |
|---|---|---|
| Choisi par | adresse `*.atlassian.net` (ou `JIRA_DEPLOYMENT=cloud`) | toute autre adresse (ou `datacenter`) |
| Identifiants | e-mail + jeton d'API, HTTP Basic | jeton d'accès personnel, `Authorization: Bearer` |
| API | REST v3, texte riche en ADF | REST v2, texte brut |
| Recherche | `/search/jql`, pages par `nextPageToken` | `/search`, pages par `startAt` jusqu'à `total` |
| Utilisateur | `accountId` | `name` |

Un jeton Cloud créé **avec portées** ne répond que par la passerelle d'Atlassian,
`https://api.atlassian.com/ex/jira/{cloudId}`. Quand le site refuse le jeton (401),
`JiraClient.connect` demande au site son `cloudId` (`/_edge/tenant_info`, sans identifiants, sans
suivre de redirection, id accepté s'il n'a que des lettres, chiffres et tirets) et réessaie une
fois par la passerelle. Les liens de pièces jointes, qui nomment le site, sont alors relus par
la passerelle. L'écran rappelle qu'un jeton d'API Atlassian expire au plus tard au bout d'un an.

## Chemin d'un appel

1. Le renderer appelle un canal `jira:*` ; `jira-ipc-guard.ts` vérifie ce qu'il envoie (clé d'issue
   `PROJ-123`, taille de liste bornée, champs du test de connexion) avant le handler.
2. `jira-handlers.ts` lit les réglages du projet et lance `jira-connector.ts`, qui exécute
   `apps/backend/runners/jira/connector_call.py <connectors_root> <operation> <params_json>` avec
   le Python configuré (`getConfiguredPythonPath`, celui du venv qui a `requests`) : jamais un
   script fabriqué en texte, jamais le `python` du système. Azure DevOps suit le même chemin.
3. Le runner revérifie les valeurs (clé de projet, clé d'issue, taille) avant de contacter Jira,
   puis répond par une ligne JSON : `{"data": …}` ou `{"error": …, "code": …}`.
4. Un code connu (`shared/constants/jira.ts`) est traduit par l'écran (`settings:jiraErrors.*`,
   `renderer/lib/jira-errors.ts`) ; un autre échec s'affiche avec les mots de Jira.

## Lecture des tickets

Sur Cloud, `/rest/api/3/search/jql` pagine par `nextPageToken` (ni `startAt`, ni `total`) :
`JiraConnector.search_issues` lit les pages de 100 jusqu'au nombre demandé ou `isLast`. Sur Data
Center, `/rest/api/2/search` pagine par `startAt`. La clé de
projet est citée dans le JQL (`project = "WP"`). Un ticket hors de la liste se lit par sa clé
(`get_issue`).

### La recherche du panneau d'import

Le panneau (`renderer/components/jira-import/`) ne filtre plus une liste de 100 tickets : Jira
cherche lui-même (`use-jira-search.ts`, canal `jira:searchIssues`, opération `search_issues`).
Le renderer envoie des choix (`JiraSearchQuery` : mots, JQL, « Mes tickets », « Sprint en cours »,
« Non terminés », type, statut, curseur de page) ; le JQL est écrit par le runner
(`src/connectors/jira/jql.py`), jamais par le renderer ni le main :

```
project = "WP" AND (<JQL de la personne>) AND text ~ "mots" AND assignee = currentUser()
  AND sprint in openSprints() AND statusCategory != Done AND issuetype in ("Bug")
  AND status in ("À faire") ORDER BY created DESC
```

- Une valeur écrite par l'app est citée (`"…"`, `\` et `"` échappés). Les opérateurs de la
  recherche plein texte (`+ - & | ! ( ) { } [ ] ^ ~ * ? \ : " /`) deviennent des espaces : on
  cherche des mots.
- Le JQL d'une personne est mis entre parenthèses, son `ORDER BY` passe en dernier ; un JQL qui
  nomme `project` choisit ses projets (pas de clause de projet ajoutée).
- Bornes (vérifiées par `jira-ipc-guard.ts` puis par le runner) : 200 caractères de mots, 2 000 de
  JQL, 20 types ou statuts de 255 caractères, pages de 100 au plus, curseur ASCII imprimable.
  Un refus est `JIRA_INVALID_QUERY` ; une erreur de JQL revient avec les mots de Jira.
- Pages : le curseur est le `nextPageToken` de Cloud ou le `startAt` suivant de Data Center
  (`JiraConnector.search_page`). Le panneau lit 50 tickets par page, « Charger plus » ajoute la
  suivante. La première page de la recherche vide est gardée cinq minutes avec son curseur.
- Une saisie qui ressemble à une clé (`WP-12`, `12`) n'est pas envoyée comme mots : elle filtre la
  liste et, absente, se lit par `get_issue`. Les types et statuts proposés sont ceux du projet
  (`project_meta`, `/project/{key}/statuses`), plus ceux des tickets lus.
- Un ticket déjà sur le tableau (même clé, quelle que soit la casse) porte le badge « Importé ».

### Les champs agiles (`src/connectors/jira/agile_fields.py`)

Story points, sprint et lien d'épopée sont des champs personnalisés dont l'id change d'un site à
l'autre. La liste des champs du site (`/field`) est lue une fois par connexion ; un champ est
reconnu par son type (`schema.custom`), le même sur Cloud et Data Center :

| Champ | Type reconnu | Sinon, par son nom |
|---|---|---|
| Story points | `com.pyxis.greenhopper.jira:jsw-story-points` (« Story point estimate ») | « Story Points », « Points d'histoire »… (champ nombre) |
| Sprint | `com.pyxis.greenhopper.jira:gh-sprint` | « Sprint » (tableau) |
| Lien d'épopée (Data Center) | `com.pyxis.greenhopper.jira:gh-epic-link` | « Epic Link » |

Un sprint est un objet sur Cloud et les Data Center récents, une chaîne
`…Sprint@…[id=1,state=ACTIVE,name=…]` sur les anciens : les deux sont lus. L'épopée est le parent
quand il est de niveau 1 (Cloud, `hierarchyLevel`) ou d'un type « Epic » / « Épopée » ; sur Data
Center, la clé du lien d'épopée, dont le titre est lu par une recherche de plus (sans échec si elle
rate). Les composants (`components`) et le parent (`parent`) sont des champs système.

## Import dans le Kanban

`renderer/lib/jira-import.ts` donne les métadonnées de la carte : clé, lien, statut, type,
critères d'acceptation, priorité et catégorie. Jira répond les types et les priorités dans la
langue du compte : les deux sont lus en anglais et en français ; un type inconnu laisse la
catégorie au classifieur (`apps/backend/tasks/classify.py`). Les images jointes (PNG, JPEG, GIF,
WebP, SVG ; 5 Mo et 10 images au plus) sont téléchargées par le runner (`get_image_attachments`,
`JiraClient.download`) avec les identifiants du projet, jamais vers un autre hôte que le site ou
la passerelle, sans suivre de redirection ; `shared/jira-attachments.ts` en fait des pièces
jointes de tâche.

L'import lui-même vit dans `renderer/lib/tracker-import.ts` (Jira et Azure DevOps ;
`KanbanBoard.tsx` est à son plafond de taille) :

- **Pas de doublon** : un ticket dont la clé est déjà sur une carte est sauté ; le toast le dit.
- **Ce que Jira dit du ticket** (`jiraTrackedMetadata`) : `jiraStateCategory`, `jiraStoryPoints`,
  `jiraSprint` (le sprint actif, sinon le prochain, sinon le dernier), `jiraParent`, `jiraEpic`,
  `jiraComponents`, `jiraTimeSpentSeconds` (le champ `timespent` du ticket, source « sans IA » des
  fourchettes de temps, `task-time-ranges.md`).
- **Les champs du tableau** (`jiraBoardMetadata`) : les étiquettes Jira deviennent les étiquettes
  de la carte (`cleanLabels`, dix au plus), le premier composant valable devient le sous-projet
  (`area`).
- **Le sprint** (`jira-sprint-import.ts`) : un ticket dans un sprint Jira actif ou futur va dans le
  sprint du tableau du même nom (casse et espaces ignorés), créé « planifié » avec l'objectif et
  les dates de Jira s'il manque. Le démarrer reste le choix d'une personne. Un sprint du tableau de
  ce nom déjà terminé ne reçoit rien ; un ticket dont tous les sprints sont fermés reste au backlog.
- **Les points** : `taskPoints` (`shared/utils/sprints.ts`) prend l'estimation intelligente de la
  carte, sinon les story points Jira (arrondis, 100 au plus : l'échelle de Jira dépasse 13).
- **Couloirs** : le regroupement « Épopée (Jira) » (`metadata.jiraEpic.key`) range les cartes par
  épopée, nommée « clé · titre » ; une carte n'en change pas en glissant (lecture seule).

## Actualiser depuis Jira (`renderer/lib/jira-card-refresh.ts`)

« Actualiser depuis Jira » (menu d'une carte importée) et « Actualiser N cartes » (panneau) relisent
les tickets par lots de 100 clés (`jira:getIssuesByKey`, opération `get_issues`, un `get_issue`
par clé dans le même runner) et réécrivent `jiraTrackedMetadata` avec `jiraRefreshedAt`. La
colonne, le sprint du tableau, les étiquettes et le sous-projet restent ceux de la personne : une
actualisation ne déplace jamais une carte. Un ticket que Jira ne connaît plus est compté, sa carte
laissée telle quelle.

## Mode serveur et mobile

Un projet du serveur d'équipe décrit son Jira une fois, dans `project_jira_configs` (révision
alembic `0051`) : le site, son type (`auto`, `cloud`, `datacenter`), la clé de projet et les choix
de retour vers Jira (commentaire avec le lien de la PR, statut à l'ouverture et à la fusion de la
PR). Aucun identifiant n'y est : chaque membre lit et importe avec **son** jeton, gardé chiffré par
le serveur (`server/services/secrets.py`, `jira_token`, et `jira_email` quand l'adresse du compte
Atlassian n'est pas celle de connexion). Il le saisit dans « Mes jetons sur le serveur » (bureau)
ou « Jetons » (mobile).

Le site est une adresse Jira Cloud ou un hôte Data Center que l'opérateur a nommé
(`WORKPILOT_JIRA_HOSTS`) : c'est un responsable du projet qui choisit l'URL, et le jeton d'un
membre ne part jamais vers un hôte que personne sur le serveur n'a validé
(`server/forges.py`, `jira_site`). L'hôte est revérifié avant chaque appel : un hôte retiré par
l'opérateur coupe Jira pour le projet.

`shared_features/jira.py` sert `/api/features/jira/*` (feature `jira`, domaine `integration`) :

| Route | Droit | Ce qu'elle fait |
|---|---|---|
| `GET /config` | `integration.read` | la configuration du projet, sans identifiant |
| `PUT` / `DELETE /config` | `integration.write` + rôle membre du projet | la change ou la retire |
| `POST /test` | `integration.read` | le jeton de l'appelant ouvre-t-il ce Jira ? |
| `POST /issues` | `integration.read` | une page de la recherche du bureau (`search_issues` : mots, mes tickets, sprint en cours, ouverts, curseur), chaque ticket avec la carte qui l'a déjà importé |
| `POST /import` | `task.write` + `integration.read` + rôle membre | jusqu'à 20 tickets en cartes |

Les appels sont ceux du bureau : `runners/jira/connector_call.py`, appelé **dans** le processus
du serveur (`call_with`, hors de la boucle d'événements) avec les réglages du projet et le jeton
du membre à la place de l'environnement ; le runner lit tout `JIRA_*` par `_setting`, donc une
opération ajoutée au runner sert aussi le serveur. Un code connu revient tel quel
(`{"detail": {"code", "message"}}`), jamais en 401, que l'app lirait comme sa propre session
terminée. La politique hors-ligne stricte du projet bloque tout appel.

L'import écrit la carte comme celui du bureau (`shared_features/jira_cards.py`, portage de
`jiraImportMetadata`) : clé, lien, statut, type, priorité et catégorie lus en anglais et en
français, critères d'acceptation, place dans le travail (catégorie de statut, points, sprint,
parent, epic, composants), étiquettes et sous-projet du tableau, images jointes acceptées par le tableau (PNG, JPEG, GIF, WebP ;
pas de SVG côté serveur). Un ticket que le tableau a déjà ne crée pas de seconde carte (un import
à la fois par projet). Rien d'autre de Jira n'est gardé, et rien n'en est journalisé (RGPD).

Le téléphone a son écran Jira (« Plus » → Jira, [mobile-app.md](mobile-app.md#jira)) : liste,
recherche, import, saisie du jeton et, pour un administrateur, la configuration.

Un run démarré sur le projet reçoit, en plus du jeton de son lanceur (`JIRA_API_TOKEN`),
`JIRA_URL`, `JIRA_DEPLOYMENT`, `JIRA_PROJECT_KEY` et `JIRA_EMAIL`
(`server/services/jira_run_env.py`) : le serveur MCP Jira des agents et le connecteur y marchent
comme sur le bureau. Ce que le processus du serveur aurait sous ces noms n'est jamais transmis
(`run_env.RUN_ENV`).

### Retour vers Jira d'un run du serveur

La sortie d'un run du serveur ne va nulle part : un run `pr` écrit son résultat dans un fichier de
son dossier temporaire (`run.py --create-pr --pr-result-file`), et le gestionnaire de runs n'en
garde que l'adresse de la PR, en https (`run_manager.created_pr_url`). Il la passe, avec le
lanceur du run, à ses écouteurs de fin de run (`add_run_ended_listener`). La carte reçoit alors
son `prUrl`, comme sur le bureau.

`shared_features/jira_write_back.py` écoute ces fins de run. Sur une carte qui nomme un ticket
(`jiraIdentifier`), qu'elle ait été importée de Jira ou liée à la main
([tracker-links.md](tracker-links.md#mode-serveur-et-téléphone)), un run `pr` réussi lie le ticket à la PR
(`link_pull_request`, avec un commentaire si `pr_comment`) et le passe au statut `status_on_pr` ;
un run `merge` réussi le passe à `status_on_merge`. La carte garde, dans ses deux copies, les
marqueurs du bureau avec les mêmes valeurs : la PR liée (`jiraPrLinked`), le statut appliqué
(`jiraMovedOnPr`, `jiraMovedOnMerge`). Une étape ne se refait que pour une autre PR ou un statut
nouvellement choisi, et un ticket déjà au statut voulu est marqué comme fait. Les appels partent
avec le jeton du membre qui a lancé le run, vers un hôte encore autorisé, hors projet en hors-ligne
strict, et seulement si le runner offre l'opération. Un refus est journalisé par son seul code et
retenté au run suivant.

## Retour vers Jira

Une carte importée de Jira (`jiraIdentifier`) écrit sur son ticket, depuis le main
(`main/jira-write-back.ts`), avec les identifiants du projet :

| Quand | Ce qui part | Réglage (`.workpilot/.env`) |
|---|---|---|
| la PR s'ouvre | lien de la PR dans les « liens web » du ticket (`globalId` = adresse : le même lien est mis à jour, jamais doublé) | toujours |
| la PR s'ouvre | un commentaire avec l'adresse, dans la langue de l'app | `JIRA_PR_COMMENT` (absent = oui, `false` = non) |
| la PR s'ouvre | le ticket passe au statut choisi | `JIRA_STATUS_ON_PR` (id de statut, vide = ne pas bouger) |
| la PR est fusionnée | le ticket passe au statut choisi | `JIRA_STATUS_ON_MERGE` |

Les statuts proposés sont ceux des workflows du projet (`/project/{clé}/statuses`, canal
`jira:listStatuses`, lu avec ce que l'écran affiche, enregistré ou non). Un déplacement prend la
transition qui mène à ce statut depuis le statut actuel ; s'il n'y en a pas, rien ne bouge (le
workflow décide), et le choix est tenu pour appliqué. Chaque étape a lieu une fois par carte et
par PR : la carte garde `jiraPrLinked`, `jiraMovedOnPr`, `jiraMovedOnMerge`.

L'étape « PR ouverte » part juste après « Créer la PR » de l'app, et de nouveau depuis la veille
des PR (`worktree-purge/merged-watch.ts`, toutes les 5 minutes) pour une PR ouverte autrement ;
la fusion part de la même veille. Un Jira qui ne répond pas ne change rien et est réessayé au
tour suivant, trois fois au plus par lancement de l'app. Rien d'autre que l'adresse de la PR, le
titre de la carte et la clé du ticket ne part ; rien n'est gardé hors de la carte (RGPD).
Opérations du runner : `list_statuses`, `link_pull_request`, `move_issue` ; Cloud (v3, ADF avec
lien) comme Data Center (v2, wiki markup `[url]`).

## Serveur MCP Jira des agents

Un agent auquel le projet ajoute `jira` (Outils des agents, `AGENT_MCP_<agent>_ADD`) reçoit un
serveur construit depuis ces mêmes réglages (`apps/backend/core/jira_mcp.py`), sans rien ressaisir :

| `JIRA_MCP_SERVER` | Serveur |
|---|---|
| `auto` (défaut) | Atlassian pour Cloud, `mcp-atlassian` pour Data Center |
| `official` | `https://mcp.atlassian.com/v2/mcp`, e-mail + jeton en `Authorization: Basic` (Cloud seulement ; Atlassian n'accepte qu'un jeton **avec portées**, `read:jira-work` au moins, et seulement si l'admin de l'organisation a autorisé l'authentification par jeton d'API) |
| `community` | `uvx mcp-atlassian==<version figée>` (sooperset, PyPI) : `JIRA_PERSONAL_TOKEN` sur Data Center, `JIRA_USERNAME` + `JIRA_API_TOKEN` sur Cloud, `JIRA_PROJECTS_FILTER` = la clé du projet, `TOOLSETS=default` |
| `off` | aucun |

Il est **en lecture seule** sauf `JIRA_MCP_WRITE=true` : un ticket est un contenu externe (S2),
l'agent qui l'a lu ne modifie pas Jira de lui-même. Le serveur communautaire le tient lui-même
(`READ_ONLY_MODE`) ; pour celui d'Atlassian, seuls ses outils de lecture passent, nommés dans
`OFFICIAL_READ_TOOLS` : règles `allowed_tools` du SDK Claude, filtre du pont de la boucle WorkPilot
(`MCPToolManager._pinned`). Un agent CLI (Codex, OpenCode, ACP) ouvre ses serveurs lui-même et ne
peut être filtré : il reçoit le serveur communautaire, et celui d'Atlassian seulement quand
l'écriture est autorisée. Un serveur personnalisé nommé `jira` garde la priorité ; rien en
hors-ligne strict. Le serveur ne reçoit que ses variables, jamais l'environnement du backend.
Sur le bureau, il lit les identifiants du `.workpilot/.env` du projet. Un projet qui nomme un
compte Jira enregistré (`JIRA_ACCOUNT_ID`) prête l'adresse et le jeton du compte à ses agents
(`main/forge/jira-mcp-env.ts`) seulement quand ce serveur démarrera : Jira non désactivé,
`JIRA_MCP_SERVER` autre que `off`, un agent du projet qui a `jira`, aucun serveur personnalisé
nommé `jira`. Le backend ne s'en sert que pour construire l'environnement de ce serveur ; un
compte disparu ne prête aucun jeton, jamais celui du projet.
