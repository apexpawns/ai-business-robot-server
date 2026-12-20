'use strict';
/*
 * AI BUSINESS ROBOT - Server + Database
 * Real multi-user backend: register/login, admin statistics (real DB counts),
 * referral tracking, trial/subscription tracking, support tickets,
 * business records storage, server-side AI API key config.
 *
 * Database: PostgreSQL when DATABASE_URL is set (production on Render),
 * otherwise a local SQLite file (testing only - Render disk is temporary).
 * No fake data. No secrets in code - everything secret comes from env vars.
 */
const express = require('express');
const crypto = require('crypto');
const path = require('path');

const PORT = process.env.PORT || 10000;
const JWT_SECRET = process.env.JWT_SECRET || '';
const DATABASE_URL = process.env.DATABASE_URL || process.env.POSTGRES_URL || process.env.POSTGRES_PRISMA_URL || '';
const AI_API_KEY = process.env.AI_API_KEY || '';
const AI_API_URL = process.env.AI_API_URL || 'https://api.openai.com/v1/chat/completions';
const AI_MODEL = process.env.AI_MODEL || 'gpt-4o-mini';
const CORS_ORIGINS = (process.env.CORS_ORIGINS || 'https://aibusinessrobot.netlify.app,https://ai-business-robot.netlify.app')
  .split(',').map(s => s.trim()).filter(Boolean);

if (!JWT_SECRET || JWT_SECRET.length < 16) {
  console.error('ERROR: JWT_SECRET environment variable set karein (kam az kam 16 characters).');
  process.exit(1);
}

/* ============================== DATABASE ============================== */
let pgPool = null;
let sqliteDb = null;
const DB_TYPE = DATABASE_URL ? 'postgresql' : 'sqlite';

if (DATABASE_URL) {
  const { Pool } = require('pg');
  pgPool = new Pool({
    connectionString: DATABASE_URL,
    max: 1,
    ssl: DATABASE_URL.includes('localhost') ? false : { rejectUnauthorized: false }
  });
} else {
  const { DatabaseSync } = require('node:sqlite');
  sqliteDb = new DatabaseSync(path.join(__dirname, 'data.sqlite'));
  sqliteDb.exec('PRAGMA journal_mode = WAL;');
}

