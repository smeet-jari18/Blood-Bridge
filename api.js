/*
  BloodBridge Frontend API Client
  -------------------------------
  This file creates one safe place for all frontend-to-backend requests.

  Initial use:
  - Backend health/connection check
  - JWT token storage
  - Login, registration, /me, refresh, and Admin user API helpers

  Existing localStorage UI workflows are not replaced yet.
*/

(() => {
  'use strict';

  const DEFAULT_API_URL = 'http://127.0.0.1:5000/api';
  const ACCESS_TOKEN_KEY = 'bloodbridge_api_access_token';
  const REFRESH_TOKEN_KEY = 'bloodbridge_api_refresh_token';
  const API_USER_KEY = 'bloodbridge_api_user';
  const API_URL_KEY = 'bloodbridge_api_url';

  class BloodBridgeAPIError extends Error {
    constructor(message, status = 0, data = null) {
      super(message);
      this.name = 'BloodBridgeAPIError';
      this.status = status;
      this.data = data;
    }
  }

  function normalizedBaseURL(value) {
    return String(value || DEFAULT_API_URL).trim().replace(/\/+$/, '');
  }

  function getBaseURL() {
    return normalizedBaseURL(localStorage.getItem(API_URL_KEY) || DEFAULT_API_URL);
  }

  function setBaseURL(url) {
    const normalized = normalizedBaseURL(url);
    localStorage.setItem(API_URL_KEY, normalized);
    return normalized;
  }

  function getAccessToken() {
    return sessionStorage.getItem(ACCESS_TOKEN_KEY) || '';
  }

  function getRefreshToken() {
    return sessionStorage.getItem(REFRESH_TOKEN_KEY) || '';
  }

  function getAPIUser() {
    try {
      return JSON.parse(sessionStorage.getItem(API_USER_KEY)) || null;
    } catch (error) {
      return null;
    }
  }

  function saveAuthentication(payload) {
    if (payload.access_token) {
      sessionStorage.setItem(ACCESS_TOKEN_KEY, payload.access_token);
    }

    if (payload.refresh_token) {
      sessionStorage.setItem(REFRESH_TOKEN_KEY, payload.refresh_token);
    }

    if (payload.user) {
      sessionStorage.setItem(API_USER_KEY, JSON.stringify(payload.user));
    }
  }

  function clearAuthentication() {
    sessionStorage.removeItem(ACCESS_TOKEN_KEY);
    sessionStorage.removeItem(REFRESH_TOKEN_KEY);
    sessionStorage.removeItem(API_USER_KEY);
  }

  function buildURL(path) {
    const cleanPath = String(path || '').startsWith('/') ? path : `/${path}`;
    return `${getBaseURL()}${cleanPath}`;
  }

  async function parseResponse(response) {
    const contentType = response.headers.get('content-type') || '';

    if (contentType.includes('application/json')) {
      return response.json();
    }

    const text = await response.text();
    return text ? { message: text } : {};
  }

  async function request(path, options = {}) {
    const {
      method = 'GET',
      body,
      auth = false,
      refreshToken = false,
      timeout = 12000,
      retryAfterRefresh = true,
      headers = {}
    } = options;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeout);
    const requestHeaders = {
      Accept: 'application/json',
      ...headers
    };

    if (body !== undefined && !(body instanceof FormData)) {
      requestHeaders['Content-Type'] = 'application/json';
    }

    if (auth) {
      const token = refreshToken ? getRefreshToken() : getAccessToken();

      if (!token) {
        clearTimeout(timeoutId);
        throw new BloodBridgeAPIError('Authentication token is not available', 401);
      }

      requestHeaders.Authorization = `Bearer ${token}`;
    }

    let response;

    try {
      response = await fetch(buildURL(path), {
        method,
        headers: requestHeaders,
        body: body === undefined
          ? undefined
          : body instanceof FormData
            ? body
            : JSON.stringify(body),
        signal: controller.signal
      });
    } catch (error) {
      clearTimeout(timeoutId);

      if (error.name === 'AbortError') {
        throw new BloodBridgeAPIError(
          'Backend request timed out. Check that the Flask server is running.',
          0
        );
      }

      throw new BloodBridgeAPIError(
        'Cannot connect to the BloodBridge backend. Start python app.py on port 5000.',
        0
      );
    }

    clearTimeout(timeoutId);
    const data = await parseResponse(response);

    if (
      response.status === 401 &&
      auth &&
      !refreshToken &&
      retryAfterRefresh &&
      getRefreshToken()
    ) {
      try {
        await refreshAccessToken();
        return request(path, {
          ...options,
          retryAfterRefresh: false
        });
      } catch (refreshError) {
        clearAuthentication();
      }
    }

    if (!response.ok) {
      throw new BloodBridgeAPIError(
        data.message || `Backend request failed with HTTP ${response.status}`,
        response.status,
        data
      );
    }

    return data;
  }

  async function health() {
    return request('/health', {
      timeout: 5000
    });
  }

  async function login(email, password, role) {
    const data = await request('/auth/login', {
      method: 'POST',
      body: {
        email: String(email || '').trim().toLowerCase(),
        password,
        role
      }
    });

    saveAuthentication(data);
    return data;
  }

  async function registerDonor({ name, email, password }) {
    return request('/auth/register', {
      method: 'POST',
      body: {
        name,
        email: String(email || '').trim().toLowerCase(),
        password,
        role: 'donor'
      }
    });
  }

  async function registerDonorProfile({
    name,
    phone,
    bloodType,
    latitude,
    longitude,
    lastDonationDate = null,
    optedInForAlerts = true
  }) {
    return request('/donors/register', {
      method: 'POST',
      auth: true,
      body: {
        name,
        phone,
        blood_type: String(bloodType || '').replaceAll('−', '-'),
        latitude: Number(latitude),
        longitude: Number(longitude),
        last_donation_date: lastDonationDate || null,
        opted_in_for_alerts: Boolean(optedInForAlerts)
      }
    });
  }

  async function getMyDonorProfile() {
    return request('/donors/me', {
      auth: true
    });
  }

  async function getDonorProfile(donorId) {
    return request(`/donors/${Number(donorId)}`, {
      auth: true
    });
  }

  async function updateDonorProfile(donorId, changes) {
    const body = { ...changes };

    if (body.bloodType !== undefined) {
      body.blood_type = String(body.bloodType).replaceAll('−', '-');
      delete body.bloodType;
    }

    if (body.optedInForAlerts !== undefined) {
      body.opted_in_for_alerts = Boolean(body.optedInForAlerts);
      delete body.optedInForAlerts;
    }

    return request(`/donors/${Number(donorId)}`, {
      method: 'PUT',
      auth: true,
      body
    });
  }

  async function getDonorDashboard(donorId) {
    return request(`/donors/${Number(donorId)}/dashboard`, {
      auth: true
    });
  }

  async function listDonors() {
    return request('/donors', {
      auth: true
    });
  }

  async function logDonation(donorId, donationDate = null) {
    return request(`/donors/${Number(donorId)}/donations`, {
      method: 'POST',
      auth: true,
      body: {
        donation_date: donationDate || new Date().toISOString().slice(0, 10)
      }
    });
  }

  async function requestHospitalAccess({
    facilityName,
    licenseNumber,
    authorizedContact,
    phone,
    address,
    email,
    password,
    latitude = null,
    longitude = null
  }) {
    return request('/hospitals/request-access', {
      method: 'POST',
      body: {
        facility_name: facilityName,
        license_number: licenseNumber,
        authorized_contact: authorizedContact,
        phone,
        address,
        email: String(email || '').trim().toLowerCase(),
        password,
        latitude,
        longitude
      }
    });
  }

  async function getMyHospitalProfile() {
    return request('/hospitals/me', {
      auth: true
    });
  }

  async function listHospitals(status = '') {
    const query = status ? `?status=${encodeURIComponent(status)}` : '';
    return request(`/hospitals${query}`, {
      auth: true
    });
  }

  async function listPendingHospitals() {
    return request('/hospitals/pending', {
      auth: true
    });
  }

  async function getHospitalProfile(hospitalId) {
    return request(`/hospitals/${Number(hospitalId)}`, {
      auth: true
    });
  }

  async function approveHospital(hospitalId) {
    return request(`/hospitals/${Number(hospitalId)}/approve`, {
      method: 'POST',
      auth: true,
      body: {}
    });
  }

  async function rejectHospital(hospitalId, reason) {
    return request(`/hospitals/${Number(hospitalId)}/reject`, {
      method: 'POST',
      auth: true,
      body: { reason }
    });
  }

  async function updateHospitalProfile(hospitalId, changes) {
    return request(`/hospitals/${Number(hospitalId)}`, {
      method: 'PUT',
      auth: true,
      body: changes
    });
  }

  async function me() {
    const data = await request('/auth/me', {
      auth: true
    });

    if (data.user) {
      sessionStorage.setItem(API_USER_KEY, JSON.stringify(data.user));
    }

    return data;
  }

  async function refreshAccessToken() {
    const data = await request('/auth/refresh', {
      method: 'POST',
      auth: true,
      refreshToken: true,
      retryAfterRefresh: false
    });

    if (data.access_token) {
      sessionStorage.setItem(ACCESS_TOKEN_KEY, data.access_token);
    }

    return data;
  }

  async function adminCreateUser({ name, email, password, role }) {
    return request('/auth/admin/users', {
      method: 'POST',
      auth: true,
      body: {
        name,
        email: String(email || '').trim().toLowerCase(),
        password,
        role
      }
    });
  }

  function logout() {
    clearAuthentication();
  }

  const API = {
    BloodBridgeAPIError,
    request,
    health,
    login,
    registerDonor,
    registerDonorProfile,
    getMyDonorProfile,
    getDonorProfile,
    updateDonorProfile,
    getDonorDashboard,
    listDonors,
    logDonation,
    requestHospitalAccess,
    getMyHospitalProfile,
    listHospitals,
    listPendingHospitals,
    getHospitalProfile,
    approveHospital,
    rejectHospital,
    updateHospitalProfile,
    me,
    refreshAccessToken,
    adminCreateUser,
    logout,
    getBaseURL,
    setBaseURL,
    getAccessToken,
    getRefreshToken,
    getAPIUser,
    clearAuthentication
  };

  window.BloodBridgeAPI = API;

  // ---------------------------------------------------------------------------
  // Visual backend connection indicator
  // ---------------------------------------------------------------------------

  let currentStatus = 'checking';
  let statusMessage = 'Checking backend connection';
  let healthTimer = null;
  let observerFrame = null;

  function statusLabel() {
    if (currentStatus === 'online') return 'API Online';
    if (currentStatus === 'offline') return 'API Offline';
    return 'API Checking';
  }

  function addStatusIndicator() {
    const topbarRight = document.querySelector('.topbar-right');
    if (!topbarRight) return;

    let indicator = topbarRight.querySelector('[data-api-status]');

    if (!indicator) {
      indicator = document.createElement('span');
      indicator.setAttribute('data-api-status', '');
      indicator.className = 'api-status-indicator';
      topbarRight.prepend(indicator);
    }

    indicator.className = `api-status-indicator api-status-indicator--${currentStatus}`;
    indicator.title = statusMessage;
    indicator.innerHTML = `<i></i><span>${statusLabel()}</span>`;
  }

  async function checkConnection(showToast = false) {
    currentStatus = 'checking';
    statusMessage = 'Checking backend connection';
    addStatusIndicator();

    try {
      const result = await health();
      currentStatus = result.status === 'success' ? 'online' : 'offline';
      statusMessage = result.database === 'connected'
        ? 'Flask API and database are connected'
        : 'Flask API responded but the database has a problem';

      if (showToast && currentStatus === 'online' && typeof toast === 'function') {
        toast('Backend connected', 'Flask API and SQLite database are online.');
      }
    } catch (error) {
      currentStatus = 'offline';
      statusMessage = error.message;

      if (showToast && typeof toast === 'function') {
        toast('Backend offline', error.message, 'error');
      }
    }

    addStatusIndicator();
    return currentStatus;
  }

  function startHealthMonitoring() {
    clearInterval(healthTimer);
    checkConnection(false);
    healthTimer = setInterval(() => checkConnection(false), 60000);
  }

  document.addEventListener('click', event => {
    const indicator = event.target.closest('[data-api-status]');
    if (!indicator) return;

    event.preventDefault();
    checkConnection(true);
  });

  const appObserver = new MutationObserver(() => {
    if (observerFrame) cancelAnimationFrame(observerFrame);
    observerFrame = requestAnimationFrame(addStatusIndicator);
  });

  appObserver.observe(document.getElementById('app'), {
    childList: true,
    subtree: true
  });

  const style = document.createElement('style');
  style.textContent = `
    .api-status-indicator {
      height: 28px;
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 0 9px;
      border: 1px solid var(--slate-200);
      border-radius: 999px;
      color: var(--slate-500);
      background: var(--slate-50);
      font-size: 8px;
      font-weight: 800;
      text-transform: uppercase;
      letter-spacing: .5px;
      cursor: pointer;
    }

    .api-status-indicator i {
      width: 6px;
      height: 6px;
      border-radius: 50%;
      background: currentColor;
    }

    .api-status-indicator--online {
      color: var(--green);
      border-color: #cce8d8;
      background: var(--green-soft);
    }

    .api-status-indicator--offline {
      color: var(--red);
      border-color: var(--red-border);
      background: var(--red-soft);
    }

    .api-status-indicator--checking i {
      animation: apiStatusPulse 1s ease-in-out infinite;
    }

    @keyframes apiStatusPulse {
      0%,100% { opacity: .35; }
      50% { opacity: 1; }
    }

    @media (max-width: 900px) {
      .api-status-indicator span {
        display: none;
      }

      .api-status-indicator {
        width: 27px;
        padding: 0;
        justify-content: center;
      }
    }
  `;
  document.head.appendChild(style);

  startHealthMonitoring();
})();
