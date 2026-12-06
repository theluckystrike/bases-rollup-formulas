import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
	DEFAULT_PRO_PROFILES,
	buildBatchSyncPlan,
	coerceFiniteNumber,
	computeRollup,
	extractParentLinks,
	extractWikilinkTarget,
	findChildNotes,
	formatRollupCsv,
	formatRollupMarkdownTable,
	matchesParentFilter,
	matchesParentTarget,
	parseBaseFilter,
	parseCheckboxes,
	revertYamlProperties,
	runRollupVector,
	upsertYamlProperties,
	type RollupNoteInput,
	type RollupVectorInput,
	type RollupVectorOutput,
} from '../src/rollup-engine';

function makeNote(partial: Partial<RollupNoteInput> & { path: string }): RollupNoteInput {
	const parts = partial.path.split('/');
	const filename = parts[parts.length - 1]!;
	const basename = partial.basename ?? filename.replace(/\.md$/i, '');
	const folder = partial.folder ?? (parts.length > 1 ? parts.slice(0, -1).join('/') : '');
	return {
		path: partial.path,
		basename,
		folder,
		frontmatter: partial.frontmatter ?? {},
		content: partial.content ?? '',
		tags: partial.tags ?? [],
	};
}

describe('extractWikilinkTarget & parent link matching', () => {
	it('parses wikilinks with paths, aliases, headings, and .md extensions', () => {
		expect(extractWikilinkTarget('[[Project Alpha]]')).toBe('Project Alpha');
		expect(extractWikilinkTarget('[[Projects/Project Alpha|Alpha]]')).toBe('Projects/Project Alpha');
		expect(extractWikilinkTarget('[[Projects/Project Alpha#Overview]]')).toBe('Projects/Project Alpha');
		expect(extractWikilinkTarget('[[Projects/Project Alpha.md]]')).toBe('Projects/Project Alpha');
		expect(extractWikilinkTarget('"Projects/Project Alpha"')).toBe('Projects/Project Alpha');
		expect(extractWikilinkTarget('   ')).toBeNull();
	});

	it('extracts both string and array parent properties', () => {
		expect(extractParentLinks({ parent: '[[Apollo]]' }, 'parent')).toEqual(['Apollo']);
		expect(extractParentLinks({ parent: ['[[Apollo]]', '[[Projects/Orion|Orion]]', 42] }, 'parent')).toEqual([
			'Apollo',
			'Projects/Orion',
		]);
		expect(extractParentLinks({}, 'parent')).toEqual([]);
	});

	it('matches parent targets by basename, relative path, or full path case-insensitively', () => {
		const parent = { path: 'Work/Projects/Apollo.md', basename: 'Apollo' };
		expect(matchesParentTarget('apollo', parent)).toBe(true);
		expect(matchesParentTarget('Projects/Apollo', parent)).toBe(true);
		expect(matchesParentTarget('Work/Projects/Apollo', parent)).toBe(true);
		expect(matchesParentTarget('Other/Apollo', parent)).toBe(false);
	});
});

