import { Modal, Notice, type App, type TFile } from 'obsidian';
import {
	ALL_AGGREGATIONS,
	ALL_LINK_MODES,
	computeRollup,
	type LinkMode,
	type RollupAggregation,
	type RollupNoteInput,
	type RollupProfile,
	type RollupResult,
} from './rollup-engine';
import { isPro, proLabel } from './pro';
import type BasesRollupFormulasPlugin from './main';

export class RollupInspectorModal extends Modal {
	private plugin: BasesRollupFormulasPlugin;
	private targetFile: TFile;
	private allNotes: RollupNoteInput[] = [];
	private linkMode: LinkMode;
	private parentProperty: string;
	private sourceProperty: string;
	private targetProperty: string;
	private aggregation: RollupAggregation;
	private recursive: boolean;
	private cardsEl: HTMLElement | null = null;
	private childrenEl: HTMLElement | null = null;
	private statusEl: HTMLElement | null = null;
	private aggSelectEl: HTMLSelectElement | null = null;
	private latestResult: RollupResult | null = null;
	private isClosed = false;

	constructor(app: App, plugin: BasesRollupFormulasPlugin, targetFile: TFile) {
		super(app);
		this.plugin = plugin;
		this.targetFile = targetFile;
		this.linkMode = plugin.settings.defaultLinkMode;
		this.parentProperty = plugin.settings.parentProperty;
		this.sourceProperty = plugin.settings.defaultSourceProperty;
		this.targetProperty = plugin.settings.defaultTargetProperty;
		this.aggregation = plugin.settings.defaultAggregation;
		this.recursive = plugin.settings.recursive;
	}

