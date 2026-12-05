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
| `POST /issues` | `integration.read` | les tickets récents, chacun avec la carte qui l'a déjà importé |
| `POST /import` | `task.write` + `integration.read` + rôle membre | jusqu'à 20 tickets en cartes |

Les appels sont ceux du bureau : `runners/jira/connector_call.py`, appelé **dans** le processus
du serveur (`call_with`, hors de la boucle d'événements) avec les réglages du projet et le jeton
du membre à la place de l'environnement ; le runner lit tout `JIRA_*` par `_setting`, donc une
opération ajoutée au runner sert aussi le serveur. Un code connu revient tel quel
(`{"detail": {"code", "message"}}`), jamais en 401, que l'app lirait comme sa propre session
terminée. La politique hors-ligne stricte du projet bloque tout appel.

L'import écrit la carte comme celui du bureau (`shared_features/jira_cards.py`, portage de
`jiraImportMetadata`) : clé, lien, statut, type, priorité et catégorie lus en anglais et en
français, critères d'acceptation, images jointes acceptées par le tableau (PNG, JPEG, GIF, WebP ;
pas de SVG côté serveur). Un ticket que le tableau a déjà ne crée pas de seconde carte (un import
à la fois par projet). Rien d'autre de Jira n'est gardé, et rien n'en est journalisé (RGPD).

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

`shared_features/jira_write_back.py` écoute ces fins de run. Sur une carte importée de Jira
(`importSource: "jira"`, `jiraIdentifier`), un run `pr` réussi lie le ticket à la PR
(`link_pull_request`, avec un commentaire si `pr_comment`) et le passe au statut `status_on_pr` ;
un run `merge` réussi le passe à `status_on_merge`. La carte garde, dans ses deux copies, les
marqueurs du bureau avec les mêmes valeurs : la PR liée (`jiraPrLinked`), le statut appliqué
(`jiraMovedOnPr`, `jiraMovedOnMerge`). Une étape ne se refait que pour une autre PR ou un statut
nouvellement choisi, et un ticket déjà au statut voulu est marqué comme fait. Les appels partent
avec le jeton du membre qui a lancé le run, vers un hôte encore autorisé, hors projet en hors-ligne
strict, et seulement si le runner offre l'opération. Un refus est journalisé par son seul code et
retenté au run suivant.
