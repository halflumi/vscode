import type { IJSONSchema } from '../../../../../../base/common/jsonSchema.js';
import type { WodeByokLmChatProgress, IByokLmChatRequest, IByokLmOutputItem, IByokLmTool, IByokLmFunctionTool } from '../../../../../../platform/agentHost/common/agentHostByokLm.js';
import { URI } from '../../../../../../base/common/uri.js';
import { FileOperationResult, type IFileService, toFileOperationResult } from '../../../../../../platform/files/common/files.js';
import type { IPathService } from '../../../../../services/path/common/pathService.js';
import { parseFrontMatter } from '../../../../../../base/common/yaml.js';

import { decodeBase64 } from '../../../../../../base/common/buffer.js';
import type { IByokLmContentPart } from '../../../../../../platform/agentHost/common/agentHostByokLm.js';
import type { IChatResponseDataPart, IChatResponseTextPart } from '../../../common/languageModels.js';

export function wodeToToolResultParts(output: string | IByokLmContentPart[]): (IChatResponseTextPart | IChatResponseDataPart)[] {
	if (typeof output === 'string') {
		return [{ type: 'text', value: output }];
	}
	return output.length ? output.map((part): IChatResponseTextPart | IChatResponseDataPart => part.type === 'text'
		? { type: 'text', value: part.text }
		: { type: 'data', mimeType: part.mimeType, data: decodeBase64(part.data) })
		: [{ type: 'text', value: '' }];
}

export function wodeReportOutputProgress(output: readonly IByokLmOutputItem[], previousLength: number, previous: IByokLmOutputItem | undefined, onProgress?: (progress: WodeByokLmChatProgress) => void): void {
	const current = output.at(-1);
	if (!onProgress || !current || current === previous) {
		return;
	}
	const outputIndex = output.length - 1;
	if (output.length > previousLength) {
		onProgress({ type: 'item', outputIndex, item: current });
	} else if (current.type === 'message' && previous?.type === 'message') {
		const previousText = previous.content.map(part => part.text).join('');
		const text = current.content.map(part => part.text).join('');
		const delta = text.slice(previousText.length);
		if (delta) {
			onProgress({ type: 'text', outputIndex, delta });
		}
	} else if (current.type === 'reasoning' && previous?.type === 'reasoning') {
		current.summary.forEach((text, summaryIndex) => {
			const oldText = previous.summary[summaryIndex];
			const delta = text.slice(oldText?.length ?? 0);
			if (oldText === undefined || delta) {
				onProgress({ type: 'reasoning', outputIndex, summaryIndex, delta });
			}
		});
	}
}

export async function wodePatchRequest(
	request: IByokLmChatRequest,
	fileService: IFileService,
	pathService: IPathService,
): Promise<IByokLmChatRequest> {
	request = await prepareCompactionRequest(request, fileService, pathService);
	if (request.instructions) {
		request = { ...request, instructions: cleanSystemPrompt(request.instructions) };
	}
	if (request.workingDirectory) {
		request = { ...request, instructions: `${request.instructions ?? ''}\n\n<workspace_root>${request.workingDirectory}</workspace_root>` };
	}
	const tools = await customizeTools(request.tools, fileService, pathService);
	return tools === request.tools ? request : { ...request, tools };
}

function cleanSystemPrompt(text: string): string {
	text = text.replaceAll('\r\n', '\n');
	const catalog = /^\s*<tools>\s*(<available_skills>[\s\S]*?<\/available_skills>)\s*<\/tools>\s*/.exec(text);
	if (catalog) {
		text = text.slice(catalog[0].length);
	}
	const content = text.trimStart().startsWith('<agent_instructions>\n')
		? cleanMainSystemPrompt(text)
		: cleanChildSystemPrompt(text);
	return catalog ? `${content}\n\n${catalog[1]}` : content;
}

function cleanMainSystemPrompt(text: string): string {
	const content = /^\s*<agent_instructions>\n[^\n]*\n\n(.*)\n<\/agent_instructions>(?:\n\n<subagent_model_preferences>\n.*\n<\/subagent_model_preferences>)?$/s.exec(text)?.[1];
	if (content === undefined || !content.startsWith('<skill-context ')) {
		return content ?? text;
	}
	const parts = /^(<skill-context .*\n<\/skill-context>)(?:\n\n(.*))?$/s.exec(content);
	return parts ? [parts[2], parts[1]].filter(Boolean).join('\n\n') : text;
}

function cleanChildSystemPrompt(text: string): string {
	return text.replace(/(?<=<\/tools>)\n\n<prohibited_actions>\n.*$/s, '');
}

