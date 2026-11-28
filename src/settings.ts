import {
	Notice,
	PluginSettingTab,
	type App,
	type Setting,
	type SettingDefinition,
	type SettingDefinitionItem,
} from 'obsidian';
import {
	proNoticeKind,
	redrawKeepFocus,
	renderProValueCard,
	sponsorsSettingItemsWithWhatPro,
} from './license/github-obsidian';
import { helloSettingItems } from './hello/settings';
import {
	ALL_AGGREGATIONS,
	ALL_LINK_MODES,
	DEFAULT_PRO_PROFILES,
	type LinkMode,
	type RollupAggregation,
	type RollupProfile,
	type RollupProfileField,
} from './rollup-engine';
import {
	BATCH_SYNC_PRO_LEAD,
	MULTI_FIELD_PRO_LEAD,
	PLUGIN_ID,
	PRO_LABEL,
	PRO_UI,
	isPro,
	proNotice,
} from './pro';
import type BasesRollupFormulasPlugin from './main';

export interface BasesRollupFormulasSettings {
	defaultLinkMode: LinkMode;
	parentProperty: string;
	defaultSourceProperty: string;
	defaultTargetProperty: string;
	defaultAggregation: RollupAggregation;
	recursive: boolean;
	batchFilterTag: string;
	batchFilterFolder: string;
	activeProfileId: string;
	profiles: RollupProfile[];
}

export const DEFAULT_SETTINGS: BasesRollupFormulasSettings = {
	defaultLinkMode: 'parent',
	parentProperty: 'parent',
	defaultSourceProperty: 'hours',
	defaultTargetProperty: 'total_hours',
	defaultAggregation: 'SUM',
	recursive: false,
	batchFilterTag: 'project',
	batchFilterFolder: '',
	activeProfileId: DEFAULT_PRO_PROFILES[0]!.id,
	profiles: DEFAULT_PRO_PROFILES.map((p) => ({
		...p,
		fields: p.fields.map((f) => ({ ...f })),
	})),
};

function isValidLinkMode(val: unknown): val is LinkMode {
	return typeof val === 'string' && (ALL_LINK_MODES as readonly string[]).includes(val);
}

function isValidAggregation(val: unknown): val is RollupAggregation {
	return typeof val === 'string' && (ALL_AGGREGATIONS as readonly string[]).includes(val);
}

function normalizeProfileField(raw: unknown, idx: number): RollupProfileField | null {
	if (!raw || typeof raw !== 'object') return null;
	const r = raw as Record<string, unknown>;
	const aggregation = isValidAggregation(r.aggregation) ? r.aggregation : 'SUM';
	const sourceProperty = typeof r.sourceProperty === 'string' ? r.sourceProperty.trim() : '';
	const targetProperty =
		typeof r.targetProperty === 'string' && r.targetProperty.trim()
			? r.targetProperty.trim()
			: `${aggregation.toLowerCase()}_${sourceProperty || 'notes'}`;
	const precision =
		typeof r.precision === 'number' && Number.isInteger(r.precision) && r.precision >= 0 && r.precision <= 6
			? r.precision
			: aggregation === 'PERCENT_DONE'
				? 1
				: 2;
	return {
		id: typeof r.id === 'string' && r.id.trim() ? r.id.trim() : `field-${idx + 1}`,
		targetProperty,
		sourceProperty,
		aggregation,
		precision,
	};
}

function normalizeProfile(raw: unknown, idx: number): RollupProfile | null {
	if (!raw || typeof raw !== 'object') return null;
	const r = raw as Record<string, unknown>;
	const fieldsRaw = Array.isArray(r.fields) ? r.fields : [];
	const fields = fieldsRaw
		.map((f, i) => normalizeProfileField(f, i))
		.filter((f): f is RollupProfileField => f !== null);
	if (fields.length === 0) return null;
	return {
		id: typeof r.id === 'string' && r.id.trim() ? r.id.trim() : `profile-${idx + 1}`,
		name: typeof r.name === 'string' && r.name.trim() ? r.name.trim() : `Profile ${idx + 1}`,
		linkMode: isValidLinkMode(r.linkMode) ? r.linkMode : 'parent',
		parentProperty: typeof r.parentProperty === 'string' && r.parentProperty.trim() ? r.parentProperty.trim() : 'parent',
		recursive: Boolean(r.recursive),
		fields,
	};
}

