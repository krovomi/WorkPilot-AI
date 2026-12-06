# Documentation de WorkPilot AI

Une seule racine de documentation : ce dossier. Chaque fait vit à un seul endroit ; les autres
fichiers y renvoient.

## Pour qui, quoi

| Dossier / fichier | Contenu | Statut |
|---|---|---|
| [`CLAUDE.md`](CLAUDE.md) | carte des règles et mode d'emploi de `architecture/` (les règles critiques sont dans [`../AGENTS.md`](../AGENTS.md)) | normatif |
| [`rules/`](rules/) | règles par thème : [sécurité](rules/security.md), [backend](rules/backend.md), [frontend](rules/frontend.md), [workflow](rules/workflow.md) | normatif |
| [`architecture/`](architecture/) | pourquoi chaque feature est construite ainsi, une feature par fichier | référence |
| [`SECURITY.md`](SECURITY.md) | politique de sécurité : versions supportées, signaler une vulnérabilité | public |
| [`CONTRIBUTING.md`](CONTRIBUTING.md) | contribuer : installation, style, tests, branches, PR | humains |
| [`FEATURES.md`](FEATURES.md) | toutes les features de l'app, par domaine (le README, en anglais [`../README.md`](../README.md) et en français [`../README.fr.md`](../README.fr.md), n'en garde que l'essentiel ; tout changement de l'un se reporte dans l'autre) | public |
| [`INSTALLATION.md`](INSTALLATION.md) | installer l'app ou lancer depuis les sources, providers, notes Windows, hooks, dépannage | guide |
| [`ARCHITECTURE.md`](ARCHITECTURE.md) | vue d'ensemble : agents, sous-agents, workflows, état, couches de sécurité | référence |
| [`CONFIGURATION.md`](CONFIGURATION.md) | providers, résolution des identifiants, variables d'environnement | référence |
| [`CLI-USAGE.md`](CLI-USAGE.md) | utilisation en terminal et en CI | guide |
| [`server-guide.md`](server-guide.md) | paramétrer, configurer et utiliser le serveur d'équipe, avec exemples et formats : `.env.server`, rôles, projets, quotas, app, téléphone, MCP, API | guide |
| [`server-operations.md`](server-operations.md) | exploiter le serveur multi-utilisateurs d'une équipe : déploiement, TLS, sauvegarde, mise à jour, quotas, audit | guide |
| [`server-usage-data.md`](server-usage-data.md) | ce que le serveur garde sur l'usage de ses membres (consommation, présence, connexions), combien de temps, pour le registre RGPD de l'équipe | référence |
| [`pr-captures-data.md`](pr-captures-data.md) | les captures qu'une tâche montre dans sa PR : faux à la place des données personnelles, où vont les images, combien de temps, pour le registre RGPD de l'équipe | référence |
| [`MODEL_CATALOG.md`](MODEL_CATALOG.md) | mettre à jour le catalogue de modèles livré | guide |
| [`RELEASE.md`](RELEASE.md) | publier une version | mainteneurs |
| [`linux.md`](linux.md), [`windows-development.md`](windows-development.md) | notes par plateforme | guide |
| [`brand.md`](brand.md) | identité visuelle « Plan de vol » : fichiers du logo et des icônes, couleurs, règles d'usage | référence |
| [`features/`](features/), [`integrations/`](integrations/) | une feature ou une intégration optionnelle expliquée à l'utilisateur (JEV, [pi](integrations/pi.md)…) | guide |
| [Backlog produit](https://github.com/krovomi/WorkPilot-AI/issues/343) | idées et pistes produit : une issue par piste, sous l'issue parente #343 | backlog (issues) |
| [`audit/`](audit/) | l'atlas d'architecture (`WorkPilot-architecture.html`, vue « Pour tous » lisible sans prérequis technique, feuille de route par type de tâche) et le cahier de nettoyage, avec un fichier par constat depuis F113 (`findings/`) et par annexe (`annexes/`) ; un historique, pas une règle | atlas · historique |
| [`validation/`](validation/) | captures de validation manuelle | preuves |

Les instructions des agents de code partent d'un seul fichier, [`../AGENTS.md`](../AGENTS.md) (règles
critiques, lu par tous les agents), complété par un `AGENTS.md` par dossier qui en a besoin ; chaque
agent n'a qu'un fichier fin qui y renvoie. Qui lit quoi, et pourquoi : [`architecture/agent-instructions.md`](architecture/agent-instructions.md).

## Maintenir cette documentation

- **Une règle** va dans le fichier de `rules/` de son thème. Elle n'entre dans les règles critiques
  de `../AGENTS.md` que si elle vaut partout : ce fichier est payé à chaque session, par chaque agent.
  Un `AGENTS.md` local ne fait que pointer.
- **Une justification** (« pourquoi c'est construit ainsi ») va dans `architecture/<feature>.md`,
  avec une ligne dans la table de `CLAUDE.md`.
- **Un nouvel index local** `AGENTS.md` vient avec un `CLAUDE.md` voisin qui contient `@AGENTS.md`,
  et un lien dans la liste des index locaux de `../AGENTS.md`.
- **Pas de fichier d'instructions au-delà de 200 lignes** ; au-delà, on découpe par thème.
- Un chemin cité doit exister, un lien doit résoudre : `tests/test_docs_context.py` le vérifie.
- Un compte rendu de refactoring ou de session va dans le message de commit ou la PR, pas dans un
  fichier `*_SUMMARY.md`.
