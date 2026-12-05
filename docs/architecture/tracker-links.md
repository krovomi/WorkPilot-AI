---
feature: Lier une tâche à un ticket
summary: >-
  Une carte existante se lie à un ticket de n'importe quel tracker (Jira, GitHub, GitLab) par un seul
  modèle : l'identité du ticket reste dans les champs de l'import, `trackerLinks` garde ce que le
  lien ajoute ; un adaptateur par tracker lit le ticket et y écrit, une fois, le commentaire qui
  nomme la carte.
---

# Lier une tâche à un ticket

Une personne lie une carte qu'elle a écrite à un ticket de son tracker, la change de ticket ou la
délie ; depuis le ticket, un commentaire mène à la carte. Jira, Azure DevOps, GitHub et GitLab.
Bitbucket n'a pas d'adaptateur : Atlassian a retiré les issues de Bitbucket Cloud (interface et
API) le 20 août 2026, ses dépôts suivent leurs tickets dans Jira (plan :
`/mnt/project-files/plans/tracker-links-2026-12-05.md` du projet).

## Un seul modèle (`shared/tracker-links.ts`)

- **L'identité du ticket reste où l'import l'écrit** : `jiraIdentifier` + `jiraUrl` (+ statut,
  type), `azureDevOpsIdentifier` (`ADO-<id>`), `githubIssueNumber`, `gitlabIssueIid`,
  `bitbucketIssueId`, chacun avec son adresse. Tout ce qui les lit (retour vers Jira à la PR,
  « Actualiser depuis Jira », badge, import qui saute un ticket déjà sur le tableau) marche pour une
  carte liée à la main comme pour une carte importée, sans cas particulier.
- **Ce que le lien ajoute** vit dans un seul champ, `metadata.trackerLinks[tracker]` : le titre lu,
  la date du lien et l'id du commentaire écrit sur le ticket. Une carte qui l'a a été liée à la
  main : elle n'est pas « importée » (`isImportedTask`), et la duplication ne le copie pas.
- Une carte a **au plus un ticket par tracker**. Lier un autre ticket du même tracker efface ce que
  le retour avait écrit pour l'ancien (`jiraPrLinked`, `jiraMovedOn*`, ce que l'actualisation avait
  lu) et retire le commentaire de l'ancien ticket. Délier efface les mêmes champs.
- Une clé se tape comme le tracker l'écrit (`WP-12`, `42`, `#42`) ou se colle comme adresse du
  ticket (`/browse/WP-12`, `/issues/42`, `/_workitems/edit/42`) : `normalizeTrackerKey`.

## Le chemin d'un lien

1. Le renderer (`components/tracker-links/`) demande les trackers du projet
   (`trackerLinks:available`), puis lit le ticket tapé (`trackerLinks:lookup`) : la personne voit
   son titre et son statut avant de lier, et un avertissement si une autre carte l'a déjà.
2. `trackerLinks:link` / `trackerLinks:unlink` : `ipc-handlers/tracker-link-handlers.ts` revérifie
   les arguments (tracker de la liste fermée, clé de 2 048 caractères au plus, id de tâche, une
   seule option booléenne) avant tout handler, puis `main/tracker-links/service.ts` relit le ticket,
   écrit ou retire le commentaire, et fusionne le patch dans chaque copie de `task_metadata.json`
   (`writeMetadata`). Le renderer reçoit la métadonnée qui en résulte.
3. Le service ne connaît aucun tracker : chaque tracker a son adaptateur
   (`main/tracker-links/adapter.ts`) : `available`, `lookup`, `addComment`, `deleteComment`.
   `defaultAdapters()` les enregistre ; un tracker sans adaptateur répond `TRACKER_NOT_SUPPORTED`.