describe('findChildNotes & cycle safety', () => {
	it('supports parent, folder, and both modes with deduplication', () => {
		const parent = makeNote({ path: 'Projects/Alpha/Alpha.md' });
		const folderChild = makeNote({ path: 'Projects/Alpha/Task 1.md' });
		const linkedChild = makeNote({ path: 'Tasks/Task 2.md', frontmatter: { parent: '[[Alpha]]' } });
		const bothChild = makeNote({ path: 'Projects/Alpha/Task 3.md', frontmatter: { parent: '[[Alpha]]' } });
		const all = [parent, folderChild, linkedChild, bothChild];

		const byParent = findChildNotes(parent, all, { linkMode: 'parent', parentProperty: 'parent' });
		expect(byParent.children.map((c) => c.note.path)).toEqual(['Projects/Alpha/Task 3.md', 'Tasks/Task 2.md']);

		const byFolder = findChildNotes(parent, all, { linkMode: 'folder', parentProperty: 'parent' });
		expect(byFolder.children.map((c) => c.note.path)).toEqual(['Projects/Alpha/Task 1.md', 'Projects/Alpha/Task 3.md']);

		const byBoth = findChildNotes(parent, all, { linkMode: 'both', parentProperty: 'parent' });
		expect(byBoth.children.map((c) => c.note.path)).toEqual([
			'Projects/Alpha/Task 1.md',
			'Projects/Alpha/Task 3.md',
			'Tasks/Task 2.md',
		]);
	});

	it('scopes folder mode to a matching subfolder when parent sits outside it', () => {
		const parent = makeNote({ path: 'Projects/Alpha.md' });
		const siblingProject = makeNote({ path: 'Projects/Beta.md' });
		const subTask = makeNote({ path: 'Projects/Alpha/Subtask.md' });
		const res = findChildNotes(parent, [parent, siblingProject, subTask], {
			linkMode: 'folder',
			parentProperty: 'parent',
		});
		expect(res.children.map((c) => c.note.path)).toEqual(['Projects/Alpha/Subtask.md']);
	});

	it('breaks self-loops and 3-node cycles without infinite recursion', () => {
		const a = makeNote({ path: 'A.md', frontmatter: { parent: ['[[A]]', '[[C]]'] } });
		const b = makeNote({ path: 'B.md', frontmatter: { parent: '[[A]]' } });
		const c = makeNote({ path: 'C.md', frontmatter: { parent: '[[B]]' } });
		const res = findChildNotes(a, [a, b, c], { linkMode: 'parent', parentProperty: 'parent', recursive: true });
		expect(res.children.map((x) => x.note.path)).toEqual(['B.md', 'C.md']);
		expect(res.cyclesDetected).toEqual(['A.md -> A.md', 'C.md -> A.md']);
	});

	it('handles diamond DAGs without double-counting or false cycle warnings', () => {
		const root = makeNote({ path: 'Root.md' });
		const left = makeNote({ path: 'Left.md', frontmatter: { parent: '[[Root]]' } });
		const right = makeNote({ path: 'Right.md', frontmatter: { parent: '[[Root]]' } });
		const leaf = makeNote({ path: 'Leaf.md', frontmatter: { parent: ['[[Left]]', '[[Right]]'] } });
		const res = findChildNotes(root, [root, left, right, leaf], {
			linkMode: 'parent',
			parentProperty: 'parent',
			recursive: true,
		});
		expect(res.children.map((x) => x.note.path)).toEqual(['Leaf.md', 'Left.md', 'Right.md']);
		expect(res.cyclesDetected).toEqual([]);
	});
});

describe('parseCheckboxes', () => {
	it('counts checkboxes accurately while skipping frontmatter, fenced blocks, and indented code blocks', () => {
		const md = [
			'---',
			'title: "- [ ] not a task"',
			'---',
			'- [x] Task one',
			'* [X] Task two',
			'    - [ ] Indented subtask under list',
			'1. [ ] Ordered task',
			'',
			'Paragraph before indented code:',
			'',
			'    - [x] Indented code block should be ignored',
			'',
			'```markdown',
			'- [x] Backtick fence ignored',
			'```',
			'~~~',
			'- [ ] Tilde fence ignored',
			'~~~',
			'+ [x] Final done task',
		].join('\n');

		const stats = parseCheckboxes(md);
		expect(stats).toEqual({ completed: 3, total: 5, percentDone: 60 });
	});

	it('returns null percentDone when no checkboxes exist', () => {
		expect(parseCheckboxes('# Just prose\n\n- Plain bullet\n')).toEqual({
			completed: 0,
			total: 0,
			percentDone: null,
		});
	});

	it('does not treat inline triple-backtick spans as unclosed fenced code blocks', () => {
		const md = '```inline``` code span\n- [x] Real task after inline code\n- [ ] Open task\n';
		expect(parseCheckboxes(md)).toEqual({ completed: 1, total: 2, percentDone: 50 });
	});
});

