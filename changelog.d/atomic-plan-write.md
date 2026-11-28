---
section: 🐛 Corrections
---

- **Plan d'une tâche jamais lu à moitié** : quand WorkPilot AI enregistre un changement de statut, il écrit le plan et les métadonnées de la tâche d'un seul coup (fichier temporaire puis renommage). Un agent qui lisait le plan à ce moment pouvait tomber sur un fichier tronqué et perdre le titre ou le statut de la carte.
