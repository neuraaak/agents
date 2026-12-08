import { createHash, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
    closeSync,
    constants as fsConstants,
    existsSync,
    fstatSync,
    ftruncateSync,
    lstatSync,
    openSync,
    writeSync,
    mkdirSync,
    readFileSync,
    readdirSync,
    realpathSync,
    renameSync,
    unlinkSync,
    writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import {
    basename,
    dirname,
    isAbsolute,
    join,
    relative,
    resolve,
    sep,
} from "node:path";
import { fileURLToPath } from "node:url";

const types = new Set(["user", "feedback", "project", "reference"]);
const hash = (text) => createHash("sha256").update(text).digest("hex");
const now = () => new Date().toISOString();
const slug = (text) =>
    text
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "");

function fail(message) {
    throw new Error(message);
}

async function sqliteRuntime() {
    try {
        const runtime = await import("node:sqlite");
        if (
            typeof runtime.DatabaseSync !== "function" ||
            typeof runtime.backup !== "function"
        )
            throw new Error();
        return runtime;
    } catch {
        fail("SQLITE_UNAVAILABLE: use the Markdown fallback");
    }
}

function scalar(header, key, fallback = null) {
    const lines = header.split(/\r?\n/);
    const pattern = new RegExp(`^[ \\t]*${key}:[ \\t]*(.*)$`);
    const index = lines.findIndex((line) => pattern.test(line));
    if (index < 0) return fallback;
    const value = lines[index].match(pattern)[1].trim();
    const text = (item) => {
        item = item.trim();
        if (item.startsWith('"')) {
            try {
                return JSON.parse(item);
            } catch {
                fail(`Invalid quoted metadata: ${key}`);
            }
        }
        if (item.startsWith("'")) {
            if (!item.endsWith("'") || item.length < 2)
                fail(`Unclosed quoted metadata: ${key}`);
            return item.slice(1, -1).replaceAll("''", "'");
        }
        return item;
    };
    if (key === "tags") {
        if (!value) {
            const tags = [];
            for (const line of lines.slice(index + 1)) {
                if (!line.trim()) continue;
                const item = line.match(/^[ \t]*-[ \t]+(.*)$/);
                if (!item) break;
                tags.push(text(item[1]));
            }
            return tags;
        }
        if (!value.startsWith("[") || !value.endsWith("]"))
            fail("Tags must be a list");
        const items = [];
        let start = 1;
        let quote = null;
        for (let i = 1; i < value.length - 1; i++) {
            const char = value[i];
            if (quote) {
                if (quote === '"' && char === "\\") i++;
                else if (char === quote) {
                    if (quote === "'" && value[i + 1] === "'") i++;
                    else quote = null;
                }
            } else if (
                (char === '"' || char === "'") &&
                !value.slice(start, i).trim()
            )
                quote = char;
            else if (char === ",") {
                items.push(text(value.slice(start, i)));
                start = i + 1;
            }
        }
        if (quote) fail("Unclosed quoted tag");
        if (value.slice(start, -1).trim())
            items.push(text(value.slice(start, -1)));
        return items;
    }
    if (value === "null") return null;
    if (key === "outdated" && /^(true|false)$/.test(value))
        return value === "true";
    if (key === "revision" && /^\d+$/.test(value)) return Number(value);
    if (/^[>|]/.test(value)) fail(`Unsupported multiline metadata: ${key}`);
    return text(value);
}

const blockedBy = (path, errors) =>
    errors.some(
        (issue) => path === issue.path || path.startsWith(`${issue.path}/`),
    );
const fatalSqlite = (error) =>
    error.errcode !== undefined && ![19, 20].includes(error.errcode & 255);

export function parseMarkdown(raw, name) {
    const match = raw.match(
        /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)([\s\S]*)$/,
    );
    if (!match) fail(`Missing frontmatter: ${name}`);
    const header = match[1];
    return {
        name,
        summary: scalar(header, "description", name),
        type: scalar(header, "type"),
        content: match[2],
        tags: scalar(header, "tags", []),
        outdated: scalar(header, "outdated", false),
        verified_at: scalar(header, "verified_at"),
        commit_sha: scalar(header, "commit_sha"),
        markdown_id: scalar(header, "id"),
        markdown_revision: scalar(header, "revision", 1),
        markdown_created_at: scalar(header, "created_at"),
        markdown_updated_at: scalar(header, "updated_at"),
    };
}