describe('aggregations & coerceFiniteNumber', () => {
	it('coerces finite numbers and numeric strings, rejecting invalid values', () => {
		expect(coerceFiniteNumber(0)).toBe(0);
		expect(coerceFiniteNumber(-4.25)).toBe(-4.25);
		expect(coerceFiniteNumber(' 12.5 ')).toBe(12.5);
		expect(coerceFiniteNumber('+12.5')).toBe(12.5);
		expect(coerceFiniteNumber('$1,250.50')).toBe(1250.5);
		expect(coerceFiniteNumber('-$2,000')).toBe(-2000);
		expect(coerceFiniteNumber('1,500')).toBe(1500);
		expect(coerceFiniteNumber('1,2')).toBeNull();
		expect(coerceFiniteNumber(Number.NaN)).toBeNull();
		expect(coerceFiniteNumber(Number.POSITIVE_INFINITY)).toBeNull();
		expect(coerceFiniteNumber(true)).toBeNull();
		expect(coerceFiniteNumber('12px')).toBeNull();
	});

	it('computes multi-field rollup profiles accurately', () => {
		const parent = makeNote({ path: 'Projects/Apollo.md', tags: ['project'] });
		const t1 = makeNote({
			path: 'Tasks/T1.md',
			frontmatter: { parent: '[[Apollo]]', hours: 10, cost: 1500, blocker: true },
			content: '- [x] A\n- [ ] B\n',
		});
		const t2 = makeNote({
			path: 'Tasks/T2.md',
			frontmatter: { parent: '[[Apollo]]', hours: 5.5, cost: 500, blocker: false },
			content: '- [x] C\n',
		});
		const res = computeRollup(parent, [parent, t1, t2], DEFAULT_PRO_PROFILES[0]!);
		const byTarget = Object.fromEntries(res.fields.map((f) => [f.targetProperty, f.value]));
		expect(byTarget).toEqual({
			total_hours: 15.5,
			budget_spent: 2000,
			tasks_done_pct: 66.7,
			open_blockers: 1,
		});
	});
});

describe('upsertYamlProperties', () => {
	it('updates existing keys in place while preserving inline comments, other keys, and CRLF', () => {
		const original = '---\r\n# Project header\r\ntitle: Apollo\r\ntotal_hours: 10  # keep this comment\r\nstatus: active\r\n---\r\n\r\nBody text\r\n';
		const res = upsertYamlProperties(original, { total_hours: 18.5, tasks_done_pct: 75 });
		expect(res.changed).toBe(true);
		expect(res.beforeValues).toEqual({ total_hours: '10', tasks_done_pct: null });
		expect(res.afterValues).toEqual({ total_hours: '18.5', tasks_done_pct: '75' });
		expect(res.content).toBe(
			'---\r\n# Project header\r\ntitle: Apollo\r\ntotal_hours: 18.5  # keep this comment\r\nstatus: active\r\ntasks_done_pct: 75\r\n---\r\n\r\nBody text\r\n',
		);
	});

	it('creates frontmatter when missing and reports changed=false when values already match', () => {
		const created = upsertYamlProperties('# Apollo\n', { total_hours: 12 });
		expect(created.changed).toBe(true);
		expect(created.content).toBe('---\ntotal_hours: 12\n---\n# Apollo\n');

		const second = upsertYamlProperties(created.content, { total_hours: 12 });
		expect(second.changed).toBe(false);
		expect(second.content).toBe(created.content);
	});

	it('skips null values without modifying the note', () => {
		const note = '---\ntitle: Empty\n---\nBody\n';
		const res = upsertYamlProperties(note, { total_hours: null });
		expect(res.changed).toBe(false);
		expect(res.content).toBe(note);
	});

	it('keeps a space before inline comments on empty keys and reverts only touched keys safely', () => {
		const note = '---\ntotal_hours: # comment\n---\nOriginal body\n';
		const updated = upsertYamlProperties(note, { total_hours: 18.5, tasks_done_pct: 60 });
		expect(updated.content).toContain('total_hours: 18.5 # comment');
		expect(updated.content).toContain('tasks_done_pct: 60');

		// User edits the note body after batch sync
		const userEdited = updated.content.replace('Original body', 'User added important notes');
		const reverted = revertYamlProperties(userEdited, updated.beforeValues);
		expect(reverted.changed).toBe(true);
		expect(reverted.content).toContain('User added important notes');
		expect(reverted.content).not.toContain('total_hours:');
		expect(reverted.content).not.toContain('tasks_done_pct:');
	});
});

