"""
Smart Estimation Runner

Executes smart estimation analysis using the SmartEstimationService.
Provides streaming output and structured results.
"""

import argparse
import json
import sys
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

# Add the apps/backend directory to the Python path
backend_path = Path(__file__).parent.parent
sys.path.insert(0, str(backend_path))

from estimation_calibration import breakdown, calibrate, categorize, load

try:
    from services.smart_estimation_service import get_smart_estimation_service

    _AVAILABLE = True
except ImportError:
    _AVAILABLE = False


class SmartEstimationRunner:
    """
    Runner for smart estimation analysis with streaming support.
    """

    def __init__(self):
        self.estimation_service = get_smart_estimation_service()

    def run_estimation(
        self, project_path: str, task_description: str
    ) -> dict[str, Any]:
        """
        Run smart estimation analysis for a given task.

        Args:
            project_path: Filesystem path of the project to analyse
            task_description: Natural language description of the task

        Returns:
            Dictionary containing the estimation result
        """
        try:
            # Emit start event
            self._emit_event("start", {"status": "Analyzing task description..."})

            if not project_path or not Path(project_path).is_dir():
                raise ValueError(f"Project path not found: {project_path}")

            # Run the estimation analysis
            self._emit_event("progress", {"status": "Analyzing complexity factors..."})
            result = self.estimation_service.analyze_task_description(
                task_description, project_path
            )

            # Prepare structured result.
            #
            # The service's single duration figure is dropped here rather than
            # hidden in the UI: a duration is only ever shown as a range with
            # its source, calibrated on the project's measured agent time
            # (estimation_calibration/time_ranges.py), and a field that never
            # crosses the boundary cannot leak into a tooltip later. The service
            # still computes it for its own scoring; nothing downstream sees it.
            #
            # The generic figures are then corrected by the repository's own
            # calibration (estimation_calibration): the shown figures are the
            # calibrated ones, and `calibration.metrics.<m>.base` keeps the
            # generic one so the sample recorded at merge never compounds.
            category = categorize(task_description)
            files = result.estimated_files_impacted
            calibration = calibrate(
                load(Path(project_path)),
                category,
                {
                    "cost_usd": result.token_cost_estimate,
                    "tokens": result.estimated_tokens,
                    "qa_iterations": result.estimated_qa_iterations,
                    "files": files,
                },
                result.complexity_score,
            )
            metrics = calibration["metrics"]
            structured_result = {
                "complexity_score": calibration["complexity"]["value"],
                "confidence_level": result.confidence_level,
                "reasoning": result.reasoning,
                "similar_tasks": [
                    {k: v for k, v in task.items() if k != "duration_hours"}
                    for task in result.similar_tasks
                ],
                "risk_factors": result.risk_factors,
                "estimated_qa_iterations": metrics["qa_iterations"]["value"],
                "token_cost_estimate": metrics["cost_usd"]["value"],
                "estimated_tokens": metrics["tokens"]["value"],
                "estimated_files": metrics["files"]["value"],
                "recommendations": result.recommendations,
                "category": category,
                "dimensions": breakdown(task_description, files),
                "calibration": calibration,
            }

            # Emit completion event
            self._emit_event("complete", structured_result)

            return structured_result

        except Exception as e:
            error_msg = f"Smart estimation failed: {str(e)}"
            self._emit_event("error", {"error": error_msg})
            print(f"SMART_ESTIMATION_ERROR:{str(e)}", flush=True)
            raise

    def _emit_event(self, event_type: str, data: dict[str, Any]):
        """Emit an event to stdout for the main process to capture"""
        event = {"type": event_type, "data": data, "timestamp": self._get_timestamp()}
        print(f"SMART_ESTIMATION_EVENT:{json.dumps(event)}", flush=True)

    def _get_timestamp(self) -> str:
        """Get current timestamp"""
        return datetime.now(UTC).isoformat()


def _emit_error(message: str) -> None:
    """Emit a structured error event and exit."""
    event = {"type": "error", "data": {"error": message}}
    print(f"SMART_ESTIMATION_EVENT:{json.dumps(event)}", flush=True)


def main():
    """Main entry point for the smart estimation runner"""
    parser = argparse.ArgumentParser(description="Smart Estimation Runner")
    parser.add_argument(
        "--project-path", required=True, help="Path to the project directory"
    )
    parser.add_argument(
        "--task-description", required=True, help="Task description to analyze"
    )

    args = parser.parse_args()

    if not _AVAILABLE:
        _emit_error(
            "Smart estimation service not yet available. This feature is under development."
        )
        sys.exit(0)

    try:
        runner = SmartEstimationRunner()
        result = runner.run_estimation(args.project_path, args.task_description)
        # Result is already emitted via events, but we also return it for completeness
        print(f"SMART_ESTIMATION_RESULT:{json.dumps(result)}", flush=True)

    except Exception as e:
        print(f"SMART_ESTIMATION_ERROR:{str(e)}", flush=True)
        sys.exit(1)


if __name__ == "__main__":
    from foundation.log_redaction import install_global_redaction

    install_global_redaction()
    main()
