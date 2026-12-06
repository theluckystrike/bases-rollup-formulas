// Pure TypeScript cross-note rollup engine. Zero Obsidian, DOM, or network dependencies.

export type RollupAggregation = 'COUNT' | 'SUM' | 'AVG' | 'MIN' | 'MAX' | 'PERCENT_DONE';
export type LinkMode = 'parent' | 'folder' | 'both';

export const ALL_AGGREGATIONS: readonly RollupAggregation[] = [
	'COUNT',
	'SUM',
	'AVG',
	'MIN',
	'MAX',
	'PERCENT_DONE',
];

export const ALL_LINK_MODES: readonly LinkMode[] = ['parent', 'folder', 'both'];

export interface RollupNoteInput {
	path: string;
	basename: string;
	folder: string;
	frontmatter: Record<string, unknown>;
	content: string;
	tags?: readonly string[];
}

export interface RollupProfileField {
	id: string;
	targetProperty: string;
	sourceProperty: string;
	aggregation: RollupAggregation;
	precision?: number;
}

export interface RollupProfile {
	id: string;
	name: string;
	linkMode: LinkMode;
	parentProperty: string;
	recursive: boolean;
	fields: RollupProfileField[];
}

export interface CheckboxStats {
	completed: number;
	total: number;
	percentDone: number | null;
}

export interface ChildRollupEntry {
	path: string;
	basename: string;
	rawValue: unknown;
	numericValue: number | null;
	hasValue: boolean;
	checkboxes: CheckboxStats;
	depth: number;
}

export interface RollupFieldResult {
	targetProperty: string;
	sourceProperty: string;
	aggregation: RollupAggregation;
	value: number | null;
	formatted: string;
	matchedCount: number;
	childCount: number;
	completedTasks: number;
	totalTasks: number;
}

export interface RollupResult {
	parentPath: string;
	parentBasename: string;
	linkMode: LinkMode;
	children: ChildRollupEntry[];
	cyclesDetected: string[];
	fields: RollupFieldResult[];
}

export interface YamlUpsertResult {
	content: string;
	changed: boolean;
	beforeValues: Record<string, string | null>;
	afterValues: Record<string, string | null>;
}

export interface ParentFilterOptions {
	tag?: string;
	folder?: string;
	baseContent?: string;
}

export interface BatchSyncPlanItem {
	parentPath: string;
	parentBasename: string;
	childCount: number;
	cyclesDetected: string[];
	result: RollupResult;
	upsert: YamlUpsertResult;
}

export const DEFAULT_PRO_PROFILES: readonly RollupProfile[] = [
	{
		id: 'project-overview',
		name: 'Project overview',
		linkMode: 'parent',
		parentProperty: 'parent',
		recursive: false,
		fields: [
			{
				id: 'total-hours',
				targetProperty: 'total_hours',
				sourceProperty: 'hours',
				aggregation: 'SUM',
				precision: 2,
			},
			{
				id: 'budget-spent',
				targetProperty: 'budget_spent',
				sourceProperty: 'cost',
				aggregation: 'SUM',
				precision: 2,
			},
			{
				id: 'tasks-done-pct',
				targetProperty: 'tasks_done_pct',
				sourceProperty: '',
				aggregation: 'PERCENT_DONE',
				precision: 1,
			},
			{
				id: 'open-blockers',
				targetProperty: 'open_blockers',
				sourceProperty: 'blocker',
				aggregation: 'COUNT',
				precision: 0,
			},
		],
	},
];

/** Rounds a finite number to the requested number of decimal places. */
export function roundNumber(value: number, precision = 2): number {
	const p = Number.isInteger(precision) && precision >= 0 && precision <= 6 ? precision : 2;
	const factor = 10 ** p;
	const rounded = Math.round((value + Number.EPSILON) * factor) / factor;
	return Object.is(rounded, -0) ? 0 : rounded;
}

/** Formats a rollup value for display in cards, tables, and notices. */
export function formatRollupValue(value: number | null, aggregation: RollupAggregation): string {
	if (value === null || !Number.isFinite(value)) return '—';
	if (aggregation === 'PERCENT_DONE') return `${value}%`;
	return String(value);
}

/** Normalizes a vault path to forward slashes without leading/trailing slashes. */
export function normalizePath(path: string): string {
	return path.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
}

/** Strips a trailing .md extension (case-insensitive). */
export function stripMdExtension(path: string): string {
	return path.replace(/\.md$/i, '');
}

