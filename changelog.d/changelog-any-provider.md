---
section: 🐛 Corrections
---

- **Changelog avec tous les providers** : la génération des notes de version et la suggestion de version passent par le provider choisi dans les réglages (Ollama, OpenAI, Copilot…), comme les autres vues. Elles exigeaient le CLI Claude et répondaient « Claude CLI not found » à qui ne l'avait pas, quel que soit le provider choisi.
