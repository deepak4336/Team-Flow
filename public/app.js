const state = {
  session: null,
  bootstrap: null,
  tickets: [],
  selectedTicketId: null,
  reports: null,
  apiKeys: [],
  emailLogs: [],
  message: '',
  error: ''
};

const app = document.getElementById('app');

function setNotice(message = '') {
  state.message = message;
  render();
}

function setError(message = '') {
  state.error = message;
  render();
}

function clearFlash() {
  state.message = '';
  state.error = '';
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {})
    },
    credentials: 'same-origin',
    ...options
  });

  const data = response.status === 204 ? null : await response.json();
  if (!response.ok) {
    throw new Error(data?.error || 'Request failed.');
  }
  return data;
}

async function loadSession() {
  try {
    const session = await api('/api/session', { method: 'GET' });
    state.session = session.user;
    state.bootstrap = session.user ? session : null;
    if (session.user) {
      await Promise.all([loadTickets(), loadAdminExtras()]);
    }
  } catch (error) {
    setError(error.message);
  }
  render();
}

async function loadTickets() {
  const data = await api('/api/tickets', { method: 'GET' });
  state.tickets = data.tickets;
  if (!state.selectedTicketId && state.tickets.length) {
    state.selectedTicketId = state.tickets[0].id;
  }
}

async function loadTicket(ticketId) {
  const data = await api(`/api/tickets/${ticketId}`, { method: 'GET' });
  return data.ticket;
}

async function loadAdminExtras() {
  if (!state.session || state.session.role === 'employee') return;
  const [reports, emails] = await Promise.all([
    api('/api/reports/summary', { method: 'GET' }),
    api('/api/email/logs', { method: 'GET' })
  ]);
  state.reports = reports.summary;
  state.emailLogs = emails.emails;
  if (state.session.role === 'admin') {
    const apiKeys = await api('/api/admin/api-keys', { method: 'GET' });
    state.apiKeys = apiKeys.apiKeys;
  }
}

function departmentCategories(departmentId) {
  return (state.bootstrap?.categories || []).filter((item) => item.department_id === Number(departmentId));
}

function departmentFields(departmentId) {
  return (state.bootstrap?.formFields || []).filter((item) => item.department_id === Number(departmentId));
}

function membershipsForUser(userId, membershipRole = null) {
  return (state.bootstrap?.memberships || []).filter((item) =>
    item.user_id === Number(userId) &&
    (!membershipRole || item.membership_role === membershipRole)
  );
}

function accessibleProjects(role = state.session?.role) {
  const projects = state.bootstrap?.projects || [];
  if (role === 'admin') return projects;
  if (!state.session) return [];
  const allowedIds = membershipsForUser(state.session.id).map((item) => item.project_id);
  return projects.filter((project) => allowedIds.includes(project.id));
}

function projectsForDepartment(departmentId) {
  const pool = accessibleProjects();
  return pool.filter((project) => project.department_id === Number(departmentId));
}

function projectMembers(projectId, membershipRole) {
  const memberships = (state.bootstrap?.memberships || []).filter((item) =>
    item.project_id === Number(projectId) && item.membership_role === membershipRole
  );
  return memberships
    .map((membership) => (state.bootstrap?.users || []).find((user) => user.id === membership.user_id))
    .filter(Boolean);
}

function currentTicket() {
  return state.tickets.find((ticket) => ticket.id === state.selectedTicketId) || null;
}

async function toBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1]);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

async function collectAttachments(input) {
  const files = [...(input?.files || [])];
  return Promise.all(files.map(async (file) => ({
    name: file.name,
    type: file.type || 'application/octet-stream',
    contentBase64: await toBase64(file)
  })));
}

function loginView() {
  return `
    <div class="auth">
      <div class="auth-card">
        <h1>Internal Ticketing System</h1>
        <p class="subtle">Single-organization support desk for IT, HR, Finance, and operational workflows.</p>
        ${flashHtml()}
        <form id="login-form" class="form">
          <label>Email
            <input type="email" name="email" placeholder="admin@company.com" required />
          </label>
          <label>Password
            <input type="password" name="password" placeholder="Enter your password" required />
          </label>
          <button class="primary" type="submit">Sign In</button>
        </form>
        <div class="muted-block">
          <div><strong>Demo Users</strong></div>
          <div class="mono">admin@company.com / Admin@123</div>
          <div class="mono">agent@company.com / Agent@123 (Project Manager)</div>
          <div class="mono">employee@company.com / Employee@123</div>
        </div>
      </div>
    </div>
  `;
}

function flashHtml() {
  return `
    ${state.message ? `<div class="notice">${state.message}</div>` : ''}
    ${state.error ? `<div class="error">${state.error}</div>` : ''}
  `;
}

function navigation(role) {
  const common = [{ key: 'tickets', label: role === 'employee' ? 'My Tickets' : 'Ticket Console' }];
  const employee = [{ key: 'new-ticket', label: 'Submit Ticket' }];
  const admin = [
    { key: 'new-ticket', label: 'Create Ticket' },
    { key: 'admin-config', label: 'Admin Config' },
    { key: 'reports', label: 'Reporting' },
    { key: 'integrations', label: 'Integrations' }
  ];
  const projectManager = [
    { key: 'new-ticket', label: 'Create Ticket' },
    { key: 'reports', label: 'Reporting' },
    { key: 'integrations', label: 'Integrations' }
  ];
  const sections = [...common, ...(role === 'employee' ? employee : []), ...(role === 'admin' ? admin : role === 'project_manager' ? projectManager : [])];
  return sections.map((item, index) => `
    <button data-nav="${item.key}" class="${index === 0 ? 'active' : ''}">${item.label}</button>
  `).join('');
}

