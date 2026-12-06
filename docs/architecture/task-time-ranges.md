---
feature: Fourchettes de temps des tâches (agents, mix, sans IA)
summary: >-
  Chaque carte estimée reçoit trois fourchettes (20e–80e centile) : agents seuls, une personne
  aidée de l'IA, une personne sans IA, avec leur source et leur fiabilité. Moteur pur, sans
  modèle, calibré sur le temps mesuré des agents du projet ; les points restent l'unité du sprint.
---

# Fourchettes de temps des tâches

Demandé le 6 décembre 2026 : « une fourchette réaliste du temps estimé sur la tâche (Full IA, homme
sans IA, et un mix des 2), pour avoir une idée du temps passé ». Solution choisie : la **règle des
temps** (maquette https://claude.ai/artifact/8UChreKeF54K2mzxHrg3UY), découpée en cinq lots.
Ce fichier décrit le moteur (lot 1) et le contrat que les lots suivants lisent.

## La règle qui change

Jusqu'ici le produit n'estimait aucune durée (règle 13 d'`AGENTS.md`, « Aucune estimation de
durée »). Elle devient « **Durée estimée : en fourchette sourcée** » :

- Toujours une fourchette (20e–80e centile, avec sa médiane), jamais un chiffre seul ;
- toujours sa source (mesuré, Jira, déclaré, barème, facteur, valeurs de départ) et sa fiabilité ;
- les **points restent l'unité du sprint** : vélocité, capacité et « Proposer le sprint » ne
  changent pas, les durées sont dérivées des points et de l'historique, affichées à côté ;
- un agent n'annonce toujours pas de durée dans ses propres messages ;
- Smart Estimation continue de retirer son chiffre de durée unique avant l'écran
  (`smart_estimation_runner.py`) : ce chiffre générique n'a ni fourchette ni historique du projet.

## Les trois scénarios et leurs sources

Chaque scénario prend la meilleure source disponible et descend d'un cran quand elle manque ;
la fourchette s'élargit et la fiabilité baisse d'autant.

| Scénario | Sources, de la meilleure à la plus simple | Fiabilité |
|---|---|---|
| `agents` : les agents seuls | `measured` : temps de travail des agents des tâches finies de la même catégorie (au moins 5) ; `measured_project` : toutes catégories ; `defaults` | `high` si ≥ 10 tâches et haut / bas ≤ 3, sinon `medium` ; `low` pour les valeurs de départ |
| `manual` : une personne sans IA | `jira` : temps passé des tickets Jira importés (`jiraTimeSpentSeconds`, lot 4) ; `scale` : le barème de l'équipe ; `defaults` | `jira` comme ci-dessus ; `scale` `medium` ; `defaults` `low` |
| `mix` : une personne aidée de l'IA | `declared` : temps déclarés sur les tâches faites avec l'IA (`declaredTime`, lot 4) ; `factor` : la fourchette `manual` × le facteur d'aide | `declared` comme ci-dessus ; `factor` `low` |

À la fourchette des agents s'ajoute, à part, la relecture de la PR par une personne
(`reviewMinutes`, 10–30 min par défaut).

Le temps des agents est **mesuré** : `taskRunDurations(statusHistory).agentMs`
(`shared/utils/task-run-duration.ts`), le temps passé en cours ou en revue IA, sur une carte
finie (`isTaskEffectivelyComplete`). Une carte sans points (ni Smart Estimation ni story points
Jira) n'a pas de fourchette et ne sert pas d'exemple.

Le facteur d'aide par défaut (0,5–1,0) est large exprès : un essai contrôlé a mesuré une tâche
isolée faite 55,8 % plus vite avec Copilot (Peng et al., 2023, arXiv 2302.06590), un autre des
développeurs expérimentés 19 % plus lents dans leur propre dépôt (METR, juillet 2025). Chaque
équipe le règle, et les temps déclarés le remplacent dès qu'il y en a assez.

## Le modèle

Le même que la calibration de Smart Estimation (`estimation_calibration/model.py`), pour les
mêmes raisons : quelques dizaines de tâches par dépôt, pas de régression.

1. Chaque exemple devient un **ratio** : ses minutes sur la médiane de référence à ses points.
   La référence est une table par points (1, 2, 3, 5, 8, 13), interpolée sur une échelle
   log-log entre deux points et prolongée au-delà de 13 (story points Jira, bornés à 100).
   Agents : les valeurs de départ ; `manual` et `mix` : le barème de l'équipe (ou celui de départ).
2. Les ratios hors des barrières de Tukey (1,5 × IQR, plancher d'écart à 10 % de la médiane) sont
   écartés : une tâche qui a tourné toute une nuit ne déplace rien.
3. Avec au moins 5 ratios, la fourchette est le 20e–80e centile des ratios et la médiane leur
   médiane, appliqués à la référence de la carte ; sinon, la source suivante.

Les valeurs de départ (`shared/time-ranges/defaults.json`) : agents 5–20 min pour 1 point à
50–200 min pour 13 ; une personne sans IA 1–2 h pour 1 point à 21–42 h pour 13 ; journée de 7 h.

**Un total** (un sprint) n'additionne pas les bornes : chaque fourchette est lue comme une loi
log-normale (σ tiré de la largeur 20e–80e) et la somme suit l'approximation de Fenton–Wilkinson.
Les écarts se compensent en partie : la somme des bornes basses serait un meilleur cas qui
n'arrive jamais.

**La fiabilité vérifiée** : `rangeHitRate` refait l'estimation de chacune des 30 dernières tâches
finies sans elle (comme avant qu'elle tourne) et compte celles dont le temps réel tombe dans la
fourchette. Une fourchette 20e–80e bien calibrée en contient environ 60 %.

## Où vit le code

```
apps/frontend/src/shared/types/time-ranges.ts     contrat : scénarios, sources, réglages, déclarations
apps/frontend/src/shared/utils/time-ranges.ts     le moteur (bureau, et client du mode serveur)
apps/frontend/src/shared/time-ranges/defaults.json valeurs de départ, lues par les deux moteurs
apps/frontend/src/shared/time-ranges/cases.json    cas dorés : les deux moteurs doivent les rendre
apps/backend/estimation_calibration/time_ranges.py le jumeau Python (instantané serveur, mobile)
```

| Fonction (TS / Python) | Rôle |
|---|---|
| `resolveTimeSettings` / `resolve_settings` | réglages du projet, valeurs illisibles remplacées par le défaut |
| `buildTimeHistory` | exemples d'un tableau : agents mesurés, Jira, déclarés |
| `estimateTime` / `estimate`, `estimateTaskTime` | les trois fourchettes d'une carte |
| `sumTimeRanges` / `sum_ranges`, `timeTotals` | total probabiliste d'un ensemble de cartes |
| `timeGain` | le temps gagné : médiane sans IA moins le temps réel des agents (ou leur médiane) |
| `rangeVerdict`, `rangeHitRate` | réel contre fourchette ; taux de réussite sur les tâches récentes |
| `workDurationParts` | arrondi de lecture : 5 min, ½ h, ½ journée |

Ce que les vues partagent (lots 2 à 4), pour qu'elles ne se marchent pas dessus :

| Fichier | Rôle |
|---|---|
| `renderer/hooks/useTimeEstimates.ts` | l'historique d'un tableau calculé une fois, les réglages du projet ouvert, `estimate(task)` |
| `renderer/components/time-ranges/TimeRangeRule.tsx` | la règle : trois traits sur une échelle log de 5 min à 3 semaines, temps réel (trait foncé), agents au travail (point qui pulse), lue d'une phrase par les lecteurs d'écran |
| `renderer/components/time-ranges/rule-scale.ts` | l'échelle, ses graduations, les couleurs (violet, sarcelle, orange : teintes moyennes lisibles sur les sept thèmes, sans `dark:` ; jamais `amber` ni `green`, réservées aux statuts par `tests/test_renderer_status_colors.py`) |
| `renderer/components/time-ranges/time-range-format.ts` | « 25–50 min », « 6 h – 1,5 j », dans la langue de l'app |
| `tasks:timeRanges.*` (en, fr) | unités, scénarios, sources, fiabilités, graduations |

Les réglages vivent dans les réglages du projet (`ProjectSettings.timeEstimates`) :
`enabled`, `manualScale` (heures bas / haut par points), `mixFactor`, `reviewMinutes`,
`hoursPerDay`, `declareTime`. Tous facultatifs.

## Où la règle s'affiche (lot 2)

Chaque vue lit `useTaskTime(task)` (`components/time-ranges/task-time.ts`) : les trois fourchettes,
le temps réel des agents une fois la tâche finie, leur temps jusqu'ici pendant qu'ils travaillent
(`liveAgentMinutes`, l'étape ouverte de l'historique des statuts comprise, avancée toutes les 30 s
et seulement sur une carte au travail) et le verdict réel contre fourchette (`rangeVerdict`).
`useTimeEstimates` garde réglages et historique en cache au niveau du module : un tableau de
centaines de cartes calcule son historique une fois par changement de la liste, pas une fois par carte.

| Vue | Fichier | Ce qu'elle montre |
|---|---|---|
| Carte du Kanban | `TaskCardTime.tsx` (dans `TaskCard.tsx`, mémo `sameTimeInputs`) | la mini-règle, les trois fourchettes (pastille de couleur, chiffres en couleur du texte : lisibles sur les sept thèmes), « agents · 20 min pour l'instant » pendant le run, « 20 min · dans la fourchette » une fois fini |
| Aperçu au survol | `TaskTimePreview.tsx` (dans `kanban/TaskCardPreview.tsx`) | chaque fourchette avec sa source, le nombre de tâches, sa fiabilité ; la relecture de la PR à part |
| Détail, onglet Avancement | `TaskTimeEstimateCard.tsx` (carte `timeEstimate` de `panel-sections.ts`) | une piste par scénario sur la même échelle graduée (5 min … 3 sem.), le réel et le verdict, le temps gagné (`timeGain`) ou le gain prévu ; la mention que seul le temps des agents est mesuré |
| Liste | `TimeRangeCell.tsx` (colonne `time` de `lib/kanban-list.ts`) | une courte règle et la fourchette des agents ; tri par leur médiane |
| Frise | `kanban/BoardTimeline.tsx` | l'infobulle de la barre ajoute les trois fourchettes et le réel (`timeSummary`) |

Une carte sans points ne montre rien (un tiret dans la liste). Rien n'est affiché par personne.

## Les sources humaines (lot 4)

- **Jira** : le connecteur demande le champ système `timespent` (secondes passées sur le ticket
  lui-même, sous-tâches à part) ; `jiraTrackedMetadata` (bureau) et `tracked_metadata`
  (`shared_features/jira_cards.py`, serveur) l'écrivent en `jiraTimeSpentSeconds` à l'import et à
  « Actualiser depuis Jira », et le retirent quand le ticket n'a plus rien. Jamais un journal de
  travail ni son auteur.
- **Paramètres › Projet › Temps estimés** (`settings/time-estimates/`) : d'où vient chaque
  scénario aujourd'hui et combien d'exemples manquent, le barème de l'équipe dessiné sur la règle,
  le facteur d'aide en pourcentage, la relecture, la journée, et l'interrupteur de déclaration.
- **Affiner avec l'IA** (`main/time-ranges/scale-refine.ts`, IPC `TIME_RANGES_REFINE_SCALE`) : le
  modèle de la personne, quel que soit son fournisseur (`runOneShotLLM`), lit au plus 30 cartes
  estimées (titre, début de description, type, points, en données citées) et propose un barème ;
  chaque niveau est relu (présent, positif, borné, jamais plus court que le précédent), sinon rien.
  Rien n'est enregistré tant que la personne ne l'applique pas, puis n'enregistre ses réglages.
- **Déclaration** (`components/time-ranges/DeclaredTimeControl.tsx`, affiché par la carte
  « Temps estimé » du détail) : sur une carte finie, une tranche et avec ou sans IA, enregistrée
  comme toute métadonnée (`saveCardMetadata`). Autorisée par `declareTime` du projet ; sur un
  projet serveur, par l'interrupteur `declared_time` de l'organisation
  (`useDeclareTimeAllowed`, lu dans le message d'usage). Le serveur la refuse (`403`) quand
  l'interrupteur est coupé (`shared_board/api.py`) et l'efface de toutes les cartes quand on le
  coupe (`server/services/declared_time.py`).

## Mode serveur et téléphone (lot 5)

Le bureau connecté à un serveur n'a besoin de rien de plus : l'instantané du tableau lui sert déjà
`status_history.json` et `task_metadata.json` de chaque carte, et `useTimeEstimates` calcule comme
pour un projet local. Le téléphone ne fait tourner aucun moteur : la route
`GET /api/board/time-estimates?project_id=` (`shared_board/time_estimates.py`, droit `task.read`)
calcule avec le jumeau Python, à partir des mêmes deux fichiers lus dans le clone (500 cartes au
plus, liens symboliques ignorés), et rend `{enabled, hoursPerDay, cards: {id: {estimate,
actualMinutes}}}`. Les points se lisent comme `taskPoints`, le temps des agents comme
`actualAgentMinutes` (en cours et revue IA, sur une carte finie). Les réglages « Temps estimés »
d'un projet vivent sur chaque bureau : le serveur prend les valeurs de départ. Les temps déclarés ne
sont lus que tant que l'organisation permet la déclaration (`usage_settings.declared_time`), et la
notice d'usage du téléphone le dit alors en une ligne (`usageNotice.declaredTime`).

| Écran mobile | Fichier | Ce qu'il montre |
|---|---|---|
| Tableau | `board/CardRow.tsx` + `time-ranges/TimeRule.tsx` | la mini-règle à trois pistes et le trait du temps réel, lue d'une phrase par le lecteur d'écran |
| Carte | `time-ranges/TimeSection.tsx` | la règle graduée, chaque fourchette avec sa source, ses tâches et sa fiabilité, la relecture de la PR, le réel et le temps gagné, la mention RGPD |

Captures du README : `time-ruler`, `sprint-time`, `time-reports` (`capture-desktop.cjs`) ; les
données de démo donnent aux tâches finies des runs d'agents de quelques minutes (`run()` de
`demo-data.js`), comme dans la vraie vie, pour que les fourchettes mesurées le soient aussi.

`time-ranges/format.ts` reprend l'arrondi et l'échelle du bureau ; les clés sont `timeRanges.*`
dans `src/i18n/{en,fr}.json`. La route est relue quand une carte change de colonne.

Le total d'un sprint en « mix » ne dépasse jamais celui « sans IA » quand le facteur d'aide de l'IA
vaut au plus 1 (`timeTotals`) : chaque carte y est plus rapide, la somme aussi, même si
l'approximation de Fenton–Wilkinson, élargie par l'écart du facteur, dirait le contraire.

## RGPD

On estime des **tâches**, pas des personnes.

- Seul le temps des **agents** est mesuré (temps machine, déjà dans l'historique des statuts).
- Aucun temps humain n'est mesuré automatiquement : ni activité, ni terminal, ni durée en revue.
- Aucune fourchette, aucun total, aucun classement **par membre**.
- Le temps déclaré (`declaredTime`) est facultatif, éteint par défaut (`declareTime`), enregistré
  sur la carte **sans auteur**, en tranches (`lt30m` … `gt5d`), jamais en minutes ; il ne sert
  qu'agrégé, à partir de 5 tâches. En mode serveur, un admin l'active pour l'organisation, avec
  une note aux membres (le message d'usage revient une fois), il entre au registre
  `docs/server-usage-data.md`, et le couper efface les temps déclarés de l'organisation.

## Les lots

| Lot | Contenu |
|---|---|
| 1 | ce moteur, son jumeau Python, la règle 13 réécrite |
| 2 | la règle sur la carte (trois traits sur une échelle log de 5 min à 3 semaines, temps réel, agents au travail), l'aperçu au survol, la carte « Temps estimé » du détail, liste et frise |
| 3 | la planification du sprint (bouton Points / Temps, totaux, temps gagné), « Estimé contre réel » et « Temps gagné » dans les Rapports |
| 4 | les sources humaines : temps passé Jira à l'import, « Affiner avec l'IA » (tous providers), déclaration facultative, réglages |
| 5 | mode serveur (instantané), carte mobile, README EN/FR, FEATURES, wiki, captures |