// SQL written with ? placeholders; converted to $1,$2.. for PostgreSQL.
function toPg(sql) {
  let i = 0;
  return sql.replace(/\?/g, () => '$' + (++i));
}
async function dbAll(sql, params = []) {
  if (pgPool) {
    const r = await pgPool.query(toPg(sql), params);
    return r.rows;
  }
  return sqliteDb.prepare(sql).all(...params);
}
async function dbGet(sql, params = []) {
  const rows = await dbAll(sql, params);
  return rows[0] || null;
}
async function dbRun(sql, params = []) {
  if (pgPool) {
    const r = await pgPool.query(toPg(sql), params);
    return r;
  }
  return sqliteDb.prepare(sql).run(...params);
}

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'user',
    referral_code TEXT NOT NULL UNIQUE,
    referred_by TEXT,
    trial_start TEXT NOT NULL,
    subscription_plan TEXT,
    subscription_expiry TEXT,
    status TEXT NOT NULL DEFAULT 'active',
    last_login TEXT,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS referrals (
    id TEXT PRIMARY KEY,
    referrer_id TEXT NOT NULL,
    referred_id TEXT NOT NULL,
    reward_status TEXT NOT NULL DEFAULT 'pending',
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS support_tickets (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    subject TEXT NOT NULL,
    message TEXT NOT NULL,
    reply TEXT,
    status TEXT NOT NULL DEFAULT 'open',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS business_records (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    module TEXT NOT NULL,
    data TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS activity_logs (
    id TEXT PRIMARY KEY,
    user_id TEXT,
    action TEXT NOT NULL,
    detail TEXT,
    created_at TEXT NOT NULL
  )`
];

const DEFAULT_SETTINGS = {
  trial_days: '7',
  plan_6m_name: '6 Months Full Access',
  plan_6m_price_pkr: '2500',
  plan_6m_days: '180',
  plan_1y_name: '1 Year Full Access',
  plan_1y_price_pkr: '5000',
  plan_1y_price_usd: '99',
  plan_1y_days: '365',
  ai_enabled: 'false',
  ai_daily_limit_per_user: '50',
  referral_reward_days: '7'
};

async function initDb() {
  for (const stmt of SCHEMA) await dbRun(stmt);
  for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) {
    const existing = await dbGet('SELECT key FROM settings WHERE key = ?', [k]);
    if (!existing) await dbRun('INSERT INTO settings (key, value) VALUES (?, ?)', [k, v]);
  }
  await seedAdmin();
}

async function getSetting(key, fallback) {
  const row = await dbGet('SELECT value FROM settings WHERE key = ?', [key]);
  return row ? row.value : fallback;
}
async function getAllSettings() {
  const rows = await dbAll('SELECT key, value FROM settings');
  const out = {};
  for (const r of rows) out[r.key] = r.value;
  return out;
}

/* ============================== HELPERS ============================== */
const nowIso = () => new Date().toISOString();
const uid = () => crypto.randomUUID();
const daysFromNow = d => new Date(Date.now() + d * 86400000).toISOString();
const daysAgo = d => new Date(Date.now() - d * 86400000).toISOString();

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return salt + ':' + hash;
}
function verifyPassword(password, stored) {
  const [salt, hash] = String(stored || '').split(':');
  if (!salt || !hash) return false;
  const check = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(hash, 'hex');
  return check.length === expected.length && crypto.timingSafeEqual(check, expected);
}

function b64url(buf) {
  return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function signToken(user) {
  const header = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload = b64url(JSON.stringify({
    sub: user.id, email: user.email, role: user.role,
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + 30 * 86400
  }));
  const sig = b64url(crypto.createHmac('sha256', JWT_SECRET).update(header + '.' + payload).digest());
  return header + '.' + payload + '.' + sig;
}
function verifyToken(token) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) return null;
  const [header, payload, sig] = parts;
  const expected = b64url(crypto.createHmac('sha256', JWT_SECRET).update(header + '.' + payload).digest());
  const a = Buffer.from(sig), b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString());
    if (!data.exp || data.exp < Math.floor(Date.now() / 1000)) return null;
    return data;
  } catch { return null; }
}

const REF_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
async function makeReferralCode() {
  for (let attempt = 0; attempt < 20; attempt++) {
    let code = 'ROBOT-';
    for (let i = 0; i < 6; i++) code += REF_ALPHABET[crypto.randomInt(REF_ALPHABET.length)];
    const existing = await dbGet('SELECT id FROM users WHERE referral_code = ?', [code]);
    if (!existing) return code;
  }
  return 'ROBOT-' + uid().slice(0, 8).toUpperCase();
}

async function logActivity(userId, action, detail) {
  try {
    await dbRun('INSERT INTO activity_logs (id, user_id, action, detail, created_at) VALUES (?, ?, ?, ?, ?)',
      [uid(), userId || null, action, detail || null, nowIso()]);
  } catch (e) { console.error('activity log failed:', e.message); }
}

async function subscriptionStatus(user) {
  const trialDays = parseInt(await getSetting('trial_days', '7'), 10) || 7;
  const trialEnd = new Date(new Date(user.trial_start).getTime() + trialDays * 86400000);
  const now = new Date();
  if (user.subscription_expiry && new Date(user.subscription_expiry) > now) {
    return {
      state: 'premium', plan: user.subscription_plan,
      expiry: user.subscription_expiry,
      days_left: Math.ceil((new Date(user.subscription_expiry) - now) / 86400000)
    };
  }
  if (trialEnd > now) {
    return {
      state: 'trial', plan: 'Free Trial', expiry: trialEnd.toISOString(),
      days_left: Math.ceil((trialEnd - now) / 86400000)
    };
  }
  return { state: 'expired', plan: user.subscription_plan || null, expiry: user.subscription_expiry || trialEnd.toISOString(), days_left: 0 };
}

function publicUser(user) {
  return {
    id: user.id, name: user.name, email: user.email, role: user.role,
    referral_code: user.referral_code, status: user.status,
    trial_start: user.trial_start,
    subscription_plan: user.subscription_plan,
    subscription_expiry: user.subscription_expiry,
    last_login: user.last_login, created_at: user.created_at
  };
}

async function seedAdmin() {
  const email = (process.env.ADMIN_EMAIL || '').trim().toLowerCase();
  const password = process.env.ADMIN_PASSWORD || '';
  if (!email || !password) {
    console.log('ADMIN_EMAIL/ADMIN_PASSWORD set nahi - admin seed skip.');
    return;
  }
  const existing = await dbGet('SELECT id FROM users WHERE email = ?', [email]);
  if (existing) return;
  const code = await makeReferralCode();
  await dbRun(
    `INSERT INTO users (id, name, email, password_hash, role, referral_code, referred_by,
      trial_start, subscription_plan, subscription_expiry, status, last_login, created_at)
     VALUES (?, ?, ?, ?, 'admin', ?, NULL, ?, 'Admin', ?, 'active', NULL, ?)`,
    [uid(), process.env.ADMIN_NAME || 'Admin', email, hashPassword(password), code,
     nowIso(), daysFromNow(3650), nowIso()]
  );
  console.log('Admin account ban gaya:', email);
}

/* ============================== APP / MIDDLEWARE ============================== */
const app = express();
app.use(express.json({ limit: '2mb' }));

app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin && (CORS_ORIGINS.includes('*') || CORS_ORIGINS.includes(origin))) {
    res.setHeader('Access-Control-Allow-Origin', origin);
  } else if (!origin) {
    res.setHeader('Access-Control-Allow-Origin', '*');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

// Simple in-memory rate limit for auth endpoints (per IP).
const authHits = new Map();
function authRateLimit(req, res, next) {
  const ip = req.ip || req.socket.remoteAddress || 'unknown';
  const now = Date.now();
  const hits = (authHits.get(ip) || []).filter(t => now - t < 15 * 60000);
  if (hits.length >= 30) return res.status(429).json({ error: 'Too many attempts. 15 minute baad try karein.' });
  hits.push(now);
  authHits.set(ip, hits);
  next();
}

async function requireAuth(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  const data = verifyToken(token);
  if (!data) return res.status(401).json({ error: 'Login required' });
  const user = await dbGet('SELECT * FROM users WHERE id = ?', [data.sub]);
  if (!user) return res.status(401).json({ error: 'User not found' });
  if (user.status === 'blocked') return res.status(403).json({ error: 'Account blocked. Helpline WhatsApp: 03430391598' });
  req.user = user;
  next();
}
function requireAdmin(req, res, next) {
  if (req.user.role !== 'admin') return res.status(403).json({ error: 'Admin only' });
  next();
}
const wrap = fn => (req, res) => fn(req, res).catch(e => {
  console.error(e);
  res.status(500).json({ error: 'Server error' });
});

/* ============================== HEALTH ============================== */
app.get('/', (req, res) => res.json({
  app: 'AI BUSINESS ROBOT Server', status: 'running', database: DB_TYPE,
  website: 'https://aibusinessrobot.netlify.app/', since: 2026
}));
app.get('/api/health', wrap(async (req, res) => {
  await dbGet('SELECT 1 AS ok');
  res.json({ ok: true, database: DB_TYPE, time: nowIso() });
}));

/* ============================== AUTH ============================== */
app.post('/api/auth/register', authRateLimit, wrap(async (req, res) => {
  const name = String(req.body.name || '').trim();
  const email = String(req.body.email || '').trim().toLowerCase();
  const password = String(req.body.password || '');
  const refCode = String(req.body.referral_code || '').trim().toUpperCase();
  if (!name || !email.includes('@') || password.length < 6) {
    return res.status(400).json({ error: 'Name, sahi email aur kam az kam 6 characters ka password dein.' });
  }
  const existing = await dbGet('SELECT id FROM users WHERE email = ?', [email]);
  if (existing) return res.status(409).json({ error: 'Ye email pehle se registered hai. Login karein.' });

  let referrer = null;
  if (refCode) referrer = await dbGet('SELECT * FROM users WHERE referral_code = ?', [refCode]);

  const user = {
    id: uid(), name, email, password_hash: hashPassword(password), role: 'user',
    referral_code: await makeReferralCode(),
    referred_by: referrer ? referrer.id : null,
    trial_start: nowIso(), subscription_plan: null, subscription_expiry: null,
    status: 'active', last_login: nowIso(), created_at: nowIso()
  };
  await dbRun(
    `INSERT INTO users (id, name, email, password_hash, role, referral_code, referred_by,
      trial_start, subscription_plan, subscription_expiry, status, last_login, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [user.id, user.name, user.email, user.password_hash, user.role, user.referral_code,
     user.referred_by, user.trial_start, user.subscription_plan, user.subscription_expiry,
     user.status, user.last_login, user.created_at]
  );
  if (referrer) {
    await dbRun('INSERT INTO referrals (id, referrer_id, referred_id, reward_status, created_at) VALUES (?, ?, ?, ?, ?)',
      [uid(), referrer.id, user.id, 'pending', nowIso()]);
  }
  await logActivity(user.id, 'register', referrer ? 'referred_by:' + referrer.referral_code : null);
  res.status(201).json({
    token: signToken(user), user: publicUser(user),
    subscription: await subscriptionStatus(user)
  });
}));

