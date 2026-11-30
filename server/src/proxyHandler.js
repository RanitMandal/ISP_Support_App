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
  'x-content-type-options',
  'x-frame-options',
]);

const ROUTER_DEFAULT_HOSTS_RE =
  /https?:\/\/(?:mwlogin\.net|tplinkwifi\.net|tplinklogin\.net|tplinkmodem\.net|tplinkextender\.net|tplinkrepeater\.net|tendawifi\.com|dlinkrouter\.local|router\.asus\.com|miwifi\.com)(?::\d+)?/gi;

const MIME_BY_EXT = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.asp': 'text/html; charset=utf-8',
  '.shtml': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
};

function isRequestHttps(req) {
  if (!req) return false;
  if (req.protocol === 'https') return true;
  const xfProto = String((req.headers && req.headers['x-forwarded-proto']) || '').toLowerCase();
  if (xfProto.split(',')[0].trim() === 'https') return true;
  const cfVisitor = String((req.headers && req.headers['cf-visitor']) || '');
  if (/"scheme"\s*:\s*"https"/i.test(cfVisitor)) return true;
  return false;
}

function stripDuplicateProxyPrefix(rawPath, prefix) {
  let out = String(rawPath || '/');
  if (!prefix) return out;
  while (out === prefix || out.startsWith(`${prefix}/`)) {
    out = out.slice(prefix.length) || '/';
  }
  return out || '/';
}

