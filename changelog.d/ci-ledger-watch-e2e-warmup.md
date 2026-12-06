---
section: 🧪 Filets de test
---
- **CI plus stable** : le test qui surveille les fichiers de coûts réécrit le fichier jusqu'à ce que le changement soit annoncé (macOS peut manquer une écriture faite juste après le début de la surveillance), et les tests E2E démarrent l'app une première fois avant le premier test, pour que son démarrage à froid ne compte contre aucun test. Le test de démarrage de l'App Emulator fait avancer son horloge simulée jusqu'à la fin du démarrage, même quand la réponse de la vérification du port arrive en retard, et le test de l'installation d'Ollama ouvre une connexion neuve à chaque requête au lieu de réutiliser une connexion déjà fermée par le test précédent.