describe('batch sync filters and Markdown/CSV export', () => {
	it('parses .base filters and builds a dry-run batch plan', () => {
		const baseYaml = 'filters:\n  and:\n    - file.inFolder("Projects")\n    - file.hasTag("project")\n';
		expect(parseBaseFilter(baseYaml)).toMatchObject({
			folder: 'Projects',
			tag: 'project',
			matchedAnyRule: true,
		});

		const p1 = makeNote({
			path: 'Projects/Apollo.md',
			frontmatter: { tags: ['project'] },
			content: '---\ntags:\n  - project\n---\n# Apollo\n',
		});
		const p2 = makeNote({
			path: 'Archive/Old.md',
			frontmatter: { tags: ['project'] },
			content: '---\ntags:\n  - project\n---\n# Old\n',
		});
		const c1 = makeNote({
			path: 'Tasks/T1.md',
			frontmatter: { parent: '[[Apollo]]', hours: 8, cost: 400, blocker: true },
			content: '- [x] Done\n',
		});

		expect(matchesParentFilter(p1, { baseContent: baseYaml })).toBe(true);
		expect(matchesParentFilter(p2, { baseContent: baseYaml })).toBe(false);

		// .base filter takes precedence over default "project" tag filter
		const sprintNote = makeNote({
			path: 'Sprints/S1.md',
			frontmatter: { tags: ['sprint/q4'] },
		});
		const sprintBase = 'filters:\n  and:\n    - file.hasTag("sprint")\n';
		expect(matchesParentFilter(sprintNote, { tag: 'project', baseContent: sprintBase })).toBe(true);

		// Negated folder, property equality, and unsupported .base files behave safely
		const negatedBase = 'filters:\n  and:\n    - !file.inFolder("Archive")\n    - type == "project"\n';
		const activeProj = makeNote({ path: 'Projects/P1.md', frontmatter: { type: 'project' } });
		const archivedProj = makeNote({ path: 'Archive/P2.md', frontmatter: { type: 'project' } });
		const nonProj = makeNote({ path: 'Projects/Note.md', frontmatter: { type: 'meeting' } });
		expect(matchesParentFilter(activeProj, { baseContent: negatedBase })).toBe(true);
		expect(matchesParentFilter(archivedProj, { baseContent: negatedBase })).toBe(false);
		expect(matchesParentFilter(nonProj, { baseContent: negatedBase })).toBe(false);
		expect(matchesParentFilter(activeProj, { baseContent: 'views:\n  - type: table\n' })).toBe(false);

		// Empty tag + empty folder + no .base never matches the whole vault
		expect(matchesParentFilter(activeProj, { tag: '', folder: '' })).toBe(false);

		// Quoted property filter in top-level filters: works while per-view filters are ignored
		const multiViewBase = [
			'filters:',
			'  and:',
			"    - 'type == \"project\"'",
			'views:',
			'  - type: table',
			'    filters:',
			'      and:',
			'        - status == "archived"',
		].join('\n');
		expect(matchesParentFilter(activeProj, { baseContent: multiViewBase })).toBe(true);

		const plan = buildBatchSyncPlan([p1, p2, c1], DEFAULT_PRO_PROFILES[0]!, { baseContent: baseYaml });
		expect(plan).toHaveLength(1);
		expect(plan[0]!.parentPath).toBe('Projects/Apollo.md');
		expect(plan[0]!.upsert.changed).toBe(true);

		const md = formatRollupMarkdownTable(plan.map((item) => item.result));
		expect(md).toContain('| [[Apollo]] | 1 | 8 | 400 | 100% | 1 |');

		const csv = formatRollupCsv(plan.map((item) => item.result));
		expect(csv).toContain('parent_path,parent_name,children,total_hours,budget_spent,tasks_done_pct,open_blockers');
		expect(csv).toContain('Projects/Apollo.md,Apollo,1,8,400,100,1');
	});
});

describe('golden test vectors', () => {
	it('matches every case in packages/spec/vectors/bases-rollup-formulas.json when present', () => {
		const vectorPath = resolve(process.cwd(), '../../packages/spec/vectors/bases-rollup-formulas.json');
		if (!existsSync(vectorPath)) {
			// Standalone exported repository does not include monorepo packages/spec/vectors.
			return;
		}
		const spec = JSON.parse(readFileSync(vectorPath, 'utf8')) as {
			cases: Array<{ name: string; args: [RollupVectorInput]; expected: RollupVectorOutput }>;
		};
		expect(spec.cases.length).toBeGreaterThanOrEqual(5);
		for (const c of spec.cases) {
			expect(runRollupVector(c.args[0]), c.name).toEqual(c.expected);
		}
	});
});
