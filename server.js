const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const dns = require('node:dns');
const { URL } = require('node:url');
const { Pool } = require('pg');

const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const DATA_DIR = path.join(ROOT, 'data');
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
const SCHEMA_PATH = path.join(ROOT, 'db', 'schema.sql');
const ENV_PATH = path.join(ROOT, '.env');
const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 7;

fs.mkdirSync(PUBLIC_DIR, { recursive: true });
fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

function loadEnvFile(filePath) {
  if (!fs.existsSync(filePath)) return;
  const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const separatorIndex = line.indexOf('=');
    if (separatorIndex === -1) continue;
    const key = line.slice(0, separatorIndex).trim();
    let value = line.slice(separatorIndex + 1).trim();
    if (!key || process.env[key]) continue;
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    process.env[key] = value;
  }
}

loadEnvFile(ENV_PATH);

// Prefer IPv4 first because some networks time out on Supabase's IPv6 resolution.
dns.setDefaultResultOrder('ipv4first');

const PORT = Number(process.env.PORT || 3000);
const DATABASE_URL = process.env.SUPABASE_DB_URL || process.env.DATABASE_URL || '';

if (!DATABASE_URL) {
  throw new Error('Set SUPABASE_DB_URL or DATABASE_URL to your Supabase Postgres connection string before starting the server.');
}

const pool = new Pool({
  connectionString: DATABASE_URL,
  ssl: DATABASE_URL.includes('sslmode=disable') ? false : { rejectUnauthorized: false }
});

function now() {
  return new Date().toISOString();
}

function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.pbkdf2Sync(password, salt, 120000, 32, 'sha256').toString('hex');
  return `${salt}:${hash}`;
}

function verifyPassword(password, stored) {
  const [salt, hash] = String(stored).split(':');
  if (!salt || !hash) return false;
  const candidate = crypto.pbkdf2Sync(password, salt, 120000, 32, 'sha256').toString('hex');
  return crypto.timingSafeEqual(Buffer.from(hash, 'hex'), Buffer.from(candidate, 'hex'));
}

function hashApiKey(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function randomToken(bytes = 24) {
  return crypto.randomBytes(bytes).toString('hex');
}

async function query(text, params = []) {
  return pool.query(text, params);
}

async function one(text, params = []) {
  const result = await query(text, params);
  return result.rows[0] || null;
}

async function all(text, params = []) {
  const result = await query(text, params);
  return result.rows;
}

async function runSchema() {
  const schema = fs.readFileSync(SCHEMA_PATH, 'utf8');
  await query(schema);
}

async function setSetting(key, value) {
  await query(`
    INSERT INTO settings (setting_key, setting_value, updated_at)
    VALUES ($1, $2::jsonb, $3::timestamptz)
    ON CONFLICT (setting_key)
    DO UPDATE SET setting_value = EXCLUDED.setting_value, updated_at = EXCLUDED.updated_at
  `, [key, JSON.stringify(value), now()]);
}

async function getSetting(key, fallback) {
  const row = await one('SELECT setting_value FROM settings WHERE setting_key = $1', [key]);
  return row ? row.setting_value : fallback;
}

async function logAudit(actor, action, targetType, targetId, details = {}) {
  await query(`
    INSERT INTO audit_logs (actor_user_id, actor_name, action, target_type, target_id, details_json, created_at)
    VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::timestamptz)
  `, [actor?.id || null, actor?.name || 'System', action, targetType, String(targetId), JSON.stringify(details), now()]);
}

async function addHistory(ticketId, actor, eventType, details = {}) {
  await query(`
    INSERT INTO ticket_history (ticket_id, actor_user_id, actor_name, event_type, details_json, created_at)
    VALUES ($1, $2, $3, $4, $5::jsonb, $6::timestamptz)
  `, [ticketId, actor?.id || null, actor?.name || 'System', eventType, JSON.stringify(details), now()]);
}

async function seed() {
  await query(`
    UPDATE users
    SET role = 'project_manager'
    WHERE role = 'agent'
  `);
  await query(`
    UPDATE users
    SET name = 'Ava Project Manager'
    WHERE role = 'project_manager' AND name = 'Ava Agent'
  `);

  await setSetting('priority_options', ['Low', 'Medium', 'High', 'Critical']);
  await setSetting('impact_options', ['Low', 'Medium', 'High']);
  await setSetting('urgency_options', ['Low', 'Medium', 'High']);
  await setSetting('ticket_id_config', { prefix: 'IT', format: '{PREFIX}-{YYYY}{MM}-{SEQ}' });
  await setSetting('attachment_settings', { maxFileSizeMb: 5, maxFilesPerMessage: 5 });

  const departmentCount = Number((await one('SELECT COUNT(*)::int AS count FROM departments')).count);
  if (departmentCount === 0) {
    const createdAt = now();
    const it = await one('INSERT INTO departments (name, description, created_at) VALUES ($1, $2, $3::timestamptz) RETURNING id', ['IT', 'Internal IT support and incident management.', createdAt]);
    const hr = await one('INSERT INTO departments (name, description, created_at) VALUES ($1, $2, $3::timestamptz) RETURNING id', ['HR', 'Internal HR and people operations support.', createdAt]);
    const finance = await one('INSERT INTO departments (name, description, created_at) VALUES ($1, $2, $3::timestamptz) RETURNING id', ['Finance', 'Finance and reimbursement support.', createdAt]);

    for (const name of ['Access Issue', 'Hardware', 'Software', 'Network']) {
      await query('INSERT INTO categories (department_id, name, created_at) VALUES ($1, $2, $3::timestamptz)', [it.id, name, createdAt]);
    }
    for (const name of ['Payroll', 'Leave', 'Policy']) {
      await query('INSERT INTO categories (department_id, name, created_at) VALUES ($1, $2, $3::timestamptz)', [hr.id, name, createdAt]);
    }
    for (const name of ['Expense', 'Invoice', 'Procurement']) {
      await query('INSERT INTO categories (department_id, name, created_at) VALUES ($1, $2, $3::timestamptz)', [finance.id, name, createdAt]);
    }

    await query(`
      INSERT INTO form_fields (department_id, label, field_key, field_type, options_json, is_required, created_at)
      VALUES
      ($1, 'Affected Asset', 'affectedAsset', 'text', '[]'::jsonb, TRUE, $4::timestamptz),
      ($1, 'Environment', 'environment', 'select', '["Office","Remote","VPN"]'::jsonb, TRUE, $4::timestamptz),
      ($2, 'Employee ID', 'employeeId', 'text', '[]'::jsonb, TRUE, $4::timestamptz),
      ($3, 'Cost Center', 'costCenter', 'text', '[]'::jsonb, TRUE, $4::timestamptz)
    `, [it.id, hr.id, finance.id, createdAt]);

      await query(`
        INSERT INTO sla_policies (
          department_id, name, first_response_minutes, resolution_minutes,
        business_hours_start, business_hours_end, pause_statuses_json,
        escalation_rule, created_at, updated_at
      )
      VALUES
      ($1, 'IT Default', 30, 480, '09:00', '18:00', '["Pending"]'::jsonb, 'Escalate when critical or breached.', $4::timestamptz, $4::timestamptz),
      ($2, 'HR Default', 60, 1440, '09:00', '18:00', '["Pending"]'::jsonb, 'Notify HR lead on breach.', $4::timestamptz, $4::timestamptz),
        ($3, 'Finance Default', 90, 2880, '09:00', '18:00', '["Pending"]'::jsonb, 'Notify finance manager on breach.', $4::timestamptz, $4::timestamptz)
      `, [it.id, hr.id, finance.id, createdAt]);

      await query(`
        INSERT INTO projects (department_id, name, code, description, active, created_at)
        VALUES
        ($1, 'IT Operations', 'IT-OPS', 'Core IT operations and access support.', TRUE, $4::timestamptz),
        ($1, 'Infrastructure', 'IT-INFRA', 'Infrastructure, network, and platform support.', TRUE, $4::timestamptz),
        ($2, 'People Operations', 'HR-OPS', 'HR workflows and employee services.', TRUE, $4::timestamptz),
        ($3, 'Finance Shared Services', 'FIN-OPS', 'Finance operations and approvals.', TRUE, $4::timestamptz)
      `, [it.id, hr.id, finance.id, createdAt]);
    }

  const userCount = Number((await one('SELECT COUNT(*)::int AS count FROM users')).count);
  if (userCount === 0) {
    const departments = await all('SELECT id, name FROM departments');
    const deptByName = Object.fromEntries(departments.map((department) => [department.name, department.id]));
    const createdAt = now();
    await query(`
      INSERT INTO users (name, email, password_hash, role, department_id, active, created_at)
      VALUES
      ($1, $2, $3, 'admin', $4, TRUE, $7::timestamptz),
      ($5, $6, $8, 'project_manager', $4, TRUE, $7::timestamptz),
      ($9, $10, $11, 'employee', $4, TRUE, $7::timestamptz)
    `, [
      'System Admin',
      'admin@company.com',
      hashPassword('Admin@123'),
      deptByName.IT,
      'Ava Agent',
      'agent@company.com',
      createdAt,
      hashPassword('Agent@123'),
      'Ethan Employee',
      'employee@company.com',
      hashPassword('Employee@123')
      ]);
    }

    const projectCount = Number((await one('SELECT COUNT(*)::int AS count FROM projects')).count);
    if (projectCount === 0) {
      const departments = await all('SELECT id, name FROM departments');
      const deptByName = Object.fromEntries(departments.map((department) => [department.name, department.id]));
      const createdAt = now();
      await query(`
        INSERT INTO projects (department_id, name, code, description, active, created_at)
        VALUES
        ($1, 'IT Operations', 'IT-OPS', 'Core IT operations and access support.', TRUE, $4::timestamptz),
        ($1, 'Infrastructure', 'IT-INFRA', 'Infrastructure, network, and platform support.', TRUE, $4::timestamptz),
        ($2, 'People Operations', 'HR-OPS', 'HR workflows and employee services.', TRUE, $4::timestamptz),
        ($3, 'Finance Shared Services', 'FIN-OPS', 'Finance operations and approvals.', TRUE, $4::timestamptz)
      `, [deptByName.IT, deptByName.HR, deptByName.Finance, createdAt]);
    }

    const membershipCount = Number((await one('SELECT COUNT(*)::int AS count FROM project_memberships')).count);
    if (membershipCount === 0) {
      const users = await all('SELECT id, email FROM users');
      const projects = await all('SELECT id, code FROM projects');
      const userByEmail = Object.fromEntries(users.map((user) => [user.email, user]));
      const projectByCode = Object.fromEntries(projects.map((project) => [project.code, project]));
      const createdAt = now();

      if (userByEmail['agent@company.com'] && projectByCode['IT-OPS']) {
        await query(`
          INSERT INTO project_memberships (project_id, user_id, membership_role, created_at)
          VALUES ($1, $2, 'project_manager', $3::timestamptz)
          ON CONFLICT (project_id, user_id, membership_role) DO NOTHING
        `, [projectByCode['IT-OPS'].id, userByEmail['agent@company.com'].id, createdAt]);
      }

      if (userByEmail['employee@company.com'] && projectByCode['IT-OPS']) {
        await query(`
          INSERT INTO project_memberships (project_id, user_id, membership_role, created_at)
          VALUES ($1, $2, 'employee', $3::timestamptz)
          ON CONFLICT (project_id, user_id, membership_role) DO NOTHING
        `, [projectByCode['IT-OPS'].id, userByEmail['employee@company.com'].id, createdAt]);
      }
    }
  }

function contentType(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  return {
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.txt': 'text/plain; charset=utf-8'
  }[ext] || 'application/octet-stream';
}

function send(res, status, data, type = 'application/json; charset=utf-8') {
  res.writeHead(status, { 'Content-Type': type });
  res.end(type.includes('application/json') ? JSON.stringify(data) : data);
}

function parseCookies(req) {
  const cookieHeader = req.headers.cookie || '';
  return cookieHeader.split(';').reduce((acc, part) => {
    const [key, ...rest] = part.trim().split('=');
    if (!key) return acc;
    acc[key] = decodeURIComponent(rest.join('='));
    return acc;
  }, {});
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 15 * 1024 * 1024) {
        reject(new Error('Request body too large.'));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('Invalid JSON payload.'));
      }
    });
    req.on('error', reject);
  });
}