/** Extracts the link target from a wikilink (`[[Path/Note|Alias]]`) or plain note string. */
export function extractWikilinkTarget(raw: string): string | null {
	const trimmed = raw.trim();
	if (!trimmed) return null;
	const wikiMatch = /\[\[([^\]]+)\]\]/.exec(trimmed);
	let target = wikiMatch ? wikiMatch[1]! : trimmed;
	// Strip surrounding quotes if present on plain strings
	if ((target.startsWith('"') && target.endsWith('"')) || (target.startsWith("'") && target.endsWith("'"))) {
		target = target.slice(1, -1).trim();
	}
	const pipeIdx = target.indexOf('|');
	if (pipeIdx !== -1) target = target.slice(0, pipeIdx);
	const hashIdx = target.indexOf('#');
	if (hashIdx !== -1) target = target.slice(0, hashIdx);
	target = normalizePath(stripMdExtension(target.trim()));
	return target || null;
}

/** Reads all parent link targets from a note's frontmatter property. */
export function extractParentLinks(frontmatter: Record<string, unknown>, parentProperty: string): string[] {
	const key = parentProperty.trim();
	if (!key) return [];
	const raw = frontmatter[key];
	if (typeof raw === 'string') {
		const t = extractWikilinkTarget(raw);
		return t ? [t] : [];
	}
	if (Array.isArray(raw)) {
		const out: string[] = [];
		for (const item of raw) {
			if (typeof item === 'string') {
				const t = extractWikilinkTarget(item);
				if (t) out.push(t);
			}
		}
		return out;
	}
	return [];
}

/** Checks whether a parsed link target resolves to the given parent note. */
export function matchesParentTarget(linkTarget: string, parent: Pick<RollupNoteInput, 'path' | 'basename'>): boolean {
	const targetLower = normalizePath(stripMdExtension(linkTarget)).toLowerCase();
	if (!targetLower) return false;
	const pathNoExtLower = normalizePath(stripMdExtension(parent.path)).toLowerCase();
	const basenameLower = parent.basename.trim().toLowerCase();
	if (targetLower === pathNoExtLower) return true;
	if (!targetLower.includes('/') && targetLower === basenameLower) return true;
	if (targetLower.includes('/') && pathNoExtLower.endsWith(`/${targetLower}`)) return true;
	return false;
}

/** Resolves folder-based child notes for a parent note. */
function findFolderChildren(
	parent: RollupNoteInput,
	allNotes: readonly RollupNoteInput[],
	recursive: boolean,
): RollupNoteInput[] {
	const parentFolder = normalizePath(parent.folder);
	const parentSubfolder = parentFolder ? `${parentFolder}/${parent.basename}` : parent.basename;
	const parentSubfolderLower = parentSubfolder.toLowerCase();

	// If a dedicated subfolder matching the parent note's basename exists, scope to it.
	const hasMatchingSubfolder = allNotes.some((n) => {
		if (n.path === parent.path) return false;
		const nf = normalizePath(n.folder).toLowerCase();
		return nf === parentSubfolderLower || nf.startsWith(`${parentSubfolderLower}/`);
	});

	const targetFolderLower = hasMatchingSubfolder ? parentSubfolderLower : parentFolder.toLowerCase();
	return allNotes.filter((n) => {
		if (n.path === parent.path) return false;
		const nf = normalizePath(n.folder).toLowerCase();
		if (targetFolderLower === '') {
			return recursive ? true : nf === '';
		}
		if (nf === targetFolderLower) return true;
		return recursive && nf.startsWith(`${targetFolderLower}/`);
	});
}

/**
 * Finds child notes linked to a parent note via YAML parent property, folder membership, or both.
 * Cycle-safe: detects self-references and multi-hop cycles and never enters infinite loops.
 */
