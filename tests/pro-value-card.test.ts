import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Setting } from 'obsidian';
import { App } from 'obsidian-test-mocks/obsidian';
import { PRO_VALUE_HEADLINE, missingGates } from '../src/license/github-obsidian';
import {
	PRO_MONTHLY_CHECKOUT_URL_V2,
	PRO_SPONSOR_CHECKOUT_URL_V2,
	TIER2_CUTOFF_MS,
	monthlySponsorUrl,
	sponsorUrl,
} from '../src/license/github';
import BasesRollupFormulasPlugin from '../src/main';
import { BasesRollupFormulasSettingTab, normalizeSettings } from '../src/settings';
import { PRO_FEATURES } from '../src/pro-features';
import { PRO_UI, SPONSORS, bindPro, resetPro, upgradeProUrl } from '../src/pro';
import { whatProFeatures } from '../src/what-pro';
import { DEFAULT_PRO_PROFILES, buildBatchSyncPlan } from '../src/rollup-engine';
import manifest from '../manifest.json';

function fakePro(active: boolean) {
	return {
		isPro: () => active,
		hasToken: () => active,
		isChecking: () => false,
		isConfigured: () => true,
		getState: () => ({ status: active ? 'pro' : 'signed-out', lastAttemptAt: 0 }),
		onChange: () => () => undefined,
		config: {
			clientId: 'Ov23lic5UPGPZqhBlBGg',
			sponsorLogin: 'theluckystrike',
			minMonthlyUsd: 5,
			oneTimeUsd: 15,
			oneTimeMonths: 0,
			scope: 'read:user',
		},
	};
}

