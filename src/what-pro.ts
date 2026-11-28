// Interactive What Pro adds demos on in-memory sample project notes. Never reads or modifies vault files.
import type { App } from 'obsidian';
import type { SponsorsManager } from './license/index';
import { demoText, showWhatProAdds, type WhatProDemoFeature, type WhatProModal } from './license/github-obsidian';
import {
	DEFAULT_PRO_PROFILES,
	buildBatchSyncPlan,
	computeRollup,
	formatRollupCsv,
	formatRollupMarkdownTable,
	type RollupNoteInput,
} from './rollup-engine';
import { PRO_FEATURES } from './pro-features';
import { PRO_UI, SPONSORS } from './pro';

export const SAMPLE_NOTES: readonly RollupNoteInput[] = [
	{
		path: 'Projects/Apollo.md',
		basename: 'Apollo',
		folder: 'Projects',
		frontmatter: { tags: ['project'], status: 'active', total_hours: 10 },
		tags: ['project'],
		content: '---\ntags:\n  - project\nstatus: active\ntotal_hours: 10 # previous estimate\n---\n\n# Apollo Launch\n',
	},
	{
		path: 'Projects/Orion.md',
		basename: 'Orion',
		folder: 'Projects',
		frontmatter: { tags: ['project'], status: 'planning' },
		tags: ['project'],
		content: '---\ntags:\n  - project\nstatus: planning\n---\n\n# Orion Platform\n',
	},
	{
		path: 'Tasks/Apollo API.md',
		basename: 'Apollo API',
		folder: 'Tasks',
		frontmatter: { parent: '[[Apollo]]', hours: 12, cost: 1800, blocker: true },
		content: '---\nparent: "[[Apollo]]"\nhours: 12\ncost: 1800\nblocker: true\n---\n- [x] Design schema\n- [x] Write handlers\n- [ ] Load test\n',
	},
	{
		path: 'Tasks/Apollo Docs.md',
		basename: 'Apollo Docs',
		folder: 'Tasks',
		frontmatter: { parent: '[[Projects/Apollo|Apollo]]', hours: 6.5, cost: 650, blocker: false },
		content: '---\nparent: "[[Projects/Apollo|Apollo]]"\nhours: 6.5\ncost: 650\nblocker: false\n---\n- [x] Draft guide\n- [ ] Publish\n',
	},
	{
		path: 'Tasks/Orion Research.md',
		basename: 'Orion Research',
		folder: 'Tasks',
		frontmatter: { parent: '[[Orion]]', hours: 8, cost: 1200, blocker: true },
		content: '---\nparent: "[[Orion]]"\nhours: 8\ncost: 1200\nblocker: true\n---\n- [x] Interview users\n- [x] Summarize notes\n',
	},
];

function batchSyncDemo(el: HTMLElement): void {
	const profile = DEFAULT_PRO_PROFILES[0]!;
	let filterTag = 'project';
	const out = demoText(el, 'Sample vault batch rollup preview:', '');
	const update = (): void => {
		const plan = buildBatchSyncPlan(SAMPLE_NOTES, profile, { tag: filterTag });
		const lines = plan.map((item) => {
			const summary = item.result.fields.map((f) => `${f.targetProperty}=${f.formatted}`).join(', ');
			return `${item.parentPath} (${item.childCount} children): ${summary}`;
		});
		out.setText(
			`Filter: #${filterTag}\nMatched parent notes: ${plan.length}\n\n${lines.join('\n') || 'No matching parent notes.'}`,
		);
	};
	const controls = el.createDiv({ cls: 'brf-demo-controls' });
	const projectBtn = controls.createEl('button', { type: 'button', text: 'Filter #project' });
	projectBtn.addEventListener('click', () => {
		filterTag = 'project';
		update();
	});
	const emptyBtn = controls.createEl('button', { type: 'button', text: 'Filter #archived' });
	emptyBtn.addEventListener('click', () => {
		filterTag = 'archived';
		update();
	});
	update();
}

