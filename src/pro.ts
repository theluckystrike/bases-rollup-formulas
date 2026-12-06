// GitHub Sponsors Pro facade. Values match the pro block in product.yaml.
// Uses the shared ProValueCard (/pro/go?p=bases-rollup-formulas&s=...) with zero hardcoded sponsor URLs.
import type { SponsorsConfig, SponsorsManager } from './license/index';
import { proValueCardUrl, showProNoticeWithWhatPro } from './license/github-obsidian';
import type { Notice } from 'obsidian';

export const PLUGIN_ID = 'bases-rollup-formulas';
export const PRO_LABEL = 'Pro';
export const UPGRADE_COMMAND_ID = 'upgrade-to-pro';
export const UPGRADE_COMMAND_NAME = `Upgrade to ${PRO_LABEL}`;

/** Appends (Pro) to a UI label consistently. */
export function proLabel(label: string): string {
	return `${label} (${PRO_LABEL})`;
}

export const SPONSORS: SponsorsConfig = {
	// Public client id of the seller's OAuth App (device flow on, no client secret anywhere).
	clientId: 'Ov23lic5UPGPZqhBlBGg',
	sponsorLogin: 'theluckystrike',
	minMonthlyUsd: 9,
	oneTimeUsd: 29,
	// 0 = a one-time sponsorship turns Pro on for life.
	oneTimeMonths: 0,
	// Read-only profile access: the sponsorship tier fields need it. No repository or write access.
	scope: 'read:user',
};

export const PRO_UI = {
	proSummary:
		'Pro adds vault-wide batch rollup sync across .base or tag filters, custom multi-field rollup profiles, dry-run diff preview with one-click batch undo, and Markdown or CSV summary table export.',
	priceText:
		'Sponsor $29 once for lifetime Pro or $9/mo (cancel anytime) across 278+ NoteMods plugins. When you have paid $29 in total, Pro stays on.',
};

export const BATCH_SYNC_PRO_LEAD = `Vault-wide batch rollup sync is a ${PRO_LABEL} feature.`;
export const MULTI_FIELD_PRO_LEAD = `Custom multi-field rollup profiles are a ${PRO_LABEL} feature.`;
export const BATCH_UNDO_PRO_LEAD = `Batch rollup undo is a ${PRO_LABEL} feature.`;
export const EXPORT_TABLE_PRO_LEAD = `Markdown and CSV rollup table export is a ${PRO_LABEL} feature.`;

let manager: SponsorsManager | null = null;
let whatPro: (() => void) | null = null;

/** True when Pro features are active. Reads cached GitHub Sponsors state and never sends a network request. */
export function isPro(): boolean {
	return manager?.isPro() ?? false;
}

/** Connects the facade to the active GitHub Sponsors manager. */
export function bindPro(pro: SponsorsManager): void {
	manager = pro;
}

/** Connects the callback that opens the What Pro adds modal from Pro notices. */
export function bindWhatPro(open: (() => void) | null): void {
	whatPro = open;
}

/** Disconnects the manager and callbacks on unload. */
export function resetPro(): void {
	manager = null;
	whatPro = null;
}

/** Shows the shared Pro notice with the Sponsor button and the What Pro adds link. */
export function proNotice(lead: string): Notice | null {
	return showProNoticeWithWhatPro(manager, lead, () => whatPro?.());
}

/** Returns the measured /pro/go URL for this plugin and surface. */
export function upgradeProUrl(surface = 'command'): string {
	return proValueCardUrl(PLUGIN_ID, surface);
}

/** Opens the /pro/go upgrade page in the browser. */
export function openUpgradePage(surface = 'command'): string {
	const url = upgradeProUrl(surface);
	window.open(url);
	return url;
}
