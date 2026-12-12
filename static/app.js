// ========================================================================== //
// نظام كشف العملاء في الرحلات – المنفذ المثالي (فرع شقراء والدوادمي)        //
// الإصدار 1.1 - ضبط دقة وتطابق بطاقة العميل والطباعة بنسبة 100%             //
// ========================================================================== //

const API_BASE = '/api';

// Application State
const state = {
  currentUser: null,
  token: null,
  settings: {},
  trips: [],
  activeTripId: null,
  customers: [],
  filteredCustomers: [],
  selectedCustomerForCard: null,
  currentView: 'dashboard',
  currentStatusFilter: 'الكل',
  importData: {
    tripId: null,
    headers: [],
    rows: [],
    mapping: {}
  }
};

// Global Bus Supervisor Filter State (Must be declared at top to avoid ReferenceError)
let busFilterState = {
  tripId: null,
  pickup: 'الكل',
  status: 'الكل',
  search: ''
};

// Safe DOM Helper Functions
function safeSetText(id, text) {
  const el = document.getElementById(id);
  if (el) el.textContent = (text !== undefined && text !== null) ? text : '';
}
function safeSetHTML(id, html) {
  const el = document.getElementById(id);
  if (el) el.innerHTML = (html !== undefined && html !== null) ? html : '';
}

// ==================== INITIALIZATION ==================== //

function bootSystem() {
  console.log('Booting Almanfath Trips System...');
  checkAuth();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bootSystem);
} else {
  // DOM is already parsed/interactive/complete!
  bootSystem();
}

async function checkAuth() {
  const savedUser = localStorage.getItem('manfath_user');
  const savedToken = localStorage.getItem('manfath_token');

  // Reject old auto-login tokens or missing tokens
  if (savedUser && savedToken && savedToken.startsWith('session-')) {
    try {
      const verifyRes = await fetch(`${API_BASE}/auth/verify?token=${encodeURIComponent(savedToken)}`);
      if (verifyRes.ok) {
        state.currentUser = JSON.parse(savedUser);
        state.token = savedToken;
        showAppShell();
        initApp();
        return;
      }
    } catch (e) {
      console.warn('Auth verification warning:', e);
    }
  }

  // Clear invalid or expired session and require password login
  localStorage.removeItem('manfath_user');
  localStorage.removeItem('manfath_token');
  state.currentUser = null;
  state.token = null;
  showLoginView();
}

function showLoginView() {
  const loginView = document.getElementById('login-view');
  if (loginView) loginView.classList.remove('hidden');
  const appShell = document.getElementById('app-shell');
  if (appShell) appShell.classList.add('hidden');
  const passInput = document.getElementById('login-password');
  if (passInput) {
    passInput.value = '';
    setTimeout(() => passInput.focus(), 50);
  }
}

function showAppShell() {
  const loginView = document.getElementById('login-view');
  if (loginView) loginView.classList.add('hidden');
  const appShell = document.getElementById('app-shell');
  if (appShell) appShell.classList.remove('hidden');

  if (state.currentUser) {
    const userEl = document.getElementById('user-display-name');
    if (userEl) userEl.textContent = state.currentUser.full_name || 'المشرف المسؤول';
    const branchEl = document.getElementById('user-display-branch');
    if (branchEl) branchEl.textContent = state.currentUser.branch || 'فرع شقراء والدوادمي';
    const dashWelcome = document.getElementById('dash-welcome-user');
    if (dashWelcome) dashWelcome.textContent = state.currentUser.full_name || 'مشرف الرحلات';
  }
}

async function initApp() {
  // Start WebSocket sync immediately in parallel
  try {
    setupRealtimeSync();
  } catch (e) {
    console.warn('Realtime sync setup warning:', e);
  }

  try {
    // 1. Fetch settings, trips, customers concurrently for instant loading
    await Promise.allSettled([
      loadSettings(),
      loadTrips(),
      loadCustomers()
    ]);

    // 2. Select the best active trip (strictly from active non-archived trips)
    const activeTrips = state.trips.filter(t => t.status === 'active' || !t.status);
    const tripWithPassengers = activeTrips.find(t => (t.total_customers || 0) > 0);
    const savedTripId = parseInt(localStorage.getItem('manfath_active_trip'), 10);
    const savedTripObj = activeTrips.find(t => t.id === savedTripId);

    if (savedTripObj && (savedTripObj.total_customers || 0) > 0) {
      state.activeTripId = savedTripId;
    } else if (tripWithPassengers) {
      state.activeTripId = tripWithPassengers.id;
    } else if (savedTripObj) {
      state.activeTripId = savedTripId;
    } else {
      state.activeTripId = activeTrips[0]?.id || null;
    }

    if (state.activeTripId) {
      localStorage.setItem('manfath_active_trip', state.activeTripId);
    }

    // 3. Set bus supervisor active trip
    const savedBusTrip = parseInt(localStorage.getItem('manfath_bus_trip'), 10);
    if (savedBusTrip && state.trips.some(t => t.id === savedBusTrip)) {
      busFilterState.tripId = savedBusTrip;
    } else {
      busFilterState.tripId = state.activeTripId;
    }

    // 4. Populate all trip dropdowns
    populateTripSelectors();

    // 5. Pre-render all main views safely
    try { renderDashboard(); } catch(e) { console.error('Dashboard render error:', e); }
    try { renderTripsGrid(); } catch(e) { console.error('Trips grid error:', e); }
    try { filterCustomers(); } catch(e) { console.error('Customers render error:', e); }
    try { renderBusSupervisorView(); } catch(e) { console.error('Bus supervisor error:', e); }

    // 6. Open the user's active view or default to dashboard
    const savedView = localStorage.getItem('manfath_active_view') || 'dashboard';
    navigate(savedView);
  } catch (err) {
    console.error('Initialization error:', err);
    try { renderDashboard(); } catch(e) {}
  }
}

// ==================== AUTHENTICATION ==================== //

async function handleLogin(e) {
  e.preventDefault();
  const username = (document.getElementById('login-username')?.value || 'admin').trim();
  const password = (document.getElementById('login-password')?.value || '').trim();
  const remember = document.getElementById('remember-me')?.checked;
  const submitBtn = document.getElementById('login-submit-btn');

  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> <span>جاري التحقق...</span>`;
  }

  try {
    const res = await fetch(`${API_BASE}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password })
    });

    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.detail || 'كلمة المرور غير صحيحة');
    }

    state.currentUser = data.user;
    state.token = data.token;

    if (remember) {
      localStorage.setItem('manfath_user', JSON.stringify(data.user));
      localStorage.setItem('manfath_token', data.token);
    } else {
      localStorage.removeItem('manfath_user');
      localStorage.removeItem('manfath_token');
    }

    showToast(`مرحباً بك ${data.user.full_name}`, 'success');
    showAppShell();
    initApp();
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.innerHTML = `<span>تسجيل الدخول</span> <i class="fa-solid fa-arrow-left"></i>`;
    }
  }
}

function handleLogout() {
  localStorage.removeItem('manfath_user');
  localStorage.removeItem('manfath_token');
  state.currentUser = null;
  state.token = null;
  showToast('تم قفل النظام وتسجيل الخروج بنجاح', 'info');
  showLoginView();
}

function togglePasswordVisibility() {
  const passInput = document.getElementById('login-password');
  const eyeIcon = document.getElementById('password-eye-icon');
  if (passInput.type === 'password') {
    passInput.type = 'text';
    eyeIcon.classList.replace('fa-eye', 'fa-eye-slash');
  } else {
    passInput.type = 'password';
    eyeIcon.classList.replace('fa-eye-slash', 'fa-eye');
  }
}

function toggleFieldPassword(inputId, btnEl) {
  const input = document.getElementById(inputId);
  if (!input) return;
  const icon = btnEl ? btnEl.querySelector('i') : null;
  if (input.type === 'password') {
    input.type = 'text';
    if (icon) icon.classList.replace('fa-eye', 'fa-eye-slash');
  } else {
    input.type = 'password';
    if (icon) icon.classList.replace('fa-eye-slash', 'fa-eye');
  }
}

function openChangePasswordSection() {
  navigate('settings');
  setTimeout(() => {
    const sec = document.getElementById('security-password-section');
    if (sec) sec.scrollIntoView({ behavior: 'smooth', block: 'center' });
    const currInput = document.getElementById('sec-current-password');
    if (currInput) currInput.focus();
  }, 150);
}

async function handleChangePassword(e) {
  e.preventDefault();
  const currentPassword = (document.getElementById('sec-current-password')?.value || '').trim();
  const newPassword = (document.getElementById('sec-new-password')?.value || '').trim();
  const confirmPassword = (document.getElementById('sec-confirm-password')?.value || '').trim();
  const submitBtn = document.getElementById('change-password-submit-btn');

  if (!currentPassword || !newPassword) {
    showToast('يرجى إدخال كلمة المرور الحالية والجديدة', 'warning');
    return;
  }

  if (newPassword.length < 4) {
    showToast('يجب أن تتكون كلمة المرور الجديدة من 4 خانات على الأقل', 'warning');
    return;
  }

  if (newPassword !== confirmPassword) {
    showToast('كلمة المرور الجديدة وتأكيدها غير متطابقين!', 'error');
    return;
  }

  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> <span>جاري تحديث كلمة المرور...</span>`;
  }

  try {
    const res = await fetch(`${API_BASE}/auth/change-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        current_password: currentPassword,
        new_password: newPassword
      })
    });

    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.detail || 'فشل تغيير كلمة المرور');
    }

    // Update current device token so user stays logged in with the new password
    if (data.token) {
      state.token = data.token;
      if (localStorage.getItem('manfath_token')) {
        localStorage.setItem('manfath_token', data.token);
      }
    }

    document.getElementById('sec-current-password').value = '';
    document.getElementById('sec-new-password').value = '';
    document.getElementById('sec-confirm-password').value = '';

    showToast('تم تغيير كلمة المرور وحفظها بنجاح تام!', 'success');
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.innerHTML = `<i class="fa-solid fa-key"></i> <span>تحديث وحفظ كلمة المرور الجديدة</span>`;
    }
  }
}

// ==================== SETTINGS ==================== //

async function loadSettings() {
  try {
    const res = await fetch(`${API_BASE}/settings`);
    if (res.ok) {
      state.settings = await res.json();
      applySettingsToUI();
    }
  } catch (err) {
    console.error('Failed to load settings', err);
  }
}

function applySettingsToUI() {
  const s = state.settings || {};
  if (document.getElementById('set-org-name')) {
    document.getElementById('set-org-name').value = s.org_name || '';
    document.getElementById('set-branch-name').value = s.branch_name || '';
    document.getElementById('set-license-number').value = s.license_number || '';
  }

  // Legacy fallback if old single template exists
  if (document.getElementById('set-whatsapp-template')) {
    document.getElementById('set-whatsapp-template').value = s.whatsapp_template_1 || s.whatsapp_template || '';
  }

  // Multi-formula WhatsApp settings (1 to 7)
  const defaultFormula1 = "السلام عليكم ورحمة الله وبركاته، معك مشرف رحلة [{trip_name}] من المنفذ المثالي. نود الاطمئنان والتأكيد على موعد انطلاق الرحلة من نقطة {pickup_point}.";
  const formulaDefaults = [
    { idx: 1, title: 'الصيغة 1 (الرئيسية)', tpl: s.whatsapp_template_1 || s.whatsapp_template || defaultFormula1 },
    { idx: 2, title: 'الصيغة 2', tpl: s.whatsapp_template_2 || '' },
    { idx: 3, title: 'الصيغة 3', tpl: s.whatsapp_template_3 || '' },
    { idx: 4, title: 'الصيغة 4', tpl: s.whatsapp_template_4 || '' },
    { idx: 5, title: 'الصيغة 5', tpl: s.whatsapp_template_5 || '' },
    { idx: 6, title: 'الصيغة 6', tpl: s.whatsapp_template_6 || '' },
    { idx: 7, title: 'الصيغة 7', tpl: s.whatsapp_template_7 || '' }
  ];

  formulaDefaults.forEach(f => {
    const titleEl = document.getElementById(`set-whatsapp-title-${f.idx}`);
    const tplEl = document.getElementById(`set-whatsapp-template-${f.idx}`);
    const badgeEl = document.getElementById(`wa-tab-title-badge-${f.idx}`);
    const currentTitle = s[`whatsapp_title_${f.idx}`] !== undefined ? s[`whatsapp_title_${f.idx}`] : f.title;
    if (titleEl) {
      titleEl.value = currentTitle;
    }
    if (badgeEl && currentTitle) {
      badgeEl.textContent = currentTitle;
    }
    if (tplEl) {
      tplEl.value = s[`whatsapp_template_${f.idx}`] !== undefined ? s[`whatsapp_template_${f.idx}`] : f.tpl;
    }
  });

  const activeSel = document.getElementById('set-whatsapp-active-select');
  if (activeSel) {
    activeSel.value = s.whatsapp_active_template || '1';
  }

  switchSettingsWhatsAppTab(s.whatsapp_active_template || 1);
  populateWhatsAppFormulaSelectors();

  if (document.getElementById('mf-org-name') && s.branch_name) {
    document.getElementById('mf-org-name').textContent = `${s.org_name || 'المنفذ المثالي'} – ${s.branch_name}`;
  }
}

function switchSettingsWhatsAppTab(tabIdx) {
  const targetIdx = parseInt(tabIdx, 10) || 1;
  for (let i = 1; i <= 7; i++) {
    const btn = document.getElementById(`wa-tab-btn-${i}`);
    const panel = document.getElementById(`wa-panel-${i}`);
    if (btn) {
      const dot = btn.querySelector('span');
      if (i === targetIdx) {
        btn.className = 'wa-tab-btn px-3 py-1.5 rounded-lg text-xs font-bold bg-emerald-600 text-white shadow-xs transition flex items-center gap-1.5';
        if (dot) dot.className = 'w-2 h-2 rounded-full bg-white';
      } else {
        btn.className = 'wa-tab-btn px-3 py-1.5 rounded-lg text-xs font-bold bg-white text-slate-600 hover:bg-slate-100 transition flex items-center gap-1.5 border border-slate-200';
        if (dot) dot.className = 'w-2 h-2 rounded-full bg-slate-300';
      }
    }
    if (panel) {
      if (i === targetIdx) {
        panel.classList.remove('hidden');
      } else {
        panel.classList.add('hidden');
      }
    }
  }

  const activeSel = document.getElementById('set-whatsapp-active-select');
  if (activeSel && activeSel.value !== String(targetIdx)) {
    activeSel.value = String(targetIdx);
  }
}

function onSettingsWhatsAppTitleInput(idx, val) {
  const badgeEl = document.getElementById(`wa-tab-title-badge-${idx}`);
  if (badgeEl) {
    badgeEl.textContent = val.trim() || `الصيغة ${idx}`;
  }
}

function populateWhatsAppFormulaSelectors() {
  const s = state.settings || {};
  const selects = ['bus-wa-template-select', 'set-whatsapp-active-select'];

  selects.forEach(selId => {
    const el = document.getElementById(selId);
    if (!el) return;
    const currentVal = el.value || s.whatsapp_active_template || '1';
    el.innerHTML = '';
    for (let i = 1; i <= 7; i++) {
      const opt = document.createElement('option');
      opt.value = String(i);
      const title = s[`whatsapp_title_${i}`] || (i === 1 ? 'صيغة 1 (الأساسية / تأكيد الحجز)' : `صيغة ${i}`);
      const tpl = s[`whatsapp_template_${i}`] || (i === 1 ? (s.whatsapp_template || '') : '');
      const isBlank = !tpl || !tpl.trim();
      opt.textContent = `${title} ${isBlank && i > 1 ? '(فارغة)' : ''}`;
      if (opt.value === String(currentVal)) {
        opt.selected = true;
      }
      el.appendChild(opt);
    }
  });
}

