// JOOLRY Order FMS v3.2 — Complete Frontend
(function () {
  'use strict';
  const C = window.Core;
  const rpc = C.rpc, getToken = C.getToken, setSession = C.setSession,
        clearSession = C.clearSession, getUser = C.getUser,
        fmtDate = C.fmtDate, money = C.money, $ = C.$, $$ = C.$$;

  let state = {
    user: null, orders: [], stages: [], allowedStages: [],
    view: 'dashboard', selected: null, loading: false
  };
  let pollTimer = null;

  const VIEW_TITLES = {
    dashboard: 'Dashboard', mywork: 'Pending Works',
    kanban: 'By Stages', due: 'Due Today', late: 'Late Orders',
    fms: 'All Orders', refund: 'Refunds'
  };

  const STAGE_LABELS = {
    NEW: 'New', STOCK_CHECK: 'Stock Check', VENDOR_CONTACT: 'Vendor Contact',
    VENDOR_ARRANGE: 'Vendor Arrange', VENDOR_FOLLOWUP: 'Vendor Follow-up',
    CLIENT_DECISION: 'Client Decision', READY_PACKING: 'Ready for Packing',
    PACKING: 'Packing', DISPATCH: 'Dispatch', TRACKING_UPDATE: 'Tracking Update',
    DISPATCHED: 'Dispatched', REFUND_PROCESS: 'Refund Process', REFUNDED: 'Refunded',
    DELAYED: 'Delayed', CANCELLED: 'Cancelled'
  };

  const KANBAN_STAGES = [
    'STOCK_CHECK', 'VENDOR_CONTACT', 'VENDOR_ARRANGE', 'VENDOR_FOLLOWUP',
    'CLIENT_DECISION', 'READY_PACKING', 'PACKING', 'DISPATCH', 'TRACKING_UPDATE', 'REFUND_PROCESS'
  ];

  const DEFAULT_STAGES = KANBAN_STAGES.map((code, i) => ({
    stageCode: code, stageName: STAGE_LABELS[code] || code, sortOrder: i + 1,
    possibleNextStages: '', defaultOwner: '', tatOfficeHours: 9
  }));

  function role() { return String(state.user && state.user.role || '').toLowerCase(); }
  function isAdmin() { return role() === 'admin'; }
  function isViewer() { return role() === 'viewer'; }
  function isOps() { return role() === 'ops'; }

  function canDoStage(stageCode) {
    if (isAdmin()) return true;
    if (isViewer()) return false;
    const allowed = state.allowedStages || [];
    if (allowed.indexOf('ALL') !== -1) return true;
    return allowed.indexOf(String(stageCode || '').toUpperCase()) !== -1;
  }

  function hasAnyStage() {
    return isAdmin() || (state.allowedStages && state.allowedStages.length > 0);
  }

  function isOpen(o) {
    const s = String(o.overallStatus || '').toLowerCase();
    return s !== 'completed' && s !== 'refunded' && s !== 'cancelled';
  }

  function isTerminal(stage) {
    return ['DISPATCHED', 'REFUNDED', 'CANCELLED'].indexOf(String(stage || '').toUpperCase()) !== -1;
  }

  function stageLabel(code) {
    return STAGE_LABELS[String(code || '').toUpperCase()] || code || '—';
  }

  function getStages() {
    return (state.stages && state.stages.length) ? state.stages : DEFAULT_STAGES;
  }

  function setLoading(on) {
    state.loading = on;
    const el = $('#global-loading'), btn = $('#btn-refresh');
    if (el) el.style.display = on ? 'block' : 'none';
    if (btn) { btn.disabled = on; btn.textContent = on ? '…' : '↻'; }
  }

  function toast(msg, type) {
    const el = $('#toast'); if (!el) return;
    el.textContent = msg;
    el.className = 'toast show' + (type === 'error' ? ' error' : type === 'ok' ? ' ok' : '');
    clearTimeout(el._t);
    el._t = setTimeout(() => { el.className = 'toast'; }, 2800);
  }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&').replace(/</g, '<').replace(/>/g, '>')
      .replace(/"/g, '"');
  }

  function delayVal(o) {
    const d = parseFloat(o.delayOfficeHrs);
    return isNaN(d) ? 0 : d;
  }

  function shortDate(s) {
    if (!s) return '—';
    const t = String(s).replace('T', ' ');
    return t.length > 16 ? t.slice(5, 16) : t.slice(0, 16);
  }

  function isOverdue(o) {
    if (!o.nextActionDue) return false;
    try {
      const due = new Date(String(o.nextActionDue).replace(' ', 'T'));
      return due < new Date();
    } catch (e) { return false; }
  }

  function orderNeedsMyAction(o) {
    if (!isOpen(o) || isViewer()) return false;
    const stage = String(o.currentStage || 'STOCK_CHECK').toUpperCase();
    return canDoStage(stage) && !isTerminal(stage);
  }

  function filteredOrders(filter, searchQ, stageFilter) {
    let list = state.orders || [];
    const q = (searchQ || '').toLowerCase().trim();

    if (filter === 'open') list = list.filter(isOpen);
    else if (filter === 'mine') list = list.filter(orderNeedsMyAction);
    else if (filter === 'late') list = list.filter(o => isOpen(o) && delayVal(o) > 0);
    else if (filter === 'completed') list = list.filter(o => String(o.overallStatus || '').toLowerCase() === 'completed');
    else if (filter === 'refunded') list = list.filter(o => {
      const s = String(o.overallStatus || '').toLowerCase();
      const st = String(o.currentStage || '').toUpperCase();
      return s === 'refunded' || st === 'REFUND_PROCESS' || st === 'REFUNDED';
    });

    if (stageFilter) {
      list = list.filter(o => String(o.currentStage || '').toUpperCase() === stageFilter.toUpperCase());
    }

    if (q) {
      list = list.filter(o => {
        const hay = [o.orderId, o.shopifyNo, o.clientName, o.city, o.phone, o.currentStage, o.overallStatus, o.notes].join(' ').toLowerCase();
        return hay.indexOf(q) !== -1;
      });
    }
    return list;
  }

  /* ── Boot / Auth ─────────────────────────────────────────────────────── */

  async function boot() {
    if (!getToken()) { showLogin(); return; }
    state.user = getUser();
    showApp();
    await refresh();
  }

  function showLogin() {
    $('#login-screen').style.display = 'flex';
    $('#app-screen').style.display = 'none';
  }

  function showApp() {
    $('#login-screen').style.display = 'none';
    $('#app-screen').style.display = 'flex';
    if (state.user) {
      if (!state.user.allowedStages && state.user.allowedBoxes) {
        state.user.allowedStages = state.user.allowedBoxes;
      }
      state.allowedStages = state.user.allowedStages || [];
      const name = state.user.name || state.user.username || '—';
      const stages = isAdmin() ? 'all' : (state.allowedStages || []).join(', ') || 'none';
      if ($('#user-name')) $('#user-name').textContent = name;
      if ($('#user-role')) $('#user-role').textContent = (state.user.role || '') + ' · ' + stages;
      const av = $('#user-avatar');
      if (av) {
        const parts = String(name).trim().split(/\s+/);
        av.textContent = ((parts[0] && parts[0][0]) || 'U') + ((parts[1] && parts[1][0]) || '');
      }
    }
    applyNavAccess();
    startAutoRefresh();
    if (hasAnyStage() && !isAdmin() && !isViewer()) {
      setView('mywork');
    } else {
      setView('dashboard');
    }
  }

  function startAutoRefresh() {
    stopAutoRefresh();
    const sec = (window.APP_CONFIG && window.APP_CONFIG.POLL_INTERVAL) || 45000;
    pollTimer = setInterval(() => { if (!state.loading && getToken()) refresh(true); }, sec);
    const badge = $('#auto-badge');
    if (badge) { badge.textContent = '● Live'; badge.classList.remove('off'); }
  }

  function stopAutoRefresh() {
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
  }

  function toggleSidebar() {
    const sb = $('#sidebar'), bd = $('#sidebar-backdrop');
    if (sb) sb.classList.toggle('open');
    if (bd) bd.classList.toggle('open', sb && sb.classList.contains('open'));
  }

  function toggleCollapse() {
    const shell = $('#app-screen');
    if (!shell) return;
    shell.classList.toggle('collapsed');
    const btn = document.querySelector('.collapse-btn');
    if (btn) btn.textContent = shell.classList.contains('collapsed') ? '»' : '«';
  }

  function globalSearch() {
    const q = ($('#global-search') && $('#global-search').value || '').trim();
    if (!q) return;
    setView('fms');
    const fs = $('#fms-search');
    if (fs) { fs.value = q; renderFmsSheet(); }
  }

  function applyTheme(t) {
    document.documentElement.setAttribute('data-theme', t);
    try { localStorage.setItem('joolry_fms_theme', t); } catch (e) {}
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.content = t === 'dark' ? '#0f1218' : '#F7F4EE';
    const btn = $('#theme-btn');
    if (btn) btn.textContent = t === 'dark' ? '☀ Light' : '◐ Dark';
  }

  function toggleTheme() {
    const cur = document.documentElement.getAttribute('data-theme') || 'light';
    applyTheme(cur === 'dark' ? 'light' : 'dark');
  }

  function initTheme() {
    let t = 'light';
    try { t = localStorage.getItem('joolry_fms_theme') || 'light'; } catch (e) {}
    applyTheme(t);
  }

  function applyNavAccess() {
    const show = { dashboard: true, mywork: hasAnyStage() && !isViewer(), kanban: true, due: true, late: true, fms: true, refund: true };
    $$('.nav-btn').forEach(btn => {
      const v = btn.dataset.view;
      if (!v) return;
      btn.style.display = (show[v] === false) ? 'none' : '';
    });
  }

  async function doLogin() {
    const u = $('#login-user').value.trim(), p = $('#login-pass').value;
    const err = $('#login-error'); err.textContent = '';
    if (!u || !p) { err.textContent = 'Enter email & password'; return; }
    const btn = $('#login-btn');
    btn.disabled = true; btn.textContent = 'Signing in…';
    const res = await rpc('login', [u, p]);
    btn.disabled = false; btn.textContent = '→ Sign In';
    if (!res || !res.success) { err.textContent = (res && res.error) || 'Login failed'; return; }
    setSession(res.token, res.user);
    state.user = res.user;
    state.allowedStages = res.user.allowedStages || [];
    showApp();
    await refresh();
  }

  function doLogout() {
    stopAutoRefresh();
    clearSession();
    state = { user: null, orders: [], stages: [], allowedStages: [], view: 'dashboard', selected: null, loading: false };
    showLogin();
  }

  async function refresh(silent) {
    if (!silent) setLoading(true);
    try {
      const [ordRes, bootRes] = await Promise.all([
        rpc('getOrders', ['all'], 60000),
        rpc('getBootData', [], 45000)
      ]);
      if (ordRes && ordRes.success) state.orders = ordRes.orders || [];
      else toast((ordRes && ordRes.error) || 'Load failed', 'error');

      if (bootRes && bootRes.success) {
        state.stages = bootRes.stages || [];
        if (bootRes.user) {
          state.user = Object.assign({}, state.user, bootRes.user);
          state.allowedStages = bootRes.user.allowedStages || state.allowedStages || [];
        }
      }
      if (!state.stages || !state.stages.length) {
        const st = await rpc('getStages', []);
        if (st && st.success && st.stages && st.stages.length) state.stages = st.stages;
      }
      applyNavAccess();
      renderAll();
    } finally {
      if (!silent) setLoading(false);
    }
  }

  function renderAll() { renderCurrentView(); }

  function renderCurrentView() {
    const v = state.view || 'dashboard';
    if (v === 'dashboard') renderDashboard();
    else if (v === 'mywork') renderMyWork();
    else if (v === 'kanban') renderKanban();
    else if (v === 'refund') renderRefund();
    else if (v === 'due') renderDue();
    else if (v === 'late') renderLate();
    else if (v === 'fms') renderFmsSheet();
  }

  function setView(v) {
    if (v === 'mywork' && (isViewer() || !hasAnyStage())) { toast('No tasks for you', 'error'); return; }
    state.view = v;
    $$('.nav-btn').forEach(b => b.classList.toggle('active', b.dataset.view === v));
    ['dashboard', 'mywork', 'kanban', 'due', 'late', 'refund', 'fms'].forEach(id => {
      const el = $('#view-' + id);
      if (el) el.style.display = id === v ? 'block' : 'none';
    });
    const title = $('#topbar-title');
    if (title) title.textContent = VIEW_TITLES[v] || v;
    const sb = $('#sidebar'); if (sb) sb.classList.remove('open');
    const bd = $('#sidebar-backdrop'); if (bd) bd.classList.remove('open');
    renderCurrentView();
  }

  /* ── Dashboard ───────────────────────────────────────────────────────── */

  function renderDashboard() {
    const open = (state.orders || []).filter(isOpen);
    const late = open.filter(o => delayVal(o) > 0);
    const mine = open.filter(orderNeedsMyAction);
    const refunded = filteredOrders('refunded');

    const greeting = $('#greeting');
    if (greeting) {
      const hour = new Date().getHours();
      const hello = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
      const name = (state.user && (state.user.name || state.user.username)) || '';
      greeting.textContent = hello + (name ? ', ' + name.split(' ')[0] : '') + ' 👋';
    }

    const stats = $('#stats-row');
    if (stats) {
      stats.innerHTML = `
        <div class="stat-card"><div class="stat-n">${open.length}</div><div class="stat-l">Open</div></div>
        <div class="stat-card late"><div class="stat-n">${late.length}</div><div class="stat-l">Late</div></div>
        <div class="stat-card"><div class="stat-n">${mine.length}</div><div class="stat-l">My Work</div></div>
        <div class="stat-card"><div class="stat-n">${refunded.length}</div><div class="stat-l">Refunds</div></div>
      `;
    }

    const stages = getStages();
    const stageCounts = {};
    stages.forEach(s => stageCounts[s.stageCode] = 0);
    open.forEach(o => {
      const s = String(o.currentStage || 'STOCK_CHECK').toUpperCase();
      stageCounts[s] = (stageCounts[s] || 0) + 1;
    });

    const chartStages = $('#chart-stages');
    if (chartStages) {
      const rows = stages.map(s => ({
        l: (s.stageName || s.stageCode).slice(0, 14),
        v: stageCounts[s.stageCode] || 0,
        c: (stageCounts[s.stageCode] || 0) > 10 ? 'hot' : ''
      })).filter(r => r.v > 0);
      chartStages.innerHTML = rows.length ? barHtml(rows) : '<div class="empty-hint">No stage data</div>';
    }

    const chartDelay = $('#chart-delay');
    if (chartDelay) {
      const buckets = { 'On time': 0, '1-9 hrs': 0, '10-45 hrs': 0, '45+ hrs': 0 };
      open.forEach(o => {
        const d = delayVal(o);
        if (d <= 0) buckets['On time']++;
        else if (d < 10) buckets['1-9 hrs']++;
        else if (d < 45) buckets['10-45 hrs']++;
        else buckets['45+ hrs']++;
      });
      chartDelay.innerHTML = barHtml(Object.keys(buckets).map(k => ({
        l: k, v: buckets[k], c: k === 'On time' ? 'ok' : 'hot'
      })));
    }

    const chartMine = $('#chart-mine');
    if (chartMine) {
      const mineByStage = {};
      mine.forEach(o => {
        const s = String(o.currentStage || 'OTHER').toUpperCase();
        mineByStage[s] = (mineByStage[s] || 0) + 1;
      });
      const rows = Object.keys(mineByStage).map(s => ({ l: stageLabel(s).slice(0, 12), v: mineByStage[s] }));
      chartMine.innerHTML = rows.length ? barHtml(rows) : '<div class="empty-hint">No pending work</div>';
    }

    const chartValue = $('#chart-value');
    if (chartValue) {
      const valBy = {};
      open.forEach(o => {
        const s = String(o.currentStage || 'OTHER').toUpperCase();
        valBy[s] = (valBy[s] || 0) + (parseFloat(o.orderValue) || 0);
      });
      const rows = Object.keys(valBy).map(s => ({
        l: stageLabel(s).slice(0, 12), v: Math.round(valBy[s] / 1000)
      })).sort((a, b) => b.v - a.v).slice(0, 6);
      chartValue.innerHTML = rows.length ? barHtml(rows) : '<div class="empty-hint">No data</div>';
    }

    const att = $('#attention-list');
    if (att) {
      const urgent = open.filter(o => delayVal(o) > 0).sort((a, b) => delayVal(b) - delayVal(a)).slice(0, 8);
      att.innerHTML = urgent.length ? urgent.map(o => `
        <div class="mini-row" onclick="App.openDetail('${esc(o.orderId)}')">
          <span class="mini-id">${esc(o.orderId)}</span>
          <span class="mini-name">${esc(o.clientName || '')}</span>
          <span class="mini-stage">${esc(stageLabel(o.currentStage || 'STOCK_CHECK'))}</span>
          <span class="mini-delay late">+${delayVal(o).toFixed(0)}h</span>
        </div>`).join('') : '<div class="empty-hint">Nothing urgent</div>';
    }

    const recent = $('#recent-list');
    if (recent) {
      const rec = open.slice().sort((a, b) => String(b.entryTime).localeCompare(String(a.entryTime))).slice(0, 8);
      recent.innerHTML = rec.map(o => `
        <div class="mini-row" onclick="App.openDetail('${esc(o.orderId)}')">
          <span class="mini-id">${esc(o.orderId)}</span>
          <span class="mini-name">${esc(o.clientName || '')}</span>
          <span class="mini-stage">${esc(stageLabel(o.currentStage || 'STOCK_CHECK'))}</span>
          <span class="mini-val">${money(o.orderValue)}</span>
        </div>`).join('');
    }
  }

  function barHtml(rows) {
    if (!rows || !rows.length) return '<div class="empty-hint">No data</div>';
    const max = Math.max(1, ...rows.map(r => r.v));
    return rows.map(r => `
      <div class="bar-row"><span>${esc(r.l)}</span>
      <div class="bar-track"><div class="bar-fill ${r.c || ''}" style="width:${Math.max(2, (r.v / max) * 100)}%"></div></div>
      <span>${r.v}</span></div>`).join('');
  }

  /* ── Work Cards ──────────────────────────────────────────────────────── */

  function workCard(o, showJourney) {
    const late = delayVal(o) > 0;
    const stage = o.currentStage || 'STOCK_CHECK';
    let journey = '';
    if (showJourney) {
      const stages = getStages().slice(0, 5);
      journey = '<div class="wc-journey">' + stages.map(s => {
        const code = String(s.stageCode).toUpperCase();
        const isCurrent = code === String(stage).toUpperCase();
        return '<span class="j-dot' + (isCurrent ? ' current' : '') + '" title="' + esc(s.stageName) + '"></span>';
      }).join('') + '</div>';
    }
    return `
      <div class="work-card ${late ? 'late' : ''}" onclick="App.openDetail('${esc(o.orderId)}')">
        <div class="wc-top">
          <span class="wc-id">${esc(o.orderId)}</span>
          <span class="wc-stage">${esc(stageLabel(stage))}</span>
        </div>
        <div class="wc-name">${esc(o.clientName || '—')}</div>
        <div class="wc-meta">
          <span>${money(o.orderValue)}</span>
          <span>${esc(o.city || '')}</span>
          ${late ? `<span class="late-badge">+${delayVal(o).toFixed(0)}h late</span>` : ''}
          ${o.courier ? `<span class="wc-courier">${esc(o.courier)}</span>` : ''}
        </div>
        ${journey}
      </div>`;
  }

  /* ── My Work ─────────────────────────────────────────────────────────── */

  function renderMyWork() {
    const list = filteredOrders('mine');
    const el = $('#mywork-list');
    if (!el) return;
    if (!list.length) {
      el.innerHTML = '<div class="empty-hint">No pending work for you right now.</div>';
      return;
    }
    el.innerHTML = list.map(o => workCard(o, true)).join('');
  }

  /* ── Kanban ──────────────────────────────────────────────────────────── */

  function renderKanban() {
    const filter = ($('#kanban-filter') && $('#kanban-filter').value) || 'open';
    const q = ($('#kanban-search') && $('#kanban-search').value) || '';
    const city = ($('#kanban-city') && $('#kanban-city').value) || '';
    const courier = ($('#kanban-courier') && $('#kanban-courier').value) || '';
    
    let list = filteredOrders(filter === 'mine' ? 'mine' : filter, q);
    if (city) list = list.filter(o => String(o.city || '').toLowerCase() === city.toLowerCase());
    if (courier) list = list.filter(o => String(o.courier || '').toLowerCase().indexOf(courier.toLowerCase()) !== -1);

    const board = $('#kanban-board');
    if (!board) return;

    const stages = getStages().filter(s => KANBAN_STAGES.indexOf(s.stageCode) !== -1);
    board.innerHTML = stages.map(stage => {
      const colOrders = list.filter(o => String(o.currentStage || 'STOCK_CHECK').toUpperCase() === stage.stageCode);
      return `
        <div class="kanban-col">
          <div class="kanban-col-head">${esc(stage.stageName || stage.stageCode)} <span class="count">${colOrders.length}</span></div>
          <div class="kanban-cards">
            ${colOrders.length ? colOrders.slice(0, 20).map(o => `
              <div class="kanban-card ${delayVal(o) > 0 ? 'late' : ''}" onclick="App.openDetail('${esc(o.orderId)}')">
                <div class="kc-id">${esc(o.orderId)}</div>
                <div class="kc-name">${esc(o.clientName || '—')}</div>
                <div class="kc-meta">${money(o.orderValue)} · ${esc(o.city || '')}</div>
                ${delayVal(o) > 0 ? `<div class="kc-late">+${delayVal(o).toFixed(0)}h</div>` : ''}
              </div>
            `).join('') : '<div class="empty-hint small">Empty</div>'}
          </div>
        </div>`;
    }).join('');

    // Populate city/courier filters
    const cities = [...new Set((state.orders || []).map(o => o.city).filter(Boolean))].sort();
    const couriers = [...new Set((state.orders || []).map(o => o.courier).filter(Boolean))].sort();
    const citySel = $('#kanban-city');
    if (citySel && citySel.options.length <= 1) {
      cities.forEach(c => { const opt = document.createElement('option'); opt.value = c; opt.textContent = c; citySel.appendChild(opt); });
    }
    const courierSel = $('#kanban-courier');
    if (courierSel && courierSel.options.length <= 1) {
      couriers.forEach(c => { const opt = document.createElement('option'); opt.value = c; opt.textContent = c; courierSel.appendChild(opt); });
    }
  }

  /* ── Due / Late / Refund ─────────────────────────────────────────────── */

  function renderDue() {
    const list = (state.orders || []).filter(o => isOpen(o) && isOverdue(o));
    const el = $('#due-list');
    if (!el) return;
    el.innerHTML = list.length ? list.map(o => workCard(o, true)).join('') : '<div class="empty-hint">No overdue orders</div>';
  }

  function renderLate() {
    const list = filteredOrders('late');
    const el = $('#late-list');
    if (!el) return;
    el.innerHTML = list.length ? list.map(o => workCard(o, true)).join('') : '<div class="empty-hint">No late orders</div>';
  }

  function renderRefund() {
    const list = filteredOrders('refunded');
    const el = $('#refund-list');
    if (!el) return;
    if (!list.length) {
      el.innerHTML = '<div class="empty-hint">No refund orders</div>';
      return;
    }
    el.innerHTML = list.map(o => `
      <div class="work-card" onclick="App.openDetail('${esc(o.orderId)}')">
        <div class="wc-top">
          <span class="wc-id">${esc(o.orderId)}</span>
          <span class="wc-stage">${esc(stageLabel(o.currentStage || 'REFUND_PROCESS'))}</span>
        </div>
        <div class="wc-name">${esc(o.clientName || '—')}</div>
        <div class="wc-meta">
          <span>${money(o.orderValue)}</span>
          <span>${esc(o.city || '')}</span>
          <span>${esc(o.refundStatus || o.overallStatus || '')}</span>
        </div>
      </div>
    `).join('');
  }

  /* ── FMS Table ───────────────────────────────────────────────────────── */

  function renderFmsSheet() {
    const filter = ($('#fms-filter') && $('#fms-filter').value) || 'open';
    const q = ($('#fms-search') && $('#fms-search').value) || '';
    const stage = ($('#fms-stage') && $('#fms-stage').value) || '';
    const city = ($('#fms-city') && $('#fms-city').value) || '';
    const courier = ($('#fms-courier') && $('#fms-courier').value) || '';
    const payment = ($('#fms-payment') && $('#fms-payment').value) || '';

    let list = filteredOrders(filter, q, stage);
    if (city) list = list.filter(o => String(o.city || '').toLowerCase() === city.toLowerCase());
    if (courier) list = list.filter(o => String(o.courier || '').toLowerCase().indexOf(courier.toLowerCase()) !== -1);
    if (payment) list = list.filter(o => String(o.paymentMode || '').toLowerCase() === payment.toLowerCase());

    const body = $('#fms-body');
    if (!body) return;
    body.innerHTML = list.length ? list.map(o => renderFmsRow(o)).join('') : '<tr><td colspan="11" class="empty-hint">No orders match</td></tr>';

    const summary = $('#fms-summary');
    if (summary) summary.textContent = list.length + ' orders';

    // Populate filters
    const cities = [...new Set((state.orders || []).map(o => o.city).filter(Boolean))].sort();
    const couriers = [...new Set((state.orders || []).map(o => o.courier).filter(Boolean))].sort();
    const citySel = $('#fms-city');
    if (citySel && citySel.options.length <= 1) {
      cities.forEach(c => { const opt = document.createElement('option'); opt.value = c; opt.textContent = c; citySel.appendChild(opt); });
    }
    const courierSel = $('#fms-courier');
    if (courierSel && courierSel.options.length <= 1) {
      couriers.forEach(c => { const opt = document.createElement('option'); opt.value = c; opt.textContent = c; courierSel.appendChild(opt); });
    }
  }

  function renderFmsRow(o) {
    const overdue = isOverdue(o);
    const delay = delayVal(o);
    return '<tr onclick="App.openDetail(\'' + esc(o.orderId) + '\')" class="' + (overdue || delay > 0 ? 'row-late' : '') + '">' +
      '<td class="sticky-col">' + esc(o.shopifyNo || o.orderId) + '</td>' +
      '<td>' + esc(o.clientName || '—') + '</td>' +
      '<td>' + (o.orderValue ? '₹' + Number(o.orderValue).toLocaleString('en-IN') : '—') + '</td>' +
      '<td>' + esc(o.city || '—') + '</td>' +
      '<td><span class="stage-pill">' + esc(stageLabel(o.currentStage || 'STOCK_CHECK')) + '</span></td>' +
      '<td>' + esc(o.stockStatus || '—') + '</td>' +
      '<td>' + esc(o.vendorStatus || '—') + '</td>' +
      '<td>' + esc(o.clientDecision || '—') + '</td>' +
      '<td>' + esc(o.overallStatus || '—') + '</td>' +
      '<td class="' + (delay > 0 ? 'late' : '') + '">' + (delay > 0 ? '+' + delay.toFixed(0) + 'h' : '—') + '</td>' +
      '<td class="' + (overdue ? 'late' : '') + '">' + (o.nextActionDue ? shortDate(o.nextActionDue) : '—') + '</td>' +
      '</tr>';
  }

  /* ── Detail Drawer ───────────────────────────────────────────────────── */

  async function openDetail(orderId) {
    state.selected = orderId;
    const overlay = $('#detail-overlay'), panel = $('#detail-panel');
    if (overlay) overlay.style.display = 'block';
    if (panel) panel.classList.add('open');

    const title = $('#d-title');
    if (title) title.textContent = orderId;

    const res = await rpc('getOrderDetail', [orderId]);
    if (!res || !res.success) { toast((res && res.error) || 'Failed to load', 'error'); return; }
    const o = res.order || {};

    const info = $('#d-info');
    if (info) {
      const overdue = isOverdue(o);
      info.innerHTML =
        '<div class="info-item"><label>Client</label><div>' + esc(o.clientName || '—') + '</div></div>' +
        '<div class="info-item"><label>Phone</label><div>' + esc(o.phone || '—') + '</div></div>' +
        '<div class="info-item"><label>City</label><div>' + esc(o.city || '—') + '</div></div>' +
        '<div class="info-item"><label>Value</label><div>' + (o.orderValue ? '₹' + Number(o.orderValue).toLocaleString('en-IN') : '—') + '</div></div>' +
        '<div class="info-item"><label>Stage</label><div>' + esc(stageLabel(o.currentStage || 'STOCK_CHECK')) + '</div></div>' +
        '<div class="info-item"><label>Status</label><div>' + esc(o.overallStatus || '—') + '</div></div>' +
        '<div class="info-item"><label>Next Due</label><div' + (overdue ? ' class="late"' : '') + '>' + (o.nextActionDue ? shortDate(o.nextActionDue) : '—') + '</div></div>' +
        '<div class="info-item"><label>Delay</label><div' + (delayVal(o) > 0 ? ' class="late"' : '') + '>' + (delayVal(o) > 0 ? '+' + delayVal(o).toFixed(0) + 'h' : 'On time') + '</div></div>' +
        '<div class="info-item wide"><label>Address</label><div>' + esc(o.address || '—') + '</div></div>';
    }

    const priSec = $('#d-priority-section');
    if (priSec) {
      priSec.style.display = (isAdmin() || !isViewer()) ? 'block' : 'none';
      const pri = $('#d-priority'); if (pri) pri.value = o.priority || '';
      const exp = $('#d-expected'); if (exp) exp.value = (o.expectedDispatchDate || '').slice(0, 10);
      const intn = $('#d-internal'); if (intn) intn.value = o.internalNotes || '';
    }

    const adminEdit = $('#d-admin-edit');
    if (adminEdit) {
      adminEdit.style.display = isAdmin() ? 'block' : 'none';
      if (isAdmin()) {
        if ($('#e-client')) $('#e-client').value = o.clientName || '';
        if ($('#e-phone')) $('#e-phone').value = o.phone || '';
        if ($('#e-city')) $('#e-city').value = o.city || '';
        if ($('#e-value')) $('#e-value').value = o.orderValue || '';
        if ($('#e-notes')) $('#e-notes').value = o.notes || '';
        if ($('#e-status')) $('#e-status').value = o.overallStatus || '';
      }
    }

    const itemsBox = $('#d-items');
    if (itemsBox) {
      const items = o.items || [];
      itemsBox.innerHTML = items.length ? items.map(it =>
        '<div class="item-row"><span>' + esc(it.productName || it.sku || '—') + '</span><span>×' + (it.qty || 1) + '</span><span>' + money(it.value) + '</span></div>'
      ).join('') : '<div class="empty-hint small">No items</div>';
    }

    renderOrderJourney(o);

    const actions = $('#d-boxes');
    if (actions) actions.innerHTML = renderActions(o);

    const timeline = $('#d-timeline');
    if (timeline) {
      const events = o.events || [];
      timeline.innerHTML = events.length ? events.map(ev =>
        '<div class="tl-item"><div class="tl-time">' + shortDate(ev.eventTimestamp) + '</div>' +
        '<div class="tl-body"><strong>' + esc(ev.fromStage || '—') + ' → ' + esc(ev.toStage || '—') + '</strong>' +
        (ev.decisionOrOutcome ? '<span class="tl-decision">' + esc(ev.decisionOrOutcome) + '</span>' : '') +
        '<div class="tl-meta">' + esc(ev.doneBy || '') + (ev.notes ? ' · ' + esc(ev.notes) : '') + '</div></div></div>'
      ).join('') : '<div class="empty-hint small">No history</div>';
    }

    if ($('#d-courier')) $('#d-courier').value = o.courier || '';
    if ($('#d-awb')) $('#d-awb').value = o.awb || '';
    if ($('#d-auto')) $('#d-auto').value = o.courierAutoUpdate || 'No';
  }

  function closeDetail() {
    const overlay = $('#detail-overlay'), panel = $('#detail-panel');
    if (overlay) overlay.style.display = 'none';
    if (panel) panel.classList.remove('open');
    state.selected = null;
  }

  function renderActions(order) {
    const stage = String(order.currentStage || 'STOCK_CHECK').toUpperCase();
    const stages = getStages();
    const stageDef = stages.find(s => String(s.stageCode).toUpperCase() === stage);
    const nextStages = stageDef && stageDef.possibleNextStages ? stageDef.possibleNextStages.split(',').map(s => s.trim()).filter(Boolean) : [];

    let html = '<div class="action-current">Current: <strong>' + esc(stageDef ? stageDef.stageName : stageLabel(stage)) + '</strong></div>';

    if (stage === 'STOCK_CHECK') {
      html += '<div class="action-buttons">';
      html += '<button class="btn primary" onclick="App.doStage(\'READY_PACKING\', \'Available\')">Available → Ready Packing</button>';
      html += '<button class="btn warn" onclick="App.doStage(\'VENDOR_CONTACT\', \'Not Available\')">Not Available → Vendor</button>';
      html += '</div>';
    } else if (stage === 'CLIENT_DECISION') {
      html += '<div class="action-buttons">';
      html += '<button class="btn primary" onclick="App.doStage(\'READY_PACKING\', \'Similar_Product\')">Similar Product</button>';
      html += '<button class="btn danger" onclick="App.doStage(\'REFUND_PROCESS\', \'Refund\')">Refund</button>';
      html += '<button class="btn" onclick="App.doStage(\'VENDOR_FOLLOWUP\', \'Wait\')">Wait</button>';
      html += '</div>';
    } else if (nextStages.length) {
      html += '<div class="action-buttons">';
      nextStages.forEach(code => {
        const def = stages.find(s => String(s.stageCode).toUpperCase() === code.toUpperCase());
        html += '<button class="btn primary" onclick="App.doStage(\'' + code + '\')">' + esc(def ? def.stageName : code) + '</button>';
      });
      html += '</div>';
    } else if (!isTerminal(stage)) {
      const next = getNextStage(stage);
      if (next) {
        html += '<div class="action-buttons"><button class="btn primary" onclick="App.doStage(\'' + next + '\')">Move to ' + esc(stageLabel(next)) + '</button></div>';
      }
    }

    html += '<div class="action-notes"><input id="d-notes" placeholder="Notes (optional)" /></div>';
    return html;
  }

  function getNextStage(current) {
    const flow = ['STOCK_CHECK', 'VENDOR_CONTACT', 'VENDOR_ARRANGE', 'READY_PACKING', 'PACKING', 'DISPATCH', 'TRACKING_UPDATE', 'DISPATCHED'];
    const idx = flow.indexOf(current);
    return idx >= 0 && idx < flow.length - 1 ? flow[idx + 1] : null;
  }

  function renderOrderJourney(o) {
    const container = $('#order-journey');
    if (!container) return;
    const stages = getStages().slice().sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0));
    const events = (o.events || []).slice().sort((a, b) => new Date(a.eventTimestamp || 0) - new Date(b.eventTimestamp || 0));
    const completedStages = new Set();
    events.forEach(e => { if (e.toStage) completedStages.add(String(e.toStage).toUpperCase()); });
    const current = String(o.currentStage || 'STOCK_CHECK').toUpperCase();

    let html = '<div class="journey-list">';
    stages.forEach((st, idx) => {
      const code = String(st.stageCode || '').toUpperCase();
      const isDone = completedStages.has(code) && code !== current;
      const isCurrent = code === current;
      let statusClass = 'future', statusText = 'Not started';
      if (isDone) { statusClass = 'done'; statusText = 'Completed'; }
      if (isCurrent) { statusClass = 'current'; statusText = 'In progress'; }
      const stageEvents = events.filter(e => String(e.toStage || '').toUpperCase() === code);
      const lastEvent = stageEvents[stageEvents.length - 1];
      html += `
        <div class="journey-item ${statusClass}">
          <div class="j-num">${idx + 1}</div>
          <div class="j-body">
            <div class="j-title"><strong>${esc(st.stageName || code)}</strong><span class="j-badge ${statusClass}">${statusText}</span></div>
            <div class="j-meta">${esc(st.defaultOwner || '—')} · Planned: ${st.tatOfficeHours || st.tatOfficeDays || '—'} hrs</div>
            ${lastEvent ? `<div class="j-actual">${esc(shortDate(lastEvent.eventTimestamp))} · ${esc(lastEvent.doneBy || '')}</div>` : ''}
            ${lastEvent && lastEvent.notes ? `<div class="j-note">${esc(lastEvent.notes)}</div>` : ''}
          </div>
        </div>`;
    });
    html += '</div>';
    container.innerHTML = html;
  }

  /* ── Actions ─────────────────────────────────────────────────────────── */

  async function doStage(toStage, decision) {
    const orderId = state.selected;
    if (!orderId) return;
    const notes = $('#d-notes') ? $('#d-notes').value : '';
    if (!confirm('Move to ' + stageLabel(toStage) + (decision ? ' (' + decision + ')' : '') + '?')) return;
    setLoading(true);
    try {
      const res = await rpc('recordStageEvent', [
        state.user.username, state.user.role, state.user.name,
        orderId, toStage, decision || '', notes, ''
      ]);
      if (res && res.success) {
        toast('Stage updated', 'ok');
        closeDetail();
        await refresh(true);
      } else {
        toast((res && res.error) || 'Failed', 'error');
      }
    } finally { setLoading(false); }
  }

  async function savePriority() {
    const orderId = state.selected;
    if (!orderId) return;
    const res = await rpc('updateOrder', [state.user.username, state.user.role, state.user.name, orderId, {
      priority: $('#d-priority') ? $('#d-priority').value : '',
      expectedDispatchDate: $('#d-expected') ? $('#d-expected').value : '',
      internalNotes: $('#d-internal') ? $('#d-internal').value : ''
    }]);
    if (res && res.success) { toast('Saved', 'ok'); refresh(true); }
    else toast((res && res.error) || 'Failed', 'error');
  }

  async function saveCourier() {
    const orderId = state.selected;
    if (!orderId) return;
    setLoading(true);
    try {
      const res = await rpc('updateCourier', [
        state.user.username, state.user.role, state.user.name, orderId,
        $('#d-courier') ? $('#d-courier').value : '',
        $('#d-awb') ? $('#d-awb').value : '',
        $('#d-auto') ? $('#d-auto').value : 'No'
      ]);
      if (res && res.success) { toast('Courier saved', 'ok'); await refresh(true); await openDetail(orderId); }
      else toast((res && res.error) || 'Failed', 'error');
    } finally { setLoading(false); }
  }

  async function saveOrderEdit() {
    if (!isAdmin() || !state.selected) return;
    setLoading(true);
    try {
      const res = await rpc('updateOrder', [state.user.username, state.user.role, state.user.name, state.selected, {
        clientName: $('#e-client') ? $('#e-client').value : undefined,
        phone: $('#e-phone') ? $('#e-phone').value : undefined,
        city: $('#e-city') ? $('#e-city').value : undefined,
        orderValue: $('#e-value') ? $('#e-value').value : undefined,
        notes: $('#e-notes') ? $('#e-notes').value : undefined,
        overallStatus: $('#e-status') ? $('#e-status').value : undefined
      }]);
      if (res && res.success) { toast('Updated', 'ok'); await refresh(true); await openDetail(state.selected); }
      else toast((res && res.error) || 'Failed', 'error');
    } finally { setLoading(false); }
  }

  function onCourierChange() {}

  async function clearCache() {
    toast('Refreshing…');
    await refresh();
  }

  /* ── Public API ──────────────────────────────────────────────────────── */

  window.App = {
    boot, doLogin, doLogout, refresh, setView,
    toggleSidebar, toggleCollapse, toggleTheme, globalSearch,
    openDetail, closeDetail, doStage, doDecision: doStage,
    saveCourier, saveOrderEdit, savePriority, onCourierChange,
    renderKanban, renderFmsSheet, renderRefund, clearCache
  };

  document.addEventListener('DOMContentLoaded', function () {
    initTheme();
    boot();
  });
})();
