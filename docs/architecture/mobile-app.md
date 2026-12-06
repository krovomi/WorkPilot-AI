---
feature: App mobile (iOS, Android)
summary: >-
  Client Expo du mode serveur : Kanban en direct (`GET /api/board/cards`, `project:<id>`), actions
  d'une carte ; refresh dans le Keychain ou le Keystore, un à la fois, HTTPS sauf réseau local ;
  APK et simulateur iOS en artefacts de `mobile.yml`.
---

# L'app mobile (iOS et Android)

L'app mobile est un client du [mode serveur](server-mode.md). Les agents ont besoin d'une machine
(un clone, des outils, des minutes de calcul) : sur un téléphone, on ne les fait pas tourner, on
pilote ceux du serveur de l'équipe. Elle vit dans `apps/mobile`, en Expo (SDK 58) et React Native,
TypeScript strict, une seule base de code pour iOS et Android.

À ne pas confondre avec [mobile.md](mobile.md), qui décrit comment les agents *construisent* des
applications mobiles pour un projet.

## Ce qu'elle fait

| Écran | Fichier | Au serveur |
|---|---|---|
| Connexion | `src/app/sign-in.tsx` | `GET /auth/config`, puis `POST /auth/login` (email et mot de passe) ou `POST /auth/oidc/exchange` (compte Microsoft, voir plus bas) |
| Projets | `src/app/(app)/index.tsx` | `GET /projects`, ceux de l'organisation active |
| Kanban | `src/app/(app)/projects/[projectId]/index.tsx` | `GET /api/board/cards`, relu à chaque événement de `project:<id>` |
| Nouvelle carte | `src/app/(app)/projects/[projectId]/new.tsx`, `src/new-card/` | `GET /api/board/engines`, `POST /api/board/cards` (voir « Créer une carte ») |
| Partager vers une carte | `src/app/(app)/share.tsx` | `GET /projects`, puis la Nouvelle carte préremplie |
| Fiche d'une carte | `src/app/(app)/projects/[projectId]/cards/[cardId].tsx` | la carte (lue dans l'espace de build pendant un build), sa spec, son rapport QA, ses runs, ses changements avec le patch de chaque fichier (`src/card/`) ; les actions ci-dessous |
| Insights | `src/app/(app)/projects/[projectId]/insights/` | `GET` et `POST /api/features/insights/sessions`, puis `.../messages` pour poser une question ; relu toutes les 3 s pendant que l'agent répond |
| Roadmap | `src/app/(app)/projects/[projectId]/roadmap.tsx` | `GET /api/features/roadmap/snapshot`, `POST .../jobs` pour la générer, `POST .../features/{id}/convert` pour en faire une carte |
| Idées | `src/app/(app)/projects/[projectId]/ideas.tsx` | idem sous `/api/features/ideation` (`.../ideas/{id}/convert`) |
| GitHub ou GitLab | `src/app/(app)/projects/[projectId]/forge/` | `POST /api/features/forge/<forge>/read` et `.../write` (le relais, avec le jeton de la personne), `.../github/pulls`, `.../<forge>/reviews` pour la revue IA |
| Contexte | `src/app/(app)/projects/[projectId]/context.tsx` | l'index : `GET /api/features/context/snapshot`, `POST .../jobs` pour le reconstruire ; les mémoires : `GET /api/features/context/memories` (`query` pour chercher) |
| Tableau de bord | `src/app/(app)/projects/[projectId]/dashboard.tsx` | `GET /api/features/workspace/dashboard` et `.../costs` |
| Sessions | `src/app/(app)/projects/[projectId]/sessions.tsx` | `GET /api/features/workspace/sessions` (les 100 dernières) |
| Analyses | `src/app/(app)/projects/[projectId]/analyses/` | `GET /api/features/analyses/<analyse>/report`, `POST .../jobs` pour la lancer, suivie comme un job |
| Gouvernance | `src/app/(app)/projects/[projectId]/governance.tsx` | `GET /api/features/governance`, `POST .../approvals/{id}` pour approuver ou refuser un appel, `POST .../stop` pour l'arrêt d'urgence (voir « La gouvernance ») |
| Réglages | `src/app/(app)/settings.tsx` | `GET /auth/me/session` (« Ma session », `src/auth/SessionSection.tsx`), `POST /auth/switch-org`, `POST /auth/logout`, `PUT /users/me/preferences` (le thème, `src/ui/ThemeSection.tsx`) |
| Administration | `src/app/(app)/admin/` | `/admin/members`, `/auth/invitations`, `/admin/groups` (membres et projets), `/admin/roles` et `/admin/permissions` (`src/admin/api.ts`) |
| Mes jetons sur le serveur | `src/app/(app)/tokens.tsx` | `GET`, `PUT /users/me/secrets`, `DELETE /users/me/secrets/{kind}` |
| Mes comptes IA | `src/app/(app)/ai-accounts.tsx` | `GET`, `POST /users/me/ai-accounts`, `PATCH`/`DELETE .../{id}`, `PUT .../defaults/{provider}` (voir « Contexte, jetons personnels… ») |

Les actions d'une carte sont celles de l'app de bureau sur une carte du serveur
(`main/server-board-actions.ts`), avec la même correspondance (`src/board/actions.ts`) :

