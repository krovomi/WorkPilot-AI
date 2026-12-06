---
feature: Changements en direct
summary: >-
  Les fichiers de la future PR d'une tâche, lus dans son worktree contre la merge-base de sa branche
  de base et repoussés pendant que l'agent écrit (TASK_CHANGES_WATCH / TASK_CHANGES_UPDATED) ;
  événements du disque ou relevé sous WSL et sur un partage ; rattachement aux sous-tâches.
---

# Changements en direct (lot L1)

Le moteur de l'onglet « Changements » du panneau de tâche : la liste des fichiers que la PR
contiendra, mise à jour pendant que l'agent travaille, quel que soit le langage du projet ou le
fournisseur IA qui écrit, puisque la liste vient de git.

## Ce que le renderer demande

Un id de tâche, rien d'autre (règle S6). `watchTaskChanges(taskId)` démarre ou rejoint la
surveillance et répond une première lecture ; `unwatchTaskChanges(taskId)` la lâche. Côté
renderer, une vue appelle `retainTaskChanges(taskId)` (`stores/task-changes-store.ts`) et garde la
fonction de relâche : plusieurs vues peuvent tenir la même tâche, la surveillance s'arrête avec la
dernière. Les lectures poussées (`TASK_CHANGES_UPDATED`) arrivent dans le store par
`setupTaskChangesListeners`, enregistré une fois par `global-listeners.ts`.

## Une lecture (`main/task-changes/read-changes.ts`)

Quatre appels git asynchrones, en liste d'arguments, bornés en taille et en temps :
`merge-base <base> HEAD`, puis contre elle `diff --numstat -z -M` et `diff --name-status -z -M`
(commits, index et arbre de travail en un diff, comme la liste de la revue), et
`status --porcelain=v1 -z --untracked-files=all` pour savoir ce qui n'est pas encore commité et
lister les fichiers non suivis (lignes comptées jusqu'à 512 Ko). Pas de patch : celui d'un fichier
se lit à l'ouverture (`TASK_FILE_DIFF`), pour qu'une relecture reste légère pendant que l'agent
écrit. `.gitignore` est respecté ; les fichiers de WorkPilot, les sorties de build (`bin/`, `obj/`)
et la liste des fichiers écartés en revue sont masqués. Au-delà de 1 000 fichiers, la liste est
coupée et le dit (`truncated`). Un échec de git arrive en `error`, jamais en liste vide.

## La session (`main/task-changes/task-changes-service.ts`)

Une session par tâche, comptée. Sur un disque local, chokidar surveille le worktree sans
descendre dans les dossiers de dépendances, de build et d'outils (`UNWATCHED_DIRS`) ; une rafale
d'événements donne une lecture après 700 ms de calme, et un battement toutes les 10 s rattrape ce
que les événements ne montrent pas (un commit ne touche que `.git`). Là où les événements se
perdent (`watch-mode.ts`) : un chemin UNC sous Windows (`\\wsl$`, `\\wsl.localhost`, un partage)
ou un lecteur Windows vu depuis WSL (`/mnt/c/…`, racine de montage lue dans `/etc/wsl.conf`), la
session relève toutes les 2,5 s. Une tâche sans worktree est relevée jusqu'à ce qu'il apparaisse,
puis surveillée. Deux lectures ne se chevauchent jamais ; un changement pendant une lecture en
programme exactement une autre. Une lecture n'est poussée que si la liste a changé, avec
`lastChangedPath`, le fichier que l'agent vient de toucher (celui de l'événement s'il a bougé,
sinon le premier fichier modifié), pour que l'onglet puisse « suivre l'agent ». Au plus 8
sessions ; tout est fermé à la sortie de l'app.

Une carte du mode serveur est lue sur le serveur (`serverWorktreeDiff`) toutes les 4 s, sans
marque « non commité », en attendant que le serveur pousse ses propres événements (lot L5).

## Sous-tâches (`shared/utils/task-changes.ts`)

`groupChangesBySubtask` range chaque fichier sous la sous-tâche qui l'a écrit : une sous-tâche
terminée réclame les fichiers que ses commits ont touchés (`files_changed`, enregistré par
`agents/session.py`), ce qui n'est pas commité ou que personne ne réclame va à la sous-tâche en
cours, le reste dans un groupe à part. Un fichier touché par deux sous-tâches apparaît sous les
deux.

## Données personnelles

Aucune : des chemins et des nombres de lignes du dépôt, lus sur la machine (ou sur le serveur de
l'équipe pour une carte du serveur) ; rien n'est envoyé ailleurs.
