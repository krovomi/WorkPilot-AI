---
section: 🐛 Corrections
---

- **Les fichiers dont le nom porte un accent sont de nouveau réparés** après une modification qui a abîmé leurs caractères (« Libellés.resx » restait avec ses « � ») : git citait ces noms et la réparation ne les retrouvait pas.
- **La consigne sur les assemblies EBP n'est plus donnée à tous les projets .NET** : seul un projet qui les référence reçoit le paragraphe sur ces erreurs d'environnement attendues.
- **Le classement d'une modification lit les deux vrais noms d'un fichier renommé dans un dossier** (`docs/{ancien.md => nouveau.md}`) : un renommage de documentation n'était plus reconnu comme tel.
