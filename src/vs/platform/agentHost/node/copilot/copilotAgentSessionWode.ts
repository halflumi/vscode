import type { CopilotSession } from '@github/copilot-sdk';

export async function wodeShouldSkipModelChange(
	model: string,
	options: NonNullable<Parameters<CopilotSession['setModel']>[1]>,
	getCurrentModel: () => ReturnType<CopilotSession['rpc']['model']['getCurrent']>,
): Promise<boolean> {
	// Turn messages reapply the model. Avoid redundant switches and the session
	// refresh needed to repair their skill catalog; Auto routing must still run.
	if (options.autoTier !== undefined) {
		return false;
	}
	const current = await getCurrentModel();
	return current.modelId === model
		&& (current.reasoningEffort ?? undefined) === options.reasoningEffort
		&& (current.contextTier ?? undefined) === options.contextTier;
}