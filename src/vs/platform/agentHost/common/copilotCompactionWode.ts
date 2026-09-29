import { createSchema, platformSessionSchema, schemaProperty } from './agentHostSchema.js';
import { SessionConfigKey } from './sessionConfigKeys.js';

export const wodeCompactionThresholds = ['40', '50', '60'] as const;
export type WodeCompactionThreshold = typeof wodeCompactionThresholds[number];
export const wodeDefaultCompactionThreshold: WodeCompactionThreshold = '40';

export const wodeCopilotSessionSchema = createSchema({
	...platformSessionSchema.definition,
	[SessionConfigKey.WodeCompactionThreshold]: schemaProperty<WodeCompactionThreshold>({
		type: 'string',
		title: 'Compaction Threshold',
		description: 'Percentage of the prompt budget used before compacting this Copilot session',
		enum: [...wodeCompactionThresholds],
		enumLabels: wodeCompactionThresholds.map(value => `${value}%`),
		default: wodeDefaultCompactionThreshold,
		sessionMutable: true,
	}),
});