app.post('/api/auth/login', authRateLimit, wrap(async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const password = String(req.body.password || '');
  const user = await dbGet('SELECT * FROM users WHERE email = ?', [email]);
  if (!user || !verifyPassword(password, user.password_hash)) {
    return res.status(401).json({ error: 'Email ya password ghalat hai.' });
  }
  if (user.status === 'blocked') {
    return res.status(403).json({ error: 'Account blocked. Helpline WhatsApp: 03430391598' });
  }
  await dbRun('UPDATE users SET last_login = ? WHERE id = ?', [nowIso(), user.id]);
  user.last_login = nowIso();
  await logActivity(user.id, 'login', null);
  res.json({ token: signToken(user), user: publicUser(user), subscription: await subscriptionStatus(user) });
}));

app.get('/api/auth/me', requireAuth, wrap(async (req, res) => {
  res.json({ user: publicUser(req.user), subscription: await subscriptionStatus(req.user) });
}));

/* ============================== USER: REFERRAL / SUBSCRIPTION ============================== */
app.get('/api/referral/me', requireAuth, wrap(async (req, res) => {
  const countRow = await dbGet('SELECT COUNT(*) AS c FROM referrals WHERE referrer_id = ?', [req.user.id]);
  res.json({
    referral_code: req.user.referral_code,
    referral_link: 'https://aibusinessrobot.netlify.app/?ref=' + req.user.referral_code,
    total_invited: Number(countRow.c),
    reward_days: parseInt(await getSetting('referral_reward_days', '7'), 10) || 7,
    note: 'Reward Admin WhatsApp par confirm karega jab invited user paid package lega.'
  });
}));

