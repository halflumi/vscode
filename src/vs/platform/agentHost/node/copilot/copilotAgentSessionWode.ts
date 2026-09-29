import type { CopilotSession } from '@github/copilot-sdk';
import { Promises } from '../../../../base/common/async.js';

type CopilotTask = Awaited<ReturnType<CopilotSession['rpc']['tasks']['list']>>['tasks'][number];

export function wodeGetRootIdleWork(tasks: readonly CopilotTask[]): 'busy' | 'subagents' | 'terminal' | undefined {
	let work: 'subagents' | 'terminal' | undefined;
	for (const task of tasks) {
		if (task.status === 'running') {
			if (task.type === 'agent') {
				work = 'subagents';
			} else if (task.type === 'shell') {
				if (task.attachmentMode === 'attached') {
					work ??= 'terminal';
				}
			} else {
				return 'busy';
			}
		} else if (task.type === 'client' && task.status === 'idle') {
			return 'busy';
		}
	}
	return work;
}

export async function wodeStopBackgroundTerminals(session: CopilotSession, tasks: readonly CopilotTask[]): Promise<void> {
	const terminals = tasks.filter(task => task.type === 'shell' && task.status === 'running' && task.attachmentMode === 'attached');
	const results = await Promises.settled(terminals.map(task => session.rpc.tasks.cancel({ id: task.id })));
	if (results.some(result => !result.cancelled)) {
		// A shell can finish between the snapshot and cancellation.
		const { tasks: remaining } = await session.rpc.tasks.list();
		if (remaining.some(task => task.status === 'running' && terminals.some(terminal => terminal.id === task.id))) {
			throw new Error('Could not stop all background terminals.');
		}
	}
}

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