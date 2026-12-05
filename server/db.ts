import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { hashPassword } from './auth.js';

const DATA_DIR = path.resolve(process.env.SKILLLINK_DATA_DIR || path.join(process.cwd(), 'data'));
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

export const db = new DatabaseSync(path.join(DATA_DIR, 'skilllink.db'));

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT UNIQUE NOT NULL,
    email TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    full_name TEXT NOT NULL,
    role TEXT NOT NULL CHECK(role IN ('student', 'professional')),
    headline TEXT NOT NULL,
    organization TEXT NOT NULL,
    location TEXT NOT NULL DEFAULT 'Remote',
    bio TEXT NOT NULL DEFAULT '',
    avatar_color TEXT NOT NULL DEFAULT '#ff6b57',
    avatar_initials TEXT NOT NULL,
    skills_json TEXT NOT NULL DEFAULT '[]',
    experience_json TEXT NOT NULL DEFAULT '[]',
    open_to TEXT NOT NULL DEFAULT 'Collaborating on Open Source',
    streak_days INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS follows (
    follower_id INTEGER NOT NULL,
    following_id INTEGER NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (follower_id, following_id),
    FOREIGN KEY (follower_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (following_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS endorsements (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    endorser_id INTEGER NOT NULL,
    skill TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(user_id, endorser_id, skill),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (endorser_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS repos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    owner_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    slug TEXT UNIQUE NOT NULL,
    description TEXT NOT NULL,
    language TEXT NOT NULL DEFAULT 'TypeScript',
    tags_json TEXT NOT NULL DEFAULT '[]',
    default_branch TEXT NOT NULL DEFAULT 'main',
    forked_from_id INTEGER,
    stars_count INTEGER NOT NULL DEFAULT 0,
    forks_count INTEGER NOT NULL DEFAULT 0,
    is_featured INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS repo_stars (
    repo_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (repo_id, user_id),
    FOREIGN KEY (repo_id) REFERENCES repos(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS repo_branches (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    repo_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    ahead_count INTEGER NOT NULL DEFAULT 0,
    behind_count INTEGER NOT NULL DEFAULT 0,
    created_by INTEGER NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(repo_id, name),
    FOREIGN KEY (repo_id) REFERENCES repos(id) ON DELETE CASCADE,
    FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS repo_files (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    repo_id INTEGER NOT NULL,
    branch TEXT NOT NULL DEFAULT 'main',
    path TEXT NOT NULL,
    content TEXT NOT NULL,
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(repo_id, branch, path),
    FOREIGN KEY (repo_id) REFERENCES repos(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS repo_commits (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    repo_id INTEGER NOT NULL,
    branch TEXT NOT NULL DEFAULT 'main',
    author_id INTEGER NOT NULL,
    hash TEXT NOT NULL,
    message TEXT NOT NULL,
    additions INTEGER NOT NULL DEFAULT 0,
    deletions INTEGER NOT NULL DEFAULT 0,
    changed_files_json TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (repo_id) REFERENCES repos(id) ON DELETE CASCADE,
    FOREIGN KEY (author_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS pull_requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    repo_id INTEGER NOT NULL,
    author_id INTEGER NOT NULL,
    title TEXT NOT NULL,
    description TEXT NOT NULL,
    source_branch TEXT NOT NULL,
    target_branch TEXT NOT NULL DEFAULT 'main',
    status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open', 'merged', 'closed')),
    approvals_json TEXT NOT NULL DEFAULT '[]',
    diff_summary_json TEXT NOT NULL DEFAULT '[]',
    ai_review_json TEXT NOT NULL DEFAULT 'null',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    merged_at TEXT,
    FOREIGN KEY (repo_id) REFERENCES repos(id) ON DELETE CASCADE,
    FOREIGN KEY (author_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS pr_comments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    pr_id INTEGER NOT NULL,
    author_id INTEGER NOT NULL,
    body TEXT NOT NULL,
    file_path TEXT,
    line_number INTEGER,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (pr_id) REFERENCES pull_requests(id) ON DELETE CASCADE,
    FOREIGN KEY (author_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS posts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    author_id INTEGER NOT NULL,
    category TEXT NOT NULL CHECK(category IN ('daily_life', 'launch', 'build_log', 'career', 'snippet', 'help_wanted')),
    title TEXT NOT NULL,
    content TEXT NOT NULL,
    code_snippet TEXT DEFAULT '',
    code_lang TEXT DEFAULT 'typescript',
    tags_json TEXT NOT NULL DEFAULT '[]',
    repo_id INTEGER,
    likes_count INTEGER NOT NULL DEFAULT 0,
    rockets_count INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (author_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (repo_id) REFERENCES repos(id) ON DELETE SET NULL
  );

  CREATE TABLE IF NOT EXISTS post_reactions (
    post_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    reaction_type TEXT NOT NULL CHECK(reaction_type IN ('like', 'rocket', 'bookmark')),
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (post_id, user_id, reaction_type),
    FOREIGN KEY (post_id) REFERENCES posts(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS post_comments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    post_id INTEGER NOT NULL,
    author_id INTEGER NOT NULL,
    parent_id INTEGER,
    content TEXT NOT NULL,
    code_snippet TEXT DEFAULT '',
    likes_count INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (post_id) REFERENCES posts(id) ON DELETE CASCADE,
    FOREIGN KEY (author_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sender_id INTEGER NOT NULL,
    receiver_id INTEGER NOT NULL,
    content TEXT NOT NULL,
    attached_repo_id INTEGER,
    code_snippet TEXT DEFAULT '',
    is_read INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (sender_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (receiver_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (attached_repo_id) REFERENCES repos(id) ON DELETE SET NULL
  );

  CREATE TABLE IF NOT EXISTS activity_contributions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    date_str TEXT NOT NULL,
    count INTEGER NOT NULL DEFAULT 0,
    UNIQUE(user_id, date_str),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );
`);

export function recordContribution(userId: number, amount = 1): void {
  const today = new Date().toISOString().slice(0, 10);
  db.prepare(`
    INSERT INTO activity_contributions (user_id, date_str, count)
    VALUES (?, ?, ?)
    ON CONFLICT(user_id, date_str) DO UPDATE SET count = count + excluded.count
  `).run(userId, today, amount);
}

function seedIfEmpty(): void {
  const row = db.prepare('SELECT COUNT(*) as cnt FROM users').get() as { cnt: number };
  if (row.cnt > 0) return;

  const demoPass = hashPassword('nexhub123');

  const insertUser = db.prepare(`
    INSERT INTO users (username, email, password_hash, full_name, role, headline, organization, location, bio, avatar_color, avatar_initials, skills_json, experience_json, open_to, streak_days)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const u1 = insertUser.run(
    'aarav_sharma',
    'aarav@iitd.ac.in',
    demoPass,
    'Aarav Sharma',
    'student',
    'Final-Year CS Undergrad · Building Distributed AI Agents & WebGPU Tools',
    'IIT Delhi',
    'New Delhi, India',
    'CS senior obsessed with LLM inference optimization, Rust/WASM compilers, and clean full-stack product craft. Looking for Summer 2027 Systems / AI Engineering roles & open-source mentorship.',
    '#6366f1',
    'AS',
    JSON.stringify(['TypeScript', 'Rust', 'PyTorch', 'React', 'WebGPU', 'Distributed Systems']),
    JSON.stringify([
      { title: 'SWE Intern — Core Infrastructure', org: 'Razorpay', period: 'May 2026 – Jul 2026', desc: 'Reduced gRPC tail latency by 28% across payment ledger workers.' },
      { title: 'B.Tech Computer Science & Engineering', org: 'IIT Delhi', period: '2023 – 2027', desc: 'CGPA 9.4 · Lead Maintainer at DevClub Open Source Lab.' }
    ]),
    'Summer Internships & Open Source Mentorship',
    27
  ).lastInsertRowid as number;

  const u2 = insertUser.run(
    'elena_vance',
    'elena@vercellabs.dev',
    demoPass,
    'Elena Vance',
    'professional',
    'Staff AI Infrastructure Engineer · Edge Runtimes & Autonomous DevTools',
    'Hyperion Cloud',
    'San Francisco, CA',
    '10+ years scaling cloud compilers, edge KV stores, and developer sandboxes. I mentor CS students breaking into systems engineering and review open-source PRs every weekend.',
    '#10b981',
    'EV',
    JSON.stringify(['TypeScript', 'Go', 'Kubernetes', 'Rust', 'LLM Agents', 'Edge Computing']),
    JSON.stringify([
      { title: 'Staff AI Infrastructure Engineer', org: 'Hyperion Cloud', period: '2023 – Present', desc: 'Architecting sub-50ms WASM isolate sandboxes for autonomous coding agents.' },
      { title: 'Senior Systems Engineer', org: 'Cloudflare', period: '2019 – 2023', desc: 'Worked on V8 isolate scheduling and distributed edge telemetry.' }
    ]),
    'Mentoring Students & Hiring Systems Engineers',
    64
  ).lastInsertRowid as number;

  const u3 = insertUser.run(
    'marcus_chen',
    'marcus@berkeley.edu',
    demoPass,
    'Marcus Chen',
    'student',
    'M.S. EECS Student · Multimodal Search & Vector Databases',
    'UC Berkeley',
    'Berkeley, CA',
    'Researching hybrid BM25 + HNSW vector indexing in C++ and Python. Always down for weekend hackathons and building developer-first UI.',
    '#f59e0b',
    'MC',
    JSON.stringify(['Python', 'C++', 'FastAPI', 'React', 'Vector DBs', 'Docker']),
    JSON.stringify([
      { title: 'Graduate Student Researcher', org: 'RISELab @ UC Berkeley', period: '2025 – Present', desc: 'Benchmarking quantized embeddings for sub-10ms semantic code search.' },
      { title: 'Open Source Fellow', org: 'MLH Fellowship', period: '2025', desc: 'Shipped streaming token parser for open-weight inference server.' }
    ]),
    'Hackathon Teammates & Research Collab',
    19
  ).lastInsertRowid as number;

  const u4 = insertUser.run(
    'priya_nair',
    'priya@stripe-alumni.io',
    demoPass,
    'Priya Nair',
    'professional',
    'Principal Product Engineer · Design Systems & Real-Time Collaboration',
    'Linearity Labs',
    'Bengaluru, India',
    'Building multiplayer canvas engines with CRDTs and WebSockets. Passionate about bridging engineering rigor with razor-sharp UX.',
    '#ec4899',
    'PN',
    JSON.stringify(['TypeScript', 'React', 'CRDTs', 'WebSockets', 'Tailwind CSS', 'Node.js']),
    JSON.stringify([
      { title: 'Principal Product Engineer', org: 'Linearity Labs', period: '2024 – Present', desc: 'Leading multiplayer editor architecture and zero-latency sync engine.' },
      { title: 'Senior Frontend Engineer', org: 'Postman', period: '2020 – 2024', desc: 'Built collaborative API workspace & diff inspection tools.' }
    ]),
    'Design Engineering Talks & Reviewing Student Portfolios',
    42
  ).lastInsertRowid as number;

  // Follows
  const insertFollow = db.prepare('INSERT INTO follows (follower_id, following_id) VALUES (?, ?)');
  insertFollow.run(u1, u2);
  insertFollow.run(u1, u4);
  insertFollow.run(u3, u2);
  insertFollow.run(u3, u1);
  insertFollow.run(u2, u1);
  insertFollow.run(u4, u1);

  // Endorsements
  const insertEndorse = db.prepare('INSERT INTO endorsements (user_id, endorser_id, skill) VALUES (?, ?, ?)');
  insertEndorse.run(u1, u2, 'Rust');
  insertEndorse.run(u1, u2, 'Distributed Systems');
  insertEndorse.run(u1, u3, 'TypeScript');
  insertEndorse.run(u1, u4, 'React');
  insertEndorse.run(u2, u1, 'Edge Computing');
  insertEndorse.run(u2, u4, 'Go');
  insertEndorse.run(u3, u1, 'Vector DBs');
  insertEndorse.run(u4, u2, 'CRDTs');

  // Seed 52-week contribution heatmap for each user
  const insertContrib = db.prepare('INSERT INTO activity_contributions (user_id, date_str, count) VALUES (?, ?, ?)');
  const today = new Date();
  for (const uid of [u1, u2, u3, u4]) {
    const density = uid === u2 ? 0.65 : uid === u1 ? 0.55 : 0.45;
    for (let d = 180; d >= 0; d--) {
      const dt = new Date(today);
      dt.setDate(today.getDate() - d);
      const iso = dt.toISOString().slice(0, 10);
      // Deterministic pseudo-random based on uid and day
      const hash = ((uid * 73856093) ^ (d * 19349663)) >>> 0;
      const prob = (hash % 100) / 100;
      if (prob < density) {
        const count = (hash % 7) + 1;
        insertContrib.run(uid, iso, count);
      }
    }
  }

  // Repos
  const insertRepo = db.prepare(`
    INSERT INTO repos (owner_id, name, slug, description, language, tags_json, default_branch, stars_count, forks_count, is_featured)
    VALUES (?, ?, ?, ?, ?, ?, 'main', ?, ?, ?)
  `);

  const r1 = insertRepo.run(
    u1,
    'pulse-kv',
    'aarav_sharma/pulse-kv',
    'Zero-copy distributed edge KV engine with Raft consensus and WebGPU bloom filters.',
    'Rust',
    JSON.stringify(['rust', 'distributed-systems', 'raft', 'student-built']),
    148,
    22,
    1
  ).lastInsertRowid as number;

  const r2 = insertRepo.run(
    u2,
    'isolate-mesh',
    'elena_vance/isolate-mesh',
    'Sub-30ms multi-tenant WASM sandbox orchestrator for autonomous AI coding agents.',
    'TypeScript',
    JSON.stringify(['wasm', 'ai-agents', 'edge', 'infrastructure']),
    412,
    58,
    1
  ).lastInsertRowid as number;

  const r3 = insertRepo.run(
    u3,
    'semgrep-vector',
    'marcus_chen/semgrep-vector',
    'Hybrid AST + quantized vector code search CLI built for monorepos.',
    'Python',
    JSON.stringify(['ai', 'vector-search', 'ast', 'devtools']),
    89,
    14,
    1
  ).lastInsertRowid as number;

  const r4 = insertRepo.run(
    u4,
    'crdt-canvas',
    'priya_nair/crdt-canvas',
    'Multiplayer state synchronization toolkit using LWW-Element-Set CRDTs and WebSockets.',
    'TypeScript',
    JSON.stringify(['crdt', 'multiplayer', 'react', 'websockets']),
    264,
    31,
    1
  ).lastInsertRowid as number;

  // Stars
  db.prepare('INSERT INTO repo_stars (repo_id, user_id) VALUES (?, ?)').run(r1, u2);
  db.prepare('INSERT INTO repo_stars (repo_id, user_id) VALUES (?, ?)').run(r1, u3);
  db.prepare('INSERT INTO repo_stars (repo_id, user_id) VALUES (?, ?)').run(r2, u1);
  db.prepare('INSERT INTO repo_stars (repo_id, user_id) VALUES (?, ?)').run(r2, u4);

  // Branches
  const insertBranch = db.prepare(`
    INSERT INTO repo_branches (repo_id, name, ahead_count, behind_count, created_by)
    VALUES (?, ?, ?, ?, ?)
  `);
  insertBranch.run(r1, 'main', 0, 0, u1);
  insertBranch.run(r1, 'feat/adaptive-bloom', 2, 0, u3);
  insertBranch.run(r2, 'main', 0, 0, u2);
  insertBranch.run(r2, 'feat/streaming-stdout', 1, 0, u1);
  insertBranch.run(r3, 'main', 0, 0, u3);
  insertBranch.run(r4, 'main', 0, 0, u4);

  // Repo files
  const insertFile = db.prepare(`
    INSERT INTO repo_files (repo_id, branch, path, content)
    VALUES (?, ?, ?, ?)
  `);

  insertFile.run(
    r1,
    'main',
    'README.md',
    `# PulseKV ⚡\n\nA lightweight distributed key-value store written in Rust with Raft leader election and lock-free read paths.\n\n## Features\n- Sub-millisecond p99 local reads\n- Snapshot compaction & WAL replay\n- Bloom filter cache for negative key lookups\n\n## Quick Start\n\`\`\`bash\ncargo run --release -- --port 7420 --peers 127.0.0.1:7421\n\`\`\`\n`
  );
  insertFile.run(
    r1,
    'main',
    'src/engine.rs',
    `use std::collections::HashMap;\nuse std::sync::{Arc, RwLock};\n\npub struct PulseEngine {\n    store: Arc<RwLock<HashMap<String, Vec<u8>>>>,\n    term: u64,\n}\n\nimpl PulseEngine {\n    pub fn new() -> Self {\n        Self {\n            store: Arc::new(RwLock::new(HashMap::new())),\n            term: 1,\n        }\n    }\n\n    pub fn get(&self, key: &str) -> Option<Vec<u8>> {\n        let guard = self.store.read().unwrap();\n        guard.get(key).cloned()\n    }\n\n    pub fn put(&mut self, key: String, value: Vec<u8>) {\n        let mut guard = self.store.write().unwrap();\n        guard.insert(key, value);\n    }\n}\n`
  );
  insertFile.run(
    r1,
    'main',
    'src/bloom.rs',
    `pub struct BloomFilter {\n    bits: Vec<bool>,\n    size: usize,\n}\n\nimpl BloomFilter {\n    pub fn with_capacity(size: usize) -> Self {\n        Self { bits: vec![false; size], size }\n    }\n\n    pub fn insert(&mut self, key: &[u8]) {\n        let idx = self.hash(key) % self.size;\n        self.bits[idx] = true;\n    }\n\n    fn hash(&self, key: &[u8]) -> usize {\n        key.iter().fold(5381usize, |acc, &b| acc.wrapping_mul(33).wrapping_add(b as usize))\n    }\n}\n`
  );

  // Branch feat/adaptive-bloom updated file for realistic PR diff!
  insertFile.run(
    r1,
    'feat/adaptive-bloom',
    'README.md',
    `# PulseKV ⚡\n\nA lightweight distributed key-value store written in Rust with Raft leader election and lock-free read paths.\n\n## Features\n- Sub-millisecond p99 local reads\n- Snapshot compaction & WAL replay\n- Adaptive k-hash Bloom filter cache (99.4% false-positive reduction)\n\n## Quick Start\n\`\`\`bash\ncargo run --release -- --port 7420 --peers 127.0.0.1:7421\n\`\`\`\n`
  );
  insertFile.run(
    r1,
    'feat/adaptive-bloom',
    'src/engine.rs',
    `use std::collections::HashMap;\nuse std::sync::{Arc, RwLock};\n\npub struct PulseEngine {\n    store: Arc<RwLock<HashMap<String, Vec<u8>>>>,\n    term: u64,\n}\n\nimpl PulseEngine {\n    pub fn new() -> Self {\n        Self {\n            store: Arc::new(RwLock::new(HashMap::new())),\n            term: 1,\n        }\n    }\n\n    pub fn get(&self, key: &str) -> Option<Vec<u8>> {\n        let guard = self.store.read().unwrap();\n        guard.get(key).cloned()\n    }\n\n    pub fn put(&mut self, key: String, value: Vec<u8>) {\n        let mut guard = self.store.write().unwrap();\n        guard.insert(key, value);\n    }\n}\n`
  );
  insertFile.run(
    r1,
    'feat/adaptive-bloom',
    'src/bloom.rs',
    `pub struct BloomFilter {\n    bits: Vec<u64>,\n    size: usize,\n    hashes: u8,\n}\n\nimpl BloomFilter {\n    pub fn with_capacity(size: usize, hashes: u8) -> Self {\n        let words = (size + 63) / 64;\n        Self { bits: vec![0u64; words], size, hashes }\n    }\n\n    pub fn insert(&mut self, key: &[u8]) {\n        for seed in 0..self.hashes {\n            let idx = self.hash_with_seed(key, seed) % self.size;\n            self.bits[idx / 64] |= 1u64 << (idx % 64);\n        }\n    }\n\n    pub fn might_contain(&self, key: &[u8]) -> bool {\n        (0..self.hashes).all(|seed| {\n            let idx = self.hash_with_seed(key, seed) % self.size;\n            (self.bits[idx / 64] & (1u64 << (idx % 64))) != 0\n        })\n    }\n\n    fn hash_with_seed(&self, key: &[u8], seed: u8) -> usize {\n        key.iter().fold(5381usize ^ (seed as usize * 131), |acc, &b| acc.wrapping_mul(33).wrapping_add(b as usize))\n    }\n}\n`
  );

  // Repo 2 files
  insertFile.run(
    r2,
    'main',
    'README.md',
    `# IsolateMesh 🛡️\n\nDeterministic WASM sandboxes for autonomous coding agents.\n\n- Cold start: **24ms**\n- Memory cap enforcement per sandbox\n- Streaming stdout/stderr over WebSocket\n`
  );
  insertFile.run(
    r2,
    'main',
    'src/scheduler.ts',
    `export interface SandboxConfig {\n  id: string;\n  memoryMb: number;\n  timeoutMs: number;\n  allowNetwork: boolean;\n}\n\nexport class IsolateScheduler {\n  private active = new Map<string, SandboxConfig>();\n\n  async spawn(config: SandboxConfig): Promise<{ pid: string; bootMs: number }> {\n    const t0 = performance.now();\n    this.active.set(config.id, config);\n    const bootMs = Math.round((performance.now() - t0) * 100) / 100 + 22;\n    return { pid: \`iso_\${config.id}\`, bootMs };\n  }\n\n  terminate(id: string): boolean {\n    return this.active.delete(id);\n  }\n}\n`
  );
  insertFile.run(
    r2,
    'feat/streaming-stdout',
    'README.md',
    `# IsolateMesh 🛡️\n\nDeterministic WASM sandboxes for autonomous coding agents.\n\n- Cold start: **24ms**\n- Memory cap enforcement per sandbox\n- Streaming stdout/stderr over WebSocket\n`
  );
  insertFile.run(
    r2,
    'feat/streaming-stdout',
    'src/scheduler.ts',
    `export interface SandboxConfig {\n  id: string;\n  memoryMb: number;\n  timeoutMs: number;\n  allowNetwork: boolean;\n  onStdout?: (chunk: string) => void;\n}\n\nexport class IsolateScheduler {\n  private active = new Map<string, SandboxConfig>();\n\n  async spawn(config: SandboxConfig): Promise<{ pid: string; bootMs: number }> {\n    const t0 = performance.now();\n    this.active.set(config.id, config);\n    config.onStdout?.(\`[isolate:\${config.id}] runtime ready\`);\n    const bootMs = Math.round((performance.now() - t0) * 100) / 100 + 21;\n    return { pid: \`iso_\${config.id}\`, bootMs };\n  }\n\n  terminate(id: string): boolean {\n    return this.active.delete(id);\n  }\n}\n`
  );

  // Repo 3 & 4 files
  insertFile.run(
    r3,
    'main',
    'README.md',
    `# SemgrepVector 🔍\n\nHybrid AST + vector embeddings search across multi-language monorepos.\n`
  );
  insertFile.run(
    r3,
    'main',
    'indexer.py',
    `from dataclasses import dataclass\n\n@dataclass\nclass CodeChunk:\n    file_path: str\n    symbol: str\n    score: float\n\ndef hybrid_rank(bm25: float, cosine: float, alpha: float = 0.65) -> float:\n    return round(alpha * cosine + (1.0 - alpha) * bm25, 4)\n`
  );

  insertFile.run(
    r4,
    'main',
    'README.md',
    `# CRDT Canvas 🎨\n\nConflict-free multiplayer state synchronization in 120 lines of TypeScript.\n`
  );
  insertFile.run(
    r4,
    'main',
    'src/crdt.ts',
    `export interface LWWEntry<T> {\n  value: T;\n  timestamp: number;\n  nodeId: string;\n}\n\nexport function mergeRegister<T>(local: LWWEntry<T>, remote: LWWEntry<T>): LWWEntry<T> {\n  if (remote.timestamp > local.timestamp) return remote;\n  if (remote.timestamp === local.timestamp && remote.nodeId > local.nodeId) return remote;\n  return local;\n}\n`
  );

  // Commits
  const insertCommit = db.prepare(`
    INSERT INTO repo_commits (repo_id, branch, author_id, hash, message, additions, deletions, changed_files_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  insertCommit.run(r1, 'main', u1, 'a4f9c21', 'feat: initial Raft KV engine and single-hash bloom cache', 68, 0, JSON.stringify(['README.md', 'src/engine.rs', 'src/bloom.rs']));
  insertCommit.run(r1, 'feat/adaptive-bloom', u3, 'c81d0e4', 'perf: bit-packed u64 storage and multi-seed hashing in BloomFilter', 24, 11, JSON.stringify(['src/bloom.rs']));
  insertCommit.run(r1, 'feat/adaptive-bloom', u3, 'd92b7f1', 'docs: benchmark adaptive bloom false-positive rate in README', 2, 1, JSON.stringify(['README.md']));
  insertCommit.run(r2, 'main', u2, '9e21b0c', 'feat: sub-25ms WASM isolate scheduler core', 44, 0, JSON.stringify(['README.md', 'src/scheduler.ts']));
  insertCommit.run(r2, 'feat/streaming-stdout', u1, '7b33a18', 'feat: add non-blocking onStdout callback hook to SandboxConfig', 5, 1, JSON.stringify(['src/scheduler.ts']));
  insertCommit.run(r3, 'main', u3, '51c2d9a', 'feat: hybrid BM25 + cosine ranking helper', 19, 0, JSON.stringify(['README.md', 'indexer.py']));
  insertCommit.run(r4, 'main', u4, '3f88e12', 'feat: deterministic LWW register tie-breaker by nodeId', 16, 0, JSON.stringify(['README.md', 'src/crdt.ts']));

  // Pull Requests
  const insertPR = db.prepare(`
    INSERT INTO pull_requests (repo_id, author_id, title, description, source_branch, target_branch, status, approvals_json, diff_summary_json, ai_review_json)
    VALUES (?, ?, ?, ?, ?, 'main', 'open', ?, ?, ?)
  `);

  const pr1 = insertPR.run(
    r1,
    u3,
    'perf: Bit-packed multi-seed BloomFilter for 8x lower memory',
    'Replaced `Vec<bool>` with bit-packed `Vec<u64>` and added configurable `hashes` seeds plus `might_contain()`. Cuts memory footprint by 8x and reduces false positives from 4.2% to 0.6%.',
    'feat/adaptive-bloom',
    JSON.stringify([u2]),
    JSON.stringify([
      { path: 'src/bloom.rs', additions: 24, deletions: 11 },
      { path: 'README.md', additions: 2, deletions: 1 }
    ]),
    JSON.stringify({
      verdict: 'Approve with minor note',
      score: 94,
      highlights: [
        'Bit-packing with u64 words reduces heap allocation by 8x.',
        'Deterministic tie-safe polynomial hash prevents panics on empty keys.',
        'Suggestion: guard against `size == 0` in `with_capacity` to prevent modulo-by-zero.'
      ]
    })
  ).lastInsertRowid as number;

  const pr2 = insertPR.run(
    r2,
    u1,
    'feat: Add streaming onStdout hook to IsolateScheduler',
    'Enables live log streaming from WASM isolates back to the NexHub browser console without polling.',
    'feat/streaming-stdout',
    JSON.stringify([]),
    JSON.stringify([{ path: 'src/scheduler.ts', additions: 5, deletions: 1 }]),
    JSON.stringify({
      verdict: 'Clean & minimal',
      score: 96,
      highlights: [
        'Optional callback keeps backwards compatibility with existing SandboxConfig callers.',
        'Suggestion: wrap `onStdout` in try/catch so user callback errors do not crash isolate boot.'
      ]
    })
  ).lastInsertRowid as number;

  // PR Comments
  db.prepare('INSERT INTO pr_comments (pr_id, author_id, body, file_path, line_number) VALUES (?, ?, ?, ?, ?)').run(
    pr1,
    u2,
    'Really clean bit-packing, Marcus! Left one tip: let us make sure `size > 0` is asserted so `idx % self.size` never panics.',
    'src/bloom.rs',
    12
  );
  db.prepare('INSERT INTO pr_comments (pr_id, author_id, body, file_path, line_number) VALUES (?, ?, ?, ?, ?)').run(
    pr2,
    u2,
    'Love this contribution Aarav — testing the streaming hook against our edge worker harness tonight.',
    'src/scheduler.ts',
    14
  );

  // Posts (LinkedIn + GitHub hybrid feed)
  const insertPost = db.prepare(`
    INSERT INTO posts (author_id, category, title, content, code_snippet, code_lang, tags_json, repo_id, likes_count, rockets_count)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const p1 = insertPost.run(
    u1,
    'daily_life',
    'Day in my life at IIT Delhi: Campus chai, Distributed Systems lecture & shipping code ☕💻',
    'Started 8 AM with a Graph Theory quiz, debugged a Raft leader election race condition with my lab partner over masala chai at the night canteen, and finally got our p99 latency under 0.4ms! Balancing classes, internship prep, and open source is chaotic—but shipping something real with peers makes every late night worth it. What are you all building today?',
    '',
    'text',
    JSON.stringify(['DailyLife', 'StudentLife', 'IITDelhi', 'BuildInPublic']),
    r1,
    58,
    24
  ).lastInsertRowid as number;

  const p2 = insertPost.run(
    u2,
    'daily_life',
    'Daily routine as a Staff Engineer: Architecture reviews, 1:1 student mentoring & deep-work blocks 🌿',
    'My favorite part of the day isn’t just shipping WASM sandboxes—it’s the 30-minute coffee sync where I pair-review PRs with students breaking into systems engineering. If you’re feeling overwhelmed by imposter syndrome today: every senior engineer started with a messy first commit. Keep pushing small, clean PRs!',
    '',
    'text',
    JSON.stringify(['DailyLife', 'TechLife', 'Mentorship', 'EngineeringCulture']),
    null,
    94,
    31
  ).lastInsertRowid as number;

  const p3 = insertPost.run(
    u1,
    'launch',
    'Shipped PulseKV v0.2 — A distributed Rust KV engine with 0.4ms p99 reads 🚀',
    'After 6 weeks of late nights at the IIT Delhi Systems Lab, I just pushed PulseKV! It combines Raft leader election with lock-free read snapshots and a Bloom filter negative-lookup cache. Huge thanks to @elena_vance for reviewing my lock ordering and @marcus_chen for opening a PR that cut memory by 8x! Would love feedback from systems engineers & fellow students.',
    `let engine = PulseEngine::new();\nengine.put("session:42".into(), b"verified".to_vec());\nassert_eq!(engine.get("session:42").unwrap(), b"verified");`,
    'rust',
    JSON.stringify(['Rust', 'DistributedSystems', 'StudentProject', 'OpenSource']),
    r1,
    46,
    19
  ).lastInsertRowid as number;

  const p4 = insertPost.run(
    u2,
    'career',
    'Hiring & Mentoring: What actually stands out on a Student Engineer profile in 2027',
    'I reviewed 120+ internship & new-grad applications this month. Resumes with 15 buzzwords blur together — what immediately gets an interview is:\n1. Clean Pull Requests on real repos with thoughtful commit history\n2. Clear README benchmarks showing before/after tradeoffs\n3. Curiosity in code reviews.\n\nIf you are a student building cool infra or AI tooling, drop your repo below or DM me — I am mentoring 4 students this quarter!',
    '',
    'text',
    JSON.stringify(['CareerAdvice', 'Mentorship', 'Hiring', 'SystemsEngineering']),
    r2,
    112,
    34
  ).lastInsertRowid as number;

  const p5 = insertPost.run(
    u3,
    'snippet',
    'Hybrid BM25 + Cosine ranking in 4 lines for code search',
    'While benchmarking SemgrepVector on 40k TypeScript files, pure dense embeddings missed exact function identifiers like `useOptimisticSync`. Blending normalized BM25 with cosine similarity boosted MRR@5 from 0.71 to 0.89!',
    `def hybrid_rank(bm25: float, cosine: float, alpha: float = 0.65) -> float:\n    return round(alpha * cosine + (1.0 - alpha) * bm25, 4)`,
    'python',
    JSON.stringify(['AI', 'VectorSearch', 'Python', 'BuildInPublic']),
    r3,
    38,
    15
  ).lastInsertRowid as number;

  const p6 = insertPost.run(
    u4,
    'help_wanted',
    'Looking for 2 student contributors for CRDT Canvas multiplayer cursors',
    'We just open-sourced our LWW-Element-Set CRDT core! We want to add cursor interpolation and offline IndexedDB persistence. Great first issue for students wanting production TypeScript + WebSocket experience — happy to pair-review every PR!',
    `export function mergeRegister<T>(local: LWWEntry<T>, remote: LWWEntry<T>) {\n  return remote.timestamp >= local.timestamp ? remote : local;\n}`,
    'typescript',
    JSON.stringify(['TypeScript', 'CRDT', 'GoodFirstIssue', 'Frontend']),
    r4,
    63,
    22
  ).lastInsertRowid as number;

  // Post comments
  const insertComment = db.prepare(`
    INSERT INTO post_comments (post_id, author_id, parent_id, content, code_snippet, likes_count)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  const c1 = insertComment.run(
    p3,
    u2,
    null,
    'Impressive p99 latency Aarav! Have you benchmarked WAL fsync batching under 10k concurrent writers yet?',
    '',
    12
  ).lastInsertRowid as number;
  insertComment.run(
    p3,
    u1,
    c1,
    'Not at 10k yet — currently testing group-commit batching every 2ms. Going to push a benchmark branch this weekend!',
    '',
    7
  );
  insertComment.run(
    p1,
    u3,
    null,
    'Love the campus chai + Raft debugging combo! Wrapping up our Berkeley lab sprint right now too.',
    '',
    8
  );
  insertComment.run(
    p4,
    u3,
    null,
    'Just opened a PR on PulseKV optimizing the Bloom filter bit-packing! Would love your thoughts when you have a minute.',
    '',
    9
  );
  insertComment.run(
    p6,
    u1,
    null,
    'I would love to take on the IndexedDB offline queue! Forking `crdt-canvas` now.',
    '',
    5
  );

  // Messages
  const insertMsg = db.prepare(`
    INSERT INTO messages (sender_id, receiver_id, content, attached_repo_id, code_snippet, is_read)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  insertMsg.run(
    u2,
    u1,
    'Hey Aarav! Saw your PR on IsolateMesh — the streaming stdout hook is super clean. Are you free for a quick mentorship chat this week?',
    r2,
    '',
    0
  );
  insertMsg.run(
    u3,
    u1,
    'Yo Aarav! Just pushed the adaptive bloom filter branch to PulseKV and opened PR #1. Check the u64 bit-packing diff!',
    r1,
    'self.bits[idx / 64] |= 1u64 << (idx % 64);',
    0
  );
  insertMsg.run(
    u1,
    u4,
    'Hi Priya! Excited to contribute to CRDT Canvas offline persistence. Should I target the `main` branch or open a `feat/indexeddb-sync` branch?',
    r4,
    '',
    1
  );
  insertMsg.run(
    u4,
    u1,
    'Open a `feat/indexeddb-sync` branch directly or fork & open a PR — either works! Ping me once you push your first commit.',
    null,
    '',
    0
  );
}

seedIfEmpty();
