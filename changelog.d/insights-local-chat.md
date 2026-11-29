---
section: 🐛 Corrections
---

- **Insights avec un modèle local (Ollama)** : la réponse ne montre plus les lignes internes du backend (session du client local, taille du contexte, événement du bac à sable) au-dessus du texte du modèle, et une réponse directe n'est plus suivie d'une relance « agis toi-même » qui faisait répondre le modèle deux fois.
- **Insights, tâche suggérée** : la carte créée apparaît tout de suite au tableau (elle n'y venait qu'après « Actualiser »), et une suggestion déjà sur le tableau reste « Tâche créée » quand on revient sur la page, au lieu d'offrir de créer un doublon.
- **Insights, nouvelle conversation** : une réponse encore en cours reste dans la conversation qui l'a demandée au lieu de s'afficher dans la nouvelle.
