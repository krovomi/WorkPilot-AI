---
section: 🐛 Corrections
---

- **« Ouvrir un terminal » ne fige plus l'app sous Linux** : le terminal s'ouvre à part, au lieu
  que l'app attende qu'on le ferme (konsole, xterm). Les handlers IPC des réglages (sauvegarde,
  migrations, dialogues de dossier, création de projet, terminal, correcteur orthographique,
  `.env` du backend) et ceux des identifiants (fournisseur actif, usage, statut et mise à jour de
  Codex) sont couverts par des tests.
