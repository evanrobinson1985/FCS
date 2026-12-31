// portal.html: recent narrative activity and the rest of the Narratives tab.
// Moved out of the page so the security policy can refuse scripts
// written inside pages (script-src without 'unsafe-inline').
// Loaded without ?v= on purpose: browsers check it for changes on each
// visit, so an edit never needs a version bump.
// Load and display recent narrative activity
async function loadNarrativeLog() {
  try {
    console.log("Loading narrative activity log...");
    const response = await fetch('/get-all-narratives-log');
    
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: ${response.statusText}`);
    }
    
    const allNarratives = await response.json();
    console.log(`Loaded ${allNarratives.length} narratives for activity log`);
    
    // Store for full log modal
    window.allNarrativesLog = allNarratives;
    
    // Display recent 10
    displayRecentNarratives(allNarratives.slice(0, 10));
    
  } catch (error) {
    console.error('Error loading narrative log:', error);
    document.getElementById('narrative-log').innerHTML = 
      '<div style="color: #dc3545; font-style: italic;">Error loading recent narratives</div>';
  }
}

// Display recent narratives in the log
function displayRecentNarratives(narratives) {
  const logContainer = document.getElementById('narrative-log');
  
  if (narratives.length === 0) {
    logContainer.innerHTML = '<div style="color: #666; font-style: italic;">No narratives submitted yet</div>';
    return;
  }
  
  let html = '';
  narratives.forEach(narrative => {
    const date = new Date(narrative.lastModified || narrative.timestamp);
    const formattedDate = date.toLocaleDateString() + ' ' + date.toLocaleTimeString([], {hour: '2-digit', minute:'2-digit'});
    
    // REPLACE THESE LINES:
    const actionText = narrative.isDeleted ? 'deleted' : (narrative.isEdited ? 'edited' : 'created');
    const actionIcon = narrative.isDeleted ? '🗑️' : (narrative.isEdited ? '✏️' : '✨');
    const borderColor = narrative.isDeleted ? '#dc3545' : (narrative.isEdited ? '#ff9800' : '#4caf50');
    const clickHandler = narrative.isDeleted ? '' : `data-click="goToNarrative(${escapeStatsHtml(JSON.stringify(String(narrative.caveId)))})"`;
    const cursorStyle = narrative.isDeleted ? 'default' : 'pointer';
    
    html += `
      <div class="narrative-log-item" ${clickHandler}
           style="padding: 8px; margin-bottom: 5px; background: white; border-radius: 4px; cursor: ${cursorStyle}; border-left: 3px solid ${borderColor}; transition: background-color 0.2s;">
        <div style="display: flex; justify-content: space-between; align-items: center;">
          <div style="font-weight: bold; color: #2a4d69;">
            ${actionIcon} ${escapeStatsHtml(narrative.caveId)} – ${escapeStatsHtml(narrative.caveName)}
          </div>
          <div style="font-size: 12px; color: #666;">
            ${formattedDate}
          </div>
        </div>
        <div style="font-size: 12px; color: #666; margin-top: 2px;">
          ${actionText} by ${escapeStatsHtml(narrative.user)}
        </div>
      </div>
    `;
  });
  
  logContainer.innerHTML = html;
}

// Go to specific narrative
function goToNarrative(caveId) {
  console.log(`Going to narrative for cave: ${caveId}`);
  
  // Set the dropdown to the cave
  const select = document.getElementById('narrative-cave-select');
  select.value = caveId;
  
  // Load the narrative editor
  loadNarrativeEditor();
  
  // Scroll to the narrative section
  document.getElementById('narrative-editor-section').scrollIntoView({ behavior: 'smooth' });
}

// Open full narrative log modal
function openFullNarrativeLog() {
  const modal = document.getElementById('full-narrative-log-modal');
  modal.style.display = 'block';
  
  // Load full log
  displayFullNarrativeLog();
}

// Close full narrative log modal
function closeFullNarrativeLog() {
  document.getElementById('full-narrative-log-modal').style.display = 'none';
}

// Display full narrative log
function displayFullNarrativeLog() {
  const container = document.getElementById('full-narrative-log-content');
  const sortOldestFirst = document.getElementById('sort-oldest-first').checked;
  
  if (!window.allNarrativesLog || window.allNarrativesLog.length === 0) {
    container.innerHTML = '<div style="color: #666; font-style: italic; text-align: center; padding: 20px;">No narratives found</div>';
    return;
  }
  
  // Sort narratives
  let sortedNarratives = [...window.allNarrativesLog];
  if (sortOldestFirst) {
    sortedNarratives.reverse();
  }
  
  let html = '';
  sortedNarratives.forEach((narrative, index) => {
    const date = new Date(narrative.lastModified || narrative.timestamp);
    const formattedDate = date.toLocaleDateString() + ' at ' + date.toLocaleTimeString();
    
    // REPLACE THESE LINES:
    const actionText = narrative.isDeleted ? 'deleted' : (narrative.isEdited ? 'edited' : 'created');
    const actionIcon = narrative.isDeleted ? '🗑️' : (narrative.isEdited ? '✏️' : '✨');
    const borderColor = narrative.isDeleted ? '#dc3545' : (narrative.isEdited ? '#ff9800' : '#4caf50');
    const clickHandler = narrative.isDeleted ? '' : `data-click="goToNarrativeAndClose(${escapeStatsHtml(JSON.stringify(String(narrative.caveId)))})"`;
    const cursorStyle = narrative.isDeleted ? 'default' : 'pointer';
    
    html += `
      <div class="narrative-log-item-full" ${clickHandler}
           style="padding: 12px; margin-bottom: 8px; background: white; border-radius: 4px; cursor: ${cursorStyle}; border-left: 4px solid ${borderColor}; transition: all 0.2s; box-shadow: 0 1px 3px rgba(0,0,0,0.1);">
        <div style="display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 5px;">
          <div style="font-weight: bold; color: #2a4d69; font-size: 14px;">
            ${actionIcon} ${escapeStatsHtml(narrative.caveId)} – ${escapeStatsHtml(narrative.caveName)}
          </div>
          <div style="font-size: 11px; color: #666; text-align: right;">
            #${sortOldestFirst ? index + 1 : sortedNarratives.length - index}
          </div>
        </div>
        <div style="font-size: 12px; color: #666;">
          <strong>${actionText}</strong> by <strong>${escapeStatsHtml(narrative.user)}</strong> on ${escapeStatsHtml(formattedDate)}
        </div>
      </div>
    `;
  });
  
  container.innerHTML = html;
}

// Go to narrative and close modal
function goToNarrativeAndClose(caveId) {
  closeFullNarrativeLog();
  goToNarrative(caveId);
}

// Add event listener for sort toggle
document.addEventListener('DOMContentLoaded', function() {
  // Add sort toggle listener
  const sortToggle = document.getElementById('sort-oldest-first');
  if (sortToggle) {
    sortToggle.addEventListener('change', displayFullNarrativeLog);
  }
  
  // Close modal when clicking outside
  const modal = document.getElementById('full-narrative-log-modal');
  if (modal) {
    modal.addEventListener('click', function(e) {
      if (e.target === modal) {
        closeFullNarrativeLog();
      }
    });
  }
});

// Function to add link previews
function addLinkPreviews(container) {
  const links = container.querySelectorAll('a[href]');
  
  links.forEach(link => {
    const url = link.href;
    
    // Skip if already has a preview
    if (link.previousElementSibling && link.previousElementSibling.classList.contains('link-preview')) {
      return;
    }
    
    // Create preview element
    const preview = createLinkPreview(url);
    if (preview) {
      // Insert preview before the link
      link.parentNode.insertBefore(preview, link);
    }
  });
}

// Looks up a YouTube video's real title via YouTube's public oEmbed
// endpoint - no API key required, works for any public video. Cached per
// page load since the same video link sometimes appears in more than one
// narrative. Returns null (not a thrown error) on any failure - a private/
// deleted video, a network error, etc. - so callers can just fall back to
// the generic "YouTube Video" label already shown.
const youTubeTitleCache = new Map();
async function fetchYouTubeTitle(url) {
  if (youTubeTitleCache.has(url)) return youTubeTitleCache.get(url);
  try {
    const response = await fetch(`https://www.youtube.com/oembed?url=${encodeURIComponent(url)}&format=json`);
    if (!response.ok) {
      youTubeTitleCache.set(url, null);
      return null;
    }
    const data = await response.json();
    youTubeTitleCache.set(url, data.title || null);
    return data.title || null;
  } catch (error) {
    console.log('Could not fetch YouTube title for', url, error);
    youTubeTitleCache.set(url, null);
    return null;
  }
}