export function findChildNotes(
	parent: RollupNoteInput,
	allNotes: readonly RollupNoteInput[],
	options: { linkMode: LinkMode; parentProperty: string; recursive?: boolean },
): { children: { note: RollupNoteInput; depth: number }[]; cyclesDetected: string[] } {
	const recursive = options.recursive ?? false;
	const linkMode = options.linkMode;
	const parentProperty = options.parentProperty.trim() || 'parent';

	const collected = new Map<string, { note: RollupNoteInput; depth: number }>();
	const cycles = new Set<string>();

	const indexedLinks =
		linkMode === 'parent' || linkMode === 'both'
			? allNotes
					.map((note) => ({ note, links: extractParentLinks(note.frontmatter, parentProperty) }))
					.filter((entry) => entry.links.length > 0)
			: [];

	const directLinkedChildren = (node: RollupNoteInput): RollupNoteInput[] => {
		const out: RollupNoteInput[] = [];
		for (const { note: candidate, links } of indexedLinks) {
			if (links.some((l) => matchesParentTarget(l, node))) {
				out.push(candidate);
			}
		}
		return out;
	};

	const walk = (current: RollupNoteInput, depth: number, ancestors: Set<string>): void => {
		const nextNodes: RollupNoteInput[] = [];
		if (linkMode === 'parent' || linkMode === 'both') {
			nextNodes.push(...directLinkedChildren(current));
		}
		if ((linkMode === 'folder' || linkMode === 'both') && depth === 1) {
			nextNodes.push(...findFolderChildren(current, allNotes, recursive));
		}

		// Deterministic traversal order
		const seenStep = new Set<string>();
		const uniqueNext = nextNodes
			.filter((n) => {
				if (seenStep.has(n.path)) return false;
				seenStep.add(n.path);
				return true;
			})
			.sort((a, b) => a.path.localeCompare(b.path));

		for (const child of uniqueNext) {
			if (child.path === current.path || ancestors.has(child.path)) {
				cycles.add(`${current.path} -> ${child.path}`);
				continue;
			}
			const existing = collected.get(child.path);
			if (!existing) {
				collected.set(child.path, { note: child, depth });
			} else if (depth < existing.depth) {
				existing.depth = depth;
			}
			if (recursive && (linkMode === 'parent' || linkMode === 'both')) {
				ancestors.add(child.path);
				walk(child, depth + 1, ancestors);
				ancestors.delete(child.path);
			}
		}
	};

	walk(parent, 1, new Set<string>([parent.path]));

	const children = [...collected.values()].sort((a, b) => a.note.path.localeCompare(b.note.path));
	return {
		children,
		cyclesDetected: [...cycles].sort((a, b) => a.localeCompare(b)),
	};
}

/**
 * Counts Markdown task checkboxes (`- [ ]`, `- [x]`, `* [X]`, `1. [ ]`) in note content.
 * Skips YAML frontmatter, fenced code blocks (backticks and tildes), and standalone 4-space indented code blocks.
 */
export function parseCheckboxes(markdown: string): CheckboxStats {
	const normalized = markdown.replace(/\r\n/g, '\n');
	// Strip leading YAML frontmatter if present
	const body = normalized.replace(/^---[ \t]*\n(?:[\s\S]*?\n)?---[ \t]*(?:\n|$)/, '');
	const lines = body.split('\n');

	let inFenceChar: '`' | '~' | null = null;
	let inFenceLen = 0;
	let prevWasList = false;
	let inIndentedCode = false;
	let completed = 0;
	let total = 0;

	const CHECKBOX_RE = /^[ \t]*(?:[-*+]|\d+[.)])[ \t]+\[([ xX])\](?:[ \t]+|$)/;
	const LIST_ITEM_RE = /^[ \t]*(?:[-*+]|\d+[.)])[ \t]+/;

	for (const line of lines) {
		if (inFenceChar !== null) {
			const closeMatch = /^[ ]{0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
			if (closeMatch && closeMatch[1]![0] === inFenceChar && closeMatch[1]!.length >= inFenceLen) {
				inFenceChar = null;
				inFenceLen = 0;
			}
			continue;
		}

		const openMatch = /^[ ]{0,3}(?:(`{3,})[^`]*$|(~{3,}))/.exec(line);
		if (openMatch) {
			const fence = openMatch[1] ?? openMatch[2]!;
			inFenceChar = fence[0] as '`' | '~';
			inFenceLen = fence.length;
			prevWasList = false;
			inIndentedCode = false;
			continue;
		}

		if (line.trim() === '') {
			inIndentedCode = false;
			continue;
		}

		const isIndented4 = line.startsWith('    ') || line.startsWith('\t');
		if (isIndented4 && !prevWasList) {
			inIndentedCode = true;
			continue;
		}
		if (inIndentedCode && isIndented4) {
			continue;
		}
		inIndentedCode = false;

		const cbMatch = CHECKBOX_RE.exec(line);
		if (cbMatch) {
			total += 1;
			if (cbMatch[1] === 'x' || cbMatch[1] === 'X') {
				completed += 1;
			}
			prevWasList = true;
			continue;
		}

		prevWasList = LIST_ITEM_RE.test(line);
	}

	const percentDone = total === 0 ? null : roundNumber((completed / total) * 100, 1);
	return { completed, total, percentDone };
}