async function getSessionUser(req) {
  const token = parseCookies(req).session;
  if (!token) return null;
  const row = await one(`
    SELECT users.id, users.name, users.email, users.role, users.department_id, users.active
    FROM sessions
    JOIN users ON users.id = sessions.user_id
    WHERE sessions.token = $1 AND sessions.expires_at > $2::timestamptz
  `, [token, now()]);
  return row && row.active ? row : null;
}

async function requireAuth(req, res) {
  const user = await getSessionUser(req);
  if (!user) {
    send(res, 401, { error: 'Authentication required.' });
    return null;
  }
  return user;
}

async function requireRole(req, res, roles) {
  const user = await requireAuth(req, res);
  if (!user) return null;
  const effectiveRole = user.role === 'agent' ? 'project_manager' : user.role;
  if (!roles.includes(effectiveRole)) {
    send(res, 403, { error: 'Insufficient permissions.' });
    return null;
  }
  return { ...user, role: effectiveRole };
}

async function getDepartmentMap() {
  return all('SELECT id, name, description, created_at FROM departments ORDER BY name');
}

async function getConfigSnapshot() {
  return {
    priorities: await getSetting('priority_options', ['Low', 'Medium', 'High', 'Critical']),
    impacts: await getSetting('impact_options', ['Low', 'Medium', 'High']),
    urgencies: await getSetting('urgency_options', ['Low', 'Medium', 'High']),
    ticketIdConfig: await getSetting('ticket_id_config', { prefix: 'IT', format: '{PREFIX}-{YYYY}{MM}-{SEQ}' }),
    attachmentSettings: await getSetting('attachment_settings', { maxFileSizeMb: 5, maxFilesPerMessage: 5 })
  };
}

async function getBootstrapPayload(user) {
  const [config, departments, projects, categories, formFields, slaPolicies, users, memberships] = await Promise.all([
    getConfigSnapshot(),
    all('SELECT id, name, description FROM departments ORDER BY name'),
    all('SELECT id, department_id, name, code, description, active FROM projects ORDER BY name'),
    all('SELECT id, department_id, name FROM categories ORDER BY name'),
    all(`
      SELECT id, department_id, label, field_key, field_type, options_json, is_required
      FROM form_fields
      ORDER BY department_id, id
    `),
    all(`
      SELECT id, department_id, name, first_response_minutes, resolution_minutes,
        business_hours_start, business_hours_end, pause_statuses_json, escalation_rule
      FROM sla_policies
      ORDER BY department_id, id
    `),
    user.role === 'admin' || user.role === 'project_manager'
      ? all('SELECT id, name, email, role, department_id, active FROM users ORDER BY role, name')
      : Promise.resolve([]),
    user.role === 'admin' || user.role === 'project_manager'
      ? all('SELECT id, project_id, user_id, membership_role, created_at FROM project_memberships ORDER BY created_at DESC, id DESC')
      : all('SELECT id, project_id, user_id, membership_role, created_at FROM project_memberships WHERE user_id = $1 ORDER BY created_at DESC, id DESC', [user.id])
  ]);

  return {
    user,
    config,
    departments,
    projects,
    categories,
    formFields: formFields.map((row) => ({ ...row, options: row.options_json || [] })),
    slaPolicies: slaPolicies.map((row) => ({ ...row, pause_statuses: row.pause_statuses_json || ['Pending'] })),
    users,
    memberships
  };
}

