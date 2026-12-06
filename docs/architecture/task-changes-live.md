---
feature: Changements en direct
summary: >-
  Les fichiers de la future PR d'une tâche, lus dans son worktree contre la merge-base de sa branche
  de base et repoussés pendant que l'agent écrit (TASK_CHANGES_WATCH / TASK_CHANGES_UPDATED) ;
  disque surveillé ou relevé (WSL, partage) ; sous-tâches ; en mode serveur, lus par le serveur
  pendant un run et poussés (`card_changes`) au bureau et au téléphone.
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

Une carte du mode serveur suit ce que le serveur pousse (section suivante) : sa source
(`ChangesSource.subscribe`) remet chaque liste reçue à la session, qui la traite comme une
lecture, dans le même ordre que les autres. Tant que le flux est ouvert, la session ne relit le
serveur que toutes les 30 s, par sécurité ; flux tombé, toutes les 4 s.

## Mode serveur et téléphone (lot L5)

Le worktree d'une carte du serveur est sur le serveur (`.workpilot/worktrees/tasks/<carte>` du
clone). `shared_board/live_changes.py` le lit comme le bureau lit le sien : merge-base de la
branche principale du projet, diff commits + index + arbre de travail, fichiers non suivis
comptés, fichiers de WorkPilot, sorties de build et fichiers écartés en revue masqués, 1 000
fichiers au plus. Git y tourne comme partout où le serveur lit un clone
(`server/services/clone_git.py` : réglages du clone vérifiés d'abord, hooks et moniteur de
fichiers coupés, ni programme de diff externe ni conversion de texte, liste d'arguments). Un
fichier non suivi n'est compté que s'il est un fichier ordinaire du worktree : un lien vers
l'extérieur est listé, jamais lu.

- **Pendant un run**, le gestionnaire des runs démarre `follow_changes` à côté de l'agent
  (`run_manager.add_run_follower`, posé par `shared_board/api.py`, car `server` n'importe rien
  au-dessus de lui) : une lecture toutes les 3 s, et une dernière quand le run s'arrête. Chaque
  liste qui a bougé part sur le canal du projet en événement `card_changes`
  (`{spec, complete, snapshot}`), avec le fichier qui vient de bouger (`lastChangedPath`). Une
  liste trop longue pour un message du flux (48 000 octets ; les clients en lisent 64 000) part
  sans ses fichiers (`complete: false`) : le client lit alors la route. Une lecture ratée est un
  trou, jamais un run en échec.
- **`GET /api/board/cards/{id}/changes/snapshot`** (`task.read`) : la même lecture, au même format
  que `TaskChangesSnapshot` (`source: "server"`). Un échec de git est dit (`error`) sans les
  dossiers du serveur.
- **`GET /api/board/cards/{id}/changes/patch?file=`** (`task.read`) : le patch d'un fichier, contre
  la merge-base, travail non commité compris (un fichier non suivi se lit tout en ajouts). Le nom
  n'est cherché que dans la liste que git vient de donner : un nom absent répond 404, jamais un
  fichier ouvert tel que le client l'a écrit.

Au bureau, `main/task-changes/server-changes.ts` tient le flux du projet
(`server-project-stream.ts`, la WebSocket que partagent déjà le tableau et les vues), prend chaque
champ un par un, et sert aussi `TASK_FILE_DIFF` d'une carte du serveur par la route du patch. Un
serveur plus ancien que l'app, sans ces routes (404 « Not Found »), est lu comme avant par sa route
de revue, relevée.

Au téléphone, l'écran d'une carte (`src/card/useLiveChanges.ts`) lit la liste à l'ouverture,
ouvre le flux du projet tant qu'un agent travaille et que l'app est au premier plan, et relit la
route quand le flux s'ouvre, quand un événement arrive sans ses fichiers, et toutes les 5 s quand
le flux est tombé. `ChangesSection` montre alors la future PR : la pastille « En direct », la
marque « En cours d'écriture » d'un fichier non commité, « Vient de changer » sur le dernier
touché ; le diff d'un fichier est demandé à son ouverture. Un serveur sans la route laisse
l'écran sur les changements du build, comme avant.

## Sous-tâches (`shared/utils/task-changes.ts`)

`groupChangesBySubtask` range chaque fichier sous la sous-tâche qui l'a écrit : une sous-tâche
terminée réclame les fichiers que ses commits ont touchés (`files_changed`, enregistré par
`agents/session.py`), ce qui n'est pas commité ou que personne ne réclame va à la sous-tâche en
cours, le reste dans un groupe à part. Un fichier touché par deux sous-tâches apparaît sous les
deux.

## Données personnelles

Aucune : des chemins et des nombres de lignes du dépôt, lus sur la machine (ou sur le serveur de
l'équipe pour une carte du serveur) ; rien n'est envoyé ailleurs. En mode serveur, la liste
part sur le canal du projet, que seuls ses membres ouvrent (`server/authz/ws_channels.py`), les
mêmes qui lisent déjà la revue de la carte ; elle n'est enregistrée nulle part (ni base, ni
fichier, ni journal), donc le registre des traitements (`docs/server-usage-data.md`) ne change
pas.
