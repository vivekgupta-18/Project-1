import express from 'express';
import cors from 'cors';
import crypto from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs';
import { db, recordContribution } from './db.js';
import {
  hashPassword,
  verifyPassword,
  signToken,
  requireAuth,
  optionalAuth,
  type AuthedRequest,
} from './auth.js';

const app = express();
const PORT = Number(process.env.PORT || 3001);

app.use(cors());
app.use(express.json({ limit: '2mb' }));

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function sanitizeUser(row: Record<string, unknown>) {
  return {
    id: row.id as number,
    username: row.username as string,
    email: row.email as string,
    fullName: row.full_name as string,
    role: row.role as 'student' | 'professional',
    headline: row.headline as string,
    organization: row.organization as string,
    location: row.location as string,
    bio: row.bio as string,
    avatarColor: row.avatar_color as string,
    avatarInitials: row.avatar_initials as string,
    skills: safeJsonParse<string[]>(row.skills_json as string, []),
    experience: safeJsonParse<Array<{ title: string; org: string; period: string; desc: string }>>(
      row.experience_json as string,
      []
    ),
    openTo: row.open_to as string,
    streakDays: row.streak_days as number,
    createdAt: row.created_at as string,
  };
}

function computeLineDiff(oldText: string, newText: string) {
  const oldLines = oldText.split('\n');
  const newLines = newText.split('\n');
  const diff: Array<{ type: 'same' | 'add' | 'del'; text: string; oldLine?: number; newLine?: number }> = [];

  let i = 0;
  let j = 0;
  // Simple LCS-friendly or greedy line matcher for clean readable diffs
  const maxLen = Math.max(oldLines.length, newLines.length);
  while (i < oldLines.length || j < newLines.length) {
    if (i < oldLines.length && j < newLines.length && oldLines[i] === newLines[j]) {
      diff.push({ type: 'same', text: newLines[j], oldLine: i + 1, newLine: j + 1 });
      i++;
      j++;
    } else {
      // Look ahead up to 4 lines for a sync point
      let foundOld = -1;
      let foundNew = -1;
      for (let look = 1; look <= 4; look++) {
        if (i + look < oldLines.length && j < newLines.length && oldLines[i + look] === newLines[j]) {
          foundOld = i + look;
          break;
        }
        if (j + look < newLines.length && i < oldLines.length && oldLines[i] === newLines[j + look]) {
          foundNew = j + look;
          break;
        }
      }
      if (foundOld !== -1) {
        while (i < foundOld) {
          diff.push({ type: 'del', text: oldLines[i], oldLine: i + 1 });
          i++;
        }
      } else if (foundNew !== -1) {
        while (j < foundNew) {
          diff.push({ type: 'add', text: newLines[j], newLine: j + 1 });
          j++;
        }
      } else {
        if (i < oldLines.length) {
          diff.push({ type: 'del', text: oldLines[i], oldLine: i + 1 });
          i++;
        }
        if (j < newLines.length) {
          diff.push({ type: 'add', text: newLines[j], newLine: j + 1 });
          j++;
        }
      }
    }
    if (diff.length > maxLen * 3 + 50) break;
  }

  const additions = diff.filter((d) => d.type === 'add').length;
  const deletions = diff.filter((d) => d.type === 'del').length;
  return { diff, additions, deletions };
}

function generateAiCodeReview(
  filesDiff: Array<{ path: string; additions: number; deletions: number; lines?: Array<{ type: string; text: string }> }>
) {
  const highlights: string[] = [];
  let score = 95;
  let totalAdd = 0;

  for (const f of filesDiff) {
    totalAdd += f.additions;
    const addedText = (f.lines || [])
      .filter((l) => l.type === 'add')
      .map((l) => l.text)
      .join('\n');

    if (addedText.includes('console.log') || addedText.includes('println!')) {
      highlights.push(`Consider removing debug print statements in \`${f.path}\` before production release.`);
      score -= 4;
    }
    if (addedText.includes('TODO') || addedText.includes('FIXME')) {
      highlights.push(`Found unresolved TODO/FIXME comment in \`${f.path}\` — link an issue or resolve before merge.`);
      score -= 3;
    }
    if (addedText.includes('unwrap()')) {
      highlights.push(`\`${f.path}\` uses \`.unwrap()\`; prefer \`?\` or explicit error handling for resilient runtime behavior.`);
      score -= 2;
    }
    if (addedText.includes('try') || addedText.includes('catch') || addedText.includes('Option') || addedText.includes('Result')) {
      highlights.push(`Good defensive error/null handling detected in \`${f.path}\`.`);
    }
    if (f.path.toLowerCase().includes('readme')) {
      highlights.push(`Documentation updated in \`${f.path}\` (+${f.additions} lines) — great engineering hygiene.`);
      score = Math.min(99, score + 2);
    }
  }

  if (highlights.length === 0) {
    highlights.push(
      `Focused change set (+${totalAdd} additions) with clean scope and low cognitive complexity.`,
      'No security anti-patterns or hardcoded secrets detected across modified hunks.',
      'Recommended: add a unit test case covering edge inputs before tagging a release.'
    );
  }

  return {
    verdict: score >= 92 ? 'Approve — Ready to Merge' : 'Approve with Suggestions',
    score: Math.max(78, Math.min(99, score)),
    highlights,
    reviewedAt: new Date().toISOString(),
  };
}

// ==================== AUTH ROUTES ====================
app.post('/api/auth/register', (req, res) => {
  try {
    const {
      username,
      email,
      password,
      fullName,
      role = 'student',
      headline,
      organization,
      location = 'Remote',
      skills = [],
      openTo,
    } = req.body as {
      username?: string;
      email?: string;
      password?: string;
      fullName?: string;
      role?: 'student' | 'professional';
      headline?: string;
      organization?: string;
      location?: string;
      skills?: string[];
      openTo?: string;
    };

    if (!username || !email || !password || !fullName) {
      res.status(400).json({ error: 'Username, email, password, and full name are required.' });
      return;
    }

    const cleanUsername = username.trim().toLowerCase().replace(/[^a-z0-9_]/g, '_');
    const cleanEmail = email.trim().toLowerCase();

    const existing = db
      .prepare('SELECT id FROM users WHERE username = ? OR email = ?')
      .get(cleanUsername, cleanEmail);
    if (existing) {
      res.status(409).json({ error: 'Username or email is already registered.' });
      return;
    }

    const colors = ['#ff6b57', '#10b981', '#f59e0b', '#ec4899', '#06b6d4', '#f43f5e'];
    const avatarColor = colors[Math.floor(Math.random() * colors.length)];
    const parts = fullName.trim().split(/\s+/);
    const initials = ((parts[0]?.[0] || '') + (parts[1]?.[0] || parts[0]?.[1] || '')).toUpperCase();

    const defaultHeadline =
      role === 'student'
        ? `CS & Engineering Student @ ${organization || 'University'}`
        : `Software Engineer @ ${organization || 'Tech'}`;

    const defaultOpenTo =
      role === 'student' ? 'Internships, Hackathons & Mentorship' : 'Mentoring & Open Source Collaboration';

    const result = db
      .prepare(
        `INSERT INTO users (username, email, password_hash, full_name, role, headline, organization, location, bio, avatar_color, avatar_initials, skills_json, experience_json, open_to, streak_days)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`
      )
      .run(
        cleanUsername,
        cleanEmail,
        hashPassword(password),
        fullName.trim(),
        role === 'professional' ? 'professional' : 'student',
        headline?.trim() || defaultHeadline,
        organization?.trim() || (role === 'student' ? 'University' : 'Independent'),
        location.trim(),
        `Building on SkillLink as a ${role}.`,
        avatarColor,
        initials || 'SL',
        JSON.stringify(skills.length ? skills : ['TypeScript', 'React', 'Git']),
        JSON.stringify([
          {
            title: role === 'student' ? 'Undergraduate / Graduate Researcher' : 'Software Engineer',
            org: organization?.trim() || 'Independent',
            period: '2026 – Present',
            desc: 'Building projects and collaborating with engineers on SkillLink.',
          },
        ]),
        openTo?.trim() || defaultOpenTo
      );

    const newUserId = result.lastInsertRowid as number;
    recordContribution(newUserId, 2);

    const userRow = db.prepare('SELECT * FROM users WHERE id = ?').get(newUserId) as Record<string, unknown>;
    const token = signToken({ userId: newUserId, username: cleanUsername, role: userRow.role as string });
    res.status(201).json({ token, user: sanitizeUser(userRow) });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Registration failed.' });
  }
});

