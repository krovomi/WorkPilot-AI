---
section: 🐛 Corrections
---

- **Context Mesh, Git en langage naturel, Code Playground, générateur de pipelines et profileur de performances arrêtés ou relancés** : arrêter une génération, ou en relancer une pendant qu'une autre tourne, n'affiche plus une erreur venue de la génération interrompue. Un résultat volumineux arrivé en plusieurs morceaux est maintenant lu en entier au lieu d'être perdu.
- **Tests** : ces vues, la programmation visuelle, l'optimiseur de prompt, les adaptateurs CI (Azure DevOps, GitHub Actions, GitLab CI, Jenkins) et le gestionnaire de profils Claude du process principal sont maintenant couverts par des tests de comportement.
