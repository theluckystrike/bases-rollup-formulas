import { Modal, Notice, type App, type TFile } from 'obsidian';
import {
	buildBatchSyncPlan,
	parseBaseFilter,
	type BatchSyncPlanItem,
	type RollupNoteInput,
	type RollupProfile,
} from './rollup-engine';
import type BasesRollupFormulasPlugin from './main';

export class BatchSyncModal extends Modal {
	private plugin: BasesRollupFormulasPlugin;
	private allNotes: RollupNoteInput[] = [];
	private baseFiles: TFile[] = [];
	private selectedProfileId: string;
	private selectedBasePath = '';
	private filterTag: string;
	private filterFolder: string;
	private plan: BatchSyncPlanItem[] = [];
	private refreshSeq = 0;
	private isBusy = false;
	private previewEl: HTMLElement | null = null;
	private summaryEl: HTMLElement | null = null;
	private applyBtn: HTMLButtonElement | null = null;
	private undoBtn: HTMLButtonElement | null = null;
	private tagInputEl: HTMLInputElement | null = null;
	private folderInputEl: HTMLInputElement | null = null;
	private profSelectEl: HTMLSelectElement | null = null;

	constructor(app: App, plugin: BasesRollupFormulasPlugin, initialProfileId?: string) {
		super(app);
		this.plugin = plugin;
		this.selectedProfileId = initialProfileId ?? plugin.settings.activeProfileId;
		this.filterTag = plugin.settings.batchFilterTag;
		this.filterFolder = plugin.settings.batchFilterFolder;
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass('brf-batch-modal');

		contentEl.createEl('h2', { text: 'Vault-wide batch rollup sync (Pro)' });
		contentEl.createEl('p', {
			cls: 'brf-subtitle',
			text: 'Preview exact YAML diffs across all matching parent notes before applying. One-click undo restores touched rollup keys safely.',
		});

		this.baseFiles = this.app.vault
			.getFiles()
			.filter((f) => f.extension === 'base')
			.sort((a, b) => a.path.localeCompare(b.path));

		const controls = contentEl.createDiv({ cls: 'brf-controls-grid' });

		// Profile select
		const profWrap = controls.createDiv({ cls: 'brf-control-group' });
		const profId = 'brf-batch-profile';
		profWrap.createEl('label', { text: 'Rollup profile', cls: 'brf-label', attr: { for: profId } });
		const profSelect = profWrap.createEl('select', { cls: 'dropdown brf-select', attr: { id: profId } });
		this.profSelectEl = profSelect;
		this.populateProfileOptions();
		profSelect.addEventListener('change', () => {
			this.selectedProfileId = profSelect.value;
			void this.refreshDryRun();
		});

		// .base filter select
		const baseWrap = controls.createDiv({ cls: 'brf-control-group' });
		const baseId = 'brf-batch-base';
		baseWrap.createEl('label', { text: '.base file filter', cls: 'brf-label', attr: { for: baseId } });
		const baseSelect = baseWrap.createEl('select', { cls: 'dropdown brf-select', attr: { id: baseId } });
		baseSelect.createEl('option', { value: '', text: 'None (use tag / folder)' });
		for (const bf of this.baseFiles) {
			baseSelect.createEl('option', { value: bf.path, text: bf.path });
		}
		baseSelect.addEventListener('change', () => {
			this.selectedBasePath = baseSelect.value;
			void this.applyBaseSelection();
		});

		// Tag filter input
		const tagWrap = controls.createDiv({ cls: 'brf-control-group' });
		const tagId = 'brf-batch-tag';
		tagWrap.createEl('label', { text: 'Tag filter', cls: 'brf-label', attr: { for: tagId } });
		const tagInput = tagWrap.createEl('input', {
			type: 'text',
			cls: 'brf-input',
			value: this.filterTag,
			placeholder: 'project',
			attr: { id: tagId },
		});
		this.tagInputEl = tagInput;
		tagInput.addEventListener('input', () => {
			this.selectedBasePath = '';
			baseSelect.value = '';
			this.filterTag = tagInput.value.trim().replace(/^#/, '');
			void this.refreshDryRun();
		});

		// Folder filter input
		const folderWrap = controls.createDiv({ cls: 'brf-control-group' });
		const folderId = 'brf-batch-folder';
		folderWrap.createEl('label', { text: 'Folder prefix', cls: 'brf-label', attr: { for: folderId } });
		const folderInput = folderWrap.createEl('input', {
			type: 'text',
			cls: 'brf-input',
			value: this.filterFolder,
			placeholder: 'Projects',
			attr: { id: folderId },
		});
		this.folderInputEl = folderInput;
		folderInput.addEventListener('input', () => {
			this.selectedBasePath = '';
			baseSelect.value = '';
			this.filterFolder = folderInput.value.trim();
			void this.refreshDryRun();
		});

		this.summaryEl = contentEl.createDiv({ cls: 'brf-status-banner' });

		const actions = contentEl.createDiv({ cls: 'brf-actions' });
		this.applyBtn = actions.createEl('button', {
			type: 'button',
			cls: 'mod-cta',
			text: 'Apply batch sync',
		});
		this.applyBtn.disabled = true;
		this.applyBtn.addEventListener('click', () => {
			void this.applyPlan();
		});

		this.undoBtn = actions.createEl('button', {
			type: 'button',
			text: 'Undo last batch sync',
		});
		this.undoBtn.disabled = !this.plugin.hasBatchUndo();
		this.undoBtn.addEventListener('click', () => {
			void this.runUndo();
		});

		const editProfileBtn = actions.createEl('button', {
			type: 'button',
			text: 'Edit profile',
		});
		editProfileBtn.addEventListener('click', () => {
			this.plugin.openProfileEditorModal(this.getSelectedProfile(), () => {
				this.populateProfileOptions();
				void this.refreshDryRun();
			});
		});

		const copyMdBtn = actions.createEl('button', {
			type: 'button',
			text: 'Copy Markdown',
		});
		copyMdBtn.addEventListener('click', () => {
			void this.plugin.exportRollupSummary(
				this.plan.map((item) => item.result),
				'markdown',
				'clipboard',
			);
		});

		const saveMdBtn = actions.createEl('button', {
			type: 'button',
			text: 'Save Markdown note',
		});
		saveMdBtn.addEventListener('click', () => {
			void this.plugin.exportRollupSummary(
				this.plan.map((item) => item.result),
				'markdown',
				'note',
			);
		});

		const exportCsvBtn = actions.createEl('button', {
			type: 'button',
			text: 'Save CSV file',
		});
		exportCsvBtn.addEventListener('click', () => {
			void this.plugin.exportRollupSummary(
				this.plan.map((item) => item.result),
				'csv',
				'note',
			);
		});

		contentEl.createEl('h3', { text: 'Dry-run diff preview', cls: 'brf-section-heading' });
		this.previewEl = contentEl.createDiv({ cls: 'brf-diff-list' });

		void this.loadAndPreview();
	}

	private populateProfileOptions(): void {
		if (!this.profSelectEl) return;
		this.profSelectEl.empty();
		for (const prof of this.plugin.settings.profiles) {
			const opt = this.profSelectEl.createEl('option', { value: prof.id, text: prof.name });
			if (prof.id === this.selectedProfileId) opt.selected = true;
		}
	}

	private async applyBaseSelection(): Promise<void> {
		if (this.selectedBasePath) {
			const bf = this.baseFiles.find((f) => f.path === this.selectedBasePath);
			if (bf) {
				const content = await this.app.vault.cachedRead(bf);
				const parsed = parseBaseFilter(content);
				if (!parsed.matchedAnyRule) {
					new Notice(
						`No supported folder, tag, or property filters found in ${bf.basename}.base. Set a tag or folder filter manually.`,
					);
				} else {
					this.filterTag = parsed.tag ?? '';
					this.filterFolder = parsed.folder ?? '';
					if (this.tagInputEl) this.tagInputEl.value = this.filterTag;
					if (this.folderInputEl) this.folderInputEl.value = this.filterFolder;
				}
			}
		}
		await this.refreshDryRun();
	}

	private getSelectedProfile(): RollupProfile {
		return (
			this.plugin.settings.profiles.find((p) => p.id === this.selectedProfileId) ??
			this.plugin.settings.profiles[0]!
		);
	}

	private async loadAndPreview(): Promise<void> {
		this.summaryEl?.setText('Scanning vault notes...');
		this.allNotes = await this.plugin.collectVaultNotes();
		await this.refreshDryRun();
	}

	private async refreshDryRun(): Promise<void> {
		const seq = ++this.refreshSeq;
		let baseContent: string | undefined;
		if (this.selectedBasePath) {
			const bf = this.baseFiles.find((f) => f.path === this.selectedBasePath);
			if (bf) {
				baseContent = await this.app.vault.cachedRead(bf);
			}
		}
		if (seq !== this.refreshSeq) return;

		const profile = this.getSelectedProfile();
		this.plan = buildBatchSyncPlan(this.allNotes, profile, {
			tag: this.filterTag,
			folder: this.filterFolder,
			baseContent,
		});

		const changedCount = this.plan.filter((item) => item.upsert.changed).length;
		if (this.summaryEl) {
			this.summaryEl.setText(
				`${this.plan.length} parent ${this.plan.length === 1 ? 'note' : 'notes'} matched; ${changedCount} ${changedCount === 1 ? 'note has' : 'notes have'} YAML updates.`,
			);
		}
		if (this.applyBtn) {
			this.applyBtn.disabled = this.isBusy || changedCount === 0;
		}
		if (this.undoBtn) {
			this.undoBtn.disabled = this.isBusy || !this.plugin.hasBatchUndo();
		}

		if (!this.previewEl) return;
		this.previewEl.empty();
		if (this.plan.length === 0) {
			const hasAnyFilter = Boolean(this.selectedBasePath || this.filterTag || this.filterFolder);
			this.previewEl.createEl('p', {
				cls: 'brf-empty',
				text: hasAnyFilter
					? 'No parent notes match the current filter.'
					: 'Enter a tag, folder prefix, or .base file filter to preview matching parent notes.',
			});
			return;
		}

		for (const item of this.plan) {
			const row = this.previewEl.createDiv({
				cls: item.upsert.changed ? 'brf-diff-item brf-diff-changed' : 'brf-diff-item',
			});
			const titleLine = row.createDiv({ cls: 'brf-diff-title' });
			titleLine.createSpan({ text: item.parentPath });
			titleLine.createSpan({
				cls: 'brf-pill',
				text: `${item.childCount} children`,
			});
			if (!item.upsert.changed) {
				row.createDiv({ cls: 'brf-diff-unchanged', text: 'Up to date (no changes)' });
				continue;
			}
			const keys = Object.keys(item.upsert.afterValues);
			for (const k of keys) {
				const before = item.upsert.beforeValues[k] ?? '(new)';
				const after = item.upsert.afterValues[k] ?? '';
				if (before === after) continue;
				row.createDiv({
					cls: 'brf-diff-line',
					text: `${k}: ${before} -> ${after}`,
				});
			}
		}
	}

	private async applyPlan(): Promise<void> {
		if (this.isBusy) return;
		this.isBusy = true;
		if (this.applyBtn) this.applyBtn.disabled = true;
		if (this.undoBtn) this.undoBtn.disabled = true;
		try {
			const updated = await this.plugin.applyBatchSyncPlan(this.plan);
			new Notice(`Batch rollup sync updated ${updated} ${updated === 1 ? 'note' : 'notes'}.`);
		} catch {
			new Notice('Batch rollup sync failed while updating one or more notes.');
		} finally {
			this.isBusy = false;
			await this.loadAndPreview();
		}
	}

	private async runUndo(): Promise<void> {
		if (this.isBusy) return;
		this.isBusy = true;
		if (this.applyBtn) this.applyBtn.disabled = true;
		if (this.undoBtn) this.undoBtn.disabled = true;
		try {
			await this.plugin.undoLastBatchSync();
		} catch {
			new Notice('Batch undo failed while restoring one or more notes.');
		} finally {
			this.isBusy = false;
			await this.loadAndPreview();
		}
	}

	onClose(): void {
		this.contentEl.empty();
	}
}
