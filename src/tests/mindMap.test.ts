/* Tests of shared/mindMap.ts (Markdown, plain text, JSON, YAML, code, CSV, limits). */
import { test } from 'node:test';
import assert from 'node:assert/strict';

const mindMap: CodePadMindMapApi = require('../shared/mindMap');

function labels(node: CodePadMindMapNode): string[] {
  return node.children.map((child) => child.label);
}

function count(node: CodePadMindMapNode): number {
  return 1 + node.children.reduce((sum, child) => sum + count(child), 0);
}

function depth(node: CodePadMindMapNode): number {
  return node.children.length === 0 ? 0 : 1 + Math.max(...node.children.map(depth));
}

test('Markdown: a lone H1 is the root, headings nest, list items are leaves with lines', () => {
  const source = '# Trip\n\nIntro.\n\n## Food\n- **Pizza** in [Rome](http://x.y)\n- Pasta\n\n## Sights\n### Museums\n1. Louvre\n';
  const tree = mindMap.build(source, 'markdown', 'trip.md');
  assert.equal(tree.label, 'Trip');
  assert.equal(tree.line, 1);
  assert.deepEqual(labels(tree), ['Food', 'Sights']);
  assert.deepEqual(labels(tree.children[0]), ['Pizza in Rome', 'Pasta']);
  assert.equal(tree.children[0].children[0].line, 6);
  assert.deepEqual(labels(tree.children[1]), ['Museums']);
  assert.deepEqual(labels(tree.children[1].children[0]), ['Louvre']);
});

test('Markdown: several H1 use the file name as root; fenced code is ignored; setext headings work', () => {
  const tree = mindMap.build('# One\n```\n# not a heading\n```\nTwo\n===\n', 'markdown', 'C:\\docs\\notes.md');
  assert.equal(tree.label, 'notes.md');
  assert.deepEqual(labels(tree), ['One', 'Two']);
});

test('plain text: numbered headings, ALL CAPS and paragraph topics', () => {
  const source = '1. Introduction\nThis is the first idea. More text follows here.\n\n1.1 Scope\nScope is small. Really.\n\n2. Methods\nWe measured things.\n';
  const tree = mindMap.build(source, 'plaintext', 'a.txt');
  assert.deepEqual(labels(tree), ['1. Introduction', '2. Methods']);
  assert.deepEqual(labels(tree.children[0]), ['This is the first idea', '1.1 Scope']);
  assert.equal(tree.children[1].children[0].label, 'We measured things');

  const caps = mindMap.build('OVERVIEW\nSome words.\n\nDETAILS\nOther words.\n', 'plaintext', 'b.txt');
  assert.deepEqual(labels(caps), ['OVERVIEW', 'DETAILS']);
});

test('plain text without structure falls back to key terms', () => {
  const tree = mindMap.build('Apples and oranges. Apples are red, oranges are orange. Apples grow on trees.', 'plaintext', 'f.txt');
  assert.equal(tree.children[0].label, 'Apples');
  assert.ok(labels(tree).includes('Oranges'));
});

test('JSON: keys, arrays and scalar values with source lines', () => {
  const source = '{\n  "name": "demo",\n  "deps": {\n    "a": 1\n  },\n  "items": [{ "id": 7 }, "x"]\n}';
  const tree = mindMap.build(source, 'json', 'package.json');
  assert.deepEqual(labels(tree), ['name: demo', 'deps', 'items']);
  assert.equal(tree.children[1].line, 3);
  assert.deepEqual(labels(tree.children[1]), ['a: 1']);
  assert.deepEqual(labels(tree.children[2]), ['[0] 7', 'x']);
});

test('YAML: indentation hierarchy', () => {
  const tree = mindMap.build('server:\n  host: example\n  ports:\n    - 80\n    - 443\nname: app\n', 'yaml', 'c.yml');
  assert.deepEqual(labels(tree), ['server', 'name: app']);
  assert.deepEqual(labels(tree.children[0]), ['host: example', 'ports']);
  assert.deepEqual(labels(tree.children[0].children[1]), ['80', '443']);
});

