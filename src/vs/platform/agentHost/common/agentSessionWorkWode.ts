import type { URI } from '../../../base/common/uri.js';
import type { SessionMeta } from './state/sessionState.js';

export type WodeSessionWork = 'busy' | 'subagents' | 'terminal';

export interface IWodeSessionWorkSignal {
	readonly kind: 'wode_session_work';
	readonly chat: URI;
	readonly work: WodeSessionWork | undefined;
}

const sessionWorkKey = 'wode.sessionWork';

function isSessionWork(value: unknown): value is WodeSessionWork {
	return value === 'busy' || value === 'subagents' || value === 'terminal';
}

function readSessionWorkRecord(meta: SessionMeta | undefined): Record<string, WodeSessionWork> {
	const value = meta?.[sessionWorkKey];
	if (!value || typeof value !== 'object' || Array.isArray(value)) {
		return {};
	}

	const result: Record<string, WodeSessionWork> = {};
	for (const [chat, work] of Object.entries(value)) {
		if (isSessionWork(work)) {
			result[chat] = work;
		}
	}
	return result;
}

export function wodeReadChatWork(meta: SessionMeta | undefined, chat: string): WodeSessionWork | undefined {
	return readSessionWorkRecord(meta)[chat];
}

export function wodeReadSessionWork(meta: SessionMeta | undefined): WodeSessionWork | undefined {
	const work = Object.values(readSessionWorkRecord(meta));
	return work.includes('busy') ? 'busy'
		: work.includes('subagents') ? 'subagents'
			: work.includes('terminal') ? 'terminal'
				: undefined;
}

export function wodeSessionWorkLabel(work: 'subagents' | 'terminal'): string {
	return work === 'subagents'
		? 'Subagents working...'
		: 'Background terminal running';
}

export function wodeWithSessionWork(meta: SessionMeta | undefined, chat: string, work: WodeSessionWork | undefined): SessionMeta {
	const chats = readSessionWorkRecord(meta);
	if (work) {
		chats[chat] = work;
	} else {
		delete chats[chat];
	}
	const result = { ...meta };
	if (Object.keys(chats).length) {
		result[sessionWorkKey] = chats;
	} else {
		delete result[sessionWorkKey];
	}
	return result;
}