// Function to create a link preview based on URL
function createLinkPreview(url) {
  try {
    const urlObj = new URL(url);
    const domain = urlObj.hostname.replace('www.', '');
    
    // Create preview card
    const preview = document.createElement('div');
    preview.className = 'link-preview';
    preview.style.cssText = `
      background: #f8f9fa;
      border: 1px solid #dee2e6;
      border-radius: 8px;
      padding: 12px;
      margin: 10px 0 5px 0;
      display: flex;
      align-items: center;
      gap: 12px;
      font-size: 14px;
      box-shadow: 0 2px 4px rgba(0,0,0,0.1);
    `;
    
    // Get favicon
    const favicon = document.createElement('img');
    favicon.src = `https://www.google.com/s2/favicons?domain=${domain}&sz=32`;
    favicon.style.cssText = 'width: 24px; height: 24px; border-radius: 4px;';
    favicon.onerror = function() {
      this.style.display = 'none';
    };
    
    // Create content area
    const content = document.createElement('div');
    content.style.flex = '1';
    
    // Create title
    const title = document.createElement('div');
    title.style.cssText = 'font-weight: bold; color: #2a4d69; margin-bottom: 2px;';
    title.textContent = getUrlTitle(url, domain);

    // For YouTube links, swap the generic "YouTube Video" label for the
    // real video title once it loads - fire-and-forget so the preview
    // renders immediately rather than waiting on the network.
    if (domain.includes('youtube.com') || domain.includes('youtu.be')) {
      fetchYouTubeTitle(url).then(realTitle => {
        if (realTitle) title.textContent = `🎥 ${realTitle}`;
      });
    }

    // Create URL display
    const urlDisplay = document.createElement('div');
    urlDisplay.style.cssText = 'color: #666; font-size: 12px;';
    urlDisplay.textContent = domain + urlObj.pathname;
    
    content.appendChild(title);
    content.appendChild(urlDisplay);
    
    preview.appendChild(favicon);
    preview.appendChild(content);
    
    // Make preview clickable
    preview.style.cursor = 'pointer';
    preview.onclick = () => window.open(url, '_blank');
    
    return preview;
    
  } catch (error) {
    console.log('Could not create preview for URL:', url);
    return null;
  }
}

