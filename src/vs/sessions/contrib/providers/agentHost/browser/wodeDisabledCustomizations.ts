import { URI } from '../../../../../base/common/uri.js';
import { SessionConfigKey } from '../../../../../platform/agentHost/common/sessionConfigKeys.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { ConfigurationModelParser } from '../../../../../platform/configuration/common/configurationModels.js';
import { FileOperationError, FileOperationResult, IFileService } from '../../../../../platform/files/common/files.js';
import { ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { FOLDER_SETTINGS_PATH } from '../../../../../workbench/services/configuration/common/configuration.js';

const wodeDisabledCustomizationKeys = [SessionConfigKey.WodeDisabledSkills, SessionConfigKey.WodeDisabledAgents] as const;

export async function wodeReadDisabledCustomizations(accessor: ServicesAccessor, workspace: URI | undefined): Promise<Record<string, unknown>> {
	const configurationService = accessor.get(IConfigurationService);
	const config: Record<string, unknown> = {};
	for (const key of wodeDisabledCustomizationKeys) {
		config[key] = configurationService.getValue<unknown>(key, { resource: workspace });
	}
	if (!workspace) {
		return config;
	}

	// Drafts can precede folder configuration loading. The Agents window also
	// excludes WINDOW-scoped settings from its mounted folder configs.
	const fileService = accessor.get(IFileService);
	const logService = accessor.get(ILogService);
	const settings = URI.joinPath(workspace, FOLDER_SETTINGS_PATH);
	let content: string;
	try {
		content = (await fileService.readFile(settings)).value.toString();
	} catch (error) {
		if (error instanceof FileOperationError && error.fileOperationResult === FileOperationResult.FILE_NOT_FOUND) {
			return config;
		}
		throw error;
	}

	const parser = new ConfigurationModelParser(settings.toString(), logService);
	parser.parse(content);
	for (const key of wodeDisabledCustomizationKeys) {
		const workspaceValue = parser.configurationModel.getValue<unknown>(key);
		if (workspaceValue !== undefined) {
			config[key] = workspaceValue;
		}
	}
	return config;
}