function validate(data) {
    if (
        typeof data.name !== "string" ||
        !/^[a-z0-9]+(?:[-_.][a-z0-9]+)*$/.test(data.name)
    )
        fail("Invalid memory name");
    if (!types.has(data.type)) fail("Invalid memory type");
    if (typeof data.summary !== "string" || !data.summary.trim())
        fail("A summary is required");
    if (typeof data.content !== "string" || !data.content.trim())
        fail("Markdown content is required");
    if (
        !Array.isArray(data.tags) ||
        data.tags.some((tag) => typeof tag !== "string" || !tag.trim())
    ) {
        fail("Tags must be nonempty strings");
    }
    if (typeof data.outdated !== "boolean") fail("outdated must be a boolean");
    if (
        data.verified_at !== null &&
        (typeof data.verified_at !== "string" ||
            !/^\d{4}-\d{2}-\d{2}T.*Z$/.test(data.verified_at) ||
            Number.isNaN(Date.parse(data.verified_at)))
    ) {
        fail("verified_at must be a UTC timestamp or null");
    }
    if (
        data.commit_sha !== null &&
        (typeof data.commit_sha !== "string" ||
            !/^[a-f0-9]{7,64}$/i.test(data.commit_sha))
    ) {
        fail("commit_sha must be a commit hash or null");
    }
}

export function projectIdentity(path) {
    let projectPath = realpathSync(path);
    const env = Object.fromEntries(
        Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")),
    );
    const git = (args) =>
        execFileSync(
            "git",
            ["-c", `safe.directory=${projectPath}`, "-C", projectPath, ...args],
            { encoding: "utf8", env, stdio: ["ignore", "pipe", "ignore"] },
        ).trim();
    let remote;
    try {
        projectPath = realpathSync(git(["rev-parse", "--show-toplevel"]));
        remote = git(["remote", "get-url", "origin"]);
    } catch {
        /* Sans depot ou remote, l'identite reste locale. */
    }
    const legacySlug = slug(projectPath);
    let key = `path:${process.platform === "win32" ? projectPath.toLowerCase() : projectPath}`;
    if (remote) {
        const scp = remote.match(/^(?:[^/@]+@)?([^/:]+):(.+)$/);
        if (scp && !remote.includes("://") && !isAbsolute(remote))
            remote = `ssh://${scp[1]}/${scp[2]}`;
        try {
            const url = new URL(remote);
            if (["https:", "http:", "ssh:", "git:"].includes(url.protocol)) {
                let repo = url.pathname
                    .replace(/^\/+|\/+$/g, "")
                    .replace(/\.git$/i, "");
                if (url.hostname.toLowerCase() === "github.com")
                    repo = repo.toLowerCase();
                key = `git:${url.host.toLowerCase()}/${repo}`;
            }
        } catch {
            /* Un remote local n'est pas une identite partageable. */
        }
    }
    return { key, slug: legacySlug, path: projectPath };
}

function decode(row) {
    return (
        row && {
            ...row,
            outdated: Boolean(row.outdated),
            tags: JSON.parse(row.tags),
        }
    );
}

// Nom de dossier pro : nom du depot distant, sinon du dossier racine, jamais le chemin.
export function proProjectName({ key, path }) {
    return slug(key.startsWith("git:") ? key.split("/").pop() : basename(path));
}

export class MemoryStore {
    static async open(
        root,
        { readOnly = false, db, layout = "personal" } = {},
    ) {
        if (!isAbsolute(root)) fail("An absolute store root is required");
        if (!["personal", "pro"].includes(layout)) fail("Unknown layout");
        if (db !== undefined && !isAbsolute(db))
            fail("--db must be an absolute path");
        // Une base dans un dossier synchronise (Teams/OneDrive) se corrompt entre postes.
        if (layout === "pro" && db === undefined)
            fail("The pro layout requires --db outside the shared store");
        const { DatabaseSync } = await sqliteRuntime();
        if (!readOnly) mkdirSync(root, { recursive: true });
        const store = new MemoryStore();
        store.root = realpathSync(root);
        store.readOnly = readOnly;
        store.layout = layout;
        store.identity = basename(homedir()).toLowerCase();
        store.dbPath = db === undefined ? join(store.root, "memory.sqlite3") : resolve(db);
        store.dbInRoot = store.dbPath.toLowerCase().startsWith(
            store.root.toLowerCase() + sep,
        );
        if (layout === "pro" && store.dbInRoot)
            fail("The pro layout requires --db outside the shared store");
        // Garde-fou : un store partage ouvert en layout personnel recevrait sa base.
        if (layout === "personal" && existsSync(join(store.root, "users")))
            fail("A store with users/ is shared: use --layout pro --db");
        if (store.dbInRoot)
            for (const suffix of ["", "-wal", "-shm"])
                store.filePath(`${relative(store.root, store.dbPath)}${suffix}`);
        else if (!readOnly) mkdirSync(dirname(store.dbPath), { recursive: true });
        store.db = new DatabaseSync(store.dbPath, { readOnly });
        try {
            store.db.exec("PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;");
            const version = store.db
                .prepare("PRAGMA user_version")
                .get().user_version;
            if (version > 1 || (readOnly && version !== 1))
                fail("Unsupported memory schema");
            if (!readOnly) store.initialize();
            return store;
        } catch (error) {
            store.close();
            throw error;
        }
    }