	onOpen(): void {
		this.isClosed = false;
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass('brf-inspector-modal');

		const header = contentEl.createDiv({ cls: 'brf-header' });
		header.createEl('h2', { text: `Rollup inspector: ${this.targetFile.basename}` });
		header.createEl('p', {
			cls: 'brf-subtitle',
			text: `Path: ${this.targetFile.path}`,
		});

		const controls = contentEl.createDiv({ cls: 'brf-controls-grid' });

		// Link mode select
		const modeWrap = controls.createDiv({ cls: 'brf-control-group' });
		const modeId = 'brf-inspector-link-mode';
		modeWrap.createEl('label', { text: 'Link mode', cls: 'brf-label', attr: { for: modeId } });
		const modeSelect = modeWrap.createEl('select', { cls: 'dropdown brf-select', attr: { id: modeId } });
		const modeLabels: Record<LinkMode, string> = {
			parent: 'Parent YAML property',
			folder: 'Folder membership',
			both: 'Both',
		};
		for (const m of ALL_LINK_MODES) {
			const opt = modeSelect.createEl('option', { value: m, text: modeLabels[m] });
			if (m === this.linkMode) opt.selected = true;
		}
		modeSelect.addEventListener('change', () => {
			this.linkMode = modeSelect.value as LinkMode;
			this.recomputeAndRender();
		});

		// Source property input
		const srcWrap = controls.createDiv({ cls: 'brf-control-group' });
		const srcId = 'brf-inspector-source-prop';
		srcWrap.createEl('label', { text: 'Source property', cls: 'brf-label', attr: { for: srcId } });
		const srcInput = srcWrap.createEl('input', {
			type: 'text',
			cls: 'brf-input',
			value: this.sourceProperty,
			placeholder: 'hours',
			attr: { id: srcId },
		});
		srcInput.addEventListener('input', () => {
			this.sourceProperty = srcInput.value.trim();
			this.recomputeAndRender();
		});

		// Target YAML property input
		const tgtWrap = controls.createDiv({ cls: 'brf-control-group' });
		const tgtId = 'brf-inspector-target-prop';
		tgtWrap.createEl('label', { text: 'Target YAML property', cls: 'brf-label', attr: { for: tgtId } });
		const tgtInput = tgtWrap.createEl('input', {
			type: 'text',
			cls: 'brf-input',
			value: this.targetProperty,
			placeholder: 'total_hours',
			attr: { id: tgtId },
		});
		tgtInput.addEventListener('input', () => {
			this.targetProperty = tgtInput.value.trim();
		});

		// Aggregation select
		const aggWrap = controls.createDiv({ cls: 'brf-control-group' });
		const aggId = 'brf-inspector-agg';
		aggWrap.createEl('label', { text: 'Write aggregation', cls: 'brf-label', attr: { for: aggId } });
		const aggSelect = aggWrap.createEl('select', { cls: 'dropdown brf-select', attr: { id: aggId } });
		this.aggSelectEl = aggSelect;
		for (const agg of ALL_AGGREGATIONS) {
			const opt = aggSelect.createEl('option', { value: agg, text: agg });
			if (agg === this.aggregation) opt.selected = true;
		}
		aggSelect.addEventListener('change', () => {
			this.aggregation = aggSelect.value as RollupAggregation;
			this.recomputeAndRender();
		});

		// Recursive checkbox
		const recWrap = controls.createDiv({ cls: 'brf-control-group brf-control-inline' });
		const recId = 'brf-inspector-recursive';
		const recInput = recWrap.createEl('input', { type: 'checkbox', attr: { id: recId } });
		recInput.checked = this.recursive;
		recWrap.createEl('label', { text: 'Include nested children', cls: 'brf-label', attr: { for: recId } });
		recInput.addEventListener('change', () => {
			this.recursive = recInput.checked;
			this.recomputeAndRender();
		});

		this.statusEl = contentEl.createDiv({
			cls: 'brf-status-banner',
			attr: { role: 'status', 'aria-live': 'polite' },
		});
		this.cardsEl = contentEl.createDiv({
			cls: 'brf-cards-grid',
			attr: { role: 'group', 'aria-label': 'Rollup aggregation previews' },
		});

		// Action bar
		const actions = contentEl.createDiv({ cls: 'brf-actions' });
		const writeBtn = actions.createEl('button', {
			type: 'button',
			cls: 'mod-cta brf-write-btn',
			text: 'Write rollup to active note YAML',
		});
		writeBtn.addEventListener('click', () => {
			void this.writeActiveRollup();
		});

		const proActive = isPro();
		const exportMdBtn = actions.createEl('button', {
			type: 'button',
			text: proActive ? 'Copy Markdown' : proLabel('Copy Markdown'),
		});
		exportMdBtn.addEventListener('click', () => {
			if (!this.latestResult) return;
			void this.plugin.exportRollupSummary([this.latestResult], 'markdown', 'clipboard');
		});

		const saveMdBtn = actions.createEl('button', {
			type: 'button',
			text: proActive ? 'Save Markdown note' : proLabel('Save Markdown note'),
		});
		saveMdBtn.addEventListener('click', () => {
			if (!this.latestResult) return;
			void this.plugin.exportRollupSummary([this.latestResult], 'markdown', 'note');
		});

		const exportCsvBtn = actions.createEl('button', {
			type: 'button',
			text: proActive ? 'Export CSV' : proLabel('Export CSV'),
		});
		exportCsvBtn.addEventListener('click', () => {
			if (!this.latestResult) return;
			void this.plugin.exportRollupSummary([this.latestResult], 'csv', 'clipboard');
		});

		const batchBtn = actions.createEl('button', {
			type: 'button',
			text: proActive ? 'Vault batch sync' : proLabel('Vault batch sync'),
		});
		batchBtn.addEventListener('click', () => {
			if (this.plugin.openBatchSyncModal()) {
				this.close();
			}
		});

		contentEl.createEl('h3', { text: 'Linked child notes', cls: 'brf-section-heading' });
		this.childrenEl = contentEl.createDiv({ cls: 'brf-children-list' });

		void this.loadVaultNotes();
	}

	private async loadVaultNotes(): Promise<void> {
		if (this.statusEl) {
			this.statusEl.setText('Scanning linked child notes...');
		}
		try {
			const notes = await this.plugin.collectVaultNotes();
			if (this.isClosed) return;
			this.allNotes = notes;
			this.recomputeAndRender();
		} catch {
			if (this.isClosed) return;
			this.statusEl?.setText('Could not scan vault notes right now.');
		}
	}

	private buildPreviewProfile(): RollupProfile {
		return {
			id: 'inspector-preview',
			name: 'Inspector preview',
			linkMode: this.linkMode,
			parentProperty: this.parentProperty,
			recursive: this.recursive,
			fields: ALL_AGGREGATIONS.map((agg) => ({
				id: `agg-${agg}`,
				targetProperty: agg,
				sourceProperty: this.sourceProperty,
				aggregation: agg,
				precision: agg === 'PERCENT_DONE' ? 1 : 2,
			})),
		};
	}