| Action | Au serveur |
|---|---|
| Démarrer | sans spec : phase `spec` ; avec : phase `build`, précédée de l'approbation si la carte demande une revue ; si le serveur répond que la carte attend d'autres approbateurs (`approved: false`), rien ne démarre et l'app dit combien d'approbations la carte a (`ApprovalWaiting`) |
| Approuver la spec | `POST /api/board/cards/{id}/approve` |
| Arrêter | annule le run en file ou en cours de la carte |
| Demander des changements | `POST .../request-changes`, puis phase `build` |
| Fusionner, créer la PR, relancer le build | phases `merge`, `pr`, `build` |
| Supprimer | `DELETE /api/board/cards/{id}`, après confirmation |
| Modifier le titre et la description | `PATCH /api/board/cards/{id}`, tant qu'aucune spec n'est écrite (le serveur refuse ensuite, 409) |

L'écran d'une carte montre son approbation telle que le serveur la tient (`GET .../approvals`,
`src/card/ApprovalSection.tsx`) : sa criticité, que règle une personne qui a `review.approve`
(`PUT .../criticality`), le compte d'approbations sur le quorum, qui les a données (et pour qui) et
les rôles qui manquent ; un serveur plus ancien sans cette route garde la ligne de la carte. La page
« Approbations prêtées » du tableau (`review.approve`, `src/app/(app)/projects/[projectId]/delegations.tsx`)
liste les délégations du projet, en termine une et prête la sienne à un autre membre du projet qui
écrit, pour 1 à 90 jours ; le serveur revérifie le collègue, la période et qui peut terminer
(voir [spec-approval-sso.md](spec-approval-sso.md#prêter-son-approbation-lot-3)).

L'écran d'une carte montre aussi avec quoi elle tourne (moteur, priorité, objectif, `src/card/SettingsSection.tsx`), en lecture seule : l'app de bureau les règle.

L'écran d'une carte montre aussi les changements du build (`GET .../changes`) et son journal
(`GET .../logs`, `src/card/LogsSection.tsx`) : la phase en cours est ouverte avec ses 30 dernières
lignes, et l'écran les relit pendant que les agents travaillent. Pendant un run, les changements
sont ceux de la future PR en direct, fichiers en cours d'écriture compris, poussés par le serveur
sur le flux du projet (`src/card/useLiveChanges.ts`, [task-changes-live.md](task-changes-live.md#mode-serveur-et-téléphone-lot-l5)).

L'app ne montre que les actions que l'état de la carte et les permissions de la personne
(`GET /auth/me/permissions`) permettent. C'est un confort, jamais le contrôle : le serveur revérifie
chaque requête (règle 7).

## Créer une carte

L'écran Nouvelle carte envoie ce que la boîte de dialogue New Task du bureau envoie à une carte du
serveur (`CardCreate` de `shared_board/api.py`) : titre, description, type, revue de la spec, et
désormais le moteur, la priorité et les images.

| Champ | Sur le téléphone | Envoyé |
|---|---|---|
| Moteur | les providers que liste `GET /api/board/engines` (`shared_board/engines.py` : ceux de `capabilities/providers.yaml` qui ont un adaptateur, avec le nom et les modèles du catalogue) | `settings.engine.provider` |
| Modèle | une liste si le serveur en donne, sinon un texte libre validé comme `MODEL_PATTERN` du serveur (Create reste grisé tant qu'il est invalide) | `settings.engine.model` |
| Effort | `none` à `ultrathink`, montré seulement pour un provider qui en prend un | `settings.engine.thinkingLevel` |
| Priorité | basse à urgente | `settings.priority` |
| Images | jusqu'à 10, de la photothèque ou de l'appareil photo (`expo-image-picker`) | `attachments` (base64) |

Chaque choix part de « Par défaut » : une carte créée sans y toucher n'envoie pas de `settings` et
tourne avec ce que le déploiement décide. Un serveur plus ancien sans `GET /api/board/engines` ne
montre que la priorité.

Une image est vérifiée sur le téléphone avec les règles du serveur (`src/new-card/images.ts`) : son
type est lu dans ses octets (PNG, JPEG, GIF, WebP ; un HEIC ou un PDF est refusé), 5 Mo au plus une
fois décodée, 10 par carte. Une image refusée est nommée avec sa raison sous les vignettes, jamais
écartée en silence ; le serveur revérifie tout. Les photos sont lues sans EXIF, compressées à 0,8
(une photo de l'appareil dépasse sinon souvent 5 Mo). L'app demande l'appareil photo au moment de
s'en servir ; les textes d'autorisation iOS sont dans `app.json` (anglais) et `locales/fr.json`, le
micro est bloqué (`microphonePermission: false`, pas de vidéo).

**La dictée** est celle du clavier : le champ Description est multiligne, et le micro des claviers
iOS et Android y dicte sans dépendance de reconnaissance vocale dans l'app (un rappel s'affiche sous
le champ).

**Le partage depuis une autre app** passe par `expo-sharing`, le module du SDK qui reçoit un partage.
Sur Android, son plugin ajoute un filtre d'intention `SEND` pour `text/plain` (un texte ou un lien) ;
le système ouvre `workpilot://expo-sharing`, que `+native-intent.tsx` envoie vers `/share`, dans la
garde de connexion. Cet écran lit le partage une fois (`getSharedPayloads`, la variante qui ne
charge pas le lien), l'efface, demande le projet, et ouvre la Nouvelle carte préremplie. Ce qui est
partagé est le texte de quelqu'un d'autre : une donnée, jamais une instruction (règle 4). Il est
borné (10 éléments, 20 000 caractères, titre de 120 caractères pris dans la première ligne),
débarrassé des caractères de contrôle et des inversions bidirectionnelles, et ne fait que remplir le
formulaire : rien n'est créé avant que la personne le relise et touche Create, et un lien partagé
reste du texte, l'app ne le charge jamais. Un fichier ou une image partagé est ignoré.

Sur iOS, le partage demande une extension de partage : le plugin d'`expo-sharing` sait la générer,
mais elle est désactivée (`"ios": { "enabled": false }`) tant que le propriétaire n'a pas choisi
l'App Group (`group.io.github.krovomi.workpilot` par défaut, à enregistrer dans l'équipe Apple ou
laissé à EAS Build) et vérifié la build iOS sur macOS. L'activer est une ligne de `app.json` ; le
code de l'app est déjà le même pour les deux systèmes.

## Pourquoi une route de liste

L'app de bureau dessine un tableau du serveur depuis ses fichiers (`GET /api/board/snapshot` : le
plan, les métadonnées, la spec de chaque carte, jusqu'à un mégaoctet par fichier) avec le chargeur
de ses projets locaux. Le téléphone n'a pas ce chargeur et ne doit pas télécharger des mégaoctets sur
une connexion mobile pour dessiner des titres. `GET /api/board/cards` (`shared_board/listing.py`,
`task.read`, tout rôle sur le projet) donne chaque carte comme les outils du tableau la résument
déjà (`board_mcp.server.details` : titre, colonne, type, avancement des sous-tâches), plus ce que
l'index du serveur ajoute : l'id avec lequel on lance un run et qui l'a réservée. Pendant un build,
le résumé vient de la copie de l'espace de build, comme l'instantané la préfère ; un lien qui
sortirait du clone n'est pas suivi.

## La session

- **Le jeton de refresh** est dans le Keychain (iOS) ou le Keystore (Android) par
  `expo-secure-store`, lisible par la seule app, après le premier déverrouillage, jamais copié vers un
  autre appareil (`AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY`, `allowBackup: false` sur Android). Le jeton
  d'accès ne vit qu'en mémoire et se refait au lancement.
- **Un seul refresh à la fois** (`src/api/client.ts`) : le refresh fait tourner le jeton, deux
  refresh simultanés en feraient échouer un et déconnecteraient la personne. Les requêtes qui voient
  un 401 en même temps attendent le même.
- **Un serveur injoignable ne déconnecte pas** : un téléphone perd souvent le réseau. La session
  reste stockée et l'app propose de réessayer ; seul un refus du serveur (401, 403) l'efface.
- **HTTPS obligatoire** (`src/api/server-url.ts`) : l'app envoie un mot de passe puis des jetons à
  l'adresse saisie. Le http simple n'est accepté que vers la machine ou le réseau local (littéral IPv4
  privé, `localhost`, `*.local`, nom de machine sans domaine comme `build-box`, qu'aucun DNS public
  ne résout), où il n'y a pas de certificat à obtenir. C'est l'ensemble qu'iOS laisse joindre en
  clair (`NSAllowsLocalNetworking`, `app.json`) ; Android ne sait pas le décrire dans sa
  configuration réseau, donc l'app y autorise le clair (`plugins/with-local-network-http.js`) et
  `server-url.ts` reste le seul contrôle. Un nom avec domaine (`srv.entreprise.lan`) demande HTTPS.
- **L'organisation** part dans `X-WorkPilot-Org`, comme depuis l'app de bureau : l'en-tête choisit
  parmi les organisations de la personne, le serveur vérifie l'appartenance à chaque requête.

## Le Kanban en direct

`src/board/useBoard.ts` tient une WebSocket sur `project:<id>` tant que le tableau est à l'écran et
que l'app est au premier plan, avec le jeton dans l'en-tête `Authorization` de la poignée de main
(la WebSocket de React Native accepte des en-têtes), jamais dans l'URL. L'adresse est celle que le
serveur annonce (`GET /api/board/stream`), sinon l'hôte de l'API sur le port 8765. Un événement de
carte relit le tableau ; le tableau est aussi relu toutes les 15 secondes quand le flux est ouvert,
toutes les 5 sinon. Un flux tombé est rouvert après 2, 5, 15 puis 30 secondes.

## Construire et publier

| Quoi | Où |
|---|---|
| Typecheck, tests Jest, bundle de chaque écran | job `test` de `.github/workflows/mobile.yml` |
| APK Android (signé avec la clé de debug d'Expo) | job `android`, artefact `workpilot-android-apk` |
| App pour le simulateur iOS, sans signature | job `ios` sur macOS, artefact `workpilot-ios-simulator` |
| Lint | `lint.yml`, Biome à la version de `apps/frontend/package.json` |

`ios/` et `android/` ne sont jamais commités : ils sont générés depuis `app.json` et les plugins
(`expo prebuild`). L'app est un projet pnpm à part, hors de l'espace de travail du bureau
(`node_modules` à plat, que Metro et les builds natifs attendent, sans toucher au lockfile ni aux
overrides du bureau).

Publier sur l'App Store et Google Play demande un compte Apple Developer et un compte Google Play
Console, puis EAS (`npx eas-cli build`, `npx eas-cli submit`) avec les identifiants de signature ;
rien de cela n'est dans le dépôt.

## Insights, roadmap et idées

Ce sont les features partagées du serveur (`shared_features/`), lues et écrites par `project_id`
comme sur le bureau. La roadmap et les idées sont des fichiers JSON écrits par un job (un agent sur
le clone) : l'app lit l'instantané, suit le job en cours (sa dernière ligne, toutes les 3 s) et relit
l'instantané quand il se termine (`src/features/useFeature.ts`). Les fichiers sont lus avec
méfiance (`src/features/files.ts`) : un champ absent ou du mauvais type n'est pas affiché. Une
conversation Insights appartient à son auteur : les autres membres la lisent, seul lui la poursuit.
L'app montre chaque bouton selon les permissions (`insight.read`, `insight.write`, `agent.execute`,
`agent.cancel`, `task.write`), que le serveur revérifie.

## GitHub et GitLab

Quand le dépôt du projet est sur GitHub ou sur une instance GitLab que le serveur sert (le champ
`forge` du projet), le Kanban ouvre ses issues et ses pull ou merge requests. Chaque appel passe par
le relais du serveur (`shared_features/forge.py`, `forge_gitlab.py`), qui le fait avec le jeton de la
personne enregistré sur le serveur (Réglages → Mes jetons sur le serveur, sur le bureau) et refuse
tout appel que les vues du bureau ne font pas : le téléphone ne voit jamais le jeton.
`src/forge/forge.ts` traduit les deux forges dans une même forme.

| Quoi | GitHub | GitLab |
|---|---|---|
| Issues ouvertes, leur fil | oui | oui, sans les notes système |
| Commenter une issue | oui | non (le relais ne sert pas les notes d'issue) |
| PR ou MR ouvertes, leurs fichiers et patchs | oui (liste par GraphQL) | oui |
| Vérifications de la PR | oui (check-runs du dernier commit) | non |
| Commenter, fusionner | oui (`vcs.write`, la fusion `vcs.pr.merge`, après confirmation) | oui |
| Revue IA | lancée comme job sur le serveur, suivie, puis lue (`review_<n>.json`) | idem |

## Contexte, jetons personnels et connexion Microsoft

Le contexte est celui d'un projet du serveur, comme sur le bureau : l'index du clone (services,
infrastructure, conventions), lu avec méfiance (`src/context/index-file.ts`, jamais le chemin du
serveur), reconstruit par un job, et les mémoires du cerveau du projet, que chaque build enrichit.
Les deux demandent `insight.read` ; reconstruire l'index, `agent.execute`.

Les jetons personnels (GitHub, GitLab, Azure DevOps, Jira, Linear) sont ceux que le serveur garde
chiffrés pour les appels de la personne, par exemple ceux du relais GitHub et GitLab. Le téléphone
envoie un jeton une fois et ne le relit jamais : le serveur ne dit que lesquels sont enregistrés.

Les comptes IA de la personne suivent la même règle ([ai-accounts.md](ai-accounts.md#en-mode-serveur)) :
plusieurs clés par fournisseur, une par défaut, que ses runs utilisent à la place de celle du
serveur. L'écran (Réglages → Mes comptes IA, si le rôle a `settings.account.read`) montre chaque
fournisseur qui a des comptes, le défaut coché parmi eux et « Le compte du serveur » (aucun défaut) ;
un appui change le défaut. Avec `settings.account.write`, il ajoute un compte (fournisseur, nom, clé ;
pour Claude, un jeton de `claude setup-token`), le renomme, remplace sa clé ou le supprime après
confirmation ; sinon il reste en lecture seule. Aucune clé n'est relue : seulement la date où elle a
été enregistrée.

La connexion Microsoft Entra utilise l'enregistrement d'application du serveur (`GET /auth/config`
donne son tenant et son client). Le navigateur du système ouvre la page de Microsoft, l'app reçoit un
code sur `workpilot://auth` (PKCE, aucun secret sur le téléphone), l'échange chez Microsoft contre un
id_token et le remet au serveur, qui en vérifie la signature, l'audience et l'émetteur
(`src/auth/entra.ts`). L'enregistrement Entra doit déclarer cette URI de redirection pour une
plateforme « Applications mobiles et de bureau » (voir [CONFIGURATION.md](../CONFIGURATION.md)).

« Se connecter par authentification unique » mène le même flux avec le fournisseur OpenID Connect
du serveur (`src/auth/sso.ts`) : `/auth/config` donne ses adresses, que le serveur a lues dans le
document de découverte du fournisseur, et l'`id_token` part à `POST /auth/sso/exchange`. Cette
réponse vient du réseau : l'app revérifie chaque adresse (https, ou http sur la boucle locale, sans
identifiants ni fragment), l'identifiant du client et les scopes (`openid` compris) avant d'ouvrir
le navigateur, comme le main du bureau. Le client du fournisseur doit déclarer `workpilot://auth`.
Les deux fournisseurs partagent `src/auth/code-flow.ts` : PKCE, le `state` que vérifie
`expo-auth-session`, et un `nonce` que l'`id_token` doit porter avant d'être envoyé.

## Administration

Les Réglages ouvrent l'administration de l'organisation où la personne agit, comme la vue du bureau :
les membres (changer de rôle, retirer), les invitations (inviter par e-mail comme membre ou lecteur,
révoquer ; sans serveur de mail, le lien d'acceptation revient une seule fois pour être partagé ;
seul un administrateur de la plateforme peut inviter un administrateur du serveur, voir
[server-mode.md](server-mode.md#qui-invite)), les groupes
(membres, projets atteints avec leur rôle, rôle donné dans l'organisation) et les rôles (un rôle
intégré se lit, un rôle personnalisé se crée, se modifie permission par permission et se supprime).
Chaque page n'apparaît qu'avec sa permission de lecture (`org.member.read`, `org.invitation.read`,
`org.role.read`) et chaque action qu'avec celle d'écriture ; le serveur revérifie tout.

La console du bureau y est aussi (`src/admin/`, `src/app/(app)/admin/`) :

- **Vue d'ensemble** (`GET /admin/overview`, `analytics.read`) : les agents en cours et en attente,
  la semaine jour par jour, qui a lancé le plus, les derniers échecs et l'usage des quotas. Un
  contributeur a aussi `analytics.read` : comme sur le bureau, les Réglages n'offrent
  l'administration qu'à qui administre autre chose (`administers` dans `src/admin/pages.ts`).
- **Quotas** (`/admin/quotas`, lecture `org.quota.read`, écriture `org.quota.write`) : chaque
  plafond avec son usage ; un champ vide lève la limite. Le téléphone n'envoie que ce qui a changé,
  et le serveur distingue une limite absente (gardée) d'une limite `null` (levée), et refuse un
  nombre négatif.
- **Journal d'audit** (`GET /admin/audit`, `audit.read`) : 50 lignes à la fois jusqu'aux 500 que
  sert le serveur, le détail d'une ligne, et le filtre par son action. L'adresse IP que le serveur
  garde pour chaque ligne n'est pas affichée sur le téléphone (RGPD : minimisation).
- **Sessions** (`GET /admin/sessions`, `org.session.read`) : les connexions de chaque personne,
  comment et jusqu'à quand ; `org.session.revoke` déconnecte une autre personne de tous ses
  appareils (`DELETE /admin/sessions/{id}`), jamais soi-même depuis là. Les adresses IP ne sont
  pas affichées non plus.

Les organisations de la plateforme restent sur le bureau.

## Tableau de bord, sessions et analyses

Le tableau de bord reprend les chiffres de la vue du bureau (cartes par colonne, qualité, dépenses
sur la période et depuis le début), les sessions listent les runs et les jobs du projet (qui, quand,
combien de temps, combien), et les cinq analyses (accessibilité, i18n, dérive de la documentation,
tests instables, dette technique) montrent le dernier rapport enregistré sur le serveur et se
relancent comme un job. Tout cela demande `analytics.read` ; lancer une analyse demande en plus
`agent.execute`, que le serveur revérifie. Un rapport d'analyse est une sortie d'agent : l'app ne
l'affiche pas tel quel mais en tire des chiffres et des listes bornés (`src/insights/digest.ts`),
et ignore ce qu'elle ne reconnaît pas.

## La gouvernance

La page Gouvernance d'un projet (lien du Kanban avec `audit.read`) montre ce que le serveur lit
dans le `workpilot.policy.yaml` de son clone : heures, fichiers interdits, fichiers soumis à revue
et qui les approuve (les rôles de `files.reviewers`, ou tout membre), budget de jetons, limite du
coupe-circuit, erreurs d'une politique refusée ; puis les appels qu'attendent ses agents, avec
Approuver et Refuser, les agents en cours, avec « Arrêter mes agents » et, pour le propriétaire,
« Arrêter tous les agents du projet » après confirmation, et les vingt dernières décisions avec qui
les a approuvées. Chaque bouton suit le `may` de la réponse ; le serveur revérifie, et quand il
refuse une approbation faute de rôle, la page nomme les rôles demandés. L'export du journal reste
sur le bureau. Conception : [governance-policy.md](governance-policy.md#un-projet-du-mode-serveur-shared_featuresgovernancepy).

## Les notifications push

Quand un run se termine (réussi ou en échec), la personne qui l'a lancé reçoit une notification sur
chacun de ses téléphones ; la toucher ouvre la carte.

| Étape | Où |
|---|---|
| Le téléphone demande la permission, obtient son jeton Expo et l'enregistre avec la langue de l'app | `src/push/push.ts`, `PUT /users/me/devices` |
| À la déconnexion, le jeton est retiré avant de fermer la session | `DELETE /users/me/devices` |
| À la fin d'un run, le serveur envoie un message par téléphone, dans sa langue | `server/services/push.py`, appelé par le gestionnaire de runs |
| Expo transmet à Apple (APNs) ou Google (FCM) ; un jeton qu'Expo dit désinscrit est supprimé | `https://exp.host/--/api/v2/push/send` |
| Toucher la notification ouvre la carte de son `data` (`projectId`, `cardId`, vérifiés) | `src/push/PushBridge.tsx` |
| Un plan à valider (`awaitingApproval: true`, catégorie `plan_review`) porte les boutons « Valider et construire » et « Voir » | `src/push/push.ts` (`configureCategories`), `src/push/respond.ts` |

Un run de spec qui laisse la carte en attente de validation (la carte demande une revue, le plan
n'est pas encore validé, lu dans `review_state.json` comme le fait le build) n'envoie pas « Spec
terminé » mais « Plan prêt à valider », avec la catégorie `plan_review`. « Valider et construire »
ouvre l'app (sur iOS, l'appareil doit d'abord être déverrouillé : `isAuthenticationRequired`), demande
le verrouillage de l'app, puis appelle les routes du bouton Démarrer : `POST …/approve`, puis un run
`build`, seulement si l'approbation suffit. Le serveur revérifie les droits sur les deux ; un refus s'affiche et la carte s'ouvre. Il
n'y a pas de bouton « Arrêter » : le serveur ne notifie que la fin d'un run, il n'y a alors rien à
arrêter.

## Le verrouillage de l'app

Face ID, Touch ID ou l'empreinte, avec le code de l'appareil en secours (`expo-local-authentication`).
Deux réglages, gardés sur le téléphone (`expo-secure-store`, jamais sauvegardés ailleurs), dans
Réglages :

| Réglage | Par défaut | Effet |
|---|---|---|
| Demander à l'ouverture | non | Un écran couvre l'app jusqu'à la reconnaissance, et revient après une minute en arrière-plan (`RELOCK_AFTER_MS`). Il couvre les écrans sans les démonter : déverrouiller ramène où l'on était |
| Demander avant une action sensible | oui | Fusionner, créer une pull request, supprimer une carte, valider un plan depuis une notification |

Changer un réglage demande d'abord la reconnaissance : qui tient un téléphone déverrouillé ne peut
pas couper le verrouillage. Un téléphone sans biométrie ni code ne peut rien demander : les réglages
sont alors grisés et tout passe, comme l'OS le ferait. Le verrouillage n'arrête que la personne qui
tient le téléphone ; le serveur revérifie chaque action. Code : `src/auth/lock.ts`,
`src/auth/LockGate.tsx`, `src/auth/LockSection.tsx`.

Ce qui sort du serveur est le minimum : le nom du projet, le numéro de la carte, la phase et son
résultat, jamais le titre ni le texte de la carte, qui resteraient sinon dans les journaux de trois
fournisseurs. C'est aussi pourquoi l'envoi est **désactivé par défaut** : l'opérateur l'active avec
`WORKPILOT_PUSH_ENABLED=true` (voir [CONFIGURATION.md](../CONFIGURATION.md)). Une personne garde au
plus dix téléphones ; un jeton enregistré par une autre personne passe à celle-ci (un téléphone, une
personne connectée).

Pour qu'un téléphone obtienne un jeton, l'app doit être construite pour un projet EAS : son id vient
de `EAS_PROJECT_ID` (lu par `app.config.ts`), Android demande en plus le fichier Firebase du projet
(`GOOGLE_SERVICES_JSON`, un chemin) et iOS la clé APNs, que EAS gère. Sans eux (build de
développement, simulateur, web), l'app fonctionne de la même façon, sans notifications.

## Les thèmes

L'app reprend les sept thèmes de couleur de l'app de bureau (`COLOR_THEMES`), chacun en clair et en
sombre : `src/ui/palettes.ts` porte les valeurs du bloc CSS de chaque thème
(`apps/frontend/src/renderer/styles/globals.css`), le fichier dit quelle variable donne quelle
couleur. Sur le téléphone, l'accent et les couleurs d'état servent aussi de texte (un état, une
coche, un lien) sur le fond ou une carte ; là où la valeur du bureau n'atteint pas 3:1, elle est
foncée (clair) ou éclaircie (sombre) juste assez, et la ligne garde la valeur du bureau en
commentaire. Default clair garde l'accent olive plus foncé que l'app avait déjà, avec du texte blanc
dessus. Un test vérifie ces contrastes pour chaque palette.

| Étape | Où |
|---|---|
| Au démarrage, la copie du téléphone s'applique avant tout réseau | `src/ui/theme-store.ts` (expo-secure-store, déjà là pour les jetons : pas d'AsyncStorage ; `localStorage` sur le web) |
| Un fournisseur à la racine donne la palette à tous les `useTheme()`, aux en-têtes natifs et au thème de navigation | `src/ui/ThemeProvider.tsx`, `src/app/_layout.tsx` |
| Une fois connectée, la copie est réconciliée avec le compte, une fois par personne : un choix fait hors ligne part d'abord, seulement vers le compte de qui l'a fait (la copie garde son id ; celui d'une autre personne n'est jamais envoyé, il perd son attente) ; sinon le choix du serveur gagne ; un serveur sans choix reçoit celui du téléphone | `src/ui/theme-sync.ts`, `GET` et `PUT /users/me/preferences` |
| Un choix dans Réglages s'applique, est gardé sur le téléphone puis envoyé ; un envoi qui échoue reste en attente pour la prochaine synchronisation, sans erreur à l'écran | `src/ui/ThemeSection.tsx` |

Le mode `system` suit l'appareil (`useColorScheme`). Les noms des thèmes sont ceux du produit, sauf
« Default », traduit. L'app de bureau connectée à un serveur fait de même : elle lit le choix à la
connexion (`main/server-ui-preferences.ts`, canal `SERVER_AUTH_PULL_UI_PREFERENCES`) et envoie le
sien quand la personne change de thème (`SETTINGS_SAVE`). Les captures de l'e2e
(`WORKPILOT_E2E_SCREENSHOTS`) sont prises en clair puis en sombre sur la même page, sans nouvelle
connexion.

## L'interface

Un projet s'ouvre sur une barre d'onglets (`src/app/(app)/projects/[projectId]/(tabs)/`) : le
tableau, Insights, la forge, le tableau de bord, puis « Plus », qui liste les autres pages en lignes
avec ce à quoi chacune sert (`src/project/pages.ts`). Un onglet que les permissions refuseraient
est caché (`href: null`), celui de la forge seulement une fois le projet lu sans forge ; une carte,
une session ou une pull request s'ouvre au-dessus des onglets, dans la pile de l'app. Le routeur ne
donne pas le segment `[projectId]` à un onglet atteint par un tap : la mise en page des onglets le
passe par un contexte (`src/project/ProjectId.tsx`).

Les écrans partagent leurs pièces : `src/ui/components.tsx` (bouton avec icône, champ qui montre le
focus, section avec icône), `src/ui/kit.tsx` (bouton d'en-tête, puce, initiales, ligne de liste, état
vide, bouton flottant) et `src/ui/theme.ts` (échelle de texte `TYPE`, `elevation` : une ombre
douce en clair, la bordure seule en sombre). Les icônes sont celles de Feather
(`@expo/vector-icons`), dont viennent les icônes Lucide du bureau ; une icône est décorative,
le contrôle qui la porte a le libellé. Sous Jest, `jest.setup.js` remplace la police par une vue
qui garde le nom de l'icône (`icon-<nom>`).

La capture du README (`scripts/readme-screenshots/capture-mobile.cjs`) prend quatre écrans à
390 × 844 points, chacun dans un autre thème venu des préférences du compte, et les pose dans des
cadres aux mêmes proportions : rien n'est étiré.

## Pour vous, et me prévenir ailleurs

La liste des projets dit combien de cartes attendent la personne, et le bouton « Ce qui vous
attend » ouvre `src/app/(app)/inbox.tsx` : les cartes de tous ses projets qui sont en revue
humaine et sur lesquelles elle peut agir, rangées par ce qu'il y a à faire (un plan à approuver,
un run arrêté à regarder, un travail terminé à relire). Une carte réservée par une autre personne
reste à celle-ci ; une carte qu'aucune de ses permissions ne laisserait toucher n'y est pas, comme
l'écran de la carte n'en montrerait aucun bouton (`src/inbox/forMe.ts`). Aucune route nouvelle :
l'app lit le tableau de chaque projet par `GET /api/board/cards`, au plus 30 projets, donc le
serveur vérifie chaque projet comme pour son tableau ; un tableau illisible est nommé, les autres
s'affichent.

« Me prévenir ailleurs », dans les réglages (`src/app/(app)/needs-you.tsx`), règle les canaux
propres à la personne sur le serveur (`server/routers/needs_you.py`) : ntfy, Telegram, Teams, les
moments dont elle est prévenue et la langue des messages. Un secret se tape à l'aveugle et ne
revient jamais : le serveur répond `********`, et un champ laissé vide garde celui qu'il a. Un
interrupteur qui met un canal en pause renvoie ce qui n'est pas secret (le serveur ntfy, l'identifiant
Telegram), pour que le serveur ne retombe pas sur ses valeurs par défaut. Enregistrer ou tester
demande `agent.execute` ; sans lui, sans clé de secrets sur le serveur, ou tant que l'opérateur n'a
pas activé l'envoi, l'écran le dit au lieu de proposer un bouton qui serait refusé.

## Trouver et agir vite sur le tableau

Au-dessus des colonnes, un champ cherche dans le titre, le numéro et le nom de qui a pris la
carte, sans tenir compte des accents ni de la casse ; les filtres gardent les cartes de la
personne ou les types choisis (`src/board/filter.ts`, `src/board/FilterBar.tsx`). Les comptes des
colonnes suivent la recherche, et la colonne ouverte suit les résultats tant que la personne n'en a
pas choisi une.

Un appui long sur une carte (ou l'action du lecteur d'écran) ouvre ses actions rapides
(`src/board/QuickActions.tsx`) : la carte est relue (spec, approbation, runs) pour proposer ce que
son écran proposerait, mais seulement ce qu'il lance sans redemander (démarrer, approuver la spec,
arrêter, relancer le build). Fusionner, ouvrir la pull request, renvoyer avec des remarques et
supprimer restent sur l'écran de la carte, derrière sa confirmation et le verrouillage de l'app ;
« Ouvrir la carte » est toujours là. Le serveur n'a pas de route pour déplacer une carte d'une
colonne à l'autre : une carte change de colonne par ces actions, comme sur le bureau en mode
serveur. Un glisser-déposer libre aurait demandé au serveur d'écrire un statut de plan à la main,
hors des runs qui le tiennent.

Un retour haptique léger (`src/ui/haptics.ts`, `expo-haptics`) marque un changement de colonne,
un filtre, l'ouverture des actions rapides, et leur réussite ou leur échec ; rien sur le web ou
sans moteur, et un retour manqué ne fait jamais échouer l'action.

À partir de 900 points de large (une tablette, un téléphone à l'horizontale), le tableau montre
toutes ses colonnes côte à côte, comme le bureau (`src/board/WideBoard.tsx`), avec les mêmes
recherche et filtres.

## L'équipe : chat, classement et liens de replay

Le chat d'équipe d'un projet (page « Chat d'équipe » de l'onglet Plus) passe par le même canal du
flux que le tableau (`project:<id>`), ouvert par `src/project/useProjectSocket.ts`, que le tableau
et le chat partagent. Le serveur (`streaming/project_room.py`) envoie qui est là (`presence`, par id
et nom, jamais par e-mail), les 100 derniers messages à l'arrivée (`chat_history`), chaque nouveau
(`chat_message`) et la raison d'un refus (`chat_rejected`) ; `src/team/room.ts` vérifie et borne
tout avant l'écran. Le téléphone envoie `{"type": "chat_message", "message", "reply_to"?}` ; le
serveur garde la conversation (`server/services/team_chat.py`) et le téléphone ne la garde qu'en
mémoire, le temps de l'écran. Un message refusé (trop vite, indisponible) revient dans le champ.
Un lecteur (rôle `viewer`) lit sans pouvoir écrire, comme le serveur l'exige (`can_interact`) : le
téléphone ne lui propose pas d'écrire. Le navigateur ne peut pas mettre le jeton dans la poignée de
main d'un WebSocket : la version web affiche la page, l'app native parle.

Le classement (page « Classement », `analytics.read`) est celui de Pixel Office sur un serveur
(`shared_features/pixel_office.py`) : les points de la saison, sur ce projet ou toute
l'organisation, de qui a choisi de montrer son nom. Le choix est désactivé tant que la personne ne
l'active pas, ne vaut que pour sa propre ligne et le serveur l'enregistre au journal d'audit ; sans
lui, son score et ses badges ne sont montrés qu'à elle (RGPD : aucun nom sans consentement, aucun
total des autres). Les points ne lisent ni jetons ni prix, donc chaque provider compte pareil.

« Mes liens de replay » (Réglages, `lab.read`) liste les liens de replay que la personne a partagés
depuis le bureau, sur chaque projet qu'elle atteint encore (`GET /api/features/replay-shares/mine`),
avec leur état et leurs ouvertures, et arrête un lien (`DELETE /{id}?project_id=`, le serveur
revérifie l'auteur).

## La carte en profondeur : journal, fichiers, revue et mémoire

« Voir tout le journal » ouvre le journal d'une carte en plein écran
(`cards/[cardId]/logs.tsx`) : une phase à la fois, filtré aux erreurs ou sans les appels d'outils,
avec une recherche par mots. Tant qu'une phase tourne, l'écran relit `GET .../logs` toutes les
3 secondes et suit la fin, sauf si la personne coupe « Suivre la fin » ; il ne dessine que les
2 000 dernières lignes d'une phase. Un fichier modifié s'ouvre lui aussi en plein écran
(`cards/[cardId]/files.tsx`) avec les numéros de ligne avant et après, lus des en-têtes `@@`
(`src/card/patch.ts`), et le fichier précédent ou suivant. Le fichier est désigné par sa place dans
la liste des changements (`?file=`), jamais par un chemin que le serveur aurait à croire.

Sur une PR GitHub, chaque constat de la revue IA reçoit l'avis de l'équipe
(`server/routes/forge_review_feedback.py`) : utile ou pas, et pourquoi (`src/forge/ReviewFeedback.tsx`).
Il faut le droit d'écrire (`task.write`, le serveur revérifie le rôle d'auteur du projet). Un rejet
que le serveur met de côté attend un mainteneur, qui l'approuve ou l'écarte depuis la même PR. GitLab
n'a pas encore cette route : l'app n'affiche pas les boutons.

La mémoire du projet (Contexte) se gère du téléphone avec le cycle de vie du serveur
(`shared_features/context_lifecycle.py`, `src/context/MemoryViews.tsx`) : épingler un souvenir
(dans la limite du serveur), l'oublier (il part à la corbeille, jamais effacé tout de suite) et le
remettre tant que la durée de rétention court. Lire demande `insight.read`, changer
`insight.write` ; un refus du serveur (limite atteinte, souvenir épinglé, délai passé) est dit dans
la langue de l'app.

## Les runs qu'un redémarrage du serveur a interrompus

Une fois la session ouverte, `src/interrupted/InterruptedRunsGate.tsx` lit
`GET /users/me/interrupted-runs` et, s'il y en a, ouvre la même invite que le bureau au lancement
(`InterruptedRunsModal.tsx`) : le projet, le modèle, quand le serveur s'est arrêté, les étapes de la
phase et l'endroit où elle repartira. Les runs de la personne sont cochés ; ceux d'un coéquipier
(vus par un `owner` du projet) et ceux qui ne peuvent pas reprendre sont décochés. « Reprendre »
appelle la route de reprise pour chaque run coché, « Plus tard » ou la fermeture met les autres de
côté sur le serveur, donc le bureau ne les propose plus non plus. Un run refusé reste dans la liste
avec la raison du serveur. Sur la carte, un run interrompu se lit « Interrompu ». Conception :
[pause-resume.md](pause-resume.md).

## Jira

« Plus » → Jira (`projects/[projectId]/jira.tsx`, droit `integration.read`) montre les tickets
du Jira du projet, lus par le serveur avec le jeton Jira de la personne
(`shared_features/jira.py`, [jira-integration.md](jira-integration.md#mode-serveur-et-mobile)),
par pages (« Plus de tickets »). Les mots tapés filtrent d'abord ce qui est chargé, puis
« Chercher dans Jira » les envoie à la recherche du bureau ; trois interrupteurs ajoutent mes
tickets, le sprint en cours et les tickets ouverts. Chaque ticket montre son epic, son sprint
prévu et ses points. On en coche jusqu'à 20 et « Importer » en fait des cartes (`task.write`) ; un ticket déjà sur le
tableau ouvre sa carte. Sans jeton enregistré, l'écran le demande (avec l'e-mail Atlassian pour Jira
Cloud, `jira_email`) et l'envoie une fois au serveur, comme « Jetons ». Un administrateur
(`integration.write`) y règle le site, son type et la clé du projet ; les choix de retour vers
Jira du bureau sont gardés tels quels. Un refus connu du serveur arrive avec son code
(`{"detail": {"code"}}`, `ApiError.code`) et s'affiche par `errors.codes.*`.

## Ce qui vient

- Le partage vers une carte sur iOS (l'extension d'`expo-sharing`, voir « Créer une carte »), et le partage d'images.
- Les organisations de la plateforme dans l'administration.
- La publication sur l'App Store et Google Play (comptes Apple et Google, projet EAS).