function roleLabel(role) {
  return role === 'project_manager' ? 'PROJECT MANAGER' : role.toUpperCase();
}

function shellView() {
  const user = state.session;
  return `
    <div class="shell">
      <section class="hero">
        <div class="row">
          <div>
            <h1>Centralized Internal Support Desk</h1>
            <p class="subtle">Manage internal requests, employee issues, project workflows, API integrations, SLA monitoring, and reporting from one place.</p>
          </div>
          <div>
            <div class="badge">${roleLabel(user.role)}</div>
            <p><strong>${user.name}</strong><br /><span class="subtle">${user.email}</span></p>
            <button id="logout-btn" class="secondary">Sign Out</button>
          </div>
        </div>
        ${flashHtml()}
      </section>
      <section class="layout">
        <aside class="sidebar">
          <div class="panel">
            <h2 class="section-title">Workspace</h2>
            <div class="menu" id="nav-menu">${navigation(user.role)}</div>
          </div>
          <div class="panel">
            <h2 class="section-title">Quick Facts</h2>
            <div class="grid">
              <div><strong>Departments</strong><br />${state.bootstrap.departments.length}</div>
              <div><strong>Open Tickets</strong><br />${state.tickets.filter((ticket) => ['Open', 'In Progress', 'Pending'].includes(ticket.status)).length}</div>
              <div><strong>Attachment Limit</strong><br />${state.bootstrap.config.attachmentSettings.maxFileSizeMb}MB / file</div>
              <div><strong>Ticket Pattern</strong><br /><span class="mono">${state.bootstrap.config.ticketIdConfig.format}</span></div>
            </div>
          </div>
        </aside>
        <main class="content">
          <div class="panel" id="view-panel">${ticketsView()}</div>
        </main>
      </section>
    </div>
  `;
}

function ticketsView() {
  return `
    <div class="ticket-grid">
      <div class="ticket-list">
        ${state.tickets.length ? state.tickets.map((ticket) => `
          <div class="ticket-item ${ticket.id === state.selectedTicketId ? 'active' : ''}" data-ticket="${ticket.id}">
            <div class="row">
              <div>
                <strong>${ticket.ticket_number}</strong>
                <div>${ticket.subject}</div>
              </div>
              <div class="badge ${ticket.sla?.resolutionBreached ? 'danger' : ticket.sla?.firstResponseBreached ? 'warn' : ''}">${ticket.status}</div>
            </div>
            <div class="subtle">${ticket.department?.name || 'Unknown'} • ${ticket.source}</div>
            <div class="subtle">Requester: ${ticket.requester?.name || 'System'}</div>
          </div>
        `).join('') : '<div class="muted-block">No tickets yet. Create one from the Submit Ticket tab or via API/email integration.</div>'}
      </div>
      <div id="ticket-detail">${ticketDetailView()}</div>
    </div>
  `;
}

function ticketDetailView() {
  const ticket = currentTicket();
  if (!ticket) {
    return '<div class="detail-card"><p class="subtle">Select a ticket to see full details.</p></div>';
  }
  return `
    <div class="detail-card">
      <div class="row">
        <div>
            <div class="badge">${ticket.ticket_number}</div>
            <h2 class="section-title">${ticket.subject}</h2>
            <div class="subtle">${ticket.department?.name || 'Unknown'} • ${ticket.project?.name || 'No Project'} • ${ticket.category?.name || 'Uncategorized'} • ${ticket.source}</div>
          </div>
        <div>
          <div class="badge ${ticket.escalated ? 'danger' : ''}">${ticket.escalated ? 'Escalated' : 'Normal'}</div>
            <div class="subtle">Assigned: ${ticket.assigned?.name || 'Unassigned'}</div>
        </div>
      </div>
      <div class="muted-block">
        <strong>SLA</strong><br />
        First response due: ${ticket.sla?.firstResponseDueAt || 'N/A'}<br />
        Resolution due: ${ticket.sla?.resolutionDueAt || 'N/A'}<br />
        ${ticket.sla?.firstResponseBreached ? '<span class="badge danger">First response breached</span>' : ''}
        ${ticket.sla?.resolutionBreached ? '<span class="badge danger">Resolution breached</span>' : ''}
      </div>
      <div id="ticket-loaded" class="subtle">Loading full ticket details...</div>
    </div>
  `;
}

