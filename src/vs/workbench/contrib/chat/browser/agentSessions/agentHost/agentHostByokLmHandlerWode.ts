import type { WodeByokLmChatProgress, IByokLmOutputItem } from '../../../../../../platform/agentHost/common/agentHostByokLm.js';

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
