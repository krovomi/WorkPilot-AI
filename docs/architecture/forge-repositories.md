---
feature: Dépôt de forge par projet
summary: >-
  Chaque projet lit ses issues, PR et pipelines dans le dépôt de ses propres remotes git : un dépôt
  vide est détecté, un dépôt qui n'est aucun remote est signalé avec le bon en un clic (effacé seul
  quand c'est celui d'un autre projet), et les runners
  GitHub reçoivent le jeton et le dépôt du projet, plus celui de `gh`.
---

# Le dépôt de forge d'un projet

Les réglages de forge d'un projet (GitHub, GitLab, Azure DevOps, Bitbucket)
vivent dans son `.workpilot/.env` : `GITHUB_REPO`, `GITLAB_PROJECT` +
`GITLAB_INSTANCE_URL`, `AZURE_DEVOPS_ORG_URL` + `AZURE_DEVOPS_PROJECT` +
`AZURE_DEVOPS_REPOSITORY`, `BITBUCKET_WORKSPACE` + `BITBUCKET_REPO`. Ces
valeurs étaient tapées à la main, ou recopiées d'un autre projet par l'ancienne
course de sauvegarde que `useProjectEnvConfig.ts` corrige : un projet sans aucun
remote GitHub a été trouvé avec `GITHUB_REPO` d'un autre. Rien ne les comparait
au dépôt réel, si bien que plusieurs projets montraient les issues et les PR
d'un seul dépôt.

## Les remotes font foi

`main/forge/project-forge-binding.ts` lit `git remote -v` du projet (cache de
5 s, vidé quand l'app change un remote) et `shared/utils/git-remote-repo.ts` en
tire le dépôt de chaque forge, l'hôte comparé en entier comme dans
`git-remote-provider.ts` :

| Forge | Remotes reconnus | Valeur tirée |
|---|---|---|
| GitHub | `github.com` (https, ssh, scp) | `owner/repo` |
| GitLab | l'hôte de `GITLAB_INSTANCE_URL` (`gitlab.com` par défaut) | `groupe/sous-groupe/projet` |
| Azure DevOps | `dev.azure.com`, `ssh.dev.azure.com:v3`, `<org>.visualstudio.com` | URL d'organisation, projet, dépôt |
| Bitbucket | `bitbucket.org` (https, ssh, scp) | `workspace/dépôt` |

- **Rien d'enregistré** : `getGitHubConfig` et `getGitLabConfig` prennent le
  dépôt du remote du projet (origin d'abord). Un projet n'emprunte donc jamais
  le dépôt d'un autre faute de réglage.
- **Un dépôt enregistré qui n'est aucun remote** : `git:forgeBindings` le dit
  (`mismatch`), et la page de réglages de la forge (`ForgeBindingNotice`)
  propose les dépôts des remotes ; sans remote sur cette forge, elle dit que le
  dépôt appartient sans doute à un autre projet. Un dépôt douteux n'est pas
  réécrit sans la personne : un fork peut suivre un amont qu'il n'a pas en
  remote. Seule exception, la copie certaine (ci-dessous).
- **Un dépôt enregistré dans un projet sans aucun remote** (`noRemote`) : c'est
  le cas trouvé sur disque (un projet local gardant `GITHUB_REPO` d'un autre
  projet). Il était classé `unverified` et rien ne le signalait ; les pages de
  réglages des quatre forges le disent et proposent de l'effacer, et
  `ENV_UPDATE` enregistre désormais un dépôt vide (`githubRepo`,
  `gitlabProject`, `azureDevOpsProject` + `azureDevOpsRepository`,
  `bitbucketWorkspace` + `bitbucketRepo`) : ce ne sont pas des secrets, seuls
  les jetons gardent la protection contre une valeur vide, le renderer n'en
  tenant que le masque. Pour Azure DevOps, le bouton efface le projet et le
  dépôt (le projet sert aussi aux work items, le libellé le dit).
  `unverified` ne reste que pour un identifiant GitLab numérique.
- **Les pages qui listent** (Pull Requests et Issues GitHub, Issues et Merge
  Requests GitLab, Issues et Pull Requests Bitbucket) reçoivent le même
  contrôle avec la vérification de connexion : `repoBinding` de
  `GITHUB_CHECK_CONNECTION` (calculé par `getGitHubRepoBinding` de
  `github/utils.ts`), de `GITLAB_CHECK_CONNECTION` (`getGitLabProjectBinding`
  de `gitlab/utils.ts`) et de `BITBUCKET_CHECK_CONNECTION`
  (`getBitbucketRepoBinding` de `bitbucket/utils.ts`). Azure DevOps n'a pas de
  page de liste de dépôt (ses work items passent par le panneau du Kanban). Chacune affiche
  `forge-binding/ForgeRepoWarning.tsx` au-dessus de sa liste pour `noRemote` et
  `mismatch`, avec un lien vers les réglages de la forge. La page Merge
  Requests efface aussi, au changement d'onglet, le projet GitLab et les MR du
  projet quitté, et ignore la réponse qui arrive pour lui après coup.
- **Une copie certaine est effacée par l'app** (`forge/copied-repo-repair.ts`,
  lancé au démarrage par `index.ts`, hors du chemin de lancement) : sur les
  quatre forges, un dépôt enregistré qui n'est aucun remote du projet
  (`noRemote` ou `mismatch`), qui EST le remote d'un autre projet enregistré
  ou de WorkPilot lui-même (remotes de son checkout quand il tourne depuis les
  sources, dépôt de son `package.json`), et qui ne porte pas le nom d'un des
  remotes du projet (un fork garde son amont), est vidé par
  `clearProjectEnvKeys` de `project-env-file.ts` : seules ses clés de dépôt
  passent à vide, le reste du fichier (jetons compris) est gardé. Les pages
  prennent alors le remote du projet, ou disent qu'il n'en a pas. Le cas
  trouvé chez Leub en est un : `GITHUB_REPO=krovomi/WorkPilot-AI` dans un
  projet sans remote, alors que WorkPilot-AI n'était plus un projet
  enregistré. Un dossier disparu, un projet du serveur ou non initialisé
  n'est jamais jugé ; un projet illisible est sauté, pas les autres.
- Le contrôle porte sur les valeurs affichées par la page, enregistrées ou
  non : le renderer n'envoie que l'id du projet et ces six champs (chaînes
  bornées, comparées, jamais écrites par le handler).

## Les runners GitHub

`getRunnerEnv` pose `GITHUB_TOKEN` avec le compte de `gh`, le même pour tous
les projets, et le runner le lit avant tout ; il cherchait ensuite le dépôt avec
`gh repo view`, qui peut répondre l'amont. La revue de PR et l'autofix passent
maintenant par `github/runner-target.ts` : le jeton et le dépôt du projet dans
l'environnement, et `--repo owner/repo` (forme vérifiée) en argument.
