const crypto = require('crypto');
const { classifyRouterActivity } = require('./activityDetector');

const HOP_BY_HOP_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailers',
  'transfer-encoding',
  'upgrade',
  'content-length',
  'content-encoding',
  'accept-encoding',
  'content-security-policy',
  'content-security-policy-report-only',
  'x-frame-options',
]);

/**
 * Extracts a session identifier from a wildcard subdomain host such as:
 *   rx-99b43118.yourdomain.com -> rx-99b43118
 *   482915.yourdomain.com      -> 482915
 */
function extractSubdomainSessionId(hostHeader, wildcardDomain) {
  if (!hostHeader) return null;
  const host = String(hostHeader).split(':')[0].toLowerCase();

  if (wildcardDomain) {
    const suffix = `.${wildcardDomain.toLowerCase()}`;
    if (host.endsWith(suffix)) {
      const sub = host.slice(0, -suffix.length);
      if (sub && !sub.includes('.') && (sub.startsWith('rx-') || /^\d{6}$/.test(sub))) {
        return sub;
      }
    }
  }

  const firstLabel = host.split('.')[0];
  if (/^rx-[a-f0-9]{6,}$/i.test(firstLabel)) {
    return firstLabel;
  }

  return null;
}

/**
 * Injects an early client-side shim in `/r/<code>/` mode so router JavaScript
 * using fetch, XHR, dynamic DOM (document.write, innerHTML, setAttribute, .src/.href),
 * frames, and SPA pushState stays within `/r/<code>/`.
 */