app.get('/api/referral/my', requireAuth, wrap(async (req, res) => {
  const rows = await dbAll(
    `SELECT r.id, r.reward_status, r.created_at, u.name AS referred_name, u.email AS referred_email
     FROM referrals r JOIN users u ON u.id = r.referred_id
     WHERE r.referrer_id = ? ORDER BY r.created_at DESC`, [req.user.id]);
  res.json({ referrals: rows });
}));

app.get('/api/subscription/me', requireAuth, wrap(async (req, res) => {
  const s = await getAllSettings();
  res.json({
    subscription: await subscriptionStatus(req.user),
    plans: [
      { id: 'trial', name: 'Free Trial', days: Number(s.trial_days), price_pkr: 0 },
      { id: '1y', name: s.plan_1y_name, days: Number(s.plan_1y_days), price_pkr: Number(s.plan_1y_price_pkr), price_usd: Number(s.plan_1y_price_usd) }
    ],
    payment: {
      easypaisa: '03430391598 (Abdul Waheed)',
      jazzcash: '03023655482 (Rashid Ali)',
      helpline_whatsapp: '03430391598',
      note: 'Payment karke screenshot helpline WhatsApp par bhejein. Admin verify karke package activate karega.'
    }
  });
}));

/* ============================== USER: SUPPORT ============================== */
app.post('/api/support/tickets', requireAuth, wrap(async (req, res) => {
  const subject = String(req.body.subject || '').trim();
  const message = String(req.body.message || '').trim();
  if (!subject || !message) return res.status(400).json({ error: 'Subject aur message likhein.' });
  const ticket = {
    id: uid(), user_id: req.user.id, subject, message,
    reply: null, status: 'open', created_at: nowIso(), updated_at: nowIso()
  };
  await dbRun('INSERT INTO support_tickets (id, user_id, subject, message, reply, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    [ticket.id, ticket.user_id, ticket.subject, ticket.message, ticket.reply, ticket.status, ticket.created_at, ticket.updated_at]);
  await logActivity(req.user.id, 'support_ticket', subject);
  res.status(201).json({ ticket });
}));

app.get('/api/support/tickets', requireAuth, wrap(async (req, res) => {
  const rows = await dbAll('SELECT * FROM support_tickets WHERE user_id = ? ORDER BY created_at DESC', [req.user.id]);
  res.json({ tickets: rows });
}));

/* ============================== USER: BUSINESS RECORDS ============================== */
const MODULES = ['shop', 'hotel', 'restaurant', 'school', 'clinic', 'service', 'employee',
  'customers', 'suppliers', 'products', 'khata', 'invoice', 'poster', 'orders', 'general'];
function checkModule(req, res) {
  if (!MODULES.includes(req.params.module)) {
    res.status(400).json({ error: 'Unknown module. Allowed: ' + MODULES.join(', ') });
    return false;
  }
  return true;
}

app.get('/api/records/:module', requireAuth, wrap(async (req, res) => {
  if (!checkModule(req, res)) return;
  const rows = await dbAll(
    'SELECT * FROM business_records WHERE user_id = ? AND module = ? ORDER BY updated_at DESC',
    [req.user.id, req.params.module]);
  res.json({ records: rows.map(r => ({ ...r, data: JSON.parse(r.data) })) });
}));

app.post('/api/records/:module', requireAuth, wrap(async (req, res) => {
  if (!checkModule(req, res)) return;
  if (!req.body || typeof req.body !== 'object') return res.status(400).json({ error: 'JSON data bhejein.' });
  const rec = {
    id: uid(), user_id: req.user.id, module: req.params.module,
    data: JSON.stringify(req.body.data !== undefined ? req.body.data : req.body),
    created_at: nowIso(), updated_at: nowIso()
  };
  await dbRun('INSERT INTO business_records (id, user_id, module, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
    [rec.id, rec.user_id, rec.module, rec.data, rec.created_at, rec.updated_at]);
  res.status(201).json({ record: { ...rec, data: JSON.parse(rec.data) } });
}));

app.put('/api/records/:module/:id', requireAuth, wrap(async (req, res) => {
  if (!checkModule(req, res)) return;
  const existing = await dbGet('SELECT * FROM business_records WHERE id = ? AND user_id = ? AND module = ?',
    [req.params.id, req.user.id, req.params.module]);
  if (!existing) return res.status(404).json({ error: 'Record not found' });
  const data = JSON.stringify(req.body.data !== undefined ? req.body.data : req.body);
  await dbRun('UPDATE business_records SET data = ?, updated_at = ? WHERE id = ?', [data, nowIso(), req.params.id]);
  const updated = await dbGet('SELECT * FROM business_records WHERE id = ?', [req.params.id]);
  res.json({ record: { ...updated, data: JSON.parse(updated.data) } });
}));

app.delete('/api/records/:module/:id', requireAuth, wrap(async (req, res) => {
  if (!checkModule(req, res)) return;
  const existing = await dbGet('SELECT id FROM business_records WHERE id = ? AND user_id = ? AND module = ?',
    [req.params.id, req.user.id, req.params.module]);
  if (!existing) return res.status(404).json({ error: 'Record not found' });
  await dbRun('DELETE FROM business_records WHERE id = ?', [req.params.id]);
  res.json({ deleted: true });
}));

app.get('/api/export/me', requireAuth, wrap(async (req, res) => {
  const records = await dbAll('SELECT * FROM business_records WHERE user_id = ? ORDER BY module, created_at', [req.user.id]);
  const tickets = await dbAll('SELECT * FROM support_tickets WHERE user_id = ?', [req.user.id]);
  res.json({
    exported_at: nowIso(), user: publicUser(req.user),
    subscription: await subscriptionStatus(req.user),
    records: records.map(r => ({ ...r, data: JSON.parse(r.data) })),
    support_tickets: tickets
  });
}));

/* ============================== AI (server-side key) ============================== */
app.post('/api/ai/chat', requireAuth, wrap(async (req, res) => {
  const enabled = (await getSetting('ai_enabled', 'false')) === 'true';
  if (!enabled || !AI_API_KEY) {
    return res.status(503).json({
      error: 'Cloud AI abhi server par configure nahi hai. Admin AI_API_KEY set karke ai_enabled on kare.'
    });
  }
  const limit = parseInt(await getSetting('ai_daily_limit_per_user', '50'), 10) || 50;
  const todayStart = new Date(); todayStart.setUTCHours(0, 0, 0, 0);
  const used = await dbGet(
    "SELECT COUNT(*) AS c FROM activity_logs WHERE user_id = ? AND action = 'ai_request' AND created_at >= ?",
    [req.user.id, todayStart.toISOString()]);
  if (Number(used.c) >= limit) return res.status(429).json({ error: 'Aaj ki AI limit khatam ho gayi hai.' });

  const message = String(req.body.message || '').trim();
  if (!message) return res.status(400).json({ error: 'Message likhein.' });
  await logActivity(req.user.id, 'ai_request', message.slice(0, 120));

  const resp = await fetch(AI_API_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + AI_API_KEY },
    body: JSON.stringify({
      model: AI_MODEL,
      messages: [
        { role: 'system', content: 'You are AI BUSINESS ROBOT, a helpful business assistant for small shop owners. Answer briefly and practically.' },
        { role: 'user', content: message }
      ]
    })
  });
  if (!resp.ok) return res.status(502).json({ error: 'AI service error: ' + resp.status });
  const data = await resp.json();
  const reply = data.choices && data.choices[0] && data.choices[0].message
    ? data.choices[0].message.content : '';
  res.json({ reply });
}));

