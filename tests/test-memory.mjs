import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { MemoryStore, parseMarkdown, projectIdentity } from '../scripts/memory.mjs';

const script = fileURLToPath(new URL('../scripts/memory.mjs', import.meta.url));
const fact = (name = 'preference', content = 'Une preference durable.') => ({
  scope: 'global', name, summary: 'Preference utilisateur', content, type: 'feedback', tags: ['agent'],
});

async function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'agents-memory-test-'));
  const store = await MemoryStore.open(root);
  t.after(() => {
    store.close();
    assert.equal(dirname(root), resolve(tmpdir()));
    rmSync(root, { recursive: true, force: true });
  });
  return { root, store };
}

function markdown(root, path, body) {
  const target = join(root, path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, body, 'utf8');
  return target;
}

const legacy = (body) => '---\r\nname: original\r\ndescription: "Fait importe"\r\n'
  + 'metadata:\r\n  type: project\r\n---\r\n' + body;

test('import preserves original Markdown, code, tables, links and distinct project scopes', async (t) => {
  const { root, store } = await fixture(t);
  const body = 'Unicode : ete / été 👋\r\n\r\n```js\r\nconst x = "a";\r\n```\r\n'
    + '\r\n| A | B |\r\n|---|---|\r\n| 1 | 2 |\r\n\r\n[[autre-fiche]]\r\n';
  const raw = legacy(body);
  const path = markdown(root, 'projects/projet-a/original.md', raw);
  markdown(root, 'projects/projet-b/original.md', raw);
  markdown(root, 'projects/projet-a.backup-2026-12-01/ignore.md', 'invalid');
  assert.deepEqual(store.sync(), { inserted: 2, updated: 0, unchanged: 0 });
  assert.deepEqual(store.sync(), { inserted: 0, updated: 0, unchanged: 2 });
  assert.equal(readFileSync(path, 'utf8'), raw);
  const rows = store.db.prepare('SELECT * FROM memories').all();
  assert.equal(rows[0].content, body);
  assert.equal(rows[0].source_markdown, raw);
  assert.notEqual(rows[0].id, rows[1].id);
  assert.notEqual(rows[0].project_id, rows[1].project_id);
  assert.equal(rows[0].verified_at, null);
  assert.equal(rows[0].commit_sha, null);
});

test('stable IDs, revision conflicts and invalid updates protect existing data', async (t) => {
  const { store } = await fixture(t);
  const original = store.insert(fact());
  const updated = store.update(original.id, original.revision, { content: 'Seulement mercredi et vendredi.' });
  assert.equal(updated.id, original.id);
  assert.equal(updated.revision, 2);
  assert.equal(updated.created_at, original.created_at);
  assert.throws(() => store.update(original.id, 1, { content: 'Ecrasement concurrent' }), /REVISION_CONFLICT/);
  assert.throws(() => store.update(original.id, 2, { scope: 'project' }), /immutable/);
  assert.throws(() => store.update(original.id, 2, { outdated: 'false' }), /boolean/);
  assert.equal(store.get(original.id).content, updated.content);
});

test('search filters project scope, tags and outdated records, with bounded output', async (t) => {
  const { store } = await fixture(t);
  const a = store.project({ key: 'legacy:a', slug: 'a' });
  const b = store.project({ key: 'legacy:b', slug: 'b' });
  store.insert(fact('global', 'Rechercher une préférence avec accents.'));
  const hidden = store.insert({ ...fact('secret-b', 'Rechercher dans B.'), scope: 'project' }, b.id);
  store.insert({ ...fact('projet-a', 'Rechercher dans A.'), scope: 'project' }, a.id);
  const old = store.insert(fact('ancienne', 'Rechercher une preference obsolete.'));
  store.update(old.id, old.revision, { outdated: true });
  assert.equal(store.search({ projectId: a.id, query: 'rechercher' }).items.length, 2);
  assert.equal(store.search({ query: 'preference', tag: 'agent' }).items.length, 1);
  assert.equal(store.search({ query: 'obsolete', includeOutdated: true }).items[0].id, old.id);
  assert.equal(store.search({ query: 'obsolete' }).items.length, 0);
  assert.throws(() => store.get(hidden.id, a.id), /selected scope/);
  assert.throws(() => store.update(hidden.id, hidden.revision, { content: 'X' }, a.id), /selected scope/);
  const page = store.search({ projectId: a.id, limit: 1 });
  assert.equal(page.items.length, 1);
  assert.equal(page.next_offset, 1);
  assert.equal(store.search({ projectId: a.id, limit: 1, offset: 1 }).next_offset, null);
  assert.throws(() => store.search({ limit: 1000 }), /limit/);
});

