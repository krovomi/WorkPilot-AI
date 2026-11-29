---
section: 🐛 Corrections
---

- **Installer ou mettre à jour Claude Code ouvre bien un terminal sous Linux** : quand le terminal
  choisi dans les réglages (ou le premier terminal courant essayé) n'est pas installé, l'app essaie
  les suivants au lieu de s'arrêter sur une erreur ; sans aucun terminal, elle le dit. Les handlers
  IPC de Claude Code (version, installations, connexion des profils, usage) et l'ouverture du
  terminal sur macOS, Windows et Linux sont couverts par des tests.
