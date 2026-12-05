---
section: 🐛 Corrections
---

- **Mode serveur : l'import d'un projet local fonctionne de nouveau.** Le script `server.scripts.import_local_project` créait le projet sans organisation et échouait donc à chaque fois depuis le passage au multi-organisation. Le projet arrive maintenant dans l'organisation par défaut, ou dans celle nommée par `--org <slug>`. Les points d'entrée du backend (`run.py`, `start_backend.py`, `websocket_server.py`, serveurs MCP, scripts serveur, runner Auto-Refactor) gagnent leurs tests, et `run.py` passe par `foundation.platform` pour détecter Windows.