function newTicketView() {
  const allowedProjects = accessibleProjects();
  const allowedDepartmentIds = [...new Set((state.session.role === 'admin'
    ? state.bootstrap.projects
    : allowedProjects
  ).map((project) => project.department_id))];
  const departments = state.session.role === 'admin'
    ? state.bootstrap.departments
    : state.bootstrap.departments.filter((department) => allowedDepartmentIds.includes(department.id));
  const requesterOptions = state.session.role === 'admin' || state.session.role === 'project_manager'
    ? (state.bootstrap.users || []).filter((user) => user.role === 'employee')
    : [];
  return `
    <h2 class="section-title">${state.session.role === 'employee' ? 'Submit Ticket' : 'Create Ticket'}</h2>
    <form id="new-ticket-form" class="ticket-form">
      <div class="row">
        <label>Department
          <select name="departmentId" id="new-ticket-department" required>
            <option value="">Select department</option>
            ${departments.map((department) => `<option value="${department.id}">${department.name}</option>`).join('')}
          </select>
        </label>
        <label>Project
          <select name="projectId" id="new-ticket-project" required>
            <option value="">Select project</option>
          </select>
        </label>
        ${(state.session.role === 'admin' || state.session.role === 'project_manager') ? `
          <label>Requester
            <select name="requesterId" id="new-ticket-requester">
              <option value="">Select employee</option>
              ${requesterOptions.map((user) => `<option value="${user.id}">${user.name} (${user.email})</option>`).join('')}
            </select>
          </label>
        ` : ''}
      </div>
      <div class="row">
        <label>Category
          <select name="categoryId" id="new-ticket-category">
              <option value="">Select category</option>
          </select>
        </label>
        <label>Priority
          <select name="priority">${state.bootstrap.config.priorities.map((item) => `<option value="${item}">${item}</option>`).join('')}</select>
        </label>
        <label>Impact
          <select name="impact">${state.bootstrap.config.impacts.map((item) => `<option value="${item}">${item}</option>`).join('')}</select>
        </label>
        <label>Urgency
          <select name="urgency">${state.bootstrap.config.urgencies.map((item) => `<option value="${item}">${item}</option>`).join('')}</select>
        </label>
      </div>
      <label>Subject
        <input name="subject" required />
      </label>
      <label>Description
        <textarea name="description" required></textarea>
      </label>
      <div id="dynamic-fields"></div>
      <label>Attachments
        <input type="file" id="new-ticket-files" multiple />
      </label>
      <button class="primary" type="submit">Create Ticket</button>
    </form>
  `;
}

