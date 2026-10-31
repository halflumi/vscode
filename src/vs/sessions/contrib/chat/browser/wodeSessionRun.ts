import { disposableTimeout, raceCancellationError } from '../../../../base/common/async.js';
import { CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { Event } from '../../../../base/common/event.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { observableFromEvent, waitForState } from '../../../../base/common/observable.js';
import { URI } from '../../../../base/common/uri.js';
import { CommandsRegistry, ICommandService } from '../../../../platform/commands/common/commands.js';
import { IChatWidgetService } from '../../../../workbench/contrib/chat/browser/chat.js';
import { isRequestVM } from '../../../../workbench/contrib/chat/common/model/chatViewModel.js';
import { IChatService } from '../../../../workbench/contrib/chat/common/chatService/chatService.js';
import { ChatAgentLocation } from '../../../../workbench/contrib/chat/common/constants.js';
import { ILanguageModelsService } from '../../../../workbench/contrib/chat/common/languageModels.js';
import { IChatModel } from '../../../../workbench/contrib/chat/common/model/chatModel.js';
import { IExtensionService } from '../../../../workbench/services/extensions/common/extensions.js';
import { isAgentHostProvider, LOCAL_AGENT_HOST_PROVIDER_ID } from '../../../common/agentHostSessionsProvider.js';
import { ISessionsProvidersService } from '../../../services/sessions/browser/sessionsProvidersService.js';
import { ISessionsService } from '../../../services/sessions/browser/sessionsService.js';
import { ISessionsManagementService } from '../../../services/sessions/common/sessionsManagement.js';
import { ChatModelSource, ISession } from '../../../services/sessions/common/session.js';
import { buildOpenSessionLinkUri } from '../../../../platform/agentHost/common/openSessionLink.js';
import { parseChatUri } from '../../../../platform/agentHost/common/state/sessionState.js';

interface ISessionRunOptions {
	session?: string;
	chat?: string;
	newChat?: boolean;
	folder?: string;
	model?: string;
	agent?: string;
	prompt?: string;
	forkRequest?: number;
}

CommandsRegistry.registerCommand('wode.sessions.run', async (accessor, options: ISessionRunOptions) => {
	if (!options || (options.prompt !== undefined && !options.prompt.trim())) {
		throw new Error('wode.sessions.run requires a nonempty prompt when one is supplied.');
	}
	if (options.session && options.folder) {
		throw new Error('wode.sessions.run accepts either session or folder, not both.');
	}
	if ((options.chat !== undefined || options.newChat) && !options.session) {
		throw new Error('wode.sessions.run requires a session to select or create a chat.');
	}
	if (options.chat !== undefined && options.newChat) {
		throw new Error('wode.sessions.run accepts either chat or newChat, not both.');
	}
	if (!options.session && (!options.folder || !options.model)) {
		throw new Error('wode.sessions.run requires folder and model when creating a session.');
	}
	if (options.model !== undefined && !options.model.trim()) {
		throw new Error('wode.sessions.run requires an exact host model ID.');
	}
	const agent = options.agent ?? 'agent';
	if (!agent.trim()) {
		throw new Error('wode.sessions.run requires a nonempty agent name.');
	}

	if (options.forkRequest !== undefined && (!Number.isInteger(options.forkRequest) || options.forkRequest < 2 || !options.session || !options.chat || options.newChat || options.prompt !== undefined)) {
		throw new Error('Forking requires an existing session/chat, a request ordinal >= 2 and no prompt.');
	}
	const commands = accessor.get(ICommandService);
	const widgets = accessor.get(IChatWidgetService);
	const sessions = accessor.get(ISessionsService);
	const management = accessor.get(ISessionsManagementService);
	const providers = accessor.get(ISessionsProvidersService);
	const chatService = accessor.get(IChatService);
	const models = accessor.get(ILanguageModelsService);
	const extensions = accessor.get(IExtensionService);
	const getRegisteredSessions = () => management.getSessions().map(candidate => {
		const workspace = candidate.workspace.get();
		return {
			session: candidate.resource.toString(),
			sessionId: candidate.sessionId,
			providerId: candidate.providerId,
			sessionType: candidate.sessionType,
			status: candidate.status.get(),
			folder: workspace?.folders[0]?.root.toString() ?? null,
			workingDirectories: workspace?.folders.map(folder => folder.workingDirectory.toString()) ?? [],
		};
	});
	const getResponseStates = (model: IChatModel) => model.getRequests().map(request => ({
		requestId: request.id,
		state: request.response?.state,
		incomplete: request.response?.isIncomplete.get() ?? false,
		pendingConfirmation: !!request.response?.isPendingConfirmation.get(),
		canceled: request.response?.isCanceled ?? false,
		errorDetails: request.response?.result?.errorDetails,
	}));
	const disposables = new DisposableStore();
	const cancellation = new CancellationTokenSource();
	let stage = 'session';
	let timedOut = false;
	disposables.add(disposableTimeout(() => {
		timedOut = true;
		cancellation.cancel();
	}, 60_000));
	const wait = <T>(promise: Promise<T>): Promise<T> => raceCancellationError(promise, cancellation.token);

	try {
		const existingResource = options.session ? await wait(management.resolveSessionResource(URI.parse(options.session))) : undefined;
		const existing = existingResource ? management.getSession(existingResource) : undefined;
		if (options.session && !existing) {
			throw new Error(`Session not found: ${options.session}.`);
		}
		const sessionTypeId = 'copilotcli';
		if (existing && existing.sessionType !== sessionTypeId) {
			throw new Error('wode.sessions.run supports only Copilot sessions.');
		}
		const selector = options.model === undefined ? undefined : { vendor: `agent-host-${sessionTypeId}`, id: options.model };
		let selectedAgent: { uri: string; name: string } | undefined;
		const selectAgent = async (session: ISession, name: string, explicit: boolean): Promise<void> => {
			const provider = providers.getProvider(session.providerId);
			if (!provider || !isAgentHostProvider(provider) || !provider.setAgent) {
				throw new Error(`Session provider does not support agent selection: ${session.providerId}.`);
			}
			if (name === 'agent') {
				if (explicit) {
					provider.setAgent(session.sessionId, undefined);
				}
				return;
			}
			stage = `agent ${JSON.stringify(name)}`;
			const selected = await waitForState(observableFromEvent(provider.onDidChangeCustomAgents, () => provider.getCustomAgents(session.sessionId).find(candidate => candidate.name === name)), candidate => !!candidate, undefined, cancellation.token);
			if (!selected) {
				throw new Error(`Agent unavailable: ${name}.`);
			}
			selectedAgent = { uri: selected.uri.toString(), name: selected.name };
			provider.setAgent(session.sessionId, selectedAgent);
		};
		const getSelectableModel = (session: ISession, identifier: string) => {
			const model = providers.getProvider(session.providerId)?.getModelsSnapshot(session.sessionId, identifier).models.find(candidate => candidate.identifier === identifier);
			if (!model) {
				throw new Error(`The requested model is unavailable for this session: ${identifier}. No request was sent.`);
			}
			return model;
		};

		let modelId: string | undefined;
		if (selector) {
			stage = `model ${JSON.stringify(selector)}`;
			await wait(extensions.whenInstalledExtensionsRegistered());
			const sourceVendor = selector.id.includes('/') ? selector.id.split('/')[0] : undefined;
			if (sourceVendor && models.getVendors().some(vendor => vendor.vendor === sourceVendor)) {
				await wait(models.selectLanguageModels({ vendor: sourceVendor }));
			}
			await wait(models.selectLanguageModels(selector));
			modelId = await waitForState(observableFromEvent(models.onDidChangeLanguageModels, () => models.getLanguageModelIds().find(identifier => {
				const model = models.lookupLanguageModel(identifier);
				return model?.vendor === selector.vendor && model.id === selector.id;
			})), (identifier): identifier is string => !!identifier, undefined, cancellation.token);
		}

		let session: ISession;
		let chatResource: URI;
		if (existing) {
			session = existing;
			let chat = options.newChat
				? await wait(management.createNewChatInSession(session, { forceNew: true }))
				: options.chat !== undefined
					? session.chats.get().find(chat => chat.resource.toString() === options.chat)
					: session.mainChat.get();
			if (!chat) {
				throw new Error(`Could not select chat in session ${options.session}.`);
			}
			chatResource = chat.resource;
			await wait(sessions.openChat(session, chatResource));
			if (options.forkRequest !== undefined) {
				const widget = widgets.getWidgetBySessionResource(chatResource);
				const request = widget?.viewModel?.getItems().filter(isRequestVM)[options.forkRequest - 1];
				if (!request) {
					throw new Error('Fork request is outside the visible transcript.');
				}
				await wait(commands.executeCommand('workbench.action.chat.forkConversation', request));
				const active = sessions.activeSession.get();
				const forkChat = active?.activeChat.get();
				if (!active || !forkChat || forkChat.resource.toString() === chatResource.toString()) {
					throw new Error('Fork did not open a new session/chat.');
				}
				const forkSession = management.getSession(active.resource);
				if (!forkSession) {
					throw new Error('Fork session is not registered.');
				}
				session = forkSession;
				chat = forkChat;
				chatResource = forkChat.resource;
			}
			if (options.agent !== undefined) {
				await selectAgent(session, agent, true);
			}
			stage = `chat ${chatResource.toString()}`;
			if (modelId) {
				const provider = providers.getProvider(session.providerId);
				if (!provider) {
					throw new Error(`Session provider unavailable: ${session.providerId}.`);
				}
				getSelectableModel(session, modelId);
				provider.setModel(session.sessionId, chatResource, modelId, ChatModelSource.Chosen);
			}
			if (options.prompt !== undefined) {
				await wait(management.sendRequest(session, chat, { query: options.prompt }));
			}
		} else {
			const folder = URI.parse(options.folder!);
			stage = `session type ${sessionTypeId}`;
			await waitForState(observableFromEvent(management.onDidChangeSessionTypes, () => management.getSessionTypesForFolder(folder).some(candidate =>
				candidate.providerId === LOCAL_AGENT_HOST_PROVIDER_ID && candidate.sessionType.id === sessionTypeId
			)), ready => ready, undefined, cancellation.token);
			const opened = await wait(sessions.openNewSession({
				folderUri: folder,
				providerId: LOCAL_AGENT_HOST_PROVIDER_ID,
				sessionTypeId,
			}, cancellation.token));
			if (opened.trustDeclined) {
				return { type: 'cancelled', errorDetails: { message: 'Workspace trust was declined.' } };
			}
			if (!opened.session) {
				throw new Error(`Could not create session for ${folder.toString()}.`);
			}
			session = opened.session;
			const provider = providers.getProvider(session.providerId);
			if (!provider || !isAgentHostProvider(provider) || !provider.setIsolationMode) {
				throw new Error(`Session provider does not support workspace isolation: ${session.providerId}.`);
			}
			getSelectableModel(session, modelId!);
			provider.setModel(session.sessionId, session.mainChat.get().resource, modelId!, ChatModelSource.Chosen);
			await wait(provider.setIsolationMode(session.sessionId, 'workspace'));
			if (session.modelId.get() !== modelId) {
				throw new Error('The requested model could not be selected. No request was sent.');
			}
			await selectAgent(session, agent, options.agent !== undefined);
			if (options.prompt !== undefined) {
				const requestOptions = { query: options.prompt };
				const sent = Event.toPromise(Event.filter(management.onDidSendRequest, event => event.options === requestOptions), disposables);
				await wait(management.sendNewChatRequest(session, requestOptions));
				session = (await wait(sent)).session;
				await wait(sessions.openChat(session, session.mainChat.get().resource));
			}
			chatResource = session.mainChat.get().resource;
		}

		const visible = sessions.activeSession.get();
		if (visible?.sessionId !== session.sessionId || visible.activeChat.get().resource.toString() !== chatResource.toString()) {
			throw new Error(`Session is not visible in the requested chat: ${chatResource.toString()}.`);
		}
		stage = `chat ${chatResource.toString()}`;
		const modelRef = await wait(chatService.acquireOrLoadSession(chatResource, ChatAgentLocation.Chat, cancellation.token, 'wode.sessions.run'));
		if (!modelRef) {
			throw new Error(`Could not load chat ${chatResource.toString()}.`);
		}
		try {
			const provider = providers.getProvider(session.providerId);
			const backendChat = provider && isAgentHostProvider(provider) ? provider.getBackendChatResource(chatResource) : undefined;
			const parsedChat = backendChat ? parseChatUri(backendChat.toString()) : undefined;
			return {
				session: session.resource.toString(),
				chat: chatResource.toString(),
				openLink: parsedChat ? buildOpenSessionLinkUri(parsedChat.session, parsedChat.chatId) : undefined,
				transcript: modelRef.object.toExport(),
				status: session.status.get(),
				responseStates: getResponseStates(modelRef.object),
				registeredSessions: getRegisteredSessions(),
				selectedAgent,
			};
		} finally {
			modelRef.dispose();
		}
	} catch (error) {
		if (timedOut) {
			throw new Error(`Timed out waiting for ${stage}.`);
		}
		throw error;
	} finally {
		disposables.dispose();
		cancellation.dispose(true);
	}
});
