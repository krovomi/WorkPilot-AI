---
section: 🐛 Corrections
---

- **Plus de fausse branche « origin » dans le choix de branche d'un projet** : git abrège
  `origin/HEAD` en « origin », que les listes de branches (réglages du projet, branche de base)
  montraient comme une branche. Les handlers IPC des projets (ajout, liste, chemins, état du
  tableau, environnement Python) et de git (branches, branche principale, remotes, changement de
  branche) sont couverts par des tests sur de vrais dépôts.
