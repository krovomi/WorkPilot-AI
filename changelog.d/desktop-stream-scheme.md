---
section: 🔒 Sécurité
---

- **Flux en direct du bureau (mode serveur)** : l'app ne suit l'adresse de flux annoncée par le serveur que si elle est chiffrée (`wss://`), ou en `ws://` vers cette machine ou le réseau local, sans identifiants dans l'adresse ; sinon elle prend l'adresse par défaut du serveur, comme l'app mobile.
