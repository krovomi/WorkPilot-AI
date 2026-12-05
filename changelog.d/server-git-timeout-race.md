---
section: 🐛 Corrections
---

- **Mode serveur, clone ou mise à jour d'un dépôt trop long** : quand la commande git se termine au moment même où son délai expire, le serveur répond toujours « délai dépassé » au lieu d'une erreur interne.
