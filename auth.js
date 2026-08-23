/*
  BloodBridge Authentication Module
  ---------------------------------
  Front-end hackathon authentication for:
  - Donor login and registration
  - Hospital login and access request
  - Admin login (no public registration)

  NOTE: Accounts are stored in localStorage for the demo only.
  Production authentication must use a secure backend/Firebase/Supabase.
*/

(() => {
  'use strict';

  const ACCOUNTS_KEY = 'bloodbridge_accounts';
  const SESSION_KEY = 'bloodbridge_session';

  const dashboardByRole = {
    donor: '/donor-dashboard',
    hospital: '/dashboard',
    admin: '/admin'
  };

  const roleDetails = {
    donor: {
      title: 'Welcome back, donor.',
      description: 'Manage your appointments, view your donation impact, and respond to urgent blood needs.',
      label: 'Email address',
      placeholder: 'donor@example.com',
      button: 'Login as Donor',
      icon: 'heart'
    },
    hospital: {
      title: 'Secure access for clinical teams.',
      description: 'Monitor inventory, submit emergency requests, and coordinate verified blood matches.',
      label: 'Institutional email',
      placeholder: 'doctor@hospital.org',
      button: 'Secure Hospital Login',
      icon: 'hospital'
    },
    admin: {
      title: 'BloodBridge administration.',
      description: 'Manage users, verify facilities, review requests, and monitor the complete BloodBridge network.',
      label: 'Administrator email',
      placeholder: 'admin@bloodbridge.org',
      button: 'Login as Administrator',
      icon: 'shield'
    }
  };

  const demoAccounts = [
    {
      fullName: 'Alex Morgan',
      email: 'donor@bloodbridge.demo',
      password: 'demo123',
      role: 'donor',
      status: 'active'
    },
    {
      fullName: 'Dr. Sarah Chen',
      email: 'hospital@bloodbridge.demo',
      password: 'demo123',
      role: 'hospital',
      status: 'active'
    },
    {
      fullName: 'BloodBridge Admin',
      email: 'admin@bloodbridge.demo',
      password: 'admin123',
      role: 'admin',
      status: 'active'
    }
  ];

  function normalizeEmail(value) {
    return String(value || '').trim().toLowerCase();
  }

  function getStoredAccounts() {
    try {
      const accounts = JSON.parse(localStorage.getItem(ACCOUNTS_KEY));
      return Array.isArray(accounts) ? accounts : [];
    } catch (error) {
      return [];
    }
  }

  function saveStoredAccounts(accounts) {
    localStorage.setItem(ACCOUNTS_KEY, JSON.stringify(accounts));
  }

  function findAccount(email) {
    const normalizedEmail = normalizeEmail(email);
    return [...demoAccounts, ...getStoredAccounts()].find(
      account => normalizeEmail(account.email) === normalizedEmail
    );
  }

  function saveBackendDonorMirror(user, donor, extra = {}) {
    const accounts = getStoredAccounts();
    const email = normalizeEmail(user.email);
    const existingIndex = accounts.findIndex(account => normalizeEmail(account.email) === email);
    const existingAccount = existingIndex >= 0 ? accounts[existingIndex] : {};
    const mirror = {
      id: `DNR-API-${donor.id}`,
      backendUserId: user.id,
      backendDonorId: donor.id,
      backend: true,
      role: 'donor',
      status: 'active',
      fullName: user.name,
      email,
      phone: donor.phone || extra.phone || existingAccount.phone || '',
      location: extra.location || existingAccount.location || '',
      bloodType: String(donor.blood_type || extra.bloodType || existingAccount.bloodType || '').replaceAll('-', '−'),
      latitude: donor.latitude,
      longitude: donor.longitude,
      totalDonations: donor.total_donations || 0,
      createdAt: donor.created_at || new Date().toISOString()
    };

    if (existingIndex >= 0) accounts[existingIndex] = { ...accounts[existingIndex], ...mirror };
    else accounts.push(mirror);

    saveStoredAccounts(accounts);
    return mirror;
  }

  function saveBackendHospitalMirror(user, hospital) {
    const accounts = getStoredAccounts();
    const email = normalizeEmail(user.email);
    const existingIndex = accounts.findIndex(account => normalizeEmail(account.email) === email);
    const mirror = {
      id: `HOSP-API-${hospital.id}`,
      backendUserId: user.id,
      backendHospitalId: hospital.id,
      backend: true,
      role: 'hospital',
      status: hospital.verification_status === 'approved' ? 'active' : hospital.verification_status,
      fullName: hospital.facility_name || user.name,
      email,
      phone: hospital.phone || '',
      location: hospital.address || '',
      licenseNumber: hospital.license_number || '',
      contactPerson: hospital.authorized_contact || '',
      latitude: hospital.latitude,
      longitude: hospital.longitude,
      verificationStatus: hospital.verification_status,
      createdAt: hospital.created_at || new Date().toISOString()
    };

    if (existingIndex >= 0) accounts[existingIndex] = { ...accounts[existingIndex], ...mirror };
    else accounts.push(mirror);

    saveStoredAccounts(accounts);
    return mirror;
  }

  function createSession(account) {
    const session = {
      loggedIn: true,
      role: account.role,
      email: account.email,
      fullName: account.fullName,
      authSource: account.backend ? 'backend' : 'local',
      backendUserId: account.backendUserId || null,
      backendDonorId: account.backendDonorId || null,
      backendHospitalId: account.backendHospitalId || null,
      loginTime: Date.now()
    };

    sessionStorage.setItem(SESSION_KEY, JSON.stringify(session));
    return session;
  }

  function passwordInput(id, placeholder, minimumLength = 6) {
    return `
      <div class="input-wrap">
        ${I('lock')}
        <input
          id="${id}"
          name="${id}"
          type="password"
          placeholder="${placeholder}"
          minlength="${minimumLength}"
          required
        />
        <button
          type="button"
          class="password-toggle"
          data-password-toggle
          aria-label="Show or hide password"
        >
          ${I('eye', 'icon-sm')}
        </button>
      </div>
    `;
  }

  function roleSelector(selectedRole) {
    return `
      <div class="role-switch role-switch--three" aria-label="Select account type">
        <button type="button" data-role="donor" class="${selectedRole === 'donor' ? 'active' : ''}">
          ${I('heart', 'icon-sm')} Donor
        </button>
        <button type="button" data-role="hospital" class="${selectedRole === 'hospital' ? 'active' : ''}">
          ${I('hospital', 'icon-sm')} Hospital
        </button>
        <button type="button" data-role="admin" class="${selectedRole === 'admin' ? 'active' : ''}">
          ${I('shield', 'icon-sm')} Admin
        </button>
      </div>
    `;
  }

  window.loginForm = function loginForm(role = 'donor') {
    const selectedRole = roleDetails[role] ? role : 'donor';
    const details = roleDetails[selectedRole];
    const demo = demoAccounts.find(account => account.role === selectedRole);

    return `
      <div class="auth-card">
        <div class="auth-heading">
          <span class="eyebrow">Account access</span>
          <h2>Sign in to BloodBridge</h2>
          <p>Select your account type and enter your verified credentials.</p>
        </div>

        ${roleSelector(selectedRole)}

        <form id="loginForm" data-role-value="${selectedRole}" novalidate>
          <div class="form-group">
            <label class="form-label" for="loginEmail">${details.label}</label>
            <div class="input-wrap">
              ${I('mail')}
              <input
                id="loginEmail"
                name="email"
                type="email"
                placeholder="${details.placeholder}"
                autocomplete="email"
                required
              />
            </div>
          </div>

          <div class="form-group">
            <label class="form-label" for="loginPassword">
              Password
              <a href="#" data-forgot>Forgot password?</a>
            </label>
            ${passwordInput('loginPassword', 'Enter your password')}
          </div>

          <label class="form-check">
            <input type="checkbox" name="remember" />
            Keep me signed in on this device
          </label>

          <button class="btn btn-primary btn-block btn-lg" type="submit">
            ${details.button} ${I('arrow')}
          </button>
        </form>

        ${selectedRole === 'admin' ? `
          <div class="backend-auth-note">
            ${I('shield', 'icon-sm')}
            <div>
              <strong>Secure Backend Authentication</strong>
              <span>Use the Administrator email and password created in the Flask backend.</span>
            </div>
            <span class="badge badge-green badge-dot">JWT</span>
          </div>
        ` : `
          <div class="demo-credentials">
            <div class="demo-credentials__top">
              <span>${I('lock', 'icon-sm')} Hackathon demo account</span>
              <button
                type="button"
                class="link-red demo-fill-button"
                data-use-demo
                data-email="${demo.email}"
                data-password="${demo.password}"
              >
                Use demo
              </button>
            </div>
            <code>${demo.email}</code>
            <code>Password: ${demo.password}</code>
          </div>
        `}

        ${selectedRole === 'admin' ? `
          <div class="admin-registration-note">
            ${I('shield', 'icon-sm')}
            <span>Administrator accounts are created internally and cannot be registered publicly.</span>
          </div>
        ` : `
          <div class="auth-divider">New to BloodBridge?</div>
          <a
            href="#/register?type=${selectedRole}"
            class="btn btn-secondary btn-block"
          >
            ${selectedRole === 'hospital' ? 'Request Hospital Access' : 'Create Donor Account'}
            ${I('arrow', 'icon-sm')}
          </a>
        `}

        <p class="auth-bottom">
          Need assistance? <a href="#" data-support>Contact support</a>
        </p>
      </div>
    `;
  };

  function donorRegistrationForm() {
    return `
      <form id="registerForm" data-registration-type="donor" novalidate>
        <div class="form-row">
          <div class="form-group">
            <label class="form-label" for="donorName">Full name</label>
            <div class="input-wrap">
              ${I('user')}
              <input id="donorName" name="fullName" type="text" placeholder="Your full name" required />
            </div>
          </div>

          <div class="form-group">
            <label class="form-label" for="donorBloodType">Blood type</label>
            <div class="input-wrap">
              ${I('drop')}
              <select id="donorBloodType" name="bloodType" class="has-icon" required>
                <option value="">Select type</option>
                <option>A+</option><option>A−</option>
                <option>B+</option><option>B−</option>
                <option>AB+</option><option>AB−</option>
                <option>O+</option><option>O−</option>
              </select>
            </div>
          </div>
        </div>

        <div class="form-row">
          <div class="form-group">
            <label class="form-label" for="donorEmail">Email address</label>
            <div class="input-wrap">
              ${I('mail')}
              <input id="donorEmail" name="email" type="email" placeholder="you@example.com" required />
            </div>
          </div>

          <div class="form-group">
            <label class="form-label" for="donorPhone">Contact number</label>
            <div class="input-wrap">
              ${I('phone')}
              <input id="donorPhone" name="phone" type="tel" placeholder="+91 98765 43210" required />
            </div>
          </div>
        </div>

        <div class="form-group">
          <label class="form-label" for="donorLocation">Location</label>
          <div class="input-wrap">
            ${I('pin')}
            <input id="donorLocation" name="location" type="text" placeholder="Ahmedabad, Gujarat" required />
          </div>
          <input id="donorLatitude" name="latitude" type="hidden" />
          <input id="donorLongitude" name="longitude" type="hidden" />
          <div class="donor-location-actions">
            <button type="button" class="btn btn-secondary btn-sm" data-capture-donor-location>
              ${I('pin', 'icon-sm')} Use Current Location
            </button>
            <button type="button" class="btn btn-ghost btn-sm" data-use-ahmedabad-location>
              Use Ahmedabad Demo Location
            </button>
            <span id="donorLocationStatus">Coordinates are required for nearby emergency matching.</span>
          </div>
        </div>

        <div class="form-row">
          <div class="form-group">
            <label class="form-label" for="registerPassword">Create password</label>
            ${passwordInput('registerPassword', 'Minimum 8 characters', 8)}
          </div>

          <div class="form-group">
            <label class="form-label" for="confirmPassword">Confirm password</label>
            ${passwordInput('confirmPassword', 'Enter password again', 8)}
          </div>
        </div>

        <label class="form-check">
          <input type="checkbox" name="consent" required />
          I agree to the Terms of Service, Privacy Policy, and donor health-data consent.
        </label>

        <button class="btn btn-primary btn-block btn-lg" type="submit">
          Create Donor Account ${I('arrow')}
        </button>
      </form>
    `;
  }

  function hospitalRegistrationForm() {
    return `
      <form id="registerForm" data-registration-type="hospital" novalidate>
        <div class="hospital-approval-banner">
          ${I('shield')}
          <div>
            <strong>Administrator verification required</strong>
            <span>Your hospital account will remain pending until its licence and details are approved.</span>
          </div>
        </div>

        <div class="form-row">
          <div class="form-group">
            <label class="form-label" for="hospitalName">Hospital / facility name</label>
            <div class="input-wrap">
              ${I('hospital')}
              <input id="hospitalName" name="fullName" type="text" placeholder="Official facility name" required />
            </div>
          </div>

          <div class="form-group">
            <label class="form-label" for="licenseNumber">Licence number</label>
            <div class="input-wrap">
              ${I('file')}
              <input id="licenseNumber" name="licenseNumber" type="text" placeholder="Medical licence / ID" required />
            </div>
          </div>
        </div>

        <div class="form-row">
          <div class="form-group">
            <label class="form-label" for="hospitalEmail">Official institutional email</label>
            <div class="input-wrap">
              ${I('mail')}
              <input id="hospitalEmail" name="email" type="email" placeholder="contact@hospital.org" required />
            </div>
          </div>

          <div class="form-group">
            <label class="form-label" for="contactPerson">Authorized contact person</label>
            <div class="input-wrap">
              ${I('user')}
              <input id="contactPerson" name="contactPerson" type="text" placeholder="Doctor / administrator name" required />
            </div>
          </div>
        </div>

        <div class="form-row">
          <div class="form-group">
            <label class="form-label" for="hospitalPhone">Official contact number</label>
            <div class="input-wrap">
              ${I('phone')}
              <input id="hospitalPhone" name="phone" type="tel" placeholder="+91 79 0000 0000" required />
            </div>
          </div>

          <div class="form-group">
            <label class="form-label" for="hospitalLocation">Facility address</label>
            <div class="input-wrap">
              ${I('pin')}
              <input id="hospitalLocation" name="location" type="text" placeholder="Complete hospital address" required />
            </div>
          </div>
        </div>

        <div class="form-row">
          <div class="form-group">
            <label class="form-label" for="registerPassword">Create password</label>
            ${passwordInput('registerPassword', 'Minimum 8 characters', 8)}
          </div>

          <div class="form-group">
            <label class="form-label" for="confirmPassword">Confirm password</label>
            ${passwordInput('confirmPassword', 'Enter password again', 8)}
          </div>
        </div>

        <label class="form-check">
          <input type="checkbox" name="consent" required />
          I confirm that I am authorized to request access for this healthcare facility.
        </label>

        <button class="btn btn-primary btn-block btn-lg" type="submit">
          Submit Access Request ${I('arrow')}
        </button>
      </form>
    `;
  }

  window.registerForm = function registerForm() {
    const queryType = getRoute().query.get('type');
    const selectedType = queryType === 'hospital' ? 'hospital' : 'donor';

    return `
      <div class="auth-card auth-card--wide">
        <div class="auth-heading">
          <span class="eyebrow">Join the network</span>
          <h2>${selectedType === 'hospital' ? 'Request Hospital Access' : 'Create Donor Account'}</h2>
          <p>
            ${selectedType === 'hospital'
              ? 'Submit your facility details for administrator verification.'
              : 'Register as a voluntary donor and help BloodBridge save lives.'}
          </p>
        </div>

        <div class="registration-type-switch">
          <button
            type="button"
            data-register-type="donor"
            class="${selectedType === 'donor' ? 'active' : ''}"
          >
            ${I('heart')}<span><strong>Blood Donor</strong><small>Public registration</small></span>
          </button>

          <button
            type="button"
            data-register-type="hospital"
            class="${selectedType === 'hospital' ? 'active' : ''}"
          >
            ${I('hospital')}<span><strong>Hospital</strong><small>Approval required</small></span>
          </button>
        </div>

        ${selectedType === 'hospital' ? hospitalRegistrationForm() : donorRegistrationForm()}

        <p class="auth-bottom">
          Already have an account?
          <a href="#/login?role=${selectedType}">Return to login</a>
        </p>

        <p class="auth-terms">
          Your information is encrypted in production and handled according to applicable healthcare privacy standards.
        </p>
      </div>
    `;
  };

  window.authLayout = function authLayout(kind = 'login', role = 'donor') {
    const isLogin = kind === 'login';
    const registerType = !isLogin && getRoute().query.get('type') === 'hospital'
      ? 'hospital'
      : 'donor';
    const selectedRole = roleDetails[role] ? role : 'donor';
    const details = roleDetails[selectedRole];

    const title = isLogin
      ? details.title
      : registerType === 'hospital'
        ? 'Connect your facility to a trusted network.'
        : 'Connect. Donate. Save lives.';

    const description = isLogin
      ? details.description
      : registerType === 'hospital'
        ? 'Request verified institutional access to coordinate emergency blood requirements and inventory.'
        : 'Join a secure donor network and become a vital link in emergency healthcare.';

    return `
      <div class="auth-page">
        <aside class="auth-aside">
          ${logo(true)}
          <div class="auth-message">
            <div class="icon-wrap">${I(isLogin ? details.icon : registerType === 'hospital' ? 'hospital' : 'heart', 'icon-lg')}</div>
            <h1>${title}</h1>
            <p>${description}</p>
          </div>
          <div class="auth-security">
            ${I('shield', 'icon-sm')} Secure & confidential healthcare network
          </div>
        </aside>

        <main class="auth-main">
          <a href="#/home" class="back-home">${I('x', 'icon-sm')} Close</a>
          ${isLogin ? window.loginForm(selectedRole) : window.registerForm()}
        </main>
      </div>
    `;
  };

  function showFieldError(input, message) {
    input.focus();
    input.setCustomValidity(message);
    input.reportValidity();
    setTimeout(() => input.setCustomValidity(''), 100);
  }

  function setLoginLoading(form, loading) {
    const button = form.querySelector('button[type="submit"]');
    if (!button) return;

    if (loading) {
      button.dataset.originalContent = button.innerHTML;
      button.disabled = true;
      button.innerHTML = `${I('clock', 'icon-sm')} Connecting securely...`;
      return;
    }

    button.disabled = false;
    if (button.dataset.originalContent) {
      button.innerHTML = button.dataset.originalContent;
      delete button.dataset.originalContent;
    }
  }

  async function handleLogin(form) {
    if (!form.checkValidity()) {
      form.reportValidity();
      return;
    }

    const role = form.dataset.roleValue;
    const email = normalizeEmail(form.elements.email.value);
    const password = form.elements.loginPassword.value;

    // Admin authentication now uses the real Flask backend and JWT tokens.
    if (role === 'admin') {
      if (!window.BloodBridgeAPI) {
        toast('API client missing', 'Check that api.js is loaded before auth.js.', 'error');
        return;
      }

      setLoginLoading(form, true);

      try {
        const response = await window.BloodBridgeAPI.login(email, password, 'admin');
        const backendUser = response.user;

        createSession({
          role: backendUser.role,
          email: backendUser.email,
          fullName: backendUser.name,
          status: 'active',
          backend: true,
          backendUserId: backendUser.id
        });

        toast('Backend login successful', 'JWT verified. Opening the Admin Portal...');
        setTimeout(() => navigate(dashboardByRole.admin), 350);
      } catch (error) {
        const message = error.status === 0
          ? 'Cannot reach the Flask backend. Keep python app.py running.'
          : error.message;
        toast('Admin login failed', message, 'error');
      } finally {
        setLoginLoading(form, false);
      }

      return;
    }

    const existingLocalAccount = findAccount(email);
    const useLocalDonorDemo = role === 'donor' && (
      email.endsWith('@bloodbridge.demo') ||
      (existingLocalAccount && !existingLocalAccount.backend && existingLocalAccount.password === password)
    );

    // Real Donor accounts now authenticate through Flask and load their
    // protected Donor profile using the JWT access token.
    if (role === 'donor' && !useLocalDonorDemo) {
      if (!window.BloodBridgeAPI) {
        toast('API client missing', 'Check that api.js is loaded before auth.js.', 'error');
        return;
      }

      setLoginLoading(form, true);

      try {
        const response = await window.BloodBridgeAPI.login(email, password, 'donor');
        const donorResponse = await window.BloodBridgeAPI.getMyDonorProfile();
        const mirror = saveBackendDonorMirror(response.user, donorResponse.donor);

        createSession({
          ...mirror,
          backend: true,
          backendUserId: response.user.id
        });

        toast('Donor backend login successful', 'JWT verified. Opening your Donor Portal...');
        setTimeout(() => navigate(dashboardByRole.donor), 350);
      } catch (error) {
        window.BloodBridgeAPI.clearAuthentication();
        let message = error.status === 0
          ? 'Cannot reach the Flask backend. Keep python app.py running.'
          : error.message;

        if (error.status === 404 && /profile/i.test(error.message || '')) {
          message = 'Your login account exists, but profile setup is incomplete. Open Create Donor Account and submit the same email/password with your Donor details.';
        }

        toast('Donor login failed', message, 'error');
      } finally {
        setLoginLoading(form, false);
      }

      return;
    }

    const useLocalHospitalDemo = role === 'hospital' && (
      email.endsWith('@bloodbridge.demo') ||
      (existingLocalAccount && !existingLocalAccount.backend && existingLocalAccount.password === password)
    );

    // Real Hospital accounts authenticate through Flask. Pending and rejected
    // facilities are blocked by the backend before a JWT is issued.
    if (role === 'hospital' && !useLocalHospitalDemo) {
      if (!window.BloodBridgeAPI) {
        toast('API client missing', 'Check that api.js is loaded before auth.js.', 'error');
        return;
      }

      setLoginLoading(form, true);

      try {
        const response = await window.BloodBridgeAPI.login(email, password, 'hospital');
        const hospitalResponse = await window.BloodBridgeAPI.getMyHospitalProfile();
        const mirror = saveBackendHospitalMirror(response.user, hospitalResponse.hospital);

        createSession({
          ...mirror,
          backend: true,
          backendUserId: response.user.id,
          backendHospitalId: hospitalResponse.hospital.id
        });

        toast('Hospital backend login successful', 'Verification confirmed. Opening the Hospital Portal...');
        setTimeout(() => navigate(dashboardByRole.hospital), 350);
      } catch (error) {
        window.BloodBridgeAPI.clearAuthentication();
        let message = error.status === 0
          ? 'Cannot reach the Flask backend. Keep python app.py running.'
          : error.message;

        if (error.data?.verification_status === 'pending') {
          message = 'Your Hospital access request is still waiting for Admin approval.';
        }

        if (error.data?.verification_status === 'rejected') {
          message = error.data.rejection_reason
            ? `Hospital request rejected: ${error.data.rejection_reason}`
            : 'Your Hospital access request was rejected by an Admin.';
        }

        toast('Hospital login failed', message, 'error');
      } finally {
        setLoginLoading(form, false);
      }

      return;
    }

    // Built-in demos and legacy local accounts remain available for the
    // hackathon while real accounts use the Flask backend.
    window.BloodBridgeAPI?.clearAuthentication();
    const account = existingLocalAccount;

    if (!account || account.password !== password) {
      toast('Login failed', 'Email address or password is incorrect.', 'error');
      return;
    }

    if (account.role !== role) {
      toast(
        'Incorrect account type',
        `This account belongs to the ${account.role} portal. Please select the correct role.`,
        'error'
      );
      return;
    }

    if (account.status === 'pending') {
      toast(
        'Verification pending',
        'Your hospital access request is waiting for administrator approval.',
        'error'
      );
      return;
    }

    if (account.status !== 'active') {
      toast('Account unavailable', 'Please contact BloodBridge support.', 'error');
      return;
    }

    createSession(account);
    toast('Secure login successful', `Opening the ${role} portal...`);
    setTimeout(() => navigate(dashboardByRole[role]), 450);
  }

  async function handleRegistration(form) {
    if (!form.checkValidity()) {
      form.reportValidity();
      return;
    }

    const registrationType = form.dataset.registrationType;
    const formData = new FormData(form);
    const email = normalizeEmail(formData.get('email'));
    const password = formData.get('registerPassword');
    const confirmPassword = formData.get('confirmPassword');

    if (password !== confirmPassword) {
      showFieldError(form.elements.confirmPassword, 'Passwords do not match.');
      return;
    }

    if (registrationType === 'donor') {
      const latitude = Number(formData.get('latitude'));
      const longitude = Number(formData.get('longitude'));

      if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || (!latitude && !longitude)) {
        toast(
          'Location coordinates required',
          'Click Use Current Location or Use Ahmedabad Demo Location before creating the Donor account.',
          'error'
        );
        document.querySelector('[data-capture-donor-location]')?.focus();
        return;
      }

      if (!window.BloodBridgeAPI) {
        toast('API client missing', 'Check that api.js is loaded before auth.js.', 'error');
        return;
      }

      const registrationData = {
        fullName: String(formData.get('fullName') || '').trim(),
        email,
        password,
        phone: String(formData.get('phone') || '').trim(),
        location: String(formData.get('location') || '').trim(),
        bloodType: String(formData.get('bloodType') || ''),
        latitude,
        longitude
      };

      setLoginLoading(form, true);

      try {
        let loginResponse;

        try {
          await window.BloodBridgeAPI.registerDonor({
            name: registrationData.fullName,
            email: registrationData.email,
            password: registrationData.password
          });
        } catch (registrationError) {
          // Recovery flow: Auth User may exist while its Donor profile was not
          // created because an earlier setup attempt stopped midway.
          if (registrationError.status !== 409) throw registrationError;

          loginResponse = await window.BloodBridgeAPI.login(
            registrationData.email,
            registrationData.password,
            'donor'
          );

          try {
            await window.BloodBridgeAPI.getMyDonorProfile();
            window.BloodBridgeAPI.logout();
            toast(
              'Donor account already complete',
              'This email already has a Donor profile. Please use the Login page.',
              'error'
            );
            return;
          } catch (profileCheckError) {
            if (profileCheckError.status !== 404) throw profileCheckError;
            // HTTP 404 here means the User exists but profile setup is missing.
            // Continue below and create only the missing Donor profile.
          }
        }

        if (!loginResponse) {
          loginResponse = await window.BloodBridgeAPI.login(
            registrationData.email,
            registrationData.password,
            'donor'
          );
        }

        const profileResponse = await window.BloodBridgeAPI.registerDonorProfile({
          name: registrationData.fullName,
          phone: registrationData.phone,
          bloodType: registrationData.bloodType,
          latitude: registrationData.latitude,
          longitude: registrationData.longitude,
          optedInForAlerts: true
        });

        saveBackendDonorMirror(
          loginResponse.user,
          profileResponse.donor,
          registrationData
        );

        // Registration is complete, but require an explicit login next.
        window.BloodBridgeAPI.logout();

        openModal(
          `
            <div class="modal-head">
              <h2>Backend Registration Complete</h2>
              <button class="modal-close" data-close-modal>${I('x')}</button>
            </div>
            <div class="modal-body">
              <div class="success-state">
                <div class="success-mark">${I('check')}</div>
                <h3>Welcome to BloodBridge</h3>
                <p>Your Donor account and secure backend profile are ready. Continue to login with your new credentials.</p>
              </div>
              <div class="backend-registration-summary">
                <span>${I('shield', 'icon-sm')} Saved securely in Flask + SQLite</span>
                <span>${I('pin', 'icon-sm')} Emergency matching location configured</span>
              </div>
            </div>
          `,
          `<button type="button" class="btn btn-primary" data-modal-route="/login?role=donor">Continue to Donor Login ${I('arrow', 'icon-sm')}</button>`
        );
      } catch (error) {
        window.BloodBridgeAPI.clearAuthentication();
        const message = error.status === 0
          ? 'Cannot reach the Flask backend. Keep python app.py running.'
          : error.message;
        toast('Donor registration failed', message, 'error');
      } finally {
        setLoginLoading(form, false);
      }

      return;
    }

    if (registrationType === 'hospital') {
      if (!window.BloodBridgeAPI) {
        toast('API client missing', 'Check that api.js is loaded before auth.js.', 'error');
        return;
      }

      const hospitalData = {
        facilityName: String(formData.get('fullName') || '').trim(),
        licenseNumber: String(formData.get('licenseNumber') || '').trim(),
        authorizedContact: String(formData.get('contactPerson') || '').trim(),
        phone: String(formData.get('phone') || '').trim(),
        address: String(formData.get('location') || '').trim(),
        email,
        password
      };

      setLoginLoading(form, true);

      try {
        const response = await window.BloodBridgeAPI.requestHospitalAccess(hospitalData);

        openModal(
          `
            <div class="modal-head">
              <h2>Hospital Request Saved</h2>
              <button class="modal-close" data-close-modal>${I('x')}</button>
            </div>
            <div class="modal-body">
              <div class="success-state">
                <div class="success-mark">${I('check')}</div>
                <h3>Admin verification is pending</h3>
                <p>Your Hospital and licence details are now saved in the Flask database. Login will activate after an Admin approves this request.</p>
              </div>
              <div class="backend-registration-summary">
                <span>${I('shield', 'icon-sm')} Backend request ID: HOSP-${response.hospital.id}</span>
                <span>${I('clock', 'icon-sm')} Status: Pending Verification</span>
              </div>
            </div>
          `,
          `<button type="button" class="btn btn-primary" data-modal-route="/login?role=hospital">Return to Hospital Login ${I('arrow', 'icon-sm')}</button>`
        );
      } catch (error) {
        const message = error.status === 0
          ? 'Cannot reach the Flask backend. Keep python app.py running.'
          : error.message;
        toast('Hospital request failed', message, 'error');
      } finally {
        setLoginLoading(form, false);
      }

      return;
    }

    if (findAccount(email)) {
      toast('Account already exists', 'Please use another email address or return to login.', 'error');
      return;
    }

    const accounts = getStoredAccounts();
    const account = {
      id: `${registrationType === 'donor' ? 'DNR' : 'HOSP'}-${Date.now()}`,
      role: registrationType,
      status: registrationType === 'hospital' ? 'pending' : 'active',
      fullName: String(formData.get('fullName')).trim(),
      email,
      password,
      phone: String(formData.get('phone') || '').trim(),
      location: String(formData.get('location') || '').trim(),
      bloodType: String(formData.get('bloodType') || ''),
      licenseNumber: String(formData.get('licenseNumber') || ''),
      contactPerson: String(formData.get('contactPerson') || ''),
      createdAt: new Date().toISOString()
    };

    accounts.push(account);
    saveStoredAccounts(accounts);

    if (registrationType === 'hospital') {
      openModal(
        `
          <div class="modal-head">
            <h2>Access Request Submitted</h2>
            <button class="modal-close" data-close-modal>${I('x')}</button>
          </div>
          <div class="modal-body">
            <div class="success-state">
              <div class="success-mark">${I('check')}</div>
              <h3>Verification is pending</h3>
              <p>
                Your hospital request has been saved. An administrator must verify the facility licence before login access is activated.
              </p>
            </div>
          </div>
        `,
        `<button type="button" class="btn btn-primary" data-modal-route="/login?role=hospital">Return to Hospital Login ${I('arrow', 'icon-sm')}</button>`
      );
      return;
    }

    openModal(
      `
        <div class="modal-head">
          <h2>Registration Complete</h2>
          <button class="modal-close" data-close-modal>${I('x')}</button>
        </div>
        <div class="modal-body">
          <div class="success-state">
            <div class="success-mark">${I('check')}</div>
            <h3>Welcome to BloodBridge</h3>
            <p>Your donor account is ready. Continue to login using the email and password you just created.</p>
          </div>
        </div>
      `,
      `<button type="button" class="btn btn-primary" data-modal-route="/login?role=donor">Continue to Donor Login ${I('arrow', 'icon-sm')}</button>`
    );
  }

  function setDonorCoordinates(latitude, longitude, message) {
    const latitudeInput = document.getElementById('donorLatitude');
    const longitudeInput = document.getElementById('donorLongitude');
    const status = document.getElementById('donorLocationStatus');

    if (!latitudeInput || !longitudeInput) return;

    latitudeInput.value = Number(latitude).toFixed(6);
    longitudeInput.value = Number(longitude).toFixed(6);

    if (status) {
      status.textContent = message;
      status.classList.add('location-ready');
    }
  }

  function captureCurrentLocation(button) {
    if (!navigator.geolocation) {
      toast('Location unavailable', 'This browser does not support location access.', 'error');
      return;
    }

    const originalContent = button.innerHTML;
    button.disabled = true;
    button.innerHTML = `${I('clock', 'icon-sm')} Detecting...`;

    navigator.geolocation.getCurrentPosition(
      position => {
        setDonorCoordinates(
          position.coords.latitude,
          position.coords.longitude,
          `Current location captured (accuracy about ${Math.round(position.coords.accuracy)} m).`
        );
        button.disabled = false;
        button.innerHTML = originalContent;
        toast('Location captured', 'Nearby emergency matching is now configured.');
      },
      error => {
        button.disabled = false;
        button.innerHTML = originalContent;
        toast(
          'Location permission needed',
          error.code === 1
            ? 'Allow location access, or use the Ahmedabad Demo Location button.'
            : 'Location could not be detected. Try again or use the demo location.',
          'error'
        );
      },
      {
        enableHighAccuracy: true,
        timeout: 12000,
        maximumAge: 300000
      }
    );
  }

  document.addEventListener('click', event => {
    if (event.target.closest('[data-portal-logout]')) {
      window.BloodBridgeAPI?.logout();
    }
  }, true);

  document.addEventListener('submit', event => {
    const form = event.target;

    if (form.id === 'loginForm') {
      event.preventDefault();
      event.stopImmediatePropagation();
      handleLogin(form);
      return;
    }

    if (form.id === 'registerForm') {
      event.preventDefault();
      event.stopImmediatePropagation();
      handleRegistration(form);
    }
  }, true);

  document.addEventListener('click', event => {
    const locationButton = event.target.closest('[data-capture-donor-location]');
    if (locationButton) {
      event.preventDefault();
      captureCurrentLocation(locationButton);
      return;
    }

    const demoLocationButton = event.target.closest('[data-use-ahmedabad-location]');
    if (demoLocationButton) {
      event.preventDefault();
      setDonorCoordinates(
        23.022505,
        72.571365,
        'Ahmedabad demo coordinates selected for hackathon testing.'
      );
      toast('Demo location selected', 'Ahmedabad coordinates will be used for nearby matching.');
      return;
    }

    const registrationTypeButton = event.target.closest('[data-register-type]');
    if (registrationTypeButton) {
      event.preventDefault();
      navigate(`/register?type=${registrationTypeButton.dataset.registerType}`);
      return;
    }

    const demoButton = event.target.closest('[data-use-demo]');
    if (demoButton) {
      event.preventDefault();
      const emailInput = document.getElementById('loginEmail');
      const passwordInputElement = document.getElementById('loginPassword');

      if (emailInput && passwordInputElement) {
        emailInput.value = demoButton.dataset.email;
        passwordInputElement.value = demoButton.dataset.password;
        toast('Demo credentials filled', 'Click the login button to open this portal.');
      }
    }
  });

  const style = document.createElement('style');
  style.textContent = `
    .role-switch--three {
      grid-template-columns: repeat(3, 1fr);
    }

    .role-switch button {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
    }

    .demo-credentials {
      margin-top: 18px;
      padding: 13px 14px;
      border: 1px dashed var(--slate-300);
      border-radius: 8px;
      background: var(--slate-50);
    }

    .demo-credentials__top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      margin-bottom: 9px;
      color: var(--slate-700);
      font-size: 10px;
      font-weight: 700;
    }

    .demo-credentials__top span {
      display: inline-flex;
      align-items: center;
      gap: 6px;
    }

    .demo-fill-button {
      border: 0;
      padding: 0;
      background: transparent;
      cursor: pointer;
    }

    .demo-credentials code {
      display: block;
      color: var(--slate-600);
      font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
      font-size: 10px;
      line-height: 1.65;
    }

    .backend-auth-note {
      display: flex;
      align-items: center;
      gap: 10px;
      margin-top: 18px;
      padding: 12px 13px;
      border: 1px solid #cfe0f5;
      border-radius: 8px;
      color: var(--blue);
      background: var(--blue-soft);
    }

    .backend-auth-note > .icon {
      width: 18px;
      height: 18px;
      flex: 0 0 auto;
    }

    .backend-auth-note > div {
      min-width: 0;
      flex: 1;
    }

    .backend-auth-note strong,
    .backend-auth-note span {
      display: block;
    }

    .backend-auth-note strong {
      font-size: 10px;
    }

    .backend-auth-note div span {
      margin-top: 3px;
      color: #52759b;
      font-size: 8px;
      line-height: 1.45;
    }

    .donor-location-actions {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 6px;
      margin-top: 8px;
    }

    .donor-location-actions > span {
      width: 100%;
      color: var(--slate-500);
      font-size: 8px;
      line-height: 1.45;
    }

    .donor-location-actions > span.location-ready {
      color: var(--green);
      font-weight: 650;
    }

    .backend-registration-summary {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 8px;
      margin-top: 14px;
    }

    .backend-registration-summary span {
      display: flex;
      align-items: center;
      gap: 7px;
      padding: 10px;
      border-radius: 7px;
      color: var(--green);
      background: var(--green-soft);
      font-size: 8px;
    }

    .admin-registration-note,
    .hospital-approval-banner {
      display: flex;
      align-items: flex-start;
      gap: 10px;
      border-radius: 8px;
      font-size: 10px;
      line-height: 1.55;
    }

    .admin-registration-note {
      margin-top: 18px;
      padding: 12px;
      color: var(--slate-600);
      background: var(--slate-100);
    }

    .hospital-approval-banner {
      margin-bottom: 19px;
      padding: 13px;
      color: #8a5a08;
      background: var(--amber-soft);
      border: 1px solid #f6ddb0;
    }

    .hospital-approval-banner strong,
    .hospital-approval-banner span {
      display: block;
    }

    .hospital-approval-banner span {
      margin-top: 3px;
      opacity: .86;
    }

    .registration-type-switch {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 10px;
      margin-bottom: 23px;
    }

    .registration-type-switch button {
      min-height: 66px;
      padding: 11px 13px;
      display: flex;
      align-items: center;
      gap: 11px;
      text-align: left;
      color: var(--slate-600);
      background: #fff;
      border: 1px solid var(--slate-200);
      border-radius: 8px;
      cursor: pointer;
    }

    .registration-type-switch button.active {
      color: var(--red);
      background: var(--red-soft);
      border-color: var(--red);
      box-shadow: 0 0 0 2px rgba(180, 35, 44, .06);
    }

    .registration-type-switch button > .icon {
      width: 22px;
      height: 22px;
    }

    .registration-type-switch strong,
    .registration-type-switch small {
      display: block;
    }

    .registration-type-switch strong {
      color: var(--slate-800);
      font-size: 11px;
    }

    .registration-type-switch button.active strong {
      color: var(--red);
    }

    .registration-type-switch small {
      margin-top: 4px;
      color: var(--slate-500);
      font-size: 8px;
    }

    @media (max-width: 680px) {
      .role-switch--three {
        grid-template-columns: 1fr;
      }

      .registration-type-switch,
      .backend-registration-summary {
        grid-template-columns: 1fr;
      }
    }
  `;
  document.head.appendChild(style);

  // app.js renders immediately. Re-render auth routes after this module replaces
  // the old auth functions.
  const currentPath = getRoute().path;
  if (currentPath === '/login' || currentPath === '/register') {
    routePage();
  }
})();
