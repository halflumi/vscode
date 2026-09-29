import type { CopilotSession } from '@github/copilot-sdk';
import { Sequencer } from '../../../../base/common/async.js';
import { Disposable } from '../../../../base/common/lifecycle.js';

type McpInventory = Awaited<ReturnType<CopilotSession['rpc']['mcp']['list']>>;

export class WodeCopilotMcpInventory extends Disposable {
	private readonly _sequencer = new Sequencer();
	private _revision = 0;

	wodeInvalidate(): void {
		this._revision++;
	}

	wodeRefresh(read: () => Promise<McpInventory>, apply: (inventory: McpInventory) => void): Promise<void> {
		return this._sequencer.queue(async () => {
			while (!this._store.isDisposed) {
				const revision = this._revision;
				const inventory = await read();
				if (this._store.isDisposed) {
					return;
				}
				// A live event can overtake the reply. Re-read the full inventory so
				// other servers are still discovered without reverting that event.
				if (revision !== this._revision) {
					continue;
				}
				apply(inventory);
				return;
			}
		});
	}
}