/* ============================== ADMIN ============================== */
async function count(sql, params = []) {
  const row = await dbGet(sql, params);
  return Number(row ? row.c : 0);
}

app.get('/api/admin/stats', requireAuth, requireAdmin, wrap(async (req, res) => {
  const trialDays = parseInt(await getSetting('trial_days', '7'), 10) || 7;
  const todayStart = new Date(); todayStart.setUTCHours(0, 0, 0, 0);
  const now = nowIso();
  const trialCutoff = daysAgo(trialDays);
  const stats = {
    total_users: await count("SELECT COUNT(*) AS c FROM users WHERE role = 'user'"),
    active_users_30d: await count("SELECT COUNT(*) AS c FROM users WHERE role = 'user' AND last_login >= ?", [daysAgo(30)]),
    inactive_users_30d: await count("SELECT COUNT(*) AS c FROM users WHERE role = 'user' AND (last_login IS NULL OR last_login < ?)", [daysAgo(30)]),
    new_today: await count("SELECT COUNT(*) AS c FROM users WHERE role = 'user' AND created_at >= ?", [todayStart.toISOString()]),
    new_this_week: await count("SELECT COUNT(*) AS c FROM users WHERE role = 'user' AND created_at >= ?", [daysAgo(7)]),
    new_this_month: await count("SELECT COUNT(*) AS c FROM users WHERE role = 'user' AND created_at >= ?", [daysAgo(30)]),
    trial_users: await count(
      "SELECT COUNT(*) AS c FROM users WHERE role = 'user' AND trial_start >= ? AND (subscription_expiry IS NULL OR subscription_expiry <= ?)",
      [trialCutoff, now]),
    premium_users: await count(
      "SELECT COUNT(*) AS c FROM users WHERE role = 'user' AND subscription_expiry > ?", [now]),
    expired_users: await count(
      "SELECT COUNT(*) AS c FROM users WHERE role = 'user' AND trial_start < ? AND (subscription_expiry IS NULL OR subscription_expiry <= ?)",
      [trialCutoff, now]),
    blocked_users: await count("SELECT COUNT(*) AS c FROM users WHERE status = 'blocked'"),
    total_referrals: await count('SELECT COUNT(*) AS c FROM referrals'),
    open_support_tickets: await count("SELECT COUNT(*) AS c FROM support_tickets WHERE status = 'open'"),
    total_business_records: await count('SELECT COUNT(*) AS c FROM business_records'),
    ai_requests_total: await count("SELECT COUNT(*) AS c FROM activity_logs WHERE action = 'ai_request'"),
    ai_requests_today: await count(
      "SELECT COUNT(*) AS c FROM activity_logs WHERE action = 'ai_request' AND created_at >= ?",
      [todayStart.toISOString()])
  };
  res.json({ stats, generated_at: now, note: 'Ye numbers asal database se hain, fake nahi.' });
}));

