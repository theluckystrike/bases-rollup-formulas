import { browser, expect } from '@wdio/globals';
import { obsidianPage } from 'wdio-obsidian-service';
import { pluginId } from './load';

const APOLLO = 'Bases Rollup Formulas/Projects/Apollo.md';
const ORION = 'Bases Rollup Formulas/Projects/Orion.md';

interface ProHandle {
	opts: {
		http: unknown;
		tokens: {
			get(): string | null;
			set(v: string): void;
			clear(): void;
		};
	};
	isPro(): boolean;
	refreshNow(): Promise<void>;
	signOut(): void;
}

type HostApp = {
	plugins: { plugins: Record<string, { pro: ProHandle }> };
	setting: { open(): void; close(): void; openTabById(tabId: string): void };
};

async function setPro(on: boolean): Promise<boolean> {
	return browser.executeObsidian(
		async ({ app }, id, active) => {
			const pro = (app as unknown as HostApp).plugins.plugins[id]!.pro;
			if (!active) {
				pro.signOut();
				return pro.isPro();
			}
			// Synthetic in-memory token store and HTTP reply (no network or OS Keychain required).
			let token: string | null = 'gho_' + '0'.repeat(36);
			pro.opts.tokens.get = () => token;
			pro.opts.tokens.set = (v: string) => {
				token = v;
			};
			pro.opts.tokens.clear = () => {
				token = null;
			};
			pro.opts.http = async () => ({
				status: 200,
				json: {
					data: {
						viewer: { login: 'demo-reader', totalSponsorshipAmountAsSponsorInCents: 1500 },
						user: {
							viewerIsSponsoring: true,
							sponsorshipForViewerAsSponsor: {
								isActive: true,
								isOneTimePayment: false,
								tier: { name: '$5 a month', monthlyPriceInCents: 500 },
							},
						},
					},
				},
			});
			await pro.refreshNow();
			return pro.isPro();
		},
		pluginId,
		on,
	);
}

describe(`${pluginId} settings tab and Pro batch sync`, function () {
	afterEach(async function () {
		await browser.executeObsidian(({ app }) => {
			activeDocument.querySelectorAll<HTMLElement>('.modal-close-button').forEach((b) => b.click());
			(app as unknown as HostApp).setting.close();
		});
	});

	after(async function () {
		await setPro(false);
	});

	it('opens the plugin Settings tab and renders ProValueCard with /pro/go link', async function () {
		expect(await setPro(false)).toBe(false);
		await browser.executeObsidian(({ app }, id) => {
			const setting = (app as unknown as HostApp).setting;
			setting.open();
			setting.openTabById(id);
		}, pluginId);

		await browser
			.waitUntil(
				async () =>
					browser.executeObsidian(() => activeDocument.querySelector('.pf-pro-value-card-cta') !== null),
				{ timeout: 10000 },
			)
			.catch(async () => {
				const diag = await browser.executeObsidian(({ app }, id) => {
					const s = (app as unknown as HostApp).setting as unknown as { activeTab?: { id?: string } };
					return {
						activeTab: s.activeTab?.id,
						tabText: activeDocument.querySelector('.vertical-tab-content')?.textContent?.slice(0, 300),
						pluginLoaded: Boolean((app as unknown as HostApp).plugins.plugins[id]),
					};
				}, pluginId);
				throw new Error(`ProValueCard did not render in Settings tab: ${JSON.stringify(diag)}`);
			});

		const href = await browser.executeObsidian(() => {
			const link = activeDocument.querySelector<HTMLAnchorElement>('.pf-pro-value-card-cta');
			return link?.getAttribute('href') ?? '';
		});
		expect(href).toBe('https://notemods.com/pro/go?p=bases-rollup-formulas&s=settings');
	});

	it('runs Pro vault-wide batch rollup sync with dry-run diff preview and 1-click undo', async function () {
		const apolloBefore = await obsidianPage.read(APOLLO);
		const orionBefore = await obsidianPage.read(ORION);
		try {
			expect(await setPro(true)).toBe(true);
			await browser.executeObsidianCommand(`${pluginId}:batch-sync-rollups`);

			await browser.waitUntil(
				async () =>
					browser.executeObsidian(
						() => activeDocument.querySelectorAll('.brf-batch-modal .brf-diff-item').length >= 2,
					),
				{ timeout: 10000, timeoutMsg: 'Batch sync dry-run diff items did not render' },
			);

			// Apply batch sync
			await browser.executeObsidian(() => {
				const btn = activeDocument.querySelector<HTMLButtonElement>('.brf-batch-modal button.mod-cta');
				btn?.click();
			});

			await browser.waitUntil(
				async () => {
					const content = await obsidianPage.read(APOLLO);
					return content.includes('total_hours: 18.5') && content.includes('tasks_done_pct: 60');
				},
				{ timeout: 10000, timeoutMsg: 'Batch sync did not update Apollo.md' },
			);

			const orionAfter = await obsidianPage.read(ORION);
			expect(orionAfter).toContain('total_hours: 8');
			expect(orionAfter).toContain('tasks_done_pct: 100');

			// 1-click Undo last batch sync
			await browser.executeObsidian(() => {
				const buttons = [...activeDocument.querySelectorAll<HTMLButtonElement>('.brf-batch-modal button')];
				const undo = buttons.find((b) => b.textContent?.includes('Undo last batch sync'));
				undo?.click();
			});

			await browser.waitUntil(
				async () => (await obsidianPage.read(APOLLO)) === apolloBefore,
				{ timeout: 10000, timeoutMsg: 'Batch undo did not restore Apollo.md' },
			);
			expect(await obsidianPage.read(ORION)).toBe(orionBefore);
		} finally {
			await obsidianPage.write(APOLLO, apolloBefore);
			await obsidianPage.write(ORION, orionBefore);
			await setPro(false);
		}
	});
});
