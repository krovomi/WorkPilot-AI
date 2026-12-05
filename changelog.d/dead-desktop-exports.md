---
section: 🧹 Maintenance
---

- **Code mort du bureau** : 86 fonctions et constantes exportées que rien n'utilisait (ni l'app, ni un test, ni un script) sont retirées, ainsi que le petit serveur HTTP local que l'app ouvrait au démarrage pour un retour de connexion Copilot que plus aucun écran ne lance. Rien ne change à l'écran.
