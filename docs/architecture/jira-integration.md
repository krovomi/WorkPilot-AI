---
feature: Intégration Jira
summary: >-
  Les tickets Jira d'un projet dans le Kanban, sur Jira Cloud comme sur Data Center, par le
  runner `runners/jira/connector_call.py` (valeurs en argument, identifiants dans
  l'environnement) ; une carte importée renvoie lien de PR, commentaire et statut à son ticket,
  et les agents ont un serveur MCP Jira construit depuis les mêmes réglages.
---

# Intégration Jira

Réglages du projet (`.workpilot/.env`) : `JIRA_ENABLED`, `JIRA_INSTANCE_URL`, `JIRA_EMAIL`,
`JIRA_API_TOKEN` (chiffré, voir [secrets-at-rest.md](secrets-at-rest.md)), `JIRA_PROJECT_KEY` et
`JIRA_DEPLOYMENT` (`cloud`, `datacenter`, absent = `auto`) ; retour vers Jira et serveur MCP
des agents : `JIRA_PR_COMMENT`, `JIRA_STATUS_ON_PR`, `JIRA_STATUS_ON_MERGE`, `JIRA_MCP_SERVER`,
`JIRA_MCP_WRITE` (plus bas).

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

## Import dans le Kanban

`renderer/lib/jira-import.ts` donne les métadonnées de la carte : clé, lien, statut, type,
critères d'acceptation, priorité et catégorie. Jira répond les types et les priorités dans la
langue du compte : les deux sont lus en anglais et en français ; un type inconnu laisse la
catégorie au classifieur (`apps/backend/tasks/classify.py`). Les images jointes (PNG, JPEG, GIF,
WebP, SVG ; 5 Mo et 10 images au plus) sont téléchargées par le runner (`get_image_attachments`,
`JiraClient.download`) avec les identifiants du projet, jamais vers un autre hôte que le site ou
la passerelle, sans suivre de redirection ; `shared/jira-attachments.ts` en fait des pièces
jointes de tâche.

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
