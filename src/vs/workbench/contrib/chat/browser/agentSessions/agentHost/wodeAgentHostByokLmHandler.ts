import { IByokLmChatRequest } from '../../../../../../platform/agentHost/common/agentHostByokLm.js';
import { IContextKeyService } from '../../../../../../platform/contextkey/common/contextkey.js';
import { IFileService } from '../../../../../../platform/files/common/files.js';
import { ILogService } from '../../../../../../platform/log/common/log.js';
import { IChatEntitlementService } from '../../../../../services/chat/common/chatEntitlementService.js';
import { IPathService } from '../../../../../services/path/common/pathService.js';
import { ILanguageModelsService } from '../../../common/languageModels.js';
import { AgentHostByokLmHandler } from './agentHostByokLmHandler.js';
import { wodePatchRequest } from './agentHostByokLmHandlerWode.js';

export class WodeAgentHostByokLmHandler extends AgentHostByokLmHandler {
	constructor(
		@ILanguageModelsService languageModelsService: ILanguageModelsService,
		@ILogService logService: ILogService,
		@IChatEntitlementService chatEntitlementService: IChatEntitlementService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IFileService private readonly fileService: IFileService,
		@IPathService private readonly pathService: IPathService,
	) {
		super(languageModelsService, logService, chatEntitlementService, contextKeyService);
	}

	protected override wodePrepareRequest(request: IByokLmChatRequest): Promise<IByokLmChatRequest> {
		return wodePatchRequest(request, this.fileService, this.pathService);
	}
}