async function saveSettings(e) {
  if (e) e.preventDefault();
  const tpl1 = document.getElementById('set-whatsapp-template-1')?.value || '';
  const updated = {
    org_name: document.getElementById('set-org-name')?.value.trim() || '',
    branch_name: document.getElementById('set-branch-name')?.value.trim() || '',
    license_number: document.getElementById('set-license-number')?.value.trim() || '',
    whatsapp_active_template: document.getElementById('set-whatsapp-active-select')?.value || '1',
    whatsapp_title_1: document.getElementById('set-whatsapp-title-1')?.value.trim() || 'صيغة 1',
    whatsapp_template_1: tpl1,
    whatsapp_title_2: document.getElementById('set-whatsapp-title-2')?.value.trim() || 'صيغة 2',
    whatsapp_template_2: document.getElementById('set-whatsapp-template-2')?.value || '',
    whatsapp_title_3: document.getElementById('set-whatsapp-title-3')?.value.trim() || 'صيغة 3',
    whatsapp_template_3: document.getElementById('set-whatsapp-template-3')?.value || '',
    whatsapp_title_4: document.getElementById('set-whatsapp-title-4')?.value.trim() || 'صيغة 4',
    whatsapp_template_4: document.getElementById('set-whatsapp-template-4')?.value || '',
    whatsapp_title_5: document.getElementById('set-whatsapp-title-5')?.value.trim() || 'صيغة 5',
    whatsapp_template_5: document.getElementById('set-whatsapp-template-5')?.value || '',
    whatsapp_title_6: document.getElementById('set-whatsapp-title-6')?.value.trim() || 'صيغة 6',
    whatsapp_template_6: document.getElementById('set-whatsapp-template-6')?.value || '',
    whatsapp_title_7: document.getElementById('set-whatsapp-title-7')?.value.trim() || 'صيغة 7',
    whatsapp_template_7: document.getElementById('set-whatsapp-template-7')?.value || '',
    whatsapp_template: tpl1
  };

  try {
    const res = await fetch(`${API_BASE}/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ settings: updated })
    });
    if (res.ok) {
      state.settings = { ...state.settings, ...updated };
      applySettingsToUI();
      showToast('تم حفظ جميع الإعدادات وصيغ الواتساب بنجاح', 'success');
    } else {
      showToast('حدث خطأ أثناء حفظ الإعدادات', 'error');
    }
  } catch (err) {
    showToast('فشل حفظ الإعدادات - تحقق من الاتصال', 'error');
  }
}

// ==================== NAVIGATION ==================== //

function navigate(viewName) {
  state.currentView = viewName;
  localStorage.setItem('manfath_active_view', viewName);

  const views = ['dashboard', 'trips', 'archive', 'customers', 'bus-supervisor', 'import', 'manifest', 'cards', 'reports', 'settings'];
  views.forEach(v => {
    const el = document.getElementById(`view-${v}`);
    if (el) el.classList.add('hidden');
    const navBtn = document.getElementById(`nav-${v}`);
    if (navBtn) {
      navBtn.classList.remove('active', 'bg-brand-50', 'text-brand-700');
      navBtn.classList.add('text-slate-600');
    }
  });

  const targetView = document.getElementById(`view-${viewName}`);
  if (targetView) targetView.classList.remove('hidden');

  const activeNav = document.getElementById(`nav-${viewName}`);
  if (activeNav) {
    activeNav.classList.add('active', 'bg-brand-50', 'text-brand-700');
    activeNav.classList.remove('text-slate-600');
  }

  closeMobileSidebar();

  if (viewName === 'dashboard') {
    renderDashboard();
  } else if (viewName === 'trips') {
    renderTripsGrid();
  } else if (viewName === 'archive') {
    renderArchiveView();
  } else if (viewName === 'customers') {
    filterCustomers();
  } else if (viewName === 'bus-supervisor') {
    renderBusSupervisorView();
  } else if (viewName === 'manifest') {
    renderSupervisorManifest(state.activeTripId || (state.trips[0]?.id));
  } else if (viewName === 'cards') {
    renderBulkCards();
  } else if (viewName === 'reports') {
    renderReports();
  } else if (viewName === 'settings') {
    applySettingsToUI();
    loadBackupsList();
    if (typeof refreshAutoWhatsAppStatus === 'function') {
      refreshAutoWhatsAppStatus(true);
    }
  }
}

function toggleMobileSidebar() {
  const sidebar = document.getElementById('app-sidebar');
  const backdrop = document.getElementById('sidebar-backdrop');
  sidebar.classList.toggle('translate-x-full');
  backdrop.classList.toggle('hidden');
}

function closeMobileSidebar() {
  const sidebar = document.getElementById('app-sidebar');
  const backdrop = document.getElementById('sidebar-backdrop');
  if (sidebar) sidebar.classList.add('translate-x-full');
  if (backdrop) backdrop.classList.add('hidden');
}

// ==================== TRIPS MANAGEMENT ==================== //

async function loadTrips() {
  try {
    const res = await fetch(`${API_BASE}/trips`);
    if (res.ok) {
      state.trips = await res.json();
      if (state.trips.length > 0 && !state.activeTripId) {
        state.activeTripId = state.trips[0].id;
      }
      populateTripSelectors();

      const archivedTrips = state.trips.filter(t => t.status === 'archived');
      const countBadge = document.getElementById('archive-count-badge');
      if (countBadge) {
        countBadge.textContent = archivedTrips.length;
        countBadge.classList.toggle('hidden', archivedTrips.length === 0);
      }
      const tripBadge = document.getElementById('trips-archived-count-badge');
      if (tripBadge) tripBadge.textContent = archivedTrips.length;
    }
  } catch (err) {
    console.error('Failed to load trips', err);
  }
}

function populateTripSelectors() {
  const selectors = [
    'global-trip-select',
    'cust-filter-trip',
    'import-target-trip',
    'manual-target-trip',
    'manifest-trip-select',
    'bulk-cards-trip',
    'cust-modal-trip-select',
    'batch-status-trip-select',
    'bus-filter-trip',
    'bulk-wa-trip-select'
  ];

  const activeTrips = state.trips.filter(t => t.status === 'active' || !t.status);

  const bulkModalOpen = document.getElementById('bulk-whatsapp-modal') && !document.getElementById('bulk-whatsapp-modal').classList.contains('hidden');

  selectors.forEach(selId => {
    if (selId === 'bulk-wa-trip-select' && bulkModalOpen) return;
    const el = document.getElementById(selId);
    if (!el) return;

    const currentVal = el.value;
    el.innerHTML = '';

    if (selId === 'cust-filter-trip' || selId === 'bulk-wa-trip-select') {
      const optAll = document.createElement('option');
      optAll.value = '';
      optAll.textContent = 'جميع الرحلات المسجلة';
      el.appendChild(optAll);
    }

    activeTrips.forEach(t => {
      const opt = document.createElement('option');
      opt.value = t.id;
      opt.textContent = `${t.name} (${t.total_customers || 0} راكب)`;
      if (t.id === state.activeTripId) opt.selected = true;
      el.appendChild(opt);
    });

    if (currentVal && Array.from(el.options).some(o => o.value == currentVal)) {
      el.value = currentVal;
    }
  });
}

function onGlobalTripChange(tripId) {
  state.activeTripId = parseInt(tripId, 10);
  localStorage.setItem('manfath_active_trip', state.activeTripId);
  showToast(`تم تبديل الرحلة الحالية إلى: ${state.trips.find(t => t.id === state.activeTripId)?.name || ''}`, 'info');

  if (state.currentView === 'manifest') {
    renderSupervisorManifest(state.activeTripId);
  } else if (state.currentView === 'cards') {
    renderBulkCards();
  } else if (state.currentView === 'customers') {
    document.getElementById('cust-filter-trip').value = state.activeTripId;
    filterCustomers();
  } else if (state.currentView === 'dashboard') {
    renderDashboard();
  }
}

function openCurrentTripManifest() {
  navigate('manifest');
  const sel = document.getElementById('manifest-trip-select');
  if (sel && state.activeTripId) {
    sel.value = state.activeTripId;
    renderSupervisorManifest(state.activeTripId);
  }
}

const ARABIC_HIJRI_MONTHS = [
  'محرم', 'صفر', 'ربيع الأول', 'ربيع الآخر', 'جمادى الأولى', 'جمادى الآخرة',
  'رجب', 'شعبان', 'رمضان', 'شوال', 'ذو القعدة', 'ذو الحجة'
];

let currentTripDateType = 'hijri'; // 'hijri' or 'gregorian'

function convertDateObjToArabicHijri(dateObj) {
  try {
    const arDigitsMap = { '٠':'0','١':'1','٢':'2','٣':'3','٤':'4','٥':'5','٦':'6','٧':'7','٨':'8','٩':'9' };
    const toEnDigits = s => String(s).replace(/[٠-٩]/g, d => arDigitsMap[d] || d);
    const dayStr = toEnDigits(new Intl.DateTimeFormat('ar-SA-u-ca-islamic-umalqura', { day: 'numeric' }).format(dateObj)).replace(/[^\d]/g, '') || '1';
    const monthNum = parseInt(toEnDigits(new Intl.DateTimeFormat('ar-SA-u-ca-islamic-umalqura', { month: 'numeric' }).format(dateObj)).replace(/[^\d]/g, ''), 10) || 1;
    const yearNum = toEnDigits(new Intl.DateTimeFormat('ar-SA-u-ca-islamic-umalqura', { year: 'numeric' }).format(dateObj)).replace(/[^\d]/g, '') || '1448';
    const monthName = ARABIC_HIJRI_MONTHS[(monthNum - 1) % 12] || 'محرم';
    return `${dayStr} ${monthName} ${yearNum}هـ`;
  } catch (e) {
    return '1 محرم 1448هـ';
  }
}

function formatGregorianDateArabic(val) {
  if (!val) return '';
  const parts = val.split('-');
  if (parts.length !== 3) return val;
  return `${parts[0]}/${parts[1]}/${parts[2]} م`;
}

function setTripDateCalendarType(type) {
  currentTripDateType = type === 'gregorian' ? 'gregorian' : 'hijri';
  const btnHijri = document.getElementById('btn-date-type-hijri');
  const btnGreg = document.getElementById('btn-date-type-gregorian');
  const hijriInput = document.getElementById('trip-hijri-input');
  const gregInput = document.getElementById('trip-gregorian-input');

  if (btnHijri && btnGreg) {
    if (currentTripDateType === 'hijri') {
      btnHijri.className = 'px-3 py-1 rounded-lg text-xs font-bold bg-brand-600 text-white transition';
      btnGreg.className = 'px-3 py-1 rounded-lg text-xs font-bold text-slate-600 hover:bg-slate-100 transition';
      if (hijriInput) hijriInput.placeholder = 'مثال: 21 محرم 1448هـ (أو اختر من التقويم)';
    } else {
      btnGreg.className = 'px-3 py-1 rounded-lg text-xs font-bold bg-brand-600 text-white transition';
      btnHijri.className = 'px-3 py-1 rounded-lg text-xs font-bold text-slate-600 hover:bg-slate-100 transition';
      if (hijriInput) hijriInput.placeholder = 'مثال: 2026/11/06 م (أو اختر من التقويم)';
    }
  }

  if (gregInput && gregInput.value) {
    onTripCalendarPick(gregInput.value);
  }
}

function onTripCalendarPick(val) {
  if (!val) return;
  const hijriInput = document.getElementById('trip-hijri-input');
  if (!hijriInput) return;

  if (currentTripDateType === 'gregorian') {
    hijriInput.value = formatGregorianDateArabic(val);
  } else {
    const parts = val.split('-');
    if (parts.length === 3) {
      const dt = new Date(parseInt(parts[0], 10), parseInt(parts[1], 10) - 1, parseInt(parts[2], 10), 12, 0, 0);
      hijriInput.value = convertDateObjToArabicHijri(dt);
    }
  }
}

function openNewTripModal() {
  document.getElementById('trip-modal-id').value = '';
  document.getElementById('trip-modal-title').innerHTML = '<i class="fa-solid fa-route"></i> إضافة رحلة جديدة';
  document.getElementById('trip-name-input').value = '';
  document.getElementById('trip-hijri-input').value = '';
  document.getElementById('trip-gregorian-input').value = '';
  setTripDateCalendarType('hijri');
  document.getElementById('trip-hotel-input').value = 'فندق أبراج مكة ميلينيوم';
  document.getElementById('trip-bus-input').value = 'حافلة VIP 1';
  document.getElementById('trip-supervisor-input').value = state.currentUser?.full_name || 'مشرف الرحلات';
  document.getElementById('trip-driver-input').value = '';
  document.getElementById('trip-driver-phone-input').value = '';
  document.getElementById('trip-desc-input').value = '';

  document.getElementById('trip-modal').classList.remove('hidden');
}

function openEditTripModal(tripId) {
  const trip = state.trips.find(t => t.id === tripId);
  if (!trip) return;

  document.getElementById('trip-modal-id').value = trip.id;
  document.getElementById('trip-modal-title').innerHTML = '<i class="fa-solid fa-pen-to-square"></i> تعديل بيانات الرحلة';
  document.getElementById('trip-name-input').value = trip.name || '';
  document.getElementById('trip-gregorian-input').value = trip.gregorian_date || '';
  const savedDate = trip.hijri_date || '';
  if (savedDate.includes('م') && !savedDate.includes('هـ') && /\d{4}[\/\-]\d{1,2}/.test(savedDate)) {
    setTripDateCalendarType('gregorian');
  } else {
    setTripDateCalendarType('hijri');
  }
  document.getElementById('trip-hijri-input').value = savedDate;
  document.getElementById('trip-hotel-input').value = trip.hotel_name || '';
  document.getElementById('trip-bus-input').value = trip.bus_number || '';
  document.getElementById('trip-supervisor-input').value = trip.supervisor_name || '';
  document.getElementById('trip-driver-input').value = trip.driver_name || '';
  document.getElementById('trip-driver-phone-input').value = trip.driver_phone || '';
  document.getElementById('trip-desc-input').value = trip.description || '';

  document.getElementById('trip-modal').classList.remove('hidden');
}

function closeTripModal() {
  document.getElementById('trip-modal').classList.add('hidden');
}

async function handleTripSubmit(e) {
  e.preventDefault();
  const id = document.getElementById('trip-modal-id').value;
  const isEdit = !!id;

  const payload = {
    name: document.getElementById('trip-name-input').value.trim(),
    hijri_date: document.getElementById('trip-hijri-input').value.trim(),
    gregorian_date: document.getElementById('trip-gregorian-input').value.trim(),
    hotel_name: document.getElementById('trip-hotel-input').value.trim(),
    bus_number: document.getElementById('trip-bus-input').value.trim(),
    supervisor_name: document.getElementById('trip-supervisor-input').value.trim(),
    driver_name: document.getElementById('trip-driver-input').value.trim(),
    driver_phone: document.getElementById('trip-driver-phone-input').value.trim(),
    description: document.getElementById('trip-desc-input').value.trim()
  };

  try {
    let res;
    if (isEdit) {
      res = await fetch(`${API_BASE}/trips/${id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
    } else {
      res = await fetch(`${API_BASE}/trips`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
    }

    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || 'فشل حفظ الرحلة');

    showToast(data.message, 'success');
    closeTripModal();
    await loadTrips();
    if (!isEdit && data.id) state.activeTripId = data.id;
    if (state.currentView === 'trips') renderTripsGrid();
    if (state.currentView === 'archive') renderArchiveGrid();
    if (state.currentView === 'dashboard') renderDashboard();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function deleteTripConfirm(tripId) {
  const trip = state.trips.find(t => t.id === tripId);
  if (!trip) return;

  const ok = confirm(`هل أنت متأكد من رغبتك في حذف (${trip.name})؟\nتحذير: سيتم حذف جميع الركاب والبطاقات المسجلة ضمن هذه الرحلة.`);
  if (!ok) return;

  try {
    const res = await fetch(`${API_BASE}/trips/${tripId}`, { method: 'DELETE' });
    const data = await res.json();
    if (res.ok) {
      showToast(data.message, 'success');
      await loadTrips();
      await loadCustomers();
      if (state.activeTripId === tripId) {
        state.activeTripId = state.trips[0]?.id || null;
      }
      if (state.currentView === 'trips') renderTripsGrid();
      if (state.currentView === 'archive') renderArchiveGrid();
      if (state.currentView === 'dashboard') renderDashboard();
    }
  } catch (err) {
    showToast('فشل حذف الرحلة', 'error');
  }
}

function renderTripsGrid() {
  const grid = document.getElementById('trips-cards-grid');
  if (!grid) return;

  const activeTrips = state.trips.filter(t => t.status === 'active' || !t.status);
  const archivedTrips = state.trips.filter(t => t.status === 'archived');

  // Update badges
  const countBadge = document.getElementById('archive-count-badge');
  if (countBadge) {
    countBadge.textContent = archivedTrips.length;
    countBadge.classList.toggle('hidden', archivedTrips.length === 0);
  }
  const tripBadge = document.getElementById('trips-archived-count-badge');
  if (tripBadge) tripBadge.textContent = archivedTrips.length;

  grid.innerHTML = '';
  if (activeTrips.length === 0) {
    grid.innerHTML = `
      <div class="col-span-3 text-center py-12 bg-white rounded-3xl border border-slate-200 p-8 space-y-3">
        <div class="w-14 h-14 rounded-full bg-slate-100 text-slate-400 flex items-center justify-center text-xl mx-auto">
          <i class="fa-solid fa-route"></i>
        </div>
        <h3 class="text-base font-bold text-slate-700">لا توجد رحلات نشطة حالياً</h3>
        <p class="text-xs text-slate-400 max-w-sm mx-auto">
          جميع الرحلات الحالية مؤرشفة أو لم يتم تسجيل رحلة نشطة بعد.
        </p>
        <div class="flex items-center justify-center gap-2 pt-2">
          <button onclick="openNewTripModal()" class="px-4 py-2 bg-brand-600 hover:bg-brand-700 text-white rounded-xl text-xs font-bold transition">
            إضافة رحلة جديدة
          </button>
          ${archivedTrips.length > 0 ? `
          <button onclick="navigate('archive')" class="px-4 py-2 bg-amber-500 hover:bg-amber-600 text-white rounded-xl text-xs font-bold transition">
            عرض أرشيف الرحلات (${archivedTrips.length})
          </button>
          ` : ''}
        </div>
      </div>
    `;
    return;
  }

  activeTrips.forEach(t => {
    const card = document.createElement('div');
    card.className = 'bg-white rounded-3xl border border-slate-200 shadow-sm hover:shadow-md transition p-5 flex flex-col justify-between';
    
    card.innerHTML = `
      <div>
        <div class="flex items-center justify-between gap-2 mb-3">
          <span class="px-2.5 py-1 rounded-full text-xs font-bold bg-emerald-100 text-emerald-800">
            نشطة وجارية
          </span>
          <span class="text-xs font-bold text-slate-400 font-mono">#TRIP-${t.id}</span>
        </div>

        <h3 class="text-base font-black text-navy-900 mb-1">${t.name}</h3>
        <p class="text-xs text-slate-500 mb-3 flex items-center gap-1.5">
          <i class="fa-solid fa-calendar-days text-brand-600"></i>
          <span>${t.hijri_date}</span>
        </p>

        <div class="bg-slate-50 rounded-2xl p-3 mb-4 space-y-2 text-xs">
          <div class="flex justify-between">
            <span class="text-slate-500 font-bold">فندق الإقامة:</span>
            <span class="font-bold text-slate-800">${t.hotel_name || 'غير محدد'}</span>
          </div>
          <div class="flex justify-between">
            <span class="text-slate-500 font-bold">إجمالي الركاب:</span>
            <span class="font-black text-navy-800">${t.total_customers || 0} عميل</span>
          </div>
          <div class="flex justify-between pt-1 border-t border-slate-200 text-[11px]">
            <span class="text-teal-700 font-bold">شقراء: ${t.shaqra_count || 0}</span>
            <span class="text-navy-700 font-bold">الدوادمي: ${t.dawadmi_count || 0}</span>
            <span class="text-rose-600 font-bold">عدم حضور: ${t.noshow_count || 0}</span>
          </div>
        </div>
      </div>

      <div class="pt-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2 text-xs">
        <div class="flex flex-wrap items-center gap-1">
          <button onclick="openTripManifestView(${t.id})" title="كشف المشرف الرسمي" class="px-2.5 py-1.5 bg-brand-50 hover:bg-brand-100 text-brand-700 font-bold rounded-lg transition flex items-center gap-1">
            <i class="fa-solid fa-file-signature"></i>
            <span>الكشف</span>
          </button>
          <button onclick="openTripCardsView(${t.id})" title="بطاقات الرحلة وحفظها دفعة واحدة" class="px-2.5 py-1.5 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 font-bold rounded-lg transition flex items-center gap-1">
            <i class="fa-solid fa-id-card"></i>
            <span>البطاقات</span>
          </button>
          <button onclick="openBulkWhatsAppModalForTrip(${t.id})" title="إرسال واتساب جماعي لعملاء هذه الرحلة" class="px-2.5 py-1.5 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 font-bold rounded-lg transition flex items-center gap-1">
            <i class="fa-brands fa-whatsapp"></i>
            <span>واتساب جماعي</span>
          </button>
          <button onclick="archiveTripPrompt(${t.id})" title="نقل إلى الأرشيف" class="px-2.5 py-1.5 bg-amber-50 hover:bg-amber-100 text-amber-800 font-bold rounded-lg transition flex items-center gap-1">
            <i class="fa-solid fa-box-archive text-amber-600"></i>
            <span>أرشفة</span>
          </button>
        </div>

        <div class="flex items-center gap-1">
          <button onclick="openEditTripModal(${t.id})" title="تعديل" class="p-1.5 text-slate-500 hover:text-brand-600 hover:bg-slate-100 rounded-lg transition">
            <i class="fa-solid fa-pen"></i>
          </button>
          <button onclick="deleteTripConfirm(${t.id})" title="حذف" class="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition">
            <i class="fa-solid fa-trash"></i>
          </button>
        </div>
      </div>
    `;

    grid.appendChild(card);
  });
}

async function archiveTripPrompt(tripId) {
  const trip = state.trips.find(t => t.id === tripId);
  if (!trip) return;

  const ok = confirm(`هل ترغب في حفظ (${trip.name}) في أرشيف الرحلات؟\nيمكنك دائماً استعراض كشوفاتها وبطاقاتها أو استعادتها في أي وقت.`);
  if (!ok) return;

  try {
    const res = await fetch(`${API_BASE}/trips/${tripId}/archive`, { method: 'POST' });
    const data = await res.json();
    if (res.ok) {
      showToast(data.message, 'success');
      await loadTrips();
      renderTripsGrid();
      if (state.currentView === 'archive') renderArchiveGrid();
      if (state.currentView === 'dashboard') renderDashboard();
    } else {
      throw new Error(data.detail || 'فشل نقل الرحلة للأرشيف');
    }
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function restoreTripPrompt(tripId) {
  const trip = state.trips.find(t => t.id === tripId);
  if (!trip) return;

  const ok = confirm(`هل ترغب في استعادة (${trip.name}) إلى قائمة الرحلات النشطة؟`);
  if (!ok) return;

  try {
    const res = await fetch(`${API_BASE}/trips/${tripId}/restore`, { method: 'POST' });
    const data = await res.json();
    if (res.ok) {
      showToast(data.message, 'success');
      await loadTrips();
      renderArchiveGrid();
      if (state.currentView === 'trips') renderTripsGrid();
      if (state.currentView === 'dashboard') renderDashboard();
    } else {
      throw new Error(data.detail || 'فشل استعادة الرحلة');
    }
  } catch (err) {
    showToast(err.message, 'error');
  }
}

function renderArchiveView() {
  renderArchiveGrid();
}

function renderArchiveGrid() {
  const grid = document.getElementById('archive-cards-grid');
  if (!grid) return;

  const searchQuery = document.getElementById('archive-search-input')?.value.trim().toLowerCase() || '';
  let archivedTrips = state.trips.filter(t => t.status === 'archived');

  if (searchQuery) {
    archivedTrips = archivedTrips.filter(t => 
      (t.name && t.name.toLowerCase().includes(searchQuery)) ||
      (t.hijri_date && t.hijri_date.toLowerCase().includes(searchQuery)) ||
      (t.hotel_name && t.hotel_name.toLowerCase().includes(searchQuery))
    );
  }

  // Update badges
  const countBadge = document.getElementById('archive-count-badge');
  const allArchived = state.trips.filter(t => t.status === 'archived');
  if (countBadge) {
    countBadge.textContent = allArchived.length;
    countBadge.classList.toggle('hidden', allArchived.length === 0);
  }
  const tripBadge = document.getElementById('trips-archived-count-badge');
  if (tripBadge) tripBadge.textContent = allArchived.length;

  grid.innerHTML = '';
  if (archivedTrips.length === 0) {
    grid.innerHTML = `
      <div class="col-span-3 text-center py-16 bg-white rounded-3xl border border-slate-200 p-8 space-y-3">
        <div class="w-16 h-16 rounded-full bg-amber-50 text-amber-600 flex items-center justify-center text-2xl mx-auto shadow-inner">
          <i class="fa-solid fa-box-archive"></i>
        </div>
        <h3 class="text-base font-black text-slate-800">
          ${searchQuery ? 'لا توجد نتائج مطابقة لبحثك في الأرشيف' : 'أرشيف الرحلات فارغ حالياً'}
        </h3>
        <p class="text-xs text-slate-500 max-w-sm mx-auto">
          ${searchQuery ? 'جرب البحث بكلمة أخرى أو اسم رحلة مختلف.' : 'عند اكتمال أو انتهاء أي رحلة، يمكنك نقلها إلى الأرشيف من صفحة إدارة الرحلات بالضغط على زر (أرشفة) لتظهر هنا دائماً بكافة بياناتها وركابها.'}
        </p>
        ${!searchQuery ? `
        <button onclick="navigate('trips')" class="px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white rounded-xl text-xs font-bold transition shadow">
          الذهاب إلى إدارة الرحلات
        </button>
        ` : ''}
      </div>
    `;
    return;
  }

  archivedTrips.forEach(t => {
    const card = document.createElement('div');
    card.className = 'bg-white rounded-3xl border border-amber-200/80 shadow-sm hover:shadow-md transition p-5 flex flex-col justify-between relative overflow-hidden';
    
    card.innerHTML = `
      <div>
        <div class="flex items-center justify-between gap-2 mb-3">
          <span class="px-2.5 py-1 rounded-full text-xs font-black bg-amber-100 text-amber-900 flex items-center gap-1.5">
            <i class="fa-solid fa-box-archive text-amber-600"></i>
            <span>مؤرشفة ومحفوظة</span>
          </span>
          <span class="text-xs font-bold text-slate-400 font-mono">#TRIP-${t.id}</span>
        </div>

        <h3 class="text-base font-black text-navy-900 mb-1">${t.name}</h3>
        <p class="text-xs text-slate-500 mb-3 flex items-center gap-1.5">
          <i class="fa-solid fa-calendar-days text-amber-600"></i>
          <span>${t.hijri_date}</span>
        </p>

        <div class="bg-amber-50/50 rounded-2xl p-3 mb-4 space-y-2 text-xs border border-amber-100/60">
          <div class="flex justify-between">
            <span class="text-slate-500 font-bold">فندق الإقامة:</span>
            <span class="font-bold text-slate-800">${t.hotel_name || 'غير محدد'}</span>
          </div>
          <div class="flex justify-between">
            <span class="text-slate-500 font-bold">إجمالي الركاب:</span>
            <span class="font-black text-navy-800">${t.total_customers || 0} عميل</span>
          </div>
          <div class="flex justify-between pt-1 border-t border-amber-200/40 text-[11px]">
            <span class="text-teal-700 font-bold">شقراء: ${t.shaqra_count || 0}</span>
            <span class="text-navy-700 font-bold">الدوادمي: ${t.dawadmi_count || 0}</span>
            <span class="text-rose-600 font-bold">عدم حضور: ${t.noshow_count || 0}</span>
          </div>
        </div>
      </div>

      <div class="pt-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2 text-xs">
        <div class="flex flex-wrap items-center gap-1">
          <button onclick="openTripManifestView(${t.id})" title="كشف المشرف الرسمي" class="px-2.5 py-1.5 bg-brand-50 hover:bg-brand-100 text-brand-700 font-bold rounded-lg transition flex items-center gap-1">
            <i class="fa-solid fa-file-signature"></i>
            <span>الكشف</span>
          </button>
          <button onclick="openTripCardsView(${t.id})" title="بطاقات الرحلة" class="px-2.5 py-1.5 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 font-bold rounded-lg transition flex items-center gap-1">
            <i class="fa-solid fa-id-card"></i>
            <span>البطاقات</span>
          </button>
          <button onclick="downloadTripVCF(${t.id})" title="حفظ جهات الاتصال VCF" class="px-2 py-1.5 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 font-bold rounded-lg transition">
            <i class="fa-solid fa-address-book"></i>
          </button>
        </div>

        <div class="flex items-center gap-1">
          <button onclick="restoreTripPrompt(${t.id})" title="استعادة للرحلات النشطة" class="px-2.5 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white font-bold rounded-lg transition flex items-center gap-1 shadow-sm">
            <i class="fa-solid fa-rotate-left"></i>
            <span>استعادة</span>
          </button>
          <button onclick="deleteTripConfirm(${t.id})" title="حذف نهائي" class="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition">
            <i class="fa-solid fa-trash"></i>
          </button>
        </div>
      </div>
    `;

    grid.appendChild(card);
  });
}

function openTripManifestView(tripId) {
  state.activeTripId = tripId;
  navigate('manifest');
}

function openTripCardsView(tripId) {
  state.activeTripId = tripId;
  navigate('cards');
}

// ==================== DASHBOARD RENDERING ==================== //

async function renderDashboard() {
  try {
    // Phase 1: Immediate instant render from state in memory
    const activeTrips = state.trips.filter(t => t.status === 'active' || !t.status);
    const archivedTrips = state.trips.filter(t => t.status === 'archived');

    const totalCustomersCount = state.customers.length;
    const shaqraCount = state.customers.filter(c => (c.pickup_point || '').includes('شقراء')).length;
    const dawadmiCount = state.customers.filter(c => (c.pickup_point || '').includes('الدوادمي')).length;
    const confirmedCount = state.customers.filter(c => c.status === 'مؤكد').length;
    const noshowCount = state.customers.filter(c => c.status === 'عدم الحضور').length;

    const tot = totalCustomersCount || 1;
    const shaqPct = Math.round((shaqraCount / tot) * 100);
    const dawPct = Math.round((dawadmiCount / tot) * 100);

    safeSetText('stat-total-customers', totalCustomersCount);
    safeSetText('stat-shaqra-customers', shaqraCount);
    safeSetText('stat-dawadmi-customers', dawadmiCount);
    safeSetText('stat-total-trips', activeTrips.length);
    safeSetText('stat-confirmed-customers', confirmedCount);
    safeSetText('stat-noshow-customers', `${noshowCount} عدم حضور`);
    safeSetText('stat-shaqra-pct', `${shaqPct}% من الإجمالي`);
    safeSetText('stat-dawadmi-pct', `${dawPct}% من الإجمالي`);

    const subtextEl = document.getElementById('stat-trips-subtext');
    if (subtextEl) {
      if (archivedTrips.length > 0) {
        subtextEl.textContent = `رحلات نشطة (${archivedTrips.length} بالأرشيف)`;
      } else {
        subtextEl.textContent = 'رحلات نشطة ومتاحة';
      }
    }

    // Featured Active Trip
    const activeTrip = state.trips.find(t => t.id === state.activeTripId)
      || state.trips.find(t => (t.total_customers || 0) > 0)
      || state.trips[0];

    const heroBox = document.getElementById('dash-active-trip-card');
    if (heroBox && activeTrip) {
      const tripTot = activeTrip.total_customers || 1;
      const tShaqPct = Math.round(((activeTrip.shaqra_count || 0) / tripTot) * 100);
      const tDawPct = Math.round(((activeTrip.dawadmi_count || 0) / tripTot) * 100);

      heroBox.innerHTML = `
        <div class="flex flex-col lg:flex-row items-start lg:items-center justify-between gap-4 pb-4 border-b border-slate-100">
          <div>
            <div class="flex items-center gap-2 mb-1">
              <span class="bg-brand-100 text-brand-800 text-xs px-3 py-0.5 rounded-full font-bold">الرحلة المحددة حالياً</span>
              <span class="text-xs text-slate-400 font-semibold">${activeTrip.hijri_date || ''}</span>
            </div>
            <h3 class="text-xl sm:text-2xl font-black text-navy-900">${activeTrip.name}</h3>
            <p class="text-xs text-slate-600 mt-1 flex items-center gap-2">
              <span><i class="fa-solid fa-hotel text-amber-600"></i> ${activeTrip.hotel_name || 'فندق مكة'}</span>
              <span>•</span>
              <span><i class="fa-solid fa-bus text-brand-600"></i> ${activeTrip.bus_number || 'حافلة VIP'}</span>
              <span>•</span>
              <span><i class="fa-solid fa-user-tie text-slate-500"></i> مشرف الرحلة: ${activeTrip.supervisor_name || 'مشرف'}</span>
            </p>
          </div>

          <div class="flex flex-wrap items-center gap-2">
            <button onclick="openTripManifestView(${activeTrip.id})" class="px-4 py-2 bg-navy-800 hover:bg-navy-900 text-white rounded-xl text-xs font-bold shadow transition flex items-center gap-1.5">
              <i class="fa-solid fa-file-signature"></i>
              <span>عرض كشف المشرف</span>
            </button>
            <button onclick="openTripCardsView(${activeTrip.id})" class="px-4 py-2 bg-brand-600 hover:bg-brand-700 text-white rounded-xl text-xs font-bold shadow transition flex items-center gap-1.5">
              <i class="fa-solid fa-id-card"></i>
              <span>إصدار البطاقات</span>
            </button>
            <button onclick="downloadTripVCF(${activeTrip.id})" class="px-3 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold shadow transition flex items-center gap-1.5" title="حفظ جميع أرقام ركاب هذه الرحلة في جوالك">
              <i class="fa-solid fa-address-book"></i>
              <span>تصدير VCF</span>
            </button>
          </div>
        </div>

        <div class="grid grid-cols-1 sm:grid-cols-4 gap-4 mt-4 text-xs">
          <div class="bg-slate-50 p-3 rounded-2xl border border-slate-200">
            <span class="text-slate-500 font-bold block">إجمالي ركاب الرحلة</span>
            <span class="text-xl font-black text-slate-900">${activeTrip.total_customers || 0} راكب</span>
          </div>
          <div class="bg-teal-50 p-3 rounded-2xl border border-teal-200">
            <span class="text-teal-700 font-bold block">ركاب نقطة شقراء</span>
            <span class="text-xl font-black text-teal-900">${activeTrip.shaqra_count || 0} (${tShaqPct}%)</span>
          </div>
          <div class="bg-indigo-50 p-3 rounded-2xl border border-indigo-200">
            <span class="text-navy-700 font-bold block">ركاب نقطة الدوادمي</span>
            <span class="text-xl font-black text-navy-900">${activeTrip.dawadmi_count || 0} (${tDawPct}%)</span>
          </div>
          <div class="bg-rose-50 p-3 rounded-2xl border border-rose-200">
            <span class="text-rose-700 font-bold block">حالات عدم الحضور</span>
            <span class="text-xl font-black text-rose-800">${activeTrip.noshow_count || 0}</span>
          </div>
        </div>
      `;
    } else if (heroBox && state.trips.length === 0) {
      heroBox.innerHTML = `
        <div class="text-center py-6">
          <p class="text-slate-500 font-bold mb-2">لا توجد رحلات مسجلة حتى الآن</p>
          <button onclick="openNewTripModal()" class="px-4 py-2 bg-brand-600 text-white rounded-xl text-xs font-bold shadow">
            + إضافة رحلة جديدة الآن
          </button>
        </div>
      `;
    }

    // Trips Table
    const tbody = document.getElementById('dash-trips-tbody');
    if (tbody) {
      tbody.innerHTML = '';
      if (state.trips.length === 0) {
        tbody.innerHTML = `<tr><td colspan="8" class="text-center py-6 text-slate-400 font-bold">لا توجد رحلات مسجلة</td></tr>`;
      } else {
        state.trips.slice(0, 5).forEach(t => {
          const tr = document.createElement('tr');
          tr.innerHTML = `
            <td class="font-bold text-navy-900">${t.name}</td>
            <td class="text-slate-600">${t.hijri_date || '-'}</td>
            <td class="text-slate-600">${t.hotel_name || '-'}</td>
            <td class="font-black text-slate-800">${t.total_customers || 0}</td>
            <td><span class="px-2 py-0.5 rounded-full text-xs font-bold badge-shaqra">${t.shaqra_count || 0}</span></td>
            <td><span class="px-2 py-0.5 rounded-full text-xs font-bold badge-dawadmi">${t.dawadmi_count || 0}</span></td>
            <td>
              <span class="px-2.5 py-0.5 rounded-full text-[11px] font-bold ${t.status === 'active' ? 'badge-confirmed' : 'badge-cancelled'}">
                ${t.status === 'active' ? 'نشطة' : 'مؤرشفة'}
              </span>
            </td>
            <td class="text-center">
              <div class="inline-flex items-center gap-1">
                <button onclick="openTripManifestView(${t.id})" class="px-2 py-1 bg-brand-50 hover:bg-brand-100 text-brand-700 rounded text-xs font-bold transition">الكشف</button>
                <button onclick="openTripCardsView(${t.id})" class="px-2 py-1 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 rounded text-xs font-bold transition">البطاقات</button>
                <button onclick="downloadTripVCF(${t.id})" class="px-2 py-1 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 rounded text-xs font-bold transition" title="حفظ بالجوال">VCF</button>
              </div>
            </td>
          `;
          tbody.appendChild(tr);
        });
      }
    }

    // Phase 2: Background refresh from /api/stats to sync exact server stats
    fetch(`${API_BASE}/stats`)
      .then(res => res.ok ? res.json() : null)
      .then(stats => {
        if (!stats) return;
        safeSetText('stat-total-customers', stats.total_customers || 0);
        safeSetText('stat-shaqra-customers', stats.shaqra_customers || 0);
        safeSetText('stat-dawadmi-customers', stats.dawadmi_customers || 0);
        safeSetText('stat-total-trips', stats.total_trips || 0);
        safeSetText('stat-confirmed-customers', stats.confirmed_customers || 0);
        safeSetText('stat-noshow-customers', `${stats.noshow_customers || 0} عدم حضور`);

        const tot = stats.total_customers || 1;
        const shaqPct = Math.round(((stats.shaqra_customers || 0) / tot) * 100);
        const dawPct = Math.round(((stats.dawadmi_customers || 0) / tot) * 100);
        safeSetText('stat-shaqra-pct', `${shaqPct}% من الإجمالي`);
        safeSetText('stat-dawadmi-pct', `${dawPct}% من الإجمالي`);
      })
      .catch(e => console.warn('Background stats sync non-critical warning:', e));

  } catch (err) {
    console.error('Failed to render dashboard', err);
  }
}

// ==================== CUSTOMERS DATABASE & SEARCH ==================== //

async function loadCustomers() {
  try {
    const res = await fetch(`${API_BASE}/customers?limit=1000`);
    if (res.ok) {
      state.customers = await res.json();
      state.filteredCustomers = [...state.customers];
      updateStatusCounts();
    }
  } catch (err) {
    console.error('Failed to load customers', err);
  }
}

function updateStatusCounts() {
  const all = state.customers.length;
  const conf = state.customers.filter(c => c.status === 'مؤكد').length;
  const reg = state.customers.filter(c => c.status === 'مسجل').length;
  const noshow = state.customers.filter(c => c.status === 'عدم الحضور').length;
  const canc = state.customers.filter(c => c.status === 'ملغي').length;

  if (document.getElementById('count-all')) document.getElementById('count-all').textContent = all;
  if (document.getElementById('count-confirmed')) document.getElementById('count-confirmed').textContent = conf;
  if (document.getElementById('count-registered')) document.getElementById('count-registered').textContent = reg;
  if (document.getElementById('count-noshow')) document.getElementById('count-noshow').textContent = noshow;
  if (document.getElementById('count-cancelled')) document.getElementById('count-cancelled').textContent = canc;
}

let searchTimer;
function debounceFilterCustomers() {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    filterCustomers();
  }, 200);
}

function setStatusFilter(status) {
  state.currentStatusFilter = status;
  
  document.querySelectorAll('.status-filter-btn').forEach(btn => {
    btn.classList.remove('active', 'bg-slate-800', 'text-white');
    btn.classList.add('bg-slate-100');
  });

  const map = {
    'الكل': 'filter-status-all',
    'مؤكد': 'filter-status-confirmed',
    'مسجل': 'filter-status-registered',
    'عدم الحضور': 'filter-status-noshow',
    'ملغي': 'filter-status-cancelled'
  };

  const activeBtn = document.getElementById(map[status]);
  if (activeBtn) {
    activeBtn.classList.add('active', 'bg-slate-800', 'text-white');
    activeBtn.classList.remove('bg-slate-100');
  }

  filterCustomers();
}

function filterCustomers() {
  const query = (document.getElementById('cust-search-input')?.value || '').trim().toLowerCase();
  const tripFilter = document.getElementById('cust-filter-trip')?.value || '';
  const pickupFilter = document.getElementById('cust-filter-pickup')?.value || 'الكل';
  const statusFilter = state.currentStatusFilter;

  state.filteredCustomers = state.customers.filter(c => {
    if (query) {
      const matchName = (c.full_name || '').toLowerCase().includes(query);
      const matchId = (c.national_id || '').includes(query);
      const matchPhone = (c.phone || '').includes(query);
      const matchSeat = (c.seat_number || '').includes(query);
      const matchCard = (c.card_number || '').toLowerCase().includes(query);
      const matchTrip = (c.trip_name || '').toLowerCase().includes(query);
      if (!matchName && !matchId && !matchPhone && !matchSeat && !matchCard && !matchTrip) return false;
    }

    if (tripFilter && c.trip_id != tripFilter) return false;

    if (pickupFilter && pickupFilter !== 'الكل') {
      if (!c.pickup_point.includes(pickupFilter)) return false;
    }

    if (statusFilter && statusFilter !== 'الكل') {
      if (c.status !== statusFilter) return false;
    }

    return true;
  });

  renderCustomersTable();
}

let selectedCustomerIdsInTable = new Set();

function toggleSelectAllCustomers(isChecked) {
  selectedCustomerIdsInTable.clear();
  if (isChecked) {
    state.filteredCustomers.forEach(c => selectedCustomerIdsInTable.add(c.id));
  }
  document.querySelectorAll('.cust-row-check').forEach(cb => {
    cb.checked = isChecked;
  });
}

function onCustomerRowCheckboxChange(custId, isChecked) {
  if (isChecked) {
    selectedCustomerIdsInTable.add(custId);
  } else {
    selectedCustomerIdsInTable.delete(custId);
  }
  const masterCb = document.getElementById('cust-select-all-check');
  if (masterCb) {
    masterCb.checked = state.filteredCustomers.length > 0 && state.filteredCustomers.every(c => selectedCustomerIdsInTable.has(c.id));
  }
}

function renderCustomersTable() {
  const tbody = document.getElementById('customers-tbody');
  const counter = document.getElementById('cust-table-counter');
  if (!tbody) return;

  tbody.innerHTML = '';
  if (counter) counter.textContent = `إجمالي المعروض: ${state.filteredCustomers.length} عميل (من أصل ${state.customers.length})`;

  if (state.filteredCustomers.length === 0) {
    tbody.innerHTML = `<tr><td colspan="12" class="text-center py-12 text-slate-400 font-bold">لا توجد نتائج مطابقة لبحثك</td></tr>`;
    return;
  }

  state.filteredCustomers.forEach((c, idx) => {
    const isShaqra = c.pickup_point.includes('شقراء');
    const isNoShow = c.status === 'عدم الحضور';

    let waPhone = c.phone.replace(/\D/g, '');
    if (waPhone.startsWith('05')) waPhone = '966' + waPhone.substring(1);
    else if (waPhone.startsWith('5')) waPhone = '966' + waPhone;

    const defaultMsg = state.settings.whatsapp_template || "السلام عليكم ورحمة الله وبركاته، معك مشرف رحلة [{trip_name}] من المنفذ المثالي. نود الاطمئنان والتأكيد على موعد انطلاق الرحلة من نقطة {pickup_point}.";
    const customMsg = encodeURIComponent(defaultMsg.replace('{trip_name}', c.trip_name || '').replace('{pickup_point}', c.pickup_point || ''));
    const waLink = `https://wa.me/${waPhone}?text=${customMsg}`;
    const callLink = `tel:${c.phone}`;

    const tr = document.createElement('tr');
    if (isNoShow) tr.classList.add('bg-rose-50/50');
    const isRowChecked = selectedCustomerIdsInTable.has(c.id);

    tr.innerHTML = `
      <td class="text-center no-print">
        <input type="checkbox" class="cust-row-check w-4 h-4 rounded text-emerald-600 focus:ring-emerald-500 cursor-pointer"
          ${isRowChecked ? 'checked' : ''} onchange="onCustomerRowCheckboxChange(${c.id}, this.checked)">
      </td>
      <td class="text-slate-400 font-mono text-xs">${idx + 1}</td>
      <td>
        <span onclick="openCustomerCard(${c.id})" class="clickable-name" title="اضغط لعرض وتحميل بطاقة العميل">
          ${c.full_name}
        </span>
      </td>
      <td class="text-slate-600 font-mono text-xs">${c.national_id || '-'}</td>
      <td class="font-mono font-bold text-slate-800 text-xs">${c.phone}</td>
      <td>
        <span class="px-2.5 py-0.5 rounded-full text-xs font-bold ${isShaqra ? 'badge-shaqra' : 'badge-dawadmi'}">
          ${c.pickup_point}
        </span>
      </td>
      <td class="font-black text-navy-900 text-sm text-center">${c.seat_number || '-'}</td>
      <td class="text-xs text-slate-600">${c.hotel_name ? (c.room_number ? `${c.hotel_name} (${c.room_number})` : c.hotel_name) : '-'}</td>
      <td class="text-xs text-slate-700 font-medium">${c.trip_name}</td>
      <td>
        <select onchange="quickUpdateCustomerStatus(${c.id}, this.value)" class="text-xs font-bold py-1 px-2 rounded-lg border focus:outline-none ${getStatusSelectClass(c.status)}">
          <option value="مؤكد" ${c.status === 'مؤكد' ? 'selected' : ''}>مؤكد</option>
          <option value="مسجل" ${c.status === 'مسجل' ? 'selected' : ''}>مسجل</option>
          <option value="عدم الحضور" ${c.status === 'عدم الحضور' ? 'selected' : ''}>عدم الحضور ⚠️</option>
          <option value="ملغي" ${c.status === 'ملغي' ? 'selected' : ''}>ملغي</option>
        </select>
      </td>
      <td class="font-bold text-teal-800 text-xs text-center font-mono">
        <span class="bg-teal-50 border border-teal-200 px-2 py-1 rounded-lg">${formatTicketPriceDisplay(c.ticket_price)}</span>
      </td>
      <td class="text-center">
        <div class="inline-flex items-center gap-1.5">
          <button onclick="openWhatsAppModal(${c.id})" title="مراسلة العميل عبر الواتساب (اختيار الصيغة)"
            class="p-1.5 ${isNoShow ? 'bg-emerald-600 text-white animate-bounce' : 'bg-emerald-50 text-emerald-700 hover:bg-emerald-600 hover:text-white'} rounded-lg transition text-xs flex items-center justify-center">
            <i class="fa-brands fa-whatsapp text-sm"></i>
          </button>

          <a href="${callLink}" title="اتصال هاتفي مباشر بالعميل"
            class="p-1.5 ${isNoShow ? 'bg-blue-600 text-white' : 'bg-blue-50 text-blue-700 hover:bg-blue-600 hover:text-white'} rounded-lg transition text-xs flex items-center justify-center">
            <i class="fa-solid fa-phone text-xs"></i>
          </a>

          <button onclick="openCustomerCard(${c.id})" title="عرض وتحميل بطاقة الراكب"
            class="p-1.5 bg-teal-50 text-teal-700 hover:bg-teal-600 hover:text-white rounded-lg transition text-xs">
            <i class="fa-solid fa-id-card"></i>
          </button>

          <button onclick="openEditCustomerModal(${c.id})" title="تعديل"
            class="p-1.5 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-lg transition text-xs">
            <i class="fa-solid fa-pen"></i>
          </button>

          <button onclick="deleteCustomerConfirm(${c.id})" title="حذف"
            class="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition text-xs">
            <i class="fa-solid fa-trash"></i>
          </button>
        </div>
      </td>
    `;
    tbody.appendChild(tr);
  });
}

function getStatusSelectClass(status) {
  if (status === 'مؤكد') return 'bg-emerald-50 text-emerald-800 border-emerald-200';
  if (status === 'مسجل') return 'bg-amber-50 text-amber-800 border-amber-200';
  if (status === 'عدم الحضور') return 'bg-rose-100 text-rose-800 border-rose-300 font-black';
  return 'bg-slate-100 text-slate-600 border-slate-200';
}

async function quickUpdateCustomerStatus(id, newStatus) {
  try {
    const res = await fetch(`${API_BASE}/customers/${id}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: newStatus })
    });
    if (res.ok) {
      const cust = state.customers.find(c => c.id === id);
      if (cust) cust.status = newStatus;
      updateStatusCounts();
      renderCustomersTable();
      showToast(`تم تحديث حالة العميل إلى (${newStatus})`, 'success');
    }
  } catch (err) {
    showToast('فشل تحديث الحالة', 'error');
  }
}

function populateSeatSelect(selectId, selectedVal) {
  const sel = document.getElementById(selectId);
  if (!sel) return;
  let html = '<option value="">اختر (1 - 50)...</option>';
  for (let i = 1; i <= 50; i++) {
    const isSel = String(selectedVal) === String(i) ? 'selected' : '';
    html += `<option value="${i}" ${isSel}>مقعد ${i}</option>`;
  }
  sel.innerHTML = html;
}

function syncSeatFromSelect(selectId, inputId) {
  const sel = document.getElementById(selectId);
  const inp = document.getElementById(inputId);
  if (sel && inp && sel.value) {
    inp.value = sel.value;
  }
}

function syncSeatFromInput(inputId, selectId) {
  const inp = document.getElementById(inputId);
  const sel = document.getElementById(selectId);
  if (sel && inp) {
    sel.value = inp.value;
  }
}

function normalizeTicketPrice(rawVal) {
  if (rawVal === null || rawVal === undefined) return '0';
  let s = String(rawVal).trim();
  if (!s) return '0';
  // Convert Eastern Arabic (٠-٩) and Persian (۰-۹) digits to Western digits
  s = s.replace(/[٠-٩]/g, d => String(d.charCodeAt(0) - 0x0660))
       .replace(/[۰-۹]/g, d => String(d.charCodeAt(0) - 0x06F0))
       .replace(/[٫،]/g, '.');
  // Strip currency words and thousands commas
  s = s.replace(/(ريال|ر\.?\s*س\.?|sar|sr)/gi, '').replace(/,/g, '').trim();
  if (!s) return '0';
  if (/^\d+\.0+$/.test(s)) s = s.split('.')[0];
  return s;
}

function formatTicketPriceDisplay(rawVal) {
  return `${normalizeTicketPrice(rawVal)} ريال`;
}

function openAddCustomerModal() {
  document.getElementById('cust-modal-id').value = '';
  document.getElementById('cust-modal-title').innerHTML = '<i class="fa-solid fa-user-plus"></i> تسجيل عميل جديد';
  
  const tripSel = document.getElementById('cust-modal-trip-select');
  if (tripSel && state.activeTripId) tripSel.value = state.activeTripId;

  document.getElementById('cust-modal-name').value = '';
  document.getElementById('cust-modal-phone').value = '';
  document.getElementById('cust-modal-idnum').value = '';
  document.getElementById('cust-modal-pickup').value = 'شقراء';
  populateSeatSelect('cust-modal-seat-select', '');
  document.getElementById('cust-modal-seat').value = '';
  document.getElementById('cust-modal-hotel').value = '';
  document.getElementById('cust-modal-room').value = '';
  if (document.getElementById('cust-modal-price')) document.getElementById('cust-modal-price').value = '150';
  document.getElementById('cust-modal-status').value = 'مؤكد';
  document.getElementById('cust-modal-notes').value = '';

  document.getElementById('customer-modal').classList.remove('hidden');
}

function openEditCustomerModal(id) {
  const cust = state.customers.find(c => c.id === id);
  if (!cust) return;

  document.getElementById('cust-modal-id').value = cust.id;
  document.getElementById('cust-modal-title').innerHTML = '<i class="fa-solid fa-pen-to-square"></i> تعديل بيانات العميل';
  document.getElementById('cust-modal-trip-select').value = cust.trip_id;
  document.getElementById('cust-modal-name').value = cust.full_name;
  document.getElementById('cust-modal-phone').value = cust.phone;
  document.getElementById('cust-modal-idnum').value = cust.national_id || '';
  document.getElementById('cust-modal-pickup').value = cust.pickup_point;
  populateSeatSelect('cust-modal-seat-select', cust.seat_number || '');
  document.getElementById('cust-modal-seat').value = cust.seat_number || '';
  document.getElementById('cust-modal-hotel').value = cust.hotel_name || '';
  document.getElementById('cust-modal-room').value = cust.room_number || '';
  if (document.getElementById('cust-modal-price')) document.getElementById('cust-modal-price').value = normalizeTicketPrice(cust.ticket_price);
  document.getElementById('cust-modal-status').value = cust.status;
  document.getElementById('cust-modal-notes').value = cust.notes || '';

  document.getElementById('customer-modal').classList.remove('hidden');
}

function closeCustomerModal() {
  document.getElementById('customer-modal').classList.add('hidden');
}

async function handleCustomerSubmit(e) {
  e.preventDefault();
  const id = document.getElementById('cust-modal-id').value;
  const isEdit = !!id;

  const payload = {
    trip_id: parseInt(document.getElementById('cust-modal-trip-select').value, 10),
    full_name: document.getElementById('cust-modal-name').value.trim(),
    phone: document.getElementById('cust-modal-phone').value.trim(),
    national_id: document.getElementById('cust-modal-idnum').value.trim(),
    pickup_point: document.getElementById('cust-modal-pickup').value.trim(),
    seat_number: document.getElementById('cust-modal-seat').value.trim(),
    hotel_name: document.getElementById('cust-modal-hotel').value.trim(),
    room_number: document.getElementById('cust-modal-room').value.trim(),
    ticket_price: normalizeTicketPrice(document.getElementById('cust-modal-price')?.value),
    status: document.getElementById('cust-modal-status').value,
    notes: document.getElementById('cust-modal-notes').value.trim()
  };

  try {
    let res;
    if (isEdit) {
      res = await fetch(`${API_BASE}/customers/${id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
    } else {
      res = await fetch(`${API_BASE}/customers`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
    }

    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || 'فشل حفظ بيانات العميل');

    showToast(data.message, 'success');
    closeCustomerModal();
    await loadCustomers();
    await loadTrips();
    filterCustomers();
    if (state.currentView === 'bus-supervisor') filterBusSupervisor();
    if (state.currentView === 'bulk-cards') renderBulkCards();
    if (state.currentView === 'dashboard') renderDashboard();
    if (state.currentView === 'manifest') renderSupervisorManifest(state.activeTripId || (state.trips[0]?.id));
    if (isEdit && state.selectedCustomerForCard && String(state.selectedCustomerForCard.id) === String(id)) {
      const updated = state.customers.find(c => String(c.id) === String(id));
      if (updated) {
        state.selectedCustomerForCard = updated;
        const priceEl = document.getElementById('card-ticket-price');
        if (priceEl) priceEl.textContent = formatTicketPriceDisplay(updated.ticket_price);
      }
    }
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function deleteCustomerConfirm(id) {
  const cust = state.customers.find(c => c.id === id);
  if (!cust) return;

  const ok = confirm(`هل أنت متأكد من رغبتك في حذف العميل (${cust.full_name})؟`);
  if (!ok) return;

  try {
    const res = await fetch(`${API_BASE}/customers/${id}`, { method: 'DELETE' });
    const data = await res.json();
    if (res.ok) {
      showToast(data.message, 'success');
      await loadCustomers();
      await loadTrips();
      filterCustomers();
    }
  } catch (err) {
    showToast('فشل حذف العميل', 'error');
  }
}

// ==================== PASSENGER TRIP CARD MODAL ==================== //

function openCustomerCard(customerId) {
  const cust = state.customers.find(c => c.id === customerId);
  if (!cust) return;

  state.selectedCustomerForCard = cust;

  document.getElementById('card-cust-name').textContent = cust.full_name;
  document.getElementById('card-trip-name').textContent = cust.trip_name;
  document.getElementById('card-trip-date').textContent = cust.trip_hijri_date || cust.registered_at;
  document.getElementById('card-pickup-point').textContent = cust.pickup_point;
  document.getElementById('card-seat-number').textContent = cust.seat_number || '1';
  document.getElementById('card-room-number').textContent = cust.room_number || '-';
  document.getElementById('card-hotel-name').textContent = cust.hotel_name || cust.trip_hotel || 'فندق أبراج مكة ميلينيوم';
  if (document.getElementById('card-nat-id')) document.getElementById('card-nat-id').textContent = cust.national_id || '-';
  if (document.getElementById('card-phone')) document.getElementById('card-phone').textContent = cust.phone;
  if (document.getElementById('card-ticket-price')) document.getElementById('card-ticket-price').textContent = formatTicketPriceDisplay(cust.ticket_price);

  document.getElementById('customer-card-modal').classList.remove('hidden');
}

function closeCustomerCardModal() {
  document.getElementById('customer-card-modal').classList.add('hidden');
}

async function downloadSingleCardImage() {
  const cardEl = document.getElementById('printable-card-element');
  if (!cardEl) return;

  showToast('جاري تحميل صورة البطاقة بجودة فائقة...', 'info');

  try {
    if (document.fonts) {
      await document.fonts.ready;
    }
    await new Promise(r => setTimeout(r, 150));

    const canvas = await html2canvas(cardEl, {
      scale: 3,
      useCORS: true,
      allowTaint: true,
      backgroundColor: '#ffffff',
      logging: false,
      onclone: (clonedDoc) => {
        const clonedCard = clonedDoc.getElementById('printable-card-element');
        if (clonedCard) {
          clonedCard.style.width = '440px';
          clonedCard.style.maxWidth = '440px';
          clonedCard.style.boxShadow = 'none';
          clonedCard.style.margin = '0 auto';
          
          // Badge alignment
          const badge = clonedCard.querySelector('.card-badge-pill');
          if (badge) {
            badge.style.display = 'inline-flex';
            badge.style.alignItems = 'center';
            badge.style.justifyContent = 'center';
            badge.style.height = '30px';
            badge.style.padding = '0 14px';
          }
          const badgeText = clonedCard.querySelector('.badge-text');
          if (badgeText) {
            badgeText.style.position = 'relative';
            badgeText.style.top = '-5px';
            badgeText.style.display = 'inline-block';
            badgeText.style.lineHeight = '1';
          }

          // Passenger Name Box alignment (Lift name away from bottom border line)
          const nameBox = clonedCard.querySelector('.card-name-box');
          if (nameBox) {
            nameBox.style.padding = '8px 14px 20px 14px';
            nameBox.style.boxSizing = 'border-box';
          }
          const nameLabel = clonedCard.querySelector('.card-name-label');
          if (nameLabel) {
            nameLabel.style.position = 'relative';
            nameLabel.style.top = '-3px';
            nameLabel.style.marginBottom = '2px';
            nameLabel.style.lineHeight = '1.1';
          }
          const custNameEl = clonedCard.querySelector('#card-cust-name') || clonedCard.querySelector('.card-name-text');
          if (custNameEl) {
            custNameEl.style.position = 'relative';
            custNameEl.style.top = '-8px';
            custNameEl.style.lineHeight = '1.1';
            custNameEl.style.display = 'block';
            custNameEl.style.textAlign = 'center';
          }
        }
      }
    });

    const imgData = canvas.toDataURL('image/png', 1.0);
    const link = document.createElement('a');
    const custName = state.selectedCustomerForCard?.full_name || 'العميل';
    link.download = `بطاقة_الراكب_${custName}.png`;
    link.href = imgData;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    showToast('تم تحميل صورة البطاقة بنجاح وبدقة فائقة', 'success');
  } catch (err) {
    console.error('Image download error:', err);
    showToast('حدث خطأ أثناء تحميل صورة البطاقة', 'error');
  }
}

async function downloadSingleCardPDF() {
  const cardEl = document.getElementById('printable-card-element');
  if (!cardEl) return;

  showToast('جاري توليد ملف PDF عالي الجودة للبطاقة...', 'info');

  try {
    if (document.fonts) {
      await document.fonts.ready;
    }
    await new Promise(r => setTimeout(r, 150));

    const canvas = await html2canvas(cardEl, {
      scale: 3,
      useCORS: true,
      allowTaint: true,
      backgroundColor: '#ffffff',
      logging: false,
      onclone: (clonedDoc) => {
        const clonedCard = clonedDoc.getElementById('printable-card-element');
        if (clonedCard) {
          clonedCard.style.width = '440px';
          clonedCard.style.maxWidth = '440px';
          clonedCard.style.boxShadow = 'none';
          clonedCard.style.margin = '0 auto';
          
          // Badge alignment
          const badge = clonedCard.querySelector('.card-badge-pill');
          if (badge) {
            badge.style.display = 'inline-flex';
            badge.style.alignItems = 'center';
            badge.style.justifyContent = 'center';
            badge.style.height = '30px';
            badge.style.padding = '0 14px';
          }
          const badgeText = clonedCard.querySelector('.badge-text');
          if (badgeText) {
            badgeText.style.position = 'relative';
            badgeText.style.top = '-5px';
            badgeText.style.display = 'inline-block';
            badgeText.style.lineHeight = '1';
          }

          // Passenger Name Box alignment (Lift name away from bottom border line)
          const nameBox = clonedCard.querySelector('.card-name-box');
          if (nameBox) {
            nameBox.style.padding = '8px 14px 20px 14px';
            nameBox.style.boxSizing = 'border-box';
          }
          const nameLabel = clonedCard.querySelector('.card-name-label');
          if (nameLabel) {
            nameLabel.style.position = 'relative';
            nameLabel.style.top = '-3px';
            nameLabel.style.marginBottom = '2px';
            nameLabel.style.lineHeight = '1.1';
          }
          const custNameEl = clonedCard.querySelector('#card-cust-name') || clonedCard.querySelector('.card-name-text');
          if (custNameEl) {
            custNameEl.style.position = 'relative';
            custNameEl.style.top = '-8px';
            custNameEl.style.lineHeight = '1.1';
            custNameEl.style.display = 'block';
            custNameEl.style.textAlign = 'center';
          }
        }
      }
    });

    const imgData = canvas.toDataURL('image/png', 1.0);
    const { jsPDF } = window.jspdf;
    
    // Preserve exact aspect ratio to prevent ANY stretching or distortion
    const cardWidthMm = 110;
    const cardHeightMm = (canvas.height * cardWidthMm) / canvas.width;
    const marginMm = 5;
    const pageWidthMm = cardWidthMm + (marginMm * 2);
    const pageHeightMm = cardHeightMm + (marginMm * 2);

    const pdf = new jsPDF({
      orientation: 'portrait',
      unit: 'mm',
      format: [pageWidthMm, pageHeightMm]
    });
    
    pdf.addImage(imgData, 'PNG', marginMm, marginMm, cardWidthMm, cardHeightMm);
    
    const custName = state.selectedCustomerForCard?.full_name || 'العميل';
    pdf.save(`بطاقة_الراكب_${custName}.pdf`);
    showToast('تم تحميل بطاقة العميل PDF بنجاح', 'success');
  } catch (err) {
    console.error('PDF error:', err);
    showToast('حدث خطأ أثناء تصدير PDF', 'error');
  }
}

function printSingleCard() {
  const cardEl = document.getElementById('printable-card-element');
  if (!cardEl) return;

  const cardHtml = cardEl.outerHTML;
  const printWin = window.open('', '_blank', 'width=680,height=900');
  if (!printWin) {
    window.print();
    return;
  }

  printWin.document.write(`
    <!DOCTYPE html>
    <html dir="rtl" lang="ar">
      <head>
        <meta charset="utf-8">
        <title>بطاقة راكب - ${state.selectedCustomerForCard?.full_name || ''}</title>
        <link rel="preconnect" href="https://fonts.googleapis.com">
        <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
        <link href="https://fonts.googleapis.com/css2?family=Tajawal:wght@400;500;700;800;900&display=swap" rel="stylesheet">
        <style>
          * {
            box-sizing: border-box !important;
            margin: 0;
            padding: 0;
            letter-spacing: 0px !important;
            word-spacing: 0px !important;
            font-family: 'Tajawal', 'Cairo', Tahoma, sans-serif !important;
          }
          body {
            margin: 0;
            padding: 20px;
            display: flex;
            justify-content: center;
            align-items: center;
            background: #ffffff;
            direction: rtl;
            text-align: right;
            -webkit-print-color-adjust: exact !important;
            print-color-adjust: exact !important;
          }
          .passenger-card {
            width: 440px !important;
            max-width: 440px !important;
            margin: 0 auto !important;
            border-radius: 28px !important;
            overflow: hidden !important;
            border: 3px solid #009ca6 !important;
            background: #ffffff !important;
            box-shadow: none !important;
            direction: rtl !important;
            text-align: right !important;
            box-sizing: border-box !important;
          }
          .passenger-card-header {
            background: linear-gradient(180deg, #009ca6 0%, #008791 100%) !important;
            color: #ffffff !important;
            padding: 16px 18px 18px 18px !important;
            width: 100% !important;
            box-sizing: border-box !important;
          }
          .card-header-top {
            display: flex !important;
            flex-direction: row !important;
            align-items: center !important;
            justify-content: space-between !important;
            gap: 12px !important;
            margin-bottom: 12px !important;
            width: 100% !important;
          }
          .card-logo-box {
            width: 52px !important;
            height: 52px !important;
            min-width: 52px !important;
            background: #ffffff !important;
            border-radius: 16px !important;
            padding: 4px !important;
            display: flex !important;
            align-items: center !important;
            justify-content: center !important;
            flex-shrink: 0 !important;
          }
          .card-logo-box img {
            max-height: 100% !important;
            max-width: 100% !important;
            object-fit: contain !important;
          }
          .card-title-box {
            flex: 1 1 auto !important;
            text-align: right !important;
          }
          .card-title-text {
            font-size: 15px !important;
            font-weight: 900 !important;
            color: #ffffff !important;
            margin: 0 !important;
            line-height: 1.3 !important;
          }
          .card-badge-box {
            flex-shrink: 0 !important;
            display: flex !important;
            align-items: center !important;
            justify-content: center !important;
          }
          .card-badge-pill {
            display: inline-flex !important;
            align-items: center !important;
            justify-content: center !important;
            background: rgba(0, 110, 118, 0.65) !important;
            color: #ffffff !important;
            font-size: 12.5px !important;
            font-weight: 800 !important;
            padding: 3px 14px 7px 14px !important;
            line-height: 1.1 !important;
            border-radius: 9999px !important;
            white-space: nowrap !important;
            border: 1.5px solid rgba(255, 255, 255, 0.5) !important;
          }
          .card-name-box {
            background: rgba(255, 255, 255, 0.16) !important;
            border-radius: 20px !important;
            padding: 8px 14px 16px 14px !important;
            text-align: center !important;
            border: 1px solid rgba(255, 255, 255, 0.22) !important;
            width: 100% !important;
            box-sizing: border-box !important;
            display: flex !important;
            flex-direction: column !important;
            align-items: center !important;
            justify-content: center !important;
          }
          .card-name-label {
            font-size: 11.5px !important;
            font-weight: 700 !important;
            color: #ccfbf1 !important;
            display: block !important;
            margin-bottom: 2px !important;
            line-height: 1.1 !important;
          }
          #card-cust-name {
            font-size: 24.5px !important;
            font-weight: 900 !important;
            line-height: 1.15 !important;
            letter-spacing: 0px !important;
            margin: 0 !important;
            padding: 0 !important;
            text-align: center !important;
            display: block !important;
            color: #ffffff !important;
            word-break: normal !important;
            position: relative !important;
            top: -2px !important;
          }
          .passenger-card-body {
            padding: 16px 18px !important;
            background: #ffffff !important;
            width: 100% !important;
            box-sizing: border-box !important;
          }
          .card-row-2 {
            display: flex !important;
            flex-direction: row !important;
            gap: 12px !important;
            width: 100% !important;
            margin-bottom: 12px !important;
          }
          .card-info-box {
            box-sizing: border-box !important;
            border-radius: 18px !important;
          }
          .card-trip-box,
          .card-date-box {
            flex: 1 1 50% !important;
            width: 50% !important;
            background: #f8fafc !important;
            border: 1.5px solid #e2e8f0 !important;
            padding: 10px 8px !important;
            text-align: center !important;
            display: flex !important;
            flex-direction: column !important;
            justify-content: center !important;
            align-items: center !important;
          }
          .card-label {
            font-size: 11.5px !important;
            font-weight: 700 !important;
            color: #64748b !important;
            display: block !important;
            margin-bottom: 3px !important;
            line-height: 1.2 !important;
            text-align: center !important;
          }
          .card-val {
            font-size: 13.5px !important;
            font-weight: 900 !important;
            color: #1e293b !important;
            display: block !important;
            line-height: 1.35 !important;
            white-space: normal !important;
            word-break: break-word !important;
            text-align: center !important;
          }
          .card-row-3 {
            display: flex !important;
            flex-direction: row !important;
            gap: 10px !important;
            width: 100% !important;
            margin-bottom: 12px !important;
          }
          .card-pickup-box {
            flex: 1 1 33.33% !important;
            width: 33.33% !important;
            background: #f0fdfa !important;
            border: 1.5px solid #99f6e4 !important;
            padding: 10px 4px !important;
            text-align: center !important;
          }
          .card-seat-box {
            flex: 1 1 33.33% !important;
            width: 33.33% !important;
            background: #eef2ff !important;
            border: 1.5px solid #c7d2fe !important;
            padding: 10px 4px !important;
            text-align: center !important;
          }
          .card-room-box {
            flex: 1 1 33.33% !important;
            width: 33.33% !important;
            background: #fffbeb !important;
            border: 1.5px solid #fde68a !important;
            padding: 10px 4px !important;
            text-align: center !important;
          }
          .text-teal { color: #0f766e !important; }
          .text-teal-dark { color: #134e4a !important; }
          .text-indigo { color: #4338ca !important; }
          .text-indigo-dark { color: #1e1b4b !important; }
          .text-amber { color: #b45309 !important; }
          .text-amber-dark { color: #451a03 !important; }
          .card-val-lg {
            font-size: 17px !important;
            font-weight: 900 !important;
            display: block !important;
            line-height: 1.25 !important;
          }
          .card-val-xl {
            font-size: 24px !important;
            font-weight: 900 !important;
            display: block !important;
            line-height: 1.2 !important;
          }
          .card-hotel-box {
            background: #f8fafc !important;
            border: 1.5px solid #e2e8f0 !important;
            padding: 11px 14px !important;
            text-align: center !important;
            width: 100% !important;
            margin-bottom: 10px !important;
          }
          .card-hotel-label {
            font-size: 12px !important;
            font-weight: 700 !important;
            color: #64748b !important;
            margin-left: 6px !important;
          }
          .card-hotel-val {
            font-size: 13.5px !important;
            font-weight: 900 !important;
            color: #0f172a !important;
          }
          .card-phone-row {
            text-align: center !important;
            padding: 4px 0 2px 0 !important;
            width: 100% !important;
          }
          .card-phone-label {
            font-size: 12.5px !important;
            color: #94a3b8 !important;
            font-weight: 700 !important;
            margin-left: 4px !important;
          }
          .card-phone-val {
            font-size: 14px !important;
            font-weight: 900 !important;
            color: #1e293b !important;
            font-family: monospace, Tahoma, sans-serif !important;
          }
          .passenger-card-footer {
            background: #ffffff !important;
            border-top: 2px dashed #cbd5e1 !important;
            padding: 14px 18px !important;
            display: flex !important;
            flex-direction: row !important;
            align-items: center !important;
            justify-content: space-between !important;
            gap: 10px !important;
            width: 100% !important;
            box-sizing: border-box !important;
          }
          .card-footer-qr-side {
            display: flex !important;
            flex-direction: row !important;
            align-items: center !important;
            gap: 10px !important;
            min-width: 0 !important;
            flex: 1 1 auto !important;
          }
          .card-qr-img {
            width: 48px !important;
            height: 48px !important;
            object-fit: contain !important;
            background: #ffffff !important;
            border: 1px solid #e2e8f0 !important;
            border-radius: 12px !important;
            padding: 2px !important;
            flex-shrink: 0 !important;
          }
          .card-qr-label {
            font-size: 12px !important;
            font-weight: 900 !important;
            color: #134e4a !important;
            line-height: 1.3 !important;
          }
          .card-footer-price-side {
            text-align: center !important;
            display: flex !important;
            flex-direction: column !important;
            align-items: center !important;
            justify-content: center !important;
            flex-shrink: 0 !important;
            min-width: 96px !important;
            background: #f0fdfa !important;
            border: 1.5px solid #99f6e4 !important;
            border-radius: 14px !important;
            padding: 6px 12px !important;
          }
          .card-price-label {
            font-size: 11px !important;
            font-weight: 800 !important;
            color: #0f766e !important;
            display: block !important;
            margin-bottom: 2px !important;
            line-height: 1.2 !important;
            white-space: nowrap !important;
          }
          .card-price-val {
            font-size: 16px !important;
            font-weight: 900 !important;
            color: #134e4a !important;
            display: block !important;
            font-family: 'Tajawal', monospace, sans-serif !important;
            line-height: 1.2 !important;
            white-space: nowrap !important;
            direction: rtl !important;
          }
          @page {
            size: A4 portrait;
            margin: 15mm;
          }
        </style>
      </head>
      <body>
        ${cardHtml}
        <script>
          window.addEventListener('load', function() {
            if (document.fonts) {
              document.fonts.ready.then(function() {
                setTimeout(function() { window.print(); }, 250);
              });
            } else {
              setTimeout(function() { window.print(); }, 400);
            }
          });
        </script>
      </body>
    </html>
  `);
  printWin.document.close();
}

async function shareCustomerCard() {
  const cust = state.selectedCustomerForCard;
  if (!cust) return;

  const shareText = `بطاقة راكب - المنفذ المثالي لتنظيم الرحلات\nالاسم: ${cust.full_name}\nالرحلة: ${cust.trip_name}\nتاريخ الرحلة: ${cust.trip_hijri_date || cust.registered_at}\nنقطة الصعود: ${cust.pickup_point}\nالمقعد: ${cust.seat_number}\nالغرفة: ${cust.room_number || '-'}\nالفندق: ${cust.hotel_name || '-'}\nالمبلغ المتبقي: ${formatTicketPriceDisplay(cust.ticket_price)}`;

  if (navigator.share) {
    try {
      await navigator.share({
        title: `بطاقة راكب - ${cust.full_name}`,
        text: shareText
      });
      showToast('تمت مشاركة البطاقة بنجاح', 'success');
    } catch (e) {
      console.log('Share canceled');
    }
  } else {
    navigator.clipboard.writeText(shareText);
    showToast('تم نسخ تفاصيل البطاقة للحافظة للمشاركة', 'success');
  }
}

// ==================== BULK CARDS GENERATOR & ONE-CLICK SAVE ALL ==================== //

function getFilteredBulkCardsCustomers() {
  const tripSel = document.getElementById('bulk-cards-trip');
  const filterSel = document.getElementById('bulk-cards-filter');
  const tripId = parseInt(tripSel?.value || state.activeTripId, 10);
  const filter = filterSel?.value || 'all';

  let tripCusts = state.customers.filter(c => c.trip_id === tripId);
  if (filter === 'shaqra') tripCusts = tripCusts.filter(c => (c.pickup_point || '').includes('شقراء'));
  else if (filter === 'dawadmi') tripCusts = tripCusts.filter(c => (c.pickup_point || '').includes('الدوادمي'));
  return { tripId, tripCusts };
}

function renderBulkCards() {
  const grid = document.getElementById('bulk-cards-grid');
  if (!grid) return;

  const { tripCusts } = getFilteredBulkCardsCustomers();

  grid.innerHTML = '';
  if (tripCusts.length === 0) {
    grid.innerHTML = `<div class="col-span-3 text-center py-12 text-slate-400 font-bold">لا يوجد ركاب مطابقين للتصفية المحددة</div>`;
    return;
  }

  tripCusts.forEach((c, idx) => {
    const cardWrapper = document.createElement('div');
    cardWrapper.className = 'flex flex-col items-center';
    cardWrapper.innerHTML = `
      <div class="no-print w-full max-w-[440px] flex items-center justify-between bg-slate-100 border border-slate-200 rounded-t-2xl px-3.5 py-2 text-xs">
        <span class="font-black text-slate-700">#${idx + 1} - ${c.full_name}</span>
        <div class="flex items-center gap-1.5">
          <button onclick="downloadBulkCardSinglePNG(${c.id})" class="px-2.5 py-1 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg font-bold flex items-center gap-1 transition" title="حفظ هذه البطاقة كصورة">
            <i class="fa-solid fa-download"></i>
            <span>حفظ صورة</span>
          </button>
          <button onclick="openWhatsAppModal(${c.id})" class="p-1.5 bg-white hover:bg-emerald-50 text-emerald-700 border border-emerald-200 rounded-lg transition" title="مراسلة واتساب">
            <i class="fa-brands fa-whatsapp"></i>
          </button>
        </div>
      </div>
      <div id="bulk-card-el-${c.id}" data-cust-name="${c.full_name}" class="passenger-card" style="width: 100% !important; max-width: 440px !important;">
        <div class="passenger-card-header">
          <div class="card-header-top">
            <div class="card-logo-box">
              <img src="/static/images/logo_vertical_white.jpg" alt="المنفذ المثالي">
            </div>
            <div class="card-title-box">
              <h3 class="card-title-text">المنفذ المثالي لتنظيم الرحلات</h3>
            </div>
            <div class="card-badge-box">
              <span class="card-badge-pill"><span class="badge-text">بطاقة راكب</span></span>
            </div>
          </div>

          <div class="card-name-box">
            <span class="card-name-label">اسم الراكب الكريم</span>
            <h2 class="card-name-text" style="font-size: 24px !important; font-weight: 900 !important; color: #fff !important; text-align: center !important;">${c.full_name}</h2>
          </div>
        </div>

        <div class="passenger-card-body">
          <div class="card-row-2">
            <div class="card-info-box card-trip-box">
              <span class="card-label">اسم الرحلة</span>
              <span class="card-val">${c.trip_name}</span>
            </div>
            <div class="card-info-box card-date-box">
              <span class="card-label">تاريخ الرحلة</span>
              <span class="card-val">${c.trip_hijri_date || c.registered_at}</span>
            </div>
          </div>

          <div class="card-row-3">
            <div class="card-info-box card-pickup-box">
              <span class="card-label text-teal">نقطة الصعود</span>
              <span class="card-val-lg text-teal-dark">${c.pickup_point}</span>
            </div>
            <div class="card-info-box card-seat-box">
              <span class="card-label text-indigo">رقم المقعد</span>
              <span class="card-val-xl text-indigo-dark">${c.seat_number || '-'}</span>
            </div>
            <div class="card-info-box card-room-box">
              <span class="card-label text-amber">رقم الغرفة</span>
              <span class="card-val-lg text-amber-dark">${c.room_number || '-'}</span>
            </div>
          </div>

          <div class="card-info-box card-hotel-box">
            <span class="card-hotel-label">فندق الإقامة:</span>
            <span class="card-hotel-val">${c.hotel_name || c.trip_hotel || 'فندق مكة'}</span>
          </div>

          <div class="card-phone-row">
            <span class="card-phone-label">رقم الجوال:</span>
            <span class="card-phone-val">${c.phone || '-'}</span>
          </div>
        </div>

        <div class="passenger-card-footer">
          <div class="card-footer-qr-side">
            <img src="/static/images/qr_accounts.png" alt="QR" class="card-qr-img">
            <span class="card-qr-label">جميع حساباتنا في مكان واحد</span>
          </div>
          <div class="card-footer-price-side">
            <span class="card-price-label">المبلغ المتبقي</span>
            <span class="card-price-val">${formatTicketPriceDisplay(c.ticket_price)}</span>
          </div>
        </div>
      </div>
    `;
    grid.appendChild(cardWrapper);
  });
}

async function renderCardElementToCanvas(cardEl, scaleVal = 2.5) {
  const targetId = cardEl.id;
  return await html2canvas(cardEl, {
    scale: scaleVal,
    useCORS: true,
    allowTaint: true,
    backgroundColor: '#ffffff',
    logging: false,
    onclone: (clonedDoc) => {
      const clonedCard = targetId ? clonedDoc.getElementById(targetId) : null;
      if (clonedCard) {
        clonedCard.style.width = '440px';
        clonedCard.style.maxWidth = '440px';
        clonedCard.style.boxShadow = 'none';
        clonedCard.style.margin = '0 auto';
        const badge = clonedCard.querySelector('.card-badge-pill');
        if (badge) {
          badge.style.display = 'inline-flex';
          badge.style.alignItems = 'center';
          badge.style.justifyContent = 'center';
          badge.style.height = '30px';
          badge.style.padding = '0 14px';
        }
        const badgeText = clonedCard.querySelector('.badge-text');
        if (badgeText) {
          badgeText.style.position = 'relative';
          badgeText.style.top = '-5px';
          badgeText.style.display = 'inline-block';
          badgeText.style.lineHeight = '1';
        }
        const nameBox = clonedCard.querySelector('.card-name-box');
        if (nameBox) {
          nameBox.style.padding = '8px 14px 20px 14px';
          nameBox.style.boxSizing = 'border-box';
        }
        const nameLabel = clonedCard.querySelector('.card-name-label');
        if (nameLabel) {
          nameLabel.style.position = 'relative';
          nameLabel.style.top = '-3px';
          nameLabel.style.marginBottom = '2px';
          nameLabel.style.lineHeight = '1.1';
        }
        const custNameEl = clonedCard.querySelector('#card-cust-name') || clonedCard.querySelector('.card-name-text');
        if (custNameEl) {
          custNameEl.style.position = 'relative';
          custNameEl.style.top = '-8px';
          custNameEl.style.lineHeight = '1.1';
          custNameEl.style.display = 'block';
          custNameEl.style.textAlign = 'center';
        }
      }
    }
  });
}

async function downloadBulkCardSinglePNG(custId) {
  const cardEl = document.getElementById(`bulk-card-el-${custId}`);
  if (!cardEl) {
    openCustomerCard(custId);
    return;
  }
  const custName = cardEl.getAttribute('data-cust-name') || 'العميل';
  showToast(`جاري حفظ بطاقة (${custName})...`, 'info');
  try {
    if (document.fonts) await document.fonts.ready;
    const canvas = await renderCardElementToCanvas(cardEl, 3);
    const link = document.createElement('a');
    link.download = `بطاقة_الراكب_${custName}.png`;
    link.href = canvas.toDataURL('image/png', 1.0);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    showToast(`تم حفظ بطاقة (${custName}) بنجاح`, 'success');
  } catch (err) {
    console.error(err);
    showToast('حدث خطأ أثناء حفظ البطاقة', 'error');
  }
}

function updateBulkCardsProgress(visible, text, pct) {
  const box = document.getElementById('bulk-cards-progress-box');
  const txt = document.getElementById('bulk-cards-progress-text');
  const pctEl = document.getElementById('bulk-cards-progress-pct');
  const bar = document.getElementById('bulk-cards-progress-bar');
  if (!box) return;
  if (!visible) {
    box.classList.add('hidden');
    return;
  }
  box.classList.remove('hidden');
  if (txt) txt.innerHTML = `<i class="fa-solid fa-spinner fa-spin text-teal-600"></i> <span>${text}</span>`;
  if (pctEl) pctEl.textContent = `${pct}%`;
  if (bar) bar.style.width = `${pct}%`;
}

async function downloadAllCardsPDF() {
  const { tripId, tripCusts } = getFilteredBulkCardsCustomers();
  if (!tripCusts || tripCusts.length === 0) {
    showToast('لا توجد بطاقات لحفظها في هذه الرحلة', 'warning');
    return;
  }

  const tripObj = state.trips.find(t => t.id === tripId);
  const tripName = tripObj ? tripObj.name.trim() : 'الرحلة';
  const btnPdf = document.getElementById('btn-save-all-cards-pdf');
  if (btnPdf) btnPdf.disabled = true;

  showToast(`جاري تجهيز وحفظ جميع البطاقات (${tripCusts.length} بطاقة) في ملف PDF واحد...`, 'info');
  updateBulkCardsProgress(true, `جاري تجهيز البطاقة 1 من ${tripCusts.length}...`, 2);

  try {
    if (document.fonts) await document.fonts.ready;
    const { jsPDF } = window.jspdf;
    let pdf = null;

    for (let i = 0; i < tripCusts.length; i++) {
      const c = tripCusts[i];
      const pct = Math.round(((i + 1) / tripCusts.length) * 100);
      updateBulkCardsProgress(true, `جاري حفظ بطاقة (${i + 1} من ${tripCusts.length}): ${c.full_name}...`, pct);

      const cardEl = document.getElementById(`bulk-card-el-${c.id}`);
      if (!cardEl) continue;

      const canvas = await renderCardElementToCanvas(cardEl, 2.2);
      const imgData = canvas.toDataURL('image/jpeg', 0.95);

      const cardWidthMm = 110;
      const cardHeightMm = (canvas.height * cardWidthMm) / canvas.width;
      const marginMm = 5;
      const pageWidthMm = cardWidthMm + (marginMm * 2);
      const pageHeightMm = cardHeightMm + (marginMm * 2);

      if (!pdf) {
        pdf = new jsPDF({
          orientation: 'portrait',
          unit: 'mm',
          format: [pageWidthMm, pageHeightMm]
        });
      } else {
        pdf.addPage([pageWidthMm, pageHeightMm], 'portrait');
      }
      pdf.addImage(imgData, 'JPEG', marginMm, marginMm, cardWidthMm, cardHeightMm);
      await new Promise(r => setTimeout(r, 20));
    }

    if (pdf) {
      pdf.save(`جميع_بطاقات_${tripName}.pdf`);
      showToast(`تم حفظ جميع البطاقات (${tripCusts.length} بطاقة) في ملف PDF واحد بنجاح!`, 'success');
    }
  } catch (err) {
    console.error('Bulk PDF error:', err);
    showToast('حدث خطأ أثناء حفظ جميع البطاقات PDF', 'error');
  } finally {
    updateBulkCardsProgress(false, '', 0);
    if (btnPdf) btnPdf.disabled = false;
  }
}

// Pure-JS Uncompressed ZIP Builder (zero external dependencies)
function createZipFromFiles(filesArray) {
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    }
    crcTable[n] = c;
  }
  function crc32(buf) {
    let crc = 0xFFFFFFFF;
    for (let i = 0; i < buf.length; i++) {
      crc = (crc >>> 8) ^ crcTable[(crc ^ buf[i]) & 0xFF];
    }
    return (crc ^ 0xFFFFFFFF) >>> 0;
  }

  const encoder = new TextEncoder();
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  filesArray.forEach(file => {
    const nameBytes = encoder.encode(file.name);
    const data = file.data; // Uint8Array
    const crc = crc32(data);
    const size = data.length;

    // Local file header (30 bytes + nameBytes)
    const localHeader = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(localHeader.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true); // UTF-8 flag
    lv.setUint16(8, 0, true); // Store (0 = no compression, PNG is already compressed)
    lv.setUint16(10, 0, true);
    lv.setUint16(12, 0, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, size, true);
    lv.setUint32(22, size, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    localHeader.set(nameBytes, 30);

    // Central directory header (46 bytes + nameBytes)
    const centralHeader = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(centralHeader.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true); // UTF-8 flag
    cv.setUint16(10, 0, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, size, true);
    cv.setUint32(24, size, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    centralHeader.set(nameBytes, 46);

    localParts.push(localHeader, data);
    centralParts.push(centralHeader);
    offset += localHeader.length + data.length;
  });

  const centralSize = centralParts.reduce((acc, p) => acc + p.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, filesArray.length, true);
  ev.setUint16(10, filesArray.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  return new Blob([...localParts, ...centralParts, eocd], { type: 'application/zip' });
}

async function downloadAllCardsZIP() {
  const { tripId, tripCusts } = getFilteredBulkCardsCustomers();
  if (!tripCusts || tripCusts.length === 0) {
    showToast('لا توجد بطاقات لحفظها في هذه الرحلة', 'warning');
    return;
  }

  const tripObj = state.trips.find(t => t.id === tripId);
  const tripName = tripObj ? tripObj.name.trim() : 'الرحلة';
  const btnZip = document.getElementById('btn-save-all-cards-zip');
  if (btnZip) btnZip.disabled = true;

  showToast(`جاري تصوير وحفظ جميع البطاقات (${tripCusts.length} صورة PNG) في ملف مضغوط واحد...`, 'info');
  updateBulkCardsProgress(true, `جاري تصوير البطاقة 1 من ${tripCusts.length}...`, 2);

  try {
    if (document.fonts) await document.fonts.ready;
    const filesForZip = [];

    for (let i = 0; i < tripCusts.length; i++) {
      const c = tripCusts[i];
      const pct = Math.round(((i + 1) / tripCusts.length) * 100);
      updateBulkCardsProgress(true, `جاري حفظ صورة بطاقة (${i + 1} من ${tripCusts.length}): ${c.full_name}...`, pct);

      const cardEl = document.getElementById(`bulk-card-el-${c.id}`);
      if (!cardEl) continue;

      const canvas = await renderCardElementToCanvas(cardEl, 2.5);
      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png', 1.0));
      const arrayBuf = await blob.arrayBuffer();
      const safeName = (c.full_name || `راكب_${i + 1}`).replace(/[\\/:*?"<>|]/g, '_');
      const numPrefix = String(i + 1).padStart(2, '0');
      filesForZip.push({
        name: `${numPrefix}_بطاقة_${safeName}.png`,
        data: new Uint8Array(arrayBuf)
      });
      await new Promise(r => setTimeout(r, 20));
    }

    const zipBlob = createZipFromFiles(filesForZip);
    const url = window.URL.createObjectURL(zipBlob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `صور_بطاقات_${tripName}.zip`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    window.URL.revokeObjectURL(url);

    showToast(`تم حفظ جميع صور البطاقات (${filesForZip.length} بطاقة) بنجاح!`, 'success');
  } catch (err) {
    console.error('Bulk ZIP error:', err);
    showToast('حدث خطأ أثناء حفظ صور البطاقات', 'error');
  } finally {
    updateBulkCardsProgress(false, '', 0);
    if (btnZip) btnZip.disabled = false;
  }
}

function printBulkCards() {
  const grid = document.getElementById('bulk-cards-grid');
  if (!grid) return;

  const printWin = window.open('', '', 'width=900,height=900');
  printWin.document.write(`
    <html dir="rtl" lang="ar">
      <head>
        <meta charset="utf-8">
        <title>طباعة بطاقات العملاء</title>
        <link rel="stylesheet" href="/static/styles.css?v=20261212_v20_ticket_price_card_fix">
        <link href="https://fonts.googleapis.com/css2?family=Tajawal:wght@400;700;800;900&display=swap" rel="stylesheet">
        <style>
          * { box-sizing: border-box !important; font-family: 'Tajawal', sans-serif !important; }
          body { padding: 10mm; background: white; -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
          .no-print { display: none !important; }
          .cards-print-grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 15px; }
          @page { size: A4 portrait; margin: 8mm; }
          .passenger-card { max-width: 100% !important; page-break-inside: avoid !important; margin-bottom: 10px !important; border: 2.5px solid #009ca6 !important; border-radius: 20px !important; }
        </style>
      </head>
      <body>
        <div class="cards-print-grid">
          ${grid.innerHTML}
        </div>
        <script>
          window.onload = function() { window.print(); }
        </script>
      </body>
    </html>
  `);
  printWin.document.close();
}

// ==================== SUPERVISOR MANIFEST ==================== //

function renderSupervisorManifest(tripId) {
  const trip = state.trips.find(t => t.id == tripId) || state.trips[0];
  if (!trip) return;

  const tripCusts = state.customers.filter(c => c.trip_id === trip.id);
  const shaqraCusts = tripCusts.filter(c => c.pickup_point.includes('شقراء'));
  const dawadmiCusts = tripCusts.filter(c => c.pickup_point.includes('الدوادمي'));

  document.getElementById('mf-trip-name').textContent = trip.name;
  document.getElementById('mf-trip-date').textContent = `التاريخ: ${trip.hijri_date}`;
  document.getElementById('mf-trip-hotel').textContent = `الفندق: ${trip.hotel_name || 'فندق مكة'}`;
  document.getElementById('mf-supervisor-name').textContent = trip.supervisor_name || state.currentUser?.full_name || 'مشرف الرحلة';

  document.getElementById('mf-shaqra-total-badge').textContent = `الإجمالي: ${shaqraCusts.length} عميل`;
  document.getElementById('mf-shaqra-subtotal').textContent = `${shaqraCusts.length} عميل`;

  document.getElementById('mf-dawadmi-total-badge').textContent = `الإجمالي: ${dawadmiCusts.length} عميل`;
  document.getElementById('mf-dawadmi-subtotal').textContent = `${dawadmiCusts.length} عميل`;

  const confCount = tripCusts.filter(c => c.status === 'مؤكد').length;
  const noshowCount = tripCusts.filter(c => c.status === 'عدم الحضور').length;

  document.getElementById('mf-summary-confirmed').textContent = `المؤكدين: ${confCount}`;
  document.getElementById('mf-summary-noshow').textContent = `عدم الحضور: ${noshowCount}`;
  document.getElementById('mf-summary-grandtotal').textContent = `الإجمالي الكلي: ${tripCusts.length} عميل`;

  const shaqraTbody = document.getElementById('mf-shaqra-tbody');
  shaqraTbody.innerHTML = '';
  shaqraCusts.forEach((c, idx) => {
    const isNoShow = c.status === 'عدم الحضور';
    const tr = document.createElement('tr');
    if (isNoShow) tr.classList.add('bg-rose-50');
    tr.innerHTML = `
      <td>${idx + 1}</td>
      <td class="font-bold text-right pr-3"><span class="clickable-name" onclick="openCustomerCard(${c.id})">${c.full_name}</span></td>
      <td class="font-mono">${c.national_id || '-'}</td>
      <td class="font-mono font-bold">${c.phone}</td>
      <td class="font-black text-navy-900">${c.seat_number || '-'}</td>
      <td>${c.room_number ? `${c.hotel_name || ''} (${c.room_number})` : (c.hotel_name || '-')}</td>
      <td>
        <span class="px-2 py-0.5 rounded text-[11px] font-bold ${getStatusSelectClass(c.status)}">
          ${c.status}
        </span>
      </td>
      <td class="text-xs">
        ${isNoShow ? `<span class="text-rose-700 font-bold">لم يحضر (يلزم الاتصال)</span>` : (c.notes || '-')}
      </td>
    `;
    shaqraTbody.appendChild(tr);
  });

  const dawadmiTbody = document.getElementById('mf-dawadmi-tbody');
  dawadmiTbody.innerHTML = '';
  dawadmiCusts.forEach((c, idx) => {
    const isNoShow = c.status === 'عدم الحضور';
    const tr = document.createElement('tr');
    if (isNoShow) tr.classList.add('bg-rose-50');
    tr.innerHTML = `
      <td>${idx + 1}</td>
      <td class="font-bold text-right pr-3"><span class="clickable-name" onclick="openCustomerCard(${c.id})">${c.full_name}</span></td>
      <td class="font-mono">${c.national_id || '-'}</td>
      <td class="font-mono font-bold">${c.phone}</td>
      <td class="font-black text-navy-900">${c.seat_number || '-'}</td>
      <td>${c.room_number ? `${c.hotel_name || ''} (${c.room_number})` : (c.hotel_name || '-')}</td>
      <td>
        <span class="px-2 py-0.5 rounded text-[11px] font-bold ${getStatusSelectClass(c.status)}">
          ${c.status}
        </span>
      </td>
      <td class="text-xs">
        ${isNoShow ? `<span class="text-rose-700 font-bold">لم يحضر (يلزم الاتصال)</span>` : (c.notes || '-')}
      </td>
    `;
    dawadmiTbody.appendChild(tr);
  });
}

function printOfficialManifest() {
  window.print();
}

async function downloadManifestPDF() {
  const manifestArea = document.getElementById('manifest-printable-area');
  if (!manifestArea) return;

  showToast('جاري إنشاء وتحميل كشف المشرف بصيغة PDF...', 'info');

  try {
    const canvas = await html2canvas(manifestArea, { scale: 2, useCORS: true });
    const imgData = canvas.toDataURL('image/jpeg', 0.95);
    const { jsPDF } = window.jspdf;
    
    const pdf = new jsPDF('p', 'mm', 'a4');
    const pdfWidth = pdf.internal.pageSize.getWidth();
    const pdfHeight = (canvas.height * pdfWidth) / canvas.width;
    
    pdf.addImage(imgData, 'JPEG', 0, 0, pdfWidth, pdfHeight);
    
    const tripName = document.getElementById('mf-trip-name')?.textContent || 'الرحلة';
    pdf.save(`كشف_المشرف_${tripName}.pdf`);
    showToast('تم تحميل كشف المشرف PDF بنجاح', 'success');
  } catch (err) {
    console.error('Manifest PDF error:', err);
    showToast('حدث خطأ أثناء تصدير كشف المشرف PDF', 'error');
  }
}

function downloadTripExcel() {
  const sel = document.getElementById('manifest-trip-select');
  const tripId = sel ? sel.value : state.activeTripId;
  if (!tripId) return;

  window.location.href = `${API_BASE}/export/excel/${tripId}`;
  showToast('جاري تحميل كشف الرحلة بصيغة Excel...', 'success');
}

async function downloadTripVCF(specificTripId) {
  const tripId = specificTripId || document.getElementById('manifest-trip-select')?.value || state.activeTripId;
  if (!tripId) {
    showToast('يرجى اختيار رحلة أولاً', 'error');
    return;
  }

  showToast('جاري تجهيز وتنزيل جهات اتصال الرحلة...', 'info');

  try {
    const res = await fetch(`${API_BASE}/export/vcf/${tripId}`);
    if (!res.ok) throw new Error('فشل جلب ملف جهات الاتصال');
    const vcfBlob = await res.blob();
    const tripObj = state.trips.find(t => t.id == tripId);
    const tripName = tripObj ? tripObj.name.trim() : 'الرحلة';
    const fileName = `جهات_اتصال_${tripName}.vcf`;
    const vcfFile = new File([vcfBlob], fileName, { type: 'text/vcard' });

    // Check if device supports Web Share API with files (iPhone iOS 15+)
    const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

    if (navigator.canShare && navigator.canShare({ files: [vcfFile] })) {
      try {
        await navigator.share({
          files: [vcfFile],
          title: `جهات اتصال ${tripName}`
        });
        showToast('تمت مشاركة جهات الاتصال. اختر تطبيق جهات الاتصال لحفظ جميع الأرقام فوراً.', 'success');
        return;
      } catch (shareErr) {
        if (shareErr.name === 'AbortError') return;
        console.warn('Share error, fallback to download:', shareErr);
      }
    }

    // Fallback: standard file download
    const url = window.URL.createObjectURL(vcfBlob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.URL.revokeObjectURL(url);

    if (isIOS) {
      showIPhoneVCFGuidanceModal();
    } else {
      showToast('تم تنزيل ملف جهات الاتصال (VCF) بنجاح.', 'success');
    }
  } catch (err) {
    console.error('VCF download error:', err);
    window.location.href = `${API_BASE}/export/vcf/${tripId}`;
  }
}

function showIPhoneVCFGuidanceModal() {
  const existing = document.getElementById('iphone-vcf-modal');
  if (existing) existing.remove();

  const modalHtml = `
    <div id="iphone-vcf-modal" class="fixed inset-0 z-50 flex items-center justify-center p-4 bg-navy-950/70 backdrop-blur-sm">
      <div class="bg-white rounded-3xl max-w-md w-full p-6 text-right shadow-2xl border border-slate-100 space-y-4">
        <div class="flex items-center justify-between pb-3 border-b border-slate-100">
          <div class="flex items-center gap-2 text-brand-600 font-bold">
            <i class="fa-brands fa-apple text-xl"></i>
            <h3 class="text-base font-black text-slate-800">طريقة حفظ جميع الأسماء في الآيفون</h3>
          </div>
          <button onclick="document.getElementById('iphone-vcf-modal').remove()" class="p-1 text-slate-400 hover:text-slate-600 rounded-lg text-lg">
            <i class="fa-solid fa-xmark"></i>
          </button>
        </div>
        
        <p class="text-xs text-slate-600 leading-relaxed">
          في نظام الآيفون (iOS)، عند فتح الملف يظهر أول اسم كمعاينة فقط. لحفظ <strong>جميع جهات اتصال الرحلة دفعة واحدة</strong> اتبع الآتي:
        </p>

        <div class="space-y-2.5 text-xs">
          <div class="flex items-start gap-2.5 p-3 rounded-2xl bg-brand-50 border border-brand-100">
            <span class="w-6 h-6 rounded-full bg-brand-600 text-white font-bold flex items-center justify-center shrink-0 text-xs">1</span>
            <span class="text-slate-700">افتح الملف من تنزيلات سفاري أو من تطبيق <strong>(الملفات Files)</strong>.</span>
          </div>

          <div class="flex items-start gap-2.5 p-3 rounded-2xl bg-brand-50 border border-brand-100">
            <span class="w-6 h-6 rounded-full bg-brand-600 text-white font-bold flex items-center justify-center shrink-0 text-xs">2</span>
            <span class="text-slate-700">اضغط على زر المشاركة <i class="fa-solid fa-arrow-up-from-bracket text-brand-600 mx-1"></i> (المربع وسهم للأعلى).</span>
          </div>

          <div class="flex items-start gap-2.5 p-3 rounded-2xl bg-brand-50 border border-brand-100">
            <span class="w-6 h-6 rounded-full bg-brand-600 text-white font-bold flex items-center justify-center shrink-0 text-xs">3</span>
            <span class="text-slate-700">اختر تطبيق <strong>(جهات الاتصال Contacts)</strong> ثم اضغط على <strong>(إضافة جميع جهات الاتصال)</strong> في أعلى الشاشة.</span>
          </div>
        </div>

        <div class="pt-2">
          <button onclick="document.getElementById('iphone-vcf-modal').remove()" class="w-full py-2.5 bg-brand-600 hover:bg-brand-700 text-white rounded-xl text-xs font-bold transition shadow">
            فهمت، حسناً
          </button>
        </div>
      </div>
    </div>
  `;
  document.body.insertAdjacentHTML('beforeend', modalHtml);
}

function exportCurrentFilteredExcel() {
  const rows = state.filteredCustomers.map((c, i) => ({
    'م': i + 1,
    'رقم البطاقة': c.card_number,
    'اسم العميل': c.full_name,
    'رقم الهوية': c.national_id,
    'رقم الجوال': c.phone,
    'نقطة الصعود': c.pickup_point,
    'رقم المقعد': c.seat_number,
    'الفندق': c.hotel_name,
    'الغرفة': c.room_number,
    'الرحلة': c.trip_name,
    'حالة الحضور': c.status,
    'ملاحظات': c.notes
  }));

  const ws = XLSX.utils.json_to_sheet(rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'العملاء');
  XLSX.writeFile(wb, 'قائمة_العملاء.xlsx');
  showToast('تم تصدير ملف Excel بنجاح', 'success');
}

function printCustomerTable() {
  const table = document.querySelector('#view-customers .custom-table');
  if (!table) return;

  const printWin = window.open('', '', 'width=900,height=700');
  printWin.document.write(`
    <html dir="rtl">
      <head>
        <title>طباعة قائمة العملاء</title>
        <link rel="stylesheet" href="/static/styles.css?v=20261212_v20_ticket_price_card_fix">
        <script src="https://cdn.tailwindcss.com"></script>
        <style>body { padding: 20px; background: white; }</style>
      </head>
      <body>
        <h2 class="text-xl font-bold mb-4 text-center">كشف بيانات العملاء المسجلين - المنفذ المثالي</h2>
        ${table.outerHTML}
        <script>
          window.onload = function() { window.print(); window.close(); }
        </script>
      </body>
    </html>
  `);
  printWin.document.close();
}

// ==================== EXCEL / CSV IMPORT WIZARD ==================== //

function switchImportTab(tab) {
  const btnExcel = document.getElementById('tab-btn-excel');
  const btnManual = document.getElementById('tab-btn-manual');
  const tabExcel = document.getElementById('import-tab-excel');
  const tabManual = document.getElementById('import-tab-manual');

  if (tab === 'excel') {
    btnExcel.className = 'py-3 px-6 text-sm font-bold text-brand-600 border-b-2 border-brand-600 flex items-center gap-2';
    btnManual.className = 'py-3 px-6 text-sm font-bold text-slate-500 hover:text-slate-700 flex items-center gap-2';
    tabExcel.classList.remove('hidden');
    tabManual.classList.add('hidden');
  } else {
    btnManual.className = 'py-3 px-6 text-sm font-bold text-brand-600 border-b-2 border-brand-600 flex items-center gap-2';
    btnExcel.className = 'py-3 px-6 text-sm font-bold text-slate-500 hover:text-slate-700 flex items-center gap-2';
    tabManual.classList.remove('hidden');
    tabExcel.classList.add('hidden');
  }
}

function onImportTripSelectChange(val) {
  state.importData.tripId = parseInt(val, 10);
}

async function handleExcelFileUpload(event) {
  const file = event.target.files[0];
  if (!file) return;

  const indicator = document.getElementById('uploading-indicator');
  if (indicator) indicator.classList.remove('hidden');

  const formData = new FormData();
  formData.append('file', file);

  try {
    const res = await fetch(`${API_BASE}/import/preview`, {
      method: 'POST',
      body: formData
    });

    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || 'فشل معالجة ملف الإكسل');

    state.importData.headers = data.headers;
    state.importData.rows = data.all_rows;
    state.importData.mapping = data.mapping_suggestions || {};

    populateMappingDropdowns(data.headers, data.mapping_suggestions);
    renderImportPreviewTable(data.all_rows || data.sample_rows, data.headers);

    document.getElementById('detected-rows-badge').textContent = `تم العثور على ${data.total_rows} سجل`;
    const previewTitle = document.getElementById('preview-table-title');
    if (previewTitle) {
      previewTitle.innerHTML = `<i class="fa-solid fa-table"></i> معاينة كاملة لجميع البيانات المستخرجة من الملف قبل الحفظ (${data.total_rows} راكب)`;
    }
    document.getElementById('mapping-and-preview-section').classList.remove('hidden');
    showToast(`تمت قراءة الملف بنجاح (${data.total_rows} راكب)`, 'success');
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    if (indicator) indicator.classList.add('hidden');
    if (event.target) event.target.value = '';
  }
}

function populateMappingDropdowns(headers, suggestions) {
  const fields = ['full_name', 'phone', 'pickup_point', 'national_id', 'seat_number', 'hotel_name', 'room_number', 'ticket_price'];

  fields.forEach(f => {
    const sel = document.getElementById(`map-${f.replace('_', '-')}`);
    if (!sel) return;

    sel.innerHTML = '<option value="">-- اختر العمود المقابل --</option>';
    headers.forEach(h => {
      const opt = document.createElement('option');
      opt.value = h;
      opt.textContent = h;
      if (suggestions && suggestions[f] === h) {
        opt.selected = true;
      }
      sel.appendChild(opt);
    });
  });
}

function renderImportPreviewTable(sampleRows, headers) {
  const thead = document.getElementById('preview-table-head');
  const tbody = document.getElementById('preview-table-body');
  if (!thead || !tbody) return;

  thead.innerHTML = `<tr><th class="p-2 border bg-slate-200 text-center w-10">م</th>${headers.map(h => `<th class="p-2 border">${h}</th>`).join('')}</tr>`;
  tbody.innerHTML = '';

  sampleRows.forEach((r, idx) => {
    const tr = document.createElement('tr');
    tr.innerHTML = `<td class="p-2 border text-center font-bold text-slate-500 bg-slate-50">${idx + 1}</td>` + headers.map(h => `<td class="p-2 border">${r[h] || ''}</td>`).join('');
    tbody.appendChild(tr);
  });
}

async function commitImportData() {
  const tripId = parseInt(document.getElementById('import-target-trip').value, 10);
  if (!tripId) {
    showToast('يرجى اختيار الرحلة المستهدفة أولاً', 'error');
    return;
  }

  const mapping = {
    full_name: document.getElementById('map-full-name')?.value || '',
    phone: document.getElementById('map-phone')?.value || '',
    pickup_point: document.getElementById('map-pickup-point')?.value || '',
    national_id: document.getElementById('map-national-id')?.value || '',
    seat_number: document.getElementById('map-seat-number')?.value || '',
    hotel_name: document.getElementById('map-hotel-name')?.value || '',
    room_number: document.getElementById('map-room-number')?.value || '',
    ticket_price: document.getElementById('map-ticket-price')?.value || ''
  };

  if (!mapping.full_name) {
    showToast('يرجى تحديد عمود اسم العميل على الأقل', 'error');
    return;
  }

  const skipDuplicates = Boolean(document.getElementById('skip-duplicates-check')?.checked);

  try {
    const res = await fetch(`${API_BASE}/import/commit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        trip_id: tripId,
        rows: state.importData.rows,
        column_mapping: mapping,
        skip_duplicates: skipDuplicates
      })
    });

    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || 'فشل استيراد البيانات');

    showToast(data.message, 'success');
    await loadCustomers();
    await loadTrips();
    navigate('customers');
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function saveManualBulkCustomers() {
  const tripId = parseInt(document.getElementById('manual-target-trip').value, 10);
  const defaultPickup = document.querySelector('input[name="manual-default-pickup"]:checked')?.value || 'شقراء';
  const text = document.getElementById('manual-bulk-textarea').value.trim();

  if (!tripId || !text) {
    showToast('يرجى كتابة أسماء وأرقام الركاب', 'error');
    return;
  }

  const lines = text.split('\n').filter(l => l.trim().length > 0);
  const rows = [];

  lines.forEach((line, idx) => {
    const parts = line.split(/[,،\t]/).map(p => p.trim());
    if (parts[0]) {
      rows.push({
        'الاسم': parts[0] || '',
        'الجوال': parts[1] || '',
        'الهوية': parts[2] || '',
        'المقعد': parts[3] || String(idx + 1),
        'نقطة الصعود': parts[4] || defaultPickup
      });
    }
  });

  const mapping = {
    full_name: 'الاسم',
    phone: 'الجوال',
    national_id: 'الهوية',
    seat_number: 'المقعد',
    pickup_point: 'نقطة الصعود'
  };

  try {
    const res = await fetch(`${API_BASE}/import/commit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        trip_id: tripId,
        rows: rows,
        column_mapping: mapping,
        skip_duplicates: false
      })
    });

    const data = await res.json();
    if (res.ok) {
      showToast(data.message, 'success');
      document.getElementById('manual-bulk-textarea').value = '';
      await loadCustomers();
      await loadTrips();
      navigate('customers');
    }
  } catch (err) {
    showToast('حدث خطأ أثناء حفظ الركاب', 'error');
  }
}

// ==================== REPORTS & ANALYTICS ==================== //

function renderReports() {
  const total = state.customers.length || 1;
  const shaqraCount = state.customers.filter(c => c.pickup_point.includes('شقراء')).length;
  const dawadmiCount = state.customers.filter(c => c.pickup_point.includes('الدوادمي')).length;

  const shaqPct = Math.round((shaqraCount / total) * 100);
  const dawPct = Math.round((dawadmiCount / total) * 100);

  document.getElementById('report-shaqra-val').textContent = `${shaqraCount} عميل (${shaqPct}%)`;
  document.getElementById('report-shaqra-bar').style.width = `${shaqPct}%`;

  document.getElementById('report-dawadmi-val').textContent = `${dawadmiCount} عميل (${dawPct}%)`;
  document.getElementById('report-dawadmi-bar').style.width = `${dawPct}%`;

  const conf = state.customers.filter(c => c.status === 'مؤكد').length;
  const reg = state.customers.filter(c => c.status === 'مسجل').length;
  const noshow = state.customers.filter(c => c.status === 'عدم الحضور').length;

  document.getElementById('report-status-confirmed-val').textContent = `${conf} عميل (${Math.round((conf/total)*100)}%)`;
  document.getElementById('report-status-confirmed-bar').style.width = `${Math.round((conf/total)*100)}%`;

  document.getElementById('report-status-registered-val').textContent = `${reg} عميل (${Math.round((reg/total)*100)}%)`;
  document.getElementById('report-status-registered-bar').style.width = `${Math.round((reg/total)*100)}%`;

  document.getElementById('report-status-noshow-val').textContent = `${noshow} عميل (${Math.round((noshow/total)*100)}%)`;
  document.getElementById('report-status-noshow-bar').style.width = `${Math.round((noshow/total)*100)}%`;
}

function printReport() {
  window.print();
}

// ==================== REALTIME WEBSOCKET SYNC ==================== //

let realtimeWs = null;
let realtimeReconnectTimeout = null;
let syncFallbackInterval = null;

function flashSyncIndicator() {
  const ind = document.getElementById('live-sync-indicator');
  if (ind) {
    ind.classList.add('ring-2', 'ring-emerald-400', 'bg-emerald-100');
    setTimeout(() => ind.classList.remove('ring-2', 'ring-emerald-400', 'bg-emerald-100'), 1200);
  }
}

function updateSyncStatusUI(status, text) {
  const ind = document.getElementById('live-sync-indicator');
  const txt = document.getElementById('sync-status-text');
  if (!ind) return;

  ind.classList.remove('hidden');
  if (status === 'connected') {
    ind.className = 'hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1.5 bg-emerald-50 text-emerald-700 border border-emerald-200/60 rounded-xl text-xs font-bold shadow-xs';
    const dot = ind.querySelector('span:first-child');
    if (dot) dot.className = 'w-2 h-2 rounded-full bg-emerald-500 animate-pulse';
    if (txt) txt.textContent = text || 'تزامن فوري متصل';
  } else if (status === 'reconnecting') {
    ind.className = 'hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1.5 bg-amber-50 text-amber-700 border border-amber-200/60 rounded-xl text-xs font-bold shadow-xs';
    const dot = ind.querySelector('span:first-child');
    if (dot) dot.className = 'w-2 h-2 rounded-full bg-amber-500 animate-ping';
    if (txt) txt.textContent = text || 'جاري إعادة الاتصال...';
  } else {
    ind.className = 'hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1.5 bg-slate-100 text-slate-600 border border-slate-300 rounded-xl text-xs font-bold shadow-xs';
    const dot = ind.querySelector('span:first-child');
    if (dot) dot.className = 'w-2 h-2 rounded-full bg-slate-400';
    if (txt) txt.textContent = text || 'تزامن دوري نشط';
  }
}

function setupRealtimeSync() {
  if (realtimeWs && (realtimeWs.readyState === WebSocket.OPEN || realtimeWs.readyState === WebSocket.CONNECTING)) {
    return;
  }

  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const wsUrl = `${protocol}//${window.location.host}/ws`;

  try {
    realtimeWs = new WebSocket(wsUrl);

    realtimeWs.onopen = () => {
      console.log('Realtime WebSocket connected.');
      updateSyncStatusUI('connected', 'تزامن فوري متصل');
    };

    realtimeWs.onmessage = async (event) => {
      try {
        const msg = JSON.parse(event.data);
        if (msg.type === 'data_updated') {
          flashSyncIndicator();
          await handleQuietDataSync(msg);
        }
      } catch (err) {
        console.error('WebSocket message parsing error:', err);
      }
    };

    realtimeWs.onclose = () => {
      updateSyncStatusUI('reconnecting', 'إعادة الاتصال...');
      clearTimeout(realtimeReconnectTimeout);
      realtimeReconnectTimeout = setTimeout(setupRealtimeSync, 2000);
    };

    realtimeWs.onerror = () => {
      try { realtimeWs.close(); } catch(e) {}
    };
  } catch (err) {
    console.warn('WebSocket connection error, using periodic sync fallback:', err);
    updateSyncStatusUI('offline', 'تزامن دوري نشط');
  }

  // Fast background fallback sync every 5 seconds so other devices never lag
  if (!syncFallbackInterval) {
    syncFallbackInterval = setInterval(async () => {
      await handleQuietDataSync({ reason: 'heartbeat_sync' });
    }, 5000);
  }
}

// Immediately sync when phone screen unlocks or user switches back to browser tab
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      if (!realtimeWs || realtimeWs.readyState !== WebSocket.OPEN) {
        setupRealtimeSync();
      }
      handleQuietDataSync({ reason: 'visibility_wake' });
    }
  });

  window.addEventListener('focus', () => {
    handleQuietDataSync({ reason: 'window_focused' });
    if (typeof onWindowReturnForBulkWa === 'function') {
      onWindowReturnForBulkWa();
    }
  });

  window.addEventListener('online', () => {
    setupRealtimeSync();
    handleQuietDataSync({ reason: 'network_online' });
  });
}

function isAnyModalOpen() {
  const modalIds = [
    'customer-modal',
    'trip-modal',
    'batch-status-modal',
    'whatsapp-modal',
    'bulk-whatsapp-modal',
    'customer-card-modal',
    'import-step-2'
  ];
  return modalIds.some(id => {
    const el = document.getElementById(id);
    return el && !el.classList.contains('hidden');
  });
}

async function handleQuietDataSync(info) {
  try {
    const [resTrips, resCust] = await Promise.all([
      fetch(`${API_BASE}/trips`),
      fetch(`${API_BASE}/customers?limit=2000`)
    ]);

    if (resTrips.ok) {
      state.trips = await resTrips.json();
      populateTripSelectors();
    }
    if (resCust.ok) {
      state.customers = await resCust.json();
      state.filteredCustomers = [...state.customers];
      updateStatusCounts();
    }

    // Refresh active screen immediately on device B without requiring manual refresh or icon clicks
    if (!isAnyModalOpen()) {
      const activeEl = document.activeElement;
      const isTypingInBusTable = activeEl && activeEl.closest && activeEl.closest('#bus-supervisor-tbody') && ['INPUT', 'SELECT', 'TEXTAREA'].includes(activeEl.tagName);
      if (state.currentView === 'bus-supervisor') {
        if (!isTypingInBusTable) filterBusSupervisor();
      } else if (state.currentView === 'customers') {
        filterCustomers();
      } else if (state.currentView === 'bulk-cards') {
        renderBulkCards();
      } else if (state.currentView === 'trips') {
        renderTripsGrid();
      } else if (state.currentView === 'dashboard') {
        renderDashboard();
      } else if (state.currentView === 'manifest') {
        renderSupervisorManifest(state.activeTripId || (state.trips[0]?.id));
      } else if (state.currentView === 'archive') {
        renderArchiveView();
      } else if (state.currentView === 'reports') {
        renderReports();
      }
    }
  } catch (err) {
    console.error('Silent sync error:', err);
  }
}

// ==================== DATABASE BACKUP & RESTORE ==================== //

function downloadDbBackup() {
  window.location.href = `${API_BASE}/backup/download`;
  showToast('بدأ تحميل ملف قاعدة البيانات الكامل (.db)', 'info');
}

async function createManualSnapshot() {
  try {
    showToast('جاري حفظ لقطة فورية من قاعدة البيانات...', 'info');
    const res = await fetch(`${API_BASE}/backup/create`, { method: 'POST' });
    const data = await res.json();
    if (res.ok) {
      showToast(data.message || 'تم إنشاء النسخة الاحتياطية بنجاح', 'success');
      await loadBackupsList();
    } else {
      showToast(data.detail || 'فشل إنشاء النسخة الاحتياطية', 'error');
    }
  } catch (err) {
    showToast('حدث خطأ أثناء إنشاء النسخة', 'error');
  }
}

async function loadBackupsList() {
  const container = document.getElementById('backups-list-container');
  if (!container) return;

  try {
    const res = await fetch(`${API_BASE}/backup/list`);
    if (!res.ok) throw new Error('فشل جلب قائمة النسخ');
    const data = await res.json();
    const backups = data.backups || [];

    if (backups.length === 0) {
      container.innerHTML = `
        <div class="text-center py-5 text-slate-400 text-xs">
          لا توجد نسخ احتياطية مسجلة بعد. يتم حفظها تلقائياً عند بدء تشغيل الخادم.
        </div>
      `;
      return;
    }

    container.innerHTML = backups.map(b => `
      <div class="flex items-center justify-between p-2.5 bg-white border border-slate-200 rounded-xl hover:border-brand-300 transition text-xs">
        <div class="flex items-center gap-3">
          <div class="w-7 h-7 rounded-lg bg-emerald-50 text-emerald-700 flex items-center justify-center shrink-0">
            <i class="fa-solid fa-database text-xs"></i>
          </div>
          <div>
            <div class="font-bold text-slate-800 text-left font-mono text-[11px]">${escapeHtml(b.filename)}</div>
            <div class="text-[10px] text-slate-400 flex items-center gap-2 mt-0.5">
              <span><i class="fa-regular fa-clock ml-1"></i>${b.created_at}</span>
              <span>•</span>
              <span><i class="fa-solid fa-hard-drive ml-1"></i>${b.size_kb} كيلوبايت</span>
            </div>
          </div>
        </div>
        <div class="flex items-center gap-1.5">
          <button type="button" onclick="restoreBackupSnapshot('${escapeHtml(b.filename)}')"
            class="px-2.5 py-1 bg-amber-50 hover:bg-amber-100 text-amber-800 font-bold rounded-lg transition border border-amber-200 text-[11px] flex items-center gap-1"
            title="استرجاع قاعدة البيانات من هذه النقطة">
            <i class="fa-solid fa-rotate-left text-[10px]"></i>
            <span>استعادة</span>
          </button>
        </div>
      </div>
    `).join('');
  } catch (err) {
    container.innerHTML = `
      <div class="text-center py-4 text-rose-500 text-xs">فشل تحميل سجل النسخ الاحتياطية</div>
    `;
  }
}

async function restoreBackupSnapshot(filename) {
  const ok = confirm(`تنبيه أمان هام:\nهل أنت متأكد من رغبتك في استعادة قاعدة البيانات إلى النسخة:\n${filename}؟\n\nسيتم استرجاع جميع الرحلات والعملاء كما كانت في هذه اللقطة.`);
  if (!ok) return;

  try {
    showToast('جاري استعادة النسخة الاحتياطية...', 'info');
    const res = await fetch(`${API_BASE}/backup/restore/${encodeURIComponent(filename)}`, { method: 'POST' });
    const data = await res.json();
    if (res.ok) {
      showToast(data.message || 'تمت الاستعادة بنجاح', 'success');
      await initApp();
      navigate('dashboard');
    } else {
      showToast(data.detail || 'فشلت عملية الاستعادة', 'error');
    }
  } catch (err) {
    showToast('حدث خطأ في الاتصال أثناء الاستعادة', 'error');
  }
}

async function uploadBackupDb(input) {
  if (!input.files || input.files.length === 0) return;
  const file = input.files[0];

  const ok = confirm(`تنبيه استعادة:\nهل أنت متأكد من رغبتك في استبدال قاعدة البيانات الحالية بالملف المرفوع:\n"${file.name}"؟`);
  if (!ok) {
    input.value = '';
    return;
  }

  const formData = new FormData();
  formData.append('file', file);

  try {
    showToast('جاري رفع واستعادة ملف قاعدة البيانات...', 'info');
    const res = await fetch(`${API_BASE}/backup/upload`, {
      method: 'POST',
      body: formData
    });
    const data = await res.json();
    if (res.ok) {
      showToast(data.message || 'تمت استعادة قاعدة البيانات بنجاح', 'success');
      input.value = '';
      await initApp();
      navigate('dashboard');
    } else {
      showToast(data.detail || 'فشلت الاستعادة من الملف', 'error');
    }
  } catch (err) {
    showToast('حدث خطأ أثناء رفع الملف', 'error');
  }
}

async function exportDatabaseBackup() {
  try {
    const res = await fetch(`${API_BASE}/backup/export`);
    if (res.ok) {
      const data = await res.json();
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `نسخة_احتياطية_المنفذ_المثالي_${new Date().toISOString().split('T')[0]}.json`;
      a.click();
      URL.revokeObjectURL(url);
      showToast('تم تحميل النسخة الاحتياطية بنجاح', 'success');
    }
  } catch (err) {
    showToast('فشل تصدير النسخة الاحتياطية', 'error');
  }
}

async function resetDemoDataConfirm() {
  const ok = confirm('هل أنت متأكد من إعادة ضبط البيانات التجريبية؟\nسيتم استرجاع 5 رحلات كاملة مع أكثر من 260 راكب.');
  if (!ok) return;

  try {
    const res = await fetch(`${API_BASE}/reset-demo`, { method: 'POST' });
    const data = await res.json();
    if (res.ok) {
      showToast(data.message, 'success');
      await initApp();
      navigate('dashboard');
    } else {
      showToast(data.detail || 'فشل إعادة الضبط', 'error');
    }
  } catch (err) {
    showToast('فشل إعادة الضبط', 'error');
  }
}

// ==================== TOAST NOTIFICATIONS ==================== //

function showToast(message, type = 'info') {
  const container = document.getElementById('toast-container');
  if (!container) return;

  const toast = document.createElement('div');
  toast.className = `p-4 rounded-2xl shadow-xl text-white text-xs sm:text-sm font-bold flex items-center gap-3 transition-all duration-300 transform translate-y-4 opacity-0 pointer-events-auto max-w-sm ${
    type === 'success' ? 'bg-emerald-700' :
    type === 'error' ? 'bg-rose-700' :
    type === 'warning' ? 'bg-amber-600' : 'bg-navy-800'
  }`;

  const icon = type === 'success' ? 'fa-circle-check' :
               type === 'error' ? 'fa-triangle-exclamation' :
               type === 'warning' ? 'fa-bell' : 'fa-info-circle';

  toast.innerHTML = `
    <i class="fa-solid ${icon} text-base"></i>
    <span class="flex-1 leading-snug">${message}</span>
    <button onclick="this.parentElement.remove()" class="text-white/70 hover:text-white"><i class="fa-solid fa-xmark"></i></button>
  `;

  container.appendChild(toast);

  setTimeout(() => {
    toast.classList.remove('translate-y-4', 'opacity-0');
  }, 10);

  setTimeout(() => {
    toast.classList.add('opacity-0', 'translate-y-4');
    setTimeout(() => toast.remove(), 300);
  }, 4000);
}

// ==================== BUS SUPERVISOR (مشرف الباص) ==================== //

function renderBusSupervisorView() {
  const tripSelect = document.getElementById('bus-filter-trip');
  const activeTrips = state.trips.filter(t => t.status === 'active' || !t.status);
  if (tripSelect && activeTrips.length > 0) {
    tripSelect.innerHTML = activeTrips.map(t => 
      `<option value="${t.id}" ${t.id === (busFilterState.tripId || state.activeTripId) ? 'selected' : ''}>${t.name} (${t.hijri_date || ''})</option>`
    ).join('');
    if (!busFilterState.tripId || !activeTrips.some(t => t.id === busFilterState.tripId)) {
      busFilterState.tripId = (activeTrips.find(t => t.id === state.activeTripId) || activeTrips[0]).id;
    }
  }
  populateWhatsAppFormulaSelectors();
  filterBusSupervisor();
}

function onBusTripChange(val) {
  busFilterState.tripId = parseInt(val, 10);
  localStorage.setItem('manfath_bus_trip', busFilterState.tripId);
  filterBusSupervisor();
}

function setBusStatusFilter(status) {
  busFilterState.status = status;
  document.querySelectorAll('.bus-status-btn').forEach(btn => {
    btn.classList.remove('active', 'bg-slate-800', 'text-white');
    btn.classList.add('bg-slate-100');
  });
  const map = {
    'الكل': 'bus-filter-all',
    'مؤكد': 'bus-filter-confirmed',
    'مسجل': 'bus-filter-registered',
    'عدم الحضور': 'bus-filter-noshow'
  };
  const activeBtn = document.getElementById(map[status]);
  if (activeBtn) {
    activeBtn.classList.add('active', 'bg-slate-800', 'text-white');
    activeBtn.classList.remove('bg-slate-100');
  }
  filterBusSupervisor();
}

function filterBusSupervisor() {
  const q = (document.getElementById('bus-search-input')?.value || '').trim().toLowerCase();
  const tripId = busFilterState.tripId || (state.activeTripId || (state.trips[0]?.id));
  const pickup = document.getElementById('bus-filter-pickup')?.value || 'الكل';
  const status = busFilterState.status;

  const tripCustomers = state.customers.filter(c => c.trip_id == tripId);

  // Update Trip Level Stats
  const totalCount = tripCustomers.length;
  const confCount = tripCustomers.filter(c => c.status === 'مؤكد').length;
  const regCount = tripCustomers.filter(c => c.status === 'مسجل').length;
  const noShowCount = tripCustomers.filter(c => c.status === 'عدم الحضور').length;
  const revenue = tripCustomers.reduce((acc, c) => acc + (parseFloat(normalizeTicketPrice(c.ticket_price)) || 0), 0);

  if (document.getElementById('bus-stat-total')) document.getElementById('bus-stat-total').textContent = totalCount;
  if (document.getElementById('bus-stat-confirmed')) document.getElementById('bus-stat-confirmed').textContent = confCount;
  if (document.getElementById('bus-stat-noshow')) document.getElementById('bus-stat-noshow').textContent = noShowCount;
  if (document.getElementById('bus-stat-revenue')) document.getElementById('bus-stat-revenue').textContent = `${revenue.toLocaleString()} ريال`;

  if (document.getElementById('bus-count-all')) document.getElementById('bus-count-all').textContent = totalCount;
  if (document.getElementById('bus-count-confirmed')) document.getElementById('bus-count-confirmed').textContent = confCount;
  if (document.getElementById('bus-count-registered')) document.getElementById('bus-count-registered').textContent = regCount;
  if (document.getElementById('bus-count-noshow')) document.getElementById('bus-count-noshow').textContent = noShowCount;

  const filtered = tripCustomers.filter(c => {
    if (q) {
      const matchName = (c.full_name || '').toLowerCase().includes(q);
      const matchSeat = (c.seat_number || '').includes(q);
      const matchHotel = (c.hotel_name || '').toLowerCase().includes(q);
      if (!matchName && !matchSeat && !matchHotel) return false;
    }
    if (pickup !== 'الكل' && !c.pickup_point.includes(pickup)) return false;
    if (status !== 'الكل' && c.status !== status) return false;
    return true;
  });

  renderBusSupervisorTable(filtered);
}

const BUS_FAMILY_COLORS = [
  { key: '#dbeafe', accent: '#2563eb', label: 'أزرق سماوي' },
  { key: '#dcfce7', accent: '#16a34a', label: 'أخضر نعناعي' },
  { key: '#fef3c7', accent: '#d97706', label: 'أصفر ذهبي' },
  { key: '#fce7f3', accent: '#db2777', label: 'وردي' },
  { key: '#ede9fe', accent: '#7c3aed', label: 'بنفسجي' },
  { key: '#ffedd5', accent: '#ea580c', label: 'برتقالي' },
  { key: '#cffafe', accent: '#0891b2', label: 'فيروزي' },
  { key: '#fee2e2', accent: '#dc2626', label: 'أحمر فاتح' },
  { key: '#e2e8f0', accent: '#475569', label: 'رمادي' }
];

function getBusNameColorStyle(colorVal) {
  if (!colorVal || !colorVal.trim()) return '';
  const preset = BUS_FAMILY_COLORS.find(p => p.key.toLowerCase() === colorVal.toLowerCase());
  const bg = preset ? preset.key : colorVal;
  const accent = preset ? preset.accent : colorVal;
  return `background-color: ${bg} !important; border-right: 4px solid ${accent} !important; -webkit-print-color-adjust: exact; print-color-adjust: exact;`;
}

function getBusColorDotColor(colorVal) {
  if (!colorVal || !colorVal.trim()) return '';
  const preset = BUS_FAMILY_COLORS.find(p => p.key.toLowerCase() === colorVal.toLowerCase());
  return preset ? preset.accent : colorVal;
}

function closeBusColorPopover() {
  const existing = document.getElementById('bus-name-color-popover');
  if (existing) existing.remove();
}

function openBusNameColorPicker(event, custId) {
  event.stopPropagation();
  closeBusColorPopover();

  const cust = state.customers.find(c => c.id === custId);
  if (!cust) return;
  const currentColor = (cust.name_color || '').trim();
  const btnRect = event.currentTarget.getBoundingClientRect();

  const pop = document.createElement('div');
  pop.id = 'bus-name-color-popover';
  pop.className = 'no-print fixed z-[9999] bg-white rounded-2xl shadow-2xl border border-slate-200 p-3 w-64 text-right fade-in';
  pop.onclick = (e) => e.stopPropagation();

  const swatchesHtml = BUS_FAMILY_COLORS.map(c => {
    const isSel = currentColor.toLowerCase() === c.key.toLowerCase();
    return `
      <button type="button" onclick="applyBusCustomerNameColor(${custId}, '${c.key}')"
        title="${c.label}"
        class="w-7 h-7 rounded-full border-2 transition transform hover:scale-110 flex items-center justify-center ${isSel ? 'ring-2 ring-slate-800 ring-offset-1 scale-110' : ''}"
        style="background-color: ${c.key}; border-color: ${c.accent};">
        ${isSel ? `<i class="fa-solid fa-check text-[10px]" style="color:${c.accent}"></i>` : ''}
      </button>
    `;
  }).join('');

  pop.innerHTML = `
    <div class="flex items-center justify-between pb-2 mb-2 border-b border-slate-100">
      <span class="text-xs font-black text-slate-800 truncate max-w-[180px]">تلوين خانة: ${cust.full_name}</span>
      <button type="button" onclick="closeBusColorPopover()" class="text-slate-400 hover:text-slate-700 text-xs p-0.5">
        <i class="fa-solid fa-xmark"></i>
      </button>
    </div>
    <p class="text-[10px] text-slate-500 font-semibold mb-2">اختر لوناً لتمييز أفراد العائلة الواحدة:</p>
    <div class="flex flex-wrap items-center gap-2 mb-3">
      ${swatchesHtml}
    </div>
    <div class="flex items-center justify-between gap-2 pt-2 border-t border-slate-100">
      <label class="flex items-center gap-1.5 text-[11px] font-bold text-slate-600 cursor-pointer hover:text-teal-700">
        <input type="color" value="${currentColor && currentColor.startsWith('#') ? currentColor : '#bae6fd'}"
          onchange="applyBusCustomerNameColor(${custId}, this.value)"
          class="w-6 h-6 rounded cursor-pointer border border-slate-300 p-0">
        <span>لون مخصص</span>
      </label>
      <button type="button" onclick="applyBusCustomerNameColor(${custId}, '')"
        class="px-2.5 py-1 bg-slate-100 hover:bg-rose-50 text-slate-600 hover:text-rose-700 rounded-lg text-[11px] font-bold transition flex items-center gap-1">
        <i class="fa-solid fa-eraser text-[10px]"></i>
        <span>بدون لون</span>
      </button>
    </div>
  `;

  document.body.appendChild(pop);

  // Position cleanly near the button without going off-screen
  const popRect = pop.getBoundingClientRect();
  let top = btnRect.bottom + 6;
  if (top + popRect.height > window.innerHeight - 12) {
    top = Math.max(12, btnRect.top - popRect.height - 6);
  }
  let left = btnRect.left - popRect.width + btnRect.width;
  if (left < 12) left = 12;
  if (left + popRect.width > window.innerWidth - 12) {
    left = window.innerWidth - popRect.width - 12;
  }
  pop.style.top = `${top}px`;
  pop.style.left = `${left}px`;
}

if (typeof document !== 'undefined') {
  document.addEventListener('click', () => {
    closeBusColorPopover();
  });
}

async function applyBusCustomerNameColor(custId, colorVal) {
  closeBusColorPopover();
  await updateBusCustomerField(custId, 'name_color', colorVal || '');
}

function renderBusSupervisorTable(list) {
  const tbody = document.getElementById('bus-supervisor-tbody');
  const counter = document.getElementById('bus-table-counter');
  if (!tbody) return;

  if (counter) counter.textContent = `${list.length} راكب معروض`;

  tbody.innerHTML = '';
  if (list.length === 0) {
    tbody.innerHTML = `<tr><td colspan="7" class="text-center py-12 text-slate-400 font-bold">لا يوجد ركاب مطابقين للبحث</td></tr>`;
    return;
  }

  // Sort by seat number ascending
  list.sort((a, b) => (parseInt(a.seat_number, 10) || 999) - (parseInt(b.seat_number, 10) || 999));

  list.forEach((c, idx) => {
    const isNoShow = c.status === 'عدم الحضور';
    const nameColor = (c.name_color || '').trim();
    const nameCellStyle = getBusNameColorStyle(nameColor);
    const dotColor = getBusColorDotColor(nameColor);

    let waPhone = (c.phone || '').replace(/\D/g, '');
    if (waPhone.startsWith('05')) waPhone = '966' + waPhone.substring(1);
    else if (waPhone.startsWith('5')) waPhone = '966' + waPhone;

    const defaultMsg = state.settings.whatsapp_template || "السلام عليكم ورحمة الله وبركاته، معك مشرف الحافلة من المنفذ المثالي لرحلة [{trip_name}]. نود الاطمئنان والتأكيد على صعودك ومقعدك رقم ({seat_number}).";
    const customMsg = encodeURIComponent(defaultMsg.replace('{trip_name}', c.trip_name || '').replace('{seat_number}', c.seat_number || '-'));
    const waLink = `https://wa.me/${waPhone}?text=${customMsg}`;
    const callLink = `tel:${c.phone}`;

    // Options for 1 to 50
    let seatOptions = '<option value="">(1-50)</option>';
    for (let s = 1; s <= 50; s++) {
      seatOptions += `<option value="${s}" ${String(c.seat_number) === String(s) ? 'selected' : ''}>مقعد ${s}</option>`;
    }

    const tr = document.createElement('tr');
    if (isNoShow) tr.classList.add('bg-rose-50/60');

    tr.innerHTML = `
      <td class="text-center text-slate-400 font-mono text-xs">${idx + 1}</td>
      
      <!-- 1. اسم الراكب + تلوين العوائل -->
      <td style="${nameCellStyle}" class="transition-colors">
        <div class="flex items-center justify-between gap-2">
          <div class="flex items-center gap-2 min-w-0">
            <span onclick="openCustomerCard(${c.id})" class="font-bold text-slate-900 hover:text-teal-700 cursor-pointer text-sm">
              ${c.full_name}
            </span>
            <span class="text-[10px] font-bold px-2 py-0.5 rounded-full shrink-0 ${c.pickup_point.includes('شقراء') ? 'badge-shaqra' : 'badge-dawadmi'}">
              ${c.pickup_point}
            </span>
          </div>
          <button type="button" onclick="openBusNameColorPicker(event, ${c.id})"
            title="${nameColor ? 'تغيير أو إزالة لون خانة الاسم' : 'تلوين خانة الاسم (لتمييز العائلة)'}"
            class="no-print w-6 h-6 rounded-full border flex items-center justify-center shrink-0 transition hover:scale-110 shadow-2xs ${nameColor ? 'border-white ring-1 ring-slate-300' : 'bg-white border-slate-300 text-slate-400 hover:text-teal-600 hover:border-teal-400'}"
            style="${dotColor ? `background-color: ${dotColor};` : ''}">
            ${dotColor ? '<i class="fa-solid fa-palette text-[10px] text-white"></i>' : '<i class="fa-solid fa-palette text-[10px]"></i>'}
          </button>
        </div>
      </td>

      <!-- 2. رقم المقعد (1 إلى 50 أو يدوي) -->
      <td>
        <div class="flex items-center gap-1.5">
          <select onchange="updateBusCustomerSeatSelect(${c.id}, this.value)"
            class="p-1.5 text-xs bg-slate-50 border border-slate-300 rounded-lg focus:ring-2 focus:ring-teal-500 focus:bg-white font-black text-navy-900 w-28 cursor-pointer">
            ${seatOptions}
          </select>
          <input type="text" value="${c.seat_number || ''}" onchange="updateBusCustomerField(${c.id}, 'seat_number', this.value)"
            placeholder="يدوي" title="كتابة رقم المقعد يدوياً"
            class="p-1.5 text-xs text-center font-black bg-white border border-slate-300 rounded-lg w-14 focus:ring-2 focus:ring-teal-500">
        </div>
      </td>

      <!-- 3. اسم الفندق -->
      <td>
        <input type="text" value="${c.hotel_name || ''}" onchange="updateBusCustomerField(${c.id}, 'hotel_name', this.value)"
          placeholder="اسم الفندق"
          class="p-1.5 text-xs bg-slate-50 border border-slate-300 rounded-lg w-full focus:bg-white focus:ring-2 focus:ring-teal-500 font-medium">
      </td>

      <!-- 4. حالة الحضور -->
      <td>
        <select onchange="updateBusCustomerField(${c.id}, 'status', this.value)"
          class="text-xs font-bold py-1.5 px-2.5 rounded-lg border focus:outline-none w-full cursor-pointer ${getStatusSelectClass(c.status)}">
          <option value="مؤكد" ${c.status === 'مؤكد' ? 'selected' : ''}>مؤكد (حاضر) ✅</option>
          <option value="مسجل" ${c.status === 'مسجل' ? 'selected' : ''}>مسجل</option>
          <option value="عدم الحضور" ${c.status === 'عدم الحضور' ? 'selected' : ''}>عدم الحضور ⚠️</option>
          <option value="ملغي" ${c.status === 'ملغي' ? 'selected' : ''}>ملغي ❌</option>
        </select>
      </td>

      <!-- 5. المبلغ المتبقي -->
      <td>
        <div class="flex items-center gap-1">
          <input type="text" inputmode="decimal" dir="ltr" value="${normalizeTicketPrice(c.ticket_price)}" data-last-saved="${normalizeTicketPrice(c.ticket_price)}"
            oninput="onBusPriceInput(${c.id}, this)"
            onchange="commitBusPriceInput(${c.id}, this)"
            onblur="commitBusPriceInput(${c.id}, this)"
            class="p-1.5 text-xs text-center font-mono font-bold bg-teal-50/60 border border-teal-200 rounded-lg w-20 focus:bg-white focus:ring-2 focus:ring-teal-500">
          <span class="text-xs font-bold text-slate-500">ريال</span>
        </div>
      </td>

      <!-- 6. تواصل وإجراءات -->
      <td class="text-center">
        <div class="inline-flex items-center gap-1.5">
          <button onclick="openWhatsAppModal(${c.id})" title="مراسلة واتساب فوراً (اختيار الصيغة)"
            class="p-2 bg-emerald-50 text-emerald-700 hover:bg-emerald-600 hover:text-white rounded-xl transition flex items-center justify-center text-sm shadow-sm">
            <i class="fa-brands fa-whatsapp"></i>
          </button>
          <a href="${callLink}" title="اتصال هاتفي مباشر"
            class="p-2 bg-blue-50 text-blue-700 hover:bg-blue-600 hover:text-white rounded-xl transition flex items-center justify-center text-xs shadow-sm">
            <i class="fa-solid fa-phone"></i>
          </a>
          <button onclick="openEditCustomerModal(${c.id})" title="تعديل تفصيلي للبيانات"
            class="p-2 bg-slate-100 text-slate-600 hover:bg-slate-200 rounded-xl transition text-xs shadow-sm">
            <i class="fa-solid fa-pen"></i>
          </button>
        </div>
      </td>
    `;
    tbody.appendChild(tr);
  });
}

async function updateBusCustomerSeatSelect(id, newSeat) {
  if (!newSeat) return;
  await updateBusCustomerField(id, 'seat_number', newSeat);
}

function onBusPriceInput(id, inputEl) {
  const cust = state.customers.find(c => c.id === id);
  if (!cust || !inputEl) return;
  const normalized = normalizeTicketPrice(inputEl.value);
  cust.ticket_price = normalized;

  // Live-update revenue badge without re-rendering table (preserves focus while typing)
  const tripId = document.getElementById('bus-trip-select')?.value || state.activeTripId;
  const tripCustomers = state.customers.filter(c => c.trip_id == tripId);
  const revenue = tripCustomers.reduce((acc, c) => acc + (parseFloat(normalizeTicketPrice(c.ticket_price)) || 0), 0);
  const revEl = document.getElementById('bus-stat-revenue');
  if (revEl) revEl.textContent = `${revenue.toLocaleString()} ريال`;

  // If this customer's card modal is open, refresh it immediately
  if (state.selectedCustomerForCard && state.selectedCustomerForCard.id === id) {
    const priceEl = document.getElementById('card-ticket-price');
    if (priceEl) priceEl.textContent = formatTicketPriceDisplay(normalized);
  }
}

async function commitBusPriceInput(id, inputEl) {
  if (!inputEl) return;
  const normalized = normalizeTicketPrice(inputEl.value);
  inputEl.value = normalized;
  if (inputEl.dataset.lastSaved === normalized) return;
  inputEl.dataset.lastSaved = normalized;
  await updateBusCustomerField(id, 'ticket_price', normalized, { skipBusRerender: true });
}

async function updateBusCustomerField(id, field, value, options = {}) {
  const cust = state.customers.find(c => c.id === id);
  if (!cust) return;

  const finalVal = field === 'ticket_price' ? normalizeTicketPrice(value) : value;
  const prevVal = cust[field];
  // Optimistically update local state immediately so opening the passenger card never shows stale value
  cust[field] = finalVal;
  if (field === 'ticket_price' && state.selectedCustomerForCard && state.selectedCustomerForCard.id === id) {
    const priceEl = document.getElementById('card-ticket-price');
    if (priceEl) priceEl.textContent = formatTicketPriceDisplay(finalVal);
  }

  const payload = { [field]: finalVal };
  try {
    const res = await fetch(`${API_BASE}/customers/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (res.ok) {
      cust[field] = finalVal;
      updateStatusCounts();
      showToast('تم تحديث البيانات بنجاح', 'success');
      if (!options.skipBusRerender) {
        filterBusSupervisor();
      } else {
        const tripId = document.getElementById('bus-trip-select')?.value || state.activeTripId;
        const tripCustomers = state.customers.filter(c => c.trip_id == tripId);
        const revenue = tripCustomers.reduce((acc, c) => acc + (parseFloat(normalizeTicketPrice(c.ticket_price)) || 0), 0);
        const revEl = document.getElementById('bus-stat-revenue');
        if (revEl) revEl.textContent = `${revenue.toLocaleString()} ريال`;
      }
      if (state.currentView === 'customers') renderCustomersTable();
      if (state.currentView === 'bulk-cards') renderBulkCards();
    } else {
      cust[field] = prevVal;
      showToast('فشل تحديث البيانات', 'error');
    }
  } catch (err) {
    cust[field] = prevVal;
    showToast('حدث خطأ في الاتصال', 'error');
  }
}

function printBusSupervisorList() {
  window.print();
}

// ==================== BATCH STATUS UPDATE (تعديل الحالات دفعة واحدة) ==================== //

let selectedBatchTarget = 'مسجل';

function openBatchStatusModal() {
  populateTripSelectors();
  const tripSel = document.getElementById('batch-status-trip-select');
  if (tripSel) {
    const activeTrips = state.trips.filter(t => t.status === 'active' || !t.status);
    if (busFilterState.tripId && activeTrips.some(t => t.id === busFilterState.tripId)) {
      tripSel.value = busFilterState.tripId;
    } else if (state.activeTripId && activeTrips.some(t => t.id === state.activeTripId)) {
      tripSel.value = state.activeTripId;
    } else if (activeTrips.length > 0) {
      tripSel.value = activeTrips[0].id;
    }
  }

  const fromSel = document.getElementById('batch-status-from');
  if (fromSel) fromSel.value = 'الكل';

  selectBatchTargetStatus('مسجل');
  updateBatchStatusPreview();

  const modal = document.getElementById('batch-status-modal');
  if (modal) modal.classList.remove('hidden');
}

function closeBatchStatusModal() {
  const modal = document.getElementById('batch-status-modal');
  if (modal) modal.classList.add('hidden');
}

function selectBatchTargetStatus(val) {
  selectedBatchTarget = val;
  const radios = document.querySelectorAll('input[name="batch-target-status"]');
  radios.forEach(r => {
    if (r.value === val) r.checked = true;
  });

  document.querySelectorAll('.batch-status-opt').forEach(opt => {
    const input = opt.querySelector('input');
    if (input && input.value === val) {
      opt.classList.add('border-teal-500', 'bg-teal-50/60');
      opt.classList.remove('border-slate-200', 'bg-white', 'border-amber-400');
    } else {
      opt.classList.remove('border-teal-500', 'bg-teal-50/60', 'border-amber-400');
      opt.classList.add('border-slate-200', 'bg-white');
    }
  });

  updateBatchStatusPreview();
}

function setBatchStatusPreset(fromVal, targetVal) {
  const fromSel = document.getElementById('batch-status-from');
  if (fromSel) fromSel.value = fromVal;
  selectBatchTargetStatus(targetVal);
}

function updateBatchStatusPreview() {
  const tripSel = document.getElementById('batch-status-trip-select');
  const fromSel = document.getElementById('batch-status-from');
  const previewText = document.getElementById('batch-status-preview-text');
  const submitBtn = document.getElementById('batch-status-submit-btn');

  if (!tripSel || !fromSel || !previewText) return;

  const tripId = parseInt(tripSel.value, 10);
  const fromStatus = fromSel.value;
  const trip = state.trips.find(t => t.id === tripId);

  if (!tripId) {
    previewText.textContent = 'يرجى اختيار الرحلة أولاً';
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.classList.add('opacity-50', 'cursor-not-allowed');
    }
    return;
  }

  const matchedCustomers = state.customers.filter(c => {
    if (c.trip_id !== tripId) return false;
    if (fromStatus === 'الكل') return true;
    return c.status === fromStatus;
  });

  const count = matchedCustomers.length;
  const tripName = trip ? trip.name : '';

  if (count === 0) {
    previewText.innerHTML = `<span class="text-amber-800">⚠️ لا يوجد أي ركاب ينطبق عليهم هذا الشرط في رحلة "${tripName}" (${fromStatus === 'الكل' ? 'الرحلة فارغة' : `لا يوجد ركاب بحالة ${fromStatus}`}).</span>`;
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.classList.add('opacity-50', 'cursor-not-allowed');
    }
  } else {
    previewText.innerHTML = `سيتم تعديل <span class="font-black text-sm text-teal-800 underline px-1">${count} راكب</span> في رحلة "${tripName}" من حالة <span class="bg-slate-200 text-slate-800 px-1.5 py-0.5 rounded text-[11px]">${fromStatus}</span> إلى <span class="bg-teal-600 text-white px-1.5 py-0.5 rounded text-[11px]">${selectedBatchTarget}</span>.`;
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.classList.remove('opacity-50', 'cursor-not-allowed');
    }
  }
}

async function executeBatchStatusUpdate() {
  const tripSel = document.getElementById('batch-status-trip-select');
  const fromSel = document.getElementById('batch-status-from');
  const submitBtn = document.getElementById('batch-status-submit-btn');

  if (!tripSel || !fromSel) return;

  const tripId = parseInt(tripSel.value, 10);
  const fromStatus = fromSel.value;
  const targetStatus = selectedBatchTarget;
  const trip = state.trips.find(t => t.id === tripId);
  const tripName = trip ? trip.name : '';

  const confirmMsg = `هل أنت متأكد من رغبتك بتعديل حالات الركاب في رحلة "${tripName}"؟\n- الحالة السابقة: ${fromStatus}\n- الحالة الجديدة: ${targetStatus}`;
  if (!confirm(confirmMsg)) return;

  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> جاري التعديل...`;
  }

  try {
    const payload = {
      trip_id: tripId,
      status: targetStatus,
      previous_status: fromStatus === 'الكل' ? null : fromStatus
    };

    const res = await fetch(`${API_BASE}/customers/batch-status`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });

    const data = await res.json();
    if (res.ok && data.success) {
      showToast(`تم بنجاح تعديل حالة ${data.updated_count} راكب إلى (${targetStatus})`, 'success');
      
      // Update local state customers
      state.customers.forEach(c => {
        if (c.trip_id === tripId) {
          if (fromStatus === 'الكل' || c.status === fromStatus) {
            c.status = targetStatus;
          }
        }
      });

      closeBatchStatusModal();
      
      // Refresh current view
      if (state.currentView === 'customers') {
        filterCustomers();
      } else if (state.currentView === 'bus-supervisor') {
        filterBusSupervisor();
      } else if (state.currentView === 'manifest') {
        renderSupervisorManifest(tripId);
      } else {
        renderDashboard();
      }
    } else {
      showToast(data.detail || 'حدث خطأ أثناء تعديل الحالات', 'error');
    }
  } catch (err) {
    console.error('Batch status update error:', err);
    showToast('فشل الاتصال بالخادم لتحديث الحالات', 'error');
  } finally {
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.innerHTML = `<i class="fa-solid fa-check-double"></i> <span>تطبيق التعديل على الركاب</span>`;
    }
  }
}

// ==================== MULTI-FORMULA WHATSAPP MODAL ==================== //

let currentWaCustomer = null;
let currentWaFormulaIdx = 1;

function formatCustomerWhatsAppMessage(rawTemplate, cust) {
  if (!rawTemplate) return '';
  const s = state.settings || {};
  let msg = rawTemplate;
  msg = msg.replace(/{trip_name}/g, cust.trip_name || '');
  msg = msg.replace(/{customer_name}|{name}/g, cust.full_name || '');
  msg = msg.replace(/{seat_number}|{seat}/g, cust.seat_number ? String(cust.seat_number) : '-');
  msg = msg.replace(/{pickup_point}|{pickup}/g, cust.pickup_point || '');
  msg = msg.replace(/{hotel_name}|{hotel}/g, cust.hotel_name || cust.trip_hotel || '');
  msg = msg.replace(/{room_number}|{room}/g, cust.room_number ? String(cust.room_number) : '-');
  msg = msg.replace(/{remaining_balance}|{ticket_price}|{price}/g, normalizeTicketPrice(cust.ticket_price));
  msg = msg.replace(/{hijri_date}|{date}/g, cust.trip_hijri_date || cust.registered_at || '');
  msg = msg.replace(/{phone}/g, cust.phone || '');
  msg = msg.replace(/{national_id}/g, cust.national_id || '');
  msg = msg.replace(/{org_name}/g, s.org_name || 'المنفذ المثالي');
  return msg;
}

function openWhatsAppModal(customerId, formulaIdx) {
  const cust = state.customers.find(c => c.id === customerId);
  if (!cust) {
    showToast('لم يتم العثور على بيانات العميل', 'error');
    return;
  }
  currentWaCustomer = cust;

  const busSelect = document.getElementById('bus-wa-template-select');
  const activeDefault = state.settings?.whatsapp_active_template || '1';
  currentWaFormulaIdx = formulaIdx || (busSelect ? parseInt(busSelect.value, 10) : parseInt(activeDefault, 10)) || 1;

  // Fill passenger details banner
  const nameEl = document.getElementById('wa-modal-cust-name');
  const phoneEl = document.getElementById('wa-modal-cust-phone');
  const tripEl = document.getElementById('wa-modal-cust-trip');
  const seatEl = document.getElementById('wa-modal-cust-seat');
  const pickupEl = document.getElementById('wa-modal-cust-pickup');
  const idEl = document.getElementById('wa-modal-cust-id');

  if (nameEl) nameEl.textContent = cust.full_name;
  if (phoneEl) phoneEl.textContent = cust.phone;
  if (tripEl) tripEl.textContent = cust.trip_name || 'الرحلة';
  if (seatEl) seatEl.textContent = `مقعد: ${cust.seat_number || '-'}`;
  if (pickupEl) pickupEl.textContent = cust.pickup_point || '-';
  if (idEl) idEl.value = cust.id;

  renderWhatsAppModalFormulaButtons();
  updateWhatsAppModalPreview();

  const autoBtn = document.getElementById('btn-wa-modal-auto-send');
  if (autoBtn) {
    autoBtn.classList.toggle('hidden', !waAutoState.connected);
  }
  refreshAutoWhatsAppStatus(false);

  const modal = document.getElementById('whatsapp-modal');
  if (modal) modal.classList.remove('hidden');
}

function renderWhatsAppModalFormulaButtons() {
  const container = document.getElementById('wa-modal-formula-buttons');
  if (!container) return;
  const s = state.settings || {};

  container.innerHTML = '';
  for (let i = 1; i <= 7; i++) {
    const title = s[`whatsapp_title_${i}`] || (i === 1 ? 'صيغة 1 (الأساسية / تأكيد الحجز)' : `صيغة ${i}`);
    const tpl = s[`whatsapp_template_${i}`] || (i === 1 ? (s.whatsapp_template || '') : '');
    const isBlank = !tpl || !tpl.trim();
    const isSelected = i === currentWaFormulaIdx;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.onclick = () => selectWhatsAppModalFormula(i);
    btn.className = `p-2.5 rounded-xl border text-right transition flex items-center justify-between ${
      isSelected
        ? 'border-emerald-600 bg-emerald-50 text-emerald-900 ring-2 ring-emerald-500 font-black'
        : 'border-slate-200 bg-white hover:bg-slate-50 text-slate-700 font-bold'
    }`;

    btn.innerHTML = `
      <div class="flex items-center gap-2">
        <span class="w-6 h-6 rounded-full flex items-center justify-center text-xs font-mono font-black ${
          isSelected ? 'bg-emerald-600 text-white' : 'bg-slate-100 text-slate-600'
        }">${i}</span>
        <span class="text-xs truncate max-w-[150px]">${title}</span>
      </div>
      ${isBlank ? '<span class="text-[10px] text-amber-600 bg-amber-50 px-1.5 py-0.5 rounded font-normal">فارغة</span>' : ''}
    `;
    container.appendChild(btn);
  }
}

function selectWhatsAppModalFormula(idx) {
  currentWaFormulaIdx = idx;
  renderWhatsAppModalFormulaButtons();
  updateWhatsAppModalPreview();
}

function updateWhatsAppModalPreview() {
  if (!currentWaCustomer) return;
  const s = state.settings || {};
  const tpl = s[`whatsapp_template_${currentWaFormulaIdx}`] || (currentWaFormulaIdx === 1 ? (s.whatsapp_template || '') : '');
  const previewBox = document.getElementById('wa-modal-preview-text');
  if (previewBox) {
    if (!tpl || !tpl.trim()) {
      previewBox.value = '';
      previewBox.placeholder = `هذه الصيغة (${currentWaFormulaIdx}) فارغة حالياً. يمكنك كتابة رسالة هنا مباشرة أو تعبئتها من قسم الإعدادات.`;
    } else {
      previewBox.value = formatCustomerWhatsAppMessage(tpl, currentWaCustomer);
    }
  }
}

function closeWhatsAppModal() {
  const modal = document.getElementById('whatsapp-modal');
  if (modal) modal.classList.add('hidden');
  currentWaCustomer = null;
}

function copyWhatsAppModalText() {
  const previewBox = document.getElementById('wa-modal-preview-text');
  if (!previewBox || !previewBox.value.trim()) {
    showToast('لا يوجد نص للنسخ', 'warning');
    return;
  }
  navigator.clipboard.writeText(previewBox.value).then(() => {
    showToast('تم نسخ نص الرسالة بنجاح', 'success');
  }).catch(() => {
    showToast('تعذر النسخ تلقائياً، يرجى النسخ يدوياً', 'warning');
  });
}

function normalizeWhatsAppPhone(rawPhone) {
  if (!rawPhone) return '';
  const arMap = {
    '٠':'0','١':'1','٢':'2','٣':'3','٤':'4','٥':'5','٦':'6','٧':'7','٨':'8','٩':'9',
    '۰':'0','۱':'1','۲':'2','۳':'3','۴':'4','۵':'5','۶':'6','۷':'7','۸':'8','۹':'9'
  };
  let digits = String(rawPhone).replace(/[٠-٩۰-۹]/g, d => arMap[d] || d).replace(/\D/g, '');
  if (digits.startsWith('00966')) digits = digits.substring(2);
  else if (digits.startsWith('05') && digits.length === 10) digits = '966' + digits.substring(1);
  else if (digits.startsWith('5') && digits.length === 9) digits = '966' + digits;
  else if (digits.startsWith('00')) digits = digits.substring(2);
  return digits;
}

function buildWhatsAppUrl(waPhone, msgText, targetType = 'app') {
  const encoded = encodeURIComponent(msgText || '');
  if (targetType === 'web') {
    return `https://web.whatsapp.com/send?phone=${waPhone}&text=${encoded}`;
  }
  return `https://api.whatsapp.com/send?phone=${waPhone}&text=${encoded}`;
}

async function sendWhatsAppModalAutoDirect() {
  if (!currentWaCustomer) return;
  const previewBox = document.getElementById('wa-modal-preview-text');
  const msgText = previewBox ? previewBox.value.trim() : '';
  if (!msgText) {
    showToast('يرجى كتابة نص الرسالة أولاً', 'warning');
    return;
  }

  const btn = document.getElementById('btn-wa-modal-auto-send');
  const slotName = getWaSlotDisplayName(waAutoState.activeSlot);
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i><span>جاري الإرسال من (${slotName})...</span>`;
  }
  try {
    const res = await fetch(`${API_BASE}/whatsapp/send-single`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ slot: waAutoState.activeSlot, phone: currentWaCustomer.phone, message: msgText })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || 'فشل الإرسال التلقائي');
    showToast(`تم إرسال الرسالة تلقائياً إلى (${currentWaCustomer.full_name}) عبر رقم (${slotName}) ✅`, 'success');
    closeWhatsAppModal();
  } catch (err) {
    showToast(err.message || 'تعذر الإرسال التلقائي', 'error');
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = `<i class="fa-solid fa-bolt text-amber-300"></i><span id="btn-wa-modal-auto-send-label">إرسال تلقائي من (${slotName})</span>`;
    }
  }
}

function sendWhatsAppModalDirect() {
  if (!currentWaCustomer) return;
  const previewBox = document.getElementById('wa-modal-preview-text');
  const msgText = previewBox ? previewBox.value.trim() : '';

  const waPhone = normalizeWhatsAppPhone(currentWaCustomer.phone);
  if (!waPhone) {
    showToast('رقم جوال العميل غير صالح', 'warning');
    return;
  }

  const waLink = buildWhatsAppUrl(waPhone, msgText, 'app');
  window.open(waLink, '_blank');
  closeWhatsAppModal();
}

// ==================== BUILT-IN FREE WHATSAPP AUTO-ENGINE (4 INDEPENDENT SUPERVISORS) ==================== //

const WA_SLOT_ICONS = {
  1: 'fa-user-tie',
  2: 'fa-user-shield',
  3: 'fa-user-check',
  4: 'fa-user-gear'
};

let waAutoState = {
  activeSlot: parseInt(localStorage.getItem('manfath_wa_slot') || '1', 10) || 1,
  slotNames: { '1': 'المشرف 1', '2': 'المشرف 2', '3': 'المشرف 3', '4': 'المشرف 4' },
  slots: {},
  available: true,
  status: 'disconnected',
  connected: false,
  connected_phone: '',
  qr_svg: '',
  pair_code: '',
  last_error: '',
  pollTimer: null,
  jobPollTimer: null,
  serverJobActive: false,
  failedIds: new Set()
};

if (waAutoState.activeSlot < 1 || waAutoState.activeSlot > 4) {
  waAutoState.activeSlot = 1;
}

function getWaSlotDisplayName(slotNum) {
  const k = String(slotNum || waAutoState.activeSlot || 1);
  return waAutoState.slotNames[k] || state.settings?.[`wa_slot_name_${k}`] || `المشرف ${k}`;
}

function selectWaSupervisorSlot(slotNum) {
  const s = Math.max(1, Math.min(4, parseInt(slotNum, 10) || 1));
  if (s === waAutoState.activeSlot && waAutoState.slots[String(s)]) {
    renderWaSlotSwitchers();
    return;
  }
  waAutoState.activeSlot = s;
  localStorage.setItem('manfath_wa_slot', String(s));

  stopAutoWaStatusPolling();
  stopServerJobPolling();
  waAutoState.serverJobActive = false;

  // Hide previous slot's banner & inline QR cleanly before loading the newly selected supervisor
  const banner = document.getElementById('bulk-wa-queue-banner');
  if (banner && !bulkWaState.queueActive) banner.classList.add('hidden');
  const startBtn = document.getElementById('btn-start-bulk-wa');
  if (startBtn && !bulkWaState.queueActive) startBtn.classList.remove('hidden');
  const inlineQr = document.getElementById('bulk-wa-inline-qr-box');
  if (inlineQr) inlineQr.classList.add('hidden');

  renderWaSlotSwitchers();
  refreshAutoWhatsAppStatus(false);
}

async function saveCurrentWaSlotName() {
  const inp = document.getElementById('wa-slot-name-input');
  const name = inp ? inp.value.trim() : '';
  const slot = waAutoState.activeSlot;
  if (!name) {
    showToast('يرجى كتابة اسم المشرف أولاً', 'warning');
    return;
  }
  try {
    const res = await fetch(`${API_BASE}/whatsapp/slot-name`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ slot, name })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || 'تعذر حفظ الاسم');
    waAutoState.slotNames[String(slot)] = data.name;
    if (state.settings) state.settings[`wa_slot_name_${slot}`] = data.name;
    renderWaSlotSwitchers();
    showToast(data.message || 'تم حفظ اسم المشرف بنجاح', 'success');
    refreshAutoWhatsAppStatus(false);
  } catch (err) {
    showToast(err.message || 'فشل حفظ الاسم', 'error');
  }
}

function renderWaSlotSwitchers() {
  const active = waAutoState.activeSlot;

  const buildCardHtml = (i, compact = false) => {
    const k = String(i);
    const info = waAutoState.slots[k] || {};
    const name = info.name || getWaSlotDisplayName(i);
    const isConn = Boolean(info.connected);
    const isSel = i === active;
    const icon = WA_SLOT_ICONS[i] || 'fa-user';
    const phoneShort = info.connected_phone ? `+${info.connected_phone}` : (isConn ? 'متصل' : 'غير مربوط');
    const isBusy = Boolean(info.job_active);

    if (compact) {
      return `
        <button type="button" onclick="selectWaSupervisorSlot(${i})"
          class="p-2 rounded-xl border text-right transition flex items-center gap-2 ${
            isSel
              ? 'border-emerald-600 bg-emerald-600 text-white shadow-sm font-black'
              : 'border-slate-200 bg-white hover:bg-emerald-50 text-slate-700 font-bold'
          }">
          <span class="w-6 h-6 rounded-lg flex items-center justify-center text-xs shrink-0 ${
            isSel ? 'bg-white/20 text-white' : (isConn ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-100 text-slate-400')
          }">
            <i class="fa-solid ${icon}"></i>
          </span>
          <div class="min-w-0 flex-1">
            <div class="text-[11px] truncate leading-tight">${name}</div>
            <div class="text-[9px] truncate ${isSel ? 'text-emerald-100' : (isConn ? 'text-emerald-600' : 'text-slate-400')}">
              ${isConn ? '● متصل' : '○ غير مربوط'}
            </div>
          </div>
        </button>
      `;
    }

    return `
      <button type="button" onclick="selectWaSupervisorSlot(${i})"
        class="p-3 rounded-2xl border-2 text-right transition flex items-center gap-2.5 relative ${
          isSel
            ? 'border-emerald-600 bg-emerald-50 ring-2 ring-emerald-500/30 shadow-sm'
            : 'border-slate-200 bg-white hover:border-emerald-300 hover:bg-slate-50'
        }">
        <div class="w-10 h-10 rounded-xl flex items-center justify-center text-base shrink-0 ${
          isSel
            ? 'bg-emerald-600 text-white shadow-xs'
            : (isConn ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-100 text-slate-400')
        }">
          <i class="fa-solid ${icon}"></i>
        </div>
        <div class="min-w-0 flex-1">
          <div class="flex items-center gap-1.5">
            <span class="font-black text-xs text-slate-900 truncate">${name}</span>
            <span class="w-2 h-2 rounded-full shrink-0 ${isConn ? 'bg-emerald-500 animate-pulse' : 'bg-slate-300'}"></span>
          </div>
          <div class="text-[10px] font-mono truncate mt-0.5 ${isConn ? 'text-emerald-700 font-bold' : 'text-slate-400'}" dir="ltr">${phoneShort}</div>
          ${isBusy ? `<span class="inline-block mt-0.5 text-[9px] bg-amber-100 text-amber-800 px-1.5 py-0.5 rounded font-black">⚡ يرسل الآن (${info.job_sent}/${info.job_total})</span>` : ''}
        </div>
      </button>
    `;
  };

  const settingsGrid = document.getElementById('wa-settings-slots-grid');
  if (settingsGrid) {
    settingsGrid.innerHTML = [1, 2, 3, 4].map(i => buildCardHtml(i, false)).join('');
  }

  const bulkGrid = document.getElementById('bulk-wa-slots-grid');
  if (bulkGrid) {
    bulkGrid.innerHTML = [1, 2, 3, 4].map(i => buildCardHtml(i, false)).join('');
  }

  const singleRow = document.getElementById('wa-single-slots-row');
  if (singleRow) {
    singleRow.innerHTML = [1, 2, 3, 4].map(i => buildCardHtml(i, true)).join('');
  }

  // Sync Settings Name Input for selected slot (don't overwrite while user is typing in it)
  const badgeEl = document.getElementById('wa-selected-slot-badge');
  if (badgeEl) badgeEl.textContent = String(active);
  const nameInp = document.getElementById('wa-slot-name-input');
  if (nameInp && document.activeElement !== nameInp) {
    nameInp.value = getWaSlotDisplayName(active);
  }
}

async function refreshAutoWhatsAppStatus(enablePolling = false) {
  const targetSlot = waAutoState.activeSlot;
  try {
    const res = await fetch(`${API_BASE}/whatsapp/status?slot=${targetSlot}`);
    if (!res.ok) return;
    const data = await res.json();
    // Guard against out-of-order response if user switched slots quickly
    if (data.slot && Number(data.slot) !== waAutoState.activeSlot) return;

    waAutoState.available = Boolean(data.available);
    waAutoState.status = data.status || 'disconnected';
    waAutoState.connected = Boolean(data.connected);
    waAutoState.connected_phone = data.connected_phone || '';
    waAutoState.qr_svg = data.qr_svg || '';
    waAutoState.pair_code = data.pair_code || '';
    waAutoState.last_error = data.last_error || '';
    if (data.slot_names) waAutoState.slotNames = data.slot_names;
    if (data.slots) waAutoState.slots = data.slots;

    renderWaSlotSwitchers();
    renderAutoWhatsAppUI(data);

    // If this supervisor's server bulk job is actively running, keep polling it!
    if (data.job && data.job.active) {
      syncServerJobToBulkModal(data.job);
      startServerJobPolling();
    }

    // Continue polling while waiting for QR scan
    const shouldKeepPolling = enablePolling || data.status === 'connecting' || data.status === 'qr_ready';
    const settingsVisible = document.getElementById('view-settings') && !document.getElementById('view-settings').classList.contains('hidden');
    const bulkModalVisible = document.getElementById('bulk-whatsapp-modal') && !document.getElementById('bulk-whatsapp-modal').classList.contains('hidden');

    if (shouldKeepPolling && !data.connected && (settingsVisible || bulkModalVisible)) {
      if (!waAutoState.pollTimer) {
        waAutoState.pollTimer = setInterval(() => {
          const sVis = document.getElementById('view-settings') && !document.getElementById('view-settings').classList.contains('hidden');
          const bVis = document.getElementById('bulk-whatsapp-modal') && !document.getElementById('bulk-whatsapp-modal').classList.contains('hidden');
          if (!sVis && !bVis) {
            stopAutoWaStatusPolling();
            return;
          }
          refreshAutoWhatsAppStatus(false);
        }, 2500);
      }
    } else if (data.connected) {
      stopAutoWaStatusPolling();
    }
  } catch (err) {
    console.warn('Auto WA status check error:', err);
  }
}

function stopAutoWaStatusPolling() {
  if (waAutoState.pollTimer) {
    clearInterval(waAutoState.pollTimer);
    waAutoState.pollTimer = null;
  }
}

function renderAutoWhatsAppUI(data) {
  const slotName = data.slot_name || getWaSlotDisplayName(waAutoState.activeSlot);

  // 1. Update Settings Page Card
  const pill = document.getElementById('wa-auto-status-pill');
  const connBox = document.getElementById('wa-auto-connected-box');
  const connTitle = document.getElementById('wa-auto-connected-title');
  const pairBox = document.getElementById('wa-auto-pairing-box');
  const phoneEl = document.getElementById('wa-auto-connected-phone');
  const qrArea = document.getElementById('wa-qr-display-area');
  const pairCodeBox = document.getElementById('wa-pair-code-box');
  const pairCodeVal = document.getElementById('wa-pair-code-value');
  const errBox = document.getElementById('wa-auto-error-box');

  if (pill) {
    if (data.connected) {
      pill.className = 'self-start sm:self-auto px-3 py-1.5 rounded-full text-xs font-black bg-emerald-100 text-emerald-800 border border-emerald-300 flex items-center gap-1.5 shrink-0';
      pill.innerHTML = `<span class="w-2.5 h-2.5 rounded-full bg-emerald-500 animate-pulse"></span><span>${slotName}: متصل وجاهز</span>`;
    } else if (data.status === 'qr_ready') {
      pill.className = 'self-start sm:self-auto px-3 py-1.5 rounded-full text-xs font-black bg-amber-100 text-amber-900 border border-amber-300 flex items-center gap-1.5 shrink-0';
      pill.innerHTML = `<span class="w-2.5 h-2.5 rounded-full bg-amber-500 animate-ping"></span><span>${slotName}: بانتظار مسح QR...</span>`;
    } else if (data.status === 'connecting') {
      pill.className = 'self-start sm:self-auto px-3 py-1.5 rounded-full text-xs font-black bg-sky-100 text-sky-800 border border-sky-200 flex items-center gap-1.5 shrink-0';
      pill.innerHTML = `<i class="fa-solid fa-spinner fa-spin text-sky-600"></i><span>${slotName}: جاري الاتصال...</span>`;
    } else {
      pill.className = 'self-start sm:self-auto px-3 py-1.5 rounded-full text-xs font-black bg-slate-200 text-slate-700 flex items-center gap-1.5 shrink-0';
      pill.innerHTML = `<span class="w-2.5 h-2.5 rounded-full bg-slate-400"></span><span>${slotName}: غير مربوط</span>`;
    }
  }

  if (connBox && pairBox) {
    if (data.connected) {
      connBox.classList.remove('hidden');
      pairBox.classList.add('hidden');
      if (connTitle) connTitle.textContent = `واتساب (${slotName}) متصل وجاهز للإرسال التلقائي الكامل!`;
      if (phoneEl) phoneEl.textContent = data.connected_phone ? `+${data.connected_phone}` : 'متصل';
    } else {
      connBox.classList.add('hidden');
      pairBox.classList.remove('hidden');
    }
  }

  const qrImgHtml = data.qr_svg
    ? `<img src="${data.qr_svg}" alt="WhatsApp QR Code" class="w-48 h-48 mx-auto rounded-xl border border-slate-200 shadow-sm bg-white p-1"><span class="text-[11px] font-bold text-emerald-700 mt-2 block">امسح الرمز من جوال (${slotName}) الآن (${data.qr_updated_at || ''})</span>`
    : (data.status === 'connecting'
      ? `<i class="fa-solid fa-spinner fa-spin text-3xl text-emerald-600 mb-2"></i><span class="text-xs font-bold text-slate-600">جاري توليد رمز QR لـ (${slotName})...</span>`
      : `<i class="fa-solid fa-qrcode text-4xl text-slate-300 mb-2"></i><span class="text-xs text-slate-500 font-bold">اضغط (إظهار كود الربط QR) لربط رقم (${slotName})</span>`);

  if (qrArea) qrArea.innerHTML = qrImgHtml;

  if (pairCodeBox && pairCodeVal) {
    if (data.pair_code) {
      pairCodeBox.classList.remove('hidden');
      pairCodeVal.textContent = data.pair_code;
    } else {
      pairCodeBox.classList.add('hidden');
    }
  }

  if (errBox) {
    if (data.last_error) {
      errBox.textContent = data.last_error;
      errBox.classList.remove('hidden');
    } else if (!data.available) {
      errBox.textContent = 'محرك الإرسال التلقائي غير مثبت على هذا الخادم المحلي (سيعمل تلقائياً على خادم Render المباشر).';
      errBox.classList.remove('hidden');
    } else {
      errBox.classList.add('hidden');
    }
  }

  // 2. Update Single WhatsApp Modal Auto Button & Slot Switcher
  const anySlotConnected = Object.values(waAutoState.slots || {}).some(s => s && s.connected);
  const singleSlotsWrap = document.getElementById('wa-single-slots-wrap');
  if (singleSlotsWrap) {
    singleSlotsWrap.classList.toggle('hidden', !anySlotConnected);
  }
  const singleAutoBtn = document.getElementById('btn-wa-modal-auto-send');
  const singleAutoLabel = document.getElementById('btn-wa-modal-auto-send-label');
  if (singleAutoBtn) {
    singleAutoBtn.classList.toggle('hidden', !data.connected);
    if (singleAutoLabel) singleAutoLabel.textContent = `إرسال تلقائي من (${slotName})`;
  }

  // 3. Update Bulk WhatsApp Modal Status Bar & Inline QR
  const bar = document.getElementById('bulk-wa-auto-status-bar');
  const dot = document.getElementById('bulk-wa-auto-dot');
  const titleEl = document.getElementById('bulk-wa-auto-status-title');
  const descEl = document.getElementById('bulk-wa-auto-status-desc');
  const qrToggleBtn = document.getElementById('btn-bulk-wa-inline-qr-toggle');
  const inlineQrBox = document.getElementById('bulk-wa-inline-qr-box');
  const inlineQrCanvas = document.getElementById('bulk-wa-inline-qr-canvas');
  const inlinePairCode = document.getElementById('bulk-wa-inline-pair-code');
  const startBtnLabel = document.getElementById('btn-start-bulk-wa-label');
  const mode = document.getElementById('bulk-wa-mode-select')?.value || 'server_auto';

  if (mode === 'server_auto' && startBtnLabel) {
    startBtnLabel.textContent = `إرسال تلقائي للجميع برقم (${slotName})`;
  }

  if (bar && dot && titleEl && descEl) {
    if (data.connected) {
      bar.className = 'p-3.5 rounded-2xl border flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 bg-emerald-50 border-emerald-300';
      dot.className = 'w-3 h-3 rounded-full bg-emerald-500 animate-pulse shrink-0';
      titleEl.className = 'font-black text-emerald-950 text-xs';
      titleEl.textContent = `✅ (${slotName}) متصل وجاهز (${data.connected_phone ? '+' + data.connected_phone : 'متصل'})`;
      descEl.className = 'text-[11px] text-emerald-800 font-semibold';
      descEl.textContent = `ستُرسل جميع الرسائل الجماعية تلقائياً من رقم واتساب (${slotName}) بضغطة زر واحدة!`;
      if (qrToggleBtn) qrToggleBtn.classList.add('hidden');
      if (inlineQrBox) inlineQrBox.classList.add('hidden');
    } else {
      bar.className = 'p-3.5 rounded-2xl border flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 bg-amber-50 border-amber-300';
      dot.className = 'w-3 h-3 rounded-full bg-amber-500 shrink-0';
      titleEl.className = 'font-black text-amber-950 text-xs';
      titleEl.textContent = `⚠️ رقم واتساب (${slotName}) غير مربوط بعد`;
      descEl.className = 'text-[11px] text-amber-800';
      descEl.textContent = `اضغط (ربط الواتساب الآن) وامسح كود QR بجوال (${slotName}) مرة واحدة، أو اختر مشرفاً آخر من الأيقونات أعلاه.`;
      if (qrToggleBtn) qrToggleBtn.classList.remove('hidden');
    }
  }

  if (inlineQrCanvas && inlineQrBox && !inlineQrBox.classList.contains('hidden')) {
    inlineQrCanvas.innerHTML = qrImgHtml;
  }
  if (inlinePairCode) {
    if (data.pair_code) {
      inlinePairCode.textContent = data.pair_code;
      inlinePairCode.classList.remove('hidden');
    } else {
      inlinePairCode.classList.add('hidden');
    }
  }
}

async function startAutoWhatsAppQR(forceFresh = false) {
  const slot = waAutoState.activeSlot;
  const slotName = getWaSlotDisplayName(slot);
  showToast(`جاري تجهيز رمز الربط (QR) لـ (${slotName})...`, 'info');
  const qrArea = document.getElementById('wa-qr-display-area');
  if (qrArea) {
    qrArea.innerHTML = `<i class="fa-solid fa-spinner fa-spin text-3xl text-emerald-600 mb-2"></i><span class="text-xs font-bold text-slate-600">جاري الاتصال وتوليد رمز QR لـ (${slotName})...</span>`;
  }
  try {
    const res = await fetch(`${API_BASE}/whatsapp/connect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ slot, force_fresh: Boolean(forceFresh) })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || 'تعذر بدء الربط');
    refreshAutoWhatsAppStatus(true);
  } catch (err) {
    showToast(err.message || 'تعذر توليد كود QR', 'error');
  }
}