app.get('/api/admin/users', requireAuth, requireAdmin, wrap(async (req, res) => {
  const search = String(req.query.search || '').trim().toLowerCase();
  const filter = String(req.query.filter || 'all');
  let rows = await dbAll('SELECT * FROM users ORDER BY created_at DESC LIMIT 500');
  if (search) {
    rows = rows.filter(u =>
      u.name.toLowerCase().includes(search) ||
      u.email.toLowerCase().includes(search) ||
      u.referral_code.toLowerCase().includes(search));
  }
  const withStatus = [];
  for (const u of rows) {
    const sub = await subscriptionStatus(u);
    withStatus.push({ ...publicUser(u), subscription_state: sub.state, days_left: sub.days_left });
  }
  const filtered = filter === 'all' ? withStatus
    : filter === 'blocked' ? withStatus.filter(u => u.status === 'blocked')
    : withStatus.filter(u => u.subscription_state === filter);
  res.json({ users: filtered, total: filtered.length });
}));

app.post('/api/admin/users/:id/block', requireAuth, requireAdmin, wrap(async (req, res) => {
  await dbRun("UPDATE users SET status = 'blocked' WHERE id = ? AND role = 'user'", [req.params.id]);
  await logActivity(req.user.id, 'admin_block_user', req.params.id);
  res.json({ ok: true, status: 'blocked' });
}));
app.post('/api/admin/users/:id/unblock', requireAuth, requireAdmin, wrap(async (req, res) => {
  await dbRun("UPDATE users SET status = 'active' WHERE id = ?", [req.params.id]);
  await logActivity(req.user.id, 'admin_unblock_user', req.params.id);
  res.json({ ok: true, status: 'active' });
}));
app.post('/api/admin/users/:id/activate', requireAuth, requireAdmin, wrap(async (req, res) => {
  await dbRun("UPDATE users SET status = 'active' WHERE id = ?", [req.params.id]);
  await logActivity(req.user.id, 'admin_activate_user', req.params.id);
  res.json({ ok: true, status: 'active' });
}));

