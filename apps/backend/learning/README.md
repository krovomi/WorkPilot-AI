# Learning Mode Module

> Explications pédagogiques en temps réel des outils qu'utilise l'agent Insights.

## 📁 Structure

```
learning/
├── __init__.py        # Exports : LearningMode, LearningModeConfig, ExplanationLevel
└── learning_mode.py   # Mode apprentissage : explication de chaque appel d'outil
```

## 🎯 `learning_mode.py`

**Classe principale** : `LearningMode`

Explique chaque outil que l'agent appelle (`Read`, `Glob`, `Grep`…), au niveau de détail choisi :

- 4 niveaux d'explication (Beginner, Intermediate, Advanced, Expert) ;
- chaque explication est un `LearningExplanation` gardé dans `learning_mode.explanations`.

```python
from learning import ExplanationLevel, LearningMode, LearningModeConfig

learning_mode = LearningMode(
    LearningModeConfig(enabled=True, explanation_level=ExplanationLevel.INTERMEDIATE)
)

explanation = learning_mode.explain_tool_use(
    tool_name="Read",
    tool_input={"file_path": "auth.py"},
    reason="Analyzing authentication system",
    expected_outcome="Understanding OAuth flow",
)
if explanation:
    print(explanation.explanation)
```

`explain_tool_use` renvoie `None` quand le mode est désactivé (`enabled=False`) ou que
`explain_tools=False`.

### ExplanationLevel

```python
class ExplanationLevel(str, Enum):
    BEGINNER = "beginner"  # Très détaillé
    INTERMEDIATE = "intermediate"  # Équilibré
    ADVANCED = "advanced"  # Concis
    EXPERT = "expert"  # Minimal
```

## 🚀 Utilisation

### En CLI

```bash
python runners/insights_runner.py \
  --project-dir /path/to/project \
  --message "How does the routing work?" \
  --learning-mode \
  --explanation-level beginner
```

### Dans l'UI (Insights)

1. Ouvrir l'onglet Insights
2. Cliquer sur "Mode Apprentissage" 🎓
3. Choisir le niveau d'explication
4. Poser des questions : les explications apparaissent en temps réel

## 🧪 Tests

```bash
pytest tests/test_learning_mode.py -v
```