describe('ProValueCard, Pro gates, and What Pro adds demos', () => {
	it('renders the Pro value card when free with /pro/go link and hides it when Pro', () => {
		const app = App.createConfigured__({ files: { 'Projects/Apollo.md': '' } });
		const plugin = new BasesRollupFormulasPlugin(app as never, manifest as never);
		plugin.pro = fakePro(false) as never;
		bindPro(plugin.pro as never);

		const tab = new BasesRollupFormulasSettingTab(app as never, plugin);
		const row = tab.getSettingDefinitions().find((item) => 'name' in item && item.name === 'Pro catalog value');
		expect(row).toBeDefined();
		if (!row || !('render' in row) || !row.render || !('visible' in row) || !row.visible) {
			throw new Error('Missing Pro value card row');
		}
		expect(row.visible()).toBe(true);
		const setting = new Setting(document.createElement('div'));
		row.render(setting, {} as never);
		expect(setting.settingEl.textContent).toContain(PRO_VALUE_HEADLINE);
		const link = setting.settingEl.querySelector<HTMLAnchorElement>('a.pf-pro-value-card-cta');
		expect(link?.getAttribute('href')).toBe('https://notemods.com/pro/go?p=bases-rollup-formulas&s=settings');
		expect(upgradeProUrl('command')).toBe('https://notemods.com/pro/go?p=bases-rollup-formulas&s=command');

		plugin.pro = fakePro(true) as never;
		bindPro(plugin.pro as never);
		expect(row.visible()).toBe(false);
		resetPro();
	});

	it('verifies every PRO_FEATURES gate text exists in source', () => {
		const read = (rel: string) => readFileSync(resolve(process.cwd(), rel), 'utf8');
		expect(missingGates(PRO_FEATURES, read)).toEqual([]);
	});

	it('renders all What Pro adds interactive demos in memory without touching vault files', () => {
		const features = whatProFeatures();
		expect(features).toHaveLength(PRO_FEATURES.length);
		for (const f of features) {
			const el = document.createElement('div');
			f.demo(el);
			expect(el.textContent?.trim().length).toBeGreaterThan(0);
			const btn = el.querySelector('button');
			if (btn) btn.click();
		}
	});

	it('normalizes invalid persisted settings safely', () => {
		const norm = normalizeSettings({
			defaultLinkMode: 'bogus',
			defaultAggregation: 'UNKNOWN',
			parentProperty: '   ',
			profiles: [],
		});
		expect(norm.defaultLinkMode).toBe('parent');
		expect(norm.defaultAggregation).toBe('SUM');
		expect(norm.parentProperty).toBe('parent');
		expect(norm.profiles.length).toBeGreaterThan(0);
	});

	it('gates Pro batch sync when free and applies + undoes atomically when Pro', async () => {
		const initialParent = '---\ntags:\n  - project\ntotal_hours: 2\n---\n# Apollo\n';
		const childContent = '---\nparent: "[[Apollo]]"\nhours: 10\ncost: 500\nblocker: true\n---\n- [x] Done\n- [ ] Open\n';
		const app = App.createConfigured__({
			files: {
				'Projects/Apollo.md': initialParent,
				'Tasks/T1.md': childContent,
			},
		});
		const plugin = new BasesRollupFormulasPlugin(app as never, manifest as never);

		// Free user is blocked
		plugin.pro = fakePro(false) as never;
		bindPro(plugin.pro as never);
		expect(plugin.openBatchSyncModal()).toBeNull();
		expect(await plugin.undoLastBatchSync()).toBe(0);

		// Pro user can apply and undo
		plugin.pro = fakePro(true) as never;
		bindPro(plugin.pro as never);
		const plan = buildBatchSyncPlan(
			[
				{
					path: 'Projects/Apollo.md',
					basename: 'Apollo',
					folder: 'Projects',
					frontmatter: { tags: ['project'], total_hours: 2 },
					content: initialParent,
					tags: ['project'],
				},
				{
					path: 'Tasks/T1.md',
					basename: 'T1',
					folder: 'Tasks',
					frontmatter: { parent: '[[Apollo]]', hours: 10, cost: 500, blocker: true },
					content: childContent,
				},
			],
			DEFAULT_PRO_PROFILES[0]!,
			{ tag: 'project' },
		);

		const updated = await plugin.applyBatchSyncPlan(plan);
		expect(updated).toBe(1);
		expect(plugin.hasBatchUndo()).toBe(true);
		const file = app.vault.getAbstractFileByPath('Projects/Apollo.md');
		const afterApply = await app.vault.read(file as never);
		expect(afterApply).toContain('total_hours: 10');
		expect(afterApply).toContain('tasks_done_pct: 50');

		const restored = await plugin.undoLastBatchSync();
		expect(restored).toBe(1);
		expect(plugin.hasBatchUndo()).toBe(false);
		const afterUndo = await app.vault.read(file as never);
		expect(afterUndo).toBe(initialParent);
		resetPro();
	});

	it('preserves post-sync user body edits on batch undo and supports save-to-note export', async () => {
		const initialParent = '---\ntags:\n  - project\ntotal_hours: 2\n---\n# Apollo\nOriginal body\n';
		const childContent = '---\nparent: "[[Apollo]]"\nhours: 10\n---\n- [x] Done\n';
		const app = App.createConfigured__({
			files: {
				'Projects/Apollo.md': initialParent,
				'Tasks/T1.md': childContent,
			},
		});
		const plugin = new BasesRollupFormulasPlugin(app as never, manifest as never);
		plugin.pro = fakePro(false) as never;
		bindPro(plugin.pro as never);
		expect(await plugin.exportRollupSummary([], 'markdown', 'note')).toBeNull();
		expect(plugin.openProfileEditorModal(DEFAULT_PRO_PROFILES[0]!)).toBeNull();

		plugin.pro = fakePro(true) as never;
		bindPro(plugin.pro as never);
		const plan = buildBatchSyncPlan(
			[
				{
					path: 'Projects/Apollo.md',
					basename: 'Apollo',
					folder: 'Projects',
					frontmatter: { tags: ['project'], total_hours: 2 },
					content: initialParent,
					tags: ['project'],
				},
				{
					path: 'Tasks/T1.md',
					basename: 'T1',
					folder: 'Tasks',
					frontmatter: { parent: '[[Apollo]]', hours: 10 },
					content: childContent,
				},
			],
			DEFAULT_PRO_PROFILES[0]!,
			{ tag: 'project' },
		);

		await plugin.applyBatchSyncPlan(plan);
		const file = app.vault.getAbstractFileByPath('Projects/Apollo.md');
		const synced = await app.vault.read(file as never);
		// Simulate user editing the note body after batch sync
		await app.vault.modify(file as never, synced.replace('Original body', 'New user paragraph'));

		await plugin.undoLastBatchSync();
		const afterSafeUndo = await app.vault.read(file as never);
		expect(afterSafeUndo).toContain('New user paragraph');
		expect(afterSafeUndo).toContain('total_hours: 2');
		expect(afterSafeUndo).not.toContain('tasks_done_pct:');

		// Save custom profile and verify persistence
		await plugin.saveRollupProfile({
			...DEFAULT_PRO_PROFILES[0]!,
			id: 'custom-sprint',
			name: 'Sprint rollup',
		});
		expect(plugin.settings.profiles.some((p) => p.id === 'custom-sprint')).toBe(true);

		// Export Markdown summary directly to a vault note
		const savedPath = await plugin.exportRollupSummary(
			plan.map((item) => item.result),
			'markdown',
			'note',
		);
		expect(savedPath).toMatch(/^Rollup Summary .*\.md$/);
		resetPro();
	});

	it('exposes dual $29 lifetime and $9/mo monthly checkout URLs with TIER2_CUTOFF_MS and 278+ NoteMods copy', () => {
		expect(TIER2_CUTOFF_MS).toBe(Date.parse('2026-12-04T00:00:00Z'));
		expect(PRO_SPONSOR_CHECKOUT_URL_V2).toContain('tier_id=690565&frequency=one-time');
		expect(PRO_MONTHLY_CHECKOUT_URL_V2).toContain('tier_id=690564&frequency=recurring');
		expect(sponsorUrl({ ...SPONSORS, source: 'bases-rollup-formulas' }, 'all')).toContain(
			'tier_id=690565&frequency=one-time',
		);
		expect(monthlySponsorUrl({ ...SPONSORS, source: 'bases-rollup-formulas' }, 'all')).toContain(
			'tier_id=690564&frequency=recurring',
		);
		expect(PRO_VALUE_HEADLINE).toContain('278+ NoteMods');
		expect(PRO_UI.priceText).toContain('$29');
		expect(PRO_UI.priceText).toContain('$9/mo');
		expect(PRO_UI.priceText).toContain('cancel anytime');
		expect(PRO_UI.priceText).toContain('278+ NoteMods');
	});
});
