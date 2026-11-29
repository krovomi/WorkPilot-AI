---
section: 🧹 Maintenance
---

- **Code mort du bureau** : une centaine de méthodes que le preload exposait au renderer sans qu'aucun écran ne les appelle sont retirées de bout en bout (méthode, type, maquettes du mode navigateur, canal IPC et handler ou émetteur du main), ainsi que quatre modules preload et cinq modules de handlers devenus vides (file d’attente, refactoring automatique, connexion Copilot, prédiction de coût, état de la mémoire) ; deux handlers d’identifiants sans appelant partent aussi. Rien ne change à l'écran. La reprise d'un build en pause reste.
