---
section: 🐛 Corrections
---

- **L'app efface d'elle-même un dépôt de forge recopié d'un autre projet** : au démarrage, un projet dont le dépôt GitHub, GitLab, Azure DevOps ou Bitbucket enregistré n'est aucun de ses remotes mais celui d'un autre projet (ou de WorkPilot lui-même) le voit vidé ; ses pages reprennent alors son propre remote. Plus besoin de passer par le bouton « effacer ». Un fork qui suit son dépôt amont garde son réglage.