    initialize() {
        this.db.exec(`
      PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY, identity TEXT NOT NULL UNIQUE, slug TEXT NOT NULL UNIQUE
      );
      INSERT OR IGNORE INTO projects VALUES ('', 'global', '');
      CREATE TABLE IF NOT EXISTS memories (
        id TEXT PRIMARY KEY, revision INTEGER NOT NULL CHECK (revision > 0),
        scope TEXT NOT NULL CHECK (scope IN ('global','project')),
        project_id TEXT NOT NULL REFERENCES projects(id),
        name TEXT NOT NULL, summary TEXT NOT NULL, content TEXT NOT NULL,
        type TEXT NOT NULL CHECK (type IN ('user','feedback','project','reference')),
        tags TEXT NOT NULL CHECK (json_valid(tags)),
        outdated INTEGER NOT NULL CHECK (outdated IN (0,1)),
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        verified_at TEXT, commit_sha TEXT,
        source_path TEXT NOT NULL UNIQUE, source_markdown TEXT,
        source_hash TEXT, mirror_revision INTEGER NOT NULL DEFAULT 0,
        UNIQUE (project_id, name),
        CHECK ((scope='global' AND project_id='') OR (scope='project' AND project_id<>''))
      );
      CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5(
        name, summary, content, tags, content='memories', content_rowid='rowid',
        tokenize='unicode61 remove_diacritics 2'
      );
      CREATE TRIGGER IF NOT EXISTS memories_ai AFTER INSERT ON memories BEGIN
        INSERT INTO memories_fts(rowid,name,summary,content,tags)
        VALUES (new.rowid,new.name,new.summary,new.content,new.tags);
      END;
      CREATE TRIGGER IF NOT EXISTS memories_ad AFTER DELETE ON memories BEGIN
        INSERT INTO memories_fts(memories_fts,rowid,name,summary,content,tags)
        VALUES ('delete',old.rowid,old.name,old.summary,old.content,old.tags);
      END;
      CREATE TRIGGER IF NOT EXISTS memories_au AFTER UPDATE ON memories BEGIN
        INSERT INTO memories_fts(memories_fts,rowid,name,summary,content,tags)
        VALUES ('delete',old.rowid,old.name,old.summary,old.content,old.tags);
        INSERT INTO memories_fts(rowid,name,summary,content,tags)
        VALUES (new.rowid,new.name,new.summary,new.content,new.tags);
      END;
      PRAGMA user_version=1;
    `);
    }

    close() {
        this.db.close();
    }

    transaction(fn) {
        this.db.exec("BEGIN IMMEDIATE");
        try {
            const result = fn();
            this.db.exec("COMMIT");
            return result;
        } catch (error) {
            this.db.exec("ROLLBACK");
            throw error;
        }
    }

    project({ key, slug: legacySlug }, create = true) {
        let row = this.db
            .prepare(
                "SELECT * FROM projects WHERE identity=? OR slug=? ORDER BY identity=? DESC",
            )
            .get(key, legacySlug, key);
        if (
            row &&
            !key.startsWith("legacy:") &&
            !key.startsWith("path:") &&
            row.identity !== key &&
            !row.identity.startsWith("legacy:") &&
            !row.identity.startsWith("path:")
        ) {
            fail(
                "PROJECT_IDENTITY_CONFLICT: the path belongs to a different repository",
            );
        }
        if (!row && create && !this.readOnly) {
            row = { id: randomUUID(), identity: key, slug: legacySlug };
            this.db
                .prepare("INSERT OR IGNORE INTO projects VALUES (?,?,?)")
                .run(row.id, row.identity, row.slug);
            row = this.db
                .prepare(
                    "SELECT * FROM projects WHERE identity=? OR slug=? ORDER BY identity=? DESC",
                )
                .get(key, legacySlug, key);
        } else if (
            row &&
            create &&
            !this.readOnly &&
            row.identity !== key &&
            !key.startsWith("legacy:") &&
            !(key.startsWith("path:") && row.identity.startsWith("git:"))
        ) {
            this.db
                .prepare("UPDATE projects SET identity=? WHERE id=?")
                .run(key, row.id);
        }
        return row;
    }

    filePath(sourcePath) {
        const path = resolve(this.root, sourcePath);
        if (!path.startsWith(this.root + sep))
            fail("Source path escapes the store");
        let current = path;
        while (current !== this.root) {
            if (existsSync(current) && lstatSync(current).isSymbolicLink())
                fail("Linked memory paths are not supported");
            current = dirname(current);
        }
        return path;
    }

    // Le dossier users/<identite> du layout pro se lit comme le global, pour ce seul poste.
    userProjectId() {
        if (this.layout !== "pro") return "";
        return (
            this.db
                .prepare("SELECT id FROM projects WHERE identity=?")
                .get(`user:${this.identity}`)?.id ?? ""
        );
    }

    userProject() {
        const key = `user:${this.identity}`;
        return this.project({ key, slug: key });
    }

    get(id, projectId = "") {
        const row = this.db
            .prepare(
                "SELECT * FROM memories WHERE id=? AND (scope='global' OR project_id=? OR project_id=?)",
            )
            .get(id, projectId, this.userProjectId());
        if (!row) fail("Memory not found in the selected scope");
        const { source_markdown, source_hash, mirror_revision, ...memory } =
            row;
        return decode(memory);
    }

