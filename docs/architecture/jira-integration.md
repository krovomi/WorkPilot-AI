---
feature: Intégration Jira
summary: >-
  Les tickets Jira d'un projet dans le Kanban, sur Jira Cloud (jeton d'API, avec ou sans portées)
  comme sur Data Center (jeton d'accès personnel) : le main appelle le runner
  `runners/jira/connector_call.py` avec le Python de WorkPilot, valeurs en argument, identifiants
  dans l'environnement ; un échec connu voyage comme un code que l'écran traduit.
---

# Intégration Jira

Réglages du projet (`.workpilot/.env`) : `JIRA_ENABLED`, `JIRA_INSTANCE_URL`, `JIRA_EMAIL`,
`JIRA_API_TOKEN` (chiffré, voir [secrets-at-rest.md](secrets-at-rest.md)), `JIRA_PROJECT_KEY` et
`JIRA_DEPLOYMENT` (`cloud`, `datacenter`, absent = `auto`). Ou un compte Jira enregistré une fois
pour l'app (Réglages, Comptes des forges et Jira) que le projet nomme par `JIRA_ACCOUNT_ID` :
`withJiraAccount` met alors son adresse, son type, son e-mail et son jeton à la place des champs
du projet, pour les appels Jira seulement ([forge-accounts.md](forge-accounts.md#les-comptes-jira)).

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

Rien ne repart encore vers Jira : l'ancien interrupteur « Synchro auto » n'était lu par rien et a
été retiré.
