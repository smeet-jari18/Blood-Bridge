/*
  BloodBridge — Real-Time Multi-Tab Synchronization
  -------------------------------------------------
  Load this file last, after user-management.js.

  Keeps Hospital, Donor, and Admin browser tabs synchronized without reload:
  - Donor confirmation instantly updates Hospital tracking
  - Admin allocation instantly updates Hospital and Donor pages
  - New Hospital requests instantly appear for Admin and compatible Donors
  - Account verification and User Management changes synchronize
  - Profile and Settings changes synchronize across tabs
*/

(() => {
  'use strict';

  const SESSION_KEY = 'bloodbridge_session';
  const REQUESTS_KEY = 'bloodbridge_emergency_requests';
  const ACCOUNTS_KEY = 'bloodbridge_accounts';
  const PROFILES_KEY = 'bloodbridge_profiles';
  const SETTINGS_KEY = 'bloodbridge_user_settings';
  const VERIFICATION_LOG_KEY = 'bloodbridge_verification_log';
  const CHANNEL_NAME = 'bloodbridge-live-sync';

  const watchedKeys = new Set([
    REQUESTS_KEY,
    ACCOUNTS_KEY,
    PROFILES_KEY,
    SETTINGS_KEY,
    VERIFICATION_LOG_KEY
  ]);

  const requestRoutes = new Set([
    '/hospital/dashboard',
    '/hospital/requests',
    '/donor/dashboard',
    '/donor/requests',
    '/admin/dashboard',
    '/admin/pending-requests'
  ]);

  const accountRoutes = new Set([
    '/admin/users',
    '/admin/verification',
    '/donor/profile',
    '/hospital/dashboard',
    '/donor/dashboard',
    '/admin/dashboard'
  ]);

  let syncTimer = null;
  let pendingKeys = new Set();
  let deferredByModal = false;
  let lastToastTime = 0;
  let lastKnownValues = new Map();
  let channel = null;

  function getSession() {
    try {
      const session = JSON.parse(sessionStorage.getItem(SESSION_KEY));
      return session && session.loggedIn ? session : null;
    } catch (error) {
      return null;
    }
  }

  function readJSON(key, fallback) {
    try {
      const value = JSON.parse(localStorage.getItem(key));
      return value ?? fallback;
    } catch (error) {
      return fallback;
    }
  }

  function fingerprint(key) {
    return localStorage.getItem(key) || '';
  }

  function rememberCurrentValues() {
    watchedKeys.forEach(key => lastKnownValues.set(key, fingerprint(key)));
  }

  function normalizeBloodType(value) {
    return String(value || '').trim().toUpperCase().replaceAll('-', '−');
  }

  function donorCanMatch(donorType, recipientType) {
    const compatibleDonors = {
      'O−': ['O−'],
      'O+': ['O−', 'O+'],
      'A−': ['O−', 'A−'],
      'A+': ['O−', 'O+', 'A−', 'A+'],
      'B−': ['O−', 'B−'],
      'B+': ['O−', 'O+', 'B−', 'B+'],
      'AB−': ['O−', 'A−', 'B−', 'AB−'],
      'AB+': ['O−', 'O+', 'A−', 'A+', 'B−', 'B+', 'AB−', 'AB+']
    };

    return (compatibleDonors[normalizeBloodType(recipientType)] || [])
      .includes(normalizeBloodType(donorType));
  }

  function donorBloodType(session) {
    if (!session || session.role !== 'donor') return '';

    const accounts = readJSON(ACCOUNTS_KEY, []);
    const account = accounts.find(item =>
      item.role === 'donor' &&
      String(item.email || '').toLowerCase() === String(session.email || '').toLowerCase()
    );

    if (account?.bloodType) return normalizeBloodType(account.bloodType);
    if (session.email === 'donor@bloodbridge.demo') return 'O−';
    return '';
  }

  function requestFulfilledUnits(request) {
    const donorUnits = (request.donorResponses || [])
      .filter(response => response.status === 'confirmed')
      .reduce((total, response) => total + Number(response.units || 1), 0);

    const allocatedUnits = (request.adminAllocations || [])
      .reduce((total, allocation) => total + Number(allocation.units || 0), 0);

    return donorUnits + allocatedUnits;
  }

  function requestRemainingUnits(request) {
    return Math.max(0, Number(request.unitsRequired || 0) - requestFulfilledUnits(request));
  }

  function requestIsOpen(request) {
    return !['completed', 'cancelled', 'rejected'].includes(request.status);
  }

  function updateNavigationCounts() {
    const session = getSession();
    if (!session || typeof navSets === 'undefined') return;

    const requests = readJSON(REQUESTS_KEY, []);
    const accounts = readJSON(ACCOUNTS_KEY, []);

    const hospitalCount = requests.filter(request =>
      requestIsOpen(request) && request.hospitalEmail === session.email
    ).length;

    const adminRequestCount = requests.filter(request => requestIsOpen(request)).length;
    const bloodType = donorBloodType(session);
    const donorCount = requests.filter(request =>
      ['active', 'partially_matched'].includes(request.status) &&
      requestRemainingUnits(request) > 0 &&
      donorCanMatch(bloodType, request.bloodType)
    ).length;

    const pendingHospitalCount = accounts.filter(account =>
      account.role === 'hospital' && account.status === 'pending'
    ).length;

    const hospitalItem = navSets.hospital?.find(item => item[2] === '/hospital/requests');
    const donorItem = navSets.donor?.find(item => item[2] === '/donor/requests');
    const adminRequestItem = navSets.admin?.find(item => item[2] === '/admin/pending-requests');
    const verificationItem = navSets.admin?.find(item => item[2] === '/admin/verification');

    if (hospitalItem) hospitalItem[3] = hospitalCount ? String(hospitalCount) : undefined;
    if (donorItem) donorItem[3] = donorCount ? String(donorCount) : undefined;
    if (adminRequestItem) adminRequestItem[3] = adminRequestCount ? String(adminRequestCount) : undefined;
    if (verificationItem) verificationItem[3] = pendingHospitalCount ? String(pendingHospitalCount) : undefined;
  }

  function routeNeedsRefresh(keys) {
    const path = getRoute().path;

    if (keys.has(REQUESTS_KEY) && requestRoutes.has(path)) return true;
    if (keys.has(ACCOUNTS_KEY) && accountRoutes.has(path)) return true;
    if (keys.has(PROFILES_KEY) && path.startsWith('/donor/')) return true;
    if (keys.has(SETTINGS_KEY) && path.includes('/dashboard')) return true;
    if (keys.has(VERIFICATION_LOG_KEY) && path === '/admin/verification') return true;

    return false;
  }

  function syncMessage(keys) {
    const session = getSession();

    if (keys.has(REQUESTS_KEY)) {
      if (session?.role === 'hospital') return 'A Donor or Admin response updated your emergency request.';
      if (session?.role === 'donor') return 'Compatible emergency request information was updated.';
      if (session?.role === 'admin') return 'The Emergency Response Center received a live update.';
    }

    if (keys.has(ACCOUNTS_KEY)) {
      return 'Account and verification information was updated.';
    }

    if (keys.has(PROFILES_KEY)) return 'Profile information was updated in another tab.';
    if (keys.has(SETTINGS_KEY)) return 'Account settings were updated in another tab.';
    return 'BloodBridge data was updated.';
  }

  function showLiveToast(keys) {
    const now = Date.now();
    if (now - lastToastTime < 1800) return;

    lastToastTime = now;
    toast('Live update received', syncMessage(keys));
  }

  function addLiveIndicator() {
    const topbarRight = document.querySelector('.topbar-right');
    if (!topbarRight || topbarRight.querySelector('[data-live-sync-indicator]')) return;

    topbarRight.insertAdjacentHTML(
      'afterbegin',
      `<span class="live-sync-indicator" data-live-sync-indicator title="Multi-tab live synchronization is active"><i></i> Live</span>`
    );
  }

  function flashUpdatedContent() {
    const content = document.querySelector('.main-shell .content');
    if (!content) return;

    content.classList.remove('bb-live-updated');
    void content.offsetWidth;
    content.classList.add('bb-live-updated');

    setTimeout(() => content.classList.remove('bb-live-updated'), 850);
  }

  function performSync() {
    syncTimer = null;
    const keys = new Set(pendingKeys);
    pendingKeys.clear();

    if (!keys.size) return;

    keys.forEach(key => lastKnownValues.set(key, fingerprint(key)));
    updateNavigationCounts();

    if (!routeNeedsRefresh(keys)) {
      addLiveIndicator();
      return;
    }

    if (modalRoot.children.length) {
      keys.forEach(key => pendingKeys.add(key));
      deferredByModal = true;
      return;
    }

    const previousScroll = window.scrollY;
    routePage();

    requestAnimationFrame(() => {
      window.scrollTo({ top: previousScroll, behavior: 'auto' });
      addLiveIndicator();
      flashUpdatedContent();
      showLiveToast(keys);
    });
  }

  function scheduleSync(key) {
    if (!watchedKeys.has(key)) return;

    pendingKeys.add(key);
    clearTimeout(syncTimer);
    syncTimer = setTimeout(performSync, 90);
  }

  function checkForMissedUpdates() {
    watchedKeys.forEach(key => {
      const currentValue = fingerprint(key);
      const previousValue = lastKnownValues.get(key);

      if (currentValue !== previousValue) scheduleSync(key);
    });
  }

  // Standard browser cross-tab storage event.
  window.addEventListener('storage', event => {
    if (event.storageArea === localStorage && watchedKeys.has(event.key)) {
      scheduleSync(event.key);
    }
  });

  // BroadcastChannel provides an additional fast synchronization path.
  if ('BroadcastChannel' in window) {
    channel = new BroadcastChannel(CHANNEL_NAME);
    channel.addEventListener('message', event => {
      if (event.data?.type === 'storage-update' && watchedKeys.has(event.data.key)) {
        scheduleSync(event.data.key);
      }
    });

    const originalSetItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function patchedBloodBridgeSetItem(key, value) {
      originalSetItem.call(this, key, value);

      if (this === localStorage && watchedKeys.has(key)) {
        try {
          channel.postMessage({
            type: 'storage-update',
            key,
            timestamp: Date.now()
          });
        } catch (error) {
          // The standard storage event remains available as a fallback.
        }
      }
    };
  }

  // When the user returns to a background tab, compare stored values again.
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) checkForMissedUpdates();
  });

  window.addEventListener('focus', checkForMissedUpdates);

  // If a live update arrives while a form/modal is open, apply it as soon as
  // the dialog closes so user input is never unexpectedly destroyed.
  const modalObserver = new MutationObserver(() => {
    if (deferredByModal && !modalRoot.children.length) {
      deferredByModal = false;
      clearTimeout(syncTimer);
      syncTimer = setTimeout(performSync, 60);
    }
  });

  modalObserver.observe(modalRoot, { childList: true });

  // Re-add the Live indicator after route renders.
  const appObserver = new MutationObserver(() => {
    requestAnimationFrame(addLiveIndicator);
  });

  appObserver.observe(app, { childList: true, subtree: true });

  const style = document.createElement('style');
  style.textContent = `
    .live-sync-indicator {
      height: 28px;
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 0 9px;
      border: 1px solid #cce8d8;
      border-radius: 999px;
      color: var(--green);
      background: var(--green-soft);
      font-size: 8px;
      font-weight: 800;
      text-transform: uppercase;
      letter-spacing: .55px;
    }

    .live-sync-indicator i {
      width: 6px;
      height: 6px;
      border-radius: 50%;
      background: var(--green);
      box-shadow: 0 0 0 4px rgba(35,132,83,.1);
      animation: bbLiveSyncPulse 1.8s ease-in-out infinite;
    }

    .bb-live-updated {
      animation: bbLiveContentUpdate .72s ease both;
    }

    @keyframes bbLiveSyncPulse {
      0%,100% { opacity: .65; box-shadow: 0 0 0 3px rgba(35,132,83,.08); }
      50% { opacity: 1; box-shadow: 0 0 0 7px rgba(35,132,83,.15); }
    }

    @keyframes bbLiveContentUpdate {
      0% { opacity: .72; transform: translateY(3px); }
      100% { opacity: 1; transform: translateY(0); }
    }

    .bb-reduce-motion .live-sync-indicator i,
    .bb-reduce-motion .bb-live-updated {
      animation: none !important;
    }

    @media (max-width: 760px) {
      .live-sync-indicator {
        width: 9px;
        height: 9px;
        padding: 0;
        border: 0;
        font-size: 0;
        background: transparent;
      }

      .live-sync-indicator i {
        width: 8px;
        height: 8px;
      }
    }
  `;
  document.head.appendChild(style);

  rememberCurrentValues();
  updateNavigationCounts();
  addLiveIndicator();
})();
