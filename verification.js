/*
  BloodBridge — Backend Hospital Verification Queue
  -------------------------------------------------
  Uses Flask APIs instead of localStorage:
  - GET  /api/hospitals
  - POST /api/hospitals/:id/approve
  - POST /api/hospitals/:id/reject

  Requires a Backend Admin JWT from api.js.
*/

(() => {
  'use strict';

  const SESSION_KEY = 'bloodbridge_session';
  let hospitalCache = [];
  let activeFilter = 'pending';
  let searchValue = '';
  let pollingTimer = null;
  let loading = false;

  function escapeHTML(value) {
    return String(value ?? '')
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#039;');
  }

  function getSession() {
    try {
      const session = JSON.parse(sessionStorage.getItem(SESSION_KEY));
      return session && session.loggedIn ? session : null;
    } catch (error) {
      return null;
    }
  }

  function formatDate(value) {
    if (!value) return 'Not available';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return 'Not available';

    return date.toLocaleString('en-IN', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    });
  }

  function hoursWaiting(value) {
    const time = new Date(value).getTime();
    if (!time) return 0;
    return Math.max(0, Math.floor((Date.now() - time) / 3600000));
  }

  function waitingLabel(value) {
    const hours = hoursWaiting(value);
    if (hours < 1) return 'Submitted just now';
    if (hours < 24) return `${hours}h waiting`;
    return `${Math.floor(hours / 24)}d waiting`;
  }

  function statusInfo(status) {
    const statuses = {
      pending: { label: 'Pending Verification', badge: 'amber' },
      approved: { label: 'Approved', badge: 'green' },
      rejected: { label: 'Rejected', badge: 'red' }
    };
    return statuses[status] || statuses.pending;
  }

  function verificationStats() {
    return {
      total: hospitalCache.length,
      pending: hospitalCache.filter(item => item.verification_status === 'pending').length,
      approved: hospitalCache.filter(item => item.verification_status === 'approved').length,
      rejected: hospitalCache.filter(item => item.verification_status === 'rejected').length,
      delayed: hospitalCache.filter(item =>
        item.verification_status === 'pending' && hoursWaiting(item.created_at) >= 48
      ).length
    };
  }

  function setText(id, value) {
    const element = document.getElementById(id);
    if (element) element.textContent = value;
  }

  function updateStats() {
    const stats = verificationStats();
    setText('backendPendingCount', stats.pending);
    setText('backendDelayedCount', stats.delayed);
    setText('backendApprovedCount', stats.approved);
    setText('backendRejectedCount', stats.rejected);

    document.querySelectorAll('[data-backend-verification-filter]').forEach(button => {
      const filter = button.dataset.backendVerificationFilter;
      const count = filter === 'all' ? stats.total : stats[filter] || 0;
      const label = filter === 'all'
        ? 'All'
        : filter.charAt(0).toUpperCase() + filter.slice(1);
      button.textContent = `${label} (${count})`;
    });

    const navItem = navSets.admin?.find(item => item[2] === '/admin/verification');
    if (navItem) navItem[3] = stats.pending ? String(stats.pending) : undefined;

    const visibleNavCount = document.querySelector(
      '.nav-item[href="#/admin/verification"] .nav-count'
    );

    if (visibleNavCount) {
      if (stats.pending) visibleNavCount.textContent = stats.pending;
      else visibleNavCount.remove();
    }
  }

  function hospitalRow(hospital) {
    const status = statusInfo(hospital.verification_status);
    const search = `${hospital.facility_name} ${hospital.email} ${hospital.license_number} ${hospital.address}`.toLowerCase();
    const initials = String(hospital.facility_name || 'Hospital')
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map(part => part[0].toUpperCase())
      .join('');

    return `
      <tr
        data-backend-hospital-row
        data-status="${escapeHTML(hospital.verification_status)}"
        data-search="${escapeHTML(search)}"
      >
        <td>
          <div class="table-person">
            <div class="avatar">${escapeHTML(initials || 'H')}</div>
            <div>
              <strong>${escapeHTML(hospital.facility_name)}</strong>
              <span>HOSP-API-${hospital.id}</span>
            </div>
          </div>
        </td>
        <td>
          <strong class="backend-hospital-email">${escapeHTML(hospital.email)}</strong>
          <span class="backend-hospital-phone">${escapeHTML(hospital.phone)}</span>
        </td>
        <td>
          ${escapeHTML(formatDate(hospital.created_at))}
          <br />
          <span class="${hoursWaiting(hospital.created_at) >= 48 && hospital.verification_status === 'pending' ? 'text-red' : 'muted'}">
            ${escapeHTML(waitingLabel(hospital.created_at))}
          </span>
        </td>
        <td>
          <strong class="backend-hospital-email">${escapeHTML(hospital.license_number)}</strong>
          <span class="backend-hospital-phone">${escapeHTML(hospital.address)}</span>
        </td>
        <td><span class="badge badge-${status.badge} badge-dot">${status.label}</span></td>
        <td>
          <button
            type="button"
            class="btn ${hospital.verification_status === 'pending' ? 'btn-primary' : 'btn-secondary'} btn-sm"
            data-backend-hospital-review="${hospital.id}"
          >
            ${hospital.verification_status === 'pending' ? 'Review' : 'View Details'}
          </button>
        </td>
      </tr>
    `;
  }

  function visibleHospitals() {
    return hospitalCache.filter(hospital => {
      const statusMatches = activeFilter === 'all' || hospital.verification_status === activeFilter;
      const searchable = `${hospital.facility_name} ${hospital.email} ${hospital.license_number} ${hospital.address}`.toLowerCase();
      const searchMatches = !searchValue || searchable.includes(searchValue);
      return statusMatches && searchMatches;
    });
  }

  function renderTable() {
    const body = document.getElementById('backendVerificationBody');
    if (!body) return;

    const hospitals = visibleHospitals();

    if (!hospitals.length) {
      body.innerHTML = `
        <tr>
          <td colspan="6">
            <div class="empty-state" style="padding:44px 20px">
              ${I(activeFilter === 'pending' ? 'shield' : 'search')}
              <h3>${activeFilter === 'pending' ? 'No pending Hospital requests' : 'No matching Hospitals'}</h3>
              <p>${activeFilter === 'pending' ? 'New backend access requests will automatically appear here.' : 'Try another filter or search term.'}</p>
            </div>
          </td>
        </tr>
      `;
      return;
    }

    body.innerHTML = hospitals.map(hospitalRow).join('');
  }

  function renderLoading() {
    const body = document.getElementById('backendVerificationBody');
    if (!body) return;

    body.innerHTML = `
      <tr>
        <td colspan="6">
          <div class="empty-state backend-queue-loading" style="padding:48px 20px">
            <span class="backend-loading-ring"></span>
            <h3>Loading Hospital requests...</h3>
            <p>Reading the secure verification queue from Flask.</p>
          </div>
        </td>
      </tr>
    `;
  }

  function renderError(message) {
    const body = document.getElementById('backendVerificationBody');
    if (!body) return;

    body.innerHTML = `
      <tr>
        <td colspan="6">
          <div class="empty-state" style="padding:44px 20px">
            ${I('alert')}
            <h3>Could not load verification queue</h3>
            <p>${escapeHTML(message)}</p>
            <button type="button" class="btn btn-primary" data-refresh-backend-verification style="margin-top:14px">Try Again</button>
          </div>
        </td>
      </tr>
    `;
  }

  async function loadHospitals({ showToast = false, showLoading = false } = {}) {
    if (loading || getRoute().path !== '/admin/verification') return;

    const session = getSession();
    if (!session || session.role !== 'admin' || !window.BloodBridgeAPI) return;

    loading = true;
    if (showLoading) renderLoading();

    try {
      const response = await window.BloodBridgeAPI.listHospitals();
      hospitalCache = response.hospitals || [];
      updateStats();
      renderTable();

      if (showToast) {
        toast('Verification queue refreshed', `${verificationStats().pending} Hospital request(s) are pending.`);
      }
    } catch (error) {
      renderError(error.message);

      if (showToast) {
        toast('Queue refresh failed', error.message, 'error');
      }
    } finally {
      loading = false;
    }
  }

  window.verificationPage = function verificationPage() {
    const content = `
      ${pageHead(
        'Hospital Verification',
        'Review real facility credentials and control Backend Hospital Portal access.',
        `<button type="button" class="btn btn-secondary" data-refresh-backend-verification>${I('check-circle', 'icon-sm')} Refresh Queue</button>`
      )}

      <div class="queue-stats">
        <div class="card queue-stat"><span>PENDING APPROVAL</span><strong class="text-amber" id="backendPendingCount">—</strong></div>
        <div class="card queue-stat"><span>WAITING &gt; 48H</span><strong class="text-red" id="backendDelayedCount">—</strong></div>
        <div class="card queue-stat"><span>APPROVED</span><strong class="text-green" id="backendApprovedCount">—</strong></div>
        <div class="card queue-stat"><span>REJECTED</span><strong id="backendRejectedCount">—</strong></div>
      </div>

      <section class="card table-card">
        <div class="table-tools backend-verification-tools">
          <div class="tabs">
            <button type="button" class="tab active" data-backend-verification-filter="pending">Pending</button>
            <button type="button" class="tab" data-backend-verification-filter="approved">Approved</button>
            <button type="button" class="tab" data-backend-verification-filter="rejected">Rejected</button>
            <button type="button" class="tab" data-backend-verification-filter="all">All</button>
          </div>

          <div class="filter-search" style="max-width:280px">
            ${I('search')}
            <input id="backendVerificationSearch" type="search" placeholder="Search Hospital, email or licence..." />
          </div>
        </div>

        <div class="data-table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>Hospital / ID</th>
                <th>Official Contact</th>
                <th>Submitted</th>
                <th>Licence / Address</th>
                <th>Status</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody id="backendVerificationBody">
              <tr><td colspan="6"><div class="empty-state"><p>Preparing verification queue...</p></div></td></tr>
            </tbody>
          </table>
        </div>

        <div class="table-footer">
          <span>Data source: Flask API + SQLite</span>
          <span class="badge badge-green badge-dot">Backend Connected</span>
        </div>
      </section>
    `;

    setTimeout(() => loadHospitals({ showLoading: true }), 0);
    return shell(content, '/verification', 'admin', 'Hospital Verification');
  };

  function detailItem(label, value) {
    return `<div class="info-item"><span>${escapeHTML(label)}</span><strong>${escapeHTML(value || 'Not provided')}</strong></div>`;
  }

  function openHospitalReview(hospitalId) {
    const hospital = hospitalCache.find(item => Number(item.id) === Number(hospitalId));
    if (!hospital) {
      toast('Hospital not found', 'Refresh the Backend verification queue.', 'error');
      return;
    }

    const status = statusInfo(hospital.verification_status);
    const pending = hospital.verification_status === 'pending';

    openModal(`
      <div class="modal-head">
        <div><h2>Hospital Verification Review</h2><p style="margin:4px 0 0;color:var(--slate-500);font-size:9px">HOSP-API-${hospital.id}</p></div>
        <button type="button" class="modal-close" data-close-modal>${I('x')}</button>
      </div>
      <div class="modal-body">
        <div class="approval-entity">
          <span class="entity-icon">${I('hospital')}</span>
          <div style="flex:1"><h3 style="margin:0 0 5px">${escapeHTML(hospital.facility_name)}</h3><p class="muted" style="margin:0;font-size:9px">Submitted ${escapeHTML(formatDate(hospital.created_at))}</p></div>
          <span class="badge badge-${status.badge} badge-dot">${status.label}</span>
        </div>

        <div class="separator" style="margin:18px 0"></div>
        <div class="info-grid backend-hospital-info">
          ${detailItem('Institutional Email', hospital.email)}
          ${detailItem('Contact Number', hospital.phone)}
          ${detailItem('Licence Number', hospital.license_number)}
          ${detailItem('Authorized Person', hospital.authorized_contact)}
          ${detailItem('Facility Address', hospital.address)}
          ${detailItem('Waiting Time', waitingLabel(hospital.created_at))}
        </div>

        ${pending ? `
          <div class="summary-note" style="margin-bottom:0">${I('alert', 'icon-sm')} Approval immediately enables JWT Hospital login. Verify the licence and official contact first.</div>
        ` : `
          <div class="summary-note" style="margin-bottom:0;background:${hospital.verification_status === 'approved' ? 'var(--green-soft)' : 'var(--red-soft)'};color:${hospital.verification_status === 'approved' ? 'var(--green)' : 'var(--red)'}">
            ${I(hospital.verification_status === 'approved' ? 'check-circle' : 'alert', 'icon-sm')}
            ${hospital.verification_status === 'approved'
              ? `Approved by ${escapeHTML(hospital.verifier_name || 'Admin')} on ${escapeHTML(formatDate(hospital.verified_at))}.`
              : `Rejected: ${escapeHTML(hospital.rejection_reason || 'No reason available')}`}
          </div>
        `}
      </div>
    `, pending ? `
      <button type="button" class="btn btn-danger-outline" data-open-backend-rejection="${hospital.id}">Reject Request</button>
      <button type="button" class="btn btn-primary" data-approve-backend-hospital="${hospital.id}">${I('check', 'icon-sm')} Approve Hospital</button>
    ` : `<button type="button" class="btn btn-secondary" data-close-modal>Close</button>`);
  }

  function openRejectDialog(hospitalId) {
    const hospital = hospitalCache.find(item => Number(item.id) === Number(hospitalId));
    if (!hospital) return;

    closeModal();
    openModal(`
      <div class="modal-head"><h2>Reject Hospital Request</h2><button type="button" class="modal-close" data-close-modal>${I('x')}</button></div>
      <form id="backendHospitalRejectForm" data-hospital-id="${hospital.id}">
        <div class="modal-body">
          <p class="muted" style="margin-top:0;font-size:10px;line-height:1.6">Explain why <strong>${escapeHTML(hospital.facility_name)}</strong> cannot be approved. The reason will be shown during login.</p>
          <label class="profile-field"><span>Rejection Reason</span><textarea class="form-control" name="reason" minlength="5" rows="4" placeholder="Enter at least 5 characters..." required></textarea></label>
        </div>
        <div class="modal-foot"><button type="button" class="btn btn-secondary" data-close-modal>Cancel</button><button type="submit" class="btn btn-danger-outline">Confirm Rejection</button></div>
      </form>
    `);
  }

  async function approveHospital(hospitalId, button) {
    button.disabled = true;
    try {
      const response = await window.BloodBridgeAPI.approveHospital(hospitalId);
      closeModal();
      toast('Hospital approved', `${response.hospital.facility_name} can now use Backend Hospital Login.`);
      await loadHospitals();
    } catch (error) {
      button.disabled = false;
      toast('Approval failed', error.message, 'error');
    }
  }

  async function rejectHospital(form) {
    if (!form.checkValidity()) {
      form.reportValidity();
      return;
    }

    const button = form.querySelector('button[type="submit"]');
    button.disabled = true;

    try {
      const response = await window.BloodBridgeAPI.rejectHospital(
        form.dataset.hospitalId,
        new FormData(form).get('reason')
      );
      closeModal();
      toast('Hospital request rejected', `${response.hospital.facility_name} was not granted access.`, 'error');
      await loadHospitals();
    } catch (error) {
      button.disabled = false;
      toast('Rejection failed', error.message, 'error');
    }
  }

  document.addEventListener('click', event => {
    const refreshButton = event.target.closest('[data-refresh-backend-verification]');
    if (refreshButton) {
      event.preventDefault();
      loadHospitals({ showToast: true, showLoading: true });
      return;
    }

    const filterButton = event.target.closest('[data-backend-verification-filter]');
    if (filterButton) {
      event.preventDefault();
      activeFilter = filterButton.dataset.backendVerificationFilter;
      document.querySelectorAll('[data-backend-verification-filter]').forEach(button => button.classList.remove('active'));
      filterButton.classList.add('active');
      renderTable();
      return;
    }

    const reviewButton = event.target.closest('[data-backend-hospital-review]');
    if (reviewButton) {
      event.preventDefault();
      openHospitalReview(reviewButton.dataset.backendHospitalReview);
      return;
    }

    const approveButton = event.target.closest('[data-approve-backend-hospital]');
    if (approveButton) {
      event.preventDefault();
      approveHospital(approveButton.dataset.approveBackendHospital, approveButton);
      return;
    }

    const rejectButton = event.target.closest('[data-open-backend-rejection]');
    if (rejectButton) {
      event.preventDefault();
      openRejectDialog(rejectButton.dataset.openBackendRejection);
    }
  });

  document.addEventListener('input', event => {
    if (event.target.id === 'backendVerificationSearch') {
      searchValue = event.target.value.trim().toLowerCase();
      renderTable();
    }
  });

  document.addEventListener('submit', event => {
    if (event.target.id !== 'backendHospitalRejectForm') return;
    event.preventDefault();
    event.stopImmediatePropagation();
    rejectHospital(event.target);
  }, true);

  const style = document.createElement('style');
  style.textContent = `
    .backend-hospital-email,
    .backend-hospital-phone { display:block; }
    .backend-hospital-email { color:var(--slate-800);font-size:9px; }
    .backend-hospital-phone { margin-top:4px;color:var(--slate-500);font-size:8px; }
    .backend-loading-ring {
      width:28px;height:28px;display:block;margin:0 auto 12px;border:3px solid var(--slate-200);border-top-color:var(--red);border-radius:50%;animation:backendQueueSpin .8s linear infinite;
    }
    @keyframes backendQueueSpin { to { transform:rotate(360deg); } }
    .backend-hospital-info .info-item:nth-last-child(-n + 2) { border-bottom:0; }
    @media (max-width:760px) {
      .backend-verification-tools { align-items:stretch;flex-direction:column; }
      .backend-verification-tools .tabs { overflow-x:auto; }
      .backend-verification-tools .filter-search { width:100%;max-width:none !important; }
    }
  `;
  document.head.appendChild(style);

  clearInterval(pollingTimer);
  pollingTimer = setInterval(() => {
    if (getRoute().path === '/admin/verification' && !modalRoot.children.length && !document.hidden) {
      loadHospitals();
    }
  }, 10000);

  if (getRoute().path === '/admin/verification') routePage();
})();
