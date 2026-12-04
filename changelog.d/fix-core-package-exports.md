---
section: 🐛 Corrections
---

- **Paquet `core` du backend** : il n'annonce plus des noms qui n'existent plus (`WorkspaceManager`, `ProgressTracker`, `ClaudeClient`) ; un `from core import *` ou un simple test de présence ne lève plus d'`ImportError`. L'épinglage des serveurs MCP est couvert quand la configuration, le fichier d'épingles ou le serveur échouent.