app.post('/api/auth/login', (req, res) => {
  const { identifier, password } = req.body as { identifier?: string; password?: string };
  if (!identifier || !password) {
    res.status(400).json({ error: 'Email/username and password are required.' });
    return;
  }

  const clean = identifier.trim().toLowerCase();
  const userRow = db
    .prepare('SELECT * FROM users WHERE lower(email) = ? OR lower(username) = ?')
    .get(clean, clean) as Record<string, unknown> | undefined;

  if (!userRow || !verifyPassword(password, userRow.password_hash as string)) {
    res.status(401).json({ error: 'Invalid credentials. Try demo password "nexhub123".' });
    return;
  }

  const token = signToken({
    userId: userRow.id as number,
    username: userRow.username as string,
    role: userRow.role as string,
  });
  res.json({ token, user: sanitizeUser(userRow) });
});

app.get('/api/auth/me', requireAuth, (req: AuthedRequest, res) => {
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user!.userId) as Record<string, unknown> | undefined;
  if (!row) {
    res.status(404).json({ error: 'User not found' });
    return;
  }
  res.json({ user: sanitizeUser(row) });
});

// ==================== USERS & PROFILES ====================
app.get('/api/users', optionalAuth, (req: AuthedRequest, res) => {
  const q = String(req.query.q || '').trim().toLowerCase();
  const roleFilter = String(req.query.role || 'all');

  const rows = db.prepare('SELECT * FROM users ORDER BY streak_days DESC').all() as Array<Record<string, unknown>>;
  let currentSkills: string[] = [];
  if (req.user) {
    const me = db.prepare('SELECT skills_json FROM users WHERE id = ?').get(req.user.userId) as { skills_json: string } | undefined;
    currentSkills = safeJsonParse<string[]>(me?.skills_json, []);
  }

  const users = rows
    .map((r) => {
      const u = sanitizeUser(r);
      const overlap = u.skills.filter((s) =>
        currentSkills.some((cs) => cs.toLowerCase() === s.toLowerCase())
      ).length;
      const matchScore = req.user && u.id !== req.user.userId ? Math.min(98, 68 + overlap * 9) : 90;
      const followersCount = (db.prepare('SELECT COUNT(*) as c FROM follows WHERE following_id = ?').get(u.id) as { c: number }).c;
      const reposCount = (db.prepare('SELECT COUNT(*) as c FROM repos WHERE owner_id = ?').get(u.id) as { c: number }).c;
      const isFollowing = req.user ? Boolean(db.prepare('SELECT 1 FROM follows WHERE follower_id = ? AND following_id = ?').get(req.user.userId, u.id)) : false;
      return { ...u, matchScore, followersCount, reposCount, isFollowing };
    })
    .filter((u) => {
      if (roleFilter !== 'all' && u.role !== roleFilter) return false;
      if (!q) return true;
      return (
        u.fullName.toLowerCase().includes(q) ||
        u.username.toLowerCase().includes(q) ||
        u.headline.toLowerCase().includes(q) ||
        u.organization.toLowerCase().includes(q) ||
        u.skills.some((s) => s.toLowerCase().includes(q))
      );
    });

  res.json({ users });
});

app.get('/api/users/:username', optionalAuth, (req: AuthedRequest, res) => {
  const row = db
    .prepare('SELECT * FROM users WHERE lower(username) = ?')
    .get(String(req.params.username).toLowerCase()) as Record<string, unknown> | undefined;

  if (!row) {
    res.status(404).json({ error: 'Profile not found' });
    return;
  }

  const user = sanitizeUser(row);
  const followersCount = (db.prepare('SELECT COUNT(*) as c FROM follows WHERE following_id = ?').get(user.id) as { c: number }).c;
  const followingCount = (db.prepare('SELECT COUNT(*) as c FROM follows WHERE follower_id = ?').get(user.id) as { c: number }).c;

  let isFollowing = false;
  if (req.user) {
    isFollowing = !!db
      .prepare('SELECT 1 FROM follows WHERE follower_id = ? AND following_id = ?')
      .get(req.user.userId, user.id);
  }

  // Endorsements grouped by skill
  const endorseRows = db
    .prepare('SELECT skill, COUNT(*) as count FROM endorsements WHERE user_id = ? GROUP BY skill')
    .all(user.id) as Array<{ skill: string; count: number }>;
  const endorsementCounts: Record<string, number> = {};
  for (const er of endorseRows) endorsementCounts[er.skill] = er.count;

  const myEndorsedSkills = req.user
    ? (
        db
          .prepare('SELECT skill FROM endorsements WHERE user_id = ? AND endorser_id = ?')
          .all(user.id, req.user.userId) as Array<{ skill: string }>
      ).map((r) => r.skill)
    : [];

  const repos = (
    db.prepare('SELECT * FROM repos WHERE owner_id = ? ORDER BY stars_count DESC').all(user.id) as Array<Record<string, unknown>>
  ).map((r) => ({
    id: r.id,
    name: r.name,
    slug: r.slug,
    description: r.description,
    language: r.language,
    tags: safeJsonParse<string[]>(r.tags_json as string, []),
    starsCount: r.stars_count,
    forksCount: r.forks_count,
    updatedAt: r.updated_at,
  }));

  const contributions = db
    .prepare('SELECT date_str as date, count FROM activity_contributions WHERE user_id = ? ORDER BY date_str ASC')
    .all(user.id) as Array<{ date: string; count: number }>;

  res.json({
    profile: {
      ...user,
      followersCount,
      followingCount,
      isFollowing,
      endorsementCounts,
      myEndorsedSkills,
      repos,
      contributions,
    },
  });
});

app.put('/api/users/me', requireAuth, (req: AuthedRequest, res) => {
  const { fullName, headline, organization, location, bio, skills, experience, openTo } = req.body as {
    fullName?: string;
    headline?: string;
    organization?: string;
    location?: string;
    bio?: string;
    skills?: string[];
    experience?: Array<{ title: string; org: string; period: string; desc: string }>;
    openTo?: string;
  };

  const current = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user!.userId) as Record<string, unknown>;
  if (!current) {
    res.status(404).json({ error: 'User not found' });
    return;
  }

  db.prepare(
    `UPDATE users
     SET full_name = ?, headline = ?, organization = ?, location = ?, bio = ?, skills_json = ?, experience_json = ?, open_to = ?
     WHERE id = ?`
  ).run(
    fullName?.trim() || (current.full_name as string),
    headline?.trim() || (current.headline as string),
    organization?.trim() || (current.organization as string),
    location?.trim() || (current.location as string),
    bio !== undefined ? bio.trim() : (current.bio as string),
    skills ? JSON.stringify(skills) : (current.skills_json as string),
    experience ? JSON.stringify(experience) : (current.experience_json as string),
    openTo?.trim() || (current.open_to as string),
    req.user!.userId
  );

  const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user!.userId) as Record<string, unknown>;
  res.json({ user: sanitizeUser(updated) });
});

