import { disposableTimeout, raceCancellationError } from '../../../../../base/common/async.js';
import { CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { derived, observableFromEvent, waitForState } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { CommandsRegistry, ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { ACTIVE_GROUP } from '../../../../services/editor/common/editorService.js';
import { IExtensionService } from '../../../../services/extensions/common/extensions.js';
import { IChatSessionsService } from '../../common/chatSessionsService.js';
import { ILanguageModelsService } from '../../common/languageModels.js';
import { getChatSessionType, getNewChatSessionResource, isUntitledChatSession } from '../../common/model/chatUri.js';
import { IAgentHostNewSessionFolderService } from '../agentSessions/agentHost/agentHostNewSessionFolderService.js';
import { IAgentHostSessionWorkingDirectoryResolver } from '../agentSessions/agentHost/agentHostSessionWorkingDirectoryResolver.js';
import { IAgentHostUntitledProvisionalSessionService } from '../agentSessions/agentHost/agentHostUntitledProvisionalSessionService.js';
import { ChatViewPaneTarget, IChatWidgetService } from '../chat.js';
import { isRequestVM } from '../../common/model/chatViewModel.js';

interface IChatRunOptions {
	modelSelector: { vendor: string; id: string };
	agent?: string;
	prompt?: string;
	sessionResource?: string | null;
	forkRequest?: number;
}

CommandsRegistry.registerCommand('wode.chat.run', async (accessor, options: IChatRunOptions) => {
	const selector = options?.modelSelector;
	const agent = options?.agent ?? 'agent';
	if (!selector?.vendor?.startsWith('agent-host-') || !selector.id?.trim() || !agent.trim()) {
		throw new Error('wode.chat.run requires an Agent Host model selector and a nonempty agent name.');
	}
	if (options.prompt !== undefined && !options.prompt.trim()) {
		throw new Error('The prompt must be nonempty when supplied.');
	}
	if (options.forkRequest !== undefined && (!Number.isInteger(options.forkRequest) || options.forkRequest < 2 || !options.sessionResource || options.prompt !== undefined)) {
		throw new Error('Forking requires an existing session, a request ordinal >= 2 and no prompt.');
	}
	const commands = accessor.get(ICommandService);
	const widgets = accessor.get(IChatWidgetService);
	const models = accessor.get(ILanguageModelsService);
	const sessions = accessor.get(IChatSessionsService);
	const extensions = accessor.get(IExtensionService);
	const folders = accessor.get(IAgentHostNewSessionFolderService);
	const workingDirectories = accessor.get(IAgentHostSessionWorkingDirectoryResolver);
	const workspace = accessor.get(IWorkspaceContextService);
	const provisionals = accessor.get(IAgentHostUntitledProvisionalSessionService);
	const disposables = new DisposableStore();
	const cancellation = new CancellationTokenSource();
	let stage = 'chat session';
	let timedOut = false;
	const startupDeadline = disposables.add(disposableTimeout(() => {
		timedOut = true;
		cancellation.cancel();
	}, 60_000));
	const wait = <T>(promise: Promise<T>): Promise<T> => raceCancellationError(promise, cancellation.token);
	try {
		await wait(extensions.whenInstalledExtensionsRegistered());
		const sourceVendor = selector.id.includes('/') ? selector.id.split('/')[0] : undefined;
		if (sourceVendor && models.getVendors().some(vendor => vendor.vendor === sourceVendor)) {
			await wait(models.selectLanguageModels({ vendor: sourceVendor }));
		}
		if (!await wait(sessions.canResolveChatSession(selector.vendor))) {
			throw new Error(`Chat harness unavailable: ${selector.vendor}.`);
		}
		const sessionResource = options.sessionResource ? URI.parse(options.sessionResource) : getNewChatSessionResource(selector.vendor);
		if (getChatSessionType(sessionResource) !== selector.vendor) {
			throw new Error(`Session does not match chat harness: ${selector.vendor}.`);
		}
		const widget = await wait(options.sessionResource
			? widgets.openSession(sessionResource, ACTIVE_GROUP, { revealIfOpened: true })
			: widgets.openSession(sessionResource, ChatViewPaneTarget, { sessionTypeSelectionReason: 'explicitOverride' }));
		if (!widget?.viewModel || getChatSessionType(widget.viewModel.sessionResource) !== selector.vendor) {
			throw new Error(`Could not open chat harness: ${selector.vendor}.`);
		}
		if (options.forkRequest !== undefined) {
			const request = widget.viewModel.getItems().filter(isRequestVM)[options.forkRequest - 1];
			if (!request) {
				throw new Error('Fork request is outside the visible transcript.');
			}
			widget.focusInput();
			await wait(commands.executeCommand('workbench.action.chat.forkConversation', request));
			const fork = widgets.lastFocusedWidget;
			const resource = fork?.viewModel?.sessionResource;
			if (!resource || resource.toString() === sessionResource.toString() || getChatSessionType(resource) !== selector.vendor) {
				throw new Error('Fork did not open a new chat widget/model.');
			}
			return { sessionResource: resource.toString() };
		}
		disposables.add(widgets.onDidRemoveWidget(removed => {
			if (removed === widget) {
				cancellation.cancel();
			}
		}));
		disposables.add(widget.onDidChangeViewModel(() => {
			if (widget.viewModel?.sessionResource.toString() !== sessionResource.toString()) {
				cancellation.cancel();
			}
		}));
		stage = `model ${JSON.stringify(selector)}`;
		await wait(models.selectLanguageModels(selector));
		const modelId = await waitForState(observableFromEvent(models.onDidChangeLanguageModels, () => models.getLanguageModelIds().find(identifier => {
			const model = models.lookupLanguageModel(identifier);
			return model?.vendor === selector.vendor && model.id === selector.id;
		})), (identifier): identifier is string => !!identifier, undefined, cancellation.token);
		stage = `agent ${JSON.stringify(agent)}`;
		if (isUntitledChatSession(sessionResource)) {
			const workingDirectory = folders.getFolder(sessionResource)
				?? workingDirectories.resolve(sessionResource)
				?? folders.getDefaultFolder()
				?? workspace.getWorkspace().folders[0]?.uri;
			if (!await wait(provisionals.getOrCreate(sessionResource, selector.vendor.slice('agent-host-'.length), workingDirectory))) {
				throw new Error(`Could not prepare custom agents for ${sessionResource}.`);
			}
		}
		// The standard open command skips unknown modes rather than waiting for custom agents.
		await wait(widget.input.currentChatModesObs.get().waitForPendingUpdates());
		const mode = await waitForState(derived(reader => {
			const modes = widget.input.currentChatModesObs.read(reader);
			return observableFromEvent(modes.onDidChange, () => modes.findModeByName(agent)).read(reader);
		}), mode => !!mode, undefined, cancellation.token);
		const model = models.lookupLanguageModel(modelId);
		if (cancellation.token.isCancellationRequested || !mode || !model || widget.viewModel?.sessionResource.toString() !== sessionResource.toString()) {
			throw new Error('Chat selection changed during startup. No request was sent.');
		}
		widget.input.setChatMode(mode.id, true, true);
		widget.input.setCurrentLanguageModel({ identifier: modelId, metadata: model }, true);
		if (widget.input.currentModeObs.get().id !== mode.id || widget.input.selectedLanguageModel.get()?.identifier !== modelId) {
			throw new Error('The requested chat agent or model could not be selected. No request was sent.');
		}
		// workbench.action.chat.open reveals the last-focused widget.
		widget.focusInput();
		startupDeadline.dispose();
		disposables.clear();
		if (options.prompt === undefined) {
			return { sessionResource: sessionResource.toString() };
		}
		const result = await commands.executeCommand('workbench.action.chat.open', {
			query: options.prompt,
			blockOnResponse: true,
			modelSelector: selector,
			mode: mode.id,
		});
		// First Send replaces the untitled UI resource with a newly generated real
		// resource, not the backend UUID used to provision custom agents.
		const persistedResource = sessions.getMaterializedSessionResource(sessionResource) ?? widget.viewModel?.sessionResource;
		if (!persistedResource || isUntitledChatSession(persistedResource)) {
			throw new Error('Chat submission did not materialize a session.');
		}
		return { result, sessionResource: persistedResource.toString() };
	} catch (error) {
		if (timedOut) {
			throw new Error(`Timed out waiting for ${stage}. No request was sent.`);
		}
		throw error;
	} finally {
		disposables.dispose();
		cancellation.dispose(true);
	}
});
