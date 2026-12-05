"""
Spec Writing Module
===================

Spec document creation and validation.
"""

import json
from datetime import datetime
from pathlib import Path


def create_minimal_plan(spec_dir: Path, task_description: str) -> Path:
    """Create a minimal implementation plan for simple tasks."""
    plan = {
        # "feature" is required: without it the stand-in failed the plan
        # checkpoint it was written to pass. The placeholder is the one
        # auto_fix_plan writes, which the UI reads as "no title here".
        "feature": "Unnamed Feature",
        "spec_name": spec_dir.name,
        "workflow_type": "simple",
        "total_phases": 1,
        "recommended_workers": 1,
        "phases": [
            {
                "phase": 1,
                "name": "Implementation",
                "description": task_description or "Simple implementation",
                "depends_on": [],
                "subtasks": [
                    {
                        "id": "subtask-1-1",
                        "description": task_description or "Implement the change",
                        "service": "main",
                        "status": "pending",
                        "files_to_create": [],
                        "files_to_modify": [],
                        "patterns_from": [],
                        "verification": {
                            "type": "manual",
                            "run": "Verify the change works as expected",
                        },
                    }
                ],
            }
        ],
        "metadata": {
            "created_at": datetime.now().isoformat(),
            "complexity": "simple",
            "estimated_sessions": 1,
        },
    }

    plan_file = spec_dir / "implementation_plan.json"
    with open(plan_file, "w", encoding="utf-8") as f:
        json.dump(plan, f, indent=2)

    return plan_file
