---
section: 🧹 Maintenance
---

- **Code mort du bureau, suite** : une soixantaine d'actions de stores et d'aides que rien n'appelait sont retirées. Cela couvre les réglages de police du terminal réglage par réglage, les préférences de colonnes du Kanban, les annonces de glisser au clavier, l'ancien formatage de dates relatives, les abonnements au registre des opérations et des détecteurs de branche. Les tests qui vérifiaient au passage un comportement encore utilisé sont gardés et passent par l'action vivante. Rien ne change à l'écran.
- **Mode Swarm, côté bureau** : le store, le pont preload, les handlers et les canaux IPC qui lançaient un swarm depuis l'app sont retirés, ainsi que les personnages de sous-tâches swarm du Bureau Pixel. Rien dans l'app ne les déclenchait. Le réglage Swarm Mode reste : c'est lui qui fait tourner un build en vagues parallèles, côté backend, et il ne change pas.
