import { Notice, Plugin, TFile } from 'obsidian';
import { createGitHubSponsors } from './license/github-obsidian';
import type { SponsorsManager } from './license/index';
import { setupHello, type HelloController } from './hello/index';
import WHATS_NEW from './whats-new.json';
import {
	computeRollup,
	formatRollupCsv,
	formatRollupMarkdownTable,
	revertYamlProperties,
	upsertYamlProperties,
	type BatchSyncPlanItem,
	type RollupNoteInput,
	type RollupProfile,
	type RollupResult,
} from './rollup-engine';
import {
	BATCH_SYNC_PRO_LEAD,
	BATCH_UNDO_PRO_LEAD,
	EXPORT_TABLE_PRO_LEAD,
	MULTI_FIELD_PRO_LEAD,
	SPONSORS,
	UPGRADE_COMMAND_ID,
	UPGRADE_COMMAND_NAME,
	bindPro,
	bindWhatPro,
	isPro,
	openUpgradePage,
	proNotice,
	resetPro,
} from './pro';
import { openWhatPro } from './what-pro';
import {
	BasesRollupFormulasSettingTab,
	DEFAULT_SETTINGS,
	normalizeSettings,
	type BasesRollupFormulasSettings,
} from './settings';
import { RollupInspectorModal } from './inspector-modal';
import { BatchSyncModal } from './batch-sync-modal';
import { RollupProfileEditorModal } from './profile-editor-modal';

interface BatchUndoEntry {
	beforeContent: string;
	afterContent: string;
	beforeValues: Record<string, string | null>;
}

interface BatchUndoSnapshot {
	createdAt: number;
	files: Map<string, BatchUndoEntry>;
}

export default class BasesRollupFormulasPlugin extends Plugin {
	settings: BasesRollupFormulasSettings = DEFAULT_SETTINGS;
	pro: SponsorsManager | null = null;
	hello: HelloController | null = null;
	private lastBatchUndo: BatchUndoSnapshot | null = null;

	async onload(): Promise<void> {
		await this.loadSettings();

		this.pro = createGitHubSponsors(this.app, this.manifest.id, SPONSORS, this);
		this.pro.init();
		bindPro(this.pro);
		bindWhatPro(() => {
			this.openWhatPro();
		});
		this.app.workspace.onLayoutReady(() => {
			void this.pro?.refresh();
		});

		this.hello = setupHello(this, WHATS_NEW);
		this.addSettingTab(new BasesRollupFormulasSettingTab(this.app, this));

		this.addCommand({
			id: 'open-rollup-inspector',
			name: 'Open cross-note rollup inspector',
			checkCallback: (checking) => {
				const file = this.app.workspace.getActiveFile();
				if (!file || file.extension !== 'md') return false;
				if (!checking) {
					this.openInspectorModal(file);
				}
				return true;
			},
		});

		this.addCommand({
			id: 'write-active-rollup',
			name: 'Write rollup to active note YAML',
			checkCallback: (checking) => {
				const file = this.app.workspace.getActiveFile();
				if (!file || file.extension !== 'md') return false;
				if (!checking) {
					void this.writeDefaultRollupForFile(file);
				}
				return true;
			},
		});

		this.addCommand({
			id: 'batch-sync-rollups',
			name: 'Batch sync rollups across vault',
			callback: () => {
				this.openBatchSyncModal();
			},
		});

		this.addCommand({
			id: 'undo-batch-rollup-sync',
			name: 'Undo last batch rollup sync',
			callback: () => {
				void this.undoLastBatchSync();
			},
		});

		this.addCommand({
			id: 'export-rollup-markdown',
			name: 'Export rollup summary as Markdown table',
			callback: () => {
				void this.exportActiveNoteSummary('markdown', 'clipboard');
			},
		});

		this.addCommand({
			id: 'save-rollup-markdown-note',
			name: 'Save rollup summary as Markdown note',
			callback: () => {
				void this.exportActiveNoteSummary('markdown', 'note');
			},
		});

		this.addCommand({
			id: 'export-rollup-csv',
			name: 'Export rollup summary as CSV',
			callback: () => {
				void this.exportActiveNoteSummary('csv', 'clipboard');
			},
		});

		this.addCommand({
			id: 'what-pro-adds',
			name: 'Show what Pro adds',
			callback: () => {
				this.openWhatPro();
			},
		});

		this.addCommand({
			id: UPGRADE_COMMAND_ID,
			name: UPGRADE_COMMAND_NAME,
			callback: () => {
				openUpgradePage('command');
			},
		});
	}

	onunload(): void {
		this.lastBatchUndo = null;
		resetPro();
	}

