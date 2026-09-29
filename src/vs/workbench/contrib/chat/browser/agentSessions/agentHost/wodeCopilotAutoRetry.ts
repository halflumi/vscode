import { Action } from '../../../../../../base/common/actions.js';
import { disposableTimeout } from '../../../../../../base/common/async.js';
import { Disposable, DisposableResourceMap, DisposableStore, toDisposable, type IDisposable } from '../../../../../../base/common/lifecycle.js';
import { ResourceMap } from '../../../../../../base/common/map.js';
import { autorun } from '../../../../../../base/common/observable.js';
import { URI } from '../../../../../../base/common/uri.js';
import { getTurnError, type ErrorInfo, type Turn } from '../../../../../../platform/agentHost/common/state/sessionState.js';
import { registerSingleton, InstantiationType } from '../../../../../../platform/instantiation/common/extensions.js';
import { createDecorator } from '../../../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../../../platform/log/common/log.js';
import { INotificationService, Severity } from '../../../../../../platform/notification/common/notification.js';
import { IChatService, type IChatSendRequestOptions } from '../../../common/chatService/chatService.js';

const RETRY_DELAY_MS = 30 * 60 * 1000;

export const IWodeCopilotAutoRetryService = createDecorator<IWodeCopilotAutoRetryService>('wodeCopilotAutoRetryService');

export interface IWodeCopilotAutoRetryService {
	readonly _serviceBrand: undefined;
	wodeScheduleRetry(sessionResource: URI, turn: Turn, options: IChatSendRequestOptions): void;
}

interface IRetry extends IDisposable {
	cancel(): void;
}

function isTransientQueryFailure(error: ErrorInfo | undefined): boolean {
	if (error?.errorType !== 'query') {
		return false;
	}
	if (/^Connection timed out to provider at https?:\/\/\S+$/.test(error.message)) {
		return true;
	}
	const lastError = /^Failed to get response from the AI model; retried [1-9]\d* times \(total retry wait time: [^)]+\) Last error: ([\s\S]+)$/.exec(error.message)?.[1];
	if (lastError === undefined) {
		return false;
	}
	const status = /^\d{3}\b/.exec(lastError)?.[0];
	if (status) {
		return status === '408' || status.startsWith('5');
	}
	return /\b(?:ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|UND_ERR_(?:CONNECT|HEADERS|BODY)_TIMEOUT)\b/.test(lastError)
		|| /\b(?:connection (?:reset|refused)|network (?:error|unreachable)|dns error|socket hang up)\b/i.test(lastError);
}

class CopilotAutoRetryService extends Disposable implements IWodeCopilotAutoRetryService {
	declare readonly _serviceBrand: undefined;
	private readonly _retries = this._register(new DisposableResourceMap<IRetry>());
	// Record turn IDs to survive model unloads, so manual reopening and retrying does not grant
	// another automatic retry.
	private readonly _scheduledTurns = new ResourceMap<string>();

	constructor(
		@IChatService private readonly _chatService: IChatService,
		@INotificationService private readonly _notificationService: INotificationService,
		@ILogService private readonly _logService: ILogService,
	) {
		super();
		this._register(toDisposable(() => this._scheduledTurns.clear()));
		this._register(this._chatService.onDidSubmitRequest(event => this._retries.get(event.chatSessionResource)?.cancel()));
		this._register(this._chatService.onDidDisposeSession(event => {
			for (const resource of event.sessionResources) {
				this._retries.deleteAndDispose(resource);
			}
		}));
	}

	wodeScheduleRetry(sessionResource: URI, turn: Turn, options: IChatSendRequestOptions): void {
		if (!isTransientQueryFailure(getTurnError(turn)) || this._scheduledTurns.get(sessionResource) === turn.id) {
			return;
		}
		// Keep the chat alive while waiting to avoid background chats getting unloaded.
		const sessionRef = this._chatService.acquireExistingSession(sessionResource, 'WodeCopilotAutoRetryService');
		if (!sessionRef) {
			return;
		}
		const model = sessionRef.object;
		const request = model.getRequests().at(-1);
		const response = request?.response;
		if (model.isReadOnly.get() || request?.id !== turn.id || !response || response.isCanceled) {
			sessionRef.dispose();
			return;
		}

		const lifetime = new DisposableStore();
		lifetime.add(sessionRef);
		const pending = new DisposableStore();
		let waiting = true;
		const stopWaiting = () => {
			if (!waiting) {
				return false;
			}
			waiting = false;
			pending.dispose();
			return true;
		};
		const cancel = () => {
			if (stopWaiting()) {
				sessionRef.dispose();
				this._logService.info(`[CopilotAutoRetry] Cancelled turn=${turn.id} session=${sessionResource}`);
			}
		};
		this._scheduledTurns.set(sessionResource, turn.id);
		this._retries.set(sessionResource, {
			cancel,
			dispose: () => {
				cancel();
				lifetime.dispose();
			},
		});
		lifetime.add(model.onDidDispose(() => this._retries.deleteAndDispose(sessionResource)));

		const retryAt = new Date(Date.now() + RETRY_DELAY_MS);
		const cancelAction = pending.add(new Action('copilot.cancelAutomaticRetry', 'Cancel automatic retry', undefined, true, async () => cancel()));
		const notification = this._notificationService.notify({
			id: `copilotAutoRetry:${turn.id}`,
			severity: Severity.Info,
			message: `Copilot will retry "${model.title}" once at ${retryAt.toLocaleTimeString()}.`,
			sticky: true,
			actions: { primary: [cancelAction] },
		});
		pending.add(notification.onDidClose(cancel));
		pending.add(toDisposable(() => notification.close()));
		pending.add(disposableTimeout(() => {
			if (!stopWaiting()) {
				return;
			}
			// resendRequest cancels the active request; a stale timer must not interrupt
			// a newer message or manual retry.
			if (model.getRequests().at(-1) !== request || request.response !== response || model.hasActiveRequest.get() || model.isReadOnly.get()
				|| !response.isComplete || response.isCanceled || !response.result?.errorDetails) {
				sessionRef.dispose();
				this._logService.info(`[CopilotAutoRetry] Skipped turn=${turn.id}: the failed response is no longer available`);
				return;
			}
			this._logService.info(`[CopilotAutoRetry] Resuming turn=${turn.id} session=${sessionResource}`);
			void this._chatService.resendRequest(request, { ...options, modeInfo: request.modeInfo }, true).catch(error => {
				this._logService.error(`[CopilotAutoRetry] Resume failed for turn=${turn.id}`, error);
			}).finally(() => sessionRef.dispose());
		}, RETRY_DELAY_MS));
		this._logService.info(`[CopilotAutoRetry] Scheduled turn=${turn.id} session=${sessionResource} retryAt=${retryAt.toISOString()}`);

		// Observe cancellation, request removal, and read-only changes to cancel stale retries.
		pending.add(response.onDidChange(() => {
			if (response.isCanceled) {
				cancel();
			}
		}));
		lifetime.add(autorun(reader => {
			const latestRequest = model.lastRequestObs.read(reader);
			const readOnly = model.isReadOnly.read(reader);
			if (latestRequest?.id !== turn.id) {
				this._scheduledTurns.delete(sessionResource);
				this._retries.deleteAndDispose(sessionResource);
			} else if (latestRequest !== request || request.response !== response || readOnly) {
				cancel();
			}
		}));
	}
}

registerSingleton(IWodeCopilotAutoRetryService, CopilotAutoRetryService, InstantiationType.Delayed);
