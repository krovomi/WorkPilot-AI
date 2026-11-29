---
section: 🐛 Corrections
---

- **Où lancer les longues suites (Windows)** : une build lancée par le Python d'un venv n'est plus comptée deux fois. Sous Windows, le `python.exe` du venv démarre l'interpréteur de base avec les mêmes arguments, et la machine paraissait donc deux fois plus chargée.
