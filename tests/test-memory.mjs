import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, linkSync, mkdtempSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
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
  assert.match(store.sync().errors[0].error, /MIRROR_CONFLICT/);
  assert.match(store.flush().errors[0].error, /MIRROR_CONFLICT/);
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
  assert.match(store.sync().errors[0].error, /stale Markdown revision/);
  assert.equal(store.get(original.id).content, 'Deuxieme precision.');
});

test('an interrupted mirror refresh is recoverable without rewriting the SQL fact', async (t) => {
  const { root, store } = await fixture(t);
  const original = store.insert(fact());
  mkdirSync(join(root, 'global/MEMORY.md'), { recursive: true });
  assert.equal(store.flush().errors[0].path, 'global/MEMORY.md');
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

test('frontmatter accepts bracketed descriptions and YAML block or inline tags', async (t) => {
  const { root, store } = await fixture(t);
  markdown(root, 'global/chantier.md', '---\ndescription: [WIP] chantier\nmetadata:\n  type: feedback\ntags:\n  - agent\n  - \'user\'\n---\nContenu conserve.');
  markdown(root, 'global/inline.md', '---\ndescription: Texte\nmetadata:\n  type: feedback\ntags: [agent, "two, words", \'user\']\n---\nAutre contenu.');
  assert.equal(store.sync().inserted, 2);
  assert.deepEqual(store.search({ query: 'chantier', tag: 'agent' }).items[0].tags, ['agent', 'user']);
  assert.deepEqual(store.search({ query: 'inline' }).items[0].tags, ['agent', 'two, words', 'user']);
  assert.equal(store.search({ query: 'chantier' }).items[0].summary, '[WIP] chantier');
});

test('bad files are reported without rolling back valid files or blocking unrelated CLI writes', async (t) => {
  const { root, store } = await fixture(t);
  const bad = markdown(root, 'global/broken.md', 'Un frontmatter absent.');
  markdown(root, 'global/valid.md', legacy('Un enseignement valable.'));
  const synced = store.sync();
  assert.equal(synced.inserted, 1);
  assert.equal(synced.errors[0].path, 'global/broken.md');
  const run = (args, input) => spawnSync(process.execPath, [script, ...args, '--root', root], {
    encoding: 'utf8', input: JSON.stringify(input),
  });
  const inserted = run(['insert'], fact('unrelated'));
  assert.equal(inserted.status, 0, inserted.stderr);
  const memory = JSON.parse(inserted.stdout);
  assert.equal(memory.warnings[0].path, 'global/broken.md');
  const updated = run(['update', '--id', memory.id, '--revision', '1'], { content: 'Precision acceptee.' });
  assert.equal(updated.status, 0, updated.stderr);
  assert.equal(JSON.parse(updated.stdout).revision, 2);
  assert.equal(readFileSync(bad, 'utf8'), 'Un frontmatter absent.');
  assert.equal(store.search({ query: 'valable' }).items.length, 1);
});

test('a malformed or conflicting target is protected while unrelated pending mirrors are exported', async (t) => {
  const { root, store } = await fixture(t);
  const memory = store.insert(fact());
  store.flush();
  const path = join(root, 'global/preference.md');
  writeFileSync(path, 'Malformed target');
  const args = [script, 'update', '--root', root, '--id', memory.id, '--revision', '1'];
  let result = spawnSync(process.execPath, args, { encoding: 'utf8', input: JSON.stringify({ content: 'Interdit' }) });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /SYNC_BLOCKED/);
  assert.equal(store.get(memory.id).revision, 1);
  assert.equal(readFileSync(path, 'utf8'), 'Malformed target');
  writeFileSync(path, store.render(store.db.prepare('SELECT * FROM memories WHERE id=?').get(memory.id)));
  store.update(memory.id, 1, { content: 'SQL revision' });
  writeFileSync(path, readFileSync(path, 'utf8').replace('Une preference durable.', 'Concurrent Markdown revision'));
  const unrelated = store.insert(fact('autre'));
  const flushed = store.flush();
  assert.equal(flushed.mirrored, 1);
  assert.equal(flushed.errors[0].path, 'global/preference.md');
  assert.match(readFileSync(join(root, unrelated.source_path), 'utf8'), new RegExp(unrelated.id));
  const insertion = spawnSync(process.execPath, [script, 'insert', '--root', root],
    { encoding: 'utf8', input: JSON.stringify(fact('cli-unrelated')) });
  assert.equal(insertion.status, 0, insertion.stderr);
  assert.equal(JSON.parse(insertion.stdout).warnings[0].path, 'global/preference.md');
  result = spawnSync(process.execPath, [script, 'update', '--root', root, '--id', memory.id, '--revision', '2'],
    { encoding: 'utf8', input: JSON.stringify({ content: 'Interdit' }) });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /SYNC_BLOCKED/);
  assert.equal(store.get(memory.id).content, 'SQL revision');
  assert.match(readFileSync(path, 'utf8'), /Concurrent Markdown revision/);
});