function inferContentType(targetPath, rawContentType, bodyBuffer = null) {
  const ct = String(rawContentType || '').trim();
  const cleanPath = String(targetPath || '').split('?')[0].toLowerCase();
  const dot = cleanPath.lastIndexOf('.');
  const ext = dot >= 0 ? cleanPath.slice(dot) : '';
  const inferred = MIME_BY_EXT[ext] || '';
  if (!ct || /^application\/octet-stream\b/i.test(ct)) {
    if (inferred) return inferred;
    if (Buffer.isBuffer(bodyBuffer) && bodyBuffer.length > 0) {
      const sample = bodyBuffer.subarray(0, 512).toString('latin1').trimStart();
      if (/^<(?:!doctype\b|html\b|head\b|frameset\b|script\b|meta\b|body\b|title\b)/i.test(sample)) {
        return 'text/html; charset=utf-8';
      }
    }
    return ct;
  }
  if ((ext === '.js' || ext === '.mjs' || ext === '.css') && /^text\/plain\b/i.test(ct)) {
    return inferred;
  }
  return ct;
}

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
  var DEFAULT_HOST_URL_RE =
    /^https?:\/\/(?:mwlogin\.net|tplinkwifi\.net|tplinklogin\.net|tplinkmodem\.net|tplinkextender\.net|tplinkrepeater\.net|tendawifi\.com|dlinkrouter\.local|router\.asus\.com|miwifi\.com|192\.168\.\d{1,3}\.\d{1,3}|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})(?::\d+)?(\/.*)?$/i;
  var DEFAULT_HOST_INLINE_RE =
    /https?:\/\/(?:mwlogin\.net|tplinkwifi\.net|tplinklogin\.net|tplinkmodem\.net|tplinkextender\.net|tplinkrepeater\.net|tendawifi\.com|dlinkrouter\.local|router\.asus\.com|miwifi\.com|192\.168\.\d{1,3}\.\d{1,3}|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})(?::\d+)?/gi;

  function isAlreadyPrefixed(rest) {
    return rest === prefixBody || rest.indexOf(prefixBody + '/') === 0;
  }
  function addPrefix(relPath) {
    if (!relPath || relPath.charAt(0) !== '/' || relPath.indexOf('//') === 0) return relPath;
    while (relPath.indexOf(PREFIX + PREFIX + '/') === 0 || relPath === PREFIX + PREFIX) {
      relPath = relPath.slice(PREFIX.length);
    }
    if (relPath === PREFIX || relPath.indexOf(PREFIX + '/') === 0) return relPath;
    return PREFIX + relPath;
  }
  function rewriteUrl(u) {
    if (typeof u !== 'string') return u;
    var s = u.trim();
    if (!s || /^(?:data:|blob:|javascript:|mailto:|tel:|about:|#)/i.test(s)) return u;
    if (s.charAt(0) === '/' && s.charAt(1) !== '/') {
      return addPrefix(s);
    }
    try {
      var curPath = window.location.pathname || '';
      if ((curPath === PREFIX || curPath === PREFIX + '/') && (s.indexOf('../') === 0 || s.indexOf('./') === 0)) {
        return addPrefix('/' + s.replace(/^(?:\.\.\/|\.\/)+/, ''));
      }
      var curOrigin = window.location.origin;
      var curHost = window.location.host;
      if (s.indexOf(curOrigin + '/') === 0 || s === curOrigin) {
        return curOrigin + addPrefix(s.slice(curOrigin.length) || '/');
      }
      if (s.indexOf('//' + curHost + '/') === 0) {
        return '//' + curHost + addPrefix(s.slice(2 + curHost.length) || '/');
      }
    } catch (e) {}
    var m = s.match(DEFAULT_HOST_URL_RE);
    if (m) {
      return addPrefix(m[1] || '/');
    }
    return u;
  }
  function rewriteHtmlFragment(html) {
    if (typeof html !== 'string' || (html.indexOf('/') === -1 && html.indexOf('http') === -1)) return html;
    return html
      .replace(DEFAULT_HOST_INLINE_RE, PREFIX)
      .replace(/(\b(?:href|src|action|background|data-src|data-url|data-href|poster)\s*=\s*\\?["'])\/(?!\/)([^"'\\]*)/gi, function(m, p1, rest) {
        if (isAlreadyPrefixed(rest)) return m;
        return p1 + PREFIX + '/' + rest;
      })
      .replace(/(<[^>]*\b(?:href|src|action|background|data-src|data-url|data-href|poster)\s*=\s*)\/(?!\/)([^\s>"']*)/gi, function(m, p1, rest) {
        if (isAlreadyPrefixed(rest)) return m;
        return p1 + PREFIX + '/' + rest;
      })
      .replace(/url\(\s*(['"]?)\/(?!\/)([^)'"\s]*)/gi, function(m, q, rest) {
        if (isAlreadyPrefixed(rest)) return m;
        return 'url(' + q + PREFIX + '/' + rest;
      });
  }

  if (window.fetch) {
    var origFetch = window.fetch.bind(window);
    window.fetch = function(input, init) {
      if (typeof input === 'string') {
        return origFetch(rewriteUrl(input), init);
      }
      if (input instanceof URL) {
        return origFetch(rewriteUrl(input.href), init);
      }
      if (input && typeof Request !== 'undefined' && input instanceof Request) {
        try {
          var nextUrl = rewriteUrl(input.url);
          if (nextUrl !== input.url) {
            return origFetch(new Request(nextUrl, input), init);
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
      if (url instanceof URL) args[1] = rewriteUrl(url.href);
      else args[1] = rewriteUrl(url);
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

  var URL_ATTRS = { src: 1, href: 1, action: 1, background: 1, 'data-src': 1, 'data-url': 1, 'data-href': 1, poster: 1 };
  if (Element.prototype.setAttribute) {
    var origSetAttr = Element.prototype.setAttribute;
    Element.prototype.setAttribute = function(name, value) {
      if (name && URL_ATTRS[String(name).toLowerCase()] && value !== null && value !== undefined) {
        value = rewriteUrl(String(value));
      }
      return origSetAttr.call(this, name, value);
    };
  }

  function hookProp(Proto, prop) {
    if (!Proto) return;
    try {
      var desc = Object.getOwnPropertyDescriptor(Proto, prop);
      if (!desc || !desc.set || !desc.get || !desc.configurable) return;
      Object.defineProperty(Proto, prop, {
        configurable: true,
        enumerable: desc.enumerable,
        get: function() { return desc.get.call(this); },
        set: function(v) { return desc.set.call(this, rewriteUrl(v)); }
      });
    } catch (e) {}
  }
  hookProp(window.HTMLScriptElement && HTMLScriptElement.prototype, 'src');
  hookProp(window.HTMLImageElement && HTMLImageElement.prototype, 'src');
  hookProp(window.HTMLIFrameElement && HTMLIFrameElement.prototype, 'src');
  hookProp(window.HTMLFrameElement && HTMLFrameElement.prototype, 'src');
  hookProp(window.HTMLSourceElement && HTMLSourceElement.prototype, 'src');
  hookProp(window.HTMLEmbedElement && HTMLEmbedElement.prototype, 'src');
  hookProp(window.HTMLLinkElement && HTMLLinkElement.prototype, 'href');
  hookProp(window.HTMLAnchorElement && HTMLAnchorElement.prototype, 'href');
  hookProp(window.HTMLAreaElement && HTMLAreaElement.prototype, 'href');
  hookProp(window.HTMLFormElement && HTMLFormElement.prototype, 'action');

  try {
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
  } catch (e) {}

  ['innerHTML', 'outerHTML'].forEach(function(propName) {
    try {
      var htmlDesc = Object.getOwnPropertyDescriptor(Element.prototype, propName);
      if (htmlDesc && htmlDesc.set && htmlDesc.get && htmlDesc.configurable) {
        Object.defineProperty(Element.prototype, propName, {
          configurable: true,
          enumerable: htmlDesc.enumerable,
          get: function() { return htmlDesc.get.call(this); },
          set: function(v) { return htmlDesc.set.call(this, rewriteHtmlFragment(v)); }
        });
      }
    } catch (e) {}
  });
  if (Element.prototype.insertAdjacentHTML) {
    var origInsert = Element.prototype.insertAdjacentHTML;
    Element.prototype.insertAdjacentHTML = function(pos, html) {
      return origInsert.call(this, pos, rewriteHtmlFragment(html));
    };
  }

  if (window.history) {
    try {
      var origPush = history.pushState.bind(history);
      history.pushState = function(state, title, url) {
        return origPush(state, title, url ? rewriteUrl(String(url)) : url);
      };
      var origReplace = history.replaceState.bind(history);
      history.replaceState = function(state, title, url) {
        return origReplace(state, title, url ? rewriteUrl(String(url)) : url);
      };
    } catch (e) {}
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

var CANONICAL_ROUTER_REQ_HEADERS = {
  accept: 'Accept',
  'accept-language': 'Accept-Language',
  authorization: 'Authorization',
  'cache-control': 'Cache-Control',
  'content-type': 'Content-Type',
  cookie: 'Cookie',
  origin: 'Origin',
  pragma: 'Pragma',
  range: 'Range',
  referer: 'Referer',
  'user-agent': 'User-Agent',
  'x-requested-with': 'X-Requested-With',
};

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
  if (/mercusys|mwlogin|ac12g|mw3\d{2}r|mr\d{2}g/i.test(combined)) return 'Mercusys';
  if (/syrotech/i.test(combined)) return 'Syrotech ONT';
  if (/netlink/i.test(combined)) return 'Netlink ONT';
  if (/tp-link|tplink|tplinkwifi|\/userRpm\//i.test(combined)) return 'TP-Link';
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

function rewriteJsSegment(jsText, prefix, alreadyPrefixed, originRe) {
  let out = jsText.replace(ROUTER_DEFAULT_HOSTS_RE, () => prefix);
  if (originRe) {
    out = out.replace(originRe, () => prefix);
  }
  out = out
    .replace(
      /(\b(?:(?:window|self|top|parent|document)\.)?location(?:\.href)?\s*=\s*["'])\/(?!\/)([^"']*)/gi,
      (m, p1, rest) => (alreadyPrefixed(rest) ? m : `${p1}${prefix}/${rest}`)
    )
    .replace(
      /(\blocation\.(?:replace|assign)\(\s*["'])\/(?!\/)([^"']*)/gi,
      (m, p1, rest) => (alreadyPrefixed(rest) ? m : `${p1}${prefix}/${rest}`)
    )
    .replace(
      /(["'])\/(?=(?:web-static|webpages|common|userRpm|cgi-bin|cgi(?=[?\/"'])|boaform|dynaform|localization|help|luci-static|data|themes|locale|images|img|css|js|style|scripts|lib|assets|login|index|main|pc|mobile|api|goform|action|sys|frame|public|dist|web|router|portal|static|local|oem|res|module|lang|su|slp|uci|frame\.htm|login\.htm|index\.htm|\?))([^"']*)/gi,
      (m, q, rest) => (alreadyPrefixed(rest) ? m : `${q}${prefix}/${rest}`)
    )
    .replace(
      /(\b(?:url|baseUrl|basePath|rootPath|rootUrl|cgiUrl|actionUrl)\s*[:=]\s*["'])\/(["'])/gi,
      `$1${prefix}/$2`
    );
  const dupPrefix = `${prefix}${prefix}/`;
  while (out.includes(dupPrefix)) {
    out = out.split(dupPrefix).join(`${prefix}/`);
  }
  return out;
}

function rewriteHtmlSegment(htmlText, prefix, alreadyPrefixed, originRe, isRootPage = false) {
  let out = htmlText.replace(ROUTER_DEFAULT_HOSTS_RE, () => prefix);
  if (originRe) {
    out = out.replace(originRe, () => prefix);
  }
  // Remove meta CSP/X-Frame-Options/referrer & Subresource Integrity that could block injected shim, fallback referer, or rewritten URLs
  out = out
    .replace(/<meta[^>]+http-equiv\s*=\s*["']?(?:Content-Security-Policy|X-Frame-Options)[^>]*>/gi, '')
    .replace(/<meta[^>]+name\s*=\s*["']?referrer[^>]*>/gi, '')
    .replace(/\s+integrity\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');

  if (isRootPage) {
    out = out
      .replace(
        /(\b(?:href|src|action|background|data-src|data-url|data-href|data-main|poster)\s*=\s*["'])(?:\.\.\/)+([^"']*)/gi,
        (m, p1, rest) => (alreadyPrefixed(rest) ? m : `${p1}${prefix}/${rest}`)
      )
      .replace(
        /(<[^>]*\b(?:href|src|action|background|data-src|data-url|data-href|data-main|poster)\s*=\s*)(?:\.\.\/)+([^\s>"']*)/gi,
        (m, p1, rest) => (alreadyPrefixed(rest) ? m : `${p1}${prefix}/${rest}`)
      )
      .replace(
        /url\(\s*(['"]?)(?:\.\.\/)+([^)'"\s]*)/gi,
        (m, q, rest) => (alreadyPrefixed(rest) ? m : `url(${q}${prefix}/${rest}`)
      );
  }

  // Quoted HTML attributes (including inside escaped strings if present)
  out = out.replace(
    /(\b(?:href|src|action|background|data-src|data-url|data-href|data-main|poster)\s*=\s*["'])\/(?!\/)([^"']*)/gi,
    (m, p1, rest) => (alreadyPrefixed(rest) ? m : `${p1}${prefix}/${rest}`)
  );
  // Unquoted HTML attributes ONLY inside HTML tags (<tag ... attr=/path>) so JS regexes are untouched
  out = out.replace(
    /(<[^>]*\b(?:href|src|action|background|data-src|data-url|data-href|data-main|poster)\s*=\s*)\/(?!\/)([^\s>"']*)/gi,
    (m, p1, rest) => (alreadyPrefixed(rest) ? m : `${p1}${prefix}/${rest}`)
  );
  // <meta refresh> regardless of attribute ordering (http-equiv before or after content)
  out = out.replace(/<meta\b[^>]*http-equiv\s*=\s*["']?refresh["']?[^>]*>/gi, (metaTag) =>
    metaTag.replace(/(url\s*=\s*["']?)\/(?!\/)([^"'>\s;]*)/gi, (m, p1, rest) =>
      alreadyPrefixed(rest) ? m : `${p1}${prefix}/${rest}`
    )
  );
  // Inline CSS url(/...) and @import "/..."
  out = out
    .replace(/url\(\s*(['"]?)\/(?!\/)([^)'"\s]*)/gi, (m, q, rest) =>
      alreadyPrefixed(rest) ? m : `url(${q}${prefix}/${rest}`
    )
    .replace(/(@import\s+["'])\/(?!\/)([^"']*)/gi, (m, p1, rest) =>
      alreadyPrefixed(rest) ? m : `${p1}${prefix}/${rest}`
    );
  const dupPrefix = `${prefix}${prefix}/`;
  while (out.includes(dupPrefix)) {
    out = out.split(dupPrefix).join(`${prefix}/`);
  }
  return out;
}

function rewriteBodyForPrefix(bodyBuffer, contentType, prefix, routerIp, reqHeaders = null, targetPath = '/') {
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
  const originRe = routerIp ? new RegExp(`https?://${escapeRegExp(routerIp)}(:\\d+)?`, 'gi') : null;
  const cleanTargetPath = String(targetPath || '/').split('?')[0].toLowerCase();
  const isRootPage =
    cleanTargetPath === '/' || cleanTargetPath === '/index.htm' || cleanTargetPath === '/index.html';

  if (isHtml) {
    // Process HTML markup and inline <script> bodies separately so JS regex literals aren't corrupted
    const parts = text.split(/(<script\b[^>]*>[\s\S]*?<\/script>)/gi);
    text = parts
      .map((chunk) => {
        const scriptMatch = chunk.match(/^(<script\b[^>]*>)([\s\S]*?)(<\/script>)$/i);
        if (scriptMatch) {
          const openTag = rewriteHtmlSegment(scriptMatch[1], prefix, alreadyPrefixed, originRe, isRootPage);
          const isHtmlTemplate = /\btype\s*=\s*["']?(?:text\/html|text\/template|text\/x-template)\b/i.test(
            scriptMatch[1]
          );
          const innerBody = isHtmlTemplate
            ? rewriteHtmlSegment(scriptMatch[2], prefix, alreadyPrefixed, originRe, isRootPage)
            : rewriteJsSegment(scriptMatch[2], prefix, alreadyPrefixed, originRe);
          return `${openTag}${innerBody}${scriptMatch[3]}`;
        }
        return rewriteHtmlSegment(chunk, prefix, alreadyPrefixed, originRe, isRootPage);
      })
      .join('');

    const secFetchDest = String((reqHeaders && reqHeaders['sec-fetch-dest']) || '').toLowerCase();
    const isXhr =
      String((reqHeaders && reqHeaders['x-requested-with']) || '').toLowerCase() === 'xmlhttprequest' ||
      secFetchDest === 'empty';
    const looksLikeHtmlDoc = /<(?:!doctype\s+html|html|head|frameset|body)\b/i.test(text);

    if (!isXhr && looksLikeHtmlDoc) {
      const shim = buildPrefixShimScript(prefix);
      if (/<head[^>]*>/i.test(text)) {
        text = text.replace(/<head[^>]*>/i, (m) => `${m}\n${shim}`);
      } else if (/<frameset[^>]*>/i.test(text)) {
        text = text.replace(/<frameset[^>]*>/i, (m) => `<head>${shim}</head>\n${m}`);
      } else if (/<html[^>]*>/i.test(text)) {
        text = text.replace(/<html[^>]*>/i, (m) => `${m}\n${shim}`);
      } else {
        text = `${shim}\n${text}`;
      }
    }
  } else if (isCss) {
    text = text.replace(ROUTER_DEFAULT_HOSTS_RE, () => prefix);
    if (originRe) text = text.replace(originRe, () => prefix);
    text = text
      .replace(/url\(\s*(['"]?)\/(?!\/)([^)'"\s]*)/gi, (m, q, rest) =>
        alreadyPrefixed(rest) ? m : `url(${q}${prefix}/${rest}`
      )
      .replace(/(@import\s+["'])\/(?!\/)([^"']*)/gi, (m, p1, rest) =>
        alreadyPrefixed(rest) ? m : `${p1}${prefix}/${rest}`
      );
  } else if (isJs) {
    text = rewriteJsSegment(text, prefix, alreadyPrefixed, originRe);
  }

  return Buffer.from(text, enc);
}

function sanitizeBodyForRootDomain(bodyBuffer, contentType, routerIp) {
  const ct = String(contentType || '').toLowerCase();
  const isHtml = ct.includes('text/html') || ct.includes('application/xhtml');
  const isCss = ct.includes('text/css');
  const isJs = ct.includes('javascript');
  if (!isHtml && !isCss && !isJs) return bodyBuffer;

  const enc = shouldUseLatin1Encoding(bodyBuffer, contentType) ? 'latin1' : 'utf8';
  let text = bodyBuffer.toString(enc);
  const originRe = routerIp ? new RegExp(`https?://${escapeRegExp(routerIp)}(:\\d+)?`, 'gi') : null;

  text = text.replace(ROUTER_DEFAULT_HOSTS_RE, () => '');
  if (originRe) {
    text = text.replace(originRe, () => '');
  }
  if (isHtml) {
    text = text
      .replace(/<meta[^>]+http-equiv\s*=\s*["']?(?:Content-Security-Policy|X-Frame-Options)[^>]*>/gi, '')
      .replace(/\s+integrity\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');
  }
  return Buffer.from(text, enc);
}

function rewriteHeaderValue(value, { routerIp, publicOrigin, prefix }) {
  if (!value) return value;
  let out = String(value);
  if (publicOrigin) {
    out = out.replace(ROUTER_DEFAULT_HOSTS_RE, `${publicOrigin}${prefix}`);
    if (routerIp) {
      const originRe = new RegExp(`https?://${escapeRegExp(routerIp)}(:\\d+)?`, 'gi');
      out = out.replace(originRe, `${publicOrigin}${prefix}`);
    }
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

function buildRouterReferer(rawReferer, routerBaseUrl, prefix) {
  if (!rawReferer) return `${routerBaseUrl}/`;
  try {
    const u = new URL(rawReferer);
    if (u.pathname === '/panel' || u.pathname.startsWith('/panel/')) {
      return `${routerBaseUrl}/`;
    }
    let pathPart = u.pathname + u.search;
    if (prefix && pathPart.startsWith(prefix)) {
      pathPart = pathPart.slice(prefix.length) || '/';
    }
    return `${routerBaseUrl}${pathPart}`;
  } catch {
    return `${routerBaseUrl}/`;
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
async function forwardHttpToPhone({ store, session, req, res, targetPath, prefix = '', routeId = '' }) {
  const cleanTargetPath = stripDuplicateProxyPrefix(targetPath, prefix);
  if (cleanTargetPath.startsWith('/cdn-cgi/')) {
    return res.status(204).end();
  }
  if (!isSafeProxyTargetPath(cleanTargetPath)) {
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
  const routerScheme = session.phoneMeta.routerScheme === 'https' ? 'https' : 'http';
  const routerPort = Number(session.phoneMeta.routerPort || (routerScheme === 'https' ? 443 : 80));
  const showPort = (routerScheme === 'https' && routerPort !== 443) || (routerScheme !== 'https' && routerPort !== 80);
  const routerBaseUrl = `${routerScheme}://${routerIp}${showPort ? `:${routerPort}` : ''}`;
  const isHttps = isRequestHttps(req);
  const publicOrigin = `${isHttps ? 'https' : req.protocol || 'http'}://${req.get('host')}`;

  const cleanHeaders = {};
  for (const [k, v] of Object.entries(req.headers || {})) {
    const lower = k.toLowerCase();
    if (HOP_BY_HOP_HEADERS.has(lower)) continue;
    const outName = CANONICAL_ROUTER_REQ_HEADERS[lower];
    if (!outName) continue;
    if (lower === 'origin') {
      cleanHeaders[outName] = routerBaseUrl;
    } else if (lower === 'referer') {
      cleanHeaders[outName] = buildRouterReferer(String(v), routerBaseUrl, prefix);
    } else if (lower === 'cookie') {
      const filtered = filterRouterCookies(Array.isArray(v) ? v.join('; ') : v);
      if (filtered) cleanHeaders[outName] = filtered;
    } else {
      cleanHeaders[outName] = Array.isArray(v) ? v.join(', ') : String(v);
    }
  }

  const reqBodyBuf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  const reqId = crypto.randomUUID();

  const activity = classifyRouterActivity(req.method, cleanTargetPath);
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
    path: cleanTargetPath,
    headers: cleanHeaders,
    bodyBase64: reqBodyBuf.length ? reqBodyBuf.toString('base64') : '',
  });

  store.addBytes(session, Buffer.byteLength(payload));
  session.ws.send(payload);

  try {
    const routerRes = await responsePromise;
    const rawBodyBuf = Buffer.from(routerRes.bodyBase64 || '', 'base64');
    store.addBytes(session, rawBodyBuf.length);

    // Clear any leftover panel/API security headers before writing proxied router headers
    res.removeHeader('content-security-policy');
    res.removeHeader('x-frame-options');
    res.removeHeader('referrer-policy');
    res.removeHeader('x-content-type-options');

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
        if (lower === 'cache-control' || lower === 'pragma' || lower === 'expires') continue;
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

    // Prevent CDN/Cloudflare & browser caching from breaking live router assets/redirects
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.setHeader('Pragma', 'no-cache');

    if (prefix) {
      const activeCookieId = routeId || (prefix.startsWith('/r/') ? prefix.slice(3) : session.code) || session.code;
      collectedCookies.push(`sb_active_code=${activeCookieId}; Path=/; HttpOnly; SameSite=Lax`);
    }
    if (collectedCookies.length > 0) {
      res.setHeader('Set-Cookie', collectedCookies);
    }

    const effectiveContentType = inferContentType(cleanTargetPath, contentType, rawBodyBuf);
    if (effectiveContentType && effectiveContentType !== contentType) {
      res.setHeader('content-type', effectiveContentType);
    }

    if (session.phoneMeta && !session.phoneMeta.routerBrand) {
      const detectedBrand = detectRouterVendor({
        targetPath: cleanTargetPath,
        contentType: effectiveContentType,
        bodyBuffer: rawBodyBuf,
        headers: routerRes.headers,
      });
      if (detectedBrand) {
        store.updatePhoneMeta(session.code, { routerBrand: detectedBrand });
      }
    }

    const finalBody = prefix
      ? rewriteBodyForPrefix(rawBodyBuf, effectiveContentType, prefix, routerIp, req.headers, cleanTargetPath)
      : sanitizeBodyForRootDomain(rawBodyBuf, effectiveContentType, routerIp);

    if (typeof store.addProxyTrace === 'function') {
      store.addProxyTrace(session, {
        method: req.method,
        path: cleanTargetPath,
        status,
        contentType: effectiveContentType,
        bytes: rawBodyBuf.length,
        error: status >= 400 ? rawBodyBuf.subarray(0, 180).toString('utf8') : '',
      });
    }

    res.send(finalBody);
  } catch (err) {
    if (typeof store.addProxyTrace === 'function') {
      store.addProxyTrace(session, {
        method: req.method,
        path: cleanTargetPath,
        status: 504,
        contentType: 'text/plain',
        bytes: 0,
        error: err && err.message ? err.message : 'Timeout',
      });
    }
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
  isRequestHttps,
  rewriteBodyForPrefix,
  rewriteSetCookie,
  stripDuplicateProxyPrefix,
};