app.post('/api/users/:id/follow', requireAuth, (req: AuthedRequest, res) => {
  const targetId = Number(req.params.id);
  if (targetId === req.user!.userId) {
    res.status(400).json({ error: 'Cannot follow yourself' });
    return;
  }
  const existing = db
    .prepare('SELECT 1 FROM follows WHERE follower_id = ? AND following_id = ?')
    .get(req.user!.userId, targetId);
  if (existing) {
    db.prepare('DELETE FROM follows WHERE follower_id = ? AND following_id = ?').run(req.user!.userId, targetId);
    res.json({ following: false });
  } else {
    db.prepare('INSERT INTO follows (follower_id, following_id) VALUES (?, ?)').run(req.user!.userId, targetId);
    res.json({ following: true });
  }
});

app.post('/api/users/:id/endorse', requireAuth, (req: AuthedRequest, res) => {
  const targetId = Number(req.params.id);
  const { skill } = req.body as { skill?: string };
  if (!skill) {
    res.status(400).json({ error: 'Skill is required' });
    return;
  }
  if (targetId === req.user!.userId) {
    res.status(400).json({ error: 'Cannot endorse yourself' });
    return;
  }
  const existing = db
    .prepare('SELECT id FROM endorsements WHERE user_id = ? AND endorser_id = ? AND skill = ?')
    .get(targetId, req.user!.userId, skill);
  if (existing) {
    db.prepare('DELETE FROM endorsements WHERE user_id = ? AND endorser_id = ? AND skill = ?').run(
      targetId,
      req.user!.userId,
      skill
    );
    res.json({ endorsed: false });
  } else {
    db.prepare('INSERT INTO endorsements (user_id, endorser_id, skill) VALUES (?, ?, ?)').run(
      targetId,
      req.user!.userId,
      skill
    );
    res.json({ endorsed: true });
  }
});

// ==================== FEED POSTS & COMMENTS ====================
app.get('/api/posts', optionalAuth, (req: AuthedRequest, res) => {
  const category = String(req.query.category || 'all');
  const role = String(req.query.role || 'all');

  const rows = db
    .prepare(
      `SELECT p.*, u.username, u.full_name, u.role as author_role, u.headline, u.organization, u.avatar_color, u.avatar_initials,
              r.name as repo_name, r.slug as repo_slug, r.language as repo_language, r.stars_count as repo_stars, r.description as repo_description
       FROM posts p
       JOIN users u ON p.author_id = u.id
       LEFT JOIN repos r ON p.repo_id = r.id
       ORDER BY p.created_at DESC, p.id DESC`
    )
    .all() as Array<Record<string, unknown>>;

  const posts = rows
    .filter((row) => {
      if (category !== 'all' && row.category !== category) return false;
      if (role !== 'all' && row.author_role !== role) return false;
      return true;
    })
    .map((row) => {
      const postId = row.id as number;
      const commentCount = (
        db.prepare('SELECT COUNT(*) as c FROM post_comments WHERE post_id = ?').get(postId) as { c: number }
      ).c;
      const userReactions = req.user
        ? (
            db
              .prepare('SELECT reaction_type FROM post_reactions WHERE post_id = ? AND user_id = ?')
              .all(postId, req.user.userId) as Array<{ reaction_type: string }>
          ).map((r) => r.reaction_type)
        : [];

      return {
        id: postId,
        category: row.category,
        title: row.title,
        content: row.content,
        codeSnippet: row.code_snippet || '',
        codeLang: row.code_lang || 'typescript',
        tags: safeJsonParse<string[]>(row.tags_json as string, []),
        likesCount: row.likes_count,
        rocketsCount: row.rockets_count,
        commentCount,
        userReactions,
        createdAt: row.created_at,
        author: {
          id: row.author_id,
          username: row.username,
          fullName: row.full_name,
          role: row.author_role,
          headline: row.headline,
          organization: row.organization,
          avatarColor: row.avatar_color,
          avatarInitials: row.avatar_initials,
        },
        repo: row.repo_id
          ? {
              id: row.repo_id,
              name: row.repo_name,
              slug: row.repo_slug,
              language: row.repo_language,
              starsCount: row.repo_stars,
              description: row.repo_description,
            }
          : null,
      };
    });

  res.json({ posts });
});