function __sbClientShim(PREFIX) {
  var prefixBody = PREFIX.slice(1);
  function isAlreadyPrefixed(rest) {
    return rest === prefixBody || rest.indexOf(prefixBody + '/') === 0;
  }
  function rewriteUrl(u) {
    if (typeof u !== 'string') return u;
    if (u.startsWith('/') && !u.startsWith('//') && !u.startsWith(PREFIX + '/') && u !== PREFIX) {
      return PREFIX + u;
    }
    return u;
  }
  function rewriteHtmlFragment(html) {
    if (typeof html !== 'string' || html.indexOf('/') === -1) return html;
    return html
      .replace(/(\b(?:href|src|action|background|data-src|poster)\s*=\s*["'])\/(?!\/)([^"']*)/gi, function(m, p1, rest) {
        if (isAlreadyPrefixed(rest)) return m;
        return p1 + PREFIX + '/' + rest;
      })
      .replace(/(\b(?:href|src|action|background|data-src|poster)\s*=\s*)\/(?!\/)([^\s>"']*)/gi, function(m, p1, rest) {
        if (isAlreadyPrefixed(rest)) return m;
        return p1 + PREFIX + '/' + rest;
      });
  }

  if (window.fetch) {
    var origFetch = window.fetch.bind(window);
    window.fetch = function(input, init) {
      if (typeof input === 'string') {
        return origFetch(rewriteUrl(input), init);
      }
      if (input instanceof URL) {
        return origFetch(rewriteUrl(input.pathname + input.search + input.hash), init);
      }
      if (input && typeof Request !== 'undefined' && input instanceof Request) {
        try {
          var u = new URL(input.url);
          if (u.origin === window.location.origin) {
            var rel = u.pathname + u.search + u.hash;
            var nextUrl = rewriteUrl(rel);
            if (nextUrl !== rel) {
              return origFetch(new Request(nextUrl, input), init);
            }
          }
        } catch (e) {}
      }
      return origFetch(input, init);
    };
  }

  if (window.XMLHttpRequest && XMLHttpRequest.prototype.open) {
    var origOpen = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function(method, url) {
      var args = Array.prototype.slice.call(arguments);
      args[1] = rewriteUrl(url);
      return origOpen.apply(this, args);
    };
  }

  if (navigator.sendBeacon) {
    var origBeacon = navigator.sendBeacon.bind(navigator);
    navigator.sendBeacon = function(url, data) {
      return origBeacon(rewriteUrl(url), data);
    };
  }

  if (window.open) {
    var origWinOpen = window.open.bind(window);
    window.open = function(url, target, features) {
      return origWinOpen(rewriteUrl(url), target, features);
    };
  }

  var URL_ATTRS = { src: 1, href: 1, action: 1, background: 1, 'data-src': 1, poster: 1 };
  if (Element.prototype.setAttribute) {
    var origSetAttr = Element.prototype.setAttribute;
    Element.prototype.setAttribute = function(name, value) {
      if (name && URL_ATTRS[String(name).toLowerCase()]) {
        value = rewriteUrl(String(value));
      }
      return origSetAttr.call(this, name, value);
    };
  }

  function hookProp(Proto, prop) {
    if (!Proto) return;
    var desc = Object.getOwnPropertyDescriptor(Proto, prop);
    if (!desc || !desc.set || !desc.get) return;
    Object.defineProperty(Proto, prop, {
      configurable: true,
      enumerable: desc.enumerable,
      get: function() { return desc.get.call(this); },
      set: function(v) { return desc.set.call(this, rewriteUrl(v)); }
    });
  }
  hookProp(window.HTMLScriptElement && HTMLScriptElement.prototype, 'src');
  hookProp(window.HTMLImageElement && HTMLImageElement.prototype, 'src');
  hookProp(window.HTMLIFrameElement && HTMLIFrameElement.prototype, 'src');
  hookProp(window.HTMLFrameElement && HTMLFrameElement.prototype, 'src');
  hookProp(window.HTMLSourceElement && HTMLSourceElement.prototype, 'src');
  hookProp(window.HTMLLinkElement && HTMLLinkElement.prototype, 'href');
  hookProp(window.HTMLAnchorElement && HTMLAnchorElement.prototype, 'href');
  hookProp(window.HTMLFormElement && HTMLFormElement.prototype, 'action');

  var origWrite = document.write.bind(document);
  document.write = function() {
    var args = Array.prototype.map.call(arguments, rewriteHtmlFragment);
    return origWrite.apply(document, args);
  };
  var origWriteln = document.writeln.bind(document);
  document.writeln = function() {
    var args = Array.prototype.map.call(arguments, rewriteHtmlFragment);
    return origWriteln.apply(document, args);
  };

  var innerDesc = Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML');
  if (innerDesc && innerDesc.set && innerDesc.get) {
    Object.defineProperty(Element.prototype, 'innerHTML', {
      configurable: true,
      enumerable: innerDesc.enumerable,
      get: function() { return innerDesc.get.call(this); },
      set: function(v) { return innerDesc.set.call(this, rewriteHtmlFragment(v)); }
    });
  }
  if (Element.prototype.insertAdjacentHTML) {
    var origInsert = Element.prototype.insertAdjacentHTML;
    Element.prototype.insertAdjacentHTML = function(pos, html) {
      return origInsert.call(this, pos, rewriteHtmlFragment(html));
    };
  }

  if (window.history) {
    var origPush = history.pushState.bind(history);
    history.pushState = function(state, title, url) {
      return origPush(state, title, url ? rewriteUrl(String(url)) : url);
    };
    var origReplace = history.replaceState.bind(history);
    history.replaceState = function(state, title, url) {
      return origReplace(state, title, url ? rewriteUrl(String(url)) : url);
    };
  }

  document.addEventListener('submit', function(e) {
    var form = e && e.target;
    if (form && form.getAttribute) {
      var act = form.getAttribute('action');
      if (act) {
        var nextAct = rewriteUrl(act);
        if (nextAct !== act) {
          Element.prototype.setAttribute.call(form, 'action', nextAct);
        }
      }
    }
  }, true);
}

var ALLOWED_ROUTER_REQ_HEADERS = new Set([
  'accept',
  'accept-language',
  'authorization',
  'cache-control',
  'content-type',
  'cookie',
  'if-modified-since',
  'if-none-match',
  'origin',
  'pragma',
  'range',
  'referer',
  'user-agent',
  'x-requested-with',
]);

var STRIPPED_COOKIE_NAMES = new Set([
  'sb_staff_session',
  'sb_active_code',
  'cf_clearance',
  '__cf_bm',
  '__cflb',
  '__cfduid',
]);

function filterRouterCookies(rawCookie) {
  return String(rawCookie || '')
    .split(';')
    .map((c) => c.trim())
    .filter((c) => {
      if (!c) return false;
      const eq = c.indexOf('=');
      const name = (eq >= 0 ? c.slice(0, eq) : c).trim().toLowerCase();
      return name && !STRIPPED_COOKIE_NAMES.has(name);
    })
    .join('; ');
}

function shouldUseLatin1Encoding(bodyBuffer, contentType) {
  const ct = String(contentType || '').toLowerCase();
  if (/charset\s*=\s*["']?(gb|big5|iso-8859|latin1|windows-125|shift_jis|euc-|cp\d+)/i.test(ct)) {
    return true;
  }
  const headSample = bodyBuffer.subarray(0, 2048).toString('latin1');
  if (/<meta[^>]+charset\s*=\s*["']?(gb|big5|iso-8859|latin1|windows-125|shift_jis|euc-|cp\d+)/i.test(headSample)) {
    return true;
  }
  const asUtf8 = bodyBuffer.toString('utf8');
  return Buffer.compare(Buffer.from(asUtf8, 'utf8'), bodyBuffer) !== 0;
}

function escapeRegExp(str) {
  return String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function detectRouterVendor({ targetPath = '', contentType = '', bodyBuffer = null, headers = {} } = {}) {
  const pathLower = String(targetPath || '').toLowerCase();
  const serverHdr = String((headers && headers.server) || '').toLowerCase();
  const sample = Buffer.isBuffer(bodyBuffer) ? bodyBuffer.subarray(0, 6144).toString('latin1') : '';
  const combined = `${pathLower}\n${serverHdr}\n${sample}`;

  if (/gx\s*titanium|gx\s*group|\/boaform\/|\/cgi-bin\/login\.asp/i.test(combined)) return 'GX / Realtek ONT';
  if (/syrotech/i.test(combined)) return 'Syrotech ONT';
  if (/netlink/i.test(combined)) return 'Netlink ONT';
  if (/tp-link|tplink|\/userRpm\//i.test(combined)) return 'TP-Link';
  if (/tenda|\/goform\/getstatus/i.test(combined)) return 'Tenda';
  if (/d-link|dlink/i.test(combined)) return 'D-Link';
  if (/huawei|hg8\d+|eg8\d+/i.test(combined)) return 'Huawei ONT';
  if (/nokia|g-2425|g-140/i.test(combined)) return 'Nokia ONT';
  if (/zte|f660|f670/i.test(combined)) return 'ZTE ONT';
  if (contentType && /text\/html/i.test(contentType) && /mikrotik|routeros|webfig/i.test(combined)) return 'MikroTik';
  return '';
}

function escapeStatusHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const VALID_HEADER_NAME_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

function buildPrefixShimScript(prefix) {
  return `<script data-sb-shim="1">(${__sbClientShim.toString()})(${JSON.stringify(prefix)});</script>`;
}

function rewriteBodyForPrefix(bodyBuffer, contentType, prefix, routerIp, reqHeaders = null) {
  const ct = String(contentType || '').toLowerCase();
  const isHtml = ct.includes('text/html') || ct.includes('application/xhtml');
  const isCss = ct.includes('text/css');
  const isJs = ct.includes('javascript');

  if (!isHtml && !isCss && !isJs) {
    return bodyBuffer;
  }

  const enc = shouldUseLatin1Encoding(bodyBuffer, contentType) ? 'latin1' : 'utf8';
  let text = bodyBuffer.toString(enc);
  const prefixNoSlash = prefix.slice(1);
  const alreadyPrefixed = (rest) => rest === prefixNoSlash || rest.startsWith(`${prefixNoSlash}/`);

  if (routerIp) {
    const originRe = new RegExp(`https?://${escapeRegExp(routerIp)}(:\\d+)?`, 'gi');
    text = text.replace(originRe, () => prefix);
  }

  if (isHtml) {
    // Quoted attributes: href="/...", src="/...", action="/...", background="/...", data-src="/..."
    text = text.replace(
      /(\b(?:href|src|action|background|data-src|poster)\s*=\s*["'])\/(?!\/)([^"']*)/gi,
      (m, p1, rest) => (alreadyPrefixed(rest) ? m : `${p1}${prefix}/${rest}`)
    );
    // Unquoted attributes common in embedded routers: src=/js/menu.js
    text = text.replace(
      /(\b(?:href|src|action|background|data-src|poster)\s*=\s*)\/(?!\/)([^\s>"']*)/gi,
      (m, p1, rest) => (alreadyPrefixed(rest) ? m : `${p1}${prefix}/${rest}`)
    );
    // <meta http-equiv="refresh" content="0;url=/login.html">
    text = text.replace(
      /(<meta[^>]+http-equiv\s*=\s*["']?refresh["']?[^>]+url\s*=\s*["']?)\/(?!\/)([^"'>\s]*)/gi,
      (m, p1, rest) => (alreadyPrefixed(rest) ? m : `${p1}${prefix}/${rest}`)
    );
    // Inline <style> or style="..." url(/...)
    text = text.replace(
      /url\(\s*(['"]?)\/(?!\/)([^)'"\s]*)/gi,
      (m, q, rest) => (alreadyPrefixed(rest) ? m : `url(${q}${prefix}/${rest}`)
    );

    const secFetchDest = String((reqHeaders && reqHeaders['sec-fetch-dest']) || '').toLowerCase();
    const isXhr =
      String((reqHeaders && reqHeaders['x-requested-with']) || '').toLowerCase() === 'xmlhttprequest' ||
      secFetchDest === 'empty';
    const looksLikeHtmlDoc = /<(?:!doctype\s+html|html|head|frameset|body)\b/i.test(text);

    if (!isXhr && looksLikeHtmlDoc) {
      const shim = buildPrefixShimScript(prefix);
      if (/<head[^>]*>/i.test(text)) {
        text = text.replace(/<head[^>]*>/i, (m) => `${m}\n${shim}`);
      } else if (/<html[^>]*>/i.test(text)) {
        text = text.replace(/<html[^>]*>/i, (m) => `${m}\n${shim}`);
      } else {
        text = `${shim}\n${text}`;
      }
    }
  } else if (isCss) {
    text = text.replace(
      /url\(\s*(['"]?)\/(?!\/)([^)'"\s]*)/gi,
      (m, q, rest) => (alreadyPrefixed(rest) ? m : `url(${q}${prefix}/${rest}`)
    );
  }

  return Buffer.from(text, enc);
}

function rewriteHeaderValue(value, { routerIp, publicOrigin, prefix }) {
  if (!value) return value;
  let out = String(value);
  if (routerIp && publicOrigin) {
    const originRe = new RegExp(`https?://${escapeRegExp(routerIp)}(:\\d+)?`, 'gi');
    out = out.replace(originRe, `${publicOrigin}${prefix}`);
  }
  if (prefix && out.startsWith('/') && !out.startsWith('//') && !out.startsWith(`${prefix}/`) && out !== prefix) {
    out = `${prefix}${out}`;
  }
  return out;
}

/**
 * Normalizes router Set-Cookie headers so browsers accept them over localhost/Cloudflare
 * and send them both to `/r/<code>/...` and root fallback endpoints (`/boaform/...`, `/api/...`).
 */
function rewriteSetCookie(rawCookie, { isHttps, prefix }) {
  if (!rawCookie) return rawCookie;
  const list = Array.isArray(rawCookie) ? rawCookie : [rawCookie];

  return list.map((cookieStr) => {
    let out = String(cookieStr)
      .replace(/;\s*domain\s*=[^;]*/gi, '');

    if (!isHttps) {
      out = out.replace(/;\s*secure\b/gi, '');
    }

    if (prefix) {
      if (/;\s*path\s*=/i.test(out)) {
        out = out.replace(/(;\s*path\s*=)[^;]*/i, '$1/');
      } else {
        out = `${out}; Path=/`;
      }
    }
    return out;
  });
}

function buildRouterReferer(rawReferer, routerIp, prefix) {
  if (!rawReferer) return `http://${routerIp}/`;
  try {
    const u = new URL(rawReferer);
    let pathPart = u.pathname + u.search;
    if (prefix && pathPart.startsWith(prefix)) {
      pathPart = pathPart.slice(prefix.length) || '/';
    }
    return `http://${routerIp}${pathPart}`;
  } catch {
    return `http://${routerIp}/`;
  }
}

function isSafeProxyTargetPath(targetPath) {
  const s = String(targetPath || '');
  if (!s.startsWith('/') || s.startsWith('//')) return false;
  if (/[\x00-\x1F\x7F\\]/.test(s)) return false;
  const pathPart = s.split('?')[0];
  let decodedPath = pathPart;
  try {
    decodedPath = decodeURIComponent(pathPart);
  } catch {
    decodedPath = pathPart;
  }
  if (
    pathPart.includes('..') ||
    decodedPath.includes('..') ||
    pathPart.toLowerCase().includes('%2e%2e')
  ) {
    return false;
  }
  return true;
}

/**
 * Forwards an incoming Express HTTP request down the phone's WebSocket tunnel
 * and writes the router's HTTP response back to the technician's browser.
 */
async function forwardHttpToPhone({ store, session, req, res, targetPath, prefix = '' }) {
  if (!isSafeProxyTargetPath(targetPath)) {
    return res.status(400).send(renderStatusPage('Invalid Path', 'Blocked unsafe router request path.'));
  }
  if (!session || session.status === 'ended') {
    return res.status(410).send(renderStatusPage('Session Ended', 'This remote router session has ended or expired.'));
  }

  if (!session.ws || session.ws.readyState !== 1) {
    return res
      .status(503)
      .send(
        renderStatusPage(
          'Waiting for Customer Phone',
          `Code <strong>${session.code}</strong> is not connected yet. Ask the customer to tap <em>Allow for 30 minutes</em> in the Sundaram Broadband app.`
        )
      );
  }

  const routerIp = session.phoneMeta.routerIp || '192.168.0.1';
  const publicOrigin = `${req.protocol}://${req.get('host')}`;
  const isHttps = req.protocol === 'https';

  const cleanHeaders = {};
  for (const [k, v] of Object.entries(req.headers || {})) {
    const lower = k.toLowerCase();
    if (HOP_BY_HOP_HEADERS.has(lower)) continue;
    if (!ALLOWED_ROUTER_REQ_HEADERS.has(lower)) continue;
    if (lower === 'origin') {
      cleanHeaders[k] = `http://${routerIp}`;
    } else if (lower === 'referer') {
      cleanHeaders[k] = buildRouterReferer(String(v), routerIp, prefix);
    } else if (lower === 'cookie') {
      const filtered = filterRouterCookies(Array.isArray(v) ? v.join('; ') : v);
      if (filtered) cleanHeaders[k] = filtered;
    } else {
      cleanHeaders[k] = Array.isArray(v) ? v.join(', ') : String(v);
    }
  }

  const reqBodyBuf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  const reqId = crypto.randomUUID();

  const activity = classifyRouterActivity(req.method, targetPath);
  if (activity) {
    store.addActivity(session, activity);
  }

  const responsePromise = new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      session.pendingRequests.delete(reqId);
      reject(new Error('Router request timed out after 20s'));
    }, 20000);
    session.pendingRequests.set(reqId, { resolve, reject, timer });
  });

  const payload = JSON.stringify({
    type: 'http_request',
    reqId,
    method: req.method,
    path: targetPath,
    headers: cleanHeaders,
    bodyBase64: reqBodyBuf.length ? reqBodyBuf.toString('base64') : '',
  });

  store.addBytes(session, Buffer.byteLength(payload));
  session.ws.send(payload);

  try {
    const routerRes = await responsePromise;
    const rawBodyBuf = Buffer.from(routerRes.bodyBase64 || '', 'base64');
    store.addBytes(session, rawBodyBuf.length);

    const rawStatus = Number(routerRes.status);
    const status = Number.isInteger(rawStatus) && rawStatus >= 100 && rawStatus <= 599 ? rawStatus : 502;
    res.status(status);

    let contentType = '';
    const collectedCookies = [];
    let headerCount = 0;

    if (routerRes.headers && typeof routerRes.headers === 'object') {
      for (const [k, v] of Object.entries(routerRes.headers)) {
        if (headerCount >= 50) break;
        const lower = String(k || '').toLowerCase();
        if (!VALID_HEADER_NAME_RE.test(lower) || HOP_BY_HOP_HEADERS.has(lower)) continue;
        headerCount++;
        if (lower === 'content-type') contentType = String(v);

        if (lower === 'location') {
          res.setHeader('Location', rewriteHeaderValue(String(v).replace(/[\r\n\0]/g, ''), { routerIp, publicOrigin, prefix }));
        } else if (lower === 'refresh') {
          res.setHeader(
            'Refresh',
            String(v).replace(/[\r\n\0]/g, '').replace(/(url\s*=\s*['"]?)\/(?!\/)/gi, `$1${prefix}/`)
          );
        } else if (lower === 'set-cookie') {
          const normalized = rewriteSetCookie(v, { isHttps, prefix });
          collectedCookies.push(...normalized);
        } else {
          const safeVal = Array.isArray(v)
            ? v.map((item) => String(item).replace(/[\r\n\0]/g, ''))
            : String(v).replace(/[\r\n\0]/g, '');
          res.setHeader(lower, safeVal);
        }
      }
    }

    if (prefix) {
      collectedCookies.push(`sb_active_code=${session.code}; Path=/; HttpOnly; SameSite=Lax`);
    }
    if (collectedCookies.length > 0) {
      res.setHeader('Set-Cookie', collectedCookies);
    }

    if (session.phoneMeta && !session.phoneMeta.routerBrand) {
      const detectedBrand = detectRouterVendor({
        targetPath,
        contentType,
        bodyBuffer: rawBodyBuf,
        headers: routerRes.headers,
      });
      if (detectedBrand) {
        store.updatePhoneMeta(session.code, { routerBrand: detectedBrand });
      }
    }

    const finalBody = prefix
      ? rewriteBodyForPrefix(rawBodyBuf, contentType, prefix, routerIp, req.headers)
      : rawBodyBuf;

    res.send(finalBody);
  } catch (err) {
    res
      .status(504)
      .send(
        renderStatusPage(
          'Router Unreachable',
          `Could not reach router at <code>${escapeStatusHtml(routerIp)}</code>: ${escapeStatusHtml(err.message)}`
        )
      );
  }
}

function renderStatusPage(title, bodyHtml) {
  const safeTitle = escapeStatusHtml(title);
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>${safeTitle} — Sundaram Broadband</title>
  <style>
    body { font-family: system-ui, sans-serif; background: #f8fafc; color: #0f172a; display: grid; place-items: center; min-height: 100vh; margin: 0; }
    .box { max-width: 440px; background: #fff; padding: 28px; border-radius: 14px; box-shadow: 0 10px 25px rgba(15,23,42,.08); text-align: center; }
    h1 { font-size: 20px; margin: 0 0 10px; }
    p { color: #475569; font-size: 14px; line-height: 1.5; }
    a { display: inline-block; margin-top: 14px; color: #0284c7; text-decoration: none; font-weight: 600; }
  </style>
</head>
<body>
  <div class="box">
    <h1>${safeTitle}</h1>
    <p>${bodyHtml}</p>
    <a href="/panel/remote">← Back to Sundaram Broadband Panel</a>
  </div>
</body>
</html>`;
}

module.exports = {
  detectRouterVendor,
  extractSubdomainSessionId,
  forwardHttpToPhone,
  rewriteBodyForPrefix,
  rewriteSetCookie,
};
