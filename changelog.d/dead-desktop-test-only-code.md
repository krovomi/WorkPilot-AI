---
section: 🧹 Maintenance
---

- **Code mort du bureau** : une quarantaine de fonctions que seuls leurs propres tests appelaient sont retirées avec ces tests (anciens calculs de progression, aides du store d'idées, du roadmap et de la recherche dans les logs, détecteurs .NET en double, aides réseau jamais branchées, service de refactorisation automatique jamais lancé…), ainsi que les sous-loggers et le bloc commenté inutilisés du logger du main. Quand un test vérifiait au passage une fonction encore utilisée, il est gardé et la vise directement. Rien ne change à l'écran.