/** Coerces a frontmatter value to a finite number, or returns null for non-numeric values. */
export function coerceFiniteNumber(val: unknown): number | null {
	if (typeof val === 'number') {
		return Number.isFinite(val) ? val : null;
	}
	if (typeof val === 'string') {
		const trimmed = val.trim();
		if (/^[+-]?\$?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/.test(trimmed)) {
			const normalized = trimmed.replace(/[$,]/g, '');
			const n = Number(normalized);
			return Number.isFinite(n) ? n : null;
		}
	}
	return null;
}

/** Determines whether a frontmatter property counts as present/active for COUNT aggregation. */
export function isCountableValue(val: unknown): boolean {
	if (val === null || val === undefined) return false;
	if (typeof val === 'boolean') return val === true;
	if (typeof val === 'number') return Number.isFinite(val);
	if (typeof val === 'string') return val.trim().length > 0;
	if (Array.isArray(val)) return val.length > 0;
	return true;
}

/** Computes one aggregation over a list of child rollup entries. */
export function computeAggregation(
	aggregation: RollupAggregation,
	sourceProperty: string,
	entries: readonly ChildRollupEntry[],
	precision?: number,
): { value: number | null; matchedCount: number; completedTasks: number; totalTasks: number } {
	let completedTasks = 0;
	let totalTasks = 0;
	for (const e of entries) {
		completedTasks += e.checkboxes.completed;
		totalTasks += e.checkboxes.total;
	}

	if (aggregation === 'PERCENT_DONE') {
		const value = totalTasks === 0 ? null : roundNumber((completedTasks / totalTasks) * 100, precision ?? 1);
		return { value, matchedCount: totalTasks, completedTasks, totalTasks };
	}

	if (aggregation === 'COUNT') {
		const key = sourceProperty.trim();
		if (!key || key === '*') {
			return { value: entries.length, matchedCount: entries.length, completedTasks, totalTasks };
		}
		const count = entries.filter((e) => e.hasValue).length;
		return { value: count, matchedCount: count, completedTasks, totalTasks };
	}

	const nums = entries.map((e) => e.numericValue).filter((n): n is number => n !== null);
	if (nums.length === 0) {
		return { value: null, matchedCount: 0, completedTasks, totalTasks };
	}

	let raw: number;
	if (aggregation === 'SUM') {
		raw = nums.reduce((acc, n) => acc + n, 0);
	} else if (aggregation === 'AVG') {
		raw = nums.reduce((acc, n) => acc + n, 0) / nums.length;
	} else if (aggregation === 'MIN') {
		raw = Math.min(...nums);
	} else {
		raw = Math.max(...nums);
	}

	return {
		value: roundNumber(raw, precision ?? 2),
		matchedCount: nums.length,
		completedTasks,
		totalTasks,
	};
}

/** Computes a complete multi-field rollup for one parent note. */
export function computeRollup(
	parent: RollupNoteInput,
	allNotes: readonly RollupNoteInput[],
	profile: RollupProfile,
): RollupResult {
	const { children: rawChildren, cyclesDetected } = findChildNotes(parent, allNotes, {
		linkMode: profile.linkMode,
		parentProperty: profile.parentProperty,
		recursive: profile.recursive,
	});

	const checkboxCache = new Map<string, CheckboxStats>();
	for (const { note } of rawChildren) {
		checkboxCache.set(note.path, parseCheckboxes(note.content));
	}

	const primarySource = profile.fields[0]?.sourceProperty?.trim() ?? '';
	const childEntries: ChildRollupEntry[] = rawChildren.map(({ note, depth }) => {
		const rawValue = primarySource ? note.frontmatter[primarySource] : undefined;
		return {
			path: note.path,
			basename: note.basename,
			rawValue,
			numericValue: coerceFiniteNumber(rawValue),
			hasValue: primarySource ? isCountableValue(rawValue) : true,
			checkboxes: checkboxCache.get(note.path)!,
			depth,
		};
	});

	const fields: RollupFieldResult[] = profile.fields.map((field) => {
		const src = field.sourceProperty.trim();
		const fieldEntries: ChildRollupEntry[] = rawChildren.map(({ note, depth }) => {
			const rawValue = src ? note.frontmatter[src] : undefined;
			return {
				path: note.path,
				basename: note.basename,
				rawValue,
				numericValue: coerceFiniteNumber(rawValue),
				hasValue: src ? isCountableValue(rawValue) : true,
				checkboxes: checkboxCache.get(note.path)!,
				depth,
			};
		});
		const agg = computeAggregation(field.aggregation, src, fieldEntries, field.precision);
		return {
			targetProperty: field.targetProperty.trim() || `${field.aggregation.toLowerCase()}_${src || 'notes'}`,
			sourceProperty: src,
			aggregation: field.aggregation,
			value: agg.value,
			formatted: formatRollupValue(agg.value, field.aggregation),
			matchedCount: agg.matchedCount,
			childCount: rawChildren.length,
			completedTasks: agg.completedTasks,
			totalTasks: agg.totalTasks,
		};
	});

	return {
		parentPath: parent.path,
		parentBasename: parent.basename,
		linkMode: profile.linkMode,
		children: childEntries,
		cyclesDetected,
		fields,
	};
}