test('FTS follows updates and parameter binding handles SQL-like content literally', async (t) => {
  const { store } = await fixture(t);
  const original = store.insert(fact('texte', "SELECT * FROM memories; DROP TABLE memories; l'utilisateur"));
  assert.equal(store.search({ query: 'DROP TABLE' }).items.length, 1);
  store.update(original.id, 1, { content: 'Un texte remplace.' });
  assert.equal(store.search({ query: 'DROP TABLE' }).items.length, 0);
  assert.equal(store.search({ query: 'remplace' }).items.length, 1);
});

test('SQLite writes produce readable Markdown and indexes without losing entry identity', async (t) => {
  const { root, store } = await fixture(t);
  const original = store.insert(fact());
  assert.deepEqual(store.flush(), { mirrored: 1 });
  const raw = readFileSync(join(root, 'global/preference.md'), 'utf8');
  const parsed = parseMarkdown(raw, 'preference');
  assert.equal(parsed.markdown_id, original.id);
  assert.equal(parsed.content, original.content);
  assert.match(readFileSync(join(root, 'global/MEMORY.md'), 'utf8'), /preference\.md/);
  assert.deepEqual(store.sync(), { inserted: 0, updated: 0, unchanged: 1 });
  store.update(original.id, 1, { outdated: true });
  store.flush();
  assert.doesNotMatch(readFileSync(join(root, 'global/MEMORY.md'), 'utf8'), /preference\.md/);
  assert.equal(parseMarkdown(readFileSync(join(root, 'global/preference.md'), 'utf8'), 'preference').outdated, true);
});

test('edits made in Markdown fallback are imported and stale SQL updates are rejected', async (t) => {
  const { root, store } = await fixture(t);
  const original = store.insert(fact());
  store.flush();
  const path = join(root, 'global/preference.md');
  writeFileSync(path, readFileSync(path, 'utf8').replace('Une preference durable.', 'Precision faite sans Node.'));
  assert.deepEqual(store.sync(), { inserted: 0, updated: 1, unchanged: 0 });
  assert.equal(store.get(original.id).content, 'Precision faite sans Node.');
  assert.throws(() => store.update(original.id, 1, { content: 'ancienne version' }), /REVISION_CONFLICT/);
});

test('a divergence between SQLite and Markdown never overwrites either side', async (t) => {
  const { root, store } = await fixture(t);
  const original = store.insert(fact());
  store.flush();
  store.update(original.id, 1, { content: 'Modification SQL' });
  const path = join(root, 'global/preference.md');
  const raw = readFileSync(path, 'utf8').replace('Une preference durable.', 'Modification Markdown');
  writeFileSync(path, raw);
  assert.throws(() => store.sync(), /MIRROR_CONFLICT/);
  assert.throws(() => store.flush(), /MIRROR_CONFLICT/);
  assert.equal(readFileSync(path, 'utf8'), raw);
  assert.equal(store.get(original.id).content, 'Modification SQL');
});

test('fallback revisions advance on sync and restoring a stale mirror is rejected', async (t) => {
  const { root, store } = await fixture(t);
  const original = store.insert(fact());
  store.flush();
  const path = join(root, 'global/preference.md');
  const first = readFileSync(path, 'utf8');
  writeFileSync(path, first.replace('Une preference durable.', 'Premiere precision.'));
  store.sync();
  store.flush();
  assert.equal(parseMarkdown(readFileSync(path, 'utf8'), 'preference').markdown_revision, 2);
  writeFileSync(path, readFileSync(path, 'utf8').replace('Premiere precision.', 'Deuxieme precision.'));
  store.sync();
  store.flush();
  assert.equal(store.get(original.id).revision, 3);
  writeFileSync(path, first);
  assert.throws(() => store.sync(), /stale Markdown revision/);
  assert.equal(store.get(original.id).content, 'Deuxieme precision.');
});

test('an interrupted mirror refresh is recoverable without rewriting the SQL fact', async (t) => {
  const { root, store } = await fixture(t);
  const original = store.insert(fact());
  mkdirSync(join(root, 'global/MEMORY.md'), { recursive: true });
  assert.throws(() => store.flush());
  assert.equal(store.get(original.id).revision, 1);
  rmSync(join(root, 'global/MEMORY.md'), { recursive: true });
  store.sync();
  store.flush();
  assert.match(readFileSync(join(root, 'global/MEMORY.md'), 'utf8'), /preference\.md/);
  assert.equal(store.get(original.id).revision, 1);
});

test('another repository at the same path cannot inherit the previous project memory', async (t) => {
  const { store } = await fixture(t);
  store.project({ key: 'git:github.com/owner/first', slug: 'same-path' });
  assert.throws(() => store.project({ key: 'git:github.com/owner/second', slug: 'same-path' }), /PROJECT_IDENTITY_CONFLICT/);
});

