import { getAugmentedEnv } from "../env-utils";
import { envWithoutCredentials } from "../utils/child-env";

/**
 * The environment of an ideation or roadmap runner: the main process env with
 * its tool paths but none of the credentials it happens to carry, then the
 * runner's own layers (`.env` files, the chosen profile and provider), which
 * keep theirs (docs/rules/security.md, S1 and S4).
 */
export function queueRunnerEnv(
	pythonEnv: Record<string, string | undefined>,
	layers: Record<string, string | undefined>,
): Record<string, string> {
	return envWithoutCredentials({ ...getAugmentedEnv(), ...pythonEnv }, layers);
}
