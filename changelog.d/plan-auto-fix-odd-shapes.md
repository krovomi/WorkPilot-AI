---
section: 🐛 Corrections
---

- **Plan d'implémentation de forme inattendue** : un plan dont les phases ou les sous-tâches ne sont pas une liste d'objets (un nombre, un texte) ne fait plus planter sa réparation automatique ; ce qui peut être réparé l'est, le reste est laissé tel quel et le validateur dit ce qui ne va pas, et les outils de l'agent (statut de sous-tâche, validation QA) répondent par une erreur lisible.