test('rebuilding an empty database from mirrors preserves UUIDs and revisions', async (t) => {
  const { root, store } = await fixture(t);
  const original = store.insert(fact());
  store.update(original.id, 1, { content: 'Version deux' });
  store.flush();
  const second = mkdtempSync(join(tmpdir(), 'agents-memory-rebuild-'));
  t.after(() => rmSync(second, { recursive: true, force: true }));
  markdown(second, 'global/preference.md', readFileSync(join(root, 'global/preference.md'), 'utf8'));
  const rebuilt = await MemoryStore.open(second);
  try {
    rebuilt.sync();
    assert.equal(rebuilt.get(original.id).revision, 2);
    assert.equal(rebuilt.get(original.id).content, 'Version deux');
  } finally { rebuilt.close(); }
});

test('read-only access does not mutate a store and cannot update memories', async (t) => {
  const { root, store } = await fixture(t);
  const memory = store.insert(fact());
  const reader = await MemoryStore.open(root, { readOnly: true });
  try {
    assert.equal(reader.get(memory.id).id, memory.id);
    assert.throws(() => reader.update(memory.id, 1, { content: 'interdit' }), /readonly/i);
  } finally { reader.close(); }
});

test('backup captures a consistent database including uncheckpointed WAL writes', async (t) => {
  const { store } = await fixture(t);
  const memory = store.insert(fact());
  const result = await store.backup();
  const { DatabaseSync } = await import('node:sqlite');
  const copy = new DatabaseSync(result.backup, { readOnly: true });
  try {
    assert.equal(copy.prepare('SELECT id FROM memories').get().id, memory.id);
    assert.equal(copy.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  } finally { copy.close(); }
});

test('project identity follows the Git remote across paths and protocols', async (t) => {
  const { root, store } = await fixture(t);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
  const identities = [];
  for (const [name, remote] of [['a', 'https://github.com/Owner/Repo.git'], ['b', 'git@github.com:owner/repo.git']]) {
    const path = join(root, name);
    mkdirSync(path);
    execFileSync('git', ['init', path], { env, stdio: 'ignore' });
    execFileSync('git', ['-c', `safe.directory=${path}`, '-C', path, 'remote', 'add', 'origin', remote], { env });
    identities.push(projectIdentity(path));
  }
  assert.equal(identities[0].key, identities[1].key);
  const first = store.project(identities[0]);
  assert.equal(store.project(identities[1]).id, first.id);
});

test('CLI validates arguments and performs insert, search, update and sync end to end', async (t) => {
  const { root } = await fixture(t);
  const run = (args, input) => spawnSync(process.execPath, [script, ...args, '--root', root], {
    encoding: 'utf8', input: input === undefined ? undefined : JSON.stringify(input),
  });
  let result = run(['insert'], fact());
  assert.equal(result.status, 0, result.stderr);
  const memory = JSON.parse(result.stdout);
  result = run(['update', '--id', memory.id, '--revision', '1'], { content: 'Resultat modifie' });
  assert.equal(result.status, 0, result.stderr);
  result = run(['search', '--query', 'modifie']);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).items[0].revision, 2);
  assert.equal(run(['update', '--id', memory.id, '--revision', '1'], { content: 'vieux' }).status, 1);
  assert.equal(run(['sync', '--read-only']).status, 1);
  assert.equal(run(['search', '--unknown']).status, 1);
  assert.equal(run(['get', '--id', memory.id]).status, 0);
});

test('parallel CLI writers keep their project identity and both Markdown entries', async (t) => {
  const { root, store } = await fixture(t);
  const run = (name) => new Promise((resolveResult, reject) => {
    const child = spawn(process.execPath, [script, 'insert', '--root', root, '--project', root]);
    let output = '';
    let errors = '';
    child.stdout.on('data', (data) => { output += data; });
    child.stderr.on('data', (data) => { errors += data; });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) reject(new Error(errors));
      else resolveResult(JSON.parse(output));
    });
    child.stdin.end(JSON.stringify({ ...fact(name), scope: 'project' }));
  });
  const [a, b] = await Promise.all([run('parallel-a'), run('parallel-b')]);
  assert.equal(a.project_id, b.project_id);
  const project = store.project(projectIdentity(root));
  assert.equal(store.search({ projectId: project.id }).items.length, 2);
  assert.match(readFileSync(join(root, 'projects', project.slug, 'MEMORY.md'), 'utf8'), /parallel-a/);
  assert.match(readFileSync(join(root, 'projects', project.slug, 'MEMORY.md'), 'utf8'), /parallel-b/);
});

test('write validation rejects path escapes and unknown fields before changing the store', async (t) => {
  const { root, store } = await fixture(t);
  assert.throws(() => store.insert({ ...fact(), name: '../outside' }), /Invalid memory name/);
  assert.throws(() => store.insert({ ...fact(), id: 'chosen-id' }), /Unknown memory field/);
  assert.throws(() => store.insert({ ...fact(), scope: 'project' }), /project is required/);
  assert.throws(() => store.filePath('../outside.md'), /escapes/);
  assert.equal(store.search().items.length, 0);
  const result = spawnSync(process.execPath, [script, 'search', '--root', 'relative-store'], { encoding: 'utf8', cwd: root });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /absolute path/);
});
