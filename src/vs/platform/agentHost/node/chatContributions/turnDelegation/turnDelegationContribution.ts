/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { ILogService } from '../../../../log/common/log.js';
// WODE-START
import type { IAgentHostChatContribution, IAgentHostChatContributionContext, IHydrationContext } from '../../../common/agentHostChatContributionsService.js';
// WODE-END
import { parseAgentMessageDelegationMeta, readAgentMessageDelegationMeta, toAgentMessageDelegationMeta } from '../../../common/meta/agentMessageDelegationMeta.js';
import { ISessionDataService } from '../../../common/sessionDataService.js';
import { chatStorageUri, MessageKind, type Turn } from '../../../common/state/sessionState.js';

// WODE-START
import type { IDispatchedAction } from '../../../common/agentHostChatContributionsService.js';
import { ActionType } from '../../../common/state/sessionActions.js';
import type { Message, URI as ProtocolURI } from '../../../common/state/sessionState.js';
// WODE-END

/** Persists agent-authored turn delegation and restores it after provider replay. */
export class TurnDelegationContribution extends Disposable implements IAgentHostChatContribution {

	static readonly id = 'turnDelegation';
	readonly order = 50;

	constructor(
		protected readonly _context: IAgentHostChatContributionContext,
		@ILogService private readonly _logService: ILogService,
		@ISessionDataService private readonly _sessionDataService: ISessionDataService,
	) {
		super();
	}

// WODE-START
	// Provider-created steering turns bypass onOutgoingTurn.
	onDidDispatchAction(dispatched: IDispatchedAction): void {
		const { action } = dispatched;
		if (dispatched.rejectionReason !== undefined || action.type !== ActionType.ChatTurnStarted) {
			return;
		}
		void this._wodePersistDelegation(action.message, action.turnId, dispatched.channel).catch(error => {
			this._logService.warn(`[TurnDelegationContribution] Failed to persist turn delegation for ${dispatched.channel}/${action.turnId}`, error);
		});
	}

	private async _wodePersistDelegation(message: Message, turnId: string, chat: ProtocolURI): Promise<void> {
		const delegation = readAgentMessageDelegationMeta(message);
		if (!delegation) {
			return;
		}
		const storage = chatStorageUri(chat);
		if (!storage) {
			return;
		}
		const ref = this._sessionDataService.openDatabase(storage);
		try {
			await ref.object.setTurnDelegation(turnId, JSON.stringify(delegation));
		} finally {
			ref.dispose();
		}
	}
// WODE-END

	async onHydrateTurns(context: IHydrationContext, turns: readonly Turn[]): Promise<readonly Turn[]> {
		if (turns.length === 0) {
			return turns;
		}
		const storage = chatStorageUri(URI.parse(context.chat));
		if (!storage) {
			return turns;
		}
		const ref = await this._sessionDataService.tryOpenDatabase(storage);
		if (!ref) {
			return turns;
		}
		let delegations: Map<string, string>;
		try {
			delegations = await ref.object.getTurnDelegations();
		} catch (error) {
			this._logService.warn(`[TurnDelegationContribution] Failed to restore turn delegation for ${storage.toString()}`, error);
			return turns;
		} finally {
			ref.dispose();
		}
		if (delegations.size === 0) {
			return turns;
		}
		return turns.map(turn => {
			const raw = delegations.get(turn.id);
			if (!raw) {
				return turn;
			}
			let delegation;
			try {
				delegation = parseAgentMessageDelegationMeta(JSON.parse(raw));
			} catch {
				return turn;
			}
			if (!delegation) {
				return turn;
			}
			return {
				...turn,
				message: {
					...turn.message,
					origin: { kind: MessageKind.Agent },
					_meta: {
						...turn.message._meta,
						...toAgentMessageDelegationMeta(delegation),
					},
				},
			};
		});
	}
}
