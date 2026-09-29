import { CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { Disposable, DisposableStore, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { autorun } from '../../../../base/common/observable.js';
import { Action2, MenuId, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ContextKeyExpr, type IContextKey, RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { ChatContextKeys } from '../common/actions/chatContextKeys.js';
import { type IChatSession, IChatSessionsService, isAgentHostSessionResource } from '../common/chatSessionsService.js';
import { getChatSessionType, isUntitledChatSession } from '../common/model/chatUri.js';
import { type IChatWidget, IChatWidgetService } from './chat.js';
import { CHAT_CATEGORY } from './actions/chatActions.js';
import type { IChatExecuteActionContext } from './actions/chatExecuteActions.js';
import { ChatWidget } from './widget/chatWidget.js';

const backgroundTerminalsCanStop = new RawContextKey<boolean>('chatBackgroundTerminalsCanStop', false);
const backgroundTerminalsStopPending = new RawContextKey<boolean>('chatBackgroundTerminalsStopPending', false);

class ChatBackgroundTerminals extends Disposable {
	static readonly ID = 'chatBackgroundTerminalsWode';
	readonly id = ChatBackgroundTerminals.ID;

	private readonly _canStopKey: IContextKey<boolean>;
	private readonly _pendingKey: IContextKey<boolean>;
	private readonly _sessionListeners = this._register(new MutableDisposable<DisposableStore>());
	private readonly _resolution = this._register(new MutableDisposable<CancellationTokenSource>());
	private _session: IChatSession | undefined;
	private _sessionResource: string | undefined;
	private _generation = 0;

	constructor(
		private readonly _widget: IChatWidget,
		@IChatSessionsService private readonly _chatSessionsService: IChatSessionsService,
		@INotificationService private readonly _notificationService: INotificationService,
		@ILogService private readonly _logService: ILogService,
	) {
		super();
		this._canStopKey = backgroundTerminalsCanStop.bindTo(_widget.scopedContextKeyService);
		this._pendingKey = backgroundTerminalsStopPending.bindTo(_widget.scopedContextKeyService);
		this._register(_widget.onDidChangeViewModel(() => this._resolveSession()));
		this._resolveSession();
	}

	private _resolveSession(): void {
		const generation = ++this._generation;
		this._resolution.value?.cancel();
		this._resolution.clear();
		this._sessionListeners.clear();
		this._session = undefined;
		this._sessionResource = undefined;
		this._canStopKey.set(false);
		this._pendingKey.set(false);

		const resource = this._widget.viewModel?.sessionResource;
		if (!resource || isUntitledChatSession(resource) || !isAgentHostSessionResource(resource)) {
			return;
		}
		const sessionType = getChatSessionType(resource);
		if (!this._chatSessionsService.getContentProviderSchemes().includes(sessionType)) {
			return;
		}

		const resourceKey = resource.toString();
		const cancellation = new CancellationTokenSource();
		this._resolution.value = cancellation;
		void this._chatSessionsService.getOrCreateChatSession(resource, cancellation.token).then(session => {
			if (cancellation.token.isCancellationRequested || generation !== this._generation || this._widget.viewModel?.sessionResource.toString() !== resourceKey) {
				return;
			}

			this._session = session;
			this._sessionResource = resourceKey;
			const listeners = new DisposableStore();
			listeners.add(session.onWillDispose(() => {
				if (this._session === session && generation === this._generation) {
					this._sessionListeners.clear();
					this._session = undefined;
					this._sessionResource = undefined;
					this._canStopKey.set(false);
					this._pendingKey.set(false);
				}
			}));
			const control = session.wodeBackgroundTerminals;
			if (control) {
				listeners.add(autorun(reader => {
					this._canStopKey.set(control.canStop.read(reader));
				}));
			}
			this._sessionListeners.value = listeners;
		}, error => {
			if (!cancellation.token.isCancellationRequested && generation === this._generation && !isCancellationError(error)) {
				this._logService.error('[ChatBackgroundTerminalsWode] Failed to resolve conversation', error);
			}
		}).finally(() => {
			if (this._resolution.value === cancellation) {
				this._resolution.clear();
			}
		});
	}

	async stop(): Promise<void> {
		const session = this._session;
		const resourceKey = this._sessionResource;
		const control = session?.wodeBackgroundTerminals;
		if (!session || !resourceKey || !control || this._pendingKey.get() || !control.canStop.get()) {
			return;
		}
		if (this._widget.viewModel?.sessionResource.toString() !== resourceKey || this._widget.scopedContextKeyService.getContextKeyValue<boolean>(ChatContextKeys.hasActiveRequest.key)) {
			return;
		}

		const generation = this._generation;
		this._pendingKey.set(true);
		try {
			await control.wodeStop();
		} catch (error) {
			this._notificationService.error(`Failed to stop background terminals: ${toErrorMessage(error)}`);
		} finally {
			if (generation === this._generation && this._session === session && this._sessionResource === resourceKey) {
				this._pendingKey.set(false);
			}
		}
	}

	override dispose(): void {
		this._generation++;
		this._resolution.value?.cancel();
		super.dispose();
	}
}

class StopBackgroundTerminalsAction extends Action2 {
	static readonly ID = 'workbench.action.chat.stopBackgroundTerminals';

	constructor() {
		super({
			id: StopBackgroundTerminalsAction.ID,
			title: { value: 'Stop background terminals', original: 'Stop background terminals' },
			category: CHAT_CATEGORY,
			f1: true,
			icon: Codicon.stopCircle,
			precondition: ContextKeyExpr.and(
				backgroundTerminalsCanStop,
				ChatContextKeys.hasActiveRequest.negate(),
				backgroundTerminalsStopPending.negate(),
			),
			menu: {
				id: MenuId.ChatExecute,
				group: 'navigation',
				order: 3,
				when: ContextKeyExpr.and(
					backgroundTerminalsCanStop,
					ChatContextKeys.hasActiveRequest.negate(),
				),
			},
		});
	}

	override async run(accessor: ServicesAccessor, ...args: unknown[]): Promise<void> {
		const context = args[0] as IChatExecuteActionContext | undefined;
		const widget = context?.widget ?? accessor.get(IChatWidgetService).lastFocusedWidget;
		await widget?.getContrib<ChatBackgroundTerminals>(ChatBackgroundTerminals.ID)?.stop();
	}
}

ChatWidget.CONTRIBS.push(ChatBackgroundTerminals);
registerAction2(StopBackgroundTerminalsAction);
