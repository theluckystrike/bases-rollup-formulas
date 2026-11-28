// Pro feature manifest for What Pro adds demos and gate verification tests.
import type { WhatProFeature } from './license/github-obsidian';

export const PRO_FEATURES: readonly WhatProFeature[] = [
	{
		id: 'vault-batch-sync',
		line: 'Sync rollups across all parent notes matching a .base file, tag, or folder filter in one batch.',
		gate: { file: 'src/main.ts', text: 'openBatchSyncModal' },
	},
	{
		id: 'multi-field-profiles',
		line: 'Run multi-field rollup profiles such as total_hours, budget_spent, tasks_done_pct, and open_blockers together.',
		gate: { file: 'src/settings.ts', text: 'MULTI_FIELD_PRO_LEAD' },
	},
	{
		id: 'batch-dry-run-undo',
		line: 'Preview exact before-and-after YAML diffs before writing, and undo the entire batch in one click.',
		gate: { file: 'src/main.ts', text: 'undoLastBatchSync' },
	},
	{
		id: 'summary-table-export',
		line: 'Export single-project or multi-project rollup tables as Markdown or RFC-4180 CSV.',
		gate: { file: 'src/main.ts', text: 'exportRollupSummary' },
	},
];
