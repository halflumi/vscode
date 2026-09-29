import { CustomizationType, type Customization } from '../../common/state/protocol/state.js';
import type { ICopilotPluginInfo } from './copilotAgent.js';

export function wodeFilterDisabledAgentCustomization<T extends Customization>(customization: T, disabledNames: readonly string[] | undefined): T {
	if (!disabledNames?.length || customization.type === CustomizationType.McpServer || !customization.children) {
		return customization;
	}
	const disabled = new Set(disabledNames);
	const children = customization.children.filter(child => child.type !== CustomizationType.Agent || !disabled.has(child.name));
	return children.length === customization.children.length ? customization : { ...customization, children };
}

export function wodeFilterDisabledPluginAgents(plugins: readonly ICopilotPluginInfo[], disabledNames: readonly string[] | undefined): readonly ICopilotPluginInfo[] {
	if (!disabledNames?.length) {
		return plugins;
	}
	const disabled = new Set(disabledNames);
	return plugins.map(plugin => {
		const agents = plugin.agents.filter(agent => !disabled.has(agent.name));
		if (agents.length === plugin.agents.length) {
			return plugin;
		}
		return {
			...plugin,
			agents,
			// Otherwise the SDK rediscovers disabled agents from the original plugin directory.
			pluginDir: undefined,
			mcpServers: plugin.mcpServers.map(server => ({ ...server, sdkRegistration: 'sessionConfig' })),
		};
	});
}