// Payment verify karne ke baad Admin package activate karta hai.
// Body: { "plan": "6m" } ya { "plan": "1y" } ya { "plan": "Custom", "days": 30 }
app.post('/api/admin/users/:id/subscription', requireAuth, requireAdmin, wrap(async (req, res) => {
  const plan = String(req.body.plan || '');
  const s = await getAllSettings();
  let planName, days;
  if (plan === '6m') { planName = s.plan_6m_name; days = Number(s.plan_6m_days); }
  else if (plan === '1y') { planName = s.plan_1y_name; days = Number(s.plan_1y_days); }
  else if (plan && Number(req.body.days) > 0) { planName = plan; days = Number(req.body.days); }
  else return res.status(400).json({ error: 'plan "6m", "1y" ya custom plan + days dein.' });

  const user = await dbGet('SELECT * FROM users WHERE id = ?', [req.params.id]);
  if (!user) return res.status(404).json({ error: 'User not found' });
  // Agar purani subscription baqi hai to usi se aage badhayein.
  const base = user.subscription_expiry && new Date(user.subscription_expiry) > new Date()
    ? new Date(user.subscription_expiry).getTime() : Date.now();
  const expiry = new Date(base + days * 86400000).toISOString();
  await dbRun('UPDATE users SET subscription_plan = ?, subscription_expiry = ? WHERE id = ?',
    [planName, expiry, req.params.id]);
  await logActivity(req.user.id, 'admin_set_subscription', req.params.id + ' ' + planName + ' till ' + expiry);
  res.json({ ok: true, plan: planName, expiry });
}));

app.get('/api/admin/referrals', requireAuth, requireAdmin, wrap(async (req, res) => {
  const rows = await dbAll(
    `SELECT r.id, r.reward_status, r.created_at,
            a.name AS referrer_name, a.email AS referrer_email, a.referral_code,
            b.name AS referred_name, b.email AS referred_email,
            b.subscription_expiry AS referred_subscription_expiry
     FROM referrals r
     JOIN users a ON a.id = r.referrer_id
     JOIN users b ON b.id = r.referred_id
     ORDER BY r.created_at DESC LIMIT 500`);
  res.json({ referrals: rows });
}));

app.patch('/api/admin/referrals/:id', requireAuth, requireAdmin, wrap(async (req, res) => {
  const status = String(req.body.reward_status || '');
  if (!['pending', 'approved', 'paid', 'rejected'].includes(status)) {
    return res.status(400).json({ error: 'reward_status: pending/approved/paid/rejected' });
  }
  await dbRun('UPDATE referrals SET reward_status = ? WHERE id = ?', [status, req.params.id]);
  res.json({ ok: true, reward_status: status });
}));

