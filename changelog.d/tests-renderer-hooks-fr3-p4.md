---
section: 🐛 Corrections
---
- Terminal PowerShell sous Windows : Claude démarre bien dans le dossier de la tâche (`Set-Location -LiteralPath` au lieu de `cd /d`, que PowerShell refusait).
- Détection de la forge d'un projet : une URL de remote qui porte un utilisateur ou un jeton (`https://user@github.com/…`) est reconnue.
