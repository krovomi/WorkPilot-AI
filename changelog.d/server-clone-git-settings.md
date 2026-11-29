---
section: 🔒 Sécurité
---

- **Mode serveur, lectures git du serveur** : quand le serveur lit lui-même le dépôt d'un projet (changements d'une carte, vagues d'exécution, comparaison des builds, mise à jour du clone), il s'en tient aux réglages git d'un clone ordinaire et lance git sans hooks. Un clone aux réglages inhabituels le dit (« réglages git que le serveur ne lit pas ») au lieu d'afficher ses changements.
