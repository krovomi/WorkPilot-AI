"""
Learning Mode - Explains everything Claude does in real-time

This module provides detailed explanations of AI actions, decisions,
and code generation to help developers learn and understand.
"""

import json
from dataclasses import dataclass, field
from datetime import datetime
from enum import Enum
from typing import Any


class ExplanationLevel(str, Enum):
    """Level of detail for explanations"""

    BEGINNER = "beginner"  # Very detailed, assumes no prior knowledge
    INTERMEDIATE = "intermediate"  # Moderate detail, assumes basic knowledge
    ADVANCED = "advanced"  # Concise, focuses on "why" not "what"
    EXPERT = "expert"  # Minimal, only key insights


@dataclass
class LearningModeConfig:
    """Configuration for Learning Mode"""

    enabled: bool = True
    explanation_level: ExplanationLevel = ExplanationLevel.INTERMEDIATE
    explain_tools: bool = True  # Explain tool usage (Read, Glob, Grep)
    explain_decisions: bool = True  # Explain the decision-making process
    explain_code: bool = True  # Explain code being generated
    explain_patterns: bool = True  # Explain design patterns used
    explain_best_practices: bool = True  # Explain best practices applied
    generate_inline_comments: bool = True  # Add educational comments in code
    generate_summary: bool = True  # Generate session summary
    interactive_questions: bool = False  # Pause for user questions (interactive mode)
    save_learnings: bool = True  # Save explanations for later review

    # Learning preferences
    prefer_visual_diagrams: bool = False  # Generate mermaid diagrams when helpful
    prefer_examples: bool = True  # Include code examples in explanations
    prefer_comparisons: bool = True  # Compare with alternative approaches


@dataclass
class LearningExplanation:
    """A single explanation in Learning Mode"""

    timestamp: datetime
    category: str  # "tool_use", "decision", "code", "pattern", "best_practice"
    title: str
    explanation: str
    code_snippet: str | None = None
    diagram: str | None = None  # Mermaid diagram
    alternative_approaches: list[dict[str, str]] = field(default_factory=list)
    references: list[str] = field(default_factory=list)  # URLs to learn more
    difficulty: ExplanationLevel = ExplanationLevel.INTERMEDIATE

    def to_dict(self) -> dict[str, Any]:
        """Convert to dictionary"""
        return {
            "timestamp": self.timestamp.isoformat(),
            "category": self.category,
            "title": self.title,
            "explanation": self.explanation,
            "code_snippet": self.code_snippet,
            "diagram": self.diagram,
            "alternative_approaches": self.alternative_approaches,
            "references": self.references,
            "difficulty": self.difficulty.value,
        }


class LearningMode:
    """Learning Mode - Educational explanations of AI actions"""

    def __init__(self, config: LearningModeConfig | None = None):
        self.config = config or LearningModeConfig()
        self.explanations: list[LearningExplanation] = []
        self.session_start = datetime.now()

    def explain_tool_use(
        self,
        tool_name: str,
        tool_input: dict[str, Any],
        reason: str,
        expected_outcome: str,
    ) -> LearningExplanation | None:
        """Explain why a tool is being used"""
        if not self.config.enabled or not self.config.explain_tools:
            return None

        explanations_by_level = {
            ExplanationLevel.BEGINNER: self._explain_tool_beginner,
            ExplanationLevel.INTERMEDIATE: self._explain_tool_intermediate,
            ExplanationLevel.ADVANCED: self._explain_tool_advanced,
            ExplanationLevel.EXPERT: self._explain_tool_expert,
        }

        explanation = explanations_by_level[self.config.explanation_level](
            tool_name, tool_input, reason, expected_outcome
        )

        if explanation:
            self.explanations.append(explanation)

        return explanation

    def _explain_tool_beginner(
        self,
        tool_name: str,
        tool_input: dict[str, Any],
        reason: str,
        expected_outcome: str,
    ) -> LearningExplanation:
        """Beginner-level tool explanation"""
        tool_descriptions = {
            "Read": "The Read tool allows me to read the contents of a specific file. This is like opening a file in your text editor to see what's inside.",
            "Glob": "The Glob tool helps me search for files using patterns. For example, '*.py' finds all Python files. It's like using the search function in your file explorer.",
            "Grep": "The Grep tool searches for specific text within files. It's like using Ctrl+F (Find) across multiple files at once.",
        }

        base_desc = tool_descriptions.get(tool_name, f"The {tool_name} tool")

        explanation_text = f"""{base_desc}

**Why I'm using it now:**
{reason}

**What I'm looking for:**
{expected_outcome}

**The specific command:**
```json
{json.dumps(tool_input, indent=2)}
```

**Learning tip:** This tool helps me understand your codebase better. The more I explore, the better I can help you!
"""

        return LearningExplanation(
            timestamp=datetime.now(),
            category="tool_use",
            title=f"Using {tool_name} Tool",
            explanation=explanation_text,
            difficulty=ExplanationLevel.BEGINNER,
            references=[
                "https://en.wikipedia.org/wiki/Grep" if tool_name == "Grep" else None,
                "https://en.wikipedia.org/wiki/Glob_(programming)"
                if tool_name == "Glob"
                else None,
            ],
        )

    def _explain_tool_intermediate(
        self,
        tool_name: str,
        tool_input: dict[str, Any],
        reason: str,
        expected_outcome: str,
    ) -> LearningExplanation:
        """Intermediate-level tool explanation"""
        explanation_text = f"""I'm using the **{tool_name}** tool to gather information from your codebase.

**Purpose:** {reason}

**Expected result:** {expected_outcome}

**Parameters:** `{json.dumps(tool_input, indent=2)}`
"""

        return LearningExplanation(
            timestamp=datetime.now(),
            category="tool_use",
            title=f"{tool_name}: {reason[:50]}...",
            explanation=explanation_text,
            difficulty=ExplanationLevel.INTERMEDIATE,
        )

    def _explain_tool_advanced(
        self,
        tool_name: str,
        tool_input: dict[str, Any],
        reason: str,
        expected_outcome: str,
    ) -> LearningExplanation:
        """Advanced-level tool explanation"""
        explanation_text = f"""**{tool_name}** → {reason}

Target: `{tool_input}`
"""

        return LearningExplanation(
            timestamp=datetime.now(),
            category="tool_use",
            title=f"{tool_name}",
            explanation=explanation_text,
            difficulty=ExplanationLevel.ADVANCED,
        )

    def _explain_tool_expert(
        self,
        tool_name: str,
        tool_input: dict[str, Any],
        reason: str,
        expected_outcome: str,
    ) -> LearningExplanation:
        """Expert-level tool explanation (minimal)"""
        return LearningExplanation(
            timestamp=datetime.now(),
            category="tool_use",
            title=f"{tool_name}",
            explanation=reason,
            difficulty=ExplanationLevel.EXPERT,
        )