function adminConfigView() {
  return `
    <h2 class="section-title">Admin Configuration</h2>
    <div class="grid">
      <section class="panel">
        <h3>Departments & Categories</h3>
        <form id="department-form" class="form">
          <div class="row">
            <label>Name <input name="name" required /></label>
            <label>Description <input name="description" /></label>
          </div>
          <button class="primary" type="submit">Add Department</button>
        </form>
        <table class="table">
          <tr><th>Department</th><th>Description</th></tr>
          ${state.bootstrap.departments.map((department) => `<tr><td>${department.name}</td><td>${department.description || ''}</td></tr>`).join('')}
        </table>
        <form id="category-form" class="form">
          <div class="row">
            <label>Department
              <select name="departmentId">${state.bootstrap.departments.map((department) => `<option value="${department.id}">${department.name}</option>`).join('')}</select>
            </label>
            <label>Category Name <input name="name" required /></label>
          </div>
          <button class="secondary" type="submit">Add Category</button>
        </form>
      </section>
      <section class="panel">
        <h3>Dynamic Form Builder</h3>
        <form id="field-form" class="form">
          <div class="row">
            <label>Department
              <select name="departmentId">${state.bootstrap.departments.map((department) => `<option value="${department.id}">${department.name}</option>`).join('')}</select>
            </label>
            <label>Label <input name="label" required /></label>
            <label>Field Key <input name="fieldKey" required /></label>
          </div>
          <div class="row">
            <label>Type
              <select name="fieldType">
                <option value="text">Text</option>
                <option value="textarea">Textarea</option>
                <option value="select">Select</option>
              </select>
            </label>
            <label>Options (comma separated)
              <input name="options" />
            </label>
            <label>Required
              <select name="isRequired"><option value="0">No</option><option value="1">Yes</option></select>
            </label>
          </div>
          <button class="primary" type="submit">Add Field</button>
        </form>
        <table class="table">
          <tr><th>Department</th><th>Field</th><th>Type</th><th>Required</th></tr>
          ${state.bootstrap.formFields.map((field) => `
            <tr>
              <td>${state.bootstrap.departments.find((item) => item.id === field.department_id)?.name || ''}</td>
              <td>${field.label} <span class="subtle">(${field.field_key})</span></td>
              <td>${field.field_type}</td>
              <td>${field.is_required ? 'Yes' : 'No'}</td>
            </tr>
          `).join('')}
        </table>
      </section>
      <section class="panel">
        <h3>SLA & Global Settings</h3>
        <form id="sla-form" class="form">
          <div class="row">
            <label>Department
              <select name="departmentId">${state.bootstrap.departments.map((department) => `<option value="${department.id}">${department.name}</option>`).join('')}</select>
            </label>
            <label>Policy Name <input name="name" required /></label>
          </div>
          <div class="row">
            <label>First Response Minutes <input name="firstResponseMinutes" type="number" value="30" required /></label>
            <label>Resolution Minutes <input name="resolutionMinutes" type="number" value="480" required /></label>
            <label>Pause Statuses <input name="pauseStatuses" value="Pending" /></label>
          </div>
          <div class="row">
            <label>Business Hours Start <input name="businessHoursStart" value="09:00" required /></label>
            <label>Business Hours End <input name="businessHoursEnd" value="18:00" required /></label>
            <label>Escalation Rule <input name="escalationRule" /></label>
          </div>
          <button class="primary" type="submit">Save SLA</button>
        </form>
        <form id="settings-form" class="form">
          <div class="row">
            <label>Priority Options <input name="priorityOptions" value="${state.bootstrap.config.priorities.join(', ')}" /></label>
            <label>Impact Options <input name="impactOptions" value="${state.bootstrap.config.impacts.join(', ')}" /></label>
            <label>Urgency Options <input name="urgencyOptions" value="${state.bootstrap.config.urgencies.join(', ')}" /></label>
          </div>
          <div class="row">
            <label>Ticket Prefix <input name="prefix" value="${state.bootstrap.config.ticketIdConfig.prefix}" /></label>
            <label>Ticket Format <input name="format" value="${state.bootstrap.config.ticketIdConfig.format}" /></label>
            <label>Attachment Limit (MB) <input name="maxFileSizeMb" type="number" value="${state.bootstrap.config.attachmentSettings.maxFileSizeMb}" /></label>
          </div>
          <button class="secondary" type="submit">Update Settings</button>
        </form>
      </section>
      <section class="panel">
        <h3>Users & Projects</h3>
        <form id="user-form" class="form">
          <div class="row">
            <label>Name <input name="name" required /></label>
            <label>Email <input name="email" type="email" required /></label>
            <label>Password <input name="password" value="Welcome@123" required /></label>
          </div>
          <div class="row">
            <label>Role
              <select name="role">
                <option value="employee">Employee</option>
                <option value="project_manager">Project Manager</option>
                <option value="admin">Admin</option>
              </select>
            </label>
            <label>Department
              <select name="departmentId">${state.bootstrap.departments.map((department) => `<option value="${department.id}">${department.name}</option>`).join('')}</select>
            </label>
          </div>
          <button class="primary" type="submit">Create User</button>
        </form>
        <table class="table">
          <tr><th>Name</th><th>Email</th><th>Role</th><th>Department</th></tr>
          ${state.bootstrap.users.map((user) => `
            <tr>
              <td>${user.name}</td>
              <td>${user.email}</td>
              <td>${roleLabel(user.role)}</td>
              <td>${state.bootstrap.departments.find((department) => department.id === user.department_id)?.name || ''}</td>
            </tr>
          `).join('')}
        </table>
      </section>
      <section class="panel">
        <h3>Projects & Memberships</h3>
        <form id="project-form" class="form">
          <div class="row">
            <label>Department
              <select name="departmentId">${state.bootstrap.departments.map((department) => `<option value="${department.id}">${department.name}</option>`).join('')}</select>
            </label>
            <label>Project Name <input name="name" required /></label>
            <label>Project Code <input name="code" required /></label>
          </div>
          <label>Description <input name="description" /></label>
          <button class="secondary" type="submit">Create Project</button>
        </form>
        <table class="table">
          <tr><th>Project</th><th>Code</th><th>Department</th><th>Members</th></tr>
          ${state.bootstrap.projects.map((project) => `
            <tr>
              <td>${project.name}</td>
              <td class="mono">${project.code}</td>
              <td>${state.bootstrap.departments.find((department) => department.id === project.department_id)?.name || ''}</td>
              <td>${(state.bootstrap.memberships || []).filter((membership) => membership.project_id === project.id).length}</td>
            </tr>
          `).join('')}
        </table>
        <form id="membership-form" class="form">
          <div class="row">
            <label>Project
              <select name="projectId">${state.bootstrap.projects.map((project) => `<option value="${project.id}">${project.name} (${project.code})</option>`).join('')}</select>
            </label>
            <label>User
              <select name="userId">${state.bootstrap.users.map((user) => `<option value="${user.id}">${user.name} (${roleLabel(user.role)})</option>`).join('')}</select>
            </label>
            <label>Membership Role
              <select name="membershipRole">
                <option value="employee">Employee</option>
                <option value="project_manager">Project Manager</option>
              </select>
            </label>
          </div>
          <button class="primary" type="submit">Assign To Project</button>
        </form>
        <table class="table">
          <tr><th>Project</th><th>User</th><th>Membership</th></tr>
          ${(state.bootstrap.memberships || []).map((membership) => {
            const project = state.bootstrap.projects.find((item) => item.id === membership.project_id);
            const user = state.bootstrap.users.find((item) => item.id === membership.user_id);
            return `<tr><td>${project?.name || ''}</td><td>${user?.name || ''}</td><td>${roleLabel(membership.membership_role)}</td></tr>`;
          }).join('')}
        </table>
      </section>
    </div>
  `;
}

function reportsView() {
  const summary = state.reports;
  if (!summary) {
    return '<p class="subtle">Reports are loading...</p>';
  }
  return `
    <h2 class="section-title">Reporting & Export</h2>
    <div class="stats">
      <div class="stat-card"><strong>${summary.totalTickets}</strong><br />Total Tickets</div>
      <div class="stat-card"><strong>${summary.openTickets}</strong><br />Open</div>
      <div class="stat-card"><strong>${summary.resolvedTickets}</strong><br />Resolved</div>
      <div class="stat-card"><strong>${summary.closedTickets}</strong><br />Closed</div>
      <div class="stat-card"><strong>${summary.breachedFirstResponse}</strong><br />First Response Breaches</div>
      <div class="stat-card"><strong>${summary.breachedResolution}</strong><br />Resolution Breaches</div>
    </div>
    <div class="panel">
      <h3>Department Distribution</h3>
      <table class="table">
        <tr><th>Department</th><th>Tickets</th></tr>
        ${summary.byDepartment.map((item) => `<tr><td>${item.department}</td><td>${item.count}</td></tr>`).join('')}
      </table>
      <p>
        <a href="/exports/tickets.csv">Download CSV</a> |
        <a href="/exports/tickets.xls">Download Excel</a>
      </p>
    </div>
  `;
}

