import { browser, expect } from '@wdio/globals';
import { obsidianPage } from 'wdio-obsidian-service';
import { lastNotice, pluginId, reloadPlugin } from './load';

const APOLLO = 'Bases Rollup Formulas/Projects/Apollo.md';

describe(`${pluginId} smoke and inspector test`, function () {
	it('is enabled and reloads with no console errors', async function () {
		const state = await reloadPlugin(pluginId);
		expect(state).toEqual({ enabled: true, reloaded: true, errors: [] });
	});

	it('opens the cross-note rollup inspector, computes all 6 aggregations, and writes YAML atomically', async function () {
		const original = await obsidianPage.read(APOLLO);
		try {
			await obsidianPage.openFile(APOLLO);
			await browser.executeObsidianCommand(`${pluginId}:open-rollup-inspector`);

			await browser.waitUntil(
				async () =>
					browser.execute(() => document.querySelectorAll('.brf-inspector-modal .brf-card').length === 6),
				{ timeout: 10000, timeoutMsg: 'Rollup inspector cards did not render' },
			);

			const cards = await browser.execute(() => {
				const out: Record<string, string> = {};
				document.querySelectorAll<HTMLElement>('.brf-inspector-modal .brf-card').forEach((card) => {
					const agg = card.dataset.aggregation ?? '';
					const val = card.querySelector('.brf-card-value')?.textContent?.trim() ?? '';
					out[agg] = val;
				});
				return out;
			});

			expect(cards.COUNT).toBe('2');
			expect(cards.SUM).toBe('18.5');
			expect(cards.AVG).toBe('9.25');
			expect(cards.MIN).toBe('6.5');
			expect(cards.MAX).toBe('12');
			expect(cards.PERCENT_DONE).toBe('60%');

			await browser.execute(() => {
				const btn = document.querySelector<HTMLButtonElement>('.brf-inspector-modal .brf-write-btn');
				btn?.click();
			});

			await browser.waitUntil(
				async () => (await lastNotice()).includes('total_hours: 18.5'),
				{ timeout: 10000, timeoutMsg: 'Write rollup notice did not appear' },
			);

			const updated = await obsidianPage.read(APOLLO);
			expect(updated).toContain('total_hours: 18.5 # previous estimate');

			// Close modal
			await browser.execute(() => {
				document.querySelector<HTMLElement>('.modal-close-button')?.click();
			});
		} finally {
			await obsidianPage.write(APOLLO, original);
		}
	});
});