async function requestAutoWhatsAppPhoneCode() {
  const inp = document.getElementById('wa-pair-phone-input');
  const phone = inp ? inp.value.trim() : '';
  if (!phone) {
    showToast('يرجى كتابة رقم جوال الواتساب أولاً (مثال: 05xxxxxxxx)', 'warning');
    return;
  }
  const btn = document.getElementById('btn-wa-pair-phone');
  if (btn) {
    btn.disabled = true;
    btn.textContent = 'جاري التوليد...';
  }
  try {
    const res = await fetch(`${API_BASE}/whatsapp/pair-phone`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ slot: waAutoState.activeSlot, phone })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || 'تعذر توليد رمز الربط');
    showToast(data.message || 'تم توليد رمز الربط بنجاح', 'success');
    refreshAutoWhatsAppStatus(true);
  } catch (err) {
    showToast(err.message || 'تعذر توليد الرمز', 'error');
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = 'توليد الرمز';
    }
  }
}

async function requestInlinePhonePairCode() {
  const inp = document.getElementById('bulk-wa-inline-phone');
  const phone = inp ? inp.value.trim() : '';
  if (!phone) {
    showToast('يرجى إدخال رقم الجوال أولاً', 'warning');
    return;
  }
  showToast('جاري توليد رمز الربط المكون من 8 خانات...', 'info');
  try {
    const res = await fetch(`${API_BASE}/whatsapp/pair-phone`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ slot: waAutoState.activeSlot, phone })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || 'تعذر توليد رمز الربط');
    showToast('تم توليد رمز الربط! أدخله الآن في واتساب جوالك ← الأجهزة المرتبطة', 'success');
    refreshAutoWhatsAppStatus(true);
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function logoutAutoWhatsApp() {
  const slot = waAutoState.activeSlot;
  const slotName = getWaSlotDisplayName(slot);
  if (!confirm(`هل تريد فصل ارتباط واتساب (${slotName}) من النظام؟\nلن تتأثر أرقام بقية المشرفين الآخرين.`)) return;
  try {
    const res = await fetch(`${API_BASE}/whatsapp/logout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ slot })
    });
    const data = await res.json();
    showToast(data.message || 'تم فصل الربط بنجاح', 'success');
    refreshAutoWhatsAppStatus(false);
  } catch (err) {
    showToast('حدث خطأ أثناء فصل الربط', 'error');
  }
}

function toggleInlineBulkWaQR(forceOpen) {
  const box = document.getElementById('bulk-wa-inline-qr-box');
  if (!box) return;
  const willOpen = forceOpen !== undefined ? forceOpen : box.classList.contains('hidden');
  box.classList.toggle('hidden', !willOpen);
  if (willOpen) {
    startAutoWhatsAppQR(false);
  }
}

function onBulkWaModeChange() {
  const mode = document.getElementById('bulk-wa-mode-select')?.value || 'server_auto';
  const delayWrap = document.getElementById('bulk-wa-delay-wrap');
  const targetWrap = document.getElementById('bulk-wa-target-wrap');
  const startLabel = document.getElementById('btn-start-bulk-wa-label');
  const footerHint = document.getElementById('bulk-wa-footer-hint');
  const slotName = getWaSlotDisplayName(waAutoState.activeSlot);

  if (mode === 'server_auto') {
    if (delayWrap) delayWrap.classList.remove('hidden');
    if (targetWrap) targetWrap.classList.add('hidden');
    if (startLabel) startLabel.textContent = `إرسال تلقائي للجميع برقم (${slotName})`;
    if (footerHint) footerHint.innerHTML = '<i class="fa-solid fa-bolt text-amber-500 ml-1"></i> اضغط الزر مرة واحدة وسيقوم السيرفر بإرسال جميع الرسائل تلقائياً حتى لو أغلقت الشاشة';
  } else {
    if (delayWrap) delayWrap.classList.add('hidden');
    if (targetWrap) targetWrap.classList.remove('hidden');
    if (startLabel) startLabel.textContent = 'بدء الإرسال اليدوي السريع';
    if (footerHint) footerHint.innerHTML = '<i class="fa-solid fa-circle-info text-emerald-600 ml-1"></i> الوضع اليدوي يفتح محادثة كل عميل عبر تطبيق الواتساب بضغطة زر';
  }
}

function startServerJobPolling() {
  if (waAutoState.jobPollTimer) return;
  waAutoState.jobPollTimer = setInterval(async () => {
    const polledSlot = waAutoState.activeSlot;
    try {
      const res = await fetch(`${API_BASE}/whatsapp/job?slot=${polledSlot}`);
      if (!res.ok) return;
      const job = await res.json();
      if (job.slot && Number(job.slot) !== waAutoState.activeSlot) return;
      syncServerJobToBulkModal(job);
      if (!job.active) {
        stopServerJobPolling();
        waAutoState.serverJobActive = false;
        showToast(`اكتمل الإرسال التلقائي (${getWaSlotDisplayName(polledSlot)}): تم إرسال ${job.sent} رسالة بنجاح${job.failed > 0 ? ` (تعذر ${job.failed})` : ''} ✅`, 'success');
      }
    } catch (e) {
      console.warn('Job poll error:', e);
    }
  }, 2000);
}

function stopServerJobPolling() {
  if (waAutoState.jobPollTimer) {
    clearInterval(waAutoState.jobPollTimer);
    waAutoState.jobPollTimer = null;
  }
}

function syncServerJobToBulkModal(job) {
  waAutoState.serverJobActive = Boolean(job.active);
  const slotName = getWaSlotDisplayName(job.slot || waAutoState.activeSlot);
  const banner = document.getElementById('bulk-wa-queue-banner');
  const statusEl = document.getElementById('bulk-wa-queue-status');
  const subEl = document.getElementById('bulk-wa-queue-substatus');
  const badgeEl = document.getElementById('bulk-wa-queue-progress-badge');
  const barEl = document.getElementById('bulk-wa-queue-progress-bar');
  const nextBtn = document.getElementById('btn-bulk-wa-next-main');
  const startBtn = document.getElementById('btn-start-bulk-wa');
  const popupWarn = document.getElementById('bulk-wa-popup-warning');

  if (popupWarn) popupWarn.classList.add('hidden');
  if (nextBtn) nextBtn.classList.add('hidden');

  if (job.results && Array.isArray(job.results)) {
    job.results.forEach(r => {
      if (r.status === 'sent' && r.id) bulkWaState.sentIds.add(r.id);
      if (r.status === 'failed' && r.id) waAutoState.failedIds.add(r.id);
    });
  }

  const total = job.total || 0;
  const processed = (job.sent || 0) + (job.failed || 0);
  const pct = total > 0 ? Math.round((processed / total) * 100) : 0;

  if (banner) banner.classList.remove('hidden');
  if (badgeEl) badgeEl.textContent = `${processed} / ${total}`;
  if (barEl) barEl.style.width = `${pct}%`;

  if (job.active) {
    if (startBtn) startBtn.classList.add('hidden');
    if (statusEl) {
      statusEl.textContent = `⚡ إرسال تلقائي برقم (${slotName}): (${processed} من ${total}) — العميل الحالي: ${job.current_name || '...'}`;
    }
    if (subEl) {
      subEl.textContent = `تم إرسال: ${job.sent} ✅ | فشل: ${job.failed} — السيرفر يرسل للجميع تلقائياً في الخلفية (لا حاجة لفعل أي شيء)`;
    }
  } else {
    if (startBtn) startBtn.classList.remove('hidden');
    if (statusEl) {
      statusEl.textContent = `✅ اكتمل الإرسال التلقائي برقم (${slotName}): ${job.sent} نجحت من أصل ${total}${job.failed > 0 ? ` — تعذر ${job.failed}` : ''}`;
    }
    if (subEl) {
      subEl.textContent = `انتهى الإرسال الساعة ${job.finished_at || ''}. يمكنك إغلاق النافذة أو التبديل لمشرف آخر.`;
    }
  }

  renderBulkWaRecipientsList();
}

async function startServerAutoBulkWhatsApp(queue, rawTpl) {
  const slot = waAutoState.activeSlot;
  const slotName = getWaSlotDisplayName(slot);

  if (!waAutoState.connected) {
    showToast(`واتساب (${slotName}) غير مربوط بعد! امسح رمز QR أو اختر مشرفاً آخر من الأعلى.`, 'warning');
    toggleInlineBulkWaQR(true);
    return;
  }

  const delayVal = document.getElementById('bulk-wa-delay-select')?.value || '4-7';
  const [dMin, dMax] = delayVal.split('-').map(v => parseInt(v, 10) || 5);

  const recipients = queue.map(c => ({
    id: c.id,
    full_name: c.full_name,
    phone: normalizeWhatsAppPhone(c.phone),
    message: formatCustomerWhatsAppMessage(rawTpl, c)
  }));

  waAutoState.failedIds.clear();
  const startBtn = document.getElementById('btn-start-bulk-wa');
  if (startBtn) startBtn.disabled = true;

  try {
    const res = await fetch(`${API_BASE}/whatsapp/send-bulk`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        slot,
        recipients,
        delay_min: dMin,
        delay_max: dMax
      })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || 'تعذر بدء الإرسال التلقائي');

    showToast(`بدأ الإرسال التلقائي برقم (${slotName}) في الخلفية لـ ${recipients.length} عميل ⚡`, 'success');
    if (data.job) syncServerJobToBulkModal(data.job);
    startServerJobPolling();
  } catch (err) {
    showToast(err.message || 'فشل بدء الإرسال التلقائي', 'error');
  } finally {
    if (startBtn) startBtn.disabled = false;
  }
}

// ==================== BULK WHATSAPP BROADCAST (الإرسال الجماعي للواتساب) ==================== //

let bulkWaState = {
  formulaIdx: 1,
  filteredList: [],
  selectedIds: new Set(),
  sentIds: new Set(),
  queueActive: false,
  queueList: [],
  queueIndex: 0,
  timerId: null
};

function openBulkWhatsAppModalForTrip(tripId) {
  state.activeTripId = tripId;
  openBulkWhatsAppModal('trips', tripId);
}

function openBulkWhatsAppModal(sourceView = 'customers', explicitTripId = null) {
  if (!waAutoState.serverJobActive) {
    stopBulkWaQueue(false);
  }
  const modal = document.getElementById('bulk-whatsapp-modal');
  if (modal) modal.classList.add('hidden');
  populateTripSelectors();

  const tripSel = document.getElementById('bulk-wa-trip-select');
  const pickupSel = document.getElementById('bulk-wa-pickup-select');
  const statusSel = document.getElementById('bulk-wa-status-select');

  if (tripSel) {
    if (explicitTripId) {
      tripSel.value = explicitTripId;
    } else if (sourceView === 'bus' && busFilterState.tripId) {
      tripSel.value = busFilterState.tripId;
    } else if (sourceView === 'customers') {
      const custFilterTrip = document.getElementById('cust-filter-trip')?.value;
      tripSel.value = custFilterTrip !== undefined && custFilterTrip !== '' ? custFilterTrip : (state.activeTripId || '');
    } else if (state.activeTripId) {
      tripSel.value = state.activeTripId;
    }
  }

  if (pickupSel) pickupSel.value = 'الكل';
  if (statusSel) statusSel.value = 'الكل';

  const activeDefault = parseInt(state.settings?.whatsapp_active_template || '1', 10) || 1;
  bulkWaState.formulaIdx = activeDefault;

  renderBulkWaFormulaButtons();
  loadBulkWaFormulaIntoTextarea(bulkWaState.formulaIdx);
  onBulkWaFilterChange(sourceView === 'customers' && selectedCustomerIdsInTable.size > 0);
  onBulkWaModeChange();

  if (modal) modal.classList.remove('hidden');
  refreshAutoWhatsAppStatus(false);
}

function closeBulkWhatsAppModal() {
  stopAutoWaStatusPolling();
  stopServerJobPolling();
  if (!waAutoState.serverJobActive) {
    stopBulkWaQueue(false);
  } else {
    showToast('الإرسال التلقائي ما زال مستمراً في الخلفية حتى يكتمل لجميع العملاء ⚡', 'info');
  }
  const modal = document.getElementById('bulk-whatsapp-modal');
  if (modal) modal.classList.add('hidden');
}

function renderBulkWaFormulaButtons() {
  const container = document.getElementById('bulk-wa-formula-buttons');
  if (!container) return;
  const s = state.settings || {};

  container.innerHTML = '';
  for (let i = 1; i <= 7; i++) {
    const title = s[`whatsapp_title_${i}`] || (i === 1 ? 'الصيغة 1 (الرئيسية)' : `الصيغة ${i}`);
    const isSelected = i === bulkWaState.formulaIdx;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.onclick = () => selectBulkWaFormula(i);
    btn.className = `p-2 rounded-xl border text-center transition flex flex-col items-center justify-center gap-1 ${
      isSelected
        ? 'border-emerald-600 bg-emerald-600 text-white font-black shadow-sm'
        : 'border-slate-200 bg-white hover:bg-emerald-50 text-slate-700 font-bold'
    }`;
    btn.innerHTML = `
      <span class="text-[11px] truncate max-w-full">${title}</span>
    `;
    container.appendChild(btn);
  }
}

function selectBulkWaFormula(idx) {
  bulkWaState.formulaIdx = idx;
  renderBulkWaFormulaButtons();
  loadBulkWaFormulaIntoTextarea(idx);
}

function loadBulkWaFormulaIntoTextarea(idx) {
  const s = state.settings || {};
  const defaultTpl = "السلام عليكم ورحمة الله وبركاته\nأهلاً بك أخي الكريم: {name}\nنؤكد حجزك في [{trip_name}]\nنقطة الصعود: {pickup_point} | رقم المقعد: {seat_number}\nالفندق: {hotel_name}\nالمبلغ المتبقي: {remaining_balance} ريال\nمع تمنياتنا لكم برحلة سعيدة - المنفذ المثالي";
  const tpl = s[`whatsapp_template_${idx}`] || (idx === 1 ? (s.whatsapp_template || defaultTpl) : '');
  const box = document.getElementById('bulk-wa-template-text');
  if (box) {
    box.value = tpl;
    box.placeholder = `اكتب نص الرسالة الجماعية هنا... يمكنك استخدام المتغيرات مثل {name} و {seat_number} و {pickup_point}`;
  }
  updateBulkWaSampleHint();
}

function updateBulkWaSampleHint() {
  const hintEl = document.getElementById('bulk-wa-sample-preview-hint');
  if (!hintEl) return;
  const sampleCust = bulkWaState.filteredList[0] || state.customers[0];
  if (sampleCust) {
    hintEl.textContent = `مثال تلقائي: سيصل للعميل الأول باسم (${sampleCust.full_name}) ومقعد (${sampleCust.seat_number || '-'})`;
  } else {
    hintEl.textContent = '';
  }
}

function onBulkWaFilterChange(useTableSelection = false) {
  const tripVal = document.getElementById('bulk-wa-trip-select')?.value || '';
  const pickupVal = document.getElementById('bulk-wa-pickup-select')?.value || 'الكل';
  const statusVal = document.getElementById('bulk-wa-status-select')?.value || 'الكل';

  const list = state.customers.filter(c => {
    if (tripVal && String(c.trip_id) !== String(tripVal)) return false;
    if (pickupVal !== 'الكل' && !(c.pickup_point || '').includes(pickupVal)) return false;
    if (statusVal !== 'الكل' && c.status !== statusVal) return false;
    return true;
  });

  bulkWaState.filteredList = list;
  bulkWaState.selectedIds.clear();

  if (useTableSelection && selectedCustomerIdsInTable.size > 0) {
    list.forEach(c => {
      if (selectedCustomerIdsInTable.has(c.id)) bulkWaState.selectedIds.add(c.id);
    });
    if (bulkWaState.selectedIds.size === 0) {
      list.forEach(c => bulkWaState.selectedIds.add(c.id));
    }
  } else {
    list.forEach(c => bulkWaState.selectedIds.add(c.id));
  }

  renderBulkWaRecipientsList();
  updateBulkWaSampleHint();
}

function renderBulkWaRecipientsList() {
  const container = document.getElementById('bulk-wa-recipients-list');
  const selBadge = document.getElementById('bulk-wa-selected-badge');
  const sentBadge = document.getElementById('bulk-wa-sent-badge');
  const selectAllCb = document.getElementById('bulk-wa-select-all');
  if (!container) return;

  const list = bulkWaState.filteredList;
  if (selBadge) selBadge.textContent = `محدد: ${bulkWaState.selectedIds.size} من ${list.length} عميل`;
  if (sentBadge) {
    sentBadge.textContent = `تم الإرسال: ${bulkWaState.sentIds.size}`;
    sentBadge.classList.toggle('hidden', bulkWaState.sentIds.size === 0);
  }
  if (selectAllCb) {
    selectAllCb.checked = list.length > 0 && list.every(c => bulkWaState.selectedIds.has(c.id));
  }

  container.innerHTML = '';
  if (list.length === 0) {
    container.innerHTML = `<div class="p-8 text-center text-slate-400 font-bold">لا يوجد ركاب مطابقين للتصفية المحددة</div>`;
    return;
  }

  const nextQueueCust = (bulkWaState.queueActive && bulkWaState.queueIndex < bulkWaState.queueList.length)
    ? bulkWaState.queueList[bulkWaState.queueIndex]
    : null;

  list.forEach((c, idx) => {
    const isChecked = bulkWaState.selectedIds.has(c.id);
    const isSent = bulkWaState.sentIds.has(c.id);
    const isFailed = waAutoState.failedIds && waAutoState.failedIds.has(c.id);
    const isNextUp = nextQueueCust && nextQueueCust.id === c.id;
    const hasPhone = Boolean(normalizeWhatsAppPhone(c.phone));

    const row = document.createElement('div');
    row.id = `bulk-wa-row-${c.id}`;
    row.className = `px-4 py-2.5 flex items-center justify-between gap-2 transition ${
      isNextUp ? 'bg-amber-50 border-r-4 border-amber-500' : (isFailed ? 'bg-rose-50/70' : (isSent ? 'bg-emerald-50/70' : 'hover:bg-slate-50'))
    }`;
    row.innerHTML = `
      <label class="flex items-center gap-3 cursor-pointer flex-1 min-w-0">
        <input type="checkbox" class="bulk-wa-cust-cb w-4 h-4 rounded text-emerald-600 focus:ring-emerald-500"
          ${isChecked ? 'checked' : ''} onchange="onBulkWaRecipientCheck(${c.id}, this.checked)">
        <span class="text-slate-400 font-mono text-[11px] w-6">${idx + 1}.</span>
        <span class="font-bold text-slate-800 truncate">${c.full_name}</span>
        <span class="text-[11px] font-mono ${hasPhone ? 'text-slate-600' : 'text-rose-500 font-bold'}">${c.phone || 'بدون جوال'}</span>
        <span class="hidden sm:inline-block text-[10px] px-2 py-0.5 rounded-full bg-slate-100 text-slate-600 font-bold">مقعد ${c.seat_number || '-'} • ${c.pickup_point || '-'}</span>
      </label>

      <div class="flex items-center gap-2 shrink-0">
        ${isNextUp ? `<span class="px-2 py-0.5 bg-amber-200 text-amber-950 rounded-full text-[10px] font-black">التالي ◀</span>` : ''}
        ${isSent ? `<span class="px-2 py-0.5 bg-emerald-100 text-emerald-800 rounded-full text-[10px] font-black flex items-center gap-1"><i class="fa-solid fa-check"></i> تم الإرسال</span>` : ''}
        ${isFailed && !isSent ? `<span class="px-2 py-0.5 bg-rose-100 text-rose-800 rounded-full text-[10px] font-black flex items-center gap-1"><i class="fa-solid fa-xmark"></i> تعذر</span>` : ''}
        <button type="button" onclick="sendSingleInBulkWaModal(${c.id})" class="px-2.5 py-1 bg-emerald-50 hover:bg-emerald-600 text-emerald-700 hover:text-white border border-emerald-200 rounded-lg text-[11px] font-bold transition flex items-center gap-1" title="إرسال لهذا العميل الآن">
          <i class="fa-brands fa-whatsapp"></i>
          <span>${isSent ? 'إعادة إرسال' : 'إرسال'}</span>
        </button>
      </div>
    `;
    container.appendChild(row);
  });
}

function toggleBulkWaSelectAll(isChecked) {
  bulkWaState.selectedIds.clear();
  if (isChecked) {
    bulkWaState.filteredList.forEach(c => bulkWaState.selectedIds.add(c.id));
  }
  renderBulkWaRecipientsList();
}

function onBulkWaRecipientCheck(custId, isChecked) {
  if (isChecked) bulkWaState.selectedIds.add(custId);
  else bulkWaState.selectedIds.delete(custId);
  renderBulkWaRecipientsList();
}

function openCustomerWhatsAppWindow(cust, isUserClick = true) {
  const tplBox = document.getElementById('bulk-wa-template-text');
  const rawTpl = tplBox ? tplBox.value.trim() : '';
  const msgText = formatCustomerWhatsAppMessage(rawTpl, cust);

  const waPhone = normalizeWhatsAppPhone(cust.phone);
  if (!waPhone) {
    showToast(`العميل (${cust.full_name}) لا يملك رقم جوال صالح`, 'warning');
    return 'no_phone';
  }

  const targetType = document.getElementById('bulk-wa-target-select')?.value || 'app';
  const waLink = buildWhatsAppUrl(waPhone, msgText, targetType);

  const win = window.open(waLink, '_blank');
  if (!win || win.closed || typeof win.closed === 'undefined') {
    // Browser popup blocker blocked the window!
    return 'blocked';
  }

  try { win.focus(); } catch (e) {}
  bulkWaState.sentIds.add(cust.id);
  return 'opened';
}

async function sendSingleInBulkWaModal(custId) {
  const cust = state.customers.find(c => c.id === custId);
  if (!cust) return;
  const mode = document.getElementById('bulk-wa-mode-select')?.value || 'server_auto';
  const tplBox = document.getElementById('bulk-wa-template-text');
  const rawTpl = tplBox ? tplBox.value.trim() : '';

  if (mode === 'server_auto' && waAutoState.connected) {
    if (!rawTpl) {
      showToast('يرجى كتابة نص الرسالة أولاً', 'warning');
      return;
    }
    const msgText = formatCustomerWhatsAppMessage(rawTpl, cust);
    showToast(`جاري إرسال الرسالة تلقائياً إلى (${cust.full_name})...`, 'info');
    try {
      const res = await fetch(`${API_BASE}/whatsapp/send-single`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ slot: waAutoState.activeSlot, phone: cust.phone, message: msgText })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || 'فشل الإرسال');
      bulkWaState.sentIds.add(cust.id);
      waAutoState.failedIds.delete(cust.id);
      showToast(`تم الإرسال تلقائياً إلى (${cust.full_name}) ✅`, 'success');
    } catch (err) {
      waAutoState.failedIds.add(cust.id);
      showToast(`تعذر الإرسال إلى (${cust.full_name}): ${err.message}`, 'error');
    }
    renderBulkWaRecipientsList();
    return;
  }

  const result = openCustomerWhatsAppWindow(cust, true);
  if (result === 'blocked') {
    showToast('قام المتصفح بحظر النافذة المنبثقة. يرجى السماح بالنوافذ المنبثقة لهذا الموقع.', 'warning');
  }
  renderBulkWaRecipientsList();
  if (bulkWaState.queueActive) {
    updateBulkWaQueueBanner();
  }
}

function updateBulkWaQueueBanner() {
  const totalNum = bulkWaState.queueList.length;
  const doneNum = bulkWaState.queueIndex;
  const remaining = Math.max(0, totalNum - doneNum);
  const pct = totalNum > 0 ? Math.round((doneNum / totalNum) * 100) : 0;

  const statusEl = document.getElementById('bulk-wa-queue-status');
  const subEl = document.getElementById('bulk-wa-queue-substatus');
  const badgeEl = document.getElementById('bulk-wa-queue-progress-badge');
  const barEl = document.getElementById('bulk-wa-queue-progress-bar');
  const nextBtn = document.getElementById('btn-bulk-wa-next-main');
  const nextLabel = document.getElementById('btn-bulk-wa-next-label');

  if (badgeEl) badgeEl.textContent = `${doneNum} / ${totalNum}`;
  if (barEl) barEl.style.width = `${pct}%`;

  if (doneNum >= totalNum) {
    if (statusEl) statusEl.textContent = `✅ اكتمل الإرسال لجميع العملاء المحددين (${totalNum} من ${totalNum})`;
    if (subEl) subEl.textContent = 'تم فتح محادثات جميع العملاء بنجاح.';
    if (nextBtn) nextBtn.classList.add('hidden');
    return;
  }

  const nextCust = bulkWaState.queueList[doneNum];
  const prevCust = doneNum > 0 ? bulkWaState.queueList[doneNum - 1] : null;

  if (statusEl) {
    if (prevCust) {
      statusEl.textContent = `تم فتح محادثة: ${prevCust.full_name} (${doneNum} من ${totalNum}) — متبقي ${remaining} عميل`;
    } else {
      statusEl.textContent = `جاهز للإرسال إلى ${totalNum} عميل`;
    }
  }
  if (subEl) {
    subEl.textContent = `اضغط (إرسال) داخل الواتساب ثم عد هنا واضغط الزر الأخضر الكبير لفتح العميل التالي فوراً (أو اضغط Enter)`;
  }
  if (nextBtn) nextBtn.classList.remove('hidden');
  if (nextLabel && nextCust) {
    nextLabel.textContent = `إرسال للتالي (${doneNum + 1} من ${totalNum}): ${nextCust.full_name} (مقعد ${nextCust.seat_number || '-'})`;
  }
}

async function startBulkWhatsAppQueue() {
  const queue = bulkWaState.filteredList.filter(c => {
    const hasPhone = Boolean(normalizeWhatsAppPhone(c.phone));
    return bulkWaState.selectedIds.has(c.id) && hasPhone;
  });

  if (queue.length === 0) {
    showToast('يرجى تحديد عميل واحد على الأقل لديه رقم جوال صالح', 'warning');
    return;
  }

  const tplBox = document.getElementById('bulk-wa-template-text');
  if (!tplBox || !tplBox.value.trim()) {
    showToast('يرجى اختيار صيغة تحتوي على نص أو كتابة نص الرسالة أولاً', 'warning');
    return;
  }

  const mode = document.getElementById('bulk-wa-mode-select')?.value || 'server_auto';
  if (mode === 'server_auto') {
    await startServerAutoBulkWhatsApp(queue, tplBox.value.trim());
    return;
  }

  stopBulkWaQueue(false);
  bulkWaState.queueList = queue;
  bulkWaState.queueIndex = 0;
  bulkWaState.queueActive = true;

  const popupWarn = document.getElementById('bulk-wa-popup-warning');
  if (popupWarn) popupWarn.classList.add('hidden');

  const banner = document.getElementById('bulk-wa-queue-banner');
  if (banner) banner.classList.remove('hidden');

  const startBtn = document.getElementById('btn-start-bulk-wa');
  if (startBtn) startBtn.classList.add('hidden');

  sendNextInBulkWaQueue(true);
}

function sendNextInBulkWaQueue(isUserClick = true) {
  if (!bulkWaState.queueActive) return;
  if (bulkWaState.timerId) {
    clearTimeout(bulkWaState.timerId);
    bulkWaState.timerId = null;
  }

  const popupWarn = document.getElementById('bulk-wa-popup-warning');

  if (bulkWaState.queueIndex >= bulkWaState.queueList.length) {
    const totalNum = bulkWaState.queueList.length;
    updateBulkWaQueueBanner();
    showToast(`اكتمل الإرسال الجماعي لجميع العملاء المحددين (${totalNum} عميل) بنجاح!`, 'success');
    setTimeout(() => stopBulkWaQueue(), 2000);
    return;
  }

  const currentCust = bulkWaState.queueList[bulkWaState.queueIndex];
  const result = openCustomerWhatsAppWindow(currentCust, isUserClick);

  if (result === 'blocked') {
    // Do NOT advance index or falsely mark as sent! Switch cleanly to manual tap mode and show warning.
    if (popupWarn) popupWarn.classList.remove('hidden');
    const modeSel = document.getElementById('bulk-wa-mode-select');
    if (modeSel) modeSel.value = 'guided';
    updateBulkWaQueueBanner();
    renderBulkWaRecipientsList();
    showToast('المتصفح منع الفتح التلقائي — اضغط الزر الأخضر الكبير لفتح العميل التالي مباشرة بدون حظر', 'warning');
    return;
  }

  if (popupWarn) popupWarn.classList.add('hidden');
  bulkWaState.queueIndex++;
  updateBulkWaQueueBanner();
  renderBulkWaRecipientsList();

  const rowEl = document.getElementById(`bulk-wa-row-${currentCust.id}`);
  if (rowEl) rowEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });

  if (bulkWaState.queueIndex < bulkWaState.queueList.length) {
    const mode = document.getElementById('bulk-wa-mode-select')?.value || 'guided';
    if (mode.startsWith('auto_')) {
      const sec = parseInt(mode.split('_')[1], 10) || 5;
      bulkWaState.timerId = setTimeout(() => {
        sendNextInBulkWaQueue(false);
      }, sec * 1000);
    }
  } else {
    const totalNum = bulkWaState.queueList.length;
    showToast(`اكتمل فتح محادثات جميع العملاء المحددين (${totalNum} عميل) بنجاح!`, 'success');
    setTimeout(() => stopBulkWaQueue(), 2500);
  }
}

function skipCurrentInBulkWaQueue() {
  if (!bulkWaState.queueActive) return;
  if (bulkWaState.timerId) {
    clearTimeout(bulkWaState.timerId);
    bulkWaState.timerId = null;
  }
  if (bulkWaState.queueIndex < bulkWaState.queueList.length) {
    const skipped = bulkWaState.queueList[bulkWaState.queueIndex];
    bulkWaState.queueIndex++;
    showToast(`تم تخطي: ${skipped.full_name}`, 'info');
    updateBulkWaQueueBanner();
    renderBulkWaRecipientsList();
    if (bulkWaState.queueIndex >= bulkWaState.queueList.length) {
      stopBulkWaQueue();
    }
  }
}

function onWindowReturnForBulkWa() {
  if (!bulkWaState.queueActive) return;
  const modal = document.getElementById('bulk-whatsapp-modal');
  if (!modal || modal.classList.contains('hidden')) return;
  const nextBtn = document.getElementById('btn-bulk-wa-next-main');
  if (nextBtn && !nextBtn.classList.contains('hidden')) {
    nextBtn.focus();
    nextBtn.classList.add('ring-4', 'ring-amber-300');
    setTimeout(() => nextBtn.classList.remove('ring-4', 'ring-amber-300'), 900);
  }
}

// Allow pressing Enter inside the Bulk WhatsApp modal to send to the next customer rapidly
if (typeof document !== 'undefined') {
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || !bulkWaState.queueActive) return;
    const modal = document.getElementById('bulk-whatsapp-modal');
    if (!modal || modal.classList.contains('hidden')) return;
    const tag = (document.activeElement?.tagName || '').toLowerCase();
    if (tag === 'textarea' || tag === 'input' || tag === 'select') return;
    e.preventDefault();
    sendNextInBulkWaQueue(true);
  });
}

async function stopBulkWaQueue(cancelServerJob = true) {
  bulkWaState.queueActive = false;
  if (bulkWaState.timerId) {
    clearTimeout(bulkWaState.timerId);
    bulkWaState.timerId = null;
  }
  if (cancelServerJob && waAutoState.serverJobActive) {
    try {
      await fetch(`${API_BASE}/whatsapp/job/stop`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ slot: waAutoState.activeSlot })
      });
      showToast('تم إيقاف الإرسال التلقائي بنجاح', 'info');
    } catch (e) {}
    waAutoState.serverJobActive = false;
    stopServerJobPolling();
  }
  const banner = document.getElementById('bulk-wa-queue-banner');
  if (banner) banner.classList.add('hidden');
  const popupWarn = document.getElementById('bulk-wa-popup-warning');
  if (popupWarn) popupWarn.classList.add('hidden');
  const startBtn = document.getElementById('btn-start-bulk-wa');
  if (startBtn) startBtn.classList.remove('hidden');
  renderBulkWaRecipientsList();
}

function resetBulkWaSentStatus() {
  stopBulkWaQueue(true);
  bulkWaState.sentIds.clear();
  waAutoState.failedIds.clear();
  renderBulkWaRecipientsList();
  showToast('تم تصفير حالة الإرسال بنجاح', 'info');
}

function copyAllSelectedWaPhones() {
  const phones = bulkWaState.filteredList
    .filter(c => bulkWaState.selectedIds.has(c.id) && c.phone)
    .map(c => c.phone.trim());
  if (phones.length === 0) {
    showToast('لا توجد أرقام محددة للنسخ', 'warning');
    return;
  }
  navigator.clipboard.writeText(phones.join('\n')).then(() => {
    showToast(`تم نسخ ${phones.length} رقم جوال إلى الحافظة بنجاح`, 'success');
  });
}


