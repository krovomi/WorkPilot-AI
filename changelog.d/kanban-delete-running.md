---
section: 🐛 Corrections
---

- **Supprimer une ou plusieurs tâches du Kanban fonctionne aussi pour une tâche en cours** : elle est arrêtée, puis supprimée, au lieu de rester avec « Failed to delete 1 task(s) ». Une tâche dont le worktree est dans l'ancien dossier `.worktrees/` se supprime aussi. Si une carte reste, le message dit laquelle et pourquoi, en français ou en anglais.
- **« 1 tâche » au singulier dans le Kanban et les écrans de tâche** : sélection, bouton « Supprimer 1 tâche », messages de déplacement, de restauration, de conflit et de revue QA suivent le nombre.
