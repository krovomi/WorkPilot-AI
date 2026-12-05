---
section: 🐛 Corrections
---

- **API Explorer (.NET)** : un DTO qui déclare un tableau nullable (`string[]? Tags`) ne fait plus échouer la lecture du projet. Le membre `T?` d'un DTO générique (`ApiResponse<T>`) prend le type de son argument, et `[property: JsonPropertyName("…")]` sur un membre de `record` donne bien son nom JSON au champ.
- **API Explorer (Go)** : un bloc `r.Route("/users", …)` de chi imbriqué dans un autre garde le préfixe du bloc parent (`/admin/users/{id}` au lieu de `/users/{id}`).
- **API Explorer (Rails)** : un commentaire en fin de ligne (`get 'search', to: 'search#index' # …`) ne fait plus disparaître la route de la ligne suivante, et `on: :collection` / `on: :member` placent la route sur la ressource (`/photos/search`, `/photos/{id}/publish`).