function integrationsView() {
  return `
    <h2 class="section-title">Integrations</h2>
    <div class="grid">
      ${state.session.role === 'admin' ? `
        <section class="panel">
          <h3>API Key Management</h3>
          <form id="api-key-form" class="form">
            <div class="row">
              <label>Name <input name="name" required /></label>
              <label>Permissions
                <select name="permissions" multiple size="2">
                  <option value="tickets:create">tickets:create</option>
                  <option value="tickets:read">tickets:read</option>
                </select>
              </label>
            </div>
            <button class="primary" type="submit">Create API Key</button>
          </form>
          <table class="table">
            <tr><th>Name</th><th>Permissions</th><th>Last Used</th></tr>
            ${state.apiKeys.map((key) => `<tr><td>${key.name}</td><td>${key.permissions.join(', ')}</td><td>${key.last_used_at || 'Never'}</td></tr>`).join('')}
          </table>
        </section>
      ` : ''}
      <section class="panel">
        <h3>Inbound Email Activity</h3>
        <div class="muted-block">
          <div>Use <span class="mono">POST /api/email/inbound</span> with a valid <span class="mono">x-api-key</span> carrying <span class="mono">tickets:create</span>.</div>
          <div>Payload example: <span class="mono">{ "from": "employee@company.com", "to": "it-support@company.com", "subject": "VPN issue", "body": "Unable to connect", "department": "IT" }</span></div>
        </div>
        <table class="table">
          <tr><th>Direction</th><th>Subject</th><th>Sender</th><th>Created</th></tr>
          ${state.emailLogs.map((email) => `<tr><td>${email.direction}</td><td>${email.subject}</td><td>${email.sender}</td><td>${email.created_at}</td></tr>`).join('')}
        </table>
      </section>
      <section class="panel">
        <h3>REST API</h3>
        <div class="muted-block">
          <div><span class="mono">POST /api/integration/tickets</span> creates tickets.</div>
          <div><span class="mono">GET /api/integration/tickets/:id</span> returns status and history.</div>
          <div>Authentication uses <span class="mono">x-api-key</span> with configurable permissions.</div>
        </div>
      </section>
    </div>
  `;
}

async function hydrateTicketDetail() {
  const ticket = currentTicket();
  const detailRoot = document.getElementById('ticket-loaded');
  if (!ticket || !detailRoot) return;
  const fullTicket = await loadTicket(ticket.id);
  detailRoot.outerHTML = `
    <div>
      <div class="muted-block">
        <strong>Description</strong><br />
        ${fullTicket.description}
      </div>
      <div class="row">
        <div><strong>Requester</strong><br />${fullTicket.requester?.name || 'System'} (${fullTicket.requester?.email || 'n/a'})</div>
        <div><strong>Assigned Project Manager</strong><br />${fullTicket.assigned?.name || 'Unassigned'}</div>
        <div><strong>Project</strong><br />${fullTicket.project?.name || 'No Project'}</div>
        <div><strong>Status</strong><br />${fullTicket.status}</div>
      </div>
      ${fullTicket.requested_status ? `
        <div class="muted-block">
          <strong>Pending Employee Status Request</strong><br />
          Requested status: ${fullTicket.requested_status}<br />
          Remarks: ${fullTicket.requested_status_note || 'No remarks'}<br />
          Requested by: ${fullTicket.requested_status_by_user?.name || 'Unknown'}<br />
          Requested at: ${fullTicket.requested_status_at || 'N/A'}
        </div>
      ` : ''}
      ${Object.keys(fullTicket.form_data || {}).length ? `
        <div class="muted-block">
          <strong>Dynamic Form Data</strong><br />
          ${Object.entries(fullTicket.form_data).map(([key, value]) => `<div><span class="mono">${key}</span>: ${value}</div>`).join('')}
        </div>
      ` : ''}
      ${fullTicket.attachments.length ? `
        <div class="muted-block">
          <strong>Attachments</strong><br />
          ${fullTicket.attachments.map((attachment) => `<div><a href="${attachment.downloadUrl}">${attachment.file_name}</a> (${Math.round(attachment.size_bytes / 1024)} KB)</div>`).join('')}
        </div>
      ` : ''}
      <div>
        <h3>Conversation & History</h3>
        <div class="comments">
          ${fullTicket.comments.map((comment) => `
            <div class="comment ${comment.is_internal ? 'internal' : ''}">
              <strong>${comment.author_name}</strong> ${comment.is_internal ? '<span class="badge">Internal Note</span>' : ''}
              <div>${comment.body}</div>
              <div class="subtle">${comment.created_at}</div>
            </div>
          `).join('')}
        </div>
      </div>
      ${state.session.role !== 'employee' ? `
          <div class="row">
          <form id="status-form" class="form">
            <input type="hidden" name="ticketId" value="${fullTicket.id}" />
            <label>Status
              <select name="status">
                ${['Open', 'In Progress', 'Pending', 'Resolved', 'Closed'].map((status) => `<option value="${status}" ${status === fullTicket.status ? 'selected' : ''}>${status}</option>`).join('')}
              </select>
            </label>
            <button class="secondary" type="submit">Update Status</button>
          </form>
          ${state.session.role === 'admin' ? `
          <form id="route-form" class="form">
            <input type="hidden" name="ticketId" value="${fullTicket.id}" />
            <label>Assign Project Manager
              <select name="assignedAgentId">
                <option value="">Unassigned</option>
                ${state.bootstrap.users.filter((user) => user.role === 'project_manager' || user.role === 'admin' || user.role === 'agent').map((user) => `<option value="${user.id}" ${user.id === fullTicket.assigned?.id ? 'selected' : ''}>${user.name}</option>`).join('')}
              </select>
            </label>
            <label>Department
              <select name="departmentId">
                ${state.bootstrap.departments.map((department) => `<option value="${department.id}" ${department.id === fullTicket.department?.id ? 'selected' : ''}>${department.name}</option>`).join('')}
              </select>
            </label>
            <label>Project
              <select name="projectId">
                ${state.bootstrap.projects.filter((project) => project.department_id === fullTicket.department?.id).map((project) => `<option value="${project.id}" ${project.id === fullTicket.project?.id ? 'selected' : ''}>${project.name}</option>`).join('')}
              </select>
            </label>
            <button class="secondary" type="submit">Transfer / Assign</button>
          </form>
          ` : ''}
          <form id="escalate-form" class="form">
            <input type="hidden" name="ticketId" value="${fullTicket.id}" />
            <button class="danger" type="submit">Escalate Ticket</button>
          </form>
        </div>
      ` : ''}
      <form id="reply-form" class="form">
        <input type="hidden" name="ticketId" value="${fullTicket.id}" />
        <label>Reply
          <textarea name="body" required></textarea>
        </label>
        ${state.session.role !== 'employee' ? `
          <label>Comment Type
            <select name="isInternal">
              <option value="0">Employee-visible comment</option>
              <option value="1">Internal note</option>
            </select>
          </label>
        ` : ''}
        <label>Attachments
          <input type="file" id="reply-files" multiple />
        </label>
        <button class="primary" type="submit">Post Update</button>
      </form>
      ${state.session.role === 'employee' ? `
        <form id="status-request-form" class="form">
          <input type="hidden" name="ticketId" value="${fullTicket.id}" />
          <label>Requested Status
            <select name="status">
              ${['Open', 'In Progress', 'Pending', 'Resolved', 'Closed'].map((status) => `<option value="${status}" ${status === (fullTicket.requested_status || fullTicket.status) ? 'selected' : ''}>${status}</option>`).join('')}
            </select>
          </label>
          <label>Remarks
            <textarea name="remarks" placeholder="Share why you want this status updated."></textarea>
          </label>
          <button class="secondary" type="submit">Request Status Review</button>
        </form>
      ` : ''}
      <div>
        <h3>Audit Trail</h3>
        <div class="comments">
          ${fullTicket.history.map((entry) => `
            <div class="comment">
              <strong>${entry.event_type}</strong> by ${entry.actor_name}
              <div class="subtle">${entry.created_at}</div>
            </div>
          `).join('')}
        </div>
      </div>
    </div>
  `;
}

