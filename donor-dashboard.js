/*
  BloodBridge — Dynamic Donor Dashboard & Donation History
  --------------------------------------------------------
  Load after realtime-sync.js.

  Fixes and features:
  - Centers the Donor blood-type badge correctly
  - Replaces hard-coded Alex/Sarah data with current logged-in Donor data
  - Uses saved name, photo, blood type, and availability settings
  - Derives Donation History from completed emergency-request responses
  - Shows Hospital, Request ID, blood type, units, date, and status
  - Keeps patient identity private
*/

(() => {
  'use strict';

  const SESSION_KEY = 'bloodbridge_session';
  const ACCOUNTS_KEY = 'bloodbridge_accounts';
  const PROFILES_KEY = 'bloodbridge_profiles';
  const SETTINGS_KEY = 'bloodbridge_user_settings';
  const REQUESTS_KEY = 'bloodbridge_emergency_requests';

  function escapeHTML(value) {
    return String(value ?? '')
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#039;');
  }

  function readJSON(key, fallback) {
    try {
      const value = JSON.parse(localStorage.getItem(key));
      return value ?? fallback;
    } catch (error) {
      return fallback;
    }
  }

  function getSession() {
    try {
      const session = JSON.parse(sessionStorage.getItem(SESSION_KEY));
      return session && session.loggedIn ? session : null;
    } catch (error) {
      return null;
    }
  }

  function normalizeEmail(value) {
    return String(value || '').trim().toLowerCase();
  }

  function normalizeBloodType(value) {
    return String(value || '').trim().toUpperCase().replaceAll('-', '−');
  }

  function initials(name) {
    return String(name || 'Donor')
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map(part => part[0].toUpperCase())
      .join('') || 'D';
  }

  function firstName(name) {
    return String(name || 'Donor').trim().split(/\s+/)[0] || 'Donor';
  }

  function formatDate(value) {
    if (!value) return 'Not available';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return 'Not available';

    return date.toLocaleDateString('en-IN', {
      day: '2-digit',
      month: 'short',
      year: 'numeric'
    });
  }

  function getAccount(session) {
    const accounts = readJSON(ACCOUNTS_KEY, []);
    return accounts.find(account => normalizeEmail(account.email) === normalizeEmail(session.email)) || null;
  }

  function getProfile(session, account) {
    const profiles = readJSON(PROFILES_KEY, {});
    const saved = profiles[normalizeEmail(session.email)] || {};

    return {
      fullName: saved.fullName || account?.fullName || session.fullName || session.email,
      photo: saved.photo || '',
      phone: saved.phone || account?.phone || '',
      location: saved.location || account?.location || '',
      bloodType: normalizeBloodType(
        saved.roleDetails?.bloodType ||
        account?.bloodType ||
        (session.email === 'donor@bloodbridge.demo' ? 'O−' : '')
      ) || 'Not set'
    };
  }

  function getDonorSettings(session) {
    const allSettings = readJSON(SETTINGS_KEY, {});
    const settings = allSettings[normalizeEmail(session.email)] || {};

    return {
      donationAvailability: settings.role?.shareAvailability ?? true,
      urgentNeedAlerts: settings.role?.urgentNeedAlerts ?? true
    };
  }

  function compatibleWith(donorType, recipientType) {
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

  function requestRemainingUnits(request) {
    const donorUnits = (request.donorResponses || [])
      .filter(response => response.status === 'confirmed')
      .reduce((sum, response) => sum + Number(response.units || 1), 0);

    const adminUnits = (request.adminAllocations || [])
      .reduce((sum, allocation) => sum + Number(allocation.units || 0), 0);

    return Math.max(0, Number(request.unitsRequired || 0) - donorUnits - adminUnits);
  }

  function getEmergencyDonationActivity(session) {
    const requests = readJSON(REQUESTS_KEY, []);
    const email = normalizeEmail(session.email);
    const activity = [];

    requests.forEach(request => {
      (request.donorResponses || []).forEach(response => {
        if (normalizeEmail(response.donorEmail) !== email || response.status !== 'confirmed') return;

        let status = 'Response Confirmed';
        let badge = 'amber';
        let date = response.confirmedAt;

        if (request.status === 'matched') {
          status = 'Supply Matched';
          badge = 'blue';
          date = request.updatedAt || response.confirmedAt;
        }

        if (request.status === 'completed') {
          status = 'Completed';
          badge = 'green';
          date = request.completedAt || request.updatedAt || response.confirmedAt;
        }

        if (request.status === 'cancelled' || request.status === 'rejected') {
          status = 'Cancelled';
          badge = 'gray';
        }

        activity.push({
          id: `${request.id}-${email}`,
          requestId: request.id,
          date,
          hospital: request.hospitalName || 'Verified Hospital',
          bloodType: request.bloodType,
          units: Number(response.units || 1),
          status,
          badge,
          completed: request.status === 'completed'
        });
      });
    });

    return activity.sort((first, second) => new Date(second.date || 0) - new Date(first.date || 0));
  }

  function getLegacyDonationHistory(session, account) {
    if (Array.isArray(account?.donationHistory)) {
      return account.donationHistory.map((item, index) => ({
        id: item.id || `LEGACY-${index}`,
        requestId: item.requestId || 'Previous donation',
        date: item.date,
        hospital: item.location || item.hospital || 'BloodBridge Center',
        bloodType: item.bloodType || account.bloodType || '—',
        units: Number(item.units || 1),
        status: item.status || 'Completed',
        badge: 'green',
        completed: true
      }));
    }

    if (session.email === 'donor@bloodbridge.demo') {
      return [
        { id: 'DEMO-1', requestId: 'DON-24012', date: '2025-10-12', hospital: 'City General Hospital', bloodType: 'O−', units: 1, status: 'Completed', badge: 'green', completed: true },
        { id: 'DEMO-2', requestId: 'DON-23664', date: '2025-06-05', hospital: 'Metro Blood Center', bloodType: 'O−', units: 1, status: 'Completed', badge: 'green', completed: true },
        { id: 'DEMO-3', requestId: 'DON-23018', date: '2025-02-18', hospital: 'City General Hospital', bloodType: 'O−', units: 1, status: 'Completed', badge: 'green', completed: true },
        { id: 'DEMO-4', requestId: 'DON-22487', date: '2024-10-21', hospital: 'St. Jude Medical Center', bloodType: 'O−', units: 1, status: 'Completed', badge: 'green', completed: true }
      ];
    }

    return [];
  }

  function combinedDonationHistory(session, account) {
    const emergencyActivity = getEmergencyDonationActivity(session);
    const existingIds = new Set(emergencyActivity.map(item => item.requestId));
    const legacy = getLegacyDonationHistory(session, account)
      .filter(item => !existingIds.has(item.requestId));

    return [...emergencyActivity, ...legacy]
      .sort((first, second) => new Date(second.date || 0) - new Date(first.date || 0));
  }

  function getImpact(history, account, session) {
    const completed = history.filter(item => item.completed);
    const completedUnits = completed.reduce((sum, item) => sum + Number(item.units || 1), 0);

    return {
      donations: completed.length,
      unitsDonated: completedUnits,
      livesSaved: Number(account?.livesSaved ?? (session.email === 'donor@bloodbridge.demo' ? 12 : completedUnits * 3))
    };
  }

  function urgentCompatibleRequest(profile) {
    return readJSON(REQUESTS_KEY, [])
      .filter(request =>
        ['active', 'partially_matched'].includes(request.status) &&
        requestRemainingUnits(request) > 0 &&
        compatibleWith(profile.bloodType, request.bloodType)
      )
      .sort((first, second) => {
        const priority = { Critical: 3, High: 2, Moderate: 1 };
        return (priority[second.urgency] || 0) - (priority[first.urgency] || 0) || new Date(second.createdAt) - new Date(first.createdAt);
      })[0] || null;
  }

  function historyRows(history) {
    if (!history.length) {
      return `
        <tr>
          <td colspan="6">
            <div class="empty-state" style="padding:34px 16px">
              ${I('drop')}
              <h3>No donation activity yet</h3>
              <p>Your confirmed and completed BloodBridge donations will appear here.</p>
            </div>
          </td>
        </tr>
      `;
    }

    return history.slice(0, 6).map(item => `
      <tr>
        <td><strong>${escapeHTML(formatDate(item.date))}</strong></td>
        <td>
          <strong>${escapeHTML(item.hospital)}</strong>
          <span class="donor-history-privacy">Verified medical facility</span>
        </td>
        <td><span class="type-chip">${escapeHTML(item.bloodType)}</span></td>
        <td>${escapeHTML(item.requestId)}</td>
        <td>${item.units} unit${item.units === 1 ? '' : 's'}</td>
        <td><span class="badge badge-${item.badge}">${escapeHTML(item.status)}</span></td>
      </tr>
    `).join('');
  }

  function avatarMarkup(profile) {
    if (profile.photo) {
      return `<div class="donor-dashboard-avatar avatar--photo" style="background-image:url('${profile.photo}')" aria-label="${escapeHTML(profile.fullName)} profile photo"></div>`;
    }

    return `<div class="donor-dashboard-avatar">${escapeHTML(initials(profile.fullName))}</div>`;
  }

  window.donorDashboard = function donorDashboard() {
    const session = getSession();

    if (!session || session.role !== 'donor') {
      return shell(
        '<div class="card empty-state"><h3>Donor dashboard unavailable</h3><p>Please sign in through the Donor Portal.</p></div>',
        '/donor-dashboard',
        'donor',
        'My Dashboard'
      );
    }

    const account = getAccount(session);
    const profile = getProfile(session, account);
    const settings = getDonorSettings(session);
    const history = combinedDonationHistory(session, account);
    const impact = getImpact(history, account, session);
    const urgentRequest = urgentCompatibleRequest(profile);
    const available = settings.donationAvailability;

    const content = `
      <section class="donor-hero donor-hero--dynamic">
        <div>
          <h1>Hello, ${escapeHTML(firstName(profile.fullName))}</h1>
          <p>
            ${available
              ? 'You are available for compatible BloodBridge donation alerts.'
              : 'Your donation availability is currently paused in Settings.'}
          </p>

          <div class="donor-type donor-type--dynamic">
            ${avatarMarkup(profile)}
            <div>
              <span>Your blood type</span>
              <strong>${escapeHTML(profile.bloodType)} ${profile.bloodType === 'O−' ? '· Universal Red Cell Donor' : '· Verified Donor'}</strong>
            </div>
          </div>
        </div>

        <div class="impact-box">
          <div class="impact-stat">${I('heart')}<strong>${impact.livesSaved}</strong><span>Lives saved</span></div>
          <div class="impact-stat">${I('drop')}<strong>${impact.donations}</strong><span>Completed donations</span></div>
        </div>
      </section>

      ${urgentRequest ? `
        <section class="card urgent-card">
          <span class="urgent-icon">${I('alert')}</span>
          <div class="urgent-copy">
            <h3>Urgent Need for ${escapeHTML(urgentRequest.bloodType)} Blood</h3>
            <p>${escapeHTML(urgentRequest.hospitalName)} needs ${requestRemainingUnits(urgentRequest)} more unit(s). Your ${escapeHTML(profile.bloodType)} blood is compatible.</p>
          </div>
          <a href="#/donor/requests" class="btn btn-primary">View Request ${I('arrow', 'icon-sm')}</a>
        </section>
      ` : `
        <section class="card urgent-card donor-ready-card">
          <span class="urgent-icon">${I('check-circle')}</span>
          <div class="urgent-copy"><h3>No urgent compatible request right now</h3><p>BloodBridge will show a live alert when a verified Hospital needs your blood type.</p></div>
          <button type="button" class="btn btn-secondary" data-schedule>Schedule Donation</button>
        </section>
      `}

      <section class="quick-grid">
        <button type="button" class="card quick-card" data-schedule>
          <span class="quick-icon">${I('calendar')}</span>
          <span><h3>Schedule Donation</h3><p>Book an appointment at a verified center.</p></span>
          ${I('chevron')}
        </button>
        <a href="#/donor/centers" class="card quick-card">
          <span class="quick-icon">${I('pin')}</span>
          <span><h3>Find Blood Bank</h3><p>Locate nearby donation facilities.</p></span>
          ${I('chevron')}
        </a>
      </section>

      <section class="card">
        <div class="card-head">
          <div>
            <h2>Donation History</h2>
            <p>Hospitals and emergency requests you responded to</p>
          </div>
          <a href="#/donor/profile" class="link-red">View full profile ${I('arrow')}</a>
        </div>
        <div class="donor-history-privacy-note">
          ${I('shield', 'icon-sm')}
          Patient names are hidden for medical privacy. Hospital and Request ID are shown for your records.
        </div>
        <div class="data-table-wrap">
          <table class="request-table donor-history-table">
            <thead>
              <tr><th>Date</th><th>Hospital / Recipient Facility</th><th>Blood Type</th><th>Request ID</th><th>Units</th><th>Status</th></tr>
            </thead>
            <tbody>${historyRows(history)}</tbody>
          </table>
        </div>
      </section>
    `;

    return shell(content, '/donor-dashboard', 'donor', 'My Dashboard');
  };

  const style = document.createElement('style');
  style.textContent = `
    /* Fixes the original span rule that pushed O− to the badge's top-left. */
    .donor-type > .blood-mini,
    .donor-type .blood-mini {
      display: grid !important;
      place-items: center !important;
      line-height: 1 !important;
      text-align: center !important;
    }

    .donor-dashboard-avatar {
      width: 48px;
      height: 48px;
      display: grid;
      place-items: center;
      flex: 0 0 auto;
      overflow: hidden;
      border: 3px solid rgba(255,255,255,.72);
      border-radius: 50%;
      color: var(--red-dark);
      background: #f2c9cc center/cover no-repeat;
      font-size: 12px;
      font-weight: 800;
      line-height: 1;
      text-align: center;
    }

    .donor-type--dynamic {
      align-items: center;
    }

    .donor-type--dynamic > div:last-child span {
      color: #8e9cae;
      font-size: 9px;
    }

    .donor-type--dynamic > div:last-child strong {
      color: #fff;
    }

    .donor-ready-card {
      border-color: #cce8d8;
      background: var(--green-soft);
    }

    .donor-ready-card .urgent-icon,
    .donor-ready-card .urgent-copy h3 {
      color: var(--green);
    }

    .donor-ready-card .urgent-copy p {
      color: #4f8068;
    }

    .donor-history-privacy-note {
      display: flex;
      align-items: center;
      gap: 7px;
      margin: 12px 18px 0;
      padding: 9px 11px;
      border-radius: 7px;
      color: var(--blue);
      background: var(--blue-soft);
      font-size: 8px;
    }

    .donor-history-privacy {
      display: block;
      margin-top: 3px;
      color: var(--slate-400);
      font-size: 7px;
    }

    .donor-history-table {
      min-width: 780px;
    }

    @media (max-width: 680px) {
      .donor-hero--dynamic {
        grid-template-columns: 1fr;
      }

      .donor-history-privacy-note {
        align-items: flex-start;
      }
    }
  `;
  document.head.appendChild(style);

  if (getRoute().path === '/donor/dashboard') {
    routePage();
  }
})();