	private recomputeAndRender(): void {
		const parent = this.allNotes.find((n) => n.path === this.targetFile.path);
		if (!parent) {
			this.statusEl?.setText('Active note could not be read.');
			return;
		}
		const result = computeRollup(parent, this.allNotes, this.buildPreviewProfile());
		this.latestResult = result;

		if (this.statusEl) {
			this.statusEl.empty();
			const summary = `${result.children.length} linked child ${result.children.length === 1 ? 'note' : 'notes'} found via ${this.linkMode} mode.`;
			this.statusEl.createSpan({ text: summary });
			if (result.cyclesDetected.length > 0) {
				this.statusEl.createSpan({
					cls: 'brf-cycle-badge',
					text: `Cycle skipped: ${result.cyclesDetected.join(', ')}`,
				});
			}
		}

		if (this.cardsEl) {
			this.cardsEl.empty();
			for (const field of result.fields) {
				const isSelected = field.aggregation === this.aggregation;
				const card = this.cardsEl.createEl('button', {
					type: 'button',
					cls: isSelected ? 'brf-card brf-card-active' : 'brf-card',
					attr: { 'aria-pressed': isSelected ? 'true' : 'false' },
				});
				card.dataset.aggregation = field.aggregation;
				card.createDiv({ cls: 'brf-card-label', text: field.aggregation });
				card.createDiv({ cls: 'brf-card-value', text: field.formatted });
				const subText =
					field.aggregation === 'PERCENT_DONE'
						? `${field.completedTasks}/${field.totalTasks} tasks`
						: `${field.matchedCount}/${field.childCount} matched`;
				card.createDiv({ cls: 'brf-card-meta', text: subText });
				card.addEventListener('click', () => {
					this.aggregation = field.aggregation;
					if (this.aggSelectEl) this.aggSelectEl.value = field.aggregation;
					this.recomputeAndRender();
				});
			}
		}

		if (this.childrenEl) {
			this.childrenEl.empty();
			if (result.children.length === 0) {
				this.childrenEl.createEl('p', {
					cls: 'brf-empty',
					text: `No child notes found. Add ${this.parentProperty}: "[[${this.targetFile.basename}]]" to a child note or switch link mode.`,
				});
				return;
			}
			for (const child of result.children) {
				const row = this.childrenEl.createDiv({ cls: 'brf-child-row' });
				const link = row.createEl('a', {
					cls: 'brf-child-link',
					text: child.basename,
					href: '#',
					attr: { 'aria-label': `Open child note ${child.basename}` },
				});
				const openChild = (evt: Event): void => {
					evt.preventDefault();
					void this.app.workspace.openLinkText(child.path, this.targetFile.path, false);
					this.close();
				};
				link.addEventListener('click', openChild);
				link.addEventListener('keydown', (evt: KeyboardEvent) => {
					if (evt.key === 'Enter' || evt.key === ' ') {
						openChild(evt);
					}
				});
				const meta = row.createDiv({ cls: 'brf-child-meta' });
				if (this.sourceProperty) {
					meta.createSpan({
						cls: 'brf-pill',
						text: `${this.sourceProperty}: ${child.numericValue !== null ? child.numericValue : child.hasValue ? String(child.rawValue) : '—'}`,
					});
				}
				meta.createSpan({
					cls: 'brf-pill',
					text: `Tasks: ${child.checkboxes.completed}/${child.checkboxes.total}`,
				});
			}
		}
	}

	private async writeActiveRollup(): Promise<void> {
		if (!this.latestResult) return;
		const field = this.latestResult.fields.find((f) => f.aggregation === this.aggregation);
		if (!field || field.value === null) {
			new Notice(`No ${this.aggregation} value available to write.`);
			return;
		}
		const targetKey = this.targetProperty.trim() || `${this.aggregation.toLowerCase()}_${this.sourceProperty || 'notes'}`;
		try {
			const changed = await this.plugin.writeRollupToFile(this.targetFile, {
				[targetKey]: field.value,
			});
			if (changed) {
				new Notice(`Wrote ${targetKey}: ${field.value} to ${this.targetFile.basename}.`);
				await this.loadVaultNotes();
			} else {
				new Notice(`${targetKey} is already ${field.value} in ${this.targetFile.basename}.`);
			}
		} catch {
			new Notice(`Could not update ${this.targetFile.basename}. Check that the note still exists.`);
		}
	}

	onClose(): void {
		this.isClosed = true;
		this.cardsEl = null;
		this.childrenEl = null;
		this.statusEl = null;
		this.aggSelectEl = null;
		this.contentEl.removeClass('brf-inspector-modal');
		this.contentEl.empty();
	}
}
