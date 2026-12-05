---
section: 🐛 Corrections
---

- **L'émulateur d'application ne plante plus quand le port du serveur de dev est tout en haut de la plage** : la recherche d'un port libre s'arrête à 65535 au lieu de demander un port qui n'existe pas.
- **Sous Windows, un script de déploiement `.cmd` ou `.bat` d'un train de release se lance enfin** : la ligne passée à `cmd.exe` gardait des guillemets échappés que `cmd.exe` lit tels quels, et le script ne démarrait jamais.
- **Le rapport d'erreurs (Sentry) passe à sentry-sdk 3 sans rien envoyer de plus** : le verrou Python suit enfin les versions que requirements.txt exige, et les nouveaux réglages coupent ce que la version 3 collecte d'elle-même (identité, cookies, paramètres d'URL, corps HTTP, échanges avec l'IA et les outils MCP, pile jointe aux lignes de log).
