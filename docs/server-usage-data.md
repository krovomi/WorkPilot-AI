# Données d'usage du serveur : ce qui est enregistré et combien de temps

Cette page décrit, pour le registre des traitements de chaque équipe (RGPD, article 30), ce que
le serveur WorkPilot garde sur l'usage qu'en font ses membres. Elle suit le code : un ajout au
suivi d'usage la met à jour dans la même PR.

## Le traitement

| | |
|---|---|
| **Finalité** | piloter le serveur d'une équipe : consommation et coût des modèles, adoption, comptes inactifs, sécurité des connexions |
| **Responsable** | l'organisation qui héberge le serveur (WorkPilot n'en reçoit rien) |
| **Base légale** | intérêt légitime de l'employeur à piloter un outil qu'il fournit ; informer les membres avant la mise en service |
| **Personnes** | les comptes du serveur |
| **Destinataires** | les administrateurs de l'organisation, et ceux de la plateforme |
| **Sous-traitants** | aucun nouveau : les données restent dans la base du serveur, chez l'hébergeur que l'équipe a choisi |
| **Transferts hors UE** | aucun du fait de ce suivi |

## Ce qui est enregistré

| Donnée | Table | Contenu | Durée |
|---|---|---|---|
| Consommation par run et par job | `usage_records` | personne, projet, phase, type d'agent, provider, modèle, tokens en entrée et en sortie, coût estimé, date | celle de l'organisation, sinon `WORKPILOT_USAGE_RETENTION_DAYS` (365 jours par défaut) |
| Présence | `presence_days` | une ligne par personne, organisation et jour : le jour et l'heure de la dernière requête | même durée |
| Activité par page (**désactivée par défaut**) | `page_visits` | une ligne par personne, organisation, jour, app (`desktop` ou `mobile`) et page : combien de fois la page a été ouverte. La page est un nom d'une liste fermée (`kanban`, `roadmap`, `projects/cards/detail`…), jamais un projet, une carte ou un texte | celle de l'organisation, sinon `WORKPILOT_PAGE_ACTIVITY_RETENTION_DAYS` (183 jours par défaut) |
| Temps déclaré sur une tâche finie (**désactivé par défaut**) | `task_metadata.json` de la carte, clé `declaredTime` | une tranche (`lt30m`, `30m-1h`, `1-2h`… `gt5d`) et si une IA a aidé (`mix`) ou non (`manual`), **sans auteur**, jamais en minutes ; lu seulement en agrégé, à partir de 5 tâches, pour les fourchettes de temps | tant que la carte existe ; effacé de toutes les cartes de l'organisation quand elle désactive la déclaration |
| Réglages du suivi | `audit_log`, action `org.usage_settings.updated` | qui a activé ou désactivé l'activité par page ou la déclaration du temps, changé une durée, avant et après, et combien de temps déclarés ont été effacés | historique de l'audit |
| Connexions réussies | `audit_log`, action `auth.login.<méthode>` | personne, méthode (`local`, `entra`, `oidc`, `invite`), IP, navigateur, date | historique de l'audit |
| Connexions refusées | `audit_log`, action `auth.login_failed` | méthode, raison (`bad_password`, `disabled`, `unknown_account`, `provider_refused`), IP, navigateur, date ; la personne seulement si le compte existe | historique de l'audit |
| Jobs lancés | `audit_log`, action `project.job.started` | personne, projet, feature, identifiant du job | historique de l'audit |
| Exports de l'onglet Usage | `audit_log`, action `usage.exported` | qui a exporté quelle table, sur quelle période, combien de lignes | historique de l'audit |
| Message d'information lu | `audit_log`, action `usage.notice.seen` | qui l'a lu, quand, et si l'activité par page était mesurée et la déclaration du temps ouverte | historique de l'audit |
| Rapports d'usage envoyés | `usage_report_sends` | une ligne par organisation, type (`daily`, `weekly`, `monthly`) et période : comment l'envoi s'est terminé (`sent`, `failed`, `no_smtp`, `no_recipient`) et **à combien** d'adresses, jamais lesquelles | jusqu'à la suppression de l'organisation |
| Envois du rapport | `audit_log`, actions `usage.report.sent` (l'envoi planifié) et `usage.report.sent_now` (**Envoyer maintenant**, avec qui l'a demandé) | type, période, issue, nombre d'adresses | historique de l'audit |
| Réglages du rapport | `audit_log`, actions `usage.report.settings_updated` (heure, fuseau, jours, langue, noms, hebdomadaire, mensuel, avant et après) et `usage.report.recipients_changed` (les adresses ajoutées et retirées) | qui a changé quoi | historique de l'audit |
| Budgets de tokens | `usage_budgets` | un budget mensuel par personne, groupe ou projet de l'organisation (son identifiant, jamais un nom), et s'il bloque les runs | jusqu'à son retrait, celui de sa cible ou l'effacement du compte visé |
| Alertes de budget | `usage_budget_alerts` | une ligne par budget, mois et seuil (80 % ou 100 %) : le pourcentage atteint et **à combien** d'adresses l'alerte est partie | jusqu'à la suppression de l'organisation |
| Budgets et alertes | `audit_log`, actions `usage.budget.set`, `usage.budget.removed` (qui, quelle cible par son identifiant, avant et après) et `usage.budget.alert` (portée, seuil, pourcentage, nombre d'adresses) | | historique de l'audit |
| Compte effacé | `audit_log`, action `user.erased` | qui a effacé un compte, quand, combien de lignes ont été changées ; jamais quel compte | historique de l'audit |

### Ce que le tableau en montre

Une carte terminée affiche qui l'a créée, qui a lancé son dernier run (hors fusion) et ce que ses
sessions ont consommé (`shared_board/run_facts.py`). Rien de nouveau n'est enregistré pour cela :
le serveur calcule ces trois faits à chaque instantané du tableau, à partir de `specs_index`,
`agent_runs` et `usage_records`, et ne les écrit nulle part. Le nom est le nom d'affichage du
compte au moment de l'instantané ; un compte supprimé (`SET NULL`) laisse la carte sans nom. Les
voit quiconque lit le tableau du projet, qui montre déjà qui tient une carte, comme les vues
d'espace de travail montrent déjà le coût des sessions.

### Ce que les administrateurs en lisent

Les routes `/admin/usage/*` (permission `usage.read` : propriétaire et administrateur de
l'organisation, un autre rôle seulement si on la lui ajoute) calculent à chaque lecture, sur une
période de jours UTC et des filtres (personne, groupe, projet, provider, modèle), à partir des
tables ci-dessus, des runs, des jobs, des cartes et des invitations :

| Vue | Ce qu'elle montre |
|---|---|
| `summary` | tokens, coût estimé, part du budget mensuel, personnes actives sur 1, 7 et 30 jours, runs et jobs et leur taux de succès |
| `daily` | tokens et coût par jour et par provider |
| `people` | par personne (tous les membres, même sans activité) : runs, jobs, tokens, coût, providers et modèles, dernière activité ; l'activité d'un compte supprimé, sur une ligne sans nom |
| `people/{id}` | la fiche d'une personne : ses chiffres, sa chronologie (connexions, runs, jobs et **noms** des actions auditées, sans leur contenu) et ses pages |
| `models` | par provider et modèle, puis par phase : sessions, runs, réussis, échoués, coût moyen par run |
| `projects` | par projet et par phase |
| `pages` | les pages ouvertes, combien de fois et par combien de personnes |
| `delivery` | l'entonnoir d'adoption (invités, invitations acceptées, première connexion, première carte, premier merge), les tâches livrées, leur coût et le délai médian jusqu'au merge, les échecs **groupés par cause** |
| `presence` | qui est connecté maintenant (vu dans les 10 dernières minutes), ce qui tourne, les comptes dormants (aucune activité depuis 30 jours) |
| `export?view=…` | une de ces tables en CSV ; chaque export est audité |

La cause d'un échec se lit dans son message d'erreur contre une liste fermée (limite d'usage,
connexion au provider, délai dépassé, tests) : le message lui-même ne sort pas du serveur. Les
mêmes vues existent sous `/admin/platform/usage/*` pour les administrateurs de la plateforme,
toutes organisations confondues.

Dans l'app de bureau, **Administration → Usage → Chiffres** montre ces vues : une période (7 ou
30 derniers jours, ce mois-ci ou des jours choisis), les filtres, un bouton d'export CSV par
table, la fiche d'une personne en cliquant sur son nom, et la désactivation d'un compte dormant
pour qui gère les membres (`org.member.write`). Un administrateur de la plateforme y bascule sur
toute la plateforme et efface un compte depuis sa fiche. **Collecte et conservation**, à côté,
règle l'activité par page et les durées.

**Jamais enregistré** : le texte d'un prompt, du code, ce qu'une personne a tapé, un nom de
fichier, le chemin ou le corps d'une requête, un mot de passe, ni l'adresse tapée pour un compte
qui n'existe pas.

## Le rapport par e-mail

Chaque organisation reçoit chaque jour, à **9 h** par défaut, le rapport de la veille
(jour UTC). Chaque chiffre y est comparé à la veille et à la moyenne des 7 jours d'avant :
tokens et coût, part du budget mensuel ; personnes actives, nouveaux membres, comptes sans
activité depuis 30 jours ; runs, réussites, échecs, taux de succès, tâches fusionnées, coût par
tâche livrée. Suivent les 5 personnes qui ont le plus consommé, la répartition par fournisseur et
modèle, les causes des échecs (une liste fermée : limite d'usage, connexion au fournisseur, délai
dépassé, tests, autre) et l'alerte de budget à 80 % et 100 %. **Rien d'autre** : ni prompt, ni
code, ni texte saisi, ni nom de fichier, ni message d'erreur.

Il se règle dans **Administration → Usage → Rapport** (`/admin/usage/report/settings` : lecture
`usage.read`, modification `usage.write`) :

| Réglage | Défaut | Valeurs |
|---|---|---|
| Envoyé | oui | oui ou non |
| Heure | `09:00` | `HH:MM`, à la minute |
| Fuseau | `WORKPILOT_REPORT_TIMEZONE` (`Europe/Paris`) | un nom IANA (`Europe/Paris`, `America/Montreal`, `UTC`…) |
| Jours | tous | de 0 (lundi) à 6 (dimanche) : tous, les jours ouvrés, ou ceux choisis |
| Destinataires | les membres actifs dont le rôle lit l'usage (`usage.read` : propriétaire et administrateur) | jusqu'à 20 adresses ; une adresse hors de l'organisation est signalée, pas refusée |
| Langue | `WORKPILOT_REPORT_LANGUAGE` (`fr`) | `fr` ou `en` |
| Noms | oui | non : les personnes ne sont désignées que par leur rang (« Personne 1 ») |
| Hebdomadaire, mensuel | non | le rapport de la semaine passée chaque lundi, du mois passé chaque 1er, à la même heure |

Un rapport n'est envoyé **qu'une fois** : avant l'envoi, le serveur réserve sa ligne dans
`usage_report_sends`, unique par organisation, type et période ; un redémarrage ne le renvoie
pas, et un serveur arrêté à l'heure l'envoie à son retour, le même jour. Il passe par le SMTP du
serveur (`WORKPILOT_SMTP_*`), sans nouveau sous-traitant ; sans SMTP, rien ne part, l'envoi
est noté `no_smtp` et le rapport reste lisible dans l'app (`GET /admin/usage/report`).
**Envoyer maintenant** (`POST /admin/usage/report/send`) envoie le rapport de la veille tout de
suite, sans compter comme l'envoi du jour. L'effacement d'un compte retire son adresse des
destinataires de chaque organisation.

## Les budgets

En plus du budget mensuel de l'organisation (**Quotas**), **Administration → Usage → Budgets**
(`/admin/usage/budgets` : lecture `usage.read`, modification `usage.write`) fixe un budget
mensuel de tokens à une personne, à un groupe (ce que ses membres consomment dans
l'organisation) ou à un projet, compté depuis le 1er du mois (UTC). Coché **Bloquer**, un budget
épuisé refuse les nouveaux runs et jobs de ce qu'il couvre (402), comme le blocage de
l'organisation ; sinon il ne fait qu'alerter. Chaque budget, celui de l'organisation compris,
lance une alerte par mois à 80 % et une à 100 %, envoyée aux destinataires du rapport et inscrite
à l'audit ; une alerte ne nomme une personne que si le rapport nomme les personnes. Le rapport
quotidien liste les budgets au-delà d'un seuil. Le budget d'une personne disparaît avec son
compte effacé, celui d'un groupe ou d'un projet supprimé à la lecture suivante.

## L'activité par page

Elle est **désactivée** tant qu'un administrateur de l'organisation (permission `usage.write`) ne
l'active pas dans **Administration → Usage**, après avoir informé les membres de ce qui est mesuré
et pourquoi (et, en France, consulté le CSE quand il y en a un). Activée, l'app de bureau et
l'app mobile de chaque membre comptent les pages qu'il ouvre et envoient les comptes toutes les
5 minutes ; le serveur refuse tout nom hors des listes fermées
(`server/services/page_activity.py`). La désactiver efface aussitôt les comptes de
l'organisation. Chaque changement est inscrit au journal d'audit.

## Le temps déclaré sur les tâches

Les fourchettes de temps des cartes (agents seuls, avec l'aide de l'IA, sans IA,
`docs/architecture/task-time-ranges.md`) estiment des **tâches**, pas des personnes. Seul le temps
des **agents** est mesuré, et c'est du temps machine. Aucun temps humain n'est mesuré
automatiquement : ni activité, ni terminal, ni durée passée sur une carte.

Pour affiner les scénarios humains, un membre peut dire, sur une carte finie, combien de temps une
personne y a passé. C'est **désactivé** tant qu'un administrateur (permission `usage.write`) ne
l'active pas dans **Administration → Usage**, après avoir dit aux membres à quoi sert ce temps ;
le message d'information revient alors une fois à chacun. Ce qui est gardé : une tranche
(« 1–2 h ») et si une IA a aidé, sur la carte, **sans le nom** de qui l'a déclaré ; le serveur
refuse toute déclaration tant que l'organisation ne l'a pas activée (`403`), et accepte toujours
qu'on la retire. Le moteur ne s'en sert qu'en agrégé, à partir de 5 tâches, et ne montre jamais
un chiffre par personne. Comme la carte garde qui l'a créée et qui l'a déplacée, une déclaration
peut parfois être rapprochée d'une personne : c'est pourquoi elle reste facultative, en tranches,
et que la désactiver **efface** aussitôt tous les temps déclarés des cartes de l'organisation
(`server/services/declared_time.py`, le nombre effacé est inscrit au journal d'audit).

Le temps passé des tickets **Jira** importés (`jiraTimeSpentSeconds`) est le total du ticket que
Jira donne déjà à l'équipe : jamais un journal de travail ni qui l'a saisi. « Affiner avec
l'IA » (réglages du projet) envoie au modèle choisi le titre, le début de la description, le type
et les points de 30 cartes au plus : aucun nom, aucun temps.

## Ce que voient la supervision et les traces

Les métriques Prometheus (`/metrics`) et la page de santé ne comptent que par organisation, par
fournisseur et par état : jamais une personne, un projet ni un chemin. Les traces OpenTelemetry
des requêtes, quand l'opérateur en active l'envoi vers son propre collecteur, ne portent que la
route (son modèle, pas l'adresse réelle), la méthode et le code de réponse. Rien n'est envoyé
ailleurs que là où l'opérateur l'a configuré : pas de nouveau sous-traitant.

## Combien de temps

Chaque organisation règle sa durée dans **Administration → Usage** : une pour la consommation et
la présence, une pour l'activité par page, de 30 à 3650 jours. Laissée vide, elle suit le
serveur : `WORKPILOT_USAGE_RETENTION_DAYS` (365 jours par défaut) et
`WORKPILOT_PAGE_ACTIVITY_RETENTION_DAYS` (183 jours, soit 6 mois), ramenés entre 30 et 3650. Le
serveur efface chaque heure ce qui est plus vieux. La présence s'écrit au plus toutes les
5 minutes par personne : on sait qu'une personne a utilisé le serveur tel jour, et jusqu'à quelle
heure, pas ce qu'elle y a fait.

## L'information des membres

À sa première connexion dans une organisation, chaque membre voit un message qui dit ce qui est
mesuré (tokens, runs, jobs, connexions, présence, l'activité par page si elle est activée, et la
possibilité de déclarer le temps d'une tâche finie si elle est ouverte),
combien de temps c'est gardé et quels rôles le lisent (`GET /users/me/usage-notice`). Le lire
inscrit `usage.notice.seen` au journal d'audit, avec ce qui était mesuré à ce moment : c'est la
preuve que la personne a été informée. Le message revient une fois quand l'organisation active
l'activité par page, et une fois quand elle ouvre la déclaration du temps.

## Les droits des personnes

- **Accès** : chacun voit dans **Mon usage** (Paramètres de l'app de bureau, en mode serveur) exactement ce que les administrateurs voient de lui
  dans l'onglet Usage (`GET /users/me/usage`), et quels rôles de l'organisation le lisent.
- **Portabilité** : **Mon usage** exporte en un fichier JSON tout ce que le serveur garde de son
  usage, dans toutes ses organisations (`GET /users/me/usage/export`) : compte, consommation,
  présence, pages, entrées d'audit qui le concernent (avec IP et navigateur), runs et jobs.
- **Effacement** : un administrateur de la plateforme efface un compte
  (`POST /admin/users/{id}/erase`, en retapant son adresse). Partent avec lui ses sessions,
  appareils, secrets, préférences et appartenances ; ses lignes de consommation, de présence et
  de pages, ses runs, ses jobs et ses entrées d'audit restent **sans personne** (`SET NULL`), donc
  les totaux de l'organisation restent justes sans le nommer. Avant cela, le serveur efface l'IP
  et le navigateur de ses entrées d'audit, remplace son identifiant et son adresse par `erased`
  dans les entrées des autres qui le nommaient, et supprime les invitations à son adresse.
  L'audit garde qu'un compte a été effacé, par qui et quand, jamais lequel (`user.erased`). Les
  fichiers d'un projet (cartes, mémoires) sont le travail de l'équipe et restent tels quels.
- **Opposition** : l'activité par page reste désactivée, ou se désactive (ses comptes sont alors
  effacés) ; un temps déclaré se retire de la carte à tout moment, et la déclaration se ferme pour
  toute l'organisation (les temps déclarés sont alors effacés) ; pour la consommation et la présence, qui servent aussi aux quotas et aux budgets,
  l'organisation abaisse la durée jusqu'à 30 jours.

Sur le téléphone, **Réglages → Mon usage** montre la même chose sur 30 jours, partage le fichier
JSON de tout ce qui est gardé et relit le message de ce qui est mesuré ; l'app mobile affiche ce
message une fois par organisation, comme l'app de bureau.
