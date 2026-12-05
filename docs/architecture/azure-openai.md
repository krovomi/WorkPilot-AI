---
feature: Provider Azure OpenAI
summary: >-
  Azure OpenAI est un provider à part entière (`azure-openai`), mené par le client compatible
  OpenAI sur l'API v1 de la ressource de l'utilisateur : endpoint vérifié sur les domaines Azure,
  clé chiffrée et liée à son endpoint, déploiements nommés à la main (une clé ne sait pas les
  lister), clé testée sur la liste des modèles puis sur le premier déploiement.
---

# Provider Azure OpenAI

Azure OpenAI sert les modèles OpenAI déployés dans la ressource Azure de l'utilisateur. Depuis
l'API v1 ([Microsoft Learn, cycle de vie des versions d'API](https://learn.microsoft.com/azure/foundry/openai/api-version-lifecycle)),
la ressource répond au format OpenAI sous `https://<ressource>.openai.azure.com/openai/v1/`
(ou `*.services.ai.azure.com`), sans `api-version`, et le champ `model` porte le **nom du
déploiement**, pas celui du modèle.

| Réglage (bureau) | Variable (backend) | Rôle |
|---|---|---|
| `globalAzureOpenAIApiKey` | `AZURE_OPENAI_API_KEY` | clé de la ressource ; secret, chiffré, masqué au renderer |
| `globalAzureOpenAIEndpoint` | `AZURE_OPENAI_BASE_URL` (ou `AZURE_OPENAI_ENDPOINT`) | endpoint de la ressource, ramené à `https://hôte/openai/v1` |
| `globalAzureOpenAIDeployments` | `AZURE_OPENAI_DEPLOYMENTS`, `AZURE_OPENAI_DEPLOYMENT` | déploiements séparés par virgules ; le premier est le défaut |

## Ce qui est partagé

Le client est `CompatibleProviderAgentClient`, comme Mistral, DeepSeek et les passerelles :
outils déclarés par type d'agent, sous-agents émulés, MCP pontés, `AGENTS.md` injecté. L'effort
part en `reasoning_effort` et tombe si le déploiement le refuse. Les faits propres à Azure vivent
dans `apps/backend/azure_openai_provider.py` (une feuille) et `core/azure_openai_client.py` ;
côté Electron, dans `src/shared/constants/azure-openai.ts` et
`src/main/services/azure-openai-key-check.ts`.

## Choix

- **Endpoint vérifié.** Seuls les hôtes Azure OpenAI sont acceptés (`.openai.azure.com`,
  `.services.ai.azure.com`, `.cognitiveservices.azure.com`, et leurs équivalents `.azure.us` et
  `.azure.cn`), en `https`. Une URL collée depuis le portail, avec chemin ou `api-version`, est
  ramenée à `/openai/v1`. Un autre hôte est refusé : la clé ne part jamais ailleurs.
- **Clé liée à son endpoint.** Comme la clé du provider personnalisé, une clé masquée renvoyée par
  le renderer avec un autre endpoint est abandonnée (`settings-secrets.ts`,
  `KEYS_BOUND_TO_THEIR_URL`) : changer l'endpoint demande de ressaisir la clé.
- **Déploiements nommés à la main.** Lister les déploiements est une opération du plan de gestion
  Azure (identité Entra et rôle sur la ressource), pas de la clé. Les listes de modèles de l'app
  sont donc les déploiements saisis sur la page du provider ; sans déploiement, rien n'est offert
  (le registre du téléphone n'affiche pas Azure).
- **Test de clé en deux temps**, dans le main : `GET /models` refuse une mauvaise clé, puis un
  `POST /chat/completions` d'un jeton (`max_completion_tokens: 1`) sur le premier déploiement
  dit s'il existe (200, 400 ou 429 : il existe ; 404 : « No deployment named … »).
- **Modèle hors liste.** Un modèle demandé qui n'est pas un déploiement nommé retombe sur le
  déploiement par défaut, avec un avertissement dans le journal.

## Limites

- Authentification par clé seulement ; l'identité Entra (jeton `Bearer` d'Azure) n'est pas
  branchée.
- Plusieurs ressources : un compte par ressource dans Réglages, Comptes IA
  ([ai-accounts.md](ai-accounts.md#azure-openai)), chacun avec sa clé liée à son endpoint ; en
  mode serveur, chaque membre a les siens, aussi depuis l'app mobile
  ([ai-accounts.md](ai-accounts.md#en-mode-serveur)).
