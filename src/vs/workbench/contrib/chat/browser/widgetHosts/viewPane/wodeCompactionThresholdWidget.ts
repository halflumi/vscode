import './media/wodeCompactionThresholdWidget.css';
import * as dom from '../../../../../../base/browser/dom.js';
import { Disposable } from '../../../../../../base/common/lifecycle.js';
import { autorun } from '../../../../../../base/common/observable.js';
import { IInstantiationService } from '../../../../../../platform/instantiation/common/instantiation.js';
import { SessionConfigKey } from '../../../../../../platform/agentHost/common/sessionConfigKeys.js';
import type { IChatWidget } from '../../chat.js';
import { AgentHostChatInputPicker } from '../../agentSessions/agentHost/agentHostChatInputPicker.js';
import { ChatContextUsageWidget } from './chatContextUsageWidget.js';

export class WodeCompactionThresholdWidget extends Disposable {

	readonly domNode = dom.$('.wode-compaction-threshold-widget');
	private readonly _picker: AgentHostChatInputPicker;

	constructor(
		chatWidget: IChatWidget,
		private readonly _contextUsageWidget: ChatContextUsageWidget,
		@IInstantiationService instantiationService: IInstantiationService,
	) {
		super();

		const pickerContainer = dom.append(this.domNode, dom.$('.wode-compaction-threshold-picker'));
		this._picker = this._register(instantiationService.createInstance(
			AgentHostChatInputPicker,
			chatWidget,
			SessionConfigKey.WodeCompactionThreshold,
		));
		this._picker.render(pickerContainer);

		this._register(this._picker.onDidChangeVisibility(() => this._updateVisibility()));
		this._register(autorun(reader => {
			this._contextUsageWidget.isVisible.read(reader);
			this._updateVisibility();
		}));
	}

	private _updateVisibility(): void {
		this.domNode.classList.toggle(
			'wode-compaction-threshold-widget-hidden',
			!this._contextUsageWidget.isVisible.get() || !this._picker.wodeIsVisible,
		);
	}
}