test('code: imports, classes with methods, functions', () => {
  const source = "import fs from 'fs';\nimport path from 'path';\nclass Box {\n  open() {\n  }\n}\nfunction run() {}\n";
  const tree = mindMap.build(source, 'typescript', 'box.ts');
  assert.deepEqual(labels(tree), ['Imports (2)', 'Box', 'run()']);
  assert.deepEqual(labels(tree.children[0]), ['fs', 'path']);
  assert.deepEqual(labels(tree.children[1]), ['open()']);
  assert.equal(tree.children[2].line, 7);

  const py = mindMap.build('import os\nclass A:\n    def go(self):\n        pass\n', 'python', 'a.py');
  assert.deepEqual(labels(py.children[1]), ['go()']);
});

test('CSV: columns with sample values', () => {
  const tree = mindMap.build('name,city\n"Doe, J",Rome\nRoe,Paris\n', 'plaintext', 'people.csv');
  assert.deepEqual(labels(tree), ['name', 'city']);
  assert.deepEqual(labels(tree.children[0]), ['Doe, J', 'Roe']);
});

test('limits: children, depth, node count, label length and empty input', () => {
  const wide = Array.from({ length: 30 }, (_, index) => `## Item ${index}`).join('\n');
  const tree = mindMap.build(wide, 'markdown', 'w.md');
  assert.equal(tree.children.length, mindMap.MAX_CHILDREN + 1);
  assert.equal(tree.children[mindMap.MAX_CHILDREN].label, '+18 more');
  assert.equal(tree.children[mindMap.MAX_CHILDREN].line, mindMap.MAX_CHILDREN + 1);
  // The hidden entries are children of the "+N more" node, so the map can expand it.
  assert.equal(tree.children[mindMap.MAX_CHILDREN].more, true);
  assert.equal(tree.children[mindMap.MAX_CHILDREN].children.length, 18);
  assert.equal(mindMap.detailOf(wide, tree, tree.children[mindMap.MAX_CHILDREN].id), '+18 more');
  assert.equal(tree.children[mindMap.MAX_CHILDREN].children[0].label, 'Item 12');

  const deep = mindMap.build(Array.from({ length: 12 }, (_, index) => `${'#'.repeat(Math.min(index + 1, 6))} H${index}`).join('\n'), 'markdown', 'd.md');
  assert.ok(depth(deep) <= mindMap.MAX_DEPTH);

  const big = mindMap.build(Array.from({ length: 5000 }, (_, index) => `# S${index}\n- a\n- b`).join('\n'), 'markdown', 'big.md');
  assert.ok(count(big) <= mindMap.MAX_NODES);

  const long = mindMap.build(`## ${'word '.repeat(40)}`, 'markdown', 'l.md');
  assert.ok(long.children[0].label.length <= mindMap.MAX_LABEL);

  const empty = mindMap.build('', 'plaintext', '');
  assert.equal(empty.label, 'Untitled');
  assert.deepEqual(empty.children, []);
});

test('ids are unique path ids', () => {
  const tree = mindMap.build('# A\n## B\n- c\n## D\n', 'markdown', 'x.md');
  const seen = new Set<string>();
  const walk = (node: CodePadMindMapNode): void => {
    assert.ok(!seen.has(node.id));
    seen.add(node.id);
    node.children.forEach(walk);
  };
  walk(tree);
  assert.equal(tree.id, 'r');
  assert.equal(tree.children[0].id, 'r.0');
});

test('detailOf: the whole text of a list item, a paragraph and a heading section', () => {
  const text = '# Doc\n\n## Plan\nIntro line one\nand line two.\n- First point that goes on\n  and on over a second line\n- Second\n## Next\nBody';
  const tree = mindMap.build(text, 'markdown', 'd.md');
  const find = (node: CodePadMindMapNode, label: string): CodePadMindMapNode | null => {
    if (node.label === label) {
      return node;
    }
    for (const child of node.children) {
      const hit = find(child, label);
      if (hit) {
        return hit;
      }
    }
    return null;
  };
  const plan = find(tree, 'Plan');
  assert.ok(plan);
  assert.equal(mindMap.detailOf(text, tree, plan.id), '## Plan\nIntro line one\nand line two.');
  const first = plan.children.find((child) => child.label.startsWith('First'));
  assert.ok(first);
  assert.ok(mindMap.detailOf(text, tree, first.id).includes('over a second line'));
  assert.equal(mindMap.detailOf(text, tree, 'nope'), '');
});
