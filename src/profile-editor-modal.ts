import { Modal, Notice, type App } from 'obsidian';
import {
	ALL_AGGREGATIONS,
	ALL_LINK_MODES,
	type LinkMode,
	type RollupAggregation,
	type RollupProfile,
	type RollupProfileField,
} from './rollup-engine';

export class RollupProfileEditorModal extends Modal {
	private draft: RollupProfile;
	private onSave: (profile: RollupProfile) => void | Promise<void>;
	private fieldsEl: HTMLElement | null = null;

	constructor(
		app: App,
		profile: RollupProfile,
		onSave: (profile: RollupProfile) => void | Promise<void>,
	) {
		super(app);
		this.draft = {
			...profile,
			fields: profile.fields.map((f) => ({ ...f })),
		};
		this.onSave = onSave;
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass('brf-profile-modal');

		contentEl.createEl('h2', { text: 'Edit multi-field rollup profile (Pro)' });

		const topGrid = contentEl.createDiv({ cls: 'brf-controls-grid' });

		// Profile name
		const nameWrap = topGrid.createDiv({ cls: 'brf-control-group' });
		const nameId = 'brf-prof-name';
		nameWrap.createEl('label', { text: 'Profile name', cls: 'brf-label', attr: { for: nameId } });
		const nameInput = nameWrap.createEl('input', {
			type: 'text',
			cls: 'brf-input',
			value: this.draft.name,
			attr: { id: nameId },
		});
		nameInput.addEventListener('input', () => {
			this.draft.name = nameInput.value;
		});

		// Link mode
		const modeWrap = topGrid.createDiv({ cls: 'brf-control-group' });
		const modeId = 'brf-prof-mode';
		modeWrap.createEl('label', { text: 'Link mode', cls: 'brf-label', attr: { for: modeId } });
		const modeSelect = modeWrap.createEl('select', { cls: 'dropdown brf-select', attr: { id: modeId } });
		for (const m of ALL_LINK_MODES) {
			const opt = modeSelect.createEl('option', { value: m, text: m });
			if (m === this.draft.linkMode) opt.selected = true;
		}
		modeSelect.addEventListener('change', () => {
			this.draft.linkMode = modeSelect.value as LinkMode;
		});

		// Parent property
		const parentWrap = topGrid.createDiv({ cls: 'brf-control-group' });
		const parentId = 'brf-prof-parent';
		parentWrap.createEl('label', { text: 'Parent YAML property', cls: 'brf-label', attr: { for: parentId } });
		const parentInput = parentWrap.createEl('input', {
			type: 'text',
			cls: 'brf-input',
			value: this.draft.parentProperty,
			attr: { id: parentId },
		});
		parentInput.addEventListener('input', () => {
			this.draft.parentProperty = parentInput.value.trim() || 'parent';
		});

		// Recursive
		const recWrap = topGrid.createDiv({ cls: 'brf-control-group brf-control-inline' });
		const recId = 'brf-prof-rec';
		const recInput = recWrap.createEl('input', { type: 'checkbox', attr: { id: recId } });
		recInput.checked = this.draft.recursive;
		recWrap.createEl('label', { text: 'Include nested children', cls: 'brf-label', attr: { for: recId } });
		recInput.addEventListener('change', () => {
			this.draft.recursive = recInput.checked;
		});

		contentEl.createEl('h3', { text: 'Rollup fields', cls: 'brf-section-heading' });
		this.fieldsEl = contentEl.createDiv({ cls: 'brf-profile-fields' });
		this.renderFields();

		const actions = contentEl.createDiv({ cls: 'brf-actions' });
		const addFieldBtn = actions.createEl('button', { type: 'button', text: 'Add field' });
		addFieldBtn.addEventListener('click', () => {
			this.draft.fields.push({
				id: `field-${Date.now().toString(36)}-${this.draft.fields.length}`,
				targetProperty: `rollup_${this.draft.fields.length + 1}`,
				sourceProperty: 'hours',
				aggregation: 'SUM',
				precision: 2,
			});
			this.renderFields();
		});

		const saveBtn = actions.createEl('button', {
			type: 'button',
			cls: 'mod-cta',
			text: 'Save profile',
		});
		saveBtn.addEventListener('click', () => {
			const cleanName = this.draft.name.trim();
			if (!cleanName) {
				new Notice('Profile name cannot be empty.');
				return;
			}
			const validFields: RollupProfileField[] = this.draft.fields
				.map((f, idx) => ({
					...f,
					targetProperty: f.targetProperty.trim() || `${f.aggregation.toLowerCase()}_${idx + 1}`,
					sourceProperty: f.sourceProperty.trim(),
				}))
				.filter((f) => f.targetProperty.length > 0);
			if (validFields.length === 0) {
				new Notice('Add at least one rollup field before saving.');
				return;
			}
			void this.onSave({
				...this.draft,
				name: cleanName,
				parentProperty: this.draft.parentProperty.trim() || 'parent',
				fields: validFields,
			});
			this.close();
		});

		const cancelBtn = actions.createEl('button', { type: 'button', text: 'Cancel' });
		cancelBtn.addEventListener('click', () => this.close());
	}

	private renderFields(): void {
		if (!this.fieldsEl) return;
		this.fieldsEl.empty();

		this.draft.fields.forEach((field, index) => {
			const row = this.fieldsEl!.createDiv({ cls: 'brf-profile-field-row' });

			const tgt = row.createEl('input', {
				type: 'text',
				cls: 'brf-input',
				value: field.targetProperty,
				placeholder: 'Target YAML key',
				attr: { 'aria-label': 'Target YAML key' },
			});
			tgt.addEventListener('input', () => {
				field.targetProperty = tgt.value;
			});

			const agg = row.createEl('select', {
				cls: 'dropdown brf-select',
				attr: { 'aria-label': 'Aggregation' },
			});
			for (const a of ALL_AGGREGATIONS) {
				const opt = agg.createEl('option', { value: a, text: a });
				if (a === field.aggregation) opt.selected = true;
			}
			agg.addEventListener('change', () => {
				field.aggregation = agg.value as RollupAggregation;
			});

			const src = row.createEl('input', {
				type: 'text',
				cls: 'brf-input',
				value: field.sourceProperty,
				placeholder: 'Source property (blank for tasks)',
				attr: { 'aria-label': 'Source property' },
			});
			src.addEventListener('input', () => {
				field.sourceProperty = src.value;
			});

			const removeBtn = row.createEl('button', {
				type: 'button',
				text: 'Remove',
			});
			removeBtn.disabled = this.draft.fields.length <= 1;
			removeBtn.addEventListener('click', () => {
				if (this.draft.fields.length <= 1) return;
				this.draft.fields.splice(index, 1);
				this.renderFields();
			});
		});
	}

	onClose(): void {
		this.contentEl.empty();
	}
}
