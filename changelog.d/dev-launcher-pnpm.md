---
section: 🐛 Corrections
---

- `pnpm dev` démarre aussi sous WSL : le lanceur du frontend relance `dev:vite` avec le pnpm qui l'a lancé, au lieu du `npm` du PATH (qui peut être celui de Windows et passe alors par `CMD.EXE`).
