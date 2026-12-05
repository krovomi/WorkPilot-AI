---
feature: Lier une tâche à un ticket
summary: >-
  Une carte existante se lie à un ticket de n'importe quel tracker (Jira d'abord) par un seul
  modèle : l'identité du ticket reste dans les champs de l'import, `trackerLinks` garde ce que le
  lien ajoute ; un adaptateur par tracker lit le ticket et y écrit, une fois, le commentaire qui
  nomme la carte.
---

# Lier une tâche à un ticket

Une personne lie une carte qu'elle a écrite à un ticket de son tracker, la change de ticket ou la
délie ; depuis le ticket, un commentaire mène à la carte. Jira et Azure DevOps ; GitHub,
GitLab et Bitbucket entrent par le même chemin (plan :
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
pour qu'un titre ne fasse ni lien, ni mention, ni macro. Un adaptateur de forge le citera de même
(Markdown, aucune mention `@`).

Opérations du runner Jira : `get_issue`, `add_comment` (texte de 4 000 caractères au plus, sans
caractère de contrôle), `delete_comment` (id numérique ; un commentaire que Jira n'a plus est
tenu pour retiré).

### Azure DevOps

L'adaptateur `main/tracker-links/azure-devops-adapter.ts` passe par le runner
`runners/azure_devops/connector_call.py`, avec les réglages du projet (ou le compte qu'il nomme) ;
il est disponible quand `AZURE_DEVOPS_ENABLED=true` et qu'une organisation et un jeton sont
définis. La clé est le numéro du work item, rangé `ADO-<id>` dans `azureDevOpsIdentifier`.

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