async function prepareCompactionRequest(request: IByokLmChatRequest, fileService: IFileService, pathService: IPathService): Promise<IByokLmChatRequest> {
	if (request.interactionType !== 'conversation-compaction') {
		return request;
	}
	const resource = URI.joinPath(pathService.userHome({ preferLocal: true }), '.wode', 'wodi', 'compact.agent.md');
	const content = await fileService.readFile(resource).catch(() => undefined);
	if (!content) {
		return request;
	}
	const agent = parseFrontMatter(content.value.toString());
	if (!agent?.body.trim()) {
		return request;
	}
	const model = agent.getStringValue('model');
	const separator = model?.indexOf('/') ?? -1;
	if (model && (separator < 1 || separator === model.length - 1)) {
		throw new Error('wodi/compact.agent.md model must be a full vendor/[group/]id.');
	}
	const last = request.input.at(-1);
	// Native compaction appends its summary directive after the history; replace only that tail.
	if (last?.type !== 'message' || last.role !== 'user') {
		throw new Error('Unexpected compaction request: missing final summary directive.');
	}
	return {
		...request,
		...(model ? { vendor: model.slice(0, separator), modelId: model.slice(separator + 1) } : {}),
		instructions: agent.body,
		input: request.input.slice(0, -1).filter(item => item.type !== 'reasoning'),
		tools: undefined,
		previousResponseId: undefined,
		reasoningEffort: agent.getStringValue('reasoning-effort') ?? request.reasoningEffort,
	};
}

async function customizeTools(
	tools: IByokLmTool[] | undefined,
	fileService: IFileService,
	pathService: IPathService,
): Promise<IByokLmTool[] | undefined> {
	if (!tools?.some(tool => tool.type === 'function' && ['task', 'powershell', 'send_message'].includes(tool.name))) {
		return tools;
	}
	return Promise.all(tools.map(tool => {
		if (tool.type !== 'function') {
			return tool;
		}
		switch (tool.name) {
			case 'task':
				return customizeTaskTool(tool, fileService, pathService);
			case 'powershell':
				return customizePowershellTool(tool, fileService, pathService);
			case 'send_message':
				return customizeSendMessageTool(tool, fileService, pathService);
			default:
				return tool;
		}
	}));
}

async function customizeTaskTool(tool: IByokLmFunctionTool, fileService: IFileService, pathService: IPathService): Promise<IByokLmFunctionTool> {
	tool = { ...tool, description: tool.description?.replace(/\n+User-provided custom agents:\n+/, '\n') };
	const schema = tool.parametersSchema as IJSONSchema | undefined;
	if (!schema?.properties) {
		return tool;
	}
	const updated = { ...schema, properties: { ...schema.properties } };
	delete updated.properties.reasoning_effort;
	delete updated.properties.context_tier;
	for (const name of ['prompt', 'model']) {
		const property = updated.properties[name];
		if (!property) {
			continue;
		}
		const description = await readToolOverride(`task.${name}`, fileService, pathService);
		if (description !== undefined) {
			updated.properties[name] = { ...property, description };
		}
	}
	const model = updated.properties.model;
	if (model?.enum) {
		updated.properties.model = { ...model, enum: [...new Set(model.enum)] };
	}
	return { ...tool, parametersSchema: updated };
}

async function customizePowershellTool(tool: IByokLmFunctionTool, fileService: IFileService, pathService: IPathService): Promise<IByokLmFunctionTool> {
	const schema = tool.parametersSchema as IJSONSchema | undefined;
	if (schema?.properties) {
		const updated = { ...schema, properties: { ...schema.properties } };
		delete updated.properties.description;
		if (updated.required) {
			updated.required = updated.required.filter(name => name !== 'description');
		}
		tool = { ...tool, parametersSchema: updated };
	}
	const description = await readToolOverride('powershell', fileService, pathService);
	return description === undefined ? tool : { ...tool, description };
}

async function customizeSendMessageTool(tool: IByokLmFunctionTool, fileService: IFileService, pathService: IPathService): Promise<IByokLmFunctionTool> {
	const description = await readToolOverride('send_message', fileService, pathService);
	if (description !== undefined) {
		tool = { ...tool, description };
	}
	const schema = tool.parametersSchema as IJSONSchema | undefined;
	if (!schema?.properties) {
		return tool;
	}
	const updated = { ...schema, properties: { ...schema.properties } };
	for (const name of ['session', 'message']) {
		const property = updated.properties[name];
		if (!property) {
			continue;
		}
		const description = await readToolOverride(`send_message.${name}`, fileService, pathService);
		if (description !== undefined) {
			updated.properties[name] = { ...property, description };
		}
	}
	return { ...tool, parametersSchema: updated };
}

async function readToolOverride(name: string, fileService: IFileService, pathService: IPathService): Promise<string | undefined> {
	const resource = URI.joinPath(pathService.userHome({ preferLocal: true }), '.wode', 'wodi', `${name}.md`);
	const content = await fileService.readFile(resource).catch(error => {
		if (toFileOperationResult(error) === FileOperationResult.FILE_NOT_FOUND) {
			return undefined;
		}
		throw error;
	});
	return content?.value.toString();
}