function renderMainView(key) {
  const panel = document.getElementById('view-panel');
  if (!panel) return;
  if (key === 'tickets') {
    panel.innerHTML = ticketsView();
    bindTicketClicks();
    hydrateTicketDetail().then(bindTicketForms).catch((error) => setError(error.message));
  } else if (key === 'new-ticket') {
    panel.innerHTML = newTicketView();
    bindNewTicketForm();
  } else if (key === 'admin-config') {
    panel.innerHTML = adminConfigView();
    bindAdminForms();
  } else if (key === 'reports') {
    panel.innerHTML = reportsView();
  } else if (key === 'integrations') {
    panel.innerHTML = integrationsView();
    bindApiKeyForm();
  }
}

function bindTicketClicks() {
  document.querySelectorAll('[data-ticket]').forEach((button) => {
    button.addEventListener('click', async () => {
      state.selectedTicketId = Number(button.dataset.ticket);
      renderMainView('tickets');
    });
  });
}

function bindNav() {
  document.querySelectorAll('[data-nav]').forEach((button) => {
    button.addEventListener('click', () => {
      document.querySelectorAll('[data-nav]').forEach((node) => node.classList.remove('active'));
      button.classList.add('active');
      clearFlash();
      renderMainView(button.dataset.nav);
    });
  });
}

function bindLogin() {
  document.getElementById('login-form')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    clearFlash();
    const form = new FormData(event.currentTarget);
    try {
      await api('/api/login', {
        method: 'POST',
        body: JSON.stringify({
          email: form.get('email'),
          password: form.get('password')
        })
      });
      await loadSession();
    } catch (error) {
      setError(error.message);
    }
  });
}

function bindLogout() {
  document.getElementById('logout-btn')?.addEventListener('click', async () => {
    await api('/api/logout', { method: 'POST', body: '{}' });
    state.session = null;
    state.bootstrap = null;
    state.tickets = [];
    state.selectedTicketId = null;
    render();
  });
}