/** Normalizes persisted data.json into valid plugin settings. */
export function normalizeSettings(raw: unknown): BasesRollupFormulasSettings {
	const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
	const profilesRaw = Array.isArray(r.profiles) ? r.profiles : null;
	const parsedProfiles = profilesRaw
		? profilesRaw.map((p, i) => normalizeProfile(p, i)).filter((p): p is RollupProfile => p !== null)
		: [];
	const profiles =
		parsedProfiles.length > 0
			? parsedProfiles
			: DEFAULT_PRO_PROFILES.map((p) => ({ ...p, fields: p.fields.map((f) => ({ ...f })) }));

	const rawActiveId = typeof r.activeProfileId === 'string' ? r.activeProfileId : '';
	const activeProfileId = profiles.some((p) => p.id === rawActiveId) ? rawActiveId : profiles[0]!.id;

	return {
		defaultLinkMode: isValidLinkMode(r.defaultLinkMode) ? r.defaultLinkMode : DEFAULT_SETTINGS.defaultLinkMode,
		parentProperty:
			typeof r.parentProperty === 'string' && r.parentProperty.trim()
				? r.parentProperty.trim()
				: DEFAULT_SETTINGS.parentProperty,
		defaultSourceProperty:
			typeof r.defaultSourceProperty === 'string'
				? r.defaultSourceProperty.trim()
				: DEFAULT_SETTINGS.defaultSourceProperty,
		defaultTargetProperty:
			typeof r.defaultTargetProperty === 'string' && r.defaultTargetProperty.trim()
				? r.defaultTargetProperty.trim()
				: DEFAULT_SETTINGS.defaultTargetProperty,
		defaultAggregation: isValidAggregation(r.defaultAggregation)
			? r.defaultAggregation
			: DEFAULT_SETTINGS.defaultAggregation,
		recursive: typeof r.recursive === 'boolean' ? r.recursive : DEFAULT_SETTINGS.recursive,
		batchFilterTag:
			typeof r.batchFilterTag === 'string' ? r.batchFilterTag.trim().replace(/^#/, '') : DEFAULT_SETTINGS.batchFilterTag,
		batchFilterFolder:
			typeof r.batchFilterFolder === 'string' ? r.batchFilterFolder.trim() : DEFAULT_SETTINGS.batchFilterFolder,
		activeProfileId,
		profiles,
	};
}

export class BasesRollupFormulasSettingTab extends PluginSettingTab {
	plugin: BasesRollupFormulasPlugin;
	private lastNotice: Notice | null = null;

	constructor(app: App, plugin: BasesRollupFormulasPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	getSettingDefinitions(): SettingDefinitionItem[] {
		return [...this.productSettingDefinitions(), ...helloSettingItems()];
	}

	productSettingDefinitions(): SettingDefinitionItem[] {
		const p = this.plugin;
		const s = p.settings;
		const proActive = isPro();

		const profileItems: SettingDefinition[] = s.profiles.map((prof) => ({
			name: prof.name,
			desc: `${prof.fields.map((f) => `${f.targetProperty}=${f.aggregation}${f.sourceProperty ? `(${f.sourceProperty})` : ''}`).join(', ')}`,
			action: () => {
				if (!isPro()) {
					this.showDedupedNotice(MULTI_FIELD_PRO_LEAD);
					return;
				}
				p.openProfileEditorModal(prof, () => {
					this.update();
				});
			},
		}));

		return [
			{
				name: 'Default link mode',
				desc: 'Choose how the rollup inspector finds child notes: parent YAML property, folder membership, or both.',
				control: {
					type: 'dropdown',
					key: 'defaultLinkMode',
					defaultValue: DEFAULT_SETTINGS.defaultLinkMode,
					options: {
						parent: 'Parent YAML property',
						folder: 'Folder membership',
						both: 'Both parent property and folder',
					},
				},
			},
			{
				name: 'Parent YAML property',
				desc: 'Frontmatter property on child notes that links to the parent project note (for example, parent).',
				control: {
					type: 'text',
					key: 'parentProperty',
					defaultValue: DEFAULT_SETTINGS.parentProperty,
					placeholder: 'parent',
				},
			},
			{
				name: 'Default source property',
				desc: 'Numeric or countable frontmatter property read from child notes in the free inspector (for example, hours).',
				control: {
					type: 'text',
					key: 'defaultSourceProperty',
					defaultValue: DEFAULT_SETTINGS.defaultSourceProperty,
					placeholder: 'hours',
				},
			},
			{
				name: 'Default target property',
				desc: 'Frontmatter property written to the parent note when you click Write rollup to active note YAML.',
				control: {
					type: 'text',
					key: 'defaultTargetProperty',
					defaultValue: DEFAULT_SETTINGS.defaultTargetProperty,
					placeholder: 'total_hours',
				},
			},
			{
				name: 'Default aggregation',
				desc: 'Aggregation formula pre-selected when opening the cross-note rollup inspector.',
				control: {
					type: 'dropdown',
					key: 'defaultAggregation',
					defaultValue: DEFAULT_SETTINGS.defaultAggregation,
					options: {
						COUNT: 'COUNT',
						SUM: 'SUM',
						AVG: 'AVG',
						MIN: 'MIN',
						MAX: 'MAX',
						PERCENT_DONE: 'PERCENT_DONE (checkboxes)',
					},
				},
			},
			{
				name: 'Include nested child notes',
				desc: 'Traverse grandchildren recursively with cycle detection enabled.',
				control: {
					type: 'toggle',
					key: 'recursive',
					defaultValue: DEFAULT_SETTINGS.recursive,
				},
			},
			{
				name: 'Pro catalog value',
				visible: () => !p.pro || proNoticeKind(p.pro) === 'pitch',
				render: (setting: Setting) => {
					setting.settingEl.empty();
					renderProValueCard(setting.settingEl, {
						pluginId: PLUGIN_ID,
						surface: 'settings',
						detail: PRO_UI.proSummary,
					});
				},
			},
			{
				type: 'group',
				heading: `${PRO_LABEL} batch sync and profiles`,
				items: [
					{
						name: 'Default batch tag filter',
						desc: `${PRO_LABEL}. Default tag used to find parent project notes during vault-wide batch rollup sync.`,
						control: {
							type: 'text',
							key: 'batchFilterTag',
							defaultValue: DEFAULT_SETTINGS.batchFilterTag,
							placeholder: 'project',
						},
					},
					{
						name: 'Default batch folder filter',
						desc: `${PRO_LABEL}. Optional folder prefix limiting vault-wide batch rollup sync.`,
						control: {
							type: 'text',
							key: 'batchFilterFolder',
							defaultValue: DEFAULT_SETTINGS.batchFilterFolder,
							placeholder: 'Projects',
						},
					},
					{
						name: 'Open vault-wide batch rollup sync',
						desc: `${PRO_LABEL}. Preview dry-run YAML diffs across matching parent notes, apply rollups, or undo the last batch.`,
						action: () => {
							p.openBatchSyncModal();
						},
					},
				],
			},
			{
				type: 'list',
				heading: 'Multi-field rollup profiles',
				emptyState: `No multi-field profiles configured. ${proActive ? 'Add a profile to roll up multiple fields at once.' : `Unlock ${PRO_LABEL} to add custom multi-field rollup profiles.`}`,
				items: profileItems,
				onDelete: (index: number) => {
					if (!isPro()) {
						this.showDedupedNotice(MULTI_FIELD_PRO_LEAD);
						return;
					}
					const current = p.settings;
					if (current.profiles.length <= 1) {
						new Notice('At least one rollup profile must remain.');
						return;
					}
					const next = current.profiles.filter((_, i) => i !== index);
					p.settings = normalizeSettings({ ...current, profiles: next });
					void p.saveSettings();
					this.update();
				},
				addItem: {
					name: 'Add custom profile',
					action: () => {
						if (!isPro()) {
							this.showDedupedNotice(MULTI_FIELD_PRO_LEAD);
							return;
						}
						const current = p.settings;
						const uniqueId = `custom-profile-${Date.now().toString(36)}`;
						const draft: RollupProfile = {
							id: uniqueId,
							name: `Custom profile ${current.profiles.length + 1}`,
							linkMode: current.defaultLinkMode,
							parentProperty: current.parentProperty,
							recursive: current.recursive,
							fields: [
								{
									id: `f-hours-${uniqueId}`,
									targetProperty: 'total_hours',
									sourceProperty: 'hours',
									aggregation: 'SUM',
									precision: 2,
								},
								{
									id: `f-pct-${uniqueId}`,
									targetProperty: 'tasks_done_pct',
									sourceProperty: '',
									aggregation: 'PERCENT_DONE',
									precision: 1,
								},
							],
						};
						p.openProfileEditorModal(draft, () => {
							this.update();
						});
					},
				},
			},
			...(p.pro
				? sponsorsSettingItemsWithWhatPro(p.pro, PRO_UI, () => {
						p.openWhatPro();
					})
				: []),
		];
	}

	private showDedupedNotice(lead: string): void {
		if (!this.lastNotice?.messageEl.isConnected) {
			this.lastNotice = proNotice(lead);
		}
	}

	getControlValue(key: string): unknown {
		return (this.plugin.settings as unknown as Record<string, unknown>)[key];
	}

	async setControlValue(key: string, value: unknown): Promise<void> {
		if ((key === 'batchFilterTag' || key === 'batchFilterFolder') && !isPro()) {
			this.showDedupedNotice(BATCH_SYNC_PRO_LEAD);
			redrawKeepFocus(this);
			return;
		}
		this.plugin.settings = normalizeSettings({
			...this.plugin.settings,
			[key]: value,
		});
		await this.plugin.saveSettings();
	}
}
