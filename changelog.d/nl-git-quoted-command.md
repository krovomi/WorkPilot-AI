---
section: 🐛 Corrections
---

- **Git en langage naturel : une commande citée dans une phrase est lue sans la fin de la phrase.** Quand le modèle répondait « Lancez `git branch -a` pour les voir », la commande jouée gardait « pour les voir » ; elle s'arrête désormais au backtick fermant. Les runners du backend gagnent aussi les tests de leurs refus et de leurs cas limites.
