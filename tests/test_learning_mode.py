"""
Tests for Learning Mode module
"""

from datetime import datetime
from pathlib import Path

import pytest
from learning import ExplanationLevel, LearningMode, LearningModeConfig


def test_learning_mode_initialization():
    """Test Learning Mode initializes correctly"""
    config = LearningModeConfig(
        enabled=True, explanation_level=ExplanationLevel.INTERMEDIATE
    )
    learning_mode = LearningMode(config)

    assert learning_mode.config.enabled is True
    assert learning_mode.config.explanation_level == ExplanationLevel.INTERMEDIATE
    assert len(learning_mode.explanations) == 0


def test_explain_tool_use():
    """Test tool usage explanation"""
    learning_mode = LearningMode()

    explanation = learning_mode.explain_tool_use(
        tool_name="Read",
        tool_input={"file_path": "test.py"},
        reason="Analyzing code",
        expected_outcome="Understanding structure",
    )

    assert explanation is not None
    assert explanation.category == "tool_use"
    assert "Read" in explanation.title
    assert len(learning_mode.explanations) == 1


def test_explanation_levels():
    """Test different explanation levels"""
    levels = [
        ExplanationLevel.BEGINNER,
        ExplanationLevel.INTERMEDIATE,
        ExplanationLevel.ADVANCED,
        ExplanationLevel.EXPERT,
    ]

    for level in levels:
        config = LearningModeConfig(explanation_level=level)
        learning_mode = LearningMode(config)

        explanation = learning_mode.explain_tool_use(
            tool_name="Grep",
            tool_input={"pattern": "*.py"},
            reason="Finding Python files",
            expected_outcome="List of files",
        )

        assert explanation is not None
        assert explanation.difficulty == level


def test_disabled_learning_mode():
    """Test that disabled Learning Mode doesn't generate explanations"""
    config = LearningModeConfig(enabled=False)
    learning_mode = LearningMode(config)

    explanation = learning_mode.explain_tool_use(
        "Read", {"file": "test.py"}, "Testing", "Result"
    )

    assert explanation is None
    assert len(learning_mode.explanations) == 0


def test_explanation_to_dict():
    """Test explanation serialization"""
    learning_mode = LearningMode()

    explanation = learning_mode.explain_tool_use(
        "Read", {"file": "test.py"}, "Testing", "Result"
    )

    data = explanation.to_dict()

    assert "timestamp" in data
    assert "category" in data
    assert "title" in data
    assert "explanation" in data
    assert "difficulty" in data
    assert data["category"] == "tool_use"


if __name__ == "__main__":
    pytest.main([__file__, "-v"])
