---
section: 🐛 Corrections
---

- **Captures de PR sous Windows** : la branche des images recevait un commit vide, car git y ignorait les chemins reçus par un tube texte (terminés par « \r »). La liste des fichiers passe désormais terminée par NUL.
- **Live Companion** : les fichiers surveillés gardent un seul chemin (« src/a.ts ») sur tous les systèmes, donc une modification puis une suppression visent la même entrée sous Windows.
