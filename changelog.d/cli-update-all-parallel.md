---
section: ✨ Nouveautés
---

- **« Tout mettre à jour » lance toutes les mises à jour des CLI en même temps** au lieu de l'une après l'autre : chaque ligne du panneau « Outils CLI » affiche sa propre mise à jour en cours, le bouton compte celles qui sont terminées (« Mise à jour… 1/3 ») et un échec n'arrête pas les autres. Seules les mises à jour par pnpm ou Homebrew, qui partagent un état pour tous les paquets globaux, attendent leur tour entre elles ; npm et les outils de mise à jour propres à chaque CLI tournent côte à côte.