function bindNewTicketForm() {
  const departmentSelect = document.getElementById('new-ticket-department');
  const projectSelect = document.getElementById('new-ticket-project');
  const categorySelect = document.getElementById('new-ticket-category');
  const requesterSelect = document.getElementById('new-ticket-requester');
  const dynamicFields = document.getElementById('dynamic-fields');

  const renderDepartmentBits = () => {
    const departmentId = Number(departmentSelect.value || 0);
    const allowedProjects = state.session.role === 'admin' ? (state.bootstrap.projects || []) : accessibleProjects();
    const departmentProjects = allowedProjects.filter((project) => project.department_id === departmentId);
    projectSelect.innerHTML = `<option value="">Select project</option>${departmentProjects.map((project) => `<option value="${project.id}">${project.name} (${project.code})</option>`).join('')}`;
    if (departmentProjects.length === 1) {
      projectSelect.value = String(departmentProjects[0].id);
    }
    categorySelect.innerHTML = `<option value="">Select category</option>${departmentCategories(departmentId).map((item) => `<option value="${item.id}">${item.name}</option>`).join('')}`;
    dynamicFields.innerHTML = departmentFields(departmentId).map((field) => `
      <label>${field.label}
        ${field.field_type === 'textarea'
          ? `<textarea name="field:${field.field_key}" ${field.is_required ? 'required' : ''}></textarea>`
          : field.field_type === 'select'
            ? `<select name="field:${field.field_key}" ${field.is_required ? 'required' : ''}>${(field.options || []).map((option) => `<option value="${option}">${option}</option>`).join('')}</select>`
            : `<input name="field:${field.field_key}" ${field.is_required ? 'required' : ''} />`
        }
      </label>
      `).join('');

    if (requesterSelect && projectSelect.value) {
      renderRequesterOptions(Number(projectSelect.value));
    } else if (requesterSelect) {
      requesterSelect.innerHTML = '<option value="">Select employee</option>';
    }
  };

  const renderRequesterOptions = (projectId) => {
    if (!requesterSelect) return;
    const employees = projectMembers(projectId, 'employee');
    requesterSelect.innerHTML = `<option value="">Select employee</option>${employees.map((user) => `<option value="${user.id}">${user.name} (${user.email})</option>`).join('')}`;
  };

  departmentSelect?.addEventListener('change', renderDepartmentBits);
  projectSelect?.addEventListener('change', () => renderRequesterOptions(Number(projectSelect.value || 0)));

  if (departmentSelect && departmentSelect.options.length > 1) {
    departmentSelect.value = departmentSelect.options[1].value;
  }
  renderDepartmentBits();

  document.getElementById('new-ticket-form')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    clearFlash();
    const form = new FormData(event.currentTarget);
    const formData = {};
    for (const [key, value] of form.entries()) {
      if (String(key).startsWith('field:')) {
        formData[String(key).split(':')[1]] = value;
      }
    }
    try {
      const attachments = await collectAttachments(document.getElementById('new-ticket-files'));
        await api('/api/tickets', {
          method: 'POST',
          body: JSON.stringify({
            departmentId: form.get('departmentId'),
            projectId: form.get('projectId'),
            categoryId: form.get('categoryId'),
            requesterId: form.get('requesterId'),
            priority: form.get('priority'),
            impact: form.get('impact'),
            urgency: form.get('urgency'),
          subject: form.get('subject'),
          description: form.get('description'),
          formData,
          attachments
        })
      });
      await loadTickets();
      setNotice('Ticket created successfully.');
      render();
      renderMainView('tickets');
    } catch (error) {
      setError(error.message);
    }
  });
}