app.get('/api/admin/support/tickets', requireAuth, requireAdmin, wrap(async (req, res) => {
  const rows = await dbAll(
    `SELECT t.*, u.name AS user_name, u.email AS user_email
     FROM support_tickets t JOIN users u ON u.id = t.user_id
     ORDER BY t.created_at DESC LIMIT 500`);
  res.json({ tickets: rows });
}));

app.patch('/api/admin/support/tickets/:id', requireAuth, requireAdmin, wrap(async (req, res) => {
  const status = String(req.body.status || '');
  if (!['open', 'in_progress', 'closed'].includes(status)) {
    return res.status(400).json({ error: 'status: open/in_progress/closed' });
  }
  const reply = req.body.reply !== undefined ? String(req.body.reply) : null;
  if (reply !== null) {
    await dbRun('UPDATE support_tickets SET status = ?, reply = ?, updated_at = ? WHERE id = ?',
      [status, reply, nowIso(), req.params.id]);
  } else {
    await dbRun('UPDATE support_tickets SET status = ?, updated_at = ? WHERE id = ?',
      [status, nowIso(), req.params.id]);
  }
  res.json({ ok: true, status });
}));

app.get('/api/admin/settings', requireAuth, requireAdmin, wrap(async (req, res) => {
  const s = await getAllSettings();
  res.json({
    settings: s,
    ai_api_key_configured: Boolean(AI_API_KEY),
    ai_model: AI_MODEL,
    note: 'AI API key sirf server environment mein hai, yahan kabhi show nahi hogi.'
  });
}));

const EDITABLE_SETTINGS = Object.keys(DEFAULT_SETTINGS);
app.put('/api/admin/settings', requireAuth, requireAdmin, wrap(async (req, res) => {
  const updates = req.body || {};
  for (const [key, value] of Object.entries(updates)) {
    if (!EDITABLE_SETTINGS.includes(key)) continue;
    const existing = await dbGet('SELECT key FROM settings WHERE key = ?', [key]);
    if (existing) await dbRun('UPDATE settings SET value = ? WHERE key = ?', [String(value), key]);
    else await dbRun('INSERT INTO settings (key, value) VALUES (?, ?)', [key, String(value)]);
  }
  await logActivity(req.user.id, 'admin_update_settings', Object.keys(updates).join(','));
  res.json({ ok: true, settings: await getAllSettings() });
}));

app.get('/api/admin/ai/usage', requireAuth, requireAdmin, wrap(async (req, res) => {
  const todayStart = new Date(); todayStart.setUTCHours(0, 0, 0, 0);
  res.json({
    ai_enabled: (await getSetting('ai_enabled', 'false')) === 'true',
    ai_api_key_configured: Boolean(AI_API_KEY),
    ai_model: AI_MODEL,
    requests_total: await count("SELECT COUNT(*) AS c FROM activity_logs WHERE action = 'ai_request'"),
    requests_today: await count(
      "SELECT COUNT(*) AS c FROM activity_logs WHERE action = 'ai_request' AND created_at >= ?",
      [todayStart.toISOString()]),
    daily_limit_per_user: Number(await getSetting('ai_daily_limit_per_user', '50'))
  });
}));

app.get('/api/admin/activity', requireAuth, requireAdmin, wrap(async (req, res) => {
  const rows = await dbAll('SELECT * FROM activity_logs ORDER BY created_at DESC LIMIT 200');
  res.json({ activity: rows });
}));

/* ============================== START ============================== */
app.use((req, res) => res.status(404).json({ error: 'Not found' }));

let dbReady = null;
function ensureDb() {
  if (!dbReady) dbReady = initDb();
  return dbReady;
}
if (process.env.VERCEL) {
  module.exports = async (req, res) => {
    try { await ensureDb(); } catch (e) { return res.status(500).json({ error: 'Database init failed' }); }
    return app(req, res);
  };
} else {
  ensureDb()
    .then(() => {
      app.listen(PORT, () => {
        console.log('AI BUSINESS ROBOT Server running on port ' + PORT + ' | Database: ' + DB_TYPE);
      });
    })
    .catch(e => { console.error('Database init failed:', e); process.exit(1); });
  module.exports = app;
}
