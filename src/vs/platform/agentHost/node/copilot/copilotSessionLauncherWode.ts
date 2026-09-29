import { SYSTEM_MESSAGE_SECTIONS, type SystemMessageConfig, type SystemMessageCustomizeConfig } from '@github/copilot-sdk';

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