test('backup-named projects are imported while only dated backup directories are skipped', async (t) => {
  const { root, store } = await fixture(t);
  markdown(root, 'projects/c-dev-backup-tool/first.md', legacy('Premiere version.'));
  markdown(root, 'projects/c-dev-backup-tool.backup-2026-12-01/ignored.md', 'invalid');
  markdown(root, 'projects/c-dev-other-backup-20261119-142514/ignored.md', 'invalid');
  assert.deepEqual(store.sync(), { inserted: 1, updated: 0, unchanged: 0 });
  store.flush();
  const path = join(root, 'projects/c-dev-backup-tool/first.md');
  writeFileSync(path, readFileSync(path, 'utf8').replace('Premiere version.', 'Modifiee sans Node.'));
  assert.equal(store.sync().updated, 1);
  const project = store.project({ key: 'legacy:c-dev-backup-tool', slug: 'c-dev-backup-tool' }, false);
  assert.equal(store.search({ projectId: project.id, query: 'Modifiee' }).items.length, 1);
});

test('prefix searches find plurals while preserving tag, scope and outdated filters', async (t) => {
  const { store } = await fixture(t);
  const memory = store.insert({ ...fact('plural', 'Preferences utiles.'), summary: 'Choix du user' });
  assert.equal(store.search({ query: 'preference', tag: 'agent' }).items[0].id, memory.id);
  assert.equal(store.search({ query: 'preference absente' }).items.length, 0);
  store.update(memory.id, 1, { outdated: true });
  assert.equal(store.search({ query: 'preference' }).items.length, 0);
});