Un refus revient par son code (`trackerLinks:errors.*`, ou `settings:jiraErrors.*` pour Jira), un
autre échec avec les mots du tracker. Un commentaire qui ne peut être écrit ou retiré n'empêche pas
le lien : la personne voit pourquoi, et peut le réécrire depuis la rubrique (« Le signaler dans … »).

## Retrouver la tâche depuis le ticket

À la liaison (case cochée par défaut, texte montré dans la fenêtre), le ticket reçoit **un
commentaire** dans la langue de l'app : le titre de la tâche, son id (`042-…`), le projet, et la
clé à chercher sur le tableau. Il n'est écrit qu'une fois : son id reste sur la carte, un second
lien au même ticket n'en écrit pas d'autre, et délier le retire. Une carte importée peut le recevoir
depuis la rubrique « Tickets liés ».

Pourquoi un commentaire et pas un lien cliquable vers la tâche : une tâche du bureau n'a pas
d'adresse web, et Jira Cloud n'ouvre que des liens `http(s)` (JRACLOUD-59015) ; un lien
`workpilot://` n'y serait pas cliquable. Quand la PR s'ouvre, le retour existant ajoute son lien
(« Liens web » de Jira, [jira-integration.md](jira-integration.md#retour-vers-jira)).

Le texte est inerte dans chaque format : Jira Cloud reçoit un paragraphe ADF de texte brut, Data
Center un texte dont les caractères du wiki markup sont échappés (`src/connectors/jira/wiki.py`),
pour qu'un titre ne fasse ni lien, ni mention, ni macro. Sur une forge (GitHub, GitLab), le
Markdown est rendu inerte par `main/tracker-links/forge-comment.ts` : un mot qui appellerait
quelqu'un (`@nom`, `@all`), renverrait à une autre issue, MR, étiquette ou jalon (`#7`,
`org/app#7`, `!3`, `~bug`, `%v1`, `GH-7`) ou ferait un lien (`https://…`) est cité en code, où
aucune forge ne le lit ; les caractères d'emphase, de code, de lien et de HTML sont échappés, et une
ligne qui commencerait une action rapide GitLab (`/close`) aussi.

Opérations du runner Jira : `get_issue`, `add_comment` (texte de 4 000 caractères au plus, sans
caractère de contrôle), `delete_comment` (id numérique ; un commentaire que Jira n'a plus est
tenu pour retiré).

## Azure DevOps

L'adaptateur `main/tracker-links/azure-devops-adapter.ts` passe par le runner
`runners/azure_devops/connector_call.py`, avec les réglages du projet (ou le compte qu'il nomme) ;
il est disponible quand `AZURE_DEVOPS_ENABLED=true` et qu'une organisation et un jeton sont
définis. La clé est le numéro du work item, rangé `ADO-<id>` dans `azureDevOpsIdentifier`.

- Un numéro qu'Azure DevOps ne connaît pas répond `TRACKER_TICKET_NOT_FOUND`, comme un 404 des
  forges ; un autre refus garde les mots d'Azure DevOps.
- `get_work_item` donne aussi `webUrl`, la page du work item dans Azure Boards
  (`<organisation>/<projet>/_workitems/edit/<id>`) : c'est elle que la carte ouvre, jamais `url`,
  l'adresse REST que donne le SDK. L'import l'écrit aussi dans `azureDevOpsUrl`.
- `add_comment` (id entier positif sur 32 bits, texte de 4 000 caractères au plus, sans caractère
  de contrôle hors saut de ligne) écrit un commentaire de la discussion
  (`POST …/_apis/wit/workItems/{id}/comments`). Azure Boards le rend en HTML : le connecteur
  échappe tout (`comment_html` de `src/connectors/azure_devops/work_items.py`), chaque ligne
  devient `<br>` ; un titre ne fait ni balise, ni lien, ni mention.
- `delete_comment` (ids entiers positifs) le retire ; un work item ou un commentaire qu'Azure
  DevOps n'a plus (404, `…NotFound…`, « does not exist ») est tenu pour retiré.
- Les deux appels demandent le projet Azure DevOps (remote git, sinon `AZURE_DEVOPS_PROJECT`) :
  la route de l'API des commentaires le porte.

## Les forges (GitHub, GitLab)

`main/tracker-links/forge-adapter.ts` fait un adaptateur d'une `ForgeIssueApi` : l'issue lue par
son numéro (une PR GitHub n'est pas une issue : `TRACKER_TICKET_NOT_FOUND`, comme un 404 ou un
410), le commentaire écrit (son id gardé) et retiré (un 404 ou 410 vaut retiré ; un id qui n'est pas
un nombre n'entre jamais dans un chemin).

- **GitHub** (`github-adapter.ts`) : `GET /repos/{repo}/issues/{n}`,
  `POST …/issues/{n}/comments`, `DELETE …/issues/comments/{id}`, avec `getGitHubConfig` : dépôt
  et jeton du projet, son compte GitHub enregistré, sinon son remote github.com et `gh`.
  Disponible quand `GITHUB_ENABLED=true` (ou un jeton, pour un ancien `.env`) et un dépôt connu.
- **GitLab** (`gitlab-adapter.ts`) : `GET /projects/:id/issues/:iid`,
  `POST …/issues/:iid/notes`, `DELETE …/notes/:note_id`, avec `getGitLabConfig` : instance,
  projet et jeton du projet, son compte GitLab enregistré, sinon son remote sur l'instance et
  `glab`. Disponible avec un jeton (sans `GITLAB_ENABLED=false`) ou `GITLAB_ENABLED=true`, et un
  projet connu.
- Un projet du serveur n'a pas ces liens ici : ses cartes sont celles du serveur (lot 4).

## Ce qui reste sur la carte (RGPD)

Clé, adresse, titre, statut et type du ticket, la date du lien et l'id du commentaire : rien
d'autre du ticket n'est gardé, rien n'est journalisé. Le commentaire ne part que si la personne
le laisse coché.

## Dans l'app

- **Carte** : un badge par ticket lié (`TrackerBadges.tsx`), clic = ouvrir le ticket ; menu de la
  carte « Lier à un ticket… » (`useTrackerLinkRequestStore`, fenêtre montée par `BoardDialogs`).
- **Détail de la tâche** : rubrique « Tickets liés » (`TrackerLinksSection.tsx`) : clé, titre,
  statut, « Importé » pour un ticket venu d'un import, changer, délier (avec confirmation qui dit si
  le commentaire sera retiré), signaler dans le tracker.
- **Recherche du tableau** : la clé de n'importe quel ticket lié (`WP-12`, `#42`, `ADO-123`)
  trouve la carte (`kanban-filter.ts`).

## Mode serveur et téléphone

Une carte du tableau partagé d'un projet serveur se lie de même, au Jira que le projet a décrit
(`project_jira_configs`, [jira-integration.md](jira-integration.md#mode-serveur-et-mobile)), et
aux issues du dépôt GitHub ou du projet GitLab de son `repo_url` (une instance GitLab que
l'opérateur nomme, `server/forges.py`). Azure DevOps n'est pas proposé : un projet serveur ne
décrit aucun projet Azure DevOps ; Bitbucket Cloud n'a plus d'issues. Même modèle (`shared_features/tracker_link_model.py`,
copie de `shared/tracker-links.ts`), même commentaire (le texte est celui des fichiers de langue
du bureau, un test les garde égaux), écrit dans la langue de l'app de la personne.

| Route (`shared_features/tracker_links.py`) | Permission |
|---|---|
| `GET /api/board/tracker-links` : les trackers que l'appelant peut lier aux cartes du projet | `task.read` |
| `GET /api/board/cards/{card_id}/tracker-links` : les tickets de la carte, les trackers que l'appelant peut lier | `task.read` |
| `POST /api/board/tracker-links/{tracker}/lookup` : lire un ticket avant de lier, et la carte qui l'a déjà | `task.read` + celle du tracker (`integration.read` pour Jira, `vcs.read` pour une forge) |
| `PUT /api/board/cards/{card_id}/tracker-links/{tracker}` : lier, changer de ticket | `task.write`, rôle membre, + celle du tracker ; écrire le commentaire : `integration.read` (Jira), `vcs.write` (forge) |
| `DELETE /api/board/cards/{card_id}/tracker-links/{tracker}` : délier | `task.write`, rôle membre ; retirer le commentaire : comme l'écrire |

Chaque route prend un `project_id`, jamais un chemin. Le tracker est appelé avec le jeton de la
personne qui demande, par son adaptateur, vers un hôte que l'opérateur autorise, hors projet en
hors-ligne strict : `shared_features/tracker_link_jira.py` (`get_issue`, `add_comment`,
`delete_comment` du runner, exécutés dans le processus du serveur) ; `tracker_link_forges.py` pour
GitHub et GitLab, l'API REST de la forge sur le seul dépôt du projet, avec le jeton que la personne
a posé dans « Mes jetons sur le serveur » (`github_token`, `gitlab_token`), comme les relais
`forge.py` et `forge_gitlab.py`. Le commentaire sur une forge suit les règles du bureau
(`inert_markdown`, copie de `inertMarkdown`) : aucune mention, référence, lien ni action rapide.
Une pull request n'est pas une issue ; un 404 ou 410 donne `TRACKER_TICKET_NOT_FOUND`, un 401 ou
403 `TRACKER_FORBIDDEN`, un autre refus `TRACKER_UNREACHABLE`, l'absence de jeton
`TRACKER_TOKEN_MISSING`. Un changement à la fois par carte : un
ticket ne reçoit qu'un commentaire. Le changement va dans les deux copies de la carte (le dossier
de la spec et celle de son espace de build). Un commentaire qui ne s'écrit ou ne se retire pas ne
bloque pas le lien : la réponse porte son code (`commentError`). Une carte importée d'un tracker que
le serveur n'atteint pas se délie aussi ; seul son éventuel commentaire reste.

Le retour vers Jira d'un run du serveur (`jira_write_back.py`) lit `jiraIdentifier`, pas
`importSource` : une carte liée à la main a son lien de PR et ses changements de statut comme une
carte importée.

Sur le téléphone (`apps/mobile`), la fiche d'une tâche a la même rubrique « Tickets liés »
(`card/TrackerLinksSection.tsx`, routes typées dans `api/endpoints.ts`) : chaque ticket avec sa
clé, son titre, son statut, « Importé » pour un ticket venu d'un import, « Ouvrir » (navigateur)
et « Délier » (confirmation qui dit si le commentaire sera retiré). « Lier à un ticket » lit
d'abord le ticket tapé ou collé, montre son titre, son statut et la tâche qui l'a déjà, puis lie,
avec la case du commentaire cochée par défaut ; le commentaire part dans la langue de l'app. Les
boutons n'apparaissent qu'avec `task.write`, et « Lier » seulement pour un tracker que le serveur
dit disponible pour cette personne.

Le bureau connecté à un serveur montre la même rubrique et la même fenêtre pour une carte d'un
projet du serveur : les quatre canaux `trackerLinks:*` envoient alors leur demande aux routes du
serveur (`main/tracker-links/server-links.ts`), puis relisent la carte pour sa métadonnée ; rien
n'est écrit sur l'ordinateur et aucun tracker n'est appelé depuis lui. Les refus du serveur
arrivent par les codes que l'écran traduit (`TRACKER_TOKEN_MISSING` : ajouter son jeton dans « Mes
jetons sur le serveur », `TRACKER_FORBIDDEN` : le rôle ou le jeton ne le permet pas,
`TRACKER_UNREACHABLE` : le tracker n'a pas répondu comme prévu).

