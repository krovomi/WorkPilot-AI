# Identité visuelle WorkPilot : « Plan de vol »

Le symbole est un **W tracé en quatre jambes**, une par étape de la chaîne d'agents : planifier,
coder, tester, ouvrir la pull request. Chaque jambe est plus vive que la précédente et passe
par-dessus elle. Choisi le 2026-12-06 parmi trois directions (planche de travail hors dépôt).

## Fichiers

| Où | Quoi |
|---|---|
| [`.github/assets/brand/svg/`](../.github/assets/brand/svg/) | Sources vectorielles : icône d'app (pleine et simplifiée ≤ 32 px), grilles macOS et iOS, symbole seul (sur sombre, sur clair, monochrome `currentColor`), logos horizontal et empilé, bannières README EN/FR claires et sombres, aperçu réseaux, icône adaptative Android, écran de démarrage, installeur, fond DMG, favicon |
| [`.github/assets/brand/png/`](../.github/assets/brand/png/) | Exports pour le README, le wiki et les réseaux |
| `apps/frontend/resources/` | Icônes Electron : `icon.png`, `icon-256.png`, `icon.ico` (16 → 256), `icon.icns` (16 → 1024), `icons/` (Linux), `dmg-background.png` |
| `apps/frontend/src/renderer/components/brand/BrandMark.tsx` | Le symbole dans l'app, aux couleurs du thème |
| `apps/backend/server/assets/email-logo.png` | Logo horizontal sur fond clair, en tête des e-mails HTML du serveur d'équipe (pièce intégrée, `server/services/email_brand.py`) |

Les textes des SVG sont vectorisés (Inter Display, la police de l'app, licence OFL) : ils
s'affichent partout, GitHub compris, sans police installée.

## Couleurs

| Nom | Valeur | Rôle |
|---|---|---|
| Encre | `#0E1014` | Fond de l'icône, texte sur fond clair |
| Signal | `#EAF26C` | Couleur de marque : 4e jambe, « AI » du logo |
| Signal 3 · 2 · 1 | `#CAD254` · `#A6AE46` · `#80873A` | 3e, 2e et 1re jambes sur fond sombre |
| Olive | `#56601A` | Signal sur fond clair (4e jambe, « AI ») |
| Papier | `#F6F6F0` | Fond clair |
| Ardoise | `#272B33` | Surfaces sombres |

**Dans l'app, la marque suit le thème** : `BrandMark` peint ses quatre jambes en `--primary` à
45, 65, 85 et 100 %. Elle ne jure avec aucun des sept thèmes et ne sert jamais de couleur de
statut (succès, erreur), qui reste aux jetons `--success`, `--warning`, `--destructive`, `--info`.
Les couleurs fixes ci-dessus ne valent que hors de l'app : icônes, README, installeurs, réseaux.

## Règles d'usage

- **Zone de protection** : autour du logo, au moins deux fois l'épaisseur d'une jambe.
- **Tailles minimales** : à 32 px et moins, la variante simplifiée (`icon-app-small.svg`, jambes
  plus épaisses) ; symbole d'au moins 20 px de haut dans un logo.
- **Ordre** : les jambes vont de la plus discrète à la plus vive, de gauche à droite.
- **À éviter** : pivoter le W, changer l'ordre des jambes, ajouter un dégradé, une ombre ou un
  contour, le poser sur une photo chargée.

## À faire à la main

- **Aperçu social du dépôt** : GitHub ne le lit pas dans le dépôt, il se téléverse dans
  Settings › General › Social preview, avec
  [`social-preview-en.png`](../.github/assets/brand/png/social-preview-en.png).
