---
section: 🐛 Corrections
---

- **La détection de pile ne s'arrête plus sur un fichier inattendu.** Un fichier YAML ou `.env` qui n'est pas en UTF-8, un `package.json` ou un `composer.json` qui n'est pas un objet (ou dont les dépendances sont une liste), ou un `requirements.txt` en Latin-1 faisaient échouer l'analyse du projet (profil de sécurité, pile UI, pile de test, type de projet). Ces fichiers sont maintenant ignorés comme un fichier absent. La boucle d'apprentissage et le dossier `project/` gagnent leurs tests de bord.
