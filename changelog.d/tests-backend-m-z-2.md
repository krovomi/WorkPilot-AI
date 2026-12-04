---
section: 🐛 Corrections
---

- **Incidents OpsGenie : une alerte avec des étiquettes est bien lue** : OpsGenie envoie ses étiquettes sous forme de liste (`clé:valeur` ou simple mot). Une alerte qui en portait était refusée ; elle devient maintenant une carte comme les autres.
- **Skills : une construction ne supprime plus le fichier `skills-lock.json` qu'elle vient d'écrire** : un fichier de verrou modifié à la main qui se listait lui-même dans `emitted` était effacé à la fin de la construction.
- **Cerveau partagé : le design system d'un projet n'est plus réécrit à chaque merge** : la comparaison avec la note déjà classée ignorait la section de liens ajoutée par le cerveau, si bien qu'une note inchangée était réécrite (et synchronisée) à chaque merge.
