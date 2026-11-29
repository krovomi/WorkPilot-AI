---
section: 🐛 Corrections
---

- **Notebooks : le graphe des cellules ne voit plus de faux changements** : définir une fonction qui modifie une variable du notebook n'est plus compté comme une modification de cette variable, les variables locales d'une fonction ou d'une classe imbriquée ne passent plus pour des noms du notebook, et une fonction définie dans un `if` est bien vue comme définie.
- **Notebooks : une cellule avec une fonction `async def` peut être extraite** : un `await` à l'intérieur d'une fonction asynchrone n'est plus pris pour un `await` au niveau de la cellule.
