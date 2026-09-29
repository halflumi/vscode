import { isEqual } from '../../../../../base/common/resources.js';
import { hasKey } from '../../../../../base/common/types.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { IChatWidgetService } from '../../../../../workbench/contrib/chat/browser/chat.js';
import { ChatMode } from '../../../../../workbench/contrib/chat/common/chatModes.js';
import { IChatService } from '../../../../../workbench/contrib/chat/common/chatService/chatService.js';
import { ChatModeKind } from '../../../../../workbench/contrib/chat/common/constants.js';
import { ISession } from '../../../../services/sessions/common/session.js';
import { IActiveSession } from '../../../../services/sessions/common/sessionsManagement.js';

export function wodeSyncActiveChatInputMode(
	session: ISession | IActiveSession,
	chatService: IChatService,
	chatWidgetService: IChatWidgetService,
	logService: ILogService,
): boolean {
	if (!hasKey(session, { activeChat: true })) {
		return false;
	}

	const chat = session.activeChat.get();
	const resource = chat.resource;
	const modeId = chat.mode.get()?.id ?? ChatMode.Agent.id;
	const inputModel = chatService.getSession(resource)?.inputModel;
	const currentMode = inputModel?.state.get()?.mode;
	if (currentMode?.id !== modeId || currentMode.kind !== ChatModeKind.Agent) {
		// Retain the intended mode even if discovery is still pending. ChatInputPart
		// reapplies this persisted selection when the custom mode becomes available.
		inputModel?.setState({ mode: { id: modeId, kind: ChatModeKind.Agent } });
	}

	const widget = chatWidgetService.getWidgetBySessionResource(resource);
	if (!widget) {
		return true;
	}

	const apply = async () => {
		const modes = widget.input.currentChatModesObs.get();
		await modes.waitForPendingUpdates();
		if (session.activeChat.get() !== chat
			|| (chat.mode.get()?.id ?? ChatMode.Agent.id) !== modeId
			|| !isEqual(widget.viewModel?.sessionResource, resource)
			|| widget.input.currentChatModesObs.get() !== modes) {
			return;
		}

		const mode = modes.findModeById(modeId);
		if (mode && widget.input.currentModeObs.get().id !== mode.id) {
			widget.input.setChatMode(mode.id, false);
		}
	};
	void apply().catch(err => logService.error('[AgentHostAgentPicker] Failed to synchronize active chat mode', err));
	return true;
}
