/**
 * Central export point for all shared types
 */

export * from "./agent";
export * from "./app-update";
export * from "./automations";
// Repo bench (finished cards replayed and judged by their own tests)
export * from "./bench";
// Bitbucket Cloud views (main/ipc-handlers/bitbucket/)
export * from "./bitbucket";
// workpilot-board MCP server registered with other AI apps
export * from "./board-mcp";
// « Interroger le tableau »: a question answered with the related tickets
export * from "./board-ask";
export * from "./changelog";
export * from "./cli";
// Common types
export * from "./common";
export * from "./sprint";
export * from "./sprint-proposal";
// Context Mesh types (Cross-Project Intelligence)
export * from "./context-mesh";
// Live context-window telemetry (CONTEXT_USAGE / CONTEXT_ACTION_APPLIED)
export * from "./context-usage";
// Execution waves across specs (Conflict Predictor, #358)
export * from "./conflict-waves";
export * from "./insights";
export * from "./integrations";
// IPC types (must be last to use types from other modules)
export * from "./ipc";
export * from "./kanban";
// Visual-to-Code documents and their construction history
export * from "./visual-to-code-history";
// Live Companion types (Real-time pair programming)
export * from "./live-companion";
// MCP Apps kept by a build, shown in the task panel
export * from "./mcp-apps";
// MCP Marketplace types
export * from "./mcp-marketplace";
// Multi-Repo Orchestration types
export * from "./multi-repo";
// Domain-specific types
export * from "./project";
export * from "./memory-lifecycle";
// PR follow-through (the card drives its PR to merge)
export * from "./pr-followup";
export * from "./roadmap";
export * from "./settings";
export * from "./smart-estimation";
export * from "./task";
// Live « Changements » of a task: the future PR's files, pushed while the agent writes
export * from "./task-changes";
export * from "./interrupted-tasks";
export * from "./team-room";
export * from "./task-sandbox";
export * from "./task-captures";
export * from "./suite-placement";
export * from "./task-permission";
export * from "./test-generation";
export * from "./terminal";
// Time Travel types (Temporal debugger for AI agents)
export * from "./time-travel";
export * from "./time-ranges";
// Goal mode (a command decides when the task is done)
export * from "./goal";
export * from "./applied-lessons";
export * from "./best-of-n";
// Dashboard, analytics, costs and session history (local or server project)
export * from "./workspace";
// Cost budgets (project, task) enforced by the backend
export * from "./cost-budget";
export * from "./agent-safety";
export * from "./governance";
export * from "./forge-binding";