function multiFieldProfilesDemo(el: HTMLElement): void {
	const profile = DEFAULT_PRO_PROFILES[0]!;
	const parent = SAMPLE_NOTES[0]!;
	const result = computeRollup(parent, SAMPLE_NOTES, profile);
	const lines = result.fields.map(
		(f) => `${f.targetProperty} (${f.aggregation}${f.sourceProperty ? `(${f.sourceProperty})` : ''}) -> ${f.formatted}`,
	);
	demoText(
		el,
		`Multi-field profile "${profile.name}" on ${parent.path}:`,
		lines.join('\n'),
	);
}

function batchDryRunUndoDemo(el: HTMLElement): void {
	const profile = DEFAULT_PRO_PROFILES[0]!;
	const plan = buildBatchSyncPlan(SAMPLE_NOTES, profile, { tag: 'project' });
	const first = plan[0]!;
	let applied = false;
	const out = demoText(el, `Dry-run YAML diff for ${first.parentPath}:`, '');
	const update = (): void => {
		if (!applied) {
			const diffLines = Object.keys(first.upsert.afterValues).map(
				(k) => `${k}: ${first.upsert.beforeValues[k] ?? '(new)'} -> ${first.upsert.afterValues[k]}`,
			);
			out.setText(`Status: Dry-run preview (not written)\n\n${diffLines.join('\n')}\n\nInline comment preserved:\n${first.upsert.content.trim()}`);
		} else {
			out.setText(`Status: Applied to ${plan.length} notes. Undo snapshot ready.\nClick "Undo sample batch" to restore original YAML.`);
		}
	};
	const controls = el.createDiv({ cls: 'brf-demo-controls' });
	const applyBtn = controls.createEl('button', { type: 'button', text: 'Simulate apply' });
	applyBtn.addEventListener('click', () => {
		applied = true;
		update();
	});
	const undoBtn = controls.createEl('button', { type: 'button', text: 'Undo sample batch' });
	undoBtn.addEventListener('click', () => {
		applied = false;
		update();
	});
	update();
}

function summaryExportDemo(el: HTMLElement): void {
	const profile = DEFAULT_PRO_PROFILES[0]!;
	const plan = buildBatchSyncPlan(SAMPLE_NOTES, profile, { tag: 'project' });
	const results = plan.map((p) => p.result);
	let format: 'markdown' | 'csv' = 'markdown';
	const out = demoText(el, 'Exported summary table:', '');
	const update = (): void => {
		out.setText(format === 'markdown' ? formatRollupMarkdownTable(results) : formatRollupCsv(results));
	};
	const controls = el.createDiv({ cls: 'brf-demo-controls' });
	const mdBtn = controls.createEl('button', { type: 'button', text: 'Markdown table' });
	mdBtn.addEventListener('click', () => {
		format = 'markdown';
		update();
	});
	const csvBtn = controls.createEl('button', { type: 'button', text: 'CSV export' });
	csvBtn.addEventListener('click', () => {
		format = 'csv';
		update();
	});
	update();
}

const DEMOS: Record<string, (el: HTMLElement) => void> = {
	'vault-batch-sync': batchSyncDemo,
	'multi-field-profiles': multiFieldProfilesDemo,
	'batch-dry-run-undo': batchDryRunUndoDemo,
	'summary-table-export': summaryExportDemo,
};

export function whatProFeatures(): WhatProDemoFeature[] {
	return PRO_FEATURES.map((f) => ({
		...f,
		demo:
			DEMOS[f.id] ??
			((el: HTMLElement) => {
				el.createEl('p', { text: f.line });
			}),
	}));
}

export function openWhatPro(
	app: App,
	pro: SponsorsManager | null,
	pluginId: string,
	pluginName: string,
): WhatProModal {
	return showWhatProAdds(
		app,
		pro,
		{ pluginId, pluginName, features: whatProFeatures(), priceText: PRO_UI.priceText },
		SPONSORS,
	);
}
