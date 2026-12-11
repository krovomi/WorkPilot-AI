---
section: 🔒 Sécurité
---

- **Git lancé par WorkPilot AI sur l'ordinateur** : comme le serveur pour ses propres lectures, l'app de bureau et le backend local lancent leur git (changements d'une tâche, revue, fusion, création de PR, captures…) sans les hooks du dépôt ni son moniteur de fichiers (`core.fsmonitor`). Le git que vous lancez vous-même, dans un terminal ou votre éditeur, n'est pas concerné. Dans un dépôt qui range des fichiers dans Git LFS, WorkPilot AI envoie ces fichiers avant de pousser une branche, comme le faisait le hook `pre-push` de git-lfs.
