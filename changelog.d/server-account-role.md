---
section: 🔒 Sécurité
---

- **Mode serveur, rôle de plateforme** : un changement du rôle d'un compte (administrateur du serveur ou non) s'applique dès sa requête suivante, sur l'API comme sur le flux en direct, sans attendre l'expiration de son jeton ; un jeton qui ne nomme plus aucun compte n'ouvre plus rien.
