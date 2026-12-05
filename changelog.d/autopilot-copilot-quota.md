---
section: 🧹 Maintenance
---

- **Le pilote de fusion ne bloque plus une PR sur une revue Copilot qui n'a rien relu** : quand le quota Copilot du mois est épuisé, la revue IA de GitHub échoue avant de lire une ligne et le pilote étiquetait la PR `autopilot/rouge`. Il lit le journal de ce check : un arrêt pour quota ne compte plus, tout autre échec reste rouge.