// Function to generate a title from URL
function getUrlTitle(url, domain) {
  try {
    const urlObj = new URL(url);
    
    // Special cases for common sites
    if (domain.includes('youtube.com') || domain.includes('youtu.be')) {
      return '🎥 YouTube Video';
    } else if (domain.includes('facebook.com')) {
      return '📘 Facebook Post';
    } else if (domain.includes('instagram.com')) {
      return '📷 Instagram Post';
    } else if (domain.includes('twitter.com') || domain.includes('x.com')) {
      return '🐦 Twitter/X Post';
    } else if (domain.includes('reddit.com')) {
      return '🤖 Reddit Post';
    } else if (domain.includes('wikipedia.org')) {
      return '📚 Wikipedia Article';
    } else if (domain.includes('github.com')) {
      return '💻 GitHub Repository';
    } else if (urlObj.pathname.includes('.pdf')) {
      return '📄 PDF Document';
    } else if (urlObj.pathname.match(/\.(jpg|jpeg|png|gif|webp)$/i)) {
      return '🖼️ Image';
    } else {
      // Generate title from path
      const pathParts = urlObj.pathname.split('/').filter(p => p);
      if (pathParts.length > 0) {
        const lastPart = pathParts[pathParts.length - 1];
        const cleanTitle = lastPart
          .replace(/[-_]/g, ' ')
          .replace(/\.(html|htm|php)$/i, '')
          .split(' ')
          .map(word => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
          .join(' ');
        return cleanTitle || domain;
      }
      return domain;
    }
  } catch {
    return domain || 'External Link';
  }
}

// Show/hide different auth forms
function showLogin() {
  document.getElementById('login-form').style.display = 'block';
  document.getElementById('create-account-form').style.display = 'none';
  document.getElementById('forgot-password-form').style.display = 'none';
  document.getElementById('set-new-password-form').style.display = 'none';
  document.getElementById('two-factor-form').style.display = 'none';
  // Going back to login abandons any login currently waiting on a code.
  window.pendingTwoFactorToken = null;
}

function showCreateAccount() {
  document.getElementById('login-form').style.display = 'none';
  document.getElementById('create-account-form').style.display = 'block';
  document.getElementById('forgot-password-form').style.display = 'none';
  document.getElementById('set-new-password-form').style.display = 'none';
  document.getElementById('two-factor-form').style.display = 'none';
}

// GET /api/states is public (no login token needed - see server.js).
// Fetched once and cached for the rest of the page's life (same reference
// data either way) - every place that needs the state/county reference
// data (the database/edit-cave/bulk-import tabs' state pickers) should
// call this same cached loader rather than fetching it again.
window.statesConfigCache = null;
async function loadStatesConfig() {
  if (window.statesConfigCache) return window.statesConfigCache;
  const response = await fetch('/api/states');
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  window.statesConfigCache = (await response.json()).slice().sort((a, b) => a.name.localeCompare(b.name));
  return window.statesConfigCache;
}

function showForgotPassword() {
  document.getElementById('login-form').style.display = 'none';
  document.getElementById('create-account-form').style.display = 'none';
  document.getElementById('forgot-password-form').style.display = 'block';
  document.getElementById('set-new-password-form').style.display = 'none';
  document.getElementById('two-factor-form').style.display = 'none';
}

function showResetPassword() {
  document.getElementById('login-form').style.display = 'none';
  document.getElementById('create-account-form').style.display = 'none';
  document.getElementById('forgot-password-form').style.display = 'none';
  document.getElementById('set-new-password-form').style.display = 'block';
  document.getElementById('two-factor-form').style.display = 'none';
}

function showTwoFactorForm() {
  document.getElementById('login-form').style.display = 'none';
  document.getElementById('create-account-form').style.display = 'none';
  document.getElementById('forgot-password-form').style.display = 'none';
  document.getElementById('set-new-password-form').style.display = 'none';
  document.getElementById('two-factor-form').style.display = 'block';
  document.getElementById('two-factor-code').value = '';
  document.getElementById('two-factor-code').focus();
}

// If this page was opened from a password reset email
// (.../?resetToken=xxx), show the "Set New Password" form instead of the
// login form, and hold onto the token for handleResetPassword() below.
// The token is stripped out of the visible URL right away so it doesn't
// linger in browser history/bookmarks.
let pendingPasswordResetToken = null;
(function () {
  const params = new URLSearchParams(window.location.search);
  const token = params.get('resetToken');
  if (token) {
    pendingPasswordResetToken = token;
    params.delete('resetToken');
    const cleanUrl = window.location.pathname + (params.toString() ? `?${params.toString()}` : '') + window.location.hash;
    window.history.replaceState({}, document.title, cleanUrl);
  }
})();

document.addEventListener('DOMContentLoaded', () => {
  if (pendingPasswordResetToken) {
    showResetPassword();
  }
});

// If this page was opened from the "confirm your email address" link sent
// at sign-up (.../portal?verifyEmail=xxx), confirm it and say what happens
// next. The code is taken out of the visible URL first, same as above.
(function () {
  const params = new URLSearchParams(window.location.search);
  const token = params.get('verifyEmail');
  if (!token) return;
  params.delete('verifyEmail');
  const cleanUrl = window.location.pathname + (params.toString() ? `?${params.toString()}` : '') + window.location.hash;
  window.history.replaceState({}, document.title, cleanUrl);

  document.addEventListener('DOMContentLoaded', async () => {
    try {
      const response = await fetch('/api/verify-email', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token })
      });
      const result = await response.json();
      alert(response.ok && result.success ? result.message : (result.error || 'Could not confirm your email address.'));
    } catch (error) {
      console.error('Email confirmation error:', error);
      alert('Could not confirm your email address. Please try the link again.');
    }
  });
})();

// Offered when a login is refused because the sign-up's email address
// hasn't been confirmed yet - sends the link again.
async function offerResendVerification(username, password) {
  if (!confirm("Your email address hasn't been confirmed yet. Please open the link we emailed you when you signed up.\n\nCan't find it? Press OK and we'll send it again.")) return;
  try {
    const response = await fetch('/api/resend-verification', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password })
    });
    const result = await response.json();
    alert(response.ok && result.success ? result.message : (result.error || 'Could not send the email.'));
  } catch (error) {
    console.error('Resend confirmation error:', error);
    alert('Could not send the email. Please try again later.');
  }
}

