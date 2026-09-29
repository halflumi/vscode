import type { WodeByokLmChatProgress, IByokLmChatRequest, IByokLmOutputItem } from '../../../../../../platform/agentHost/common/agentHostByokLm.js';
import { URI } from '../../../../../../base/common/uri.js';
import type { IFileService } from '../../../../../../platform/files/common/files.js';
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
	return request;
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
