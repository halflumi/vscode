import { CancellationTokenSource } from '../../../base/common/cancellation.js';
import { Event } from '../../../base/common/event.js';
import { generateUuid } from '../../../base/common/uuid.js';
import { IChannel } from '../../../base/parts/ipc/common/ipc.js';
import { WodeByokLmChatProgress, IByokLmBridgeConnection, IByokLmChatRequest, IByokLmChatResult } from './agentHostByokLm.js';

export interface IWodeByokLmChatCall {
	readonly request: IByokLmChatRequest;
	readonly requestId?: string;
}

export interface IWodeTaggedByokLmChatProgress {
	readonly requestId: string;
	readonly progress: WodeByokLmChatProgress;
}

export function wodeCreateByokLmChat(channel: IChannel): IByokLmBridgeConnection['chat'] {
	// IPCServer retains multicast events for its lifetime, so reuse one per connection.
	const progressEvent = channel.listen<IWodeTaggedByokLmChatProgress>('chatProgress');
	return async (request, token, onProgress) => {
		if (!onProgress) {
			return channel.call<IByokLmChatResult>('chat', { request } satisfies IWodeByokLmChatCall, token);
		}
		const requestId = generateUuid();
		const cancellation = new CancellationTokenSource(token);
		let failure: { error: unknown } | undefined;
		const listener = Event.filter(progressEvent, event => event.requestId === requestId)(event => {
			if (cancellation.token.isCancellationRequested) {
				return;
			}
			try {
				onProgress(event.progress);
			} catch (error) {
				failure = { error };
				cancellation.cancel();
			}
		});
		try {
			return await channel.call<IByokLmChatResult>('chat', { requestId, request } satisfies IWodeByokLmChatCall, cancellation.token);
		} catch (error) {
			throw failure ? failure.error : error;
		} finally {
			listener.dispose();
			cancellation.dispose();
		}
	};
}
