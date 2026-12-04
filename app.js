// JOOLRY Order FMS v3.6 — Decision Flow matching diagram
(function () {
  'use strict';
  const C = window.Core;
  const rpc = C.rpc, getToken = C.getToken, setSession = C.setSession,
        clearSession = C.clearSession, getUser = C.getUser,
        fmtDate = C.fmtDate, money = C.money, $ = C.$, $$ = C.$$;

  let state = { user: null, orders: [], stages: [], allowedStages: [], view: 'dashboard', selected: null, loading: false };
  let pollTimer = null;

  const VIEW_TITLES = { dashboard: 'Dashboard', mywork: 'Pending Works', kanban: 'By Stages', due: 'Due Today', late: 'Late Orders', fms: 'All Orders', refund: 'Refunds' };
  const STAGE_LABELS = { NEW: 'New', STOCK_CHECK: 'Stock Check', VENDOR_CONTACT: 'Vendor Contact', VENDOR_ARRANGE: 'Vendor Arrange', VENDOR_FOLLOWUP: 'Vendor Follow-up', CLIENT_DECISION: 'Client Decision', READY_PACKING: 'Ready for Packing', PACKING: 'Packing', DISPATCH: 'Dispatch', TRACKING_UPDATE: 'Tracking Update', DISPATCHED: 'Dispatched', REFUND_PROCESS: 'Refund Process', REFUNDED: 'Refunded', DELAYED: 'Delayed', CANCELLED: 'Cancelled' };

  // Decision-based flow matching the diagram
  const DECISION_FLOW = {
    STOCK_CHECK: [
      { to: 'READY_PACKING', label: 'YES — Stock Available', decision: 'Available', class: 'ok' },
      { to: 'VENDOR_CONTACT', label: 'NO — Contact Vendor', decision: 'Not Available', class: 'warn' },
      { to: 'VENDOR_CONTACT', label: 'Partial Stock', decision: 'Partial', class: 'info' }
    ],
    VENDOR_CONTACT: [
      { to: 'VENDOR_ARRANGE', label: 'Within 1 Week', decision: 'Within_1_Week', class: 'ok' },
      { to: 'DELAYED', label: 'More than 1 Week', decision: 'More_Than_1_Week', class: 'warn' },
      { to: 'CLIENT_DECISION', label: 'Unavailable', decision: 'Unavailable', class: 'danger' },
      { to: 'VENDOR_FOLLOWUP', label: 'Need Follow-up', decision: 'Need_Followup', class: 'info' }
    ],
    VENDOR_ARRANGE: [
      { to: 'READY_PACKING', label: 'Arranged', decision: 'Arranged', class: 'ok' },
      { to: 'VENDOR_FOLLOWUP', label: 'Pending', decision: 'Pending', class: 'warn' },
      { to: 'CLIENT_DECISION', label: 'Cannot Arrange', decision: 'Cannot_Arrange', class: 'danger' }
    ],
    VENDOR_FOLLOWUP: [
      { to: 'READY_PACKING', label: 'YES — Received', decision: 'Received', class: 'ok' },
      { to: 'VENDOR_FOLLOWUP', label: 'NO — Continue', decision: 'Not_Received', class: 'warn' },
      { to: 'CLIENT_DECISION', label: 'Still Unavailable', decision: 'Still_Unavailable', class: 'danger' }
    ],
    CLIENT_DECISION: [
      { to: 'READY_PACKING', label: 'Similar Option', decision: 'Similar_Product', class: 'ok' },
      { to: 'REFUND_PROCESS', label: 'Refund', decision: 'Refund', class: 'danger' },
      { to: 'VENDOR_FOLLOWUP', label: 'Wait', decision: 'Wait', class: 'info' },
    ],
    DELAYED: [
      { to: 'CLIENT_DECISION', label: 'Contact Client', decision: 'Contact_Client', class: 'primary' },
      { to: 'VENDOR_FOLLOWUP', label: 'Follow-up Vendor', decision: 'Follow_Vendor', class: '' }
    ],
    READY_PACKING: [
      { to: 'PACKING', label: 'Start Packing', decision: '', class: 'ok' }
    ],
    PACKING: [
      { to: 'DISPATCH', label: 'Packed → Dispatch', decision: '', class: 'info' }
    ],
    DISPATCH: [
      { to: 'TRACKING_UPDATE', label: 'Dispatched → Update Tracking', decision: '', class: 'warn' }
    ],
    TRACKING_UPDATE: [
      { to: 'DISPATCHED', label: 'Tracking Updated → Complete', decision: '', class: 'ok' }
    ],
    REFUND_PROCESS: [
      { to: 'REFUNDED', label: 'Refund Completed', decision: 'Refunded', class: 'ok' }
    ]
  };

  const KANBAN_STAGES = ['STOCK_CHECK', 'VENDOR_CONTACT', 'VENDOR_ARRANGE', 'VENDOR_FOLLOWUP', 'CLIENT_DECISION', 'READY_PACKING', 'PACKING', 'DISPATCH', 'TRACKING_UPDATE', 'REFUND_PROCESS', 'COMPLETED'];
  const DEFAULT_STAGES = KANBAN_STAGES.map((code, i) => ({ stageCode: code, stageName: STAGE_LABELS[code] || code, sortOrder: i + 1, tatOfficeHours: 9 }));

  function role() { return String(state.user && state.user.role || '').toLowerCase(); }
  function isAdmin() { return role() === 'admin'; }
  function isViewer() { return role() === 'viewer'; }
  function canDoStage(stageCode) { if (isAdmin()) return true; if (isViewer()) return false; const allowed = state.allowedStages || []; return allowed.indexOf('ALL') !== -1 || allowed.indexOf(String(stageCode || '').toUpperCase()) !== -1; }
  function hasAnyStage() { return isAdmin() || (state.allowedStages && state.allowedStages.length > 0); }
  function isOpen(o) { const s = String(o.overallStatus || '').toLowerCase(); return s !== 'completed' && s !== 'refunded' && s !== 'cancelled'; }
  function isTerminal(stage) { return ['DISPATCHED', 'REFUNDED', 'CANCELLED'].indexOf(String(stage || '').toUpperCase()) !== -1; }
  function stageLabel(code) { return STAGE_LABELS[String(code || '').toUpperCase()] || code || '—'; }
  function getStages() { return (state.stages && state.stages.length) ? state.stages : DEFAULT_STAGES; }
  function setLoading(on) { 
    state.loading = on; 
    const el = $('#global-loading'); 
    if (el) { 
      if (on) {
        el.style.display = 'flex';
        el.textContent = 'Syncing…';
        el.classList.remove('full');
      } else {
        el.style.display = 'none';
      }
    } 
  }
  function hideLoadingOverlay() { const el = $('#loading-overlay'); if (el) el.classList.add('hidden'); }
  function toast(msg, type) { const el = $('#toast'); if (!el) return; el.textContent = msg; el.className = 'toast show' + (type === 'error' ? ' error' : type === 'ok' ? ' ok' : ''); clearTimeout(el._t); el._t = setTimeout(() => { el.className = 'toast'; }, 2800); }
  function confirmDialog(title, msg) {
    return new Promise(resolve => {
      const overlay = $('#confirm-overlay'), titleEl = $('#confirm-title'), msgEl = $('#confirm-msg'), okBtn = $('#confirm-ok'), cancelBtn = $('#confirm-cancel');
      if (!overlay) { resolve(true); return; }
      if (titleEl) titleEl.textContent = title || 'Confirm';
      if (msgEl) msgEl.textContent = msg || 'Are you sure?';
      overlay.style.display = 'flex';
      const cleanup = () => { overlay.style.display = 'none'; okBtn.onclick = null; cancelBtn.onclick = null; };
      okBtn.onclick = () => { cleanup(); resolve(true); };
      cancelBtn.onclick = () => { cleanup(); resolve(false); };
    });
  }
  function esc(s) { return String(s == null ? '' : s).replace(/&/g, '&').replace(/</g, '<').replace(/>/g, '>').replace(/"/g, '"'); }
  function delayVal(o) {
    const d = parseFloat(o.delayOfficeHrs);
    if (!isNaN(d) && d > 0) return d;
    // Fallback: if nextActionDue is past, calculate hours late
    if (o.nextActionDue) {
      try {
        const due = new Date(String(o.nextActionDue).replace(' ', 'T'));
        const now = new Date();
        if (due < now) return Math.round((now - due) / (1000 * 60 * 60));
      } catch (e) {}
    }
    return 0;
  }
  function fmtDelay(hrs) {
    if (!hrs || hrs <= 0) return 'On time';
    const totalMin = Math.round(hrs * 60);
    const d = Math.floor(totalMin / 1440);
    const h = Math.floor((totalMin % 1440) / 60);
    const m = totalMin % 60;
    let s = '';
    if (d) s += d + 'd ';
    if (h) s += h + 'h ';
    if (m) s += m + 'm';
    return (s.trim() || '0m') + ' late';
  }
  function shortDate(s) { if (!s) return '—'; const t = String(s).replace('T', ' '); return t.length > 16 ? t.slice(5, 16) : t.slice(0, 16); }
  function isOverdue(o) { if (!o.nextActionDue) return false; try { return new Date(String(o.nextActionDue).replace(' ', 'T')) < new Date(); } catch (e) { return false; } }
  function orderNeedsMyAction(o) { if (!isOpen(o) || isViewer()) return false; return canDoStage(String(o.currentStage || 'STOCK_CHECK').toUpperCase()) && !isTerminal(o.currentStage); }

  function filteredOrders(opts) {
    opts = opts || {};
    let list = state.orders || [];
    const q = (opts.search || opts.q || '').toLowerCase().trim();
    const filter = opts.filter || 'all';
    if (filter === 'open') list = list.filter(isOpen);
    else if (filter === 'mine') list = list.filter(orderNeedsMyAction);
    else if (filter === 'late') list = list.filter(o => isOpen(o) && delayVal(o) > 0);
    else if (filter === 'completed') list = list.filter(o => String(o.overallStatus || '').toLowerCase() === 'completed');
    else if (filter === 'refunded') list = list.filter(o => { const s = String(o.overallStatus || '').toLowerCase(); const st = String(o.currentStage || '').toUpperCase(); return s === 'refunded' || st === 'REFUND_PROCESS' || st === 'REFUNDED'; });
    else if (filter === 'due') list = list.filter(o => isOpen(o) && isOverdue(o));
    if (opts.stage) list = list.filter(o => String(o.currentStage || '').toUpperCase() === String(opts.stage).toUpperCase());
    if (opts.city) list = list.filter(o => String(o.city || '').toLowerCase().indexOf(opts.city.toLowerCase()) !== -1);
    if (opts.courier) list = list.filter(o => String(o.courier || '').toLowerCase().indexOf(opts.courier.toLowerCase()) !== -1);
    if (opts.priority) list = list.filter(o => String(o.priority || '').toLowerCase() === opts.priority.toLowerCase());
    if (opts.status) list = list.filter(o => String(o.overallStatus || '').toLowerCase() === opts.status.toLowerCase());
    if (opts.delay === 'ontime') list = list.filter(o => delayVal(o) <= 0);
    else if (opts.delay === 'late') list = list.filter(o => delayVal(o) > 0 && delayVal(o) < 24);
    else if (opts.delay === 'verylate') list = list.filter(o => delayVal(o) >= 24);
    if (q) list = list.filter(o => [o.orderId, o.shopifyNo, o.clientName, o.city, o.phone, o.currentStage, o.overallStatus, o.notes, o.courier].join(' ').toLowerCase().indexOf(q) !== -1);
    return list;
  }


  function fillSelect(id, values, emptyLabel) {
    const el = $(id); if (!el || el.options.length > 1) return;
    (values || []).forEach(v => { if (!v) return; const o = document.createElement('option'); o.value = v; o.textContent = v; el.appendChild(o); });
  }
  function unique(arr) { return [...new Set((arr || []).filter(Boolean))].sort(); }

  async function boot() { if (!getToken()) { hideLoadingOverlay(); showLogin(); return; } state.user = getUser(); showApp(); await refresh(); }
  function showLogin() { hideLoadingOverlay(); $('#login-screen').style.display = 'flex'; $('#app-screen').style.display = 'none'; }

  function showApp() {
    $('#login-screen').style.display = 'none';
    const app = $('#app-screen');
    app.style.display = 'flex';
    app.classList.add('app-enter');
    setTimeout(() => app.classList.remove('app-enter'), 600);
    if (state.user) {
      if (!state.user.allowedStages && state.user.allowedBoxes) state.user.allowedStages = state.user.allowedBoxes;
      state.allowedStages = state.user.allowedStages || [];
      const name = state.user.name || state.user.username || '—';
      const stages = isAdmin() ? 'all' : (state.allowedStages || []).join(', ') || 'none';
      if ($('#user-name')) $('#user-name').textContent = name;
      if ($('#user-role')) $('#user-role').textContent = (state.user.role || '') + ' · ' + stages;
      const av = $('#user-avatar'); if (av) { const parts = String(name).trim().split(/\s+/); av.textContent = ((parts[0] && parts[0][0]) || 'U') + ((parts[1] && parts[1][0]) || ''); }
    }
    applyNavAccess(); startAutoRefresh();
    setView(hasAnyStage() && !isAdmin() && !isViewer() ? 'mywork' : 'dashboard');
  }

  function startAutoRefresh() { stopAutoRefresh(); const sec = (window.APP_CONFIG && window.APP_CONFIG.POLL_INTERVAL) || 45000; pollTimer = setInterval(() => { if (!state.loading && getToken()) refresh(true); }, sec); const badge = $('#auto-badge'); if (badge) { badge.textContent = '● Live'; badge.classList.remove('off'); } }
  function stopAutoRefresh() { if (pollTimer) { clearInterval(pollTimer); pollTimer = null; } }
  function toggleSidebar() { const sb = $('#sidebar'), bd = $('#sidebar-backdrop'); if (sb) sb.classList.toggle('open'); if (bd) bd.classList.toggle('open', sb && sb.classList.contains('open')); }
  function toggleCollapse() { const shell = $('#app-screen'); if (!shell) return; shell.classList.toggle('collapsed'); const btn = document.querySelector('.collapse-btn'); if (btn) btn.textContent = shell.classList.contains('collapsed') ? '»' : '«'; }
  function globalSearch() {
    const q = ($('#global-search') && $('#global-search').value || '').trim();
    const v = state.view || 'dashboard';
    if (v === 'kanban') {
      const ks = $('#kanban-search'); if (ks) ks.value = q;
      renderKanban();
    } else if (v === 'fms') {
      const fs = $('#fms-search'); if (fs) fs.value = q;
      renderFmsSheet();
    } else if (v === 'mywork') {
      const ms = $('#mywork-search'); if (ms) ms.value = q;
      renderMyWork();
    } else {
      // default: go to All Orders
      if (q) { setView('fms'); const fs = $('#fms-search'); if (fs) { fs.value = q; renderFmsSheet(); } }
    }
  }
  function applyTheme(t) { document.documentElement.setAttribute('data-theme', t); try { localStorage.setItem('joolry_fms_theme', t); } catch (e) {} const meta = document.querySelector('meta[name="theme-color"]'); if (meta) meta.content = t === 'dark' ? '#0f1218' : '#f4f6fa'; const btn = $('#theme-btn'); if (btn) btn.textContent = t === 'dark' ? '☀' : '◐'; }
  function toggleTheme() { applyTheme((document.documentElement.getAttribute('data-theme') || 'light') === 'dark' ? 'light' : 'dark'); }
  function initTheme() { let t = 'light'; try { t = localStorage.getItem('joolry_fms_theme') || 'light'; } catch (e) {} applyTheme(t); }
  function applyNavAccess() { const show = { dashboard: true, mywork: hasAnyStage() && !isViewer(), kanban: true, due: true, late: true, fms: true, refund: true }; $$('.nav-btn').forEach(btn => { const v = btn.dataset.view; if (v) btn.style.display = (show[v] === false) ? 'none' : ''; }); }

  async function doLogin() {
    const u = $('#login-user').value.trim(), p = $('#login-pass').value;
    const err = $('#login-error'); err.textContent = '';
    if (!u || !p) { err.textContent = 'Enter email & password'; return; }
    const btn = $('#login-btn'); btn.disabled = true; btn.textContent = 'Signing in…';
    const res = await rpc('login', [u, p]);
    btn.disabled = false; btn.textContent = 'Sign In';
    if (!res || !res.success) { err.textContent = (res && res.error) || 'Login failed'; return; }
    setSession(res.token, res.user); state.user = res.user; state.allowedStages = res.user.allowedStages || [];
    showApp(); await refresh();
  }

  function doLogout() { stopAutoRefresh(); clearSession(); state = { user: null, orders: [], stages: [], allowedStages: [], view: 'dashboard', selected: null, loading: false }; showLogin(); }

  async function refresh(silent) {
    if (!silent) setLoading(true);
    try {
      const [ordRes, bootRes] = await Promise.all([rpc('getOrders', ['all'], 60000), rpc('getBootData', [], 45000)]);
      if (ordRes && ordRes.success) {
        const fresh = ordRes.orders || [];
        // Preserve optimistic stages that haven't been confirmed yet
        fresh.forEach(o => { if (_pendingStages[o.orderId]) o.currentStage = _pendingStages[o.orderId]; });
        state.orders = fresh;
      }
      else toast((ordRes && ordRes.error) || 'Load failed', 'error');
      if (bootRes && bootRes.success) { state.stages = bootRes.stages || []; state.users = bootRes.users || state.users || []; if (bootRes.user) { state.user = Object.assign({}, state.user, bootRes.user); state.allowedStages = bootRes.user.allowedStages || state.allowedStages || []; } }
      if (!state.stages || !state.stages.length) { const st = await rpc('getStages', []); if (st && st.success && st.stages && st.stages.length) state.stages = st.stages; }
      applyNavAccess(); renderAll();
      hideLoadingOverlay();
    } finally { if (!silent) setLoading(false); }
  }

  function renderAll() { renderCurrentView(); }
  function renderCurrentView() { const v = state.view || 'dashboard'; if (v === 'dashboard') renderDashboard(); else if (v === 'mywork') renderMyWork(); else if (v === 'kanban') renderKanban(); else if (v === 'refund') renderRefund(); else if (v === 'due') renderDue(); else if (v === 'late') renderLate(); else if (v === 'fms') renderFmsSheet(); }

  function setView(v) {
    if (v === 'mywork' && (isViewer() || !hasAnyStage())) { toast('No tasks for you', 'error'); return; }
    state.view = v;
    $$('.nav-btn').forEach(b => b.classList.toggle('active', b.dataset.view === v));
    ['dashboard', 'mywork', 'kanban', 'due', 'late', 'refund', 'fms'].forEach(id => { const el = $('#view-' + id); if (el) el.style.display = id === v ? 'block' : 'none'; });
    const title = $('#topbar-title'); if (title) title.textContent = VIEW_TITLES[v] || v;
    const sb = $('#sidebar'); if (sb) sb.classList.remove('open'); const bd = $('#sidebar-backdrop'); if (bd) bd.classList.remove('open');
    renderCurrentView();
  }

  function clearDashFilters() {
    ['dash-search','dash-stage','dash-city','dash-priority','dash-delay','dash-from','dash-to'].forEach(id => { const el = $('#'+id); if (el) el.value = ''; });
    renderDashboard();
  }
  function renderDashboard() {
    const search = ($('#dash-search') && $('#dash-search').value) || '';
    const stage = ($('#dash-stage') && $('#dash-stage').value) || '';
    const city = ($('#dash-city') && $('#dash-city').value) || '';
    const priority = ($('#dash-priority') && $('#dash-priority').value) || '';
    const delay = ($('#dash-delay') && $('#dash-delay').value) || '';
    const from = ($('#dash-from') && $('#dash-from').value) || '';
    const to = ($('#dash-to') && $('#dash-to').value) || '';
    const base = filteredOrders({search, stage, city, priority, delay});
    const open = base.filter(isOpen), late = open.filter(o => delayVal(o) > 0), mine = open.filter(orderNeedsMyAction), refunded = filteredOrders({filter:'refunded', search, stage, city});
    // populate selects
    const stages = getStages();
    const stageSel = $('#dash-stage'); if (stageSel && stageSel.options.length <= 1) stages.forEach(s => { const o = document.createElement('option'); o.value = s.stageCode; o.textContent = s.stageName || s.stageCode; stageSel.appendChild(o); });
    const cities = [...new Set((state.orders||[]).map(o=>o.city).filter(Boolean))].sort();
    const citySel = $('#dash-city'); if (citySel && citySel.options.length <= 1) cities.forEach(c => { const o = document.createElement('option'); o.value = c; o.textContent = c; citySel.appendChild(o); });
    const greeting = $('#greeting'); if (greeting) { const hour = new Date().getHours(); const hello = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening'; const name = (state.user && (state.user.name || state.user.username)) || ''; greeting.textContent = hello + (name ? ', ' + name.split(' ')[0] : '') + ' 👋'; }
    const stats = $('#stats-row'); if (stats) stats.innerHTML = `<div class="stat-card"><div class="stat-n">${open.length}</div><div class="stat-l">Open</div></div><div class="stat-card late"><div class="stat-n">${late.length}</div><div class="stat-l">Late</div></div><div class="stat-card"><div class="stat-n">${mine.length}</div><div class="stat-l">My Work</div></div><div class="stat-card"><div class="stat-n">${refunded.length}</div><div class="stat-l">Refunds</div></div>`;
    const stageCounts = {}; stages.forEach(s => stageCounts[s.stageCode] = 0); open.forEach(o => { const s = String(o.currentStage || 'STOCK_CHECK').toUpperCase(); stageCounts[s] = (stageCounts[s] || 0) + 1; });
    const chartStages = $('#chart-stages'); if (chartStages) { const rows = stages.map(s => ({ l: (s.stageName || s.stageCode).slice(0, 14), v: stageCounts[s.stageCode] || 0, c: (stageCounts[s.stageCode] || 0) > 10 ? 'hot' : '' })).filter(r => r.v > 0); chartStages.innerHTML = rows.length ? barHtml(rows) : '<div class="empty-hint">No stage data</div>'; }
    const chartDelay = $('#chart-delay'); if (chartDelay) { const buckets = { 'On time': 0, '1-9 hrs': 0, '10-45 hrs': 0, '45+ hrs': 0 }; open.forEach(o => { const d = delayVal(o); if (d <= 0) buckets['On time']++; else if (d < 10) buckets['1-9 hrs']++; else if (d < 45) buckets['10-45 hrs']++; else buckets['45+ hrs']++; }); chartDelay.innerHTML = barHtml(Object.keys(buckets).map(k => ({ l: k, v: buckets[k], c: k === 'On time' ? 'ok' : 'hot' }))); }
    const chartMine = $('#chart-mine'); if (chartMine) { const mineByStage = {}; mine.forEach(o => { const s = String(o.currentStage || 'OTHER').toUpperCase(); mineByStage[s] = (mineByStage[s] || 0) + 1; }); const rows = Object.keys(mineByStage).map(s => ({ l: stageLabel(s).slice(0, 12), v: mineByStage[s] })); chartMine.innerHTML = rows.length ? barHtml(rows) : '<div class="empty-hint">No pending work</div>'; }
    const chartValue = $('#chart-value'); if (chartValue) { const valBy = {}; open.forEach(o => { const s = String(o.currentStage || 'OTHER').toUpperCase(); valBy[s] = (valBy[s] || 0) + (parseFloat(o.orderValue) || 0); }); const rows = Object.keys(valBy).map(s => ({ l: stageLabel(s).slice(0, 12), v: Math.round(valBy[s] / 1000) })).sort((a, b) => b.v - a.v).slice(0, 6); chartValue.innerHTML = rows.length ? barHtml(rows) : '<div class="empty-hint">No data</div>'; }
    const att = $('#attention-list'); if (att) { const urgent = open.filter(o => delayVal(o) > 0).sort((a, b) => delayVal(b) - delayVal(a)).slice(0, 8); att.innerHTML = urgent.length ? urgent.map(o => `<div class="mini-row" onclick="App.openDetail('${esc(o.orderId)}')"><span class="mini-id">${esc(o.orderId)}</span><span class="mini-name">${esc(o.clientName || '')}</span><span class="mini-stage">${esc(stageLabel(o.currentStage || 'STOCK_CHECK'))}</span><span class="mini-delay late">+${delayVal(o).toFixed(0)}h</span></div>`).join('') : '<div class="empty-hint">Nothing urgent</div>'; }
    const recent = $('#recent-list'); if (recent) { const rec = open.slice().sort((a, b) => String(b.entryTime).localeCompare(String(a.entryTime))).slice(0, 8); recent.innerHTML = rec.map(o => `<div class="mini-row" onclick="App.openDetail('${esc(o.orderId)}')"><span class="mini-id">${esc(o.orderId)}</span><span class="mini-name">${esc(o.clientName || '')}</span><span class="mini-stage">${esc(stageLabel(o.currentStage || 'STOCK_CHECK'))}</span><span class="mini-val">${money(o.orderValue)}</span></div>`).join(''); }
  }

  function barHtml(rows) { if (!rows || !rows.length) return '<div class="empty-hint">No data</div>'; const max = Math.max(1, ...rows.map(r => r.v)); return rows.map(r => `<div class="bar-row"><span>${esc(r.l)}</span><div class="bar-track"><div class="bar-fill ${r.c || ''}" style="width:${Math.max(2, (r.v / max) * 100)}%"></div></div><span>${r.v}</span></div>`).join(''); }

  function workCard(o, showJourney) {
    const late = delayVal(o) > 0, stage = o.currentStage || 'STOCK_CHECK';
    let journey = ''; if (showJourney) { const stages = getStages().slice(0, 5); journey = '<div class="wc-journey">' + stages.map(s => { const code = String(s.stageCode).toUpperCase(); return '<span class="j-dot' + (code === String(stage).toUpperCase() ? ' current' : '') + '" title="' + esc(s.stageName) + '"></span>'; }).join('') + '</div>'; }
    return `<div class="work-card ${late ? 'late' : ''}" onclick="App.openDetail('${esc(o.orderId)}')"><div class="wc-top"><span class="wc-id">${esc(o.orderId)}</span><span class="wc-stage">${esc(stageLabel(stage))}</span></div><div class="wc-name">${esc(o.clientName || '—')}</div><div class="wc-meta"><span>${money(o.orderValue)}</span><span>${esc(o.city || '')}</span>${late ? `<span class="late-badge">+${delayVal(o).toFixed(0)}h late</span>` : ''}${o.courier ? `<span class="wc-courier">${esc(o.courier)}</span>` : ''}${o.nextActionDue ? `<span>${isOverdue(o) ? 'Overdue: ' : 'Due: '}${shortDate(o.nextActionDue)}</span>` : ''}</div>${journey}</div>`;
  }

  function renderMyWork() {
    const search = ($('#mywork-search') && $('#mywork-search').value) || '';
    const stage = ($('#mywork-stage') && $('#mywork-stage').value) || '';
    const city = ($('#mywork-city') && $('#mywork-city').value) || '';
    const delay = ($('#mywork-delay') && $('#mywork-delay').value) || '';
    fillSelect('#mywork-stage', unique((state.orders||[]).map(o => String(o.currentStage||'').toUpperCase())), 'All stages');
    fillSelect('#mywork-city', unique((state.orders||[]).map(o => o.city)), 'All cities');
    const list = filteredOrders({filter:'mine', search, stage, city, delay});
    const el = $('#mywork-list'); if (!el) return;
    el.innerHTML = list.length ? list.map(o => workCard(o, true)).join('') : '<div class="empty-hint">No pending work for you right now.</div>';
  }

  function isDateLike(s) { return /^\d{1,2}[\/\-]\d{1,2}[\/\-]\d{2,4}/.test(String(s||'')) || /^\d{4}-\d{2}-\d{2}/.test(String(s||'')); }
  function clearKanbanFilters() {
    ['kanban-search','kanban-city','kanban-courier','kanban-priority','kanban-from','kanban-to'].forEach(id => { const el = $('#'+id); if (el) el.value = ''; });
    const f = $('#kanban-filter'); if (f) f.value = 'open';
    renderKanban();
  }
  function renderKanban() {
    const filter = ($('#kanban-filter') && $('#kanban-filter').value) || 'open';
    const q = ($('#kanban-search') && $('#kanban-search').value) || ($('#global-search') && $('#global-search').value) || '';
    const city = ($('#kanban-city') && $('#kanban-city').value) || '';
    const courier = ($('#kanban-courier') && $('#kanban-courier').value) || '';
    const priority = ($('#kanban-priority') && $('#kanban-priority').value) || '';
    const from = ($('#kanban-from') && $('#kanban-from').value) || '';
    const to = ($('#kanban-to') && $('#kanban-to').value) || '';
    let list = filteredOrders({filter: filter === 'mine' ? 'mine' : filter, search: q, city, courier, priority});
    if (from || to) {
      list = list.filter(o => {
        const raw = o.orderDate || o.entryTime || o.expectedDispatchDate || o.stageStartAt || '';
        const d = String(raw).slice(0, 10);
        if (!d) return false;
        if (from && d < from) return false;
        if (to && d > to) return false;
        return true;
      });
    }
    const board = $('#kanban-board'); if (!board) return;
    // Include virtual COMPLETED column
    const stages = getStages().filter(s => KANBAN_STAGES.indexOf(s.stageCode) !== -1 && s.stageCode !== 'COMPLETED');
    stages.push({ stageCode: 'COMPLETED', stageName: 'Completed', sortOrder: 99 });
    board.innerHTML = stages.map(stage => {
      let colOrders;
      if (stage.stageCode === 'COMPLETED') {
        colOrders = list.filter(o => ['DISPATCHED','REFUNDED','CANCELLED'].indexOf(String(o.currentStage||'').toUpperCase()) !== -1 || String(o.overallStatus||'').toLowerCase() === 'completed');
      } else {
        colOrders = list.filter(o => String(o.currentStage || 'STOCK_CHECK').toUpperCase() === stage.stageCode);
      }
      const decisions = (stage.stageCode !== 'COMPLETED' && canDoStage(stage.stageCode)) ? (DECISION_FLOW[stage.stageCode] || []) : [];
      return `<div class="kanban-col"><div class="kanban-col-head">${esc(stage.stageName || stage.stageCode)} <span class="count">${colOrders.length}</span></div><div class="kanban-cards">${colOrders.length ? colOrders.slice(0, 30).map(o => {
        const delay = delayVal(o);
        const due = o.nextActionDue ? shortDate(o.nextActionDue) : '—';
        const plan = o.expectedDispatchDate ? shortDate(o.expectedDispatchDate) : (o.stageStartAt ? shortDate(o.stageStartAt) : '—');
        const btns = decisions.map(d => `<button class="kc-move ${d.class}" onclick="event.stopPropagation();App.doStage('${esc(o.orderId)}','${d.to}','${d.decision}')">${esc(d.label)}</button>`).join('');
        const lateHtml = delay > 0 ? `<div class="kc-late">+${delay.toFixed(0)}h late</div>` : `<div class="kc-ontime">On time</div>`;
        return `<div class="kanban-card ${delay > 0 ? 'late' : ''}" data-oid="${esc(o.orderId)}"><div onclick="App.openDetail('${esc(o.orderId)}')">
          <div class="kc-id">${esc(o.shopifyNo || o.orderId)} <span class="kc-stage-pill">${esc(stageLabel(o.currentStage))}</span></div>
          <div class="kc-name">${esc(o.clientName || '—')}</div>
          <div class="kc-meta">${money(o.orderValue)} · ${esc(o.city || '')}${o.phone ? ' · ' + esc(String(o.phone).slice(-4)) : ''}</div>
          <div class="kc-times">Plan: ${esc(plan)} · Due: ${esc(due)}</div>
          ${lateHtml}
          ${o.priority ? `<div class="kc-pri">${esc(o.priority)}</div>` : ''}
        </div>${btns}</div>`;
      }).join('') : '<div class="empty-hint small">Empty</div>'}</div></div>`;
    }).join('');
    // Populate selects safely (exclude date-like values from courier)
    const cities = [...new Set((state.orders || []).map(o => o.city).filter(Boolean))].sort();
    const couriers = [...new Set((state.orders || []).map(o => o.courier).filter(c => c && !isDateLike(c)))].sort();
    const citySel = $('#kanban-city'); if (citySel && citySel.options.length <= 1) cities.forEach(c => { const opt = document.createElement('option'); opt.value = c; opt.textContent = c; citySel.appendChild(opt); });
    const courierSel = $('#kanban-courier'); if (courierSel && courierSel.options.length <= 1) couriers.forEach(c => { const opt = document.createElement('option'); opt.value = c; opt.textContent = c; courierSel.appendChild(opt); });
  }

  function renderDue() {
    const search = ($('#due-search') && $('#due-search').value) || '';
    const stage = ($('#due-stage') && $('#due-stage').value) || '';
    const city = ($('#due-city') && $('#due-city').value) || '';
    fillSelect('#due-stage', unique((state.orders||[]).map(o => String(o.currentStage||'').toUpperCase())), 'All stages');
    fillSelect('#due-city', unique((state.orders||[]).map(o => o.city)), 'All cities');
    const list = filteredOrders({filter:'due', search, stage, city});
    const el = $('#due-list'); if (el) el.innerHTML = list.length ? list.map(o => workCard(o, true)).join('') : '<div class="empty-hint">No overdue orders</div>';
  }
  function renderLate() {
    const search = ($('#late-search') && $('#late-search').value) || '';
    const stage = ($('#late-stage') && $('#late-stage').value) || '';
    const city = ($('#late-city') && $('#late-city').value) || '';
    const delay = ($('#late-delay') && $('#late-delay').value) || 'late';
    fillSelect('#late-stage', unique((state.orders||[]).map(o => String(o.currentStage||'').toUpperCase())), 'All stages');
    fillSelect('#late-city', unique((state.orders||[]).map(o => o.city)), 'All cities');
    const list = filteredOrders({filter:'late', search, stage, city, delay: delay === 'late' ? '' : delay});
    const el = $('#late-list'); if (el) el.innerHTML = list.length ? list.map(o => workCard(o, true)).join('') : '<div class="empty-hint">No late orders</div>';
  }
  function renderRefund() {
    const search = ($('#refund-search') && $('#refund-search').value) || '';
    const stage = ($('#refund-stage') && $('#refund-stage').value) || '';
    const city = ($('#refund-city') && $('#refund-city').value) || '';
    fillSelect('#refund-city', unique((state.orders||[]).map(o => o.city)), 'All cities');
    const list = filteredOrders({filter:'refunded', search, stage, city});
    const el = $('#refund-list'); if (!el) return;
    el.innerHTML = list.length ? list.map(o => `<div class="work-card" onclick="App.openDetail('${esc(o.orderId)}')"><div class="wc-top"><span class="wc-id">${esc(o.orderId)}</span><span class="wc-stage">${esc(stageLabel(o.currentStage || 'REFUND_PROCESS'))}</span></div><div class="wc-name">${esc(o.clientName || '—')}</div><div class="wc-meta"><span>${money(o.orderValue)}</span><span>${esc(o.city || '')}</span><span>${esc(o.refundStatus || o.overallStatus || '')}</span></div></div>`).join('') : '<div class="empty-hint">No refund orders</div>';
  }

  function renderFmsSheet() {
    const filter = ($('#fms-filter') && $('#fms-filter').value) || 'open', q = ($('#fms-search') && $('#fms-search').value) || '', stage = ($('#fms-stage') && $('#fms-stage').value) || '', city = ($('#fms-city') && $('#fms-city').value) || '', courier = ($('#fms-courier') && $('#fms-courier').value) || '', payment = ($('#fms-payment') && $('#fms-payment').value) || '';
    let list = filteredOrders({filter, search: q, stage});
    if (city) list = list.filter(o => String(o.city || '').toLowerCase() === city.toLowerCase());
    if (courier) list = list.filter(o => String(o.courier || '').toLowerCase().indexOf(courier.toLowerCase()) !== -1);
    if (payment) list = list.filter(o => String(o.paymentMode || '').toLowerCase() === payment.toLowerCase());
    const body = $('#fms-body'); if (!body) return;
    body.innerHTML = list.length ? list.map(o => renderFmsRow(o)).join('') : '<tr><td colspan="11" class="empty-hint">No orders match</td></tr>';
    const summary = $('#fms-summary'); if (summary) summary.textContent = list.length + ' orders';
    const cities = [...new Set((state.orders || []).map(o => o.city).filter(Boolean))].sort(), couriers = [...new Set((state.orders || []).map(o => o.courier).filter(Boolean))].sort();
    const citySel = $('#fms-city'); if (citySel && citySel.options.length <= 1) cities.forEach(c => { const opt = document.createElement('option'); opt.value = c; opt.textContent = c; citySel.appendChild(opt); });
    const courierSel = $('#fms-courier'); if (courierSel && courierSel.options.length <= 1) couriers.forEach(c => { const opt = document.createElement('option'); opt.value = c; opt.textContent = c; courierSel.appendChild(opt); });
  }

  function renderFmsRow(o) { const overdue = isOverdue(o), delay = delayVal(o); return `<tr onclick="App.openDetail('${esc(o.orderId)}')" class="${overdue || delay > 0 ? 'row-late' : ''}"><td class="sticky-col">${esc(o.shopifyNo || o.orderId)}</td><td>${esc(o.clientName || '—')}</td><td>${o.orderValue ? '₹' + Number(o.orderValue).toLocaleString('en-IN') : '—'}</td><td>${esc(o.city || '—')}</td><td><span class="stage-pill">${esc(stageLabel(o.currentStage || 'STOCK_CHECK'))}</span></td><td>${esc(o.stockStatus || '—')}</td><td>${esc(o.vendorStatus || '—')}</td><td>${esc(o.clientDecision || '—')}</td><td>${esc(o.overallStatus || '—')}</td><td class="${delay > 0 ? 'late' : ''}">${delay > 0 ? '+' + delay.toFixed(0) + 'h' : '—'}</td><td class="${overdue ? 'late' : ''}">${o.nextActionDue ? shortDate(o.nextActionDue) : '—'}</td></tr>`; }

  async function openDetail(orderId) {
    state.selected = orderId;
    const overlay = $('#detail-overlay'), panel = $('#detail-panel'); if (overlay) overlay.style.display = 'block'; if (panel) panel.classList.add('open');
    const title = $('#d-title'); if (title) title.textContent = orderId;
    const res = await rpc('getOrderDetail', [orderId]);
    if (!res || !res.success) { toast((res && res.error) || 'Failed to load', 'error'); return; }
    const o = res.order || {};
    const info = $('#d-info'); if (info) { const overdue = isOverdue(o); info.innerHTML = `<div class="info-item"><label>Client</label><div>${esc(o.clientName || '—')}</div></div><div class="info-item"><label>Phone</label><div>${esc(o.phone || '—')}</div></div><div class="info-item"><label>City</label><div>${esc(o.city || '—')}</div></div><div class="info-item"><label>Value</label><div>${o.orderValue ? '₹' + Number(o.orderValue).toLocaleString('en-IN') : '—'}</div></div><div class="info-item"><label>Stage</label><div>${esc(stageLabel(o.currentStage || 'STOCK_CHECK'))}</div></div><div class="info-item"><label>Status</label><div>${esc(o.overallStatus || '—')}</div></div><div class="info-item"><label>Plan / Expected</label><div>${o.expectedDispatchDate ? shortDate(o.expectedDispatchDate) : (o.stageStartAt ? shortDate(o.stageStartAt) : '—')}</div></div><div class="info-item"><label>Next Due</label><div${overdue ? ' class="late"' : ''}>${o.nextActionDue ? shortDate(o.nextActionDue) : '—'}</div></div><div class="info-item"><label>Late by</label><div${delayVal(o) > 0 ? ' class="late"' : ''}>${fmtDelay(delayVal(o))}</div></div><div class="info-item wide"><label>Address</label><div>${esc(o.address || '—')}</div></div>`; }
    const priSec = $('#d-priority-section'); if (priSec) { priSec.style.display = (isAdmin() || !isViewer()) ? 'block' : 'none'; const pri = $('#d-priority'); if (pri) pri.value = o.priority || ''; const exp = $('#d-expected'); if (exp) exp.value = (o.expectedDispatchDate || '').slice(0, 10); const intn = $('#d-internal'); if (intn) intn.value = o.internalNotes || ''; }
    const adminEdit = $('#d-admin-edit'); if (adminEdit) { adminEdit.style.display = isAdmin() ? 'block' : 'none'; if (isAdmin()) { if ($('#e-client')) $('#e-client').value = o.clientName || ''; if ($('#e-phone')) $('#e-phone').value = o.phone || ''; if ($('#e-city')) $('#e-city').value = o.city || ''; if ($('#e-value')) $('#e-value').value = o.orderValue || ''; if ($('#e-notes')) $('#e-notes').value = o.notes || ''; if ($('#e-status')) $('#e-status').value = o.overallStatus || ''; } }
    const itemsBox = $('#d-items'); if (itemsBox) {
      const items = o.items || [];
      if (!items.length) itemsBox.innerHTML = '<div class="empty-hint small">No items</div>';
      else {
        const total = items.reduce((s, it) => { let v = Number(String(it.value || it.itemValue || it.Item_Value_INR || 0).replace(/[^0-9.]/g,'')) || 0; if (!v && it.variant && /^[0-9,]+$/.test(String(it.variant).replace(/\s/g,''))) v = Number(String(it.variant).replace(/[^0-9]/g,'')); return s + v; }, 0);
        itemsBox.innerHTML = `<table class="items-table"><thead><tr><th>Product</th><th>SKU</th><th>Variant</th><th>Qty</th><th>Value</th></tr></thead><tbody>${items.map(it => {
          let val = Number(String(it.value || it.itemValue || it.Item_Value_INR || 0).replace(/[^0-9.]/g, '')) || 0;
          let variant = String(it.variant || '');
          let sku = String(it.sku || '');
          if (!val && /^[0-9,]+$/.test(variant.replace(/\s/g,''))) { val = Number(variant.replace(/[^0-9]/g,'')); variant = ''; }
          if (!val && /^[0-9,]+$/.test(sku.replace(/\s/g,'')) && Number(sku.replace(/[^0-9]/g,'')) > 100) { val = Number(sku.replace(/[^0-9]/g,'')); sku = ''; }
          return `<tr><td class="item-name">${esc(it.productName || '—')}</td><td>${esc(sku || '—')}</td><td>${esc(variant || '—')}</td><td class="qty">${it.qty || 1}</td><td class="val">${val ? money(val) : '—'}</td></tr>`;
        }).join('')}</tbody><tfoot><tr><td colspan="4">Total</td><td>${money(total)}</td></tr></tfoot></table>`;
      }
    }
    // Actions removed — buttons live in Order Journey only
    renderOrderJourney(o);
    const timeline = $('#d-timeline'); if (timeline) {
      const events = o.events || [];
      const nameOf = (email) => {
        const e = String(email || '').toLowerCase().trim();
        if (!e) return '—';
        // Prefer current logged-in user name if it matches
        if (state.user && String(state.user.username||'').toLowerCase() === e && state.user.name) return state.user.name;
        const users = state.users || [];
        let u = users.find(x => String(x.username||'').toLowerCase() === e);
        if (!u) u = users.find(x => String(x.name||'').toLowerCase() === e);
        if (!u && e.includes('@')) u = users.find(x => String(x.username||'').toLowerCase().startsWith(e.split('@')[0]));
        if (u && u.name) return u.name;
        // Clean fallback
        if (e.includes('@')) return e.split('@')[0].replace(/[._]/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
        return e;
      };
      timeline.innerHTML = events.length ? events.map(ev => {
        const ts = ev.eventTimestamp ? String(ev.eventTimestamp).replace('T',' ') : '—';
        const who = nameOf(ev.doneBy);
        return `<div class="tl-item"><div class="tl-time">${esc(ts)}</div><div class="tl-body"><strong>${esc(stageLabel(ev.fromStage) || '—')} → ${esc(stageLabel(ev.toStage) || '—')}</strong>${ev.decisionOrOutcome ? `<span class="tl-decision">${esc(ev.decisionOrOutcome)}</span>` : ''}<div class="tl-meta"><span class="tl-who">${esc(who)}</span>${ev.notes ? ' · ' + esc(ev.notes) : ''}</div></div></div>`;
      }).join('') : '<div class="empty-hint small">No history</div>';
    }
    if ($('#d-courier')) $('#d-courier').value = o.courier || ''; if ($('#d-awb')) $('#d-awb').value = o.awb || ''; if ($('#d-auto')) $('#d-auto').value = o.courierAutoUpdate || 'No';
  }

  function closeDetail() { const overlay = $('#detail-overlay'), panel = $('#detail-panel'); if (overlay) overlay.style.display = 'none'; if (panel) panel.classList.remove('open'); state.selected = null; }

  function renderActions(order) {
    const stage = String(order.currentStage || 'STOCK_CHECK').toUpperCase();
    const decisions = canDoStage(stage) ? (DECISION_FLOW[stage] || []) : [];
    let html = '';
    if (decisions.length && !isTerminal(stage)) {
      html += '<div class="action-buttons">';
      decisions.forEach(d => { html += `<button class="btn ${d.class}" onclick="App.doStage(null,'${d.to}','${d.decision}')">${esc(d.label)}</button>`; });
      html += '</div>';
    }
    // notes removed
    return html;
  }

  function renderOrderJourney(o) {
    const container = $('#order-journey'); if (!container) return;
    const stages = getStages().slice().sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0));
    const events = (o.events || []).slice().sort((a, b) => new Date(a.eventTimestamp || 0) - new Date(b.eventTimestamp || 0));
    const completedStages = new Set(); events.forEach(e => { if (e.toStage) completedStages.add(String(e.toStage).toUpperCase()); });
    const current = String(o.currentStage || 'STOCK_CHECK').toUpperCase(), nextDue = o.nextActionDue ? shortDate(o.nextActionDue) : '—';
    const decisions = DECISION_FLOW[current] || [];
    let html = '<div class="journey-list">';
    stages.forEach((st, idx) => {
      const code = String(st.stageCode || '').toUpperCase(), isCurrent = code === current;
      const currentIdx = stages.findIndex(s => String(s.stageCode||'').toUpperCase() === current);
      const isDone = idx < currentIdx || (completedStages.has(code) && !isCurrent);
      let statusClass = 'future', statusText = 'Not started';
      if (isDone) { statusClass = 'done'; statusText = 'Done'; }
      if (isCurrent) { statusClass = 'current'; statusText = 'In progress'; }
      const stageEvents = events.filter(e => String(e.toStage || '').toUpperCase() === code), lastEvent = stageEvents[stageEvents.length - 1];
      const stageDecisions = (isCurrent && canDoStage(code)) ? (DECISION_FLOW[code] || []) : [];
      const btnsHtml = stageDecisions.length ? '<div class="j-actions">' + stageDecisions.map(d => `<button class="btn ${d.class || ''}" style="font-size:12px;padding:7px 12px;margin:3px" onclick="App.doStage(null,'${d.to}','${d.decision}')">${esc(d.label)}</button>`).join('') + '</div>' : '';
      const who = lastEvent ? (function(){
        const e = String(lastEvent.doneBy||'').toLowerCase().trim();
        if (state.user && String(state.user.username||'').toLowerCase()===e && state.user.name) return state.user.name;
        const users = state.users || [];
        let u = users.find(x => String(x.username||'').toLowerCase()===e);
        if (!u && e.includes('@')) u = users.find(x => String(x.username||'').toLowerCase().startsWith(e.split('@')[0]));
        if (u && u.name) return u.name;
        if (e.includes('@')) return e.split('@')[0].replace(/[._]/g,' ').replace(/\b\w/g,c=>c.toUpperCase());
        return e || '—';
      })() : '';
      html += `<div class="journey-item ${statusClass}"><div class="j-num">${idx + 1}</div><div class="j-body"><div class="j-title"><strong>${esc(st.stageName || code)}</strong><span class="j-badge ${statusClass}">${statusText}</span></div><div class="j-meta">${esc(st.defaultOwner || '—')} · TAT: ${st.tatOfficeHours || st.tatOfficeDays || '—'}h${isCurrent ? ` · Due: ${nextDue}` : ''}</div>${lastEvent ? `<div class="j-actual">${esc(String(lastEvent.eventTimestamp||'').replace('T',' '))} · ${esc(who)}</div>` : ''}${lastEvent && lastEvent.notes ? `<div class="j-note">${esc(lastEvent.notes)}</div>` : ''}${btnsHtml}</div></div>`;
    });
    html += '</div>'; container.innerHTML = html;
  }


  // ── Silent serial save queue ────────────────────────────────────────────
  const _saveQueue = [];
  const _pendingStages = {}; // orderId -> target stage (preserve on refresh)
  let _saving = false;
  function processQueue() {
    if (_saving || !_saveQueue.length) return;
    _saving = true;
    const m = _saveQueue.shift();
    rpc('recordStageEvent', [m.orderId, m.toStage, m.decision || '', m.notes || '', ''], 90000)
      .then(res => { if (res && res.success) delete _pendingStages[m.orderId]; else setTimeout(() => rpc('recordStageEvent', [m.orderId, m.toStage, m.decision || '', m.notes || '', ''], 60000).then(r => { if (r && r.success) delete _pendingStages[m.orderId]; }).catch(()=>{}), 4000); })
      .catch(() => { setTimeout(() => rpc('recordStageEvent', [m.orderId, m.toStage, m.decision || '', m.notes || '', ''], 60000).catch(()=>{}), 4000); })
      .finally(() => { _saving = false; setTimeout(processQueue, 500); });
  }
  function queueMove(orderId, toStage, decision, notes) {
    _pendingStages[orderId] = toStage;
    _saveQueue.push({ orderId, toStage, decision, notes });
    processQueue();
  }

  function promptInput(title, placeholder, msg, options, type) {
    return new Promise(resolve => {
      const overlay = $('#input-overlay'), titleEl = $('#input-title'), msgEl = $('#input-msg'),
            field = $('#input-field'), okBtn = $('#input-ok'), cancelBtn = $('#input-cancel');
      if (!overlay) { resolve(window.prompt(title) || null); return; }
      if (titleEl) titleEl.textContent = title || 'Input';
      if (msgEl) msgEl.textContent = msg || '';
      // If options given, use a select; else text input
      let inputEl = field;
      if (options && options.length) {
        if (field) field.style.display = 'none';
        let sel = $('#input-select');
        if (!sel) {
          sel = document.createElement('select');
          sel.id = 'input-select';
          sel.className = 'input-field';
          field.parentNode.insertBefore(sel, field);
        }
        sel.style.display = '';
        sel.innerHTML = '<option value="">— Select —</option>' + options.map(o => `<option value="${esc(o)}">${esc(o)}</option>`).join('');
        inputEl = sel;
      } else {
        if (field) {
          field.style.display = '';
          field.value = '';
          field.placeholder = placeholder || '';
          field.type = (type === 'date') ? 'date' : 'text';
        }
        const sel = $('#input-select'); if (sel) sel.style.display = 'none';
        inputEl = field;
      }
      overlay.style.display = 'flex';
      setTimeout(() => inputEl && inputEl.focus(), 50);
      const cleanup = () => { overlay.style.display = 'none'; okBtn.onclick = null; cancelBtn.onclick = null; if (inputEl) inputEl.onkeydown = null; };
      okBtn.onclick = () => { const v = (inputEl && inputEl.value || '').trim(); cleanup(); resolve(v); };
      cancelBtn.onclick = () => { cleanup(); resolve(null); };
      if (inputEl) inputEl.onkeydown = (e) => { if (e.key === 'Enter') okBtn.onclick(); if (e.key === 'Escape') cancelBtn.onclick(); };
    });
  }
  async function doStage(orderId, toStage, decision) {
    orderId = orderId || state.selected;
    if (!orderId) { toast('No order selected', 'error'); return; }
    // Allow rapid clicks — writes are queued per order
    const order = (state.orders || []).find(o => o.orderId === orderId);
    const fromStage = order ? String(order.currentStage || 'STOCK_CHECK').toUpperCase() : '';
    if (!canDoStage(fromStage)) { toast('You cannot move orders from ' + stageLabel(fromStage), 'error'); return; }
    let notes = $('#d-notes') ? $('#d-notes').value : '';
    let extra = '';

    // Collect relevant inputs based on decision / target stage
    if (toStage === 'DISPATCH') {
      // Step 8: only courier
      const courier = await promptInput('Courier name', '', 'Select courier for dispatch', ['Shree Maruti', 'Blue Dart Express', 'Delhivery', 'DTDC', 'India Post', 'Other']);
      if (courier === null) return;
      extra = 'Courier: ' + courier;
      notes = [notes, extra].filter(Boolean).join(' · ');
    } else if (toStage === 'TRACKING_UPDATE') {
      // Step 9: only AWB / tracking
      const awb = await promptInput('AWB / Tracking number', 'Enter tracking ID', 'Tracking number for the shipment');
      if (awb === null) return;
      if (awb) { extra = 'AWB: ' + awb; notes = [notes, extra].filter(Boolean).join(' · '); }
    } else if (decision === 'Within_1_Week' || decision === 'Arranged' || decision === 'Similar_Product') {
      const days = await promptInput('Expected in how many days?', 'e.g. 3');
      if (days === null) return;
      if (days) { extra = 'Expected in ' + days + ' day(s)'; notes = [notes, extra].filter(Boolean).join(' · '); }
    } else if (decision === 'Not_Received') {
      const followDate = await promptInput('Next follow-up date', '', 'When to follow up again?', null, 'date');
      if (followDate === null) return;
      const note = await promptInput('Follow-up note (optional)', 'e.g. Vendor said 2 more days');
      if (note === null) return;
      extra = [followDate && ('Next follow-up: ' + followDate), note].filter(Boolean).join(' · ');
      notes = [notes, extra].filter(Boolean).join(' · ');
    } else if (decision === 'More_Than_1_Week' || decision === 'Need_Time' || decision === 'Wait') {
      const days = await promptInput('How many days more needed?', 'e.g. 10');
      if (days === null) return;
      if (days) { extra = 'Need ' + days + ' more day(s)'; notes = [notes, extra].filter(Boolean).join(' · '); }
    } else if (decision === 'Partial') {
      const qty = await promptInput('Partial stock — how many available?', 'e.g. 2 of 5', 'Enter available quantity or note');
      if (qty === null) return;
      if (qty) notes = [notes, 'Partial: ' + qty].filter(Boolean).join(' · ');
    } else if (decision === 'Refund') {
      const reason = await promptInput('Refund reason (optional)', '');
      if (reason === null) return;
      if (reason) notes = [notes, 'Reason: ' + reason].filter(Boolean).join(' · ');
    }

    // Instant optimistic update
    const prevStage = order ? order.currentStage : null;
    if (order) {
      order.currentStage = toStage;
      order.overallStatus = toStage === 'DISPATCHED' ? 'Completed' : toStage === 'REFUNDED' ? 'Refunded' : 'Open';
      const card = document.querySelector(`[data-oid="${orderId}"]`);
      if (card) card.classList.add('moving');
    }
    toast('Moved to ' + stageLabel(toStage), 'ok');
    if (state.selected === orderId) closeDetail();
    renderCurrentView();

    // Queue for batch save (many orders → one RPC)
    queueMove(orderId, toStage, decision, notes);
    
  }

  async function savePriority() {
    const orderId = state.selected; if (!orderId) { toast('No order selected', 'error'); return; }
    const res = await rpc('updateOrder', [orderId, { priority: $('#d-priority') ? $('#d-priority').value : '', expectedDispatchDate: $('#d-expected') ? $('#d-expected').value : '', internalNotes: $('#d-internal') ? $('#d-internal').value : '' }]);
    if (res && res.success) { toast('Saved', 'ok'); await refresh(true); await openDetail(orderId); }
    else toast((res && res.error) || 'Failed', 'error');
  }

  async function saveCourier() {
    const orderId = state.selected; if (!orderId) return;
    setLoading(true);
    try {
      const res = await rpc('updateCourier', [orderId, $('#d-courier') ? $('#d-courier').value : '', $('#d-awb') ? $('#d-awb').value : '', $('#d-auto') ? $('#d-auto').value : 'No']);
      if (res && res.success) { toast('Courier saved', 'ok'); await refresh(true); await openDetail(orderId); }
      else toast((res && res.error) || 'Failed', 'error');
    } finally { setLoading(false); }
  }

  async function saveOrderEdit() {
    const orderId = state.selected; if (!isAdmin() || !orderId) { toast('Admin only or no order selected', 'error'); return; }
    setLoading(true);
    try {
      const res = await rpc('updateOrder', [orderId, { clientName: $('#e-client') ? $('#e-client').value : undefined, phone: $('#e-phone') ? $('#e-phone').value : undefined, city: $('#e-city') ? $('#e-city').value : undefined, orderValue: $('#e-value') ? $('#e-value').value : undefined, notes: $('#e-notes') ? $('#e-notes').value : undefined, overallStatus: $('#e-status') ? $('#e-status').value : undefined }]);
      if (res && res.success) { toast('Updated', 'ok'); await refresh(true); await openDetail(orderId); }
      else toast((res && res.error) || 'Failed', 'error');
    } finally { setLoading(false); }
  }

  function onCourierChange() {}
  async function clearCache() { toast('Refreshing…'); await refresh(); }
  async function hardRefresh() {
    toast('Clearing cache…');
    try {
      if ('caches' in window) {
        const names = await caches.keys();
        await Promise.all(names.map(n => caches.delete(n)));
      }
      if (navigator.serviceWorker) {
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.map(r => r.unregister()));
      }
    } catch (e) {}
    location.reload(true);
  }

  window.App = { boot, doLogin, doLogout, refresh, setView, toggleSidebar, toggleCollapse, toggleTheme, globalSearch, openDetail, closeDetail, doStage, doDecision: doStage, saveCourier, saveOrderEdit, savePriority, onCourierChange, renderKanban, renderFmsSheet, renderRefund, clearCache, hardRefresh, clearKanbanFilters, clearDashFilters, renderDashboard };
  document.addEventListener('DOMContentLoaded', function () { initTheme(); boot(); });
})();
