import * as dom from '../../../../../../base/browser/dom.js';
import { onUnexpectedError } from '../../../../../../base/common/errors.js';
import { DisposableStore } from '../../../../../../base/common/lifecycle.js';
import type { SessionConfigPropertySchema } from '../../../../../../platform/agentHost/common/state/protocol/commands.js';

export interface IWodeCompactionThresholdHoverItem {
	readonly value: string;
	readonly label: string;
}

export function wodeCreateCompactionThresholdHover(
	schema: SessionConfigPropertySchema,
	currentValue: unknown,
	disposables: DisposableStore,
	onSelect: (item: IWodeCompactionThresholdHoverItem) => Promise<void>,
): HTMLElement {
	const list = dom.$('.wode-compaction-threshold-hover-options');
	list.setAttribute('role', 'listbox');
	list.setAttribute('aria-label', schema.title);

	const buttons = (schema.enum ?? []).map((value, index) => {
		const item = {
			value: String(value),
			label: schema.enumLabels?.[index] ?? String(value),
		};
		const selected = item.value === String(currentValue ?? schema.default);
		const button = dom.append(list, dom.$<HTMLButtonElement>('button.wode-compaction-threshold-hover-option'));
		button.type = 'button';
		button.textContent = item.label;
		button.setAttribute('role', 'option');
		button.setAttribute('aria-selected', String(selected));
		button.classList.toggle('selected', selected);
		button.tabIndex = selected ? 0 : -1;
		disposables.add(dom.addDisposableListener(button, dom.EventType.CLICK, e => {
			dom.EventHelper.stop(e, true);
			void onSelect(item).catch(onUnexpectedError);
		}));
		return button;
	});

	if (buttons.length > 0 && !buttons.some(button => button.tabIndex === 0)) {
		buttons[0].tabIndex = 0;
	}

	disposables.add(dom.addDisposableListener(list, dom.EventType.KEY_DOWN, e => {
		const currentIndex = buttons.indexOf(e.target as HTMLButtonElement);
		if (currentIndex < 0) {
			return;
		}
		let nextIndex: number | undefined;
		switch (e.key) {
			case 'ArrowDown':
			case 'ArrowRight':
				nextIndex = (currentIndex + 1) % buttons.length;
				break;
			case 'ArrowUp':
			case 'ArrowLeft':
				nextIndex = (currentIndex - 1 + buttons.length) % buttons.length;
				break;
			case 'Home':
				nextIndex = 0;
				break;
			case 'End':
				nextIndex = buttons.length - 1;
				break;
		}
		if (nextIndex !== undefined) {
			dom.EventHelper.stop(e, true);
			buttons[nextIndex].focus();
		}
	}));

	return list;
}