test('search and get never register projects or rewrite an existing project identity', async (t) => {
  const { root, store } = await fixture(t);
  const projectPath = join(root, 'project');
  mkdirSync(projectPath);
  const identity = projectIdentity(projectPath);
  const memory = store.insert(fact());
  const before = store.db.prepare('SELECT * FROM projects').all();
  for (const command of [['search'], ['get', '--id', memory.id]]) {
    const result = spawnSync(process.execPath, [script, ...command, '--root', root, '--project', projectPath], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(store.db.prepare('SELECT * FROM projects').all(), before);
  }
  const project = store.project({ key: 'git:github.com/owner/project', slug: identity.slug });
  const scoped = store.insert({ ...fact('scoped'), scope: 'project' }, project.id);
  const result = spawnSync(process.execPath, [script, 'get', '--root', root, '--project', projectPath, '--id', scoped.id], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(store.project(identity, false).identity, 'git:github.com/owner/project');
});

test('first CLI import writes the ID needed to rebuild legacy entries without changing their body', async (t) => {
  const { root, store } = await fixture(t);
  const raw = legacy('Corps conserve.');
  const path = markdown(root, 'global/legacy.md', raw);
  const result = spawnSync(process.execPath, [script, 'sync', '--root', root], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const parsed = parseMarkdown(readFileSync(path, 'utf8'), 'legacy');
  const memory = store.search({ query: 'legacy' }).items[0];
  assert.equal(parsed.markdown_id, memory.id);
  assert.equal(parsed.markdown_revision, 1);
  assert.equal(parsed.content, parseMarkdown(raw, 'legacy').content);
});

test('a duplicate imported ID rolls back only its fact and leaves no project stub', async (t) => {
  const { root, store } = await fixture(t);
  const memory = store.insert(fact());
  store.flush();
  markdown(root, 'projects/duplicate/fact.md', legacy('Doublon.').replace('metadata:', `id: "${memory.id}"\r\nmetadata:`));
  markdown(root, 'global/valid.md', legacy('Valide.'));
  const result = store.sync();
  assert.equal(result.inserted, 1);
  assert.equal(result.errors[0].path, 'projects/duplicate/fact.md');
  assert.equal(store.project({ key: 'legacy:duplicate', slug: 'duplicate' }, false), undefined);
  assert.equal(store.search().items.length, 2);
});

test('a corrupt database is fatal and is never reset as a per-file synchronization error', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'agents-memory-corrupt-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const database = join(root, 'memory.sqlite3');
  writeFileSync(database, 'Not a SQLite database');
  const path = markdown(root, 'global/valid.md', legacy('Valide.'));
  const before = readFileSync(path, 'utf8');
  const result = spawnSync(process.execPath, [script, 'sync', '--root', root], { encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /not a database/i);
  assert.equal(readFileSync(database, 'utf8'), 'Not a SQLite database');
  assert.equal(readFileSync(path, 'utf8'), before);
});

// --- Layout pro : store commun synchronise, base locale par poste ---

const me = basename(homedir()).toLowerCase();

async function proFixture(t) {
  const shared = mkdtempSync(join(tmpdir(), 'agents-memory-shared-'));
  const local = mkdtempSync(join(tmpdir(), 'agents-memory-local-'));
  const stores = [];
  const poste = async (name) => {
    const store = await MemoryStore.open(shared, { layout: 'pro', db: join(local, `${name}.sqlite3`) });
    stores.push(store);
    return store;
  };
  t.after(() => {
    for (const store of stores) store.close();
    rmSync(shared, { recursive: true, force: true });
    rmSync(local, { recursive: true, force: true });
  });
  return { shared, local, poste };
}

test('the pro layout refuses a database missing or inside the shared store', async (t) => {
  const { shared } = await proFixture(t);
  await assert.rejects(MemoryStore.open(shared, { layout: 'pro' }), /requires --db/);
  await assert.rejects(MemoryStore.open(shared, { layout: 'pro', db: join(shared, 'x.sqlite3') }), /requires --db/);
  await assert.rejects(MemoryStore.open(shared, { layout: 'team' }), /Unknown layout/);
});

test('the pro layout reads global, only its own user folder, projects and groups', async (t) => {
  const { shared, poste } = await proFixture(t);
  const body = (name) => `---\nname: ${name}\ndescription: "Fait ${name}"\nmetadata:\n  type: feedback\n---\nContenu ${name}.\n`;
  markdown(shared, 'global/commun.md', body('commun'));
  markdown(shared, `users/${me}/perso.md`, body('perso'));
  markdown(shared, 'users/collegue-x/autre.md', body('autre'));
  markdown(shared, 'projects/mon-robot/robot.md', body('robot'));
  markdown(shared, 'projects/outils/outil-hub/vue.md', body('vue'));
  markdown(shared, 'projects/doublon/a.md', body('a'));
  markdown(shared, 'projects/groupe/doublon/b.md', body('b'));
  const store = await poste('a');
  const result = store.sync();
  assert.equal(result.inserted, 4);
  assert.deepEqual(result.errors.map((e) => e.path).sort(), ['projects/doublon', 'projects/groupe/doublon']);
  assert.match(result.errors[0].error, /PROJECT_NAME_CONFLICT/);
  assert.deepEqual(store.search().items.map((m) => m.name).sort(), ['commun', 'perso']);
  const hub = store.project({ key: 'pro:outil-hub', slug: 'outil-hub' });
  assert.equal(hub.slug, 'outils/outil-hub');
  assert.deepEqual(store.search({ projectId: hub.id }).items.map((m) => m.name).sort(), ['commun', 'perso', 'vue']);
  const created = store.insert({ ...fact('nouveau'), scope: 'project' }, hub.id);
  assert.equal(created.source_path, 'projects/outils/outil-hub/nouveau.md');
  const mine = store.insert({ ...fact('mienne'), scope: 'project' }, store.userProject().id);
  assert.equal(mine.source_path, `users/${me}/mienne.md`);
});

test('a newer revision written by another workstation is taken as is, not as a conflict', async (t) => {
  const { shared, poste } = await proFixture(t);
  const a = await poste('a');
  const b = await poste('b');
  const original = a.insert(fact());
  a.flush();
  assert.equal(b.sync().inserted, 1);
  a.update(original.id, 1, { content: 'Precision du poste A.' });
  a.flush();
  const raw = readFileSync(join(shared, 'global/preference.md'), 'utf8');
  assert.deepEqual(b.sync(), { inserted: 0, updated: 1, unchanged: 0 });
  assert.equal(b.get(original.id).revision, 2);
  assert.equal(b.get(original.id).content, 'Precision du poste A.');
  assert.deepEqual(b.flush(), { mirrored: 0 });
  assert.equal(readFileSync(join(shared, 'global/preference.md'), 'utf8'), raw);
  b.update(original.id, 2, { content: 'Suite du poste B.' });
  b.flush();
  assert.equal(a.sync().updated, 1);
  assert.equal(a.get(original.id).revision, 3);
  assert.throws(() => a.update(original.id, 2, { content: 'perime' }), /REVISION_CONFLICT/);
});

test('a OneDrive conflict copy blocks its original until it is merged', async (t) => {
  const { shared, poste } = await proFixture(t);
  const store = await poste('a');
  const original = store.insert(fact());
  store.flush();
  const raw = readFileSync(join(shared, 'global/preference.md'), 'utf8');
  markdown(shared, 'global/preference-POSTE01.md', raw.replace('Une preference durable.', 'Version concurrente.'));
  markdown(shared, 'global/MEMORY-POSTE01.md', '# Memory index\n');
  const result = store.sync();
  assert.deepEqual(result.errors.map((e) => e.path).sort(), ['global/MEMORY.md', 'global/preference.md']);
  assert.match(result.errors[0].error, /SYNC_CONFLICT_COPY/);
  assert.equal(store.search().items.length, 1);
  assert.equal(store.get(original.id).content, 'Une preference durable.');
  store.update(original.id, 1, { content: 'Ecriture pendant le conflit.' });
  assert.deepEqual(store.flush({ blocked: result.errors }), { mirrored: 0 });
  assert.equal(readFileSync(join(shared, 'global/preference.md'), 'utf8'), raw);
});

test('the pro cache drops facts deleted from the shared store and follows a move into a group', async (t) => {
  const { shared, poste } = await proFixture(t);
  const store = await poste('a');
  const project = store.project({ key: 'pro:outil', slug: 'outil' });
  const kept = store.insert({ ...fact('garde'), scope: 'project' }, project.id);
  store.insert({ ...fact('jetee'), scope: 'project' }, project.id);
  store.flush();
  rmSync(join(shared, 'projects/outil/jetee.md'));
  const result = store.sync();
  assert.equal(result.removed, 1);
  assert.deepEqual(store.search({ projectId: project.id }).items.map((m) => m.name), ['garde']);
  mkdirSync(join(shared, 'projects/groupe'));
  renameSync(join(shared, 'projects/outil'), join(shared, 'projects/groupe/outil'));
  const moved = store.sync();
  assert.equal(moved.errors, undefined);
  assert.equal(store.get(kept.id, project.id).source_path, 'projects/groupe/outil/garde.md');
});

test('the pro CLI names projects after the repository and writes user facts in the user folder', async (t) => {
  const { shared, local } = await proFixture(t);
  const db = join(local, 'cli.sqlite3');
  const repo = join(local, 'clone-renomme');
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
  mkdirSync(repo);
  execFileSync('git', ['init', repo], { env, stdio: 'ignore' });
  execFileSync('git', ['-c', `safe.directory=${repo}`, '-C', repo, 'remote', 'add', 'origin', 'https://forge.example/groupe/Mon-Depot.git'], { env });
  const run = (args, input, layout = ['--layout', 'pro', '--db', db]) => spawnSync(process.execPath, [script, ...args, '--root', shared, ...layout], {
    encoding: 'utf8', input: input === undefined ? undefined : JSON.stringify(input),
  });
  let result = run(['insert', '--project', repo], { ...fact('projet'), scope: 'project' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).source_path, 'projects/mon-depot/projet.md');
  result = run(['insert'], { ...fact('moi'), scope: 'user' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).source_path, `users/${me}/moi.md`);
  assert.equal(run(['sync'], undefined, ['--layout', 'pro']).status, 1);
  result = run(['backup']);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(dirname(dirname(JSON.parse(result.stdout).backup)), resolve(local));
  assert.equal(existsSync(join(shared, 'backups')), false);
  assert.equal(existsSync(join(shared, 'memory.sqlite3')), false);
  assert.equal(run(['insert'], { ...fact('x'), scope: 'user' }, []).status, 1);
});

test('merging a conflict copy into a changed original resumes the sync without a conflict', async (t) => {
  const { shared, poste } = await proFixture(t);
  const a = await poste('a');
  const b = await poste('b');
  const original = a.insert(fact());
  a.flush();
  b.sync();
  b.update(original.id, 1, { content: 'Version B.' });
  b.flush();
  const path = join(shared, 'global/preference.md');
  const mine = readFileSync(path, 'utf8');
  // OneDrive garde la version de l'autre poste et renomme la sienne.
  writeFileSync(path, mine.replace('Version B.', 'Version A.'));
  markdown(shared, 'global/preference-POSTE01.md', mine);
  assert.match(b.sync().errors[0].error, /SYNC_CONFLICT_COPY/);
  assert.equal(b.get(original.id).content, 'Version B.');
  writeFileSync(path, mine.replace('Version B.', 'Version A. Version B.'));
  rmSync(join(shared, 'global/preference-POSTE01.md'));
  assert.deepEqual(b.sync(), { inserted: 0, updated: 1, unchanged: 0 });
  assert.deepEqual(b.flush(), { mirrored: 1 });
  assert.equal(b.get(original.id).revision, 3);
  assert.equal(a.sync().updated, 1);
  assert.equal(a.get(original.id).content, 'Version A. Version B.');
});

test('a regenerated index keeps the lines of facts the sync could not read', async (t) => {
  const { shared, poste } = await proFixture(t);
  markdown(shared, 'global/illisible.md', '---\nname: illisible\ndescription: "chemin C:\\Utils\\, casse"\nmetadata:\n  type: project\n---\nX\n');
  markdown(shared, 'global/MEMORY.md', '# Memory index\n\n- [Illisible](illisible.md) — accroche d\'origine\n- [Disparue](disparue.md) — plus de fichier\n');
  const store = await poste('a');
  const result = store.sync();
  assert.equal(result.errors[0].path, 'global/illisible.md');
  store.insert(fact());
  store.flush({ blocked: result.errors });
  const index = readFileSync(join(shared, 'global/MEMORY.md'), 'utf8');
  assert.match(index, /preference\.md/);
  assert.match(index, /\[Illisible\]\(illisible\.md\) — accroche d'origine/);
  assert.doesNotMatch(index, /disparue/);
});

test('a shared store is refused in the personal layout and a group name cannot become a project', async (t) => {
  const { shared, local } = await proFixture(t);
  mkdirSync(join(shared, 'users'));
  await assert.rejects(MemoryStore.open(shared), /--layout pro/);
  assert.equal(existsSync(join(shared, 'memory.sqlite3')), false);
  markdown(shared, 'projects/outils/outil-hub/vue.md', '---\nname: vue\ndescription: "Vue"\nmetadata:\n  type: project\n---\nX\n');
  const repo = join(local, 'outils');
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
  mkdirSync(repo);
  execFileSync('git', ['init', repo], { env, stdio: 'ignore' });
  execFileSync('git', ['-c', `safe.directory=${repo}`, '-C', repo, 'remote', 'add', 'origin', 'https://forge.example/equipe/outils.git'], { env });
  const result = spawnSync(process.execPath, [script, 'insert', '--root', shared, '--layout', 'pro', '--db', join(local, 'g.sqlite3'), '--project', repo], {
    encoding: 'utf8', input: JSON.stringify({ ...fact('x'), scope: 'project' }),
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /PROJECT_NAME_CONFLICT: outils is a group folder/);
  assert.equal(existsSync(join(shared, 'projects/outils/x.md')), false);
});

test('a regenerated index keeps references to facts of another folder', async (t) => {
  const { shared, poste } = await proFixture(t);
  markdown(shared, 'projects/outil/MEMORY.md', '# Memory index\n\n- [Commun](../../global/commun.md) — renvoi\n- [Local](./local.md) — doublon local\n');
  const store = await poste('a');
  const project = store.project({ key: 'pro:outil', slug: 'outil' });
  store.insert({ ...fact('local'), scope: 'project' }, project.id);
  store.flush();
  const index = readFileSync(join(shared, 'projects/outil/MEMORY.md'), 'utf8');
  assert.match(index, /\[Commun\]\(\.\.\/\.\.\/global\/commun\.md\) — renvoi/);
  assert.match(index, /\[local\]\(local\.md\)/);
  assert.doesNotMatch(index, /\.\/local\.md/);
});

test('a fact held open without delete sharing is still exported', { skip: process.platform !== 'win32' }, async (t) => {
  const { root, store } = await fixture(t);
  const original = store.insert(fact());
  store.flush();
  const path = join(root, 'global/preference.md');
  // Comme un editeur ou un outil d'agent : lecture/ecriture partagees, suppression refusee.
  const holder = spawn('powershell', ['-NoProfile', '-Command',
    `$f = [IO.File]::Open('${path}', 'Open', 'Read', 'ReadWrite'); 'ready'; Start-Sleep 30`]);
  await new Promise((resolveReady, reject) => {
    holder.stdout.on('data', (data) => String(data).includes('ready') && resolveReady());
    holder.on('error', reject);
  });
  try {
    store.update(original.id, 1, { content: 'Modifie pendant la lecture.' });
    assert.deepEqual(store.flush(), { mirrored: 1 });
    assert.match(readFileSync(path, 'utf8'), /Modifie pendant la lecture\./);
  } finally {
    const exited = new Promise((resolveExit) => holder.on('exit', resolveExit));
    holder.kill();
    await exited;
  }
});

test('the direct write fallback refuses a fact file with another hard link', { skip: process.platform !== 'win32' }, async (t) => {
  const { root, store } = await fixture(t);
  const original = store.insert(fact());
  store.flush();
  const path = join(root, 'global/preference.md');
  const outside = join(root, 'ailleurs.txt');
  linkSync(path, outside);
  const before = readFileSync(outside, 'utf8');
  const holder = spawn('powershell', ['-NoProfile', '-Command',
    `$f = [IO.File]::Open('${path}', 'Open', 'Read', 'ReadWrite'); 'ready'; Start-Sleep 30`]);
  await new Promise((resolveReady, reject) => {
    holder.stdout.on('data', (data) => String(data).includes('ready') && resolveReady());
    holder.on('error', reject);
  });
  try {
    store.update(original.id, 1, { content: 'Ne doit pas traverser le lien.' });
    assert.match(store.flush().errors[0].error, /Linked memory paths/);
    assert.equal(readFileSync(outside, 'utf8'), before);
  } finally {
    const exited = new Promise((resolveExit) => holder.on('exit', resolveExit));
    holder.kill();
    await exited;
  }
});
