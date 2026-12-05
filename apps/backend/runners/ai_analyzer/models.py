"""
Data models and type definitions for AI analyzer.
"""

from dataclasses import dataclass
from enum import Enum


class AnalyzerType(str, Enum):
    """Available analyzer types."""

    CODE_RELATIONSHIPS = "code_relationships"
    BUSINESS_LOGIC = "business_logic"
    ARCHITECTURE = "architecture"
    SECURITY = "security"
    PERFORMANCE = "performance"
    CODE_QUALITY = "code_quality"

    @classmethod
    def all_analyzers(cls) -> list[str]:
        """Get list of all analyzer names."""
        return [a.value for a in cls]


@dataclass
class CostEstimate:
    """Cost estimation data."""

    estimated_tokens: int
    estimated_cost_usd: float
    files_to_analyze: int
    routes_count: int = 0
    models_count: int = 0


@dataclass
class Vulnerability:
    """Security vulnerability finding."""

    type: str
    severity: str
    location: str
    description: str
    recommendation: str


@dataclass
class PerformanceBottleneck:
    """Performance bottleneck finding."""

    type: str
    severity: str
    location: str
    description: str
    impact: str
    fix: str


@dataclass
class CodeSmell:
    """Code quality issue."""

    type: str
    location: str
    lines: int | None = None
    recommendation: str = ""