// Handle setting a new password from a reset link
async function handleResetPassword() {
  if (!pendingPasswordResetToken) {
    alert('This reset link is missing its token. Please use the link from your email again, or request a new one.');
    showForgotPassword();
    return;
  }

  const newPassword = document.getElementById('reset-new-password').value;
  const confirmPassword = document.getElementById('reset-confirm-password').value;

  if (!newPassword || !confirmPassword) {
    alert('Please fill in both password fields.');
    return;
  }
  if (newPassword !== confirmPassword) {
    alert('Passwords do not match.');
    return;
  }
  if (newPassword.length < 10) {
    // Must match MIN_PASSWORD_LENGTH in server.js.
    alert('Password must be at least 10 characters long.');
    return;
  }

  try {
    const response = await fetch('/api/reset-password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: pendingPasswordResetToken, newPassword })
    });
    const result = await response.json();

    if (response.ok && result.success) {
      alert('Password updated. You can now log in with your new password.');
      pendingPasswordResetToken = null;
      document.getElementById('reset-new-password').value = '';
      document.getElementById('reset-confirm-password').value = '';
      showLogin();
    } else {
      throw new Error(result.error || 'Password reset failed');
    }
  } catch (error) {
    console.error('Password reset error:', error);
    alert('Password reset failed: ' + error.message);
  }
}

// Handle account creation
// Checks the sign-up email as soon as the box loses focus (POST
// /api/check-email: format, a domain that can receive email, no
// disposable inboxes, common typos like gmial.com). The server repeats the
// same check when the form is submitted.
(function setUpSignupEmailCheck() {
  const input = document.getElementById('new-email');
  const out = document.getElementById('new-email-check');
  if (!input || !out) return;
  let lastChecked = '';
  async function run() {
    const value = input.value.trim();
    if (!value || value === lastChecked) return;
    lastChecked = value;
    out.className = 'email-check';
    out.textContent = 'Checking…';
    try {
      const r = await fetch('/api/check-email', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: value }) });
      const data = await r.json();
      if (input.value.trim() !== value) return; // changed while checking
      out.textContent = '';
      if (data.ok) {
        out.className = 'email-check ok';
        out.textContent = '✓ Looks good';
        input.classList.remove('field-missing');
      } else {
        out.className = 'email-check bad';
        out.textContent = data.reason || 'Please check this email address.';
        input.classList.add('field-missing');
        if (data.suggestion) {
          const use = document.createElement('button');
          use.type = 'button';
          use.className = 'email-fix';
          use.textContent = 'Use ' + data.suggestion;
          use.addEventListener('click', () => { input.value = data.suggestion; lastChecked = ''; run(); });
          out.appendChild(document.createTextNode(' '));
          out.appendChild(use);
        }
      }
    } catch (_) {
      out.className = 'email-check';
      out.textContent = '';
      lastChecked = '';
    }
  }
  input.addEventListener('blur', run);
  input.addEventListener('input', () => { if (out.classList.contains('ok') || out.classList.contains('bad')) { out.className = 'email-check'; out.textContent = ''; } });
})();

async function handleCreateAccount() {
  const firstName = document.getElementById('new-first-name').value.trim();
  const lastName = document.getElementById('new-last-name').value.trim();
  const nssNumber = document.getElementById('new-nss-number').value.trim();
  const username = document.getElementById('new-username').value.trim();
  const email = document.getElementById('new-email').value.trim();
  const password = document.getElementById('new-password').value;
  const confirmPassword = document.getElementById('confirm-password').value;

  // Every field is required: outline any that are empty, focus the first,
  // and say which ones are missing
  const required = [
    ['new-first-name', 'First name'], ['new-last-name', 'Last name'], ['new-nss-number', 'NSS member number'], ['new-username', 'Username'],
    ['new-email', 'Email'], ['new-password', 'Password'], ['confirm-password', 'Confirm Password'],
  ];
  const missing = [];
  required.forEach(([id, label]) => {
    const el = document.getElementById(id);
    const empty = el.tagName === 'SELECT' ? el.selectedOptions.length === 0 : !el.value.trim();
    el.classList.toggle('field-missing', empty);
    if (empty) {
      missing.push(label);
      const clear = () => { el.classList.remove('field-missing'); el.removeEventListener('input', clear); el.removeEventListener('change', clear); };
      el.addEventListener('input', clear);
      el.addEventListener('change', clear);
    }
  });
  if (missing.length) {
    document.getElementById(required.find(([, label]) => label === missing[0])[0]).focus();
    alert('Please fill in every field. Missing: ' + missing.join(', ') + '.');
    return;
  }

  // Must match cleanNssNumber() in server.js
  if (!/^(?:nss)?\s*#?\s*\d{1,7}\s*(?:[a-z]{1,3})?$/i.test(nssNumber)) {
    document.getElementById('new-nss-number').focus();
    alert('Please enter your NSS member number (the number on your NSS membership card, digits only).');
    return;
  }

  if (password !== confirmPassword) {
    alert('Passwords do not match.');
    return;
  }

  if (password.length < 10) {
    // Must match MIN_PASSWORD_LENGTH in server.js - otherwise a password
    // that passes this check still gets rejected by the server with a
    // confusing error after the user thinks they're done.
    alert('Password must be at least 10 characters long.');
    return;
  }

  try {
    const response = await fetch('/api/create-account', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        firstName: firstName,
        lastName: lastName,
        nssNumber: nssNumber,
        username: username,
        email: email,
        password: password
      })
    });

    // A reply that isn't JSON comes from the web server in front of the app
    // (an error page), not from the sign-up itself
    const result = await response.json().catch(() => ({ error: `The site had a problem (error ${response.status}). Please try again in a few minutes.` }));

    if (response.ok && result.success) {
      alert(result.message || 'Check your email: your account is created when you open the confirmation link we just sent.');
      showLogin();
      // Clear form fields
      document.getElementById('new-first-name').value = '';
      document.getElementById('new-last-name').value = '';
      document.getElementById('new-nss-number').value = '';
      document.getElementById('new-username').value = '';
      document.getElementById('new-email').value = '';
      document.getElementById('new-password').value = '';
      document.getElementById('confirm-password').value = '';
    } else {
      throw new Error(result.error || 'Account creation failed');
    }
  } catch (error) {
    console.error('Account creation error:', error);
    alert('Sign-up failed: ' + error.message);
  }
}

