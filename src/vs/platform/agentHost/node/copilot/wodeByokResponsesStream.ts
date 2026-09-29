import { CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { WodeByokLmChatProgress, IByokLmBridgeConnection, IByokLmChatRequest, IByokLmChatResult, IByokLmOutputItem } from '../../common/agentHostByokLm.js';
import { IProxyInFlight } from '../shared/loopbackProxyServer.js';
import { nextId, responseEnvelope, sseEvent, toInProgressOutputItem, toResponsesOutputItem } from './byokResponsesTranslation.js';

/** Returns a result only when upstream still needs to write the buffered response. */
export async function wodeForwardByokRequest(connection: IByokLmBridgeConnection, request: IByokLmChatRequest, entry: IProxyInFlight, streaming: boolean): Promise<IByokLmChatResult | undefined> {
	const { res, ac } = entry;
	if (res.destroyed) {
		return;
	}
	const tokenSource = new CancellationTokenSource();
	const onAbort = () => tokenSource.cancel();
	ac.signal.addEventListener('abort', onAbort);
	const stream = streaming ? new ByokResponsesStream(request.modelId, frame => {
		if (ac.signal.aborted || res.writableEnded || res.destroyed) {
			return;
		}
		if (!res.headersSent) {
			res.writeHead(200, {
				'Content-Type': 'text/event-stream',
				'Cache-Control': 'no-cache',
				'Connection': 'keep-alive',
			});
		}
		res.write(frame);
	}) : undefined;
	try {
		const result = await connection.chat(request, tokenSource.token, stream?.accept.bind(stream));
		if (ac.signal.aborted || res.writableEnded || res.destroyed) {
			return;
		}
		if (!stream || (result.error && !stream.started)) {
			return result;
		}
		if (result.error) {
			stream.fail(result.error);
		} else {
			stream.finish(result);
		}
		res.end();
	} catch (err) {
		if (ac.signal.aborted || res.writableEnded || res.destroyed) {
			return;
		}
		if (!stream?.started) {
			throw err;
		}
		stream.fail(err instanceof Error ? err.message : String(err));
		res.end();
	} finally {
		ac.signal.removeEventListener('abort', onAbort);
		tokenSource.dispose();
	}
	return undefined;
}

type StreamItem = {
	readonly id: string;
	readonly type: IByokLmOutputItem['type'];
	contentParts: number;
	readonly summaries: string[];
	closedSummaries: number;
};

class ByokResponsesStream {
	private _responseId = nextId('resp');
	private readonly _createdAt = Math.floor(Date.now() / 1000);
	private readonly _items: StreamItem[] = [];
	private _sequence = 0;
	private _started = false;

	constructor(private readonly _model: string, private readonly _emit: (frame: string) => void) { }

	get started(): boolean {
		return this._started;
	}

	accept(progress: WodeByokLmChatProgress): void {
		if (progress.type === 'response') {
			this._setResponseId(progress.responseId);
			return;
		}
		this._start();
		switch (progress.type) {
			case 'item':
				this._addItem(progress.outputIndex, progress.item);
				break;
			case 'text': {
				const item = this._getItem(progress.outputIndex, 'message');
				this._textDelta(item.id, progress.outputIndex, item.contentParts - 1, progress.delta);
				break;
			}
			case 'reasoning':
				this._appendReasoning(progress.outputIndex, progress.summaryIndex, progress.delta);
				break;
		}
	}

	finish(result: IByokLmChatResult): void {
		if (result.output.length !== this._items.length) {
			throw new Error('BYOK completion does not match the streamed output');
		}
		this._setResponseId(result.responseId);
		this._start();
		const output = result.output.map((source, outputIndex) => {
			const state = this._getItem(outputIndex, source.type);
			const item = { ...toResponsesOutputItem(source), id: state.id };
			if (item.type === 'message') {
				item.content.forEach((part, contentIndex) => {
					this._event('response.output_text.done', {
						item_id: item.id, output_index: outputIndex, content_index: contentIndex, text: part.text, logprobs: [],
					});
					this._event('response.content_part.done', {
						item_id: item.id, output_index: outputIndex, content_index: contentIndex, part,
					});
				});
			} else if (item.type === 'reasoning') {
				this._closeSummaries(state, outputIndex);
			} else if (item.type === 'function_call') {
				this._event('response.function_call_arguments.done', {
					item_id: item.id, output_index: outputIndex, arguments: item.arguments,
				});
			} else {
				this._event('response.custom_tool_call_input.done', {
					item_id: item.id, output_index: outputIndex, input: item.input,
				});
			}
			// The renderer supplies encrypted reasoning and continuation metadata at the end.
			this._event('response.output_item.done', { output_index: outputIndex, item });
			return item;
		});
		const inputTokens = result.usage?.inputTokens ?? 0;
		const outputTokens = result.usage?.outputTokens ?? 0;
		const usage = {
			input_tokens: inputTokens,
			input_tokens_details: { cached_tokens: 0 },
			output_tokens: outputTokens,
			output_tokens_details: { reasoning_tokens: result.usage?.reasoningTokens ?? 0 },
			total_tokens: inputTokens + outputTokens,
		};
		const response = { ...responseEnvelope(this._responseId, this._model, 'completed', output, usage), created_at: this._createdAt };
		this._event('response.completed', { response });
	}

	fail(message: string): void {
		const error = { code: 'server_error', message };
		const response = { ...this._inProgress(), status: 'failed', error };
		this._event('response.failed', { response });
		this._event('error', { ...error, param: null });
	}

	private _inProgress() {
		return { ...responseEnvelope(this._responseId, this._model, 'in_progress', [], undefined), created_at: this._createdAt };
	}

	private _setResponseId(responseId: string | undefined): void {
		if (responseId) {
			if (this._started && responseId !== this._responseId) {
				throw new Error('BYOK response ID changed after streaming began');
			}
			this._responseId = responseId;
		}
	}

	private _start(): void {
		if (!this._started) {
			this._started = true;
			const response = this._inProgress();
			this._event('response.created', { response });
			this._event('response.in_progress', { response });
		}
	}

	private _getItem(outputIndex: number, type: IByokLmOutputItem['type']): StreamItem {
		const item = this._items[outputIndex];
		if (!item || item.type !== type) {
			throw new Error(`Invalid BYOK ${type} progress at output ${outputIndex}`);
		}
		return item;
	}

	private _addItem(outputIndex: number, source: IByokLmOutputItem): void {
		if (outputIndex !== this._items.length) {
			throw new Error('BYOK output items must be streamed in order');
		}
		const previous = this._items.at(-1);
		if (previous) {
			this._closeSummaries(previous, outputIndex - 1);
		}
		const item = toResponsesOutputItem(source);
		this._items.push({ id: item.id, type: item.type, contentParts: 0, summaries: [], closedSummaries: 0 });
		this._event('response.output_item.added', { output_index: outputIndex, item: toInProgressOutputItem(item) });
		switch (item.type) {
			case 'message':
				this._items[outputIndex].contentParts = item.content.length;
				item.content.forEach((part, contentIndex) => {
					this._event('response.content_part.added', {
						item_id: item.id, output_index: outputIndex, content_index: contentIndex,
						part: { type: 'output_text', text: '', annotations: [], logprobs: [] },
					});
					this._textDelta(item.id, outputIndex, contentIndex, part.text);
				});
				break;
			case 'reasoning':
				item.summary.forEach((part, index) => this._appendReasoning(outputIndex, index, part.text));
				break;
			case 'function_call':
				this._event('response.function_call_arguments.delta', {
					item_id: item.id, output_index: outputIndex, delta: item.arguments,
				});
				break;
			case 'custom_tool_call':
				this._event('response.custom_tool_call_input.delta', {
					item_id: item.id, output_index: outputIndex, delta: item.input,
				});
				break;
		}
	}

	private _textDelta(id: string, outputIndex: number, contentIndex: number, delta: string): void {
		if (delta) {
			this._event('response.output_text.delta', { item_id: id, output_index: outputIndex, content_index: contentIndex, delta, logprobs: [] });
		}
	}

	private _appendReasoning(outputIndex: number, summaryIndex: number, delta: string): void {
		const item = this._getItem(outputIndex, 'reasoning');
		if (summaryIndex < item.closedSummaries || summaryIndex > item.summaries.length) {
			throw new Error('BYOK reasoning summaries must be streamed in order');
		}
		if (summaryIndex === item.summaries.length) {
			this._closeSummaries(item, outputIndex);
			item.summaries.push('');
			this._event('response.reasoning_summary_part.added', {
				item_id: item.id, output_index: outputIndex, summary_index: summaryIndex, part: { type: 'summary_text', text: '' },
			});
		}
		item.summaries[summaryIndex] += delta;
		if (delta) {
			this._event('response.reasoning_summary_text.delta', {
				item_id: item.id, output_index: outputIndex, summary_index: summaryIndex, delta,
			});
		}
	}

	private _closeSummaries(item: StreamItem, outputIndex: number): void {
		while (item.closedSummaries < item.summaries.length) {
			const summaryIndex = item.closedSummaries++;
			const text = item.summaries[summaryIndex];
			const location = { item_id: item.id, output_index: outputIndex, summary_index: summaryIndex };
			this._event('response.reasoning_summary_text.done', { ...location, text });
			this._event('response.reasoning_summary_part.done', { ...location, part: { type: 'summary_text', text } });
		}
	}

	private _event(type: string, data: object): void {
		this._emit(sseEvent(type, { type, sequence_number: this._sequence++, ...data }));
	}
}
