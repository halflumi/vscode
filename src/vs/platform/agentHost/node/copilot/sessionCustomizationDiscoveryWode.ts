import type { CancellationToken } from '../../../../base/common/cancellation.js';
import { CancellationError } from '../../../../base/common/errors.js';
import { parseAgentFile, parseSkillFile, toSkillInvocationFlags } from '../../../agentPlugins/common/pluginParsers.js';
import type { IFileService } from '../../../files/common/files.js';
import { toAgentCustomizationMeta } from '../../common/meta/agentCustomizationMeta.js';
import { type AgentCustomization, CustomizationType, type SkillCustomization } from '../../common/state/sessionState.js';
import type { IDiscoveredDirectory } from './sessionCustomizationDiscovery.js';

export async function wodeAppendDiscoveredCustomizations(directories: readonly IDiscoveredDirectory[], agents: AgentCustomization[], skills: SkillCustomization[], fileService: IFileService, token: CancellationToken): Promise<void> {
	for (const directory of directories) {
		for (const file of directory.files) {
			if (token.isCancellationRequested) {
				throw new CancellationError();
			}
			const uri = file.uri.toString();
			if (directory.type === 'agent' && !agents.some(agent => agent.uri === uri)) {
				const parsed = await parseAgentFile(file.uri, fileService);
				agents.push({
					type: CustomizationType.Agent,
					uri,
					id: file.uri.fsPath,
					name: parsed.name,
					description: parsed.description,
					_meta: toAgentCustomizationMeta({ userInvocable: parsed.userInvocable }),
				});
			} else if (directory.type === 'skill' && !skills.some(skill => skill.uri === uri)) {
				const parsed = await parseSkillFile(file.uri, fileService);
				skills.push({
					type: CustomizationType.Skill,
					uri,
					id: file.uri.fsPath,
					name: parsed.name,
					description: parsed.description,
					...toSkillInvocationFlags(parsed.userInvocable, parsed.disableModelInvocation),
				});
			}
		}
	}
}
