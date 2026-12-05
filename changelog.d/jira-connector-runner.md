---
section: 🐛 Corrections
---

- **Jira** : la connexion et l'import tournent avec le Python de WorkPilot (celui qui a les dépendances) au lieu du `python` du système, absent ou incomplet sur beaucoup de machines ; Azure DevOps aussi.
- **Jira** : un projet sans clé Jira affiche un message clair au lieu de « name 'null' is not defined », et chaque échec (identifiants refusés, projet ou ticket introuvable, instance injoignable) est expliqué en français ou en anglais.
- **Jira** : l'import lit plus de 100 tickets quand on le demande (pagination de la nouvelle recherche Jira), et les types et priorités en français (« Bogue », « Récit », « Épopée », « Haute ») donnent la bonne catégorie et la bonne priorité ; un type inconnu ne devient plus une carte « documentation ».
- **Jira** : l'interrupteur « Synchronisation auto des tickets », qui ne faisait rien, est retiré.
