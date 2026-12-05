---
feature: Intégration Jira
summary: >-
  Les tickets Jira d'un projet glissés dans le Kanban : le processus principal appelle le runner
  backend `runners/jira/connector_call.py` avec le Python de WorkPilot, chaque valeur en argument
  et les identifiants du projet dans l'environnement seulement ; les échecs connus voyagent comme
  un code que l'écran traduit.
---

# Intégration Jira

Réglages du projet (`.workpilot/.env`) : `JIRA_ENABLED`, `JIRA_INSTANCE_URL`, `JIRA_EMAIL`,
`JIRA_API_TOKEN` (chiffré, voir [secrets-at-rest.md](secrets-at-rest.md)) et `JIRA_PROJECT_KEY`.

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

`/rest/api/3/search/jql` pagine par `nextPageToken` (ni `startAt`, ni `total`) :
`JiraConnector.search_issues` lit les pages de 100 jusqu'au nombre demandé ou `isLast`. La clé de
projet est citée dans le JQL (`project = "WP"`). Un ticket hors de la liste se lit par sa clé
(`get_issue`).

## Import dans le Kanban

`renderer/lib/jira-import.ts` donne les métadonnées de la carte : clé, lien, statut, type,
critères d'acceptation, priorité et catégorie. Jira répond les types et les priorités dans la
langue du compte : les deux sont lus en anglais et en français ; un type inconnu laisse la
catégorie au classifieur (`apps/backend/tasks/classify.py`). Les images jointes sont téléchargées
par le processus principal (`shared/jira-attachments.ts`), jamais vers un autre hôte que
l'instance.

Rien ne repart encore vers Jira : l'ancien interrupteur « Synchro auto » n'était lu par rien et a
été retiré.
