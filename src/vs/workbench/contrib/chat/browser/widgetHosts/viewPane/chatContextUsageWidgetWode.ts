import type { ILanguageModelChatMetadata } from '../../../common/languageModels.js';
import type { IChatModel, IChatRequestModel } from '../../../common/model/chatModel.js';

export function wodeGetLastContextUsageRequest(session: IChatModel): IChatRequestModel | undefined {
	return session.getRequests().findLast(request => request.response?.usage !== undefined);
}

export interface IWodeContextWindow {
	readonly maxOutputTokens: number | undefined;
	readonly totalContextWindow: number;
	readonly promptTokenLimit: number;
	readonly hasContextSizeOverride: boolean;
}

export function wodeResolveContextWindow(metadata: ILanguageModelChatMetadata, configuredInputTokens: number | undefined): IWodeContextWindow | undefined {
	const maxOutputTokens = metadata.maxOutputTokens;
	const nativeContextWindow = metadata.maxContextWindowTokens ?? metadata.maxInputTokens + maxOutputTokens;
	const totalContextWindow = configuredInputTokens === undefined
		? nativeContextWindow
		: Math.min(nativeContextWindow, configuredInputTokens + maxOutputTokens);
	const promptTokenLimit = Math.min(metadata.maxInputTokens, configuredInputTokens ?? metadata.maxInputTokens, totalContextWindow - maxOutputTokens);
	if (totalContextWindow <= 0 || promptTokenLimit <= 0) {
		return undefined;
	}
	return { maxOutputTokens, totalContextWindow, promptTokenLimit, hasContextSizeOverride: configuredInputTokens !== undefined };
}
