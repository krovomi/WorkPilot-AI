---
section: 🐛 Corrections
---

- **Tâche RUN : une étape qui ne répond pas est vraiment arrêtée.** Le délai d'une étape ne tuait que le shell : la commande qu'il avait lancée continuait et gardait la sortie ouverte, et l'exécution attendait qu'elle finisse d'elle-même. L'étape est maintenant arrêtée avec tout ce qu'elle a lancé (groupe de processus, `taskkill /T` sous Windows). Le codeur, les sessions et les phases de workflow gagnent aussi les tests de leurs cas limites.