	async loadSettings(): Promise<void> {
		this.settings = normalizeSettings(await this.loadData());
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.settings);
	}

	openWhatPro(): void {
		openWhatPro(this.app, this.pro, this.manifest.id, this.manifest.name);
	}

	openInspectorModal(file: TFile): RollupInspectorModal {
		const modal = new RollupInspectorModal(this.app, this, file);
		modal.open();
		return modal;
	}

	openBatchSyncModal(profileId?: string): BatchSyncModal | null {
		if (!isPro()) {
			proNotice(BATCH_SYNC_PRO_LEAD);
			return null;
		}
		const modal = new BatchSyncModal(this.app, this, profileId);
		modal.open();
		return modal;
	}

	openProfileEditorModal(
		profile: RollupProfile,
		onSaved?: () => void,
	): RollupProfileEditorModal | null {
		if (!isPro()) {
			proNotice(MULTI_FIELD_PRO_LEAD);
			return null;
		}
		const modal = new RollupProfileEditorModal(this.app, profile, async (updated) => {
			await this.saveRollupProfile(updated);
			onSaved?.();
		});
		modal.open();
		return modal;
	}

	async saveRollupProfile(profile: RollupProfile): Promise<void> {
		const idx = this.settings.profiles.findIndex((p) => p.id === profile.id);
		const nextProfiles =
			idx !== -1
				? this.settings.profiles.map((p, i) => (i === idx ? profile : p))
				: [...this.settings.profiles, profile];
		this.settings = normalizeSettings({
			...this.settings,
			profiles: nextProfiles,
			activeProfileId: profile.id,
		});
		await this.saveSettings();
	}

	hasBatchUndo(): boolean {
		return this.lastBatchUndo !== null && this.lastBatchUndo.files.size > 0;
	}

	/** Collects all Markdown notes in the vault into pure-TS RollupNoteInput records. */
	async collectVaultNotes(): Promise<RollupNoteInput[]> {
		const files = this.app.vault.getMarkdownFiles();
		const notes: RollupNoteInput[] = [];
		for (const file of files) {
			const content = await this.app.vault.cachedRead(file);
			const cache = this.app.metadataCache.getFileCache(file);
			const frontmatter: Record<string, unknown> = cache?.frontmatter
				? { ...(cache.frontmatter as Record<string, unknown>) }
				: {};
			delete frontmatter.position;
			const tags: string[] = [];
			if (cache?.tags) {
				for (const t of cache.tags) {
					if (t.tag) tags.push(t.tag.replace(/^#/, ''));
				}
			}
			notes.push({
				path: file.path,
				basename: file.basename,
				folder: file.parent?.path && file.parent.path !== '/' ? file.parent.path : '',
				frontmatter,
				content,
				tags,
			});
		}
		return notes;
	}

	/** Atomically writes rollup properties to a single file using vault.process. */
	async writeRollupToFile(
		file: TFile,
		updates: Record<string, number | string | null>,
	): Promise<boolean> {
		let changed = false;
		await this.app.vault.process(file, (data) => {
			const res = upsertYamlProperties(data, updates);
			changed = res.changed;
			return res.changed ? res.content : data;
		});
		return changed;
	}

	/** Computes and writes the default free rollup for the active file. */
	async writeDefaultRollupForFile(file: TFile): Promise<boolean> {
		const allNotes = await this.collectVaultNotes();
		const parent = allNotes.find((n) => n.path === file.path);
		if (!parent) return false;
		const profile: RollupProfile = {
			id: 'default-single',
			name: 'Default',
			linkMode: this.settings.defaultLinkMode,
			parentProperty: this.settings.parentProperty,
			recursive: this.settings.recursive,
			fields: [
				{
					id: 'primary',
					targetProperty: this.settings.defaultTargetProperty,
					sourceProperty: this.settings.defaultSourceProperty,
					aggregation: this.settings.defaultAggregation,
					precision: this.settings.defaultAggregation === 'PERCENT_DONE' ? 1 : 2,
				},
			],
		};
		const result = computeRollup(parent, allNotes, profile);
		const field = result.fields[0];
		if (!field || field.value === null) {
			new Notice(`No ${this.settings.defaultAggregation} rollup value found for ${file.basename}.`);
			return false;
		}
		const changed = await this.writeRollupToFile(file, {
			[field.targetProperty]: field.value,
		});
		if (changed) {
			new Notice(`Wrote ${field.targetProperty}: ${field.value} to ${file.basename}.`);
		} else {
			new Notice(`${field.targetProperty} is already ${field.value} in ${file.basename}.`);
		}
		return changed;
	}

	/** Applies a Pro batch sync plan atomically and records a safe key-scoped undo snapshot. */
	async applyBatchSyncPlan(plan: readonly BatchSyncPlanItem[]): Promise<number> {
		if (!isPro()) {
			proNotice(BATCH_SYNC_PRO_LEAD);
			return 0;
		}
		const snapshotFiles = new Map<string, BatchUndoEntry>();
		let updated = 0;

		try {
			for (const item of plan) {
				if (!item.upsert.changed) continue;
				const abstractFile = this.app.vault.getAbstractFileByPath(item.parentPath);
				if (!(abstractFile instanceof TFile)) continue;

				const updates: Record<string, number | null> = {};
				for (const f of item.result.fields) {
					updates[f.targetProperty] = f.value;
				}

				let fileEntry: BatchUndoEntry | null = null;
				await this.app.vault.process(abstractFile, (current) => {
					const res = upsertYamlProperties(current, updates);
					if (res.changed) {
						fileEntry = {
							beforeContent: current,
							afterContent: res.content,
							beforeValues: res.beforeValues,
						};
						return res.content;
					}
					fileEntry = null;
					return current;
				});

				if (fileEntry) {
					snapshotFiles.set(abstractFile.path, fileEntry);
					updated += 1;
				}
			}
		} finally {
			if (snapshotFiles.size > 0) {
				this.lastBatchUndo = {
					createdAt: Date.now(),
					files: snapshotFiles,
				};
			}
		}
		return updated;
	}

	/**
	 * Safely reverts every note modified by the most recent Pro batch rollup sync.
	 * If a note was edited after the batch sync, only the touched YAML rollup keys are reverted,
	 * preserving all subsequent body and unrelated YAML edits.
	 */
	async undoLastBatchSync(): Promise<number> {
		if (!isPro()) {
			proNotice(BATCH_UNDO_PRO_LEAD);
			return 0;
		}
		if (!this.lastBatchUndo || this.lastBatchUndo.files.size === 0) {
			new Notice('No batch rollup sync to undo.');
			return 0;
		}

		const snapshot = this.lastBatchUndo;
		this.lastBatchUndo = null;
		let restored = 0;

		for (const [path, entry] of snapshot.files.entries()) {
			const abstractFile = this.app.vault.getAbstractFileByPath(path);
			if (!(abstractFile instanceof TFile)) continue;
			let fileRestored = false;
			await this.app.vault.process(abstractFile, (current) => {
				if (current === entry.afterContent) {
					fileRestored = true;
					return entry.beforeContent;
				}
				const reverted = revertYamlProperties(current, entry.beforeValues);
				fileRestored = reverted.changed;
				return reverted.changed ? reverted.content : current;
			});
			if (fileRestored) restored += 1;
		}

		if (restored > 0) {
			new Notice(`Restored ${restored} ${restored === 1 ? 'note' : 'notes'} from batch undo snapshot.`);
		} else {
			new Notice('No rollup changes needed to be reverted.');
		}
		return restored;
	}

	/** Saves exported summary text to a new collision-safe file in the vault. */
	private async saveExportToVault(text: string, format: 'markdown' | 'csv'): Promise<string> {
		const ext = format === 'markdown' ? 'md' : 'csv';
		const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
		let candidate = `Rollup Summary ${stamp}.${ext}`;
		let counter = 1;
		while (this.app.vault.getAbstractFileByPath(candidate)) {
			candidate = `Rollup Summary ${stamp}-${counter}.${ext}`;
			counter += 1;
		}
		const content = format === 'markdown' ? `# Rollup summary\n\n${text}\n` : `${text}\n`;
		await this.app.vault.create(candidate, content);
		return candidate;
	}

	/** Exports rollup results as Markdown table or RFC-4180 CSV to clipboard or a new vault note (Pro). */
	async exportRollupSummary(
		results: readonly RollupResult[],
		format: 'markdown' | 'csv',
		mode: 'clipboard' | 'note' = 'clipboard',
	): Promise<string | null> {
		if (!isPro()) {
			proNotice(EXPORT_TABLE_PRO_LEAD);
			return null;
		}
		if (results.length === 0) {
			new Notice('No rollup rows to export.');
			return null;
		}
		const text =
			format === 'markdown'
				? formatRollupMarkdownTable(results)
				: formatRollupCsv(results);

		if (mode === 'note') {
			const savedPath = await this.saveExportToVault(text, format);
			new Notice(`Saved rollup ${format === 'markdown' ? 'Markdown note' : 'CSV file'} to ${savedPath}.`);
			return savedPath;
		}

		try {
			await navigator.clipboard.writeText(text);
			new Notice(`Copied rollup ${format === 'markdown' ? 'Markdown table' : 'CSV'} to clipboard.`);
			return text;
		} catch {
			const savedPath = await this.saveExportToVault(text, format);
			new Notice(`Clipboard unavailable; saved rollup summary to ${savedPath}.`);
			return savedPath;
		}
	}

	private async exportActiveNoteSummary(
		format: 'markdown' | 'csv',
		mode: 'clipboard' | 'note',
	): Promise<void> {
		if (!isPro()) {
			proNotice(EXPORT_TABLE_PRO_LEAD);
			return;
		}
		const file = this.app.workspace.getActiveFile();
		if (!file || file.extension !== 'md') {
			new Notice('Open a Markdown project note first.');
			return;
		}
		const allNotes = await this.collectVaultNotes();
		const parent = allNotes.find((n) => n.path === file.path);
		if (!parent) return;
		const profile =
			this.settings.profiles.find((p) => p.id === this.settings.activeProfileId) ??
			this.settings.profiles[0]!;
		const result = computeRollup(parent, allNotes, profile);
		await this.exportRollupSummary([result], format, mode);
	}
}

export const NOTEMODS_TIER2_META = { cutoff: '2026-12-04T00:00:00Z', oneTimeTier: 690565, monthlyTier: 690564, oneTimeUsd: 29, monthlyUsd: 9 };