async function getUserProjectMemberships(userId) {
  return all(`
    SELECT project_memberships.project_id, project_memberships.membership_role, projects.department_id
    FROM project_memberships
    JOIN projects ON projects.id = project_memberships.project_id
    WHERE project_memberships.user_id = $1
  `, [userId]);
}

async function getScopedProjectIds(user, membershipRoles = []) {
  if (user.role === 'admin') return null;
  const memberships = await getUserProjectMemberships(user.id);
  return memberships
    .filter((membership) => membershipRoles.length === 0 || membershipRoles.includes(membership.membership_role))
    .map((membership) => Number(membership.project_id));
}

async function canUserAccessProject(user, projectId, membershipRoles = []) {
  if (user.role === 'admin') return true;
  const projectIds = await getScopedProjectIds(user, membershipRoles);
  return projectIds.includes(Number(projectId));
}

async function generateTicketNumber() {
  const config = await getSetting('ticket_id_config', { prefix: 'IT', format: '{PREFIX}-{YYYY}{MM}-{SEQ}' });
  const prefix = config.prefix || 'IT';
  const date = new Date();
  const YYYY = String(date.getUTCFullYear());
  const MM = String(date.getUTCMonth() + 1).padStart(2, '0');
  const seqBase = `${prefix}-${YYYY}${MM}`;
  const row = await one('SELECT COUNT(*)::int AS count FROM tickets WHERE ticket_number LIKE $1', [`${seqBase}%`]);
  const count = Number(row.count) + 1;
  return String(config.format || '{PREFIX}-{YYYY}{MM}-{SEQ}')
    .replace('{PREFIX}', prefix)
    .replace('{YYYY}', YYYY)
    .replace('{MM}', MM)
    .replace('{SEQ}', String(count).padStart(4, '0'));
}

function currentMinutes(timeText) {
  const [hour, minute] = String(timeText || '09:00').split(':').map((part) => Number(part || 0));
  return (hour * 60) + minute;
}

function addBusinessMinutes(startIso, minutesToAdd, policy) {
  const startMinutes = currentMinutes(policy?.business_hours_start || '09:00');
  const endMinutes = currentMinutes(policy?.business_hours_end || '18:00');
  let remaining = Number(minutesToAdd || 0);
  let cursor = new Date(startIso);

  while (remaining > 0) {
    const dayStart = new Date(cursor);
    dayStart.setUTCHours(0, 0, 0, 0);
    const workStart = new Date(dayStart);
    workStart.setUTCHours(Math.floor(startMinutes / 60), startMinutes % 60, 0, 0);
    const workEnd = new Date(dayStart);
    workEnd.setUTCHours(Math.floor(endMinutes / 60), endMinutes % 60, 0, 0);

    if (cursor < workStart) cursor = new Date(workStart);

    if (cursor >= workEnd) {
      cursor = new Date(dayStart);
      cursor.setUTCDate(cursor.getUTCDate() + 1);
      cursor.setUTCHours(Math.floor(startMinutes / 60), startMinutes % 60, 0, 0);
      continue;
    }

    const availableToday = Math.floor((workEnd.getTime() - cursor.getTime()) / 60000);
    const used = Math.min(availableToday, remaining);
    cursor = new Date(cursor.getTime() + used * 60000);
    remaining -= used;

    if (remaining > 0) {
      cursor = new Date(dayStart);
      cursor.setUTCDate(cursor.getUTCDate() + 1);
      cursor.setUTCHours(Math.floor(startMinutes / 60), startMinutes % 60, 0, 0);
    }
  }

  return cursor.toISOString();
}

async function computeSla(ticket) {
  const policy = await one('SELECT * FROM sla_policies WHERE department_id = $1 ORDER BY id LIMIT 1', [ticket.department_id]);
  if (!policy) return null;
  const pausedNow = ticket.status === 'Pending' && !!ticket.pending_started_at;
  const accumulatedPauseMs = Number(ticket.total_pending_ms || 0) + (pausedNow ? (Date.now() - new Date(ticket.pending_started_at).getTime()) : 0);
  const adjustedCreated = new Date(new Date(ticket.created_at).getTime() + accumulatedPauseMs).toISOString();
  const firstResponseDueAt = addBusinessMinutes(adjustedCreated, policy.first_response_minutes, policy);
  const resolutionDueAt = addBusinessMinutes(adjustedCreated, policy.resolution_minutes, policy);
  return {
    policy: {
      id: policy.id,
      name: policy.name,
      firstResponseMinutes: policy.first_response_minutes,
      resolutionMinutes: policy.resolution_minutes,
      businessHoursStart: policy.business_hours_start,
      businessHoursEnd: policy.business_hours_end,
      pauseStatuses: policy.pause_statuses_json || ['Pending'],
      escalationRule: policy.escalation_rule
    },
    paused: pausedNow,
    firstResponseDueAt,
    resolutionDueAt,
    firstResponseBreached: !ticket.first_response_at && !pausedNow && Date.now() > new Date(firstResponseDueAt).getTime(),
    resolutionBreached: !ticket.resolved_at && !pausedNow && Date.now() > new Date(resolutionDueAt).getTime()
  };
}

async function normalizeTicket(row) {
  const [requester, assigned, department, project, category, requestStatusByUser, comments, attachments, history, sla] = await Promise.all([
    row.requester_id ? one('SELECT id, name, email FROM users WHERE id = $1', [row.requester_id]) : Promise.resolve(null),
    row.assigned_agent_id ? one('SELECT id, name, email FROM users WHERE id = $1', [row.assigned_agent_id]) : Promise.resolve(null),
    one('SELECT id, name FROM departments WHERE id = $1', [row.department_id]),
    row.project_id ? one('SELECT id, department_id, name, code FROM projects WHERE id = $1', [row.project_id]) : Promise.resolve(null),
    row.category_id ? one('SELECT id, name FROM categories WHERE id = $1', [row.category_id]) : Promise.resolve(null),
    row.requested_status_by ? one('SELECT id, name, email FROM users WHERE id = $1', [row.requested_status_by]) : Promise.resolve(null),
    all(`
      SELECT id, ticket_id, user_id, author_name, body, is_internal, kind, created_at
      FROM ticket_comments
      WHERE ticket_id = $1
      ORDER BY created_at ASC, id ASC
    `, [row.id]),
    all(`
      SELECT id, ticket_id, comment_id, file_name, file_path, mime_type, size_bytes, created_at
      FROM attachments
      WHERE ticket_id = $1
      ORDER BY created_at ASC, id ASC
    `, [row.id]),
    all(`
      SELECT id, actor_user_id, actor_name, event_type, details_json, created_at
      FROM ticket_history
      WHERE ticket_id = $1
      ORDER BY created_at ASC, id ASC
    `, [row.id]),
    computeSla(row)
  ]);

  return {
    ...row,
    form_data: row.form_data_json || {},
      requester,
      assigned,
      department,
      project,
      category,
      requested_status_by_user: requestStatusByUser,
    comments,
    attachments: attachments.map((attachment) => ({ ...attachment, downloadUrl: `/attachments/${attachment.id}` })),
    history: history.map((entry) => ({ ...entry, details: entry.details_json || {} })),
    sla
  };
}

