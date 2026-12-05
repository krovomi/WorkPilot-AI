import { type ChildProcess, spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync } from "node:fs";
import path from "node:path";
import { app } from "electron";
import { MODEL_ID_MAP } from "../shared/constants";
import { lineReader } from "./utils/line-reader";
import { killProcessGracefully } from "./platform";
import { pythonRunnerEnv } from "./utils/python-runner-env";

export interface PerformanceProfilerResult {
	status: string;
	report: {
		project_dir: string;
		bottlenecks: Array<{
			bottleneck_id: string;
			file_path: string;
			line_start: number;
			line_end: number;
			type: string;
			severity: string;
			description: string;
			estimated_impact: string;
			code_snippet: string;
		}>;
		suggestions: Array<{
			suggestion_id: string;
			bottleneck_id: string;
			title: string;
			description: string;
			implementation: string;
			estimated_improvement: string;
			effort: string;
			auto_implementable: boolean;
		}>;
		benchmarks: Array<{
			name: string;
			duration_ms: number;
			memory_mb: number;
			timestamp: string;
		}>;
		summary: {
			total_bottlenecks: number;
			critical_count: number;
			high_count: number;
			medium_count: number;
			low_count: number;
			total_suggestions: number;
			auto_implementable_suggestions: number;
		};
		generated_at: string;
	};
	summary: Record<string, unknown>;
}

export interface PerformanceProfilerRequest {
	projectDir: string;
	autoImplement?: boolean;
	model?: string;
	thinkingLevel?: string;
}

/**
 * Service for AI-powered performance profiling.
 *
 * Events:
 * - 'status' (status: string) — Status update
 * - 'stream-chunk' (chunk: string) — Streaming output
 * - 'error' (error: string) — Error message
 * - 'complete' (result: PerformanceProfilerResult) — Profiling complete
 * - 'implementation-complete' (result: any) — Auto-impl complete
 */
export class PerformanceProfilerService extends EventEmitter {
	private activeProcess: ChildProcess | null = null;
	private pythonPath = "python";
	private autoBuildSourcePath: string | null = null;

	configure(pythonPath?: string, autoBuildSourcePath?: string): void {
		if (pythonPath) this.pythonPath = pythonPath;
		if (autoBuildSourcePath) this.autoBuildSourcePath = autoBuildSourcePath;
	}

	private getAutoBuildSourcePath(): string | null {
		if (this.autoBuildSourcePath) return this.autoBuildSourcePath;
		const possiblePaths = [
			path.join(app.getPath("userData"), "..", "auto-claude"),
			path.join(process.cwd(), "apps", "backend"),
		];
		for (const p of possiblePaths) {
			if (
				existsSync(path.join(p, "runners", "performance_profiler_runner.py"))
			) {
				this.autoBuildSourcePath = p;
				return p;
			}
		}
		return null;
	}

	cancel(): boolean {
		if (!this.activeProcess) return false;
		killProcessGracefully(this.activeProcess);
		this.activeProcess = null;
		return true;
	}

	async startProfiling(request: PerformanceProfilerRequest): Promise<void> {
		this.cancel();
		const sourcePath = this.getAutoBuildSourcePath();
		if (!sourcePath) {
			this.emit(
				"error",
				"WorkPilot AI source not found. Cannot locate performance_profiler_runner.py",
			);
			return;
		}
		const runnerPath = path.join(
			sourcePath,
			"runners",
			"performance_profiler_runner.py",
		);
		if (!existsSync(runnerPath)) {
			this.emit("error", "performance_profiler_runner.py not found");
			return;
		}

		this.emit("status", "Initializing Performance Profiler...");

		const args = [runnerPath, "--project-dir", request.projectDir];
		if (request.autoImplement) args.push("--auto-implement");
		if (request.model)
			args.push("--model", MODEL_ID_MAP[request.model] || request.model);
		if (request.thinkingLevel)
			args.push("--thinking-level", request.thinkingLevel);

		const env = await this.buildProcessEnvironment();
		await this.executeProcess(args, env, sourcePath);
	}

	/**
	 * The runner's environment: the provider the user chose and its key, the
	 * Claude sign-in only when that provider needs it, and no other credential
	 * of the app (`pythonRunnerEnv`).
	 */
	private buildProcessEnvironment(): Promise<Record<string, string>> {
		return pythonRunnerEnv(this.getAutoBuildSourcePath() ?? "");
	}

	private async executeProcess(
		args: string[],
		env: Record<string, string>,
		cwd: string,
	): Promise<void> {
		const proc = spawn(this.pythonPath, args, {
			cwd,
			env,
			stdio: ["pipe", "pipe", "pipe"],
		});
		this.activeProcess = proc;

		let fullOutput = "";
		let stderrOutput = "";
		let result: PerformanceProfilerResult | null = null;
		let implResult: unknown = null;

		const stdoutLines = lineReader((line) => {
			if (line.startsWith("__PERF_RESULT__:")) {
				try {
					result = JSON.parse(line.substring("__PERF_RESULT__:".length));
					this.emit("status", "Profiling complete");
				} catch {
					/* ignore */
				}
			} else if (line.startsWith("__PERF_IMPLEMENTATION__:")) {
				try {
					implResult = JSON.parse(
						line.substring("__PERF_IMPLEMENTATION__:".length),
					);
				} catch {
					/* ignore */
				}
			} else if (line.trim()) {
				fullOutput += `${line}\n`;
				this.emit("stream-chunk", `${line}\n`);
				if (line.includes("Phase")) this.emit("status", line.trim());
			}
		});

		proc.stdout?.on("data", (data: Buffer) =>
			stdoutLines.push(data.toString("utf-8")),
		);

		proc.stderr?.on("data", (data: Buffer) => {
			stderrOutput = (stderrOutput + data.toString("utf-8")).slice(-5000);
			console.error("[PerfProfiler]", data.toString("utf-8"));
		});

		// A run that was cancelled, or replaced by a newer one, ends silently:
		// its exit is not a failure of the run the user is now looking at.
		proc.on("close", (code) => {
			if (this.activeProcess !== proc) return;
			this.activeProcess = null;
			stdoutLines.end();
			if (code === 0 && result) {
				this.emit("complete", result);
				if (implResult) this.emit("implementation-complete", implResult);
			} else if (code === 0 && fullOutput.trim()) {
				this.emit("complete", {
					status: "success",
					report: {
						bottlenecks: [],
						suggestions: [],
						benchmarks: [],
						summary: {},
						generated_at: "",
					},
					summary: {},
				});
			} else {
				this.emit(
					"error",
					`Performance profiling failed (exit code ${code}). ${stderrOutput.slice(-500)}`,
				);
			}
		});

		proc.on("error", (err) => {
			if (this.activeProcess !== proc) return;
			this.activeProcess = null;
			this.emit(
				"error",
				`Failed to start performance profiler: ${err.message}`,
			);
		});
	}
}

export const performanceProfilerService = new PerformanceProfilerService();
