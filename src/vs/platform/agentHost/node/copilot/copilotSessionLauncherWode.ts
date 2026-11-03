import { SYSTEM_MESSAGE_SECTIONS, type SystemMessageConfig, type SystemMessageCustomizeConfig, type CopilotSession } from '@github/copilot-sdk';

export async function wodeConfigureSubagentModelDefaults(session: CopilotSession): Promise<void> {
	const { agents } = await session.rpc.agent.list();
	const defaults: Record<string, { model: string }> = {};
	for (const agent of agents) {
		if (agent.model?.startsWith('customendpoint/')) {
			defaults[agent.id] = { model: agent.model };
		}
	}
	await session.rpc.tools.updateSubagentSettings({ subagents: Object.keys(defaults).length ? { agents: defaults } : null });
}

export function wodePreserveSkillCatalog(config: SystemMessageConfig): SystemMessageConfig {
	if (config.mode !== 'replace') {
		return config;
	}
	const sections: NonNullable<SystemMessageCustomizeConfig['sections']> = {};
	for (const section of Object.keys(SYSTEM_MESSAGE_SECTIONS) as (keyof typeof SYSTEM_MESSAGE_SECTIONS)[]) {
		sections[section] = { action: 'remove' };
	}
	sections.tool_instructions = {
		action: content => content.match(/<available_skills>[\s\S]*?<\/available_skills>/)?.[0] ?? '',
	};
	return { mode: 'customize', sections, content: config.content };
}
