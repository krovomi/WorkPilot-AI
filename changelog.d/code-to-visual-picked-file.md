---
section: 🐛 Corrections
---

- **Visual to Code, du code vers le schéma** : le fichier choisi est de nouveau analysé. Depuis Electron 32, l'app ne transmettait plus que son nom, jamais trouvé dans le projet, et l'analyse s'arrêtait toujours ; elle reçoit maintenant le chemin complet du fichier. Le sélecteur propose aussi les fichiers source de toutes les piles prises en charge (C#, Java, Kotlin, Go, Rust, PHP, Swift, Dart, WLangage…), pas seulement JavaScript et Python.