async function storeAttachments(ticketId, commentId, userId, attachments = []) {
  const settings = await getSetting('attachment_settings', { maxFileSizeMb: 5, maxFilesPerMessage: 5 });
  if (attachments.length > settings.maxFilesPerMessage) {
    throw new Error(`Only ${settings.maxFilesPerMessage} attachment(s) allowed per message.`);
  }
  for (const attachment of attachments) {
    const buffer = Buffer.from(String(attachment.contentBase64 || ''), 'base64');
    if (buffer.byteLength > settings.maxFileSizeMb * 1024 * 1024) {
      throw new Error(`${attachment.name} exceeds the ${settings.maxFileSizeMb}MB limit.`);
    }
    const safeName = String(attachment.name || 'attachment.bin').replace(/[^a-zA-Z0-9._-]/g, '_');
    const fileName = `${ticketId}-${Date.now()}-${randomToken(4)}-${safeName}`;
    const filePath = path.join(UPLOAD_DIR, fileName);
    fs.writeFileSync(filePath, buffer);
    await query(`
      INSERT INTO attachments (ticket_id, comment_id, uploader_user_id, file_name, file_path, mime_type, size_bytes, created_at)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8::timestamptz)
    `, [ticketId, commentId || null, userId || null, safeName, filePath, attachment.type || 'application/octet-stream', buffer.byteLength, now()]);
  }
}

async function createOutgoingEmail(ticket, body) {
  const recipient = ticket.requester_id
    ? (await one('SELECT email FROM users WHERE id = $1', [ticket.requester_id]))?.email || 'unknown@company.com'
    : 'unknown@company.com';
  await query(`
    INSERT INTO email_events (direction, ticket_id, sender, recipient, subject, body, created_at)
    VALUES ($1, $2, $3, $4, $5, $6, $7::timestamptz)
  `, ['outbound', ticket.id, 'it-support@company.com', recipient, `[${ticket.ticket_number}] ${ticket.subject}`, body, now()]);
}

async function listTickets(user, queryParams) {
  const clauses = [];
  const params = [];
  if (user.role === 'employee') {
    params.push(user.id);
    clauses.push(`requester_id = $${params.length}`);
  }
  if (user.role === 'project_manager') {
    const projectIds = await getScopedProjectIds(user, ['project_manager']);
    if (projectIds.length === 0) return [];
    params.push(projectIds);
    clauses.push(`project_id = ANY($${params.length}::int[])`);
  }
  if (queryParams.status) {
    params.push(queryParams.status);
    clauses.push(`status = $${params.length}`);
  }
    if (queryParams.departmentId) {
      params.push(Number(queryParams.departmentId));
      clauses.push(`department_id = $${params.length}`);
    }
    if (queryParams.projectId) {
      params.push(Number(queryParams.projectId));
      clauses.push(`project_id = $${params.length}`);
    }
  if (queryParams.assigned === 'me') {
    params.push(user.id);
    clauses.push(`assigned_agent_id = $${params.length}`);
  }
  const rows = await all(`
    SELECT *
    FROM tickets
    ${clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''}
    ORDER BY escalated DESC, updated_at DESC
  `, params);
  const normalized = await Promise.all(rows.map((row) => normalizeTicket(row)));
  return normalized.map((ticket) => ({
    id: ticket.id,
    ticket_number: ticket.ticket_number,
    subject: ticket.subject,
    status: ticket.status,
    priority: ticket.priority,
    impact: ticket.impact,
    urgency: ticket.urgency,
    source: ticket.source,
    escalated: !!ticket.escalated,
    created_at: ticket.created_at,
      updated_at: ticket.updated_at,
      department: ticket.department,
      project: ticket.project,
      category: ticket.category,
      requester: ticket.requester,
      assigned: ticket.assigned,
    sla: ticket.sla
  }));
}

async function requireApiKey(req, res, permission) {
  const key = req.headers['x-api-key'];
  if (!key) {
    send(res, 401, { error: 'API key required.' });
    return null;
  }
  const record = await one('SELECT * FROM api_keys WHERE key_hash = $1 AND active = TRUE', [hashApiKey(String(key))]);
  if (!record) {
    send(res, 403, { error: 'Invalid API key.' });
    return null;
  }
  if (!(record.permissions_json || []).includes(permission)) {
    send(res, 403, { error: `API key is missing ${permission} permission.` });
    return null;
  }
  await query('UPDATE api_keys SET last_used_at = $1::timestamptz WHERE id = $2', [now(), record.id]);
  return record;
}

function upsertCookie(res, token) {
  res.setHeader('Set-Cookie', `session=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`);
}

function clearCookie(res) {
  res.setHeader('Set-Cookie', 'session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0');
}

async function createTicket({ subject, description, departmentId, projectId, categoryId, requesterId, priority, impact, urgency, formData, source }, actor) {
  if (!subject || !description || !departmentId || !projectId) {
    throw new Error('Subject, description, department, and project are required.');
  }
  const department = await one('SELECT id FROM departments WHERE id = $1', [Number(departmentId)]);
  if (!department) throw new Error('Invalid department selected.');
  const project = await one('SELECT id, department_id FROM projects WHERE id = $1', [Number(projectId)]);
  if (!project) throw new Error('Invalid project selected.');
  if (Number(project.department_id) !== Number(departmentId)) {
    throw new Error('Selected project does not belong to the selected department.');
  }

  const ticketNumber = await generateTicketNumber();
  const createdAt = now();
  const row = await one(`
      INSERT INTO tickets (
        ticket_number, subject, description, department_id, project_id, category_id, requester_id, status,
        priority, impact, urgency, assigned_agent_id, form_data_json, source, escalated,
        pending_started_at, total_pending_ms, created_at, updated_at
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, 'Open', $8, $9, $10, NULL, $11::jsonb, $12, FALSE, NULL, 0, $13::timestamptz, $13::timestamptz)
      RETURNING *
    `, [
      ticketNumber,
      subject,
      description,
      Number(departmentId),
      Number(projectId),
      categoryId ? Number(categoryId) : null,
      requesterId || null,
      priority || '',
      impact || '',
      urgency || '',
      JSON.stringify(formData || {}),
      source,
      createdAt
    ]);

  await addHistory(row.id, actor, 'ticket_created', { source, subject, ticketNumber });
  await logAudit(actor, 'ticket_created', 'ticket', row.id, { ticketNumber, source });
  return row;
}

function sendStatic(res, pathname) {
  const targetPath = pathname === '/' ? path.join(PUBLIC_DIR, 'index.html') : path.join(PUBLIC_DIR, pathname.replace(/^\/+/, ''));
  if (!targetPath.startsWith(PUBLIC_DIR)) {
    send(res, 403, 'Forbidden', 'text/plain; charset=utf-8');
    return;
  }
  if (!fs.existsSync(targetPath) || fs.statSync(targetPath).isDirectory()) {
    send(res, 404, 'Not found', 'text/plain; charset=utf-8');
    return;
  }
  send(res, 200, fs.readFileSync(targetPath), contentType(targetPath));
}

function buildCsv(rows) {
  const escape = (value) => `"${String(value ?? '').replace(/"/g, '""')}"`;
  return [
    ['Ticket Number', 'Subject', 'Department', 'Status', 'Priority', 'Requester', 'Assigned Agent', 'Source', 'Created At', 'Updated At'],
    ...rows.map((ticket) => [
      ticket.ticket_number,
      ticket.subject,
      ticket.department?.name || '',
      ticket.status,
      ticket.priority,
      ticket.requester?.email || '',
      ticket.assigned?.email || '',
      ticket.source,
      ticket.created_at,
      ticket.updated_at
    ])
  ].map((row) => row.map(escape).join(',')).join('\n');
}