// Handle forgot password
async function handleForgotPassword() {
  const email = document.getElementById('reset-email').value.trim();

  if (!email) {
    alert('Please enter your email address.');
    return;
  }

  try {
    const response = await fetch('/api/forgot-password', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        email: email
      })
    });

    const result = await response.json();

    if (response.ok && result.success) {
      alert('Password reset instructions have been sent to your email.');
      showLogin();
      document.getElementById('reset-email').value = '';
    } else {
      throw new Error(result.error || 'Password reset failed');
    }
  } catch (error) {
    console.error('Password reset error:', error);
    alert('Password reset failed: ' + error.message);
  }
}

// Creates a normal (member) account directly, active immediately. See
// POST /api/create-user in server.js - webmaster-only, unlike the public
// self-registration flow which always starts pending.
async function createUserAccount() {
  const username = document.getElementById('new-user-username').value.trim();
  const email = document.getElementById('new-user-email').value.trim();
  const firstName = document.getElementById('new-user-firstname').value.trim();
  const lastName = document.getElementById('new-user-lastname').value.trim();
  const nssNumber = document.getElementById('new-user-nss').value.trim();
  const password = document.getElementById('new-user-password').value;
  const statusEl = document.getElementById('create-user-status');

  if (!username || !email || !password || !firstName || !lastName) {
    statusEl.textContent = 'Username, email, first name, last name and password are required.';
    statusEl.style.color = 'red';
    return;
  }

  try {
    const response = await fetch('/api/create-user', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + sessionStorage.getItem('sessionToken')
      },
      body: JSON.stringify({ username, email, password, firstName, lastName, nssNumber })
    });

    const result = await response.json();
    if (response.ok && result.success) {
      statusEl.textContent = result.message;
      statusEl.style.color = 'green';
      document.getElementById('new-user-username').value = '';
      document.getElementById('new-user-email').value = '';
      document.getElementById('new-user-firstname').value = '';
      document.getElementById('new-user-lastname').value = '';
      document.getElementById('new-user-nss').value = '';
      document.getElementById('new-user-password').value = '';
      loadAccountManagement(); // Refresh the list
    } else {
      throw new Error(result.error || 'Failed to create account');
    }
  } catch (error) {
    statusEl.textContent = 'Error: ' + error.message;
    statusEl.style.color = 'red';
  }
}

// Load account management data
// Cached so searchUserAccounts()/clearUserAccountSearch() can re-filter and
// redisplay without a server round-trip on every keystroke/click - account
// lists are small enough for this site that filtering client-side, the
// same way Cave Database search already does against caveDataStore, is
// simpler than adding a dedicated search endpoint.
let lastLoadedUsers = [];

async function loadAccountManagement() {
  try {
    const response = await fetch('/api/users', {
      headers: {
        'Authorization': 'Bearer ' + sessionStorage.getItem('sessionToken')
      }
    });

    const users = await response.json();
    lastLoadedUsers = users;
    displayUsers(users);
    loadSecurityLogs();
    // The NSS verification list follows every change to the accounts
    // (new account, NSS number added, account removed...)
    if (window.NssVerify) NssVerify.show();
  } catch (error) {
    console.error('Error loading account management:', error);
  }
}