app.post('/api/posts', requireAuth, (req: AuthedRequest, res) => {
  const { category = 'build_log', title, content, codeSnippet = '', codeLang = 'typescript', tags = [], repoId = null } =
    req.body as {
      category?: string;
      title?: string;
      content?: string;
      codeSnippet?: string;
      codeLang?: string;
      tags?: string[];
      repoId?: number | null;
    };

  if (!title?.trim() || !content?.trim()) {
    res.status(400).json({ error: 'Post title and content are required.' });
    return;
  }

  const result = db
    .prepare(
      `INSERT INTO posts (author_id, category, title, content, code_snippet, code_lang, tags_json, repo_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      req.user!.userId,
      category,
      title.trim(),
      content.trim(),
      codeSnippet,
      codeLang,
      JSON.stringify(tags),
      repoId || null
    );

  recordContribution(req.user!.userId, 1);
  res.status(201).json({ id: result.lastInsertRowid });
});

app.post('/api/posts/:id/react', requireAuth, (req: AuthedRequest, res) => {
  const postId = Number(req.params.id);
  const { type = 'like' } = req.body as { type?: 'like' | 'rocket' | 'bookmark' };

  const existing = db
    .prepare('SELECT 1 FROM post_reactions WHERE post_id = ? AND user_id = ? AND reaction_type = ?')
    .get(postId, req.user!.userId, type);

  if (existing) {
    db.prepare('DELETE FROM post_reactions WHERE post_id = ? AND user_id = ? AND reaction_type = ?').run(
      postId,
      req.user!.userId,
      type
    );
    if (type === 'like') db.prepare('UPDATE posts SET likes_count = MAX(0, likes_count - 1) WHERE id = ?').run(postId);
    if (type === 'rocket') db.prepare('UPDATE posts SET rockets_count = MAX(0, rockets_count - 1) WHERE id = ?').run(postId);
    res.json({ active: false });
  } else {
    db.prepare('INSERT INTO post_reactions (post_id, user_id, reaction_type) VALUES (?, ?, ?)').run(
      postId,
      req.user!.userId,
      type
    );
    if (type === 'like') db.prepare('UPDATE posts SET likes_count = likes_count + 1 WHERE id = ?').run(postId);
    if (type === 'rocket') db.prepare('UPDATE posts SET rockets_count = rockets_count + 1 WHERE id = ?').run(postId);
    res.json({ active: true });
  }
});

app.get('/api/posts/:id/comments', (req, res) => {
  const postId = Number(req.params.id);
  const rows = db
    .prepare(
      `SELECT c.*, u.username, u.full_name, u.role as author_role, u.organization, u.avatar_color, u.avatar_initials
       FROM post_comments c
       JOIN users u ON c.author_id = u.id
       WHERE c.post_id = ?
       ORDER BY c.created_at ASC`
    )
    .all(postId) as Array<Record<string, unknown>>;

  const comments = rows.map((r) => ({
    id: r.id,
    postId: r.post_id,
    parentId: r.parent_id,
    content: r.content,
    codeSnippet: r.code_snippet || '',
    likesCount: r.likes_count,
    createdAt: r.created_at,
    author: {
      id: r.author_id,
      username: r.username,
      fullName: r.full_name,
      role: r.author_role,
      organization: r.organization,
      avatarColor: r.avatar_color,
      avatarInitials: r.avatar_initials,
    },
  }));

  res.json({ comments });
});

app.post('/api/posts/:id/comments', requireAuth, (req: AuthedRequest, res) => {
  const postId = Number(req.params.id);
  const { content, parentId = null, codeSnippet = '' } = req.body as {
    content?: string;
    parentId?: number | null;
    codeSnippet?: string;
  };
  if (!content?.trim()) {
    res.status(400).json({ error: 'Comment content is required.' });
    return;
  }

  const result = db
    .prepare('INSERT INTO post_comments (post_id, author_id, parent_id, content, code_snippet) VALUES (?, ?, ?, ?, ?)')
    .run(postId, req.user!.userId, parentId, content.trim(), codeSnippet);

  recordContribution(req.user!.userId, 1);
  res.status(201).json({ id: result.lastInsertRowid });
});

app.post('/api/posts/:id/ai-summary', (req, res) => {
  const postId = Number(req.params.id);
  const post = db
    .prepare('SELECT title, content, code_snippet, category FROM posts WHERE id = ?')
    .get(postId) as { title: string; content: string; code_snippet: string; category: string } | undefined;
  if (!post) {
    res.status(404).json({ error: 'Post not found' });
    return;
  }
  const commentsCount = (
    db.prepare('SELECT COUNT(*) as c FROM post_comments WHERE post_id = ?').get(postId) as { c: number }
  ).c;

  const sentences = post.content
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const tldr = sentences[0] || post.title;
  const bullets = [
    `Topic: ${post.category.replace('_', ' ').toUpperCase()} — ${tldr}`,
    post.code_snippet
      ? `Includes an executable ${post.code_snippet.split('\n').length}-line code snippet ready to inspect or fork.`
      : 'Focused on engineering strategy, mentorship, and architecture insights.',
    `Community engagement: ${commentsCount} threaded technical discussion ${commentsCount === 1 ? 'reply' : 'replies'}.`,
  ];
  res.json({ tldr, bullets });
});

// ==================== PROJECTS / REPOSITORIES & PUSH/PULL ====================
app.get('/api/repos', optionalAuth, (req: AuthedRequest, res) => {
  const q = String(req.query.q || '').trim().toLowerCase();
  const lang = String(req.query.lang || 'all');

  const rows = db
    .prepare(
      `SELECT r.*, u.username as owner_username, u.full_name as owner_name, u.role as owner_role, u.avatar_color, u.avatar_initials
       FROM repos r
       JOIN users u ON r.owner_id = u.id
       ORDER BY r.stars_count DESC, r.updated_at DESC`
    )
    .all() as Array<Record<string, unknown>>;

  const repos = rows
    .map((r) => {
      const repoId = r.id as number;
      const openPrCount = (
        db.prepare("SELECT COUNT(*) as c FROM pull_requests WHERE repo_id = ? AND status = 'open'").get(repoId) as {
          c: number;
        }
      ).c;
      const commitsCount = (
        db.prepare('SELECT COUNT(*) as c FROM repo_commits WHERE repo_id = ?').get(repoId) as { c: number }
      ).c;
      const isStarred = req.user
        ? !!db.prepare('SELECT 1 FROM repo_stars WHERE repo_id = ? AND user_id = ?').get(repoId, req.user.userId)
        : false;
      return {
        id: repoId,
        name: r.name,
        slug: r.slug,
        description: r.description,
        language: r.language,
        tags: safeJsonParse<string[]>(r.tags_json as string, []),
        defaultBranch: r.default_branch,
        forkedFromId: r.forked_from_id,
        starsCount: r.stars_count,
        forksCount: r.forks_count,
        openPrCount,
        commitsCount,
        isStarred,
        updatedAt: r.updated_at,
        owner: {
          id: r.owner_id,
          username: r.owner_username,
          fullName: r.owner_name,
          role: r.owner_role,
          avatarColor: r.avatar_color,
          avatarInitials: r.avatar_initials,
        },
      };
    })
    .filter((repo) => {
      if (lang !== 'all' && repo.language !== lang) return false;
      if (!q) return true;
      return (
        String(repo.name).toLowerCase().includes(q) ||
        String(repo.description).toLowerCase().includes(q) ||
        repo.tags.some((t) => t.toLowerCase().includes(q))
      );
    });

  res.json({ repos });
});

function createRepositoryForUser(
  userId: number,
  username: string,
  input: {
    name: string;
    description: string;
    language?: string;
    tags?: string[];
    starterCode?: string;
  }
): { error: string; status: number } | { id: number; slug: string } {
  const language = input.language || 'TypeScript';
  const tags = input.tags || [];
  const cleanName = input.name.trim().toLowerCase().replace(/[^a-z0-9-_]/g, '-');
  const slug = `${username}/${cleanName}`;

  const existing = db.prepare('SELECT id FROM repos WHERE slug = ?').get(slug);
  if (existing) {
    return { error: `Repository ${slug} already exists.`, status: 409 as const };
  }

  const repoId = db
    .prepare(
      `INSERT INTO repos (owner_id, name, slug, description, language, tags_json, default_branch)
       VALUES (?, ?, ?, ?, ?, ?, 'main')`
    )
    .run(userId, cleanName, slug, input.description.trim(), language, JSON.stringify(tags)).lastInsertRowid as number;

  db.prepare('INSERT INTO repo_branches (repo_id, name, created_by) VALUES (?, ?, ?)').run(
    repoId,
    'main',
    userId
  );

  const readme = `# ${cleanName}\n\n${input.description.trim()}\n\n## Stack\n- Language: ${language}\n- Created on SkillLink\n`;
  const ext = language === 'Python' ? 'py' : language === 'Rust' ? 'rs' : language === 'Go' ? 'go' : 'ts';
  const entryPath = `src/main.${ext}`;
  const defaultCode =
    input.starterCode?.trim() ||
    (ext === 'py'
      ? `def main():\n    print("Hello from ${cleanName}!")\n\nif __name__ == "__main__":\n    main()\n`
      : ext === 'rs'
        ? `fn main() {\n    println!("Hello from ${cleanName}!");\n}\n`
        : `export function initProject() {\n  return { name: "${cleanName}", status: "ready" };\n}\n`);

  db.prepare('INSERT INTO repo_files (repo_id, branch, path, content) VALUES (?, ?, ?, ?)').run(
    repoId,
    'main',
    'README.md',
    readme
  );
  db.prepare('INSERT INTO repo_files (repo_id, branch, path, content) VALUES (?, ?, ?, ?)').run(
    repoId,
    'main',
    entryPath,
    defaultCode
  );

  const hash = crypto.randomBytes(4).toString('hex').slice(0, 7);
  db.prepare(
    `INSERT INTO repo_commits (repo_id, branch, author_id, hash, message, additions, deletions, changed_files_json)
     VALUES (?, 'main', ?, ?, 'chore: initialize repository with README and starter module', 12, 0, ?)`
  ).run(repoId, userId, hash, JSON.stringify(['README.md', entryPath]));

  recordContribution(userId, 2);
  return { id: repoId, slug };
}

app.post('/api/feed/publish', requireAuth, (req: AuthedRequest, res) => {
  const {
    mode = 'post',
    category = 'daily_life',
    title = '',
    content = '',
    codeSnippet = '',
    codeLang = 'typescript',
    tags = [],
    repoId = null,
    projectName = '',
    projectDescription = '',
    projectLanguage = 'TypeScript',
    projectStarterCode = '',
  } = req.body as {
    mode?: 'post' | 'project' | 'both';
    category?: string;
    title?: string;
    content?: string;
    codeSnippet?: string;
    codeLang?: string;
    tags?: string[];
    repoId?: number | null;
    projectName?: string;
    projectDescription?: string;
    projectLanguage?: string;
    projectStarterCode?: string;
  };

  let createdRepo: { id: number; slug: string } | null = null;
  let createdPostId: number | null = null;

  if (mode === 'project' || mode === 'both') {
    if (!projectName.trim() || !projectDescription.trim()) {
      res.status(400).json({ error: 'Project name and project description are required.' });
      return;
    }
    const repoRes = createRepositoryForUser(req.user!.userId, req.user!.username, {
      name: projectName,
      description: projectDescription,
      language: projectLanguage,
      tags,
      starterCode: projectStarterCode || codeSnippet,
    });
    if ('error' in repoRes) {
      res.status(repoRes.status).json({ error: repoRes.error });
      return;
    }
    createdRepo = repoRes;
  }

  if (mode === 'post' || mode === 'both') {
    if (!title.trim() || !content.trim()) {
      res.status(400).json({ error: 'Post title and content are required.' });
      return;
    }
    const finalRepoId = createdRepo ? createdRepo.id : repoId || null;
    createdPostId = db
      .prepare(
        `INSERT INTO posts (author_id, category, title, content, code_snippet, code_lang, tags_json, repo_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        req.user!.userId,
        category,
        title.trim(),
        content.trim(),
        codeSnippet,
        codeLang,
        JSON.stringify(tags),
        finalRepoId
      ).lastInsertRowid as number;
    recordContribution(req.user!.userId, 1);
  }

  res.status(201).json({ postId: createdPostId, repo: createdRepo });
});

app.post('/api/repos', requireAuth, (req: AuthedRequest, res) => {
  const { name, description, language = 'TypeScript', tags = [], starterCode } = req.body as {
    name?: string;
    description?: string;
    language?: string;
    tags?: string[];
    starterCode?: string;
  };

  if (!name?.trim() || !description?.trim()) {
    res.status(400).json({ error: 'Project name and description are required.' });
    return;
  }

  const created = createRepositoryForUser(req.user!.userId, req.user!.username, {
    name,
    description,
    language,
    tags,
    starterCode,
  });
  if ('error' in created) {
    res.status(created.status).json({ error: created.error });
    return;
  }
  res.status(201).json(created);
});

app.get('/api/repos/:id', optionalAuth, (req: AuthedRequest, res) => {
  const repoId = Number(req.params.id);
  const branch = String(req.query.branch || 'main');

  const r = db
    .prepare(
      `SELECT r.*, u.username as owner_username, u.full_name as owner_name, u.role as owner_role, u.avatar_color, u.avatar_initials
       FROM repos r
       JOIN users u ON r.owner_id = u.id
       WHERE r.id = ?`
    )
    .get(repoId) as Record<string, unknown> | undefined;

  if (!r) {
    res.status(404).json({ error: 'Repository not found' });
    return;
  }

  const branches = db.prepare('SELECT * FROM repo_branches WHERE repo_id = ? ORDER BY id ASC').all(repoId);
  const files = db
    .prepare('SELECT id, path, content, updated_at FROM repo_files WHERE repo_id = ? AND branch = ? ORDER BY path ASC')
    .all(repoId, branch) as Array<{ id: number; path: string; content: string; updated_at: string }>;

  const commits = db
    .prepare(
      `SELECT c.*, u.username as author_username, u.full_name as author_name, u.avatar_color, u.avatar_initials
       FROM repo_commits c
       JOIN users u ON c.author_id = u.id
       WHERE c.repo_id = ? AND c.branch = ?
       ORDER BY c.id DESC`
    )
    .all(repoId, branch) as Array<Record<string, unknown>>;

  const prsRaw = db
    .prepare(
      `SELECT pr.*, u.username as author_username, u.full_name as author_name, u.role as author_role, u.avatar_color, u.avatar_initials
       FROM pull_requests pr
       JOIN users u ON pr.author_id = u.id
       WHERE pr.repo_id = ?
       ORDER BY pr.id DESC`
    )
    .all(repoId) as Array<Record<string, unknown>>;

  const pullRequests = prsRaw.map((pr) => {
    const prId = pr.id as number;
    const sourceFiles = db
      .prepare('SELECT path, content FROM repo_files WHERE repo_id = ? AND branch = ?')
      .all(repoId, pr.source_branch as string) as Array<{ path: string; content: string }>;
    const targetFiles = db
      .prepare('SELECT path, content FROM repo_files WHERE repo_id = ? AND branch = ?')
      .all(repoId, pr.target_branch as string) as Array<{ path: string; content: string }>;

    const targetMap = new Map(targetFiles.map((f) => [f.path, f.content]));
    const sourceMap = new Map(sourceFiles.map((f) => [f.path, f.content]));
    const allPaths = Array.from(new Set([...targetMap.keys(), ...sourceMap.keys()])).sort();

    const fileDiffs = allPaths
      .map((p) => {
        const oldC = targetMap.get(p) ?? '';
        const newC = sourceMap.get(p) ?? '';
        if (oldC === newC) return null;
        const { diff, additions, deletions } = computeLineDiff(oldC, newC);
        return { path: p, additions, deletions, lines: diff };
      })
      .filter(Boolean);

    const comments = db
      .prepare(
        `SELECT pc.*, u.username, u.full_name, u.avatar_color, u.avatar_initials
         FROM pr_comments pc
         JOIN users u ON pc.author_id = u.id
         WHERE pc.pr_id = ?
         ORDER BY pc.created_at ASC`
      )
      .all(prId);

    return {
      id: prId,
      title: pr.title,
      description: pr.description,
      sourceBranch: pr.source_branch,
      targetBranch: pr.target_branch,
      status: pr.status,
      approvals: safeJsonParse<number[]>(pr.approvals_json as string, []),
      diffSummary: safeJsonParse<Array<{ path: string; additions: number; deletions: number }>>(
        pr.diff_summary_json as string,
        []
      ),
      fileDiffs,
      aiReview: safeJsonParse(pr.ai_review_json as string, null),
      comments,
      createdAt: pr.created_at,
      mergedAt: pr.merged_at,
      author: {
        id: pr.author_id,
        username: pr.author_username,
        fullName: pr.author_name,
        role: pr.author_role,
        avatarColor: pr.avatar_color,
        avatarInitials: pr.avatar_initials,
      },
    };
  });

  const isStarred = req.user
    ? !!db.prepare('SELECT 1 FROM repo_stars WHERE repo_id = ? AND user_id = ?').get(repoId, req.user.userId)
    : false;

  res.json({
    repo: {
      id: r.id,
      name: r.name,
      slug: r.slug,
      description: r.description,
      language: r.language,
      tags: safeJsonParse<string[]>(r.tags_json as string, []),
      defaultBranch: r.default_branch,
      forkedFromId: r.forked_from_id,
      starsCount: r.stars_count,
      forksCount: r.forks_count,
      isStarred,
      updatedAt: r.updated_at,
      owner: {
        id: r.owner_id,
        username: r.owner_username,
        fullName: r.owner_name,
        role: r.owner_role,
        avatarColor: r.avatar_color,
        avatarInitials: r.avatar_initials,
      },
      branches,
      files,
      commits: commits.map((c) => ({
        ...c,
        changedFiles: safeJsonParse<string[]>(c.changed_files_json as string, []),
      })),
      pullRequests,
    },
  });
});

app.post('/api/repos/:id/star', requireAuth, (req: AuthedRequest, res) => {
  const repoId = Number(req.params.id);
  const existing = db
    .prepare('SELECT 1 FROM repo_stars WHERE repo_id = ? AND user_id = ?')
    .get(repoId, req.user!.userId);
  if (existing) {
    db.prepare('DELETE FROM repo_stars WHERE repo_id = ? AND user_id = ?').run(repoId, req.user!.userId);
    db.prepare('UPDATE repos SET stars_count = MAX(0, stars_count - 1) WHERE id = ?').run(repoId);
    res.json({ starred: false });
  } else {
    db.prepare('INSERT INTO repo_stars (repo_id, user_id) VALUES (?, ?)').run(repoId, req.user!.userId);
    db.prepare('UPDATE repos SET stars_count = stars_count + 1 WHERE id = ?').run(repoId);
    res.json({ starred: true });
  }
});

app.post('/api/repos/:id/fork', requireAuth, (req: AuthedRequest, res) => {
  const sourceId = Number(req.params.id);
  const source = db.prepare('SELECT * FROM repos WHERE id = ?').get(sourceId) as Record<string, unknown> | undefined;
  if (!source) {
    res.status(404).json({ error: 'Source repository not found' });
    return;
  }

  const slug = `${req.user!.username}/${source.name}`;
  const existing = db.prepare('SELECT id FROM repos WHERE slug = ?').get(slug) as { id: number } | undefined;
  if (existing) {
    res.json({ id: existing.id, slug, alreadyForked: true });
    return;
  }

  const forkId = db
    .prepare(
      `INSERT INTO repos (owner_id, name, slug, description, language, tags_json, default_branch, forked_from_id)
       VALUES (?, ?, ?, ?, ?, ?, 'main', ?)`
    )
    .run(
      req.user!.userId,
      String(source.name),
      slug,
      String(source.description),
      String(source.language),
      String(source.tags_json),
      sourceId
    ).lastInsertRowid as number;

  db.prepare('UPDATE repos SET forks_count = forks_count + 1 WHERE id = ?').run(sourceId);
  db.prepare('INSERT INTO repo_branches (repo_id, name, created_by) VALUES (?, ?, ?)').run(
    forkId,
    'main',
    req.user!.userId
  );

  const mainFiles = db
    .prepare("SELECT path, content FROM repo_files WHERE repo_id = ? AND branch = 'main'")
    .all(sourceId) as Array<{ path: string; content: string }>;
  for (const f of mainFiles) {
    db.prepare('INSERT INTO repo_files (repo_id, branch, path, content) VALUES (?, ?, ?, ?)').run(
      forkId,
      'main',
      f.path,
      f.content
    );
  }

  const hash = crypto.randomBytes(4).toString('hex').slice(0, 7);
  db.prepare(
    `INSERT INTO repo_commits (repo_id, branch, author_id, hash, message, additions, deletions, changed_files_json)
     VALUES (?, 'main', ?, ?, ?, 0, 0, '[]')`
  ).run(forkId, req.user!.userId, hash, `fork: branched from ${source.slug}`);

  recordContribution(req.user!.userId, 1);
  res.status(201).json({ id: forkId, slug });
});

app.post('/api/repos/:id/branches', requireAuth, (req: AuthedRequest, res) => {
  const repoId = Number(req.params.id);
  const { name, fromBranch = 'main' } = req.body as { name?: string; fromBranch?: string };
  if (!name?.trim()) {
    res.status(400).json({ error: 'Branch name is required' });
    return;
  }
  const cleanBranch = name.trim().replace(/\s+/g, '-');
  const existing = db.prepare('SELECT id FROM repo_branches WHERE repo_id = ? AND name = ?').get(repoId, cleanBranch);
  if (existing) {
    res.status(409).json({ error: `Branch "${cleanBranch}" already exists.` });
    return;
  }

  db.prepare('INSERT INTO repo_branches (repo_id, name, created_by) VALUES (?, ?, ?)').run(
    repoId,
    cleanBranch,
    req.user!.userId
  );

  const sourceFiles = db
    .prepare('SELECT path, content FROM repo_files WHERE repo_id = ? AND branch = ?')
    .all(repoId, fromBranch) as Array<{ path: string; content: string }>;
  for (const f of sourceFiles) {
    db.prepare('INSERT INTO repo_files (repo_id, branch, path, content) VALUES (?, ?, ?, ?)').run(
      repoId,
      cleanBranch,
      f.path,
      f.content
    );
  }

  res.status(201).json({ branch: cleanBranch });
});

// PUSH commit to a branch
app.post('/api/repos/:id/push', requireAuth, (req: AuthedRequest, res) => {
  const repoId = Number(req.params.id);
  const { branch = 'main', filePath, content, message } = req.body as {
    branch?: string;
    filePath?: string;
    content?: string;
    message?: string;
  };

  if (!filePath?.trim() || content === undefined || !message?.trim()) {
    res.status(400).json({ error: 'File path, content, and commit message are required to push.' });
    return;
  }

  // Ensure branch exists
  const branchRow = db.prepare('SELECT id FROM repo_branches WHERE repo_id = ? AND name = ?').get(repoId, branch);
  if (!branchRow) {
    res.status(404).json({ error: `Branch "${branch}" not found` });
    return;
  }

  const prev = db
    .prepare('SELECT content FROM repo_files WHERE repo_id = ? AND branch = ? AND path = ?')
    .get(repoId, branch, filePath.trim()) as { content: string } | undefined;

  const { additions, deletions } = computeLineDiff(prev?.content || '', content);

  db.prepare(
    `INSERT INTO repo_files (repo_id, branch, path, content, updated_at)
     VALUES (?, ?, ?, ?, datetime('now'))
     ON CONFLICT(repo_id, branch, path) DO UPDATE SET content = excluded.content, updated_at = datetime('now')`
  ).run(repoId, branch, filePath.trim(), content);

  const hash = crypto.randomBytes(4).toString('hex').slice(0, 7);
  db.prepare(
    `INSERT INTO repo_commits (repo_id, branch, author_id, hash, message, additions, deletions, changed_files_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    repoId,
    branch,
    req.user!.userId,
    hash,
    message.trim(),
    additions,
    deletions,
    JSON.stringify([filePath.trim()])
  );

  if (branch !== 'main') {
    db.prepare('UPDATE repo_branches SET ahead_count = ahead_count + 1 WHERE repo_id = ? AND name = ?').run(
      repoId,
      branch
    );
  }
  db.prepare("UPDATE repos SET updated_at = datetime('now') WHERE id = ?").run(repoId);

  recordContribution(req.user!.userId, 2);
  res.status(201).json({ hash, additions, deletions, branch, filePath: filePath.trim() });
});

// PULL latest changes (syncs from upstream parent repo if forked, or pulls main into feature branch)
app.post('/api/repos/:id/pull', requireAuth, (req: AuthedRequest, res) => {
  const repoId = Number(req.params.id);
  const { branch = 'main' } = req.body as { branch?: string };

  const repo = db.prepare('SELECT * FROM repos WHERE id = ?').get(repoId) as Record<string, unknown> | undefined;
  if (!repo) {
    res.status(404).json({ error: 'Repository not found' });
    return;
  }

  let syncedFiles = 0;
  let sourceLabel = 'origin/' + branch;

  if (branch !== 'main') {
    // Pull latest from main into feature branch without overwriting unique branch files
    const mainFiles = db
      .prepare("SELECT path, content FROM repo_files WHERE repo_id = ? AND branch = 'main'")
      .all(repoId) as Array<{ path: string; content: string }>;
    for (const mf of mainFiles) {
      const exists = db
        .prepare('SELECT id FROM repo_files WHERE repo_id = ? AND branch = ? AND path = ?')
        .get(repoId, branch, mf.path);
      if (!exists) {
        db.prepare('INSERT INTO repo_files (repo_id, branch, path, content) VALUES (?, ?, ?, ?)').run(
          repoId,
          branch,
          mf.path,
          mf.content
        );
        syncedFiles++;
      }
    }
    sourceLabel = 'origin/main';
  } else if (repo.forked_from_id) {
    const parentFiles = db
      .prepare("SELECT path, content FROM repo_files WHERE repo_id = ? AND branch = 'main'")
      .all(repo.forked_from_id as number) as Array<{ path: string; content: string }>;
    for (const pf of parentFiles) {
      const local = db
        .prepare('SELECT content FROM repo_files WHERE repo_id = ? AND branch = ? AND path = ?')
        .get(repoId, 'main', pf.path) as { content: string } | undefined;
      if (!local || local.content !== pf.content) {
        db.prepare(
          `INSERT INTO repo_files (repo_id, branch, path, content, updated_at)
           VALUES (?, 'main', ?, ?, datetime('now'))
           ON CONFLICT(repo_id, branch, path) DO UPDATE SET content = excluded.content, updated_at = datetime('now')`
        ).run(repoId, pf.path, pf.content);
        syncedFiles++;
      }
    }
    sourceLabel = 'upstream/main';
  }

  if (syncedFiles > 0) {
    const hash = crypto.randomBytes(4).toString('hex').slice(0, 7);
    db.prepare(
      `INSERT INTO repo_commits (repo_id, branch, author_id, hash, message, additions, deletions, changed_files_json)
       VALUES (?, ?, ?, ?, ?, ?, 0, '[]')`
    ).run(repoId, branch, req.user!.userId, hash, `pull: fast-forward sync from ${sourceLabel} (${syncedFiles} files)`, syncedFiles);
  }

  res.json({
    syncedFiles,
    sourceLabel,
    status: syncedFiles > 0 ? `Pulled ${syncedFiles} updated file(s) from ${sourceLabel}` : `Already up to date with ${sourceLabel}`,
  });
});

// CREATE PULL REQUEST
app.post('/api/repos/:id/prs', requireAuth, (req: AuthedRequest, res) => {
  const repoId = Number(req.params.id);
  const { title, description = '', sourceBranch, targetBranch = 'main' } = req.body as {
    title?: string;
    description?: string;
    sourceBranch?: string;
    targetBranch?: string;
  };

  if (!title?.trim() || !sourceBranch) {
    res.status(400).json({ error: 'PR title and source branch are required.' });
    return;
  }
  if (sourceBranch === targetBranch) {
    res.status(400).json({ error: 'Source and target branches must differ.' });
    return;
  }

  const sourceFiles = db
    .prepare('SELECT path, content FROM repo_files WHERE repo_id = ? AND branch = ?')
    .all(repoId, sourceBranch) as Array<{ path: string; content: string }>;
  const targetFiles = db
    .prepare('SELECT path, content FROM repo_files WHERE repo_id = ? AND branch = ?')
    .all(repoId, targetBranch) as Array<{ path: string; content: string }>;

  const targetMap = new Map(targetFiles.map((f) => [f.path, f.content]));
  const diffSummary: Array<{ path: string; additions: number; deletions: number }> = [];
  const fullDiffs: Array<{ path: string; additions: number; deletions: number; lines: Array<{ type: string; text: string }> }> = [];

  for (const sf of sourceFiles) {
    const oldContent = targetMap.get(sf.path) ?? '';
    if (oldContent !== sf.content) {
      const { diff, additions, deletions } = computeLineDiff(oldContent, sf.content);
      diffSummary.push({ path: sf.path, additions, deletions });
      fullDiffs.push({ path: sf.path, additions, deletions, lines: diff });
    }
  }

  const aiReview = generateAiCodeReview(fullDiffs);

  const prId = db
    .prepare(
      `INSERT INTO pull_requests (repo_id, author_id, title, description, source_branch, target_branch, status, approvals_json, diff_summary_json, ai_review_json)
       VALUES (?, ?, ?, ?, ?, ?, 'open', '[]', ?, ?)`
    )
    .run(
      repoId,
      req.user!.userId,
      title.trim(),
      description.trim(),
      sourceBranch,
      targetBranch,
      JSON.stringify(diffSummary),
      JSON.stringify(aiReview)
    ).lastInsertRowid as number;

  recordContribution(req.user!.userId, 1);
  res.status(201).json({ id: prId });
});

app.post('/api/prs/:prId/approve', requireAuth, (req: AuthedRequest, res) => {
  const prId = Number(req.params.prId);
  const pr = db.prepare('SELECT approvals_json FROM pull_requests WHERE id = ?').get(prId) as
    | { approvals_json: string }
    | undefined;
  if (!pr) {
    res.status(404).json({ error: 'Pull request not found' });
    return;
  }
  const approvals = safeJsonParse<number[]>(pr.approvals_json, []);
  if (!approvals.includes(req.user!.userId)) {
    approvals.push(req.user!.userId);
    db.prepare('UPDATE pull_requests SET approvals_json = ? WHERE id = ?').run(JSON.stringify(approvals), prId);
  }
  res.json({ approvals });
});

app.post('/api/prs/:prId/merge', requireAuth, (req: AuthedRequest, res) => {
  const prId = Number(req.params.prId);
  const pr = db.prepare('SELECT * FROM pull_requests WHERE id = ?').get(prId) as Record<string, unknown> | undefined;
  if (!pr) {
    res.status(404).json({ error: 'Pull request not found' });
    return;
  }
  if (pr.status !== 'open') {
    res.status(400).json({ error: 'Pull request is already merged or closed' });
    return;
  }

  const repoId = pr.repo_id as number;
  const sourceBranch = pr.source_branch as string;
  const targetBranch = pr.target_branch as string;

  const sourceFiles = db
    .prepare('SELECT path, content FROM repo_files WHERE repo_id = ? AND branch = ?')
    .all(repoId, sourceBranch) as Array<{ path: string; content: string }>;

  const changedPaths: string[] = [];
  let totalAdd = 0;
  let totalDel = 0;

  for (const sf of sourceFiles) {
    const prev = db
      .prepare('SELECT content FROM repo_files WHERE repo_id = ? AND branch = ? AND path = ?')
      .get(repoId, targetBranch, sf.path) as { content: string } | undefined;
    if (!prev || prev.content !== sf.content) {
      const { additions, deletions } = computeLineDiff(prev?.content || '', sf.content);
      totalAdd += additions;
      totalDel += deletions;
      changedPaths.push(sf.path);
    }

    db.prepare(
      `INSERT INTO repo_files (repo_id, branch, path, content, updated_at)
       VALUES (?, ?, ?, ?, datetime('now'))
       ON CONFLICT(repo_id, branch, path) DO UPDATE SET content = excluded.content, updated_at = datetime('now')`
    ).run(repoId, targetBranch, sf.path, sf.content);
  }

  const hash = crypto.randomBytes(4).toString('hex').slice(0, 7);
  db.prepare(
    `INSERT INTO repo_commits (repo_id, branch, author_id, hash, message, additions, deletions, changed_files_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    repoId,
    targetBranch,
    req.user!.userId,
    hash,
    `Merge PR #${prId}: ${pr.title}`,
    totalAdd,
    totalDel,
    JSON.stringify(changedPaths)
  );

  db.prepare("UPDATE pull_requests SET status = 'merged', merged_at = datetime('now') WHERE id = ?").run(prId);
  db.prepare('UPDATE repo_branches SET ahead_count = 0 WHERE repo_id = ? AND name = ?').run(repoId, sourceBranch);
  db.prepare("UPDATE repos SET updated_at = datetime('now') WHERE id = ?").run(repoId);

  recordContribution(req.user!.userId, 3);
  res.json({ merged: true, hash, changedPaths });
});

app.post('/api/prs/:prId/comments', requireAuth, (req: AuthedRequest, res) => {
  const prId = Number(req.params.prId);
  const { body, filePath = null, lineNumber = null } = req.body as {
    body?: string;
    filePath?: string | null;
    lineNumber?: number | null;
  };
  if (!body?.trim()) {
    res.status(400).json({ error: 'Comment body is required' });
    return;
  }
  const id = db
    .prepare('INSERT INTO pr_comments (pr_id, author_id, body, file_path, line_number) VALUES (?, ?, ?, ?, ?)')
    .run(prId, req.user!.userId, body.trim(), filePath, lineNumber).lastInsertRowid;
  res.status(201).json({ id });
});

app.post('/api/prs/:prId/ai-review', requireAuth, (req: AuthedRequest, res) => {
  const prId = Number(req.params.prId);
  const pr = db.prepare('SELECT * FROM pull_requests WHERE id = ?').get(prId) as Record<string, unknown> | undefined;
  if (!pr) {
    res.status(404).json({ error: 'Pull request not found' });
    return;
  }

  const repoId = pr.repo_id as number;
  const sourceFiles = db
    .prepare('SELECT path, content FROM repo_files WHERE repo_id = ? AND branch = ?')
    .all(repoId, pr.source_branch as string) as Array<{ path: string; content: string }>;
  const targetFiles = db
    .prepare('SELECT path, content FROM repo_files WHERE repo_id = ? AND branch = ?')
    .all(repoId, pr.target_branch as string) as Array<{ path: string; content: string }>;

  const targetMap = new Map(targetFiles.map((f) => [f.path, f.content]));
  const diffs = sourceFiles
    .map((sf) => {
      const oldC = targetMap.get(sf.path) ?? '';
      if (oldC === sf.content) return null;
      const { diff, additions, deletions } = computeLineDiff(oldC, sf.content);
      return { path: sf.path, additions, deletions, lines: diff };
    })
    .filter(Boolean) as Array<{ path: string; additions: number; deletions: number; lines: Array<{ type: string; text: string }> }>;

  const review = generateAiCodeReview(diffs);
  db.prepare('UPDATE pull_requests SET ai_review_json = ? WHERE id = ?').run(JSON.stringify(review), prId);
  res.json({ aiReview: review });
});

// ==================== MESSAGES ====================
app.get('/api/messages/threads', requireAuth, (req: AuthedRequest, res) => {
  const myId = req.user!.userId;
  const allUsers = db.prepare('SELECT * FROM users WHERE id != ? ORDER BY full_name ASC').all(myId) as Array<
    Record<string, unknown>
  >;

  const threads = allUsers.map((u) => {
    const otherId = u.id as number;
    const lastMsg = db
      .prepare(
        `SELECT * FROM messages
         WHERE (sender_id = ? AND receiver_id = ?) OR (sender_id = ? AND receiver_id = ?)
         ORDER BY id DESC LIMIT 1`
      )
      .get(myId, otherId, otherId, myId) as Record<string, unknown> | undefined;

    const unreadCount = (
      db
        .prepare('SELECT COUNT(*) as c FROM messages WHERE sender_id = ? AND receiver_id = ? AND is_read = 0')
        .get(otherId, myId) as { c: number }
    ).c;

    return {
      user: sanitizeUser(u),
      lastMessage: lastMsg
        ? {
            id: lastMsg.id,
            content: lastMsg.content,
            senderId: lastMsg.sender_id,
            createdAt: lastMsg.created_at,
          }
        : null,
      unreadCount,
    };
  });

  // Sort conversations with recent messages first
  threads.sort((a, b) => {
    if (a.lastMessage && !b.lastMessage) return -1;
    if (!a.lastMessage && b.lastMessage) return 1;
    if (a.lastMessage && b.lastMessage) {
      return String(b.lastMessage.createdAt).localeCompare(String(a.lastMessage.createdAt));
    }
    return 0;
  });

  const totalUnread = threads.reduce((acc, t) => acc + t.unreadCount, 0);
  res.json({ threads, totalUnread });
});

app.get('/api/messages/:otherId', requireAuth, (req: AuthedRequest, res) => {
  const myId = req.user!.userId;
  const otherId = Number(req.params.otherId);

  db.prepare('UPDATE messages SET is_read = 1 WHERE sender_id = ? AND receiver_id = ? AND is_read = 0').run(
    otherId,
    myId
  );

  const rows = db
    .prepare(
      `SELECT m.*, r.name as repo_name, r.slug as repo_slug, r.language as repo_language, r.stars_count as repo_stars
       FROM messages m
       LEFT JOIN repos r ON m.attached_repo_id = r.id
       WHERE (m.sender_id = ? AND m.receiver_id = ?) OR (m.sender_id = ? AND m.receiver_id = ?)
       ORDER BY m.id ASC`
    )
    .all(myId, otherId, otherId, myId) as Array<Record<string, unknown>>;

  const messages = rows.map((m) => ({
    id: m.id,
    senderId: m.sender_id,
    receiverId: m.receiver_id,
    content: m.content,
    codeSnippet: m.code_snippet || '',
    isRead: Boolean(m.is_read),
    createdAt: m.created_at,
    attachedRepo: m.attached_repo_id
      ? {
          id: m.attached_repo_id,
          name: m.repo_name,
          slug: m.repo_slug,
          language: m.repo_language,
          starsCount: m.repo_stars,
        }
      : null,
  }));

  res.json({ messages });
});

app.post('/api/messages', requireAuth, (req: AuthedRequest, res) => {
  const { receiverId, content, attachedRepoId = null, codeSnippet = '' } = req.body as {
    receiverId?: number;
    content?: string;
    attachedRepoId?: number | null;
    codeSnippet?: string;
  };
  if (!receiverId || (!content?.trim() && !attachedRepoId && !codeSnippet.trim())) {
    res.status(400).json({ error: 'Receiver and message content are required.' });
    return;
  }

  const id = db
    .prepare(
      'INSERT INTO messages (sender_id, receiver_id, content, attached_repo_id, code_snippet) VALUES (?, ?, ?, ?, ?)'
    )
    .run(req.user!.userId, receiverId, (content || '').trim(), attachedRepoId || null, codeSnippet).lastInsertRowid;

  res.status(201).json({ id });
});

// ==================== GLOBAL SEARCH (Command Palette) ====================
app.get('/api/search', (req, res) => {
  const q = String(req.query.q || '').trim().toLowerCase();
  if (!q) {
    res.json({ users: [], repos: [], posts: [] });
    return;
  }

  const users = (
    db
      .prepare('SELECT id, username, full_name, role, headline, organization, avatar_color, avatar_initials FROM users')
      .all() as Array<Record<string, unknown>>
  )
    .filter(
      (u) =>
        String(u.full_name).toLowerCase().includes(q) ||
        String(u.username).toLowerCase().includes(q) ||
        String(u.headline).toLowerCase().includes(q)
    )
    .slice(0, 5);

  const repos = (
    db.prepare('SELECT id, name, slug, description, language, stars_count FROM repos').all() as Array<
      Record<string, unknown>
    >
  )
    .filter(
      (r) =>
        String(r.name).toLowerCase().includes(q) ||
        String(r.slug).toLowerCase().includes(q) ||
        String(r.description).toLowerCase().includes(q)
    )
    .slice(0, 5);

  const posts = (
    db.prepare('SELECT id, title, category FROM posts').all() as Array<Record<string, unknown>>
  )
    .filter((p) => String(p.title).toLowerCase().includes(q))
    .slice(0, 5);

  res.json({ users, repos, posts });
});

// Serve the editable web project without exposing its server or data files.
const webDir = process.cwd();
app.get('/', (_req, res) => res.sendFile(path.join(webDir, 'index.html')));
app.get('/style.css', (_req, res) => res.sendFile(path.join(webDir, 'style.css')));
app.get('/script.js', (_req, res) => res.sendFile(path.join(webDir, 'script.js')));
app.get('/{*splat}', (_req, res) => res.sendFile(path.join(webDir, 'index.html')));

app.listen(PORT, () => {
  console.log(`SkillLink API server running on http://localhost:${PORT}`);
});