    insert(input, projectId = "", origin = {}) {
        const allowed = [
            "scope",
            "name",
            "summary",
            "content",
            "type",
            "tags",
            "outdated",
            "verified_at",
            "commit_sha",
        ];
        if (Object.keys(input).some((key) => !allowed.includes(key)))
            fail("Unknown memory field");
        const data = {
            tags: [],
            outdated: false,
            verified_at: null,
            commit_sha: null,
            ...input,
        };
        validate(data);
        if (!["global", "project"].includes(data.scope))
            fail("An explicit global or project scope is required");
        if (data.scope === "project" && !projectId)
            fail("A project is required for project scope");
        const owner = data.scope === "global" ? "" : projectId;
        const project = this.db
            .prepare("SELECT * FROM projects WHERE id=?")
            .get(owner);
        if (!project) fail("Unknown project");
        const sourcePath =
            data.scope === "global"
                ? `global/${data.name}.md`
                : project.identity.startsWith("user:")
                  ? `users/${project.identity.slice(5)}/${data.name}.md`
                  : `projects/${project.slug}/${data.name}.md`;
        const id = origin.id ?? randomUUID();
        if (!/^[a-f0-9-]{36}$/i.test(id)) fail("Invalid memory ID");
        const revision = origin.revision ?? 1;
        if (!Number.isSafeInteger(revision) || revision < 1)
            fail("Invalid memory revision");
        const date = origin.created_at ?? now();
        this.db
            .prepare(
                `INSERT INTO memories
      (id,revision,scope,project_id,name,summary,content,type,tags,outdated,
       created_at,updated_at,verified_at,commit_sha,source_path)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
            )
            .run(
                id,
                revision,
                data.scope,
                owner,
                data.name,
                data.summary,
                data.content,
                data.type,
                JSON.stringify([...new Set(data.tags)]),
                Number(data.outdated),
                date,
                origin.updated_at ?? date,
                data.verified_at,
                data.commit_sha,
                sourcePath,
            );
        return this.get(id, owner);
    }

    update(id, revision, patch, projectId = "", origin = {}) {
        const current = this.get(id, projectId);
        if (!Number.isSafeInteger(revision) || revision < 1)
            fail("The revision read is required");
        const next = origin.revision ?? revision + 1;
        if (!Number.isSafeInteger(next) || next <= revision)
            fail("Invalid memory revision");
        const allowed = [
            "summary",
            "content",
            "type",
            "tags",
            "outdated",
            "verified_at",
            "commit_sha",
        ];
        if (
            !Object.keys(patch).length ||
            Object.keys(patch).some((key) => !allowed.includes(key))
        ) {
            fail(
                "Only memory content and metadata can be updated; identity and scope are immutable",
            );
        }
        const data = { ...current, ...patch };
        validate(data);
        const result = this.db
            .prepare(
                `UPDATE memories SET revision=?,
      summary=?,content=?,type=?,tags=?,outdated=?,verified_at=?,commit_sha=?,updated_at=?
      WHERE id=? AND revision=?`,
            )
            .run(
                next,
                data.summary,
                data.content,
                data.type,
                JSON.stringify([...new Set(data.tags)]),
                Number(data.outdated),
                data.verified_at,
                data.commit_sha,
                origin.updated_at ?? now(),
                id,
                revision,
            );
        if (!result.changes)
            fail("REVISION_CONFLICT: reread the memory before updating");
        return this.get(id, projectId);
    }

    search({
        projectId = "",
        query = "",
        limit = 10,
        offset = 0,
        tag,
        includeOutdated = false,
    } = {}) {
        if (
            !Number.isSafeInteger(limit) ||
            limit < 1 ||
            limit > 100 ||
            !Number.isSafeInteger(offset) ||
            offset < 0
        ) {
            fail("limit must be 1..100 and offset must be nonnegative");
        }
        const words = query.match(/[\p{L}\p{N}_]+/gu) ?? [];
        const params = [];
        const where = ["(m.scope='global' OR m.project_id=? OR m.project_id=?)"];
        params.push(projectId, this.userProjectId());
        if (!includeOutdated) where.push("m.outdated=0");
        if (tag !== undefined) {
            where.push(
                "EXISTS (SELECT 1 FROM json_each(m.tags) WHERE value=?)",
            );
            params.push(tag);
        }
        if (words.length) {
            where.push("memories_fts MATCH ?");
            params.push(words.map((word) => `"${word}"*`).join(" AND "));
        }
        const rows = this.db
            .prepare(
                `SELECT m.id,m.revision,m.scope,p.identity AS project,
      m.name,m.summary,m.tags,m.outdated,m.updated_at,substr(m.content,1,400) AS excerpt
      FROM memories m JOIN projects p ON p.id=m.project_id
      ${words.length ? "JOIN memories_fts ON memories_fts.rowid=m.rowid" : ""}
      WHERE ${where.join(" AND ")}
      ORDER BY ${words.length ? "bm25(memories_fts)," : ""}m.updated_at DESC,m.id
      LIMIT ? OFFSET ?`,
            )
            .all(...params, limit + 1, offset);
        return {
            items: rows.slice(0, limit).map(decode),
            next_offset: rows.length > limit ? offset + limit : null,
        };
    }

    projectLayers(errors) {
        const backup = /(?:\.backup-\d{4}-\d{2}-\d{2}|-backup-\d{8}-\d{6})$/i;
        const dirs = (path) =>
            readdirSync(this.filePath(path), { withFileTypes: true }).filter(
                (dir) => dir.isDirectory() && !backup.test(dir.name),
            );
        if (!existsSync(this.filePath("projects"))) return [];
        if (this.layout !== "pro")
            return dirs("projects").map((dir) => ({
                path: `projects/${dir.name}`,
                scope: "project",
                slug: dir.name,
                key: `legacy:${dir.name}`,
            }));
        // Pro : projects/<projet>/ ou projects/<groupe>/<projet>/, nomme d'apres le depot.
        const found = [];
        this.groups = new Set();
        for (const dir of dirs("projects")) {
            const path = `projects/${dir.name}`;
            const entries = readdirSync(this.filePath(path), {
                withFileTypes: true,
            });
            const group =
                !entries.some((e) => e.isFile() && e.name.endsWith(".md")) &&
                entries.some((e) => e.isDirectory());
            if (!group) found.push({ path, slug: dir.name, leaf: dir.name });
            else {
                this.groups.add(dir.name);
                for (const sub of dirs(path))
                    found.push({
                        path: `${path}/${sub.name}`,
                        slug: `${dir.name}/${sub.name}`,
                        leaf: sub.name,
                    });
            }
        }
        const layers = [];
        for (const layer of found) {
            if (found.filter((other) => other.leaf === layer.leaf).length > 1) {
                errors.push({
                    path: layer.path,
                    error: `PROJECT_NAME_CONFLICT: several folders are named ${layer.leaf}`,
                });
                continue;
            }
            layers.push({ ...layer, scope: "project", key: `pro:${layer.leaf}` });
        }
        return layers;
    }

    sources(errors = []) {
        const layers = [
            { path: "global", scope: "global", slug: "", key: "global" },
        ];
        if (this.layout === "pro") {
            const key = `user:${this.identity}`;
            layers.push({
                path: `users/${this.identity}`,
                scope: "project",
                slug: key,
                key,
            });
        }
        try {
            layers.push(...this.projectLayers(errors));
        } catch (error) {
            errors.push({ path: "projects", error: error.message });
        }
        this.layers = layers;
        const sources = [];
        for (const layer of layers) {
            let files;
            try {
                const path = this.filePath(layer.path);
                if (!existsSync(path)) continue;
                files = readdirSync(path, { withFileTypes: true });
            } catch (error) {
                errors.push({ path: layer.path, error: error.message });
                continue;
            }
            const names = new Set(files.map((file) => file.name));
            for (const file of files) {
                if (
                    !file.isFile() ||
                    !file.name.endsWith(".md") ||
                    file.name === "MEMORY.md"
                )
                    continue;
                // OneDrive/Teams suffixe la copie de conflit du nom du poste (majuscules).
                const copy = file.name.match(
                    /^(.+)-([A-Za-z0-9]*[A-Z][A-Za-z0-9]*)\.md$/,
                );
                if (copy && names.has(`${copy[1]}.md`)) {
                    errors.push({
                        path: `${layer.path}/${copy[1]}.md`,
                        error: `SYNC_CONFLICT_COPY: merge ${layer.path}/${file.name} into ${copy[1]}.md, then delete the copy`,
                    });
                    continue;
                }
                const sourcePath = `${layer.path}/${file.name}`;
                try {
                    const raw = readFileSync(this.filePath(sourcePath), "utf8");
                    const data = parseMarkdown(raw, basename(file.name, ".md"));
                    validate(data);
                    sources.push({ ...layer, sourcePath, raw, data });
                } catch (error) {
                    errors.push({ path: sourcePath, error: error.message });
                }
            }
        }
        return sources;
    }

    sync() {
        return this.transaction(() => {
            const errors = [];
            const sources = this.sources(errors);
            let inserted = 0;
            let updated = 0;
            let unchanged = 0;
            let removed = 0;
            if (this.layout === "pro") {
                // La base pro n'est qu'un cache : un fichier disparu du store commun en sort.
                const seen = new Set(sources.map((source) => source.sourcePath));
                for (const row of this.db
                    .prepare(
                        "SELECT id,source_path FROM memories WHERE revision=mirror_revision",
                    )
                    .all()) {
                    if (
                        seen.has(row.source_path) ||
                        blockedBy(row.source_path, errors) ||
                        existsSync(this.filePath(row.source_path))
                    )
                        continue;
                    this.db.prepare("DELETE FROM memories WHERE id=?").run(row.id);
                    removed++;
                }
                for (const layer of this.layers)
                    if (layer.scope === "project")
                        this.db
                            .prepare("UPDATE projects SET slug=? WHERE identity=?")
                            .run(layer.slug, layer.key);
            }
            for (const source of sources) {
                // Copie de conflit a fusionner : l'original sera relu une fois la copie supprimee.
                if (blockedBy(source.sourcePath, errors)) continue;
                this.db.exec("SAVEPOINT memory_sync");
                try {
                    const { data, raw, sourcePath } = source;
                    const existing = this.db
                        .prepare("SELECT * FROM memories WHERE source_path=?")
                        .get(sourcePath);
                    if (
                        existing?.source_hash === hash(raw) ||
                        (existing &&
                            existing.revision !== existing.mirror_revision &&
                            raw === this.render(existing))
                    ) {
                        unchanged++;
                        this.db.exec("RELEASE memory_sync");
                        continue;
                    }
                    const projectId =
                        source.scope === "global"
                            ? ""
                            : this.project({
                                  key: source.key,
                                  slug: source.slug,
                              }).id;
                    let memory;
                    let remote = false;
                    if (existing) {
                        if (existing.revision !== existing.mirror_revision)
                            fail(`MIRROR_CONFLICT: ${sourcePath}`);
                        if (
                            data.markdown_id &&
                            data.markdown_id !== existing.id
                        )
                            fail(`Memory ID mismatch: ${sourcePath}`);
                        if (
                            data.markdown_id &&
                            data.markdown_revision < existing.mirror_revision
                        ) {
                            fail(
                                `MIRROR_CONFLICT: stale Markdown revision in ${sourcePath}`,
                            );
                        }
                        // Revision plus recente : ecrite par un autre poste, reprise telle quelle.
                        remote =
                            Boolean(data.markdown_id) &&
                            data.markdown_revision > existing.mirror_revision;
                        const {
                            name,
                            markdown_id,
                            markdown_revision,
                            markdown_created_at,
                            markdown_updated_at,
                            ...patch
                        } = data;
                        memory = this.update(
                            existing.id,
                            existing.revision,
                            patch,
                            projectId,
                            remote
                                ? {
                                      revision: markdown_revision,
                                      updated_at:
                                          markdown_updated_at ?? undefined,
                                  }
                                : {},
                        );
                        updated++;
                    } else {
                        const {
                            markdown_id,
                            markdown_revision,
                            markdown_created_at,
                            markdown_updated_at,
                            ...fields
                        } = data;
                        memory = this.insert(
                            { ...fields, scope: source.scope },
                            projectId,
                            {
                                id: data.markdown_id ?? undefined,
                                revision: data.markdown_revision,
                                created_at:
                                    data.markdown_created_at ?? undefined,
                                updated_at:
                                    data.markdown_updated_at ?? undefined,
                            },
                        );
                        inserted++;
                    }
                    if (memory.source_path !== sourcePath)
                        fail(`Memory path mismatch: ${sourcePath}`);
                    this.db
                        .prepare(
                            `UPDATE memories SET source_hash=?,source_markdown=?,
          mirror_revision=CASE WHEN ? THEN mirror_revision ELSE revision END WHERE id=?`,
                        )
                        .run(
                            hash(raw),
                            raw,
                            (existing && !remote) || !data.markdown_id ? 1 : 0,
                            memory.id,
                        );
                    this.db.exec("RELEASE memory_sync");
                } catch (error) {
                    if (fatalSqlite(error)) throw error;
                    this.db.exec(
                        "ROLLBACK TO memory_sync; RELEASE memory_sync",
                    );
                    errors.push({
                        path: source.sourcePath,
                        error: error.message,
                    });
                }
            }
            return {
                inserted,
                updated,
                unchanged,
                ...(removed ? { removed } : {}),
                ...(errors.length ? { errors } : {}),
            };
        });
    }

    atomicWrite(sourcePath, text) {
        const path = this.filePath(sourcePath);
        mkdirSync(dirname(path), { recursive: true });
        const temp = this.filePath(`${sourcePath}.${randomUUID()}.tmp`);
        writeFileSync(temp, text, {
            encoding: "utf8",
            flag: "wx",
            mode: 0o600,
        });
        try {
            renameSync(temp, path);
        } catch (error) {
            // Windows refuse de remplacer un fichier ouvert sans partage de suppression
            // (editeur, outil de lecture d'un agent) ; l'ecriture directe reste permise.
            if (error.code !== "EPERM" || !existsSync(path)) throw error;
            // Contrairement au rename, l'ecriture directe suivrait un lien : le refuser.
            if (lstatSync(path).isSymbolicLink())
                fail("Linked memory paths are not supported");
            const fd = openSync(
                path,
                fsConstants.O_WRONLY | (fsConstants.O_NOFOLLOW ?? 0),
            );
            try {
                const stat = fstatSync(fd);
                if (!stat.isFile() || stat.nlink !== 1)
                    fail("Linked memory paths are not supported");
                ftruncateSync(fd);
                writeSync(fd, text, 0, "utf8");
            } finally {
                closeSync(fd);
            }
        } finally {
            if (existsSync(temp)) unlinkSync(temp);
        }
    }

    render(row) {
        const memory = decode(row);
        return (
            "---\n" +
            `name: ${JSON.stringify(memory.name)}\n` +
            `description: ${JSON.stringify(memory.summary)}\n` +
            `metadata:\n  type: ${JSON.stringify(memory.type)}\n` +
            `id: ${JSON.stringify(memory.id)}\nrevision: ${memory.revision}\n` +
            `tags: ${JSON.stringify(memory.tags)}\noutdated: ${memory.outdated}\n` +
            `created_at: ${JSON.stringify(memory.created_at)}\n` +
            `updated_at: ${JSON.stringify(memory.updated_at)}\n` +
            `verified_at: ${JSON.stringify(memory.verified_at)}\n` +
            `commit_sha: ${JSON.stringify(memory.commit_sha)}\n---\n${memory.content}`
        );
    }

    flush({ blocked = [] } = {}) {
        return this.transaction(() => {
            const pending = this.db
                .prepare(
                    "SELECT * FROM memories WHERE revision<>mirror_revision",
                )
                .all();
            const errors = [];
            const layers = new Set();
            let mirrored = 0;
            for (const row of pending) {
                if (blockedBy(row.source_path, blocked)) continue;
                try {
                const path = this.filePath(row.source_path);
                const currentHash = existsSync(path)
                    ? hash(readFileSync(path, "utf8"))
                    : null;
                // Un fichier deja exporte peut survivre a un echec ulterieur d'index.
                if (
                    currentHash !== row.source_hash &&
                    currentHash !== hash(this.render(row))
                ) {
                    fail(`MIRROR_CONFLICT: ${row.source_path}`);
                }
                const raw = this.render(row);
                this.atomicWrite(row.source_path, raw);
                this.db
                    .prepare(
                        `UPDATE memories SET source_hash=?,source_markdown=?,mirror_revision=revision
          WHERE id=?`,
                    )
                    .run(hash(raw), raw, row.id);
                layers.add(dirname(row.source_path));
                mirrored++;
                } catch (error) {
                    if (fatalSqlite(error)) throw error;
                    errors.push({ path: row.source_path, error: error.message });
                }
            }
            for (const layer of layers) {
                try {
                const rows = this.db
                    .prepare(
                        "SELECT name,summary,source_path FROM memories WHERE outdated=0 ORDER BY name",
                    )
                    .all()
                    .filter((row) => dirname(row.source_path) === layer);
                // Restent dans l'index : une fiche ecartee par le sync, et un renvoi vers un
                // autre dossier, car d'autres agents ne lisent que l'index.
                const indexPath = this.filePath(`${layer}/MEMORY.md`);
                const listed = new Set(rows.map((row) => basename(row.source_path)));
                const kept = existsSync(indexPath)
                    ? readFileSync(indexPath, "utf8")
                          .split(/\r?\n/)
                          .filter((line) => {
                              const target = line.match(/^- \[[^\]]*\]\(([^)]+\.md)\)/)?.[1];
                              if (target === undefined) return false;
                              if (target.includes("/"))
                                  return !target.startsWith("./");
                              return (
                                  !listed.has(target) &&
                                  blocked.some((issue) => issue.path === `${layer}/${target}`)
                              );
                          })
                    : [];
                const index =
                    "# Memory index\n\n" +
                    [
                        ...rows.map(
                            (row) =>
                                `- [${row.name}](${basename(row.source_path)}) — ${row.summary.replace(/[\r\n]+/g, " ")}`,
                        ),
                        ...kept,
                    ].join("\n") +
                    "\n";
                this.atomicWrite(`${layer}/MEMORY.md`, index);
                } catch (error) {
                    if (fatalSqlite(error)) throw error;
                    for (const row of pending.filter((item) => dirname(item.source_path) === layer)) {
                        this.db.prepare("UPDATE memories SET mirror_revision=? WHERE id=?").run(row.mirror_revision, row.id);
                    }
                    errors.push({ path: `${layer}/MEMORY.md`, error: error.message });
                }
            }
            return { mirrored, ...(errors.length ? { errors } : {}) };
        });
    }

    async backup() {
        // A cote de la base : jamais de copie SQLite dans un store synchronise hors du sien.
        const directory = join(dirname(this.dbPath), "backups");
        if (this.dbInRoot) this.filePath(relative(this.root, directory));
        mkdirSync(directory, { recursive: true });
        const path = join(
            directory,
            `memory-${now().replace(/[:.]/g, "-")}-${randomUUID()}.sqlite3`,
        );
        const { backup } = await import("node:sqlite");
        await backup(this.db, path);
        return { backup: path };
    }
}

async function main() {
    const [command, ...args] = process.argv.slice(2);
    if (!command || command === "--help") {
        console.log(
            "node scripts/memory.mjs <status|sync|search|get|insert|update|backup> --root ABSOLUTE_PATH\n" +
                "  [--project ABSOLUTE_PATH] [--read-only] [--query TEXT] [--limit N] [--offset N]\n" +
                "  [--tag TAG] [--include-outdated] [--id ID] [--revision N] [--input JSON_FILE|-]\n" +
                "  [--db ABSOLUTE_PATH] [--layout personal|pro]\n" +
                "Writes read JSON from --input (stdin by default); output is JSON.",
        );
        return;
    }
    const options = {};
    const flags = new Set(["read-only", "include-outdated"]);
    const values = new Set([
        "root",
        "project",
        "query",
        "limit",
        "offset",
        "tag",
        "id",
        "revision",
        "input",
        "db",
        "layout",
    ]);
    for (let i = 0; i < args.length; i++) {
        const key = args[i].slice(2);
        if (
            !args[i].startsWith("--") ||
            (!flags.has(key) && !values.has(key)) ||
            key in options
        )
            fail("Invalid arguments");
        if (flags.has(key)) options[key] = true;
        else {
            if (args[i + 1] === undefined || args[i + 1].startsWith("--"))
                fail(`Missing --${key} value`);
            options[key] = args[++i];
        }
    }
    if (!options.root || !isAbsolute(options.root))
        fail("--root must be an absolute path");
    if (
        ![
            "status",
            "sync",
            "search",
            "get",
            "insert",
            "update",
            "backup",
        ].includes(command)
    )
        fail("Unknown command");
    if (
        options["read-only"] &&
        ["sync", "insert", "update", "backup"].includes(command)
    )
        fail("Writes are forbidden in read-only mode");
    if (command === "status") {
        const { DatabaseSync } = await sqliteRuntime();
        const db = new DatabaseSync(":memory:");
        try {
            db.exec("CREATE VIRTUAL TABLE probe USING fts5(content)");
        } finally {
            db.close();
        }
        console.log(
            JSON.stringify({
                backend: "sqlite",
                root: options.root,
                layout: options.layout ?? "personal",
                database_exists: existsSync(
                    options.db ?? join(options.root, "memory.sqlite3"),
                ),
            }),
        );
        return;
    }
    const store = await MemoryStore.open(options.root, {
        readOnly: Boolean(options["read-only"]) || ["search", "get"].includes(command),
        db: options.db,
        layout: options.layout,
    });
    try {
        let synced;
        if (["sync", "insert", "update"].includes(command))
            synced = store.sync();
        let projectId = "";
        if (options.project) {
            if (!isAbsolute(options.project))
                fail("--project must be an absolute path");
            let identity = projectIdentity(options.project);
            if (store.layout === "pro") {
                const key = `pro:${proProjectName(identity)}`;
                if (store.groups?.has(key.slice(4)))
                    fail(`PROJECT_NAME_CONFLICT: ${key.slice(4)} is a group folder`);
                identity = {
                    key,
                    slug:
                        store.layers?.find((layer) => layer.key === key)?.slug ??
                        key.slice(4),
                };
            }
            projectId =
                store.project(identity, ["sync", "insert", "update"].includes(command))
                    ?.id ?? "__unknown__";
        }
        let result;
        if (command === "sync") {
            const flushed = store.flush({ blocked: synced.errors });
            result = { ...synced, ...flushed };
            const errors = [...(synced.errors ?? []), ...(flushed.errors ?? [])];
            if (errors.length) result.errors = errors;
        }
        if (command === "backup") result = await store.backup();
        if (command === "search")
            result = store.search({
                projectId,
                query: options.query ?? "",
                limit: Number(options.limit ?? 10),
                offset: Number(options.offset ?? 0),
                tag: options.tag,
                includeOutdated: Boolean(options["include-outdated"]),
            });
        if (command === "get") result = store.get(options.id, projectId);
        if (["insert", "update"].includes(command)) {
            const input = JSON.parse(
                readFileSync(
                    !options.input || options.input === "-" ? 0 : options.input,
                    "utf8",
                ),
            );
            result = store.transaction(() => {
                if (command === "insert" && input.scope === "user") {
                    if (store.layout !== "pro")
                        fail("The user scope requires the pro layout");
                    input.scope = "project";
                    projectId = store.userProject().id;
                }
                const memory = command === "insert"
                    ? store.insert(input, projectId)
                    : store.update(
                          options.id,
                          Number(options.revision),
                          input,
                          projectId,
                      );
                if (blockedBy(memory.source_path, synced.errors ?? [])) fail(`SYNC_BLOCKED: ${memory.source_path}`);
                return memory;
            });
            try {
                const flushed = store.flush({ blocked: synced.errors });
                const warnings = [...(synced.errors ?? []), ...(flushed.errors ?? [])];
                if (warnings.length) result.warnings = warnings;
                const row = store.db.prepare("SELECT revision,mirror_revision FROM memories WHERE id=?").get(result.id);
                if (row.revision !== row.mirror_revision) result.mirror_pending = true;
            } catch (error) {
                fail(`SQLITE_COMMITTED_MIRROR_PENDING: ${error.message}`);
            }
        }
        console.log(JSON.stringify(result));
    } finally {
        store.close();
    }
}

if (
    process.argv[1] &&
    resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
    main().catch((error) => {
        console.error(JSON.stringify({ error: error.message }));
        process.exitCode = 1;
    });
}