function searchUserAccounts() {
  const term = document.getElementById('user-account-search').value.trim().toLowerCase();
  if (!term) {
    displayUsers(lastLoadedUsers);
    return;
  }
  const filtered = lastLoadedUsers.filter(u =>
    (u.username && u.username.toLowerCase().includes(term)) ||
    (u.email && u.email.toLowerCase().includes(term)) ||
    (u.fullName && u.fullName.toLowerCase().includes(term)) ||
    (u.firstName && u.firstName.toLowerCase().includes(term)) ||
    (u.lastName && u.lastName.toLowerCase().includes(term)) ||
    (u.nssNumber && term.replace(/^#/, '') && u.nssNumber.includes(term.replace(/^#/, ''))) ||
    (u.memberNumber && ('#' + u.memberNumber) === (term.startsWith('#') ? term : '#' + term))
  );
  displayUsers(filtered);
}

function clearUserAccountSearch() {
  document.getElementById('user-account-search').value = '';
  displayUsers(lastLoadedUsers);
}

// Display users in the table
function displayUsers(users) {
  // New sign-ups awaiting approval get their own list above the members
  const pending = users.filter(u => u.status === 'pending');
  displayPendingApprovals(pending);

  const tableBody = document.getElementById('user-list-table');
  tableBody.innerHTML = '';

  users.filter(u => u.status !== 'pending').forEach(user => {
    const row = document.createElement('tr');
    
    const restrictedBadge = user.restricted
      ? `<div style="margin-top: 3px; color: #b3261e; font-size: 0.85em;" title="${escapeStatsHtml(user.restrictedReason || '')}">⛔ Restricted ${user.restrictedUntil ? 'until ' + escapeStatsHtml(new Date(user.restrictedUntil).toLocaleString()) : 'until lifted'}</div>` +
        (user.restrictedReason ? `<div style="color: #6b4b4b; font-size: 0.8em; max-width: 260px;">${escapeStatsHtml(user.restrictedReason)}</div>` : '')
      : '';
    const statusBadge = restrictedBadge + (user.isActive ?
      '<span style="color: green;">Active</span>' :
      user.status === 'pending' ?
      '<span style="color: #b45309;">Awaiting approval</span>' :
      '<span style="color: red;">Inactive</span>') +
      (user.emailUnconfirmed ? '<div style="color: #b45309; font-size: 0.85em;">Email not confirmed</div>' : '');
    
    const lastLogin = user.lastLogin ? 
      new Date(user.lastLogin).toLocaleDateString() + ' ' + new Date(user.lastLogin).toLocaleTimeString() : 'Never';
    
    // Newest first: the 5 most recent addresses, the rest behind "Show all".
    // The server keeps the list ordered oldest -> most recently used.
    const allIPs = Array.isArray(user.loginIPs) ? user.loginIPs.slice().reverse() : [];
    const ipLines = (list) => list.map(ip => `<div style="white-space: nowrap;">${escapeStatsHtml(ip)}</div>`).join('');
    const ips = !allIPs.length ? 'None'
      : ipLines(allIPs.slice(0, 5)) + (allIPs.length > 5
        ? `<details style="margin-top: 2px;"><summary style="cursor: pointer; color: var(--secondary-color); font-size: 0.85em;">Show all (${allIPs.length})</summary>${ipLines(allIPs.slice(5))}</details>`
        : '');
    
    const twoFactorBadge = user.twoFactorEnabled ?
      '<span style="color: green;">🔒 On</span>' :
      '<span style="color: #999;">Off</span>';

    // username/email come straight from POST /api/create-account, which is
    // unauthenticated and doesn't restrict their charset - so both must be
    // escaped everywhere they're interpolated here, exactly like any other
    // untrusted field elsewhere in this file (escapeStatsHtml()). The
    // onclick handlers below need one extra step beyond that: they embed
    // the username inside an inline-JS *string literal* (single-quoted),
    // not just HTML text/attribute content, so a bare escapeStatsHtml()
    // call (which never touches `'`) wouldn't stop a username containing a
    // quote from breaking out of that string and injecting script. Wrapping
    // in JSON.stringify() first produces a correctly quoted-and-escaped JS
    // string literal (using `"`), and escapeStatsHtml() on top of that
    // makes the whole thing safe as HTML attribute content - the browser's
    // own HTML-entity decoding of that attribute before handing it to the
    // JS parser is what makes this compose correctly.
    const safeUsername = escapeStatsHtml(user.username);
    const safeEmail = escapeStatsHtml(user.email);
    const jsUsername = escapeStatsHtml(JSON.stringify(user.username));

    row.innerHTML = `
      <td style="white-space: nowrap;">${user.memberNumber ? '<strong>#' + escapeStatsHtml(String(user.memberNumber)) + '</strong>' : '<span style="color: #999;" title="Given once the account has a name or NSS number">-</span>'}
        <button type="button" data-click="changeMemberNumber(${jsUsername}, ${user.memberNumber ? Number(user.memberNumber) : 'null'})" style="display: block; margin-top: 4px; font-size: 0.8em;" title="Rarely needed: accounts with the same NSS number always share a number">Change</button></td>
      <td>${safeUsername}</td>
      <td>${window.Membership ? Membership.nameCellHtml(user) : escapeStatsHtml(user.fullName || '')}</td>
      <td>${safeEmail}</td>
      <td><span class="role-badge role-${user.role}">${user.role}</span>${user.role === 'webmaster' ? '' : `
        <label style="display: flex; align-items: center; gap: 4px; margin-top: 4px; font-size: 0.8em; white-space: nowrap;" title="Can manage dues and set member accounts active or inactive">
          <input type="checkbox" data-treasurer-toggle data-username="${safeUsername}" ${user.isTreasurer ? 'checked' : ''}> Treasurer
        </label>`}</td>
      <td>${statusBadge}</td>
      <td>${window.Membership ? Membership.duesCellHtml(user) : ''}</td>
      <td>${twoFactorBadge}</td>
      <td>${lastLogin}</td>
      <td style="font-size: 0.9em;">${ips}</td>
      <td>
        ${user.role === 'webmaster' ? '<em>Protected - no actions available</em>' : `
        <select data-change="changeUserRole(${jsUsername}, this.value)">
          <option value="member" ${user.role === 'member' ? 'selected' : ''}>Member</option>
          <option value="admin" ${user.role === 'admin' ? 'selected' : ''}>Admin</option>
          <option value="webmaster" ${user.role === 'webmaster' ? 'selected' : ''}>Webmaster</option>
        </select>
        <button data-click="toggleUserStatus(${jsUsername}, ${user.isActive})"
                class="btn-${user.isActive ? 'warning' : 'success'}" style="margin-left: 5px;">
          ${user.isActive ? 'Disable' : 'Enable'}
        </button>
        <button data-click="deleteUser(${jsUsername})" class="btn-danger" style="margin-left: 5px;">Delete</button>
        ${user.restricted ? `<button data-click="liftRestriction(${jsUsername})" class="btn-success" style="margin-top: 5px; display: block;">Lift restriction</button>` : ''}
        `}
        ${user.email ? `<button data-click="sendPasswordResetLink(${jsUsername}, ${escapeStatsHtml(JSON.stringify(user.email))})" style="margin-top: 5px; display: block;" title="Emails them a one-time link to set a new password">Send reset link</button>` : ''}
      </td>
    `;
    
    tableBody.appendChild(row);
  });
}

// Member numbers belong to the person (matched by NSS number, or by first and
// last name) and never change on their own. This is only for two different
// members who share a name and have no NSS number on file, or a misspelled name.
// Accounts with the same NSS number always share the lower of their numbers.
async function changeMemberNumber(username, current) {
  const answer = prompt(
    `Member number for ${username}${current ? ' (now #' + current + ')' : ''}.\n\n` +
    `Type a number another account of the same person already has, or "new" to give this account the next unused number.`, '');
  if (answer === null) return;
  const v = answer.trim().replace(/^#/, '');
  if (!v) return;
  try {
    const response = await fetch(`/api/users/${encodeURIComponent(username)}/member-number`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ number: v.toLowerCase() === 'new' ? 'new' : Number(v) })
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || !result.success) throw new Error(result.error || 'Could not change the member number');
    alert(`${username} is now member #${result.memberNumber}.`);
    loadAccountManagement();
  } catch (error) {
    alert('Error: ' + error.message);
  }
}

// Change user role
async function changeUserRole(username, newRole) {
  if (!confirm(`Change ${username}'s role to ${newRole}?`)) {
    location.reload(); // Reset the dropdown
    return;
  }

  try {
    const response = await fetch('/api/change-user-role', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + sessionStorage.getItem('sessionToken')
      },
      body: JSON.stringify({
        username: username,
        newRole: newRole
      })
    });

    const result = await response.json();
    if (result.success) {
      alert(`${username}'s role changed to ${newRole}`);
      loadAccountManagement(); // Refresh the list
    } else {
      throw new Error(result.error);
    }
  } catch (error) {
    alert('Error changing user role: ' + error.message);
    location.reload();
  }
}

