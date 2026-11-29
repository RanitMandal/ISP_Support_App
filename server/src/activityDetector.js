/**
 * Classifies proxied HTTP requests into human-readable activity messages
 * shown to the customer on their Android app ("WHAT THEY'RE DOING").
 */

const ACTIVITY_RULES = [
  {
    match: (method, path) =>
      method === 'POST' && /(login|auth|signin|dologin|userlogin|checklogin)/i.test(path),
    message: 'Logged in to the router',
  },
  {
    match: (_method, path) =>
      /(login|signin|auth\.html|login\.html|login\.cgi)/i.test(path),
    message: "Opened your router's login page",
  },
  {
    match: (method, path) =>
      method === 'POST' && /(wifi|wlan|wireless|ssid|wlcfg|security)/i.test(path),
    message: 'Updated Wi-Fi settings',
  },
  {
    match: (_method, path) =>
      /(wifi|wlan|wireless|ssid|radio|channel)/i.test(path),
    message: 'Looked at Wi-Fi settings',
  },
  {
    match: (method, path) =>
      method === 'POST' && /(wan|pppoe|internet|network|isp)/i.test(path),
    message: 'Updated Internet (WAN/PPPoE) settings',
  },
  {
    match: (_method, path) =>
      /(wan|pppoe|internet|broadband)/i.test(path),
    message: 'Checked Internet (WAN/PPPoE) settings',
  },
  {
    match: (_method, path) =>
      /(dhcp|clients|devices|connected|lan|arp|status|overview|deviceinfo)/i.test(path),
    message: 'Checked connected devices & router status',
  },
  {
    match: (method, path) =>
      method === 'POST' && /(reboot|restart)/i.test(path),
    message: 'Triggered router reboot',
  },
  {
    match: (_method, path) =>
      /(password|passwd|admin|system|manage|sys)/i.test(path),
    message: 'Viewed router system settings',
  },
];

const ASSET_EXT_RE = /\.(css|js|png|jpe?g|gif|svg|ico|woff2?|ttf|eot|map)(\?.*)?$/i;

/**
 * Returns a readable activity string for meaningful router navigations/actions,
 * or null for static assets so the customer log stays clean.
 */
function classifyRouterActivity(method, rawPath) {
  const path = String(rawPath || '/').split('?')[0];
  if (ASSET_EXT_RE.test(path)) {
    return null;
  }

  const upperMethod = String(method || 'GET').toUpperCase();

  for (const rule of ACTIVITY_RULES) {
    if (rule.match(upperMethod, path)) {
      return rule.message;
    }
  }

  if (upperMethod === 'GET' && (path === '/' || path === '/index.html' || path === '/index.htm')) {
    return "Opened your router's admin page";
  }

  return null;
}

module.exports = { classifyRouterActivity };
