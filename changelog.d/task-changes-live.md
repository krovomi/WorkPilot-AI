---
section: 🛠️ Qualité
---

- **Moteur des changements en direct d'une tâche** : l'application suit le worktree d'une tâche et
  remonte, fichier par fichier, ce qui composera la future PR (ajouts, suppressions, renommages,
  fichiers non encore commités), groupé par sous-tâche. Base du futur onglet « Changements » ;
  fonctionne en local (y compris WSL et chemins réseau, par relevé périodique) et en mode serveur.