function buildExcelXml(rows) {
  const xmlEscape = (value) => String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
  const headers = ['Ticket Number', 'Subject', 'Department', 'Status', 'Priority', 'Requester', 'Assigned Agent', 'Source', 'Created At', 'Updated At'];
  const dataRows = rows.map((ticket) => [
    ticket.ticket_number,
    ticket.subject,
    ticket.department?.name || '',
    ticket.status,
    ticket.priority,
    ticket.requester?.email || '',
    ticket.assigned?.email || '',
    ticket.source,
    ticket.created_at,
    ticket.updated_at
  ]);
  const renderRow = (cells) => `<Row>${cells.map((cell) => `<Cell><Data ss:Type="String">${xmlEscape(cell)}</Data></Cell>`).join('')}</Row>`;
  return `<?xml version="1.0"?>
  <?mso-application progid="Excel.Sheet"?>
  <Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
    xmlns:o="urn:schemas-microsoft-com:office:office"
    xmlns:x="urn:schemas-microsoft-com:office:excel"
    xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
    <Worksheet ss:Name="Tickets">
      <Table>
        ${renderRow(headers)}
        ${dataRows.map(renderRow).join('')}
      </Table>
    </Worksheet>
  </Workbook>`;
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const pathname = url.pathname;

    if (req.method === 'GET' && pathname.startsWith('/attachments/')) {
      const user = await requireAuth(req, res);
      if (!user) return;
      const attachmentId = Number(pathname.split('/').pop());
      const attachment = await one('SELECT * FROM attachments WHERE id = $1', [attachmentId]);
      if (!attachment) return send(res, 404, { error: 'Attachment not found.' });
      const ticket = await one('SELECT * FROM tickets WHERE id = $1', [attachment.ticket_id]);
      if (user.role === 'employee' && ticket.requester_id !== user.id) {
        return send(res, 403, { error: 'Access denied.' });
      }
      res.writeHead(200, {
        'Content-Type': attachment.mime_type,
        'Content-Disposition': `attachment; filename="${attachment.file_name}"`
      });
      fs.createReadStream(attachment.file_path).pipe(res);
      return;
    }

    if (req.method === 'POST' && pathname === '/api/login') {
      const body = await readBody(req);
      const user = await one('SELECT * FROM users WHERE email = $1', [String(body.email || '').trim().toLowerCase()]);
      if (!user || !verifyPassword(body.password || '', user.password_hash) || !user.active) {
        return send(res, 401, { error: 'Invalid credentials.' });
      }
      const token = randomToken(32);
      await query('INSERT INTO sessions (user_id, token, expires_at, created_at) VALUES ($1, $2, $3::timestamptz, $4::timestamptz)', [
        user.id,
        token,
        new Date(Date.now() + SESSION_TTL_MS).toISOString(),
        now()
      ]);
      upsertCookie(res, token);
      await logAudit(user, 'login', 'session', token, {});
      return send(res, 200, { ok: true, user: { id: user.id, name: user.name, email: user.email, role: user.role, department_id: user.department_id } });
    }

    if (req.method === 'POST' && pathname === '/api/logout') {
      const token = parseCookies(req).session;
      if (token) await query('DELETE FROM sessions WHERE token = $1', [token]);
      clearCookie(res);
      return send(res, 200, { ok: true });
    }

    if (req.method === 'GET' && pathname === '/api/session') {
      const user = await getSessionUser(req);
      if (!user) return send(res, 200, { user: null });
      return send(res, 200, await getBootstrapPayload(user));
    }

    if (req.method === 'GET' && pathname === '/api/tickets') {
      const user = await requireAuth(req, res);
      if (!user) return;
      return send(res, 200, { tickets: await listTickets(user, Object.fromEntries(url.searchParams.entries())) });
    }

    if (req.method === 'GET' && pathname.startsWith('/api/tickets/')) {
      const user = await requireAuth(req, res);
      if (!user) return;
      const ticketId = Number(pathname.split('/').pop());
      const ticket = await one('SELECT * FROM tickets WHERE id = $1', [ticketId]);
      if (!ticket) return send(res, 404, { error: 'Ticket not found.' });
      if (user.role === 'employee' && ticket.requester_id !== user.id) {
        return send(res, 403, { error: 'Access denied.' });
      }
      if (user.role === 'project_manager' && !(await canUserAccessProject(user, ticket.project_id, ['project_manager']))) {
        return send(res, 403, { error: 'Access denied.' });
      }
      const payload = await normalizeTicket(ticket);
      if (user.role === 'employee') {
        payload.comments = payload.comments.filter((comment) => !comment.is_internal);
      }
      return send(res, 200, { ticket: payload });
    }

    if (req.method === 'POST' && pathname === '/api/tickets') {
      const user = await requireAuth(req, res);
      if (!user) return;
      const body = await readBody(req);
      if (user.role === 'project_manager' && !(await canUserAccessProject(user, body.projectId, ['project_manager']))) {
        return send(res, 403, { error: 'You can only create tickets for projects mapped to you.' });
      }
      if (user.role === 'employee' && !(await canUserAccessProject(user, body.projectId, ['employee']))) {
        return send(res, 403, { error: 'You can only create tickets for projects you belong to.' });
      }
      if ((user.role === 'admin' || user.role === 'project_manager') && body.requesterId) {
        const requesterMembership = await one(`
          SELECT id
          FROM project_memberships
          WHERE project_id = $1 AND user_id = $2 AND membership_role = 'employee'
        `, [Number(body.projectId), Number(body.requesterId)]);
        if (!requesterMembership) {
          return send(res, 400, { error: 'Selected requester must be an employee mapped to the selected project.' });
        }
      }
      const ticket = await createTicket({
          subject: body.subject,
          description: body.description,
          departmentId: body.departmentId,
          projectId: body.projectId,
          categoryId: body.categoryId,
          requesterId: user.role === 'employee' ? user.id : (body.requesterId || user.id),
        priority: body.priority,
        impact: body.impact,
        urgency: body.urgency,
        formData: body.formData,
        source: 'portal'
      }, user);
      const comment = await one(`
        INSERT INTO ticket_comments (ticket_id, user_id, author_name, body, is_internal, kind, created_at)
        VALUES ($1, $2, $3, $4, FALSE, 'comment', $5::timestamptz)
        RETURNING id
      `, [ticket.id, user.id, user.name, body.description, now()]);
      await storeAttachments(ticket.id, comment.id, user.id, body.attachments || []);
      return send(res, 201, { ticket: await normalizeTicket(ticket) });
    }

    if (req.method === 'POST' && pathname.match(/^\/api\/tickets\/\d+\/comment$/)) {
      const user = await requireAuth(req, res);
      if (!user) return;
      const ticketId = Number(pathname.split('/')[3]);
      const ticket = await one('SELECT * FROM tickets WHERE id = $1', [ticketId]);
      if (!ticket) return send(res, 404, { error: 'Ticket not found.' });
      if (user.role === 'employee' && ticket.requester_id !== user.id) {
        return send(res, 403, { error: 'Access denied.' });
      }
      if (user.role === 'project_manager' && !(await canUserAccessProject(user, ticket.project_id, ['project_manager']))) {
        return send(res, 403, { error: 'Access denied.' });
      }
      const body = await readBody(req);
      const isInternal = !!(body.isInternal && user.role !== 'employee');
      const comment = await one(`
        INSERT INTO ticket_comments (ticket_id, user_id, author_name, body, is_internal, kind, created_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7::timestamptz)
        RETURNING id
      `, [ticketId, user.id, user.name, body.body, isInternal, isInternal ? 'internal_note' : 'comment', now()]);
      await storeAttachments(ticketId, comment.id, user.id, body.attachments || []);
      if (!isInternal && user.role !== 'employee' && !ticket.first_response_at) {
        await query('UPDATE tickets SET first_response_at = $1::timestamptz, updated_at = $1::timestamptz WHERE id = $2', [now(), ticketId]);
      } else {
        await query('UPDATE tickets SET updated_at = $1::timestamptz WHERE id = $2', [now(), ticketId]);
      }
      await addHistory(ticketId, user, isInternal ? 'internal_note_added' : 'comment_added', { body: body.body });
      if (!isInternal && user.role !== 'employee') await createOutgoingEmail(ticket, body.body);
      return send(res, 201, { ticket: await normalizeTicket(await one('SELECT * FROM tickets WHERE id = $1', [ticketId])) });
    }

    if (req.method === 'POST' && pathname.match(/^\/api\/tickets\/\d+\/status-request$/)) {
      const user = await requireAuth(req, res);
      if (!user) return;
      const ticketId = Number(pathname.split('/')[3]);
      const ticket = await one('SELECT * FROM tickets WHERE id = $1', [ticketId]);
      if (!ticket) return send(res, 404, { error: 'Ticket not found.' });
      if (user.role === 'employee' && ticket.requester_id !== user.id) {
        return send(res, 403, { error: 'Access denied.' });
      }
      if (user.role === 'project_manager' && !(await canUserAccessProject(user, ticket.project_id, ['project_manager']))) {
        return send(res, 403, { error: 'Access denied.' });
      }
      const body = await readBody(req);
      const requestedStatus = String(body.status || '').trim();
      if (!['Open', 'In Progress', 'Pending', 'Resolved', 'Closed'].includes(requestedStatus)) {
        return send(res, 400, { error: 'Invalid requested status.' });
      }
      await query(`
        UPDATE tickets
        SET requested_status = $1, requested_status_note = $2, requested_status_by = $3, requested_status_at = $4::timestamptz, updated_at = $4::timestamptz
        WHERE id = $5
      `, [requestedStatus, body.remarks || '', user.id, now(), ticketId]);
      await addHistory(ticketId, user, 'status_review_requested', { requestedStatus, remarks: body.remarks || '' });
      if (body.remarks) {
        await query(`
          INSERT INTO ticket_comments (ticket_id, user_id, author_name, body, is_internal, kind, created_at)
          VALUES ($1, $2, $3, $4, FALSE, 'comment', $5::timestamptz)
        `, [ticketId, user.id, user.name, body.remarks, now()]);
      }
      return send(res, 200, { ticket: await normalizeTicket(await one('SELECT * FROM tickets WHERE id = $1', [ticketId])) });
    }

    if (req.method === 'POST' && pathname.match(/^\/api\/tickets\/\d+\/status$/)) {
      const user = await requireRole(req, res, ['admin', 'project_manager']);
      if (!user) return;
      const ticketId = Number(pathname.split('/')[3]);
      const ticket = await one('SELECT * FROM tickets WHERE id = $1', [ticketId]);
      if (!ticket) return send(res, 404, { error: 'Ticket not found.' });
      if (user.role === 'project_manager' && !(await canUserAccessProject(user, ticket.project_id, ['project_manager']))) {
        return send(res, 403, { error: 'You can only review tickets for projects mapped to you.' });
      }
      const body = await readBody(req);
      const nextStatus = String(body.status || '').trim();
      if (!['Open', 'In Progress', 'Pending', 'Resolved', 'Closed'].includes(nextStatus)) {
        return send(res, 400, { error: 'Invalid status.' });
      }
      let pendingStartedAt = ticket.pending_started_at;
      let totalPendingMs = Number(ticket.total_pending_ms || 0);
      if (ticket.status !== 'Pending' && nextStatus === 'Pending') pendingStartedAt = now();
      if (ticket.status === 'Pending' && nextStatus !== 'Pending' && ticket.pending_started_at) {
        totalPendingMs += Date.now() - new Date(ticket.pending_started_at).getTime();
        pendingStartedAt = null;
      }
      const resolvedAt = nextStatus === 'Resolved' && !ticket.resolved_at ? now() : ticket.resolved_at;
      const closedAt = nextStatus === 'Closed' ? now() : ticket.closed_at;
      await query(`
        UPDATE tickets
        SET status = $1, pending_started_at = $2::timestamptz, total_pending_ms = $3, resolved_at = $4::timestamptz, closed_at = $5::timestamptz,
            requested_status = NULL, requested_status_note = NULL, requested_status_by = NULL, requested_status_at = NULL, updated_at = $6::timestamptz
        WHERE id = $7
      `, [nextStatus, pendingStartedAt, totalPendingMs, resolvedAt, closedAt, now(), ticketId]);
      await addHistory(ticketId, user, 'status_changed', { from: ticket.status, to: nextStatus });
      return send(res, 200, { ticket: await normalizeTicket(await one('SELECT * FROM tickets WHERE id = $1', [ticketId])) });
    }

    if (req.method === 'POST' && pathname.match(/^\/api\/tickets\/\d+\/assign$/)) {
      const user = await requireRole(req, res, ['admin', 'project_manager']);
      if (!user) return;
      const ticketId = Number(pathname.split('/')[3]);
      const ticket = await one('SELECT * FROM tickets WHERE id = $1', [ticketId]);
      if (!ticket) return send(res, 404, { error: 'Ticket not found.' });
      const body = await readBody(req);
      if (user.role === 'project_manager') {
        return send(res, 403, { error: 'Only admin can transfer or reassign tickets across departments.' });
      }
      const targetDepartmentId = body.departmentId ? Number(body.departmentId) : ticket.department_id;
      const targetProjectId = body.projectId ? Number(body.projectId) : ticket.project_id;
      const targetProject = await one('SELECT id, department_id FROM projects WHERE id = $1', [targetProjectId]);
      if (!targetProject || Number(targetProject.department_id) !== Number(targetDepartmentId)) {
        return send(res, 400, { error: 'Selected project does not belong to the selected department.' });
      }
      if (body.assignedAgentId) {
        const assignmentOk = await one(`
          SELECT id
          FROM project_memberships
          WHERE project_id = $1 AND user_id = $2 AND membership_role = 'project_manager'
        `, [targetProjectId, Number(body.assignedAgentId)]);
        if (!assignmentOk) {
          return send(res, 400, { error: 'Assigned user must be a Project Manager mapped to the selected project.' });
        }
      }
      await query('UPDATE tickets SET assigned_agent_id = $1, department_id = $2, project_id = $3, updated_at = $4::timestamptz WHERE id = $5', [
          body.assignedAgentId ? Number(body.assignedAgentId) : null,
          targetDepartmentId,
          targetProjectId,
          now(),
          ticketId
        ]);
      await addHistory(ticketId, user, 'ticket_routed', {
          assignedAgentId: body.assignedAgentId ? Number(body.assignedAgentId) : null,
          departmentId: targetDepartmentId,
          projectId: targetProjectId,
          escalated: !!body.escalated
        });
      return send(res, 200, { ticket: await normalizeTicket(await one('SELECT * FROM tickets WHERE id = $1', [ticketId])) });
    }

    if (req.method === 'POST' && pathname.match(/^\/api\/tickets\/\d+\/escalate$/)) {
      const user = await requireRole(req, res, ['admin', 'project_manager']);
      if (!user) return;
      const ticketId = Number(pathname.split('/')[3]);
      const ticket = await one('SELECT * FROM tickets WHERE id = $1', [ticketId]);
      if (!ticket) return send(res, 404, { error: 'Ticket not found.' });
      if (user.role === 'project_manager' && !(await canUserAccessProject(user, ticket.project_id, ['project_manager']))) {
        return send(res, 403, { error: 'You can only escalate tickets for projects mapped to you.' });
      }
      await query('UPDATE tickets SET escalated = TRUE, updated_at = $1::timestamptz WHERE id = $2', [now(), ticketId]);
      await addHistory(ticketId, user, 'ticket_escalated', {});
      return send(res, 200, { ticket: await normalizeTicket(await one('SELECT * FROM tickets WHERE id = $1', [ticketId])) });
    }

    if (req.method === 'GET' && pathname === '/api/reports/summary') {
      const user = await requireRole(req, res, ['admin', 'project_manager']);
      if (!user) return;
      const scopedProjectIds = user.role === 'project_manager' ? await getScopedProjectIds(user, ['project_manager']) : null;
      const reportRows = user.role === 'project_manager'
          ? scopedProjectIds.length ? await all('SELECT * FROM tickets WHERE project_id = ANY($1::int[]) ORDER BY created_at DESC', [scopedProjectIds]) : []
          : await all('SELECT * FROM tickets ORDER BY created_at DESC');
      const tickets = await Promise.all(reportRows.map((row) => normalizeTicket(row)));
      const departments = await getDepartmentMap();
      return send(res, 200, {
        summary: {
          totalTickets: tickets.length,
          openTickets: tickets.filter((ticket) => ['Open', 'In Progress', 'Pending'].includes(ticket.status)).length,
          resolvedTickets: tickets.filter((ticket) => ticket.status === 'Resolved').length,
          closedTickets: tickets.filter((ticket) => ticket.status === 'Closed').length,
          breachedFirstResponse: tickets.filter((ticket) => ticket.sla?.firstResponseBreached).length,
          breachedResolution: tickets.filter((ticket) => ticket.sla?.resolutionBreached).length,
          byDepartment: departments.map((department) => ({
            department: department.name,
            count: tickets.filter((ticket) => ticket.department?.id === department.id).length
          }))
        }
      });
    }

    if (req.method === 'GET' && pathname === '/exports/tickets.csv') {
      const user = await requireRole(req, res, ['admin', 'project_manager']);
      if (!user) return;
      const scopedProjectIds = user.role === 'project_manager' ? await getScopedProjectIds(user, ['project_manager']) : null;
      const exportRows = user.role === 'project_manager'
          ? scopedProjectIds.length ? await all('SELECT * FROM tickets WHERE project_id = ANY($1::int[]) ORDER BY created_at DESC', [scopedProjectIds]) : []
          : await all('SELECT * FROM tickets ORDER BY created_at DESC');
      const rows = await Promise.all(exportRows.map((row) => normalizeTicket(row)));
      res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="tickets.csv"' });
      return res.end(buildCsv(rows));
    }

    if (req.method === 'GET' && pathname === '/exports/tickets.xls') {
      const user = await requireRole(req, res, ['admin', 'project_manager']);
      if (!user) return;
      const scopedProjectIds = user.role === 'project_manager' ? await getScopedProjectIds(user, ['project_manager']) : null;
      const exportRows = user.role === 'project_manager'
          ? scopedProjectIds.length ? await all('SELECT * FROM tickets WHERE project_id = ANY($1::int[]) ORDER BY created_at DESC', [scopedProjectIds]) : []
          : await all('SELECT * FROM tickets ORDER BY created_at DESC');
      const rows = await Promise.all(exportRows.map((row) => normalizeTicket(row)));
      res.writeHead(200, { 'Content-Type': 'application/vnd.ms-excel', 'Content-Disposition': 'attachment; filename="tickets.xls"' });
      return res.end(buildExcelXml(rows));
    }

    if (req.method === 'GET' && pathname === '/api/admin/api-keys') {
      const user = await requireRole(req, res, ['admin']);
      if (!user) return;
      const apiKeys = await all('SELECT id, name, permissions_json, active, last_used_at, created_at FROM api_keys ORDER BY created_at DESC');
      return send(res, 200, {
        apiKeys: apiKeys.map((key) => ({
          ...key,
          permissions: key.permissions_json || []
        }))
      });
    }

    if (req.method === 'POST' && pathname === '/api/admin/api-keys') {
      const user = await requireRole(req, res, ['admin']);
      if (!user) return;
      const body = await readBody(req);
      const rawKey = `its_${randomToken(18)}`;
      await query(`
        INSERT INTO api_keys (name, key_hash, permissions_json, active, created_at)
        VALUES ($1, $2, $3::jsonb, TRUE, $4::timestamptz)
      `, [body.name || 'Integration Key', hashApiKey(rawKey), JSON.stringify(body.permissions || []), now()]);
      await logAudit(user, 'api_key_created', 'api_key', body.name || 'Integration Key', { permissions: body.permissions || [] });
      return send(res, 201, { apiKey: rawKey });
    }

    if (req.method === 'POST' && pathname === '/api/admin/departments') {
      const user = await requireRole(req, res, ['admin']);
      if (!user) return;
      const body = await readBody(req);
      await query('INSERT INTO departments (name, description, created_at) VALUES ($1, $2, $3::timestamptz)', [body.name, body.description || '', now()]);
      await logAudit(user, 'department_created', 'department', body.name, body);
      return send(res, 201, { departments: await getDepartmentMap() });
    }

    if (req.method === 'POST' && pathname === '/api/admin/categories') {
      const user = await requireRole(req, res, ['admin']);
      if (!user) return;
      const body = await readBody(req);
      await query('INSERT INTO categories (department_id, name, created_at) VALUES ($1, $2, $3::timestamptz)', [Number(body.departmentId), body.name, now()]);
      return send(res, 201, { categories: await all('SELECT id, department_id, name FROM categories ORDER BY name') });
    }

    if (req.method === 'POST' && pathname === '/api/admin/form-fields') {
      const user = await requireRole(req, res, ['admin']);
      if (!user) return;
      const body = await readBody(req);
      await query(`
        INSERT INTO form_fields (department_id, label, field_key, field_type, options_json, is_required, created_at)
        VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7::timestamptz)
      `, [Number(body.departmentId), body.label, body.fieldKey, body.fieldType, JSON.stringify(body.options || []), !!body.isRequired, now()]);
      return send(res, 201, { formFields: await all('SELECT * FROM form_fields ORDER BY department_id, id') });
    }

    if (req.method === 'POST' && pathname === '/api/admin/sla-policies') {
      const user = await requireRole(req, res, ['admin']);
      if (!user) return;
      const body = await readBody(req);
      const existing = await one('SELECT id FROM sla_policies WHERE department_id = $1', [Number(body.departmentId)]);
      if (existing) {
        await query(`
          UPDATE sla_policies
          SET name = $1, first_response_minutes = $2, resolution_minutes = $3, business_hours_start = $4, business_hours_end = $5,
              pause_statuses_json = $6::jsonb, escalation_rule = $7, updated_at = $8::timestamptz
          WHERE department_id = $9
        `, [
          body.name,
          Number(body.firstResponseMinutes),
          Number(body.resolutionMinutes),
          body.businessHoursStart,
          body.businessHoursEnd,
          JSON.stringify(body.pauseStatuses || ['Pending']),
          body.escalationRule || '',
          now(),
          Number(body.departmentId)
        ]);
      } else {
        await query(`
          INSERT INTO sla_policies (department_id, name, first_response_minutes, resolution_minutes, business_hours_start, business_hours_end, pause_statuses_json, escalation_rule, created_at, updated_at)
          VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9::timestamptz, $9::timestamptz)
        `, [
          Number(body.departmentId),
          body.name,
          Number(body.firstResponseMinutes),
          Number(body.resolutionMinutes),
          body.businessHoursStart,
          body.businessHoursEnd,
          JSON.stringify(body.pauseStatuses || ['Pending']),
          body.escalationRule || '',
          now()
        ]);
      }
      return send(res, 201, { slaPolicies: (await getBootstrapPayload(user)).slaPolicies });
    }

    if (req.method === 'POST' && pathname === '/api/admin/settings') {
      const user = await requireRole(req, res, ['admin']);
      if (!user) return;
      const body = await readBody(req);
      if (body.priorityOptions) await setSetting('priority_options', body.priorityOptions);
      if (body.impactOptions) await setSetting('impact_options', body.impactOptions);
      if (body.urgencyOptions) await setSetting('urgency_options', body.urgencyOptions);
      if (body.ticketIdConfig) await setSetting('ticket_id_config', body.ticketIdConfig);
      if (body.attachmentSettings) await setSetting('attachment_settings', body.attachmentSettings);
      await logAudit(user, 'settings_updated', 'settings', 'global', body);
      return send(res, 200, { config: await getConfigSnapshot() });
    }

    if (req.method === 'POST' && pathname === '/api/admin/users') {
      const user = await requireRole(req, res, ['admin']);
      if (!user) return;
      const body = await readBody(req);
      const created = await one(`
        INSERT INTO users (name, email, password_hash, role, department_id, active, created_at)
        VALUES ($1, $2, $3, $4, $5, TRUE, $6::timestamptz)
        RETURNING id, name, email, role, department_id, active
      `, [
        body.name,
        String(body.email || '').trim().toLowerCase(),
        hashPassword(body.password || 'Welcome@123'),
        body.role,
        body.departmentId ? Number(body.departmentId) : null,
        now()
      ]);
      await logAudit(user, 'user_created', 'user', created.id, { email: created.email, role: created.role });
      return send(res, 201, { users: await all('SELECT id, name, email, role, department_id, active FROM users ORDER BY role, name') });
    }

    if (req.method === 'POST' && pathname === '/api/admin/projects') {
      const user = await requireRole(req, res, ['admin']);
      if (!user) return;
      const body = await readBody(req);
      await query(`
        INSERT INTO projects (department_id, name, code, description, active, created_at)
        VALUES ($1, $2, $3, $4, TRUE, $5::timestamptz)
      `, [Number(body.departmentId), body.name, body.code, body.description || '', now()]);
      await logAudit(user, 'project_created', 'project', body.code, body);
      return send(res, 201, { projects: await all('SELECT id, department_id, name, code, description, active FROM projects ORDER BY name') });
    }

    if (req.method === 'POST' && pathname === '/api/admin/project-memberships') {
      const user = await requireRole(req, res, ['admin']);
      if (!user) return;
      const body = await readBody(req);
      await query(`
        INSERT INTO project_memberships (project_id, user_id, membership_role, created_at)
        VALUES ($1, $2, $3, $4::timestamptz)
        ON CONFLICT (project_id, user_id, membership_role) DO NOTHING
      `, [Number(body.projectId), Number(body.userId), body.membershipRole, now()]);
      await logAudit(user, 'project_membership_created', 'project_membership', `${body.projectId}:${body.userId}:${body.membershipRole}`, body);
      return send(res, 201, {
        memberships: await all('SELECT id, project_id, user_id, membership_role, created_at FROM project_memberships ORDER BY created_at DESC, id DESC')
      });
    }

    if (req.method === 'GET' && pathname === '/api/email/logs') {
      const user = await requireRole(req, res, ['admin', 'project_manager']);
      if (!user) return;
      return send(res, 200, { emails: await all('SELECT * FROM email_events ORDER BY created_at DESC LIMIT 100') });
    }

    if (req.method === 'POST' && pathname === '/api/email/inbound') {
      const apiKey = await requireApiKey(req, res, 'tickets:create');
      if (!apiKey) return;
      const body = await readBody(req);
      const requester = await one('SELECT * FROM users WHERE email = $1', [String(body.from || '').trim().toLowerCase()]);
      const departments = await all('SELECT id, name FROM departments ORDER BY id');
      const department = departments.find((item) => item.name.toLowerCase() === String(body.department || '').toLowerCase()) || departments[0];
      const project = await one('SELECT id FROM projects WHERE department_id = $1 ORDER BY id LIMIT 1', [department?.id]);
      const ticket = await createTicket({
          subject: body.subject || 'Email-created ticket',
          description: body.body || '',
          departmentId: department?.id,
          projectId: project?.id,
          categoryId: null,
        requesterId: requester?.id || null,
        priority: body.priority || '',
        impact: body.impact || '',
        urgency: body.urgency || '',
        formData: { emailSource: true, sender: body.from || '' },
        source: 'email'
      }, { name: 'Email Gateway', id: null });
      await query(`
        INSERT INTO email_events (direction, ticket_id, sender, recipient, subject, body, created_at)
        VALUES ('inbound', $1, $2, $3, $4, $5, $6::timestamptz)
      `, [ticket.id, body.from || 'unknown@company.com', body.to || 'it-support@company.com', body.subject || '', body.body || '', now()]);
      return send(res, 201, { ticketNumber: ticket.ticket_number, ticketId: ticket.id });
    }

    if (req.method === 'POST' && pathname === '/api/integration/tickets') {
      const apiKey = await requireApiKey(req, res, 'tickets:create');
      if (!apiKey) return;
      const body = await readBody(req);
      const ticket = await createTicket({
          subject: body.subject,
          description: body.description || '',
          departmentId: body.departmentId,
          projectId: body.projectId,
          categoryId: body.categoryId,
        requesterId: body.requesterId || null,
        priority: body.priority,
        impact: body.impact,
        urgency: body.urgency,
        formData: body.formData,
        source: 'api'
      }, { name: 'API Integration', id: null });
      return send(res, 201, { ticket: await normalizeTicket(ticket) });
    }

    if (req.method === 'GET' && pathname.match(/^\/api\/integration\/tickets\/\d+$/)) {
      const apiKey = await requireApiKey(req, res, 'tickets:read');
      if (!apiKey) return;
      const ticketId = Number(pathname.split('/').pop());
      const ticket = await one('SELECT * FROM tickets WHERE id = $1', [ticketId]);
      if (!ticket) return send(res, 404, { error: 'Ticket not found.' });
      const normalized = await normalizeTicket(ticket);
      return send(res, 200, {
        ticket: {
          id: normalized.id,
          ticketNumber: normalized.ticket_number,
          status: normalized.status,
          history: normalized.history,
          sla: normalized.sla
        }
      });
    }

    if (req.method === 'GET' && pathname === '/api/users/history') {
      const user = await requireRole(req, res, ['admin', 'project_manager']);
      if (!user) return;
      const requesterId = Number(url.searchParams.get('requesterId'));
      const requester = await one('SELECT id, name, email FROM users WHERE id = $1', [requesterId]);
      if (!requester) return send(res, 404, { error: 'Requester not found.' });
      const scopedProjectIds = user.role === 'project_manager' ? await getScopedProjectIds(user, ['project_manager']) : null;
      const historyRows = user.role === 'project_manager'
          ? scopedProjectIds.length ? await all('SELECT * FROM tickets WHERE requester_id = $1 AND project_id = ANY($2::int[]) ORDER BY created_at DESC', [requesterId, scopedProjectIds]) : []
          : await all('SELECT * FROM tickets WHERE requester_id = $1 ORDER BY created_at DESC', [requesterId]);
      const tickets = await Promise.all(historyRows.map((row) => normalizeTicket(row)));
      return send(res, 200, { requester, tickets });
    }

    if (req.method === 'GET' && (pathname === '/' || pathname.startsWith('/assets/') || pathname.endsWith('.js') || pathname.endsWith('.css'))) {
      return sendStatic(res, pathname);
    }

    return send(res, 404, { error: 'Route not found.' });
  } catch (error) {
    console.error(error);
    return send(res, 500, { error: error.message || 'Internal server error.' });
  }
});

async function start() {
  await runSchema();
  await seed();
  server.listen(PORT, () => {
    console.log(`Internal ticketing app is running at http://localhost:${PORT}`);
  });
}

start().catch((error) => {
  console.error('Startup failed:', error);
  process.exit(1);
});