// The "Awaiting Approval" list on Account Management
function displayPendingApprovals(pending) {
  const body = document.getElementById('pending-approvals-table');
  const list = document.getElementById('pending-approvals-list');
  const empty = document.getElementById('pending-approvals-empty');
  const count = document.getElementById('pending-approvals-count');
  if (!body) return;
  // The badge counts every waiting sign-up, even while a search narrows the list
  const allPending = (lastLoadedUsers || []).filter(u => u.status === 'pending').length;
  count.textContent = String(allPending);
  body.innerHTML = '';
  list.hidden = pending.length === 0;
  empty.hidden = pending.length > 0;
  empty.textContent = allPending && !pending.length ? 'No waiting sign-ups match the search.' : 'No accounts are waiting for approval.';

  pending
    .slice()
    .sort((a, b) => new Date(a.created || 0) - new Date(b.created || 0)) // oldest first
    .forEach(user => {
      const jsUsername = escapeStatsHtml(JSON.stringify(user.username));
      const signedUp = user.created
        ? new Date(user.created).toLocaleDateString() + ' ' + new Date(user.created).toLocaleTimeString()
        : 'Unknown';
      const ip = user.signupIP || (Array.isArray(user.loginIPs) && user.loginIPs[0]) || 'Not recorded';
      const row = document.createElement('tr');
      row.innerHTML = `
        <td>${escapeStatsHtml(user.username)}</td>
        <td>${escapeStatsHtml(user.fullName || [user.firstName, user.lastName].filter(Boolean).join(' '))}</td>
        <td>${user.nssNumber ? escapeStatsHtml(user.nssNumber) : '<span style="color: #999;">Not given</span>'}${user.returningMemberNumber
          ? `<div style="color: #1f6f3f; font-size: 0.85em;">Returning: gets member #${escapeStatsHtml(String(user.returningMemberNumber))}</div>`
          : '<div style="color: #777; font-size: 0.85em;">New member number</div>'}</td>
        <td>${escapeStatsHtml(user.email)}${user.emailUnconfirmed ? '<div style="color: #b45309; font-size: 0.85em;">Email not confirmed</div>' : ''}</td>
        <td>${escapeStatsHtml(signedUp)}</td>
        <td style="font-size: 0.9em;">${escapeStatsHtml(ip)}</td>
        <td style="white-space: nowrap;">
          <button type="button" class="btn-success" data-click="approveSignup(${jsUsername})">Approve</button>
          <button type="button" class="btn-danger" style="margin-left: 5px;" data-click="rejectSignup(${jsUsername})">Reject</button>
        </td>
      `;
      body.appendChild(row);
    });
}

async function approveSignup(username) {
  if (!confirm(`Approve ${username}? They'll be able to log in as a member.`)) return;
  try {
    const response = await fetch('/api/toggle-user-status', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, isActive: true })
    });
    const result = await response.json();
    if (!response.ok || !result.success) throw new Error(result.error || 'Could not approve the account');
    loadAccountManagement();
  } catch (error) {
    alert('Could not approve ' + username + ': ' + error.message);
  }
}

async function rejectSignup(username) {
  if (!confirm(`Reject ${username}'s sign-up? Their account is deleted and they would need to sign up again.`)) return;
  await deleteUser(username, { skipConfirm: true, quiet: true });
}

// Emails the account a one-time link to set a new password. Their password
// stays the same unless they use the link before it expires.
async function sendPasswordResetLink(username, email) {
  if (!confirm(`Email ${username} a link to set a new password?\n\nIt goes to ${email}. Their current password keeps working unless they use the link, which expires in 24 hours.`)) return;
  try {
    const response = await fetch(`/api/users/${encodeURIComponent(username)}/send-password-reset`, { method: 'POST' });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || !result.success) throw new Error(result.error || 'Could not send the email');
    alert(`Sent. ${username} has ${result.hours} hours to use the link in the email to ${result.email}.`);
  } catch (error) {
    alert('Could not send the reset link: ' + error.message);
  }
}

async function liftRestriction(username) {
  if (!confirm(`Lift the restriction on ${username}? They'll be able to log in again straight away.`)) return;
  try {
    const response = await fetch(`/api/users/${encodeURIComponent(username)}/lift-restriction`, { method: 'POST' });
    const result = await response.json();
    if (!response.ok || !result.success) throw new Error(result.error || 'Could not lift the restriction');
    loadAccountManagement();
  } catch (error) {
    alert('Could not lift the restriction: ' + error.message);
  }
}

// Toggle user status
async function toggleUserStatus(username, currentStatus) {
  const newStatus = !currentStatus;
  const action = newStatus ? 'enable' : 'disable';
  
  if (!confirm(`${action} user ${username}?`)) {
    return;
  }

  try {
    const response = await fetch('/api/toggle-user-status', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + sessionStorage.getItem('sessionToken')
      },
      body: JSON.stringify({
        username: username,
        isActive: newStatus
      })
    });

    const result = await response.json();
    if (result.success) {
      alert(`User ${username} ${action}d successfully`);
      loadAccountManagement();
    } else {
      throw new Error(result.error);
    }
  } catch (error) {
    alert('Error updating user status: ' + error.message);
  }
}