/** Formats a scalar value safely for YAML frontmatter. */
function formatYamlScalar(value: number | string): string {
	if (typeof value === 'number') {
		return Number.isFinite(value) ? String(value) : '0';
	}
	const clean = value.replace(/\r?\n/g, ' ');
	if (
		clean === '' ||
		/^\s|\s$/.test(clean) ||
		/[:#[\]{}&*!|>'"%@`]/.test(clean) ||
		/^(?:true|false|null|yes|no|on|off|~|-?\d+(?:\.\d+)?)$/i.test(clean)
	) {
		return JSON.stringify(clean);
	}
	return clean;
}

/** Splits a YAML value portion into its value text and any trailing inline comment. */
function splitInlineComment(rawVal: string): { value: string; comment: string } {
	let inSingle = false;
	let inDouble = false;
	for (let i = 0; i < rawVal.length; i++) {
		const ch = rawVal[i]!;
		if (ch === "'" && !inDouble) inSingle = !inSingle;
		else if (ch === '"' && !inSingle && rawVal[i - 1] !== '\\') inDouble = !inDouble;
		else if (ch === '#' && !inSingle && !inDouble && (i === 0 || /\s/.test(rawVal[i - 1]!))) {
			const commentStart = rawVal.slice(0, i).replace(/[ \t]+$/, '').length;
			return {
				value: rawVal.slice(0, commentStart).trim(),
				comment: rawVal.slice(commentStart),
			};
		}
	}
	return { value: rawVal.trim(), comment: '' };
}

function escapeRegExp(str: string): string {
	return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Atomically upserts top-level YAML frontmatter properties in a Markdown string.
 * Preserves existing YAML comments, key order, and original CRLF or LF line endings.
 */
export function upsertYamlProperties(
	markdown: string,
	updates: Record<string, number | string | null | undefined>,
): YamlUpsertResult {
	const eol = markdown.includes('\r\n') ? '\r\n' : '\n';
	const entries = Object.entries(updates).filter(
		(entry): entry is [string, number | string] =>
			entry[0].trim().length > 0 && entry[1] !== null && entry[1] !== undefined,
	);

	const beforeValues: Record<string, string | null> = {};
	const afterValues: Record<string, string | null> = {};

	if (entries.length === 0) {
		return { content: markdown, changed: false, beforeValues, afterValues };
	}

	const fmMatch = /^---[ \t]*(\r?\n)([\s\S]*?)\r?\n---([ \t]*(?:\r?\n|$))/.exec(markdown);
	const emptyFmMatch = !fmMatch ? /^---[ \t]*(\r?\n)---([ \t]*(?:\r?\n|$))/.exec(markdown) : null;

	if (fmMatch || emptyFmMatch) {
		const yamlLines = fmMatch ? fmMatch[2]!.split(/\r?\n/) : [];
		const rest = fmMatch ? markdown.slice(fmMatch[0].length) : markdown.slice(emptyFmMatch![0].length);
		const closingTrail = fmMatch ? fmMatch[3]! : emptyFmMatch![2]!;
		let changed = false;

		for (const [rawKey, val] of entries) {
			const key = rawKey.trim();
			const formatted = formatYamlScalar(val);
			afterValues[key] = formatted;
			const keyRe = new RegExp(`^${escapeRegExp(key)}:[ \\t]*(.*)$`);
			const idx = yamlLines.findIndex((line) => keyRe.test(line));
			if (idx !== -1) {
				const m = keyRe.exec(yamlLines[idx]!)!;
				const { value: existingVal, comment } = splitInlineComment(m[1] ?? '');
				beforeValues[key] = existingVal === '' ? null : existingVal;
				if (existingVal !== formatted) {
					const commentSuffix = comment
						? comment.startsWith(' ') || comment.startsWith('\t')
							? comment
							: ` ${comment}`
						: '';
					yamlLines[idx] = `${key}: ${formatted}${commentSuffix}`;
					changed = true;
				}
			} else {
				beforeValues[key] = null;
				yamlLines.push(`${key}: ${formatted}`);
				changed = true;
			}
		}

		if (!changed) {
			return { content: markdown, changed: false, beforeValues, afterValues };
		}

		const newFrontmatter = `---${eol}${yamlLines.join(eol)}${eol}---${closingTrail}`;
		return {
			content: `${newFrontmatter}${rest}`,
			changed: true,
			beforeValues,
			afterValues,
		};
	}

	// No existing frontmatter: prepend a clean YAML block
	const newLines: string[] = [];
	for (const [rawKey, val] of entries) {
		const key = rawKey.trim();
		const formatted = formatYamlScalar(val);
		beforeValues[key] = null;
		afterValues[key] = formatted;
		newLines.push(`${key}: ${formatted}`);
	}

	const separator = markdown.length > 0 ? eol : '';
	const content = `---${eol}${newLines.join(eol)}${eol}---${separator}${markdown}`;
	return { content, changed: true, beforeValues, afterValues };
}

/**
 * Reverts only the specified top-level YAML frontmatter properties back to their prior values
 * (removing keys whose prior value was null), leaving any user edits to the note body or
 * unrelated YAML properties completely intact.
 */
export function revertYamlProperties(
	markdown: string,
	beforeValues: Record<string, string | null>,
): { content: string; changed: boolean } {
	const entries = Object.entries(beforeValues).filter(([k]) => k.trim().length > 0);
	if (entries.length === 0) return { content: markdown, changed: false };

	const eol = markdown.includes('\r\n') ? '\r\n' : '\n';
	const fmMatch = /^---[ \t]*(\r?\n)([\s\S]*?)\r?\n---([ \t]*(?:\r?\n|$))/.exec(markdown);
	if (!fmMatch) return { content: markdown, changed: false };

	const yamlLines = fmMatch[2]!.split(/\r?\n/);
	const rest = markdown.slice(fmMatch[0].length);
	const closingTrail = fmMatch[3]!;
	let changed = false;

	for (const [rawKey, prevVal] of entries) {
		const key = rawKey.trim();
		const keyRe = new RegExp(`^${escapeRegExp(key)}:[ \\t]*(.*)$`);
		const idx = yamlLines.findIndex((line) => keyRe.test(line));
		if (prevVal === null) {
			if (idx !== -1) {
				yamlLines.splice(idx, 1);
				changed = true;
			}
		} else if (idx !== -1) {
			const m = keyRe.exec(yamlLines[idx]!)!;
			const { value: currentVal, comment } = splitInlineComment(m[1] ?? '');
			if (currentVal !== prevVal) {
				const commentSuffix = comment
					? comment.startsWith(' ') || comment.startsWith('\t')
						? comment
						: ` ${comment}`
					: '';
				yamlLines[idx] = `${key}: ${prevVal}${commentSuffix}`;
				changed = true;
			}
		} else {
			yamlLines.push(`${key}: ${prevVal}`);
			changed = true;
		}
	}

	if (!changed) return { content: markdown, changed: false };
	if (yamlLines.length === 0) {
		return { content: rest, changed: true };
	}
	return {
		content: `---${eol}${yamlLines.join(eol)}${eol}---${closingTrail}${rest}`,
		changed: true,
	};
}

export interface ParsedBaseFilter {
	folder?: string;
	excludeFolders: string[];
	tag?: string;
	excludeTags: string[];
	propertyFilters: Array<{ key: string; value: string; negate: boolean }>;
	matchedAnyRule: boolean;
}

/** Extracts only the top-level `filters:` YAML block from a .base file so views/formulas are ignored. */
function extractTopLevelFiltersBlock(baseContent: string): string {
	const lines = baseContent.replace(/\r\n/g, '\n').split('\n');
	const out: string[] = [];
	let inFilters = false;
	for (const line of lines) {
		if (!inFilters) {
			if (/^filters:[ \t]*(.*)$/.test(line)) {
				inFilters = true;
				const inline = /^filters:[ \t]*(.*)$/.exec(line)?.[1]?.trim() ?? '';
				if (inline) out.push(inline);
			}
			continue;
		}
		// Another top-level YAML key ends the filters block
		if (/^[A-Za-z0-9_-]+:/.test(line)) {
			break;
		}
		out.push(line);
	}
	return out.join('\n');
}

/**
 * Parses folder, tag, negated folder/tag, and simple property equality filters from the top-level
 * `filters:` block of a .base file. Ignores `views:` / `formulas:` blocks and returns
 * matchedAnyRule=false for unsupported `or:` groups or empty filters so callers never silently
 * match the entire vault.
 */
export function parseBaseFilter(baseContent: string): ParsedBaseFilter {
	const out: ParsedBaseFilter = {
		excludeFolders: [],
		excludeTags: [],
		propertyFilters: [],
		matchedAnyRule: false,
	};

	const scope = extractTopLevelFiltersBlock(baseContent);
	if (!scope.trim() || /^\s+or:\s*$/m.test(scope)) {
		return out;
	}

	const folderRe = /(!)?\s*file\.inFolder\(\s*["']([^"']+)["']\s*\)/g;
	for (const m of scope.matchAll(folderRe)) {
		const neg = Boolean(m[1]);
		const val = normalizePath(m[2] ?? '');
		if (!val) continue;
		out.matchedAnyRule = true;
		if (neg) {
			out.excludeFolders.push(val);
		} else if (!out.folder) {
			out.folder = val;
		}
	}

	const tagRe = /(!)?\s*file\.hasTag\(\s*["']#?([^"']+)["']\s*\)/g;
	for (const m of scope.matchAll(tagRe)) {
		const neg = Boolean(m[1]);
		const val = (m[2] ?? '').replace(/^#/, '').trim();
		if (!val) continue;
		out.matchedAnyRule = true;
		if (neg) {
			out.excludeTags.push(val);
		} else if (!out.tag) {
			out.tag = val;
		}
	}

	const propRe = /(?:^|[\s-'"(])(?:note\.)?([A-Za-z_][A-Za-z0-9_-]*)\s*(==|!=)\s*["']([^"']+)["']/gm;
	for (const m of scope.matchAll(propRe)) {
		const key = m[1]!;
		const negate = m[2] === '!=';
		const value = m[3]!;
		out.matchedAnyRule = true;
		out.propertyFilters.push({ key, value, negate });
	}

	return out;
}

function collectNoteTags(note: RollupNoteInput): Set<string> {
	const allTags = new Set<string>();
	for (const t of note.tags ?? []) {
		allTags.add(t.replace(/^#/, '').toLowerCase());
	}
	const fmTags = note.frontmatter.tags ?? note.frontmatter.tag;
	if (typeof fmTags === 'string') {
		for (const part of fmTags.split(/[,\s]+/)) {
			const clean = part.replace(/^#/, '').trim().toLowerCase();
			if (clean) allTags.add(clean);
		}
	} else if (Array.isArray(fmTags)) {
		for (const item of fmTags) {
			if (typeof item === 'string') {
				const clean = item.replace(/^#/, '').trim().toLowerCase();
				if (clean) allTags.add(clean);
			}
		}
	}
	return allTags;
}

function hasTagMatch(allTags: Set<string>, tagLower: string): boolean {
	for (const t of allTags) {
		if (t === tagLower || t.startsWith(`${tagLower}/`)) return true;
	}
	return false;
}

/** Checks if a note matches a parent filter (tag, folder, or parsed .base filter). */
export function matchesParentFilter(note: RollupNoteInput, filter: ParentFilterOptions): boolean {
	const hasBase = Boolean(filter.baseContent && filter.baseContent.trim().length > 0);
	const parsedBase = hasBase ? parseBaseFilter(filter.baseContent!) : null;
	if (hasBase && parsedBase && !parsedBase.matchedAnyRule) {
		// Never silently match the entire vault when a .base file has no supported filter rules.
		return false;
	}

	const folder = normalizePath(
		(hasBase ? (parsedBase?.folder ?? filter.folder) : filter.folder)?.trim() || '',
	).toLowerCase();
	const tag = ((hasBase ? (parsedBase?.tag ?? filter.tag) : filter.tag)?.trim() || '')
		.replace(/^#/, '')
		.toLowerCase();

	if (!hasBase && !folder && !tag) {
		// Require at least one explicit filter (tag, folder, or .base) so clearing inputs never matches the whole vault.
		return false;
	}

	const noteFolder = normalizePath(note.folder).toLowerCase();
	if (folder && noteFolder !== folder && !noteFolder.startsWith(`${folder}/`)) {
		return false;
	}

	if (parsedBase) {
		for (const excl of parsedBase.excludeFolders) {
			const exclLower = excl.toLowerCase();
			if (noteFolder === exclLower || noteFolder.startsWith(`${exclLower}/`)) {
				return false;
			}
		}
	}

	const allTags = tag || (parsedBase && parsedBase.excludeTags.length > 0) ? collectNoteTags(note) : null;
	if (tag && allTags && !hasTagMatch(allTags, tag)) {
		return false;
	}
	if (parsedBase && allTags) {
		for (const exclTag of parsedBase.excludeTags) {
			if (hasTagMatch(allTags, exclTag.toLowerCase())) {
				return false;
			}
		}
	}

	if (parsedBase && parsedBase.propertyFilters.length > 0) {
		for (const pf of parsedBase.propertyFilters) {
			const raw = note.frontmatter[pf.key];
			const actual =
				typeof raw === 'string' || typeof raw === 'number' || typeof raw === 'boolean'
					? String(raw).trim().toLowerCase()
					: '';
			const expected = pf.value.trim().toLowerCase();
			const isEq = actual === expected;
			if (pf.negate ? isEq : !isEq) {
				return false;
			}
		}
	}

	return true;
}

/** Builds a dry-run batch rollup sync plan across all matching parent notes. */
export function buildBatchSyncPlan(
	allNotes: readonly RollupNoteInput[],
	profile: RollupProfile,
	filter: ParentFilterOptions,
): BatchSyncPlanItem[] {
	const parents = allNotes
		.filter((n) => matchesParentFilter(n, filter))
		.sort((a, b) => a.path.localeCompare(b.path));

	return parents.map((parent) => {
		const result = computeRollup(parent, allNotes, profile);
		const updates: Record<string, number | null> = {};
		for (const field of result.fields) {
			updates[field.targetProperty] = field.value;
		}
		const upsert = upsertYamlProperties(parent.content, updates);
		return {
			parentPath: parent.path,
			parentBasename: parent.basename,
			childCount: result.children.length,
			cyclesDetected: result.cyclesDetected,
			result,
			upsert,
		};
	});
}

function escapeMarkdownCell(text: string): string {
	return text.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

/** Exports one or more rollup results as a GitHub-flavored Markdown table. */
export function formatRollupMarkdownTable(results: readonly RollupResult[]): string {
	if (results.length === 0) return '';
	const fieldNames: string[] = [];
	for (const r of results) {
		for (const f of r.fields) {
			if (!fieldNames.includes(f.targetProperty)) {
				fieldNames.push(f.targetProperty);
			}
		}
	}

	const headers = ['Parent', 'Children', ...fieldNames];
	const lines: string[] = [
		`| ${headers.map(escapeMarkdownCell).join(' | ')} |`,
		`| ${headers.map(() => '---').join(' | ')} |`,
	];

	for (const r of results) {
		const byTarget = new Map(r.fields.map((f) => [f.targetProperty, f.formatted]));
		const row = [
			`[[${r.parentBasename}]]`,
			String(r.children.length),
			...fieldNames.map((name) => byTarget.get(name) ?? '—'),
		];
		lines.push(`| ${row.map(escapeMarkdownCell).join(' | ')} |`);
	}
	return lines.join('\n');
}

function escapeCsvCell(value: string): string {
	if (/[",\r\n]/.test(value)) {
		return `"${value.replace(/"/g, '""')}"`;
	}
	return value;
}

/** Exports one or more rollup results as RFC-4180 CSV. */
export function formatRollupCsv(results: readonly RollupResult[]): string {
	if (results.length === 0) return '';
	const fieldNames: string[] = [];
	for (const r of results) {
		for (const f of r.fields) {
			if (!fieldNames.includes(f.targetProperty)) {
				fieldNames.push(f.targetProperty);
			}
		}
	}

	const headers = ['parent_path', 'parent_name', 'children', ...fieldNames];
	const lines: string[] = [headers.map(escapeCsvCell).join(',')];

	for (const r of results) {
		const byTarget = new Map(r.fields.map((f) => [f.targetProperty, f.value]));
		const row = [
			r.parentPath,
			r.parentBasename,
			String(r.children.length),
			...fieldNames.map((name) => {
				const v = byTarget.get(name);
				return v === null || v === undefined ? '' : String(v);
			}),
		];
		lines.push(row.map(escapeCsvCell).join(','));
	}
	return lines.join('\n');
}

export interface RollupVectorInput {
	parentPath: string;
	notes: RollupNoteInput[];
	profile: RollupProfile;
}

export interface RollupVectorOutput {
	childPaths: string[];
	cyclesDetected: string[];
	values: Record<string, number | null>;
}

/** Deterministic entry point for golden test vectors in packages/spec/vectors/bases-rollup-formulas.json. */
export function runRollupVector(input: RollupVectorInput): RollupVectorOutput {
	const parent = input.notes.find((n) => n.path === input.parentPath);
	if (!parent) {
		return { childPaths: [], cyclesDetected: [], values: {} };
	}
	const result = computeRollup(parent, input.notes, input.profile);
	const values: Record<string, number | null> = {};
	for (const f of result.fields) {
		values[f.targetProperty] = f.value;
	}
	return {
		childPaths: result.children.map((c) => c.path),
		cyclesDetected: result.cyclesDetected,
		values,
	};
}
