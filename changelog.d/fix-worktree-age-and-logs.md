---
section: 🐛 Corrections
---

- **Âge d'un worktree** : la date du dernier commit est lue au format ISO strict de git, sans conversion maison qui pouvait perdre l'âge d'une tâche.
- **Journal des workflows** : le fichier `logs/workflow.log` est écrit en UTF-8 sur tous les systèmes, accents compris sous Windows.
- **Sorties de build** : sans base commune avec la branche de départ, WorkPilot ne tente plus de restaurer les fichiers `bin/` et `obj/` depuis une source vide.