// Delete user
async function deleteUser(username, { skipConfirm = false, quiet = false } = {}) {
  if (!skipConfirm && !confirm(`Permanently delete user ${username}? This action cannot be undone.`)) {
    return;
  }

  try {
    const response = await fetch('/api/delete-user', {
      method: 'DELETE',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + sessionStorage.getItem('sessionToken')
      },
      body: JSON.stringify({
        username: username
      })
    });

    const result = await response.json();
    if (result.success) {
      if (!quiet) alert(`User ${username} deleted successfully`);
      loadAccountManagement();
    } else {
      throw new Error(result.error);
    }
  } catch (error) {
    alert('Error deleting user: ' + error.message);
  }
}

// Load security logs
async function loadSecurityLogs() {
  try {
    const response = await fetch('/api/security-logs', {
      headers: {
        'Authorization': 'Bearer ' + sessionStorage.getItem('sessionToken')
      }
    });

    const logs = await response.json();
    const logsContainer = document.getElementById('security-logs');
    if (!logsContainer) return;

    if (logs.length === 0) {
      logsContainer.innerHTML = '<p>No security logs found.</p>';
      return;
    }

    let html = '';
    logs.slice(0, 50).forEach(log => { // Show last 50 logs
      const date = new Date(log.timestamp).toLocaleString();
      // action/details are server-generated fixed strings, but username and
      // ipAddress trace back to user-supplied account fields (see
      // GET /api/security-logs in server.js) - escape everything here for
      // the same reason displayUsers() does above.
      const safeAction = escapeStatsHtml(log.action);
      const safeLogUsername = escapeStatsHtml(log.username || 'Unknown');
      const safeIpAddress = escapeStatsHtml(log.ipAddress);
      const safeDetails = escapeStatsHtml(log.details);
      html += `
        <div style="margin-bottom: 10px; padding: 8px; border-left: 3px solid #4b86b4; background: #f9f9f9;">
          <strong>${safeAction}</strong> - ${safeLogUsername}
          <br><small>IP: ${safeIpAddress} | ${date}</small>
          ${log.details ? `<br><small>${safeDetails}</small>` : ''}
        </div>
      `;
    });

    // Preserve scroll position across a background refresh - without this,
    // a webmaster reading older entries would get yanked back to the top
    // every time the poll below refreshes the list underneath them.
    const scrollTop = logsContainer.scrollTop;
    logsContainer.innerHTML = html;
    logsContainer.scrollTop = scrollTop;
  } catch (error) {
    console.error('Error loading security logs:', error);
  }
}

// Saves a file the server sends (logged-in requests can't be plain links)
async function downloadFromServer(url, fallbackName) {
  const response = await fetch(url);
  if (!response.ok) {
    let msg = `HTTP ${response.status}`;
    try { msg = (await response.json()).error || msg; } catch (_) {}
    throw new Error(msg);
  }
  const blob = await response.blob();
  const m = /filename="([^"]+)"/.exec(response.headers.get('Content-Disposition') || '');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = m ? m[1] : fallbackName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

async function exportSecurityAlerts(format) {
  const status = document.getElementById('security-alerts-status');
  try {
    if (status) status.textContent = 'Exporting…';
    await downloadFromServer(`/api/security-alerts/export?format=${format === 'json' ? 'json' : 'csv'}`, `fcks-security-alerts.${format}`);
    if (status) status.textContent = 'Exported.';
  } catch (error) {
    if (status) status.textContent = 'Export failed: ' + error.message;
  }
}

// The whole Security Logs list (the page shows the newest 50) as a CSV.
// Cells a spreadsheet would run as a formula are made plain text.
async function exportSecurityLogs() {
  const status = document.getElementById('security-logs-export-status');
  try {
    if (status) status.textContent = 'Exporting…';
    const response = await fetch('/api/security-logs');
    const logs = await response.json();
    if (!response.ok) throw new Error(logs.error || `HTTP ${response.status}`);
    const cell = (v) => {
      let t = v == null ? '' : String(v);
      if (/^[=+\-@\t\r]/.test(t)) t = "'" + t;
      return /[",\n\r]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
    };
    const rows = [['Time (UTC)', 'Event', 'Username', 'IP address', 'Details']]
      .concat(logs.map((l) => [l.timestamp, l.action, l.username, l.ipAddress, l.details]));
    const csv = '\uFEFF' + rows.map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n';
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    a.download = `fcks-security-logs-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    if (status) status.textContent = `Exported ${logs.length} entr${logs.length === 1 ? 'y' : 'ies'}.`;
  } catch (error) {
    if (status) status.textContent = 'Export failed: ' + error.message;
  }
}

// Live-updates the security log while the Account Management tab is open,
// so a webmaster watching for suspicious activity (e.g. repeated failed
// logins) doesn't have to manually switch tabs and back to refresh it.
// Polls only loadSecurityLogs() itself - not the whole account list, which
// would blow away an in-progress search or edit every tick. Paused while
// the browser tab isn't visible, and stopped entirely on logout or when
// navigating to any other tab (see the tab-click and logout handlers).
let securityLogsPollInterval = null;
const SECURITY_LOGS_POLL_MS = 10000;

function startSecurityLogsPolling() {
  stopSecurityLogsPolling();
  securityLogsPollInterval = setInterval(() => {
    if (document.visibilityState === 'visible') loadSecurityLogs();
  }, SECURITY_LOGS_POLL_MS);
}

function stopSecurityLogsPolling() {
  if (securityLogsPollInterval) {
    clearInterval(securityLogsPollInterval);
    securityLogsPollInterval = null;
  }
}

// Helper functions
