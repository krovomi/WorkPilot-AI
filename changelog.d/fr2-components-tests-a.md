---
section: 🐛 Corrections
---

- **App Emulator** : les journaux gardent leurs balises `[INFO]`, `[ERROR]` ou `[api]` (la première lettre était effacée avec les codes de couleur, et la couleur du niveau perdue) ; un onglet de service choisi est oublié quand une nouvelle détection arrive, et le filtre des journaux se vide en changeant d'onglet.
- **Textes en français** : l'échec d'ouverture d'un worktree dans l'IDE, les erreurs du panneau des PR GitHub (et l'annulation d'une revue), le rapport copié par le prédicteur de conflits et deux états de la session en direct n'étaient écrits qu'en anglais.
- **Prédicteur de conflits** : un refus du presse-papiers est signalé au lieu d'être ignoré, et la sortie de débogage reste défilée jusqu'en bas.