function bindAdminForms() {
  document.getElementById('department-form')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    try {
      const data = await api('/api/admin/departments', {
        method: 'POST',
        body: JSON.stringify({ name: form.get('name'), description: form.get('description') })
      });
      state.bootstrap.departments = data.departments;
      setNotice('Department added.');
      render();
      renderMainView('admin-config');
    } catch (error) {
      setError(error.message);
    }
  });

  document.getElementById('category-form')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    try {
      const data = await api('/api/admin/categories', {
        method: 'POST',
        body: JSON.stringify({ departmentId: form.get('departmentId'), name: form.get('name') })
      });
      state.bootstrap.categories = data.categories;
      setNotice('Category added.');
      render();
      renderMainView('admin-config');
    } catch (error) {
      setError(error.message);
    }
  });

  document.getElementById('field-form')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    try {
      const data = await api('/api/admin/form-fields', {
        method: 'POST',
        body: JSON.stringify({
          departmentId: form.get('departmentId'),
          label: form.get('label'),
          fieldKey: form.get('fieldKey'),
          fieldType: form.get('fieldType'),
          options: String(form.get('options') || '').split(',').map((item) => item.trim()).filter(Boolean),
          isRequired: form.get('isRequired') === '1'
        })
      });
      state.bootstrap.formFields = data.formFields.map((field) => ({
        ...field,
        options: Array.isArray(field.options_json) ? field.options_json : JSON.parse(field.options_json || '[]')
      }));
      setNotice('Dynamic field added.');
      render();
      renderMainView('admin-config');
    } catch (error) {
      setError(error.message);
    }
  });

  document.getElementById('sla-form')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    try {
      const data = await api('/api/admin/sla-policies', {
        method: 'POST',
        body: JSON.stringify({
          departmentId: form.get('departmentId'),
          name: form.get('name'),
          firstResponseMinutes: form.get('firstResponseMinutes'),
          resolutionMinutes: form.get('resolutionMinutes'),
          businessHoursStart: form.get('businessHoursStart'),
          businessHoursEnd: form.get('businessHoursEnd'),
          pauseStatuses: String(form.get('pauseStatuses')).split(',').map((item) => item.trim()).filter(Boolean),
          escalationRule: form.get('escalationRule')
        })
      });
      state.bootstrap.slaPolicies = data.slaPolicies;
      setNotice('SLA policy saved.');
    } catch (error) {
      setError(error.message);
    }
  });

  document.getElementById('settings-form')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    try {
      const data = await api('/api/admin/settings', {
        method: 'POST',
        body: JSON.stringify({
          priorityOptions: String(form.get('priorityOptions')).split(',').map((item) => item.trim()).filter(Boolean),
          impactOptions: String(form.get('impactOptions')).split(',').map((item) => item.trim()).filter(Boolean),
          urgencyOptions: String(form.get('urgencyOptions')).split(',').map((item) => item.trim()).filter(Boolean),
          ticketIdConfig: { prefix: form.get('prefix'), format: form.get('format') },
          attachmentSettings: { maxFileSizeMb: Number(form.get('maxFileSizeMb')), maxFilesPerMessage: 5 }
        })
      });
      state.bootstrap.config = data.config;
      setNotice('Global settings updated.');
    } catch (error) {
      setError(error.message);
    }
  });

  document.getElementById('user-form')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    try {
      const data = await api('/api/admin/users', {
        method: 'POST',
        body: JSON.stringify({
          name: form.get('name'),
          email: form.get('email'),
          password: form.get('password'),
          role: form.get('role'),
          departmentId: form.get('departmentId')
        })
      });
      state.bootstrap.users = data.users;
      setNotice('User created.');
      render();
      renderMainView('admin-config');
    } catch (error) {
      setError(error.message);
    }
  });

  document.getElementById('project-form')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    try {
      const data = await api('/api/admin/projects', {
        method: 'POST',
        body: JSON.stringify({
          departmentId: form.get('departmentId'),
          name: form.get('name'),
          code: form.get('code'),
          description: form.get('description')
        })
      });
      state.bootstrap.projects = data.projects;
      setNotice('Project created.');
      render();
      renderMainView('admin-config');
    } catch (error) {
      setError(error.message);
    }
  });

  document.getElementById('membership-form')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    try {
      const data = await api('/api/admin/project-memberships', {
        method: 'POST',
        body: JSON.stringify({
          projectId: form.get('projectId'),
          userId: form.get('userId'),
          membershipRole: form.get('membershipRole')
        })
      });
      state.bootstrap.memberships = data.memberships;
      setNotice('Project membership assigned.');
      render();
      renderMainView('admin-config');
    } catch (error) {
      setError(error.message);
    }
  });
}

function bindApiKeyForm() {
  document.getElementById('api-key-form')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const permissions = [...form.querySelector('[name="permissions"]').selectedOptions].map((option) => option.value);
    try {
      const data = await api('/api/admin/api-keys', {
        method: 'POST',
        body: JSON.stringify({ name: new FormData(form).get('name'), permissions })
      });
      await loadAdminExtras();
      setNotice(`API key created. Copy it now: ${data.apiKey}`);
      render();
      renderMainView('integrations');
    } catch (error) {
      setError(error.message);
    }
  });
}

function bindTicketForms() {
  document.getElementById('reply-form')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    try {
      const attachments = await collectAttachments(document.getElementById('reply-files'));
      await api(`/api/tickets/${form.get('ticketId')}/comment`, {
        method: 'POST',
        body: JSON.stringify({
          body: form.get('body'),
          isInternal: form.get('isInternal') === '1',
          attachments
        })
      });
      await loadTickets();
      setNotice('Update posted.');
      render();
      renderMainView('tickets');
    } catch (error) {
      setError(error.message);
    }
  });

  document.getElementById('status-request-form')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    try {
      await api(`/api/tickets/${form.get('ticketId')}/status-request`, {
        method: 'POST',
        body: JSON.stringify({
          status: form.get('status'),
          remarks: form.get('remarks')
        })
      });
      await loadTickets();
      setNotice('Status update request submitted for review.');
      render();
      renderMainView('tickets');
    } catch (error) {
      setError(error.message);
    }
  });

  document.getElementById('status-form')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    try {
      await api(`/api/tickets/${form.get('ticketId')}/status`, {
        method: 'POST',
        body: JSON.stringify({ status: form.get('status') })
      });
      await loadTickets();
      setNotice('Ticket status updated.');
      render();
      renderMainView('tickets');
    } catch (error) {
      setError(error.message);
    }
  });

  document.getElementById('route-form')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    try {
        await api(`/api/tickets/${form.get('ticketId')}/assign`, {
          method: 'POST',
          body: JSON.stringify({
            assignedAgentId: form.get('assignedAgentId'),
            departmentId: form.get('departmentId'),
            projectId: form.get('projectId')
          })
        });
      await loadTickets();
      setNotice('Ticket reassigned.');
      render();
      renderMainView('tickets');
    } catch (error) {
      setError(error.message);
    }
  });

  document.getElementById('escalate-form')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    try {
      await api(`/api/tickets/${form.get('ticketId')}/escalate`, {
        method: 'POST',
        body: JSON.stringify({})
      });
      await loadTickets();
      setNotice('Ticket escalated.');
      render();
      renderMainView('tickets');
    } catch (error) {
      setError(error.message);
    }
  });
}

function render() {
  app.innerHTML = state.session ? shellView() : loginView();
  if (state.session) {
    bindLogout();
    bindNav();
    renderMainView('tickets');
  } else {
    bindLogin();
  }
}

loadSession();
