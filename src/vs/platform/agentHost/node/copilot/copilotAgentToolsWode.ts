import type { CopilotSession, Tool, ToolResultObject } from '@github/copilot-sdk';

export function wodeCreateCancelAgentTool(getSession: () => CopilotSession): Tool<{ agent_id: string }> {
	return {
		name: 'cancel_agent',
		description: 'Cancel a background subagent whose work is no longer needed or has run out of scope. Use the agent_id returned by task, read_agent, or list_agents. Returns whether cancellation was accepted.',
		parameters: {
			type: 'object',
			properties: {
				agent_id: { type: 'string', minLength: 1, description: 'ID of the background subagent to cancel.' },
			},
			required: ['agent_id'],
			additionalProperties: false,
		},
		defer: 'never',
		skipPermission: true,
		handler: async (args): Promise<ToolResultObject> => {
			const agentId = args?.agent_id;
			if (typeof agentId !== 'string' || !agentId.trim()) {
				return { resultType: 'failure', textResultForLlm: 'agent_id must be a non-empty string.' };
			}
			const session = getSession();
			const { tasks } = await session.rpc.tasks.list();
			const agent = tasks.find(task => task.type === 'agent' && task.id === agentId);
			if (!agent) {
				return { resultType: 'failure', textResultForLlm: `No subagent with ID '${agentId}' is tracked in this session.` };
			}
			const { cancelled } = await session.rpc.tasks.cancel({ id: agent.id });
			return { resultType: 'success', textResultForLlm: JSON.stringify({ agent_id: agent.id, cancelled }) };
		},
	};
}
