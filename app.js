/* xz 27 — static version for GitHub Pages.
 * Lists games from GitHub repos, runs HTML / folder / Python (Pyodide) / Flash (Ruffle) games.
 * Uploaded games are kept in this browser's IndexedDB. Added sources live in localStorage. */
'use strict';

var $ = function (id) { return document.getElementById(id); };

/* ------------------------------------------------------------------ */
/* Config + small helpers                                             */
/* ------------------------------------------------------------------ */

var LS_SOURCES = 'xz27_sources';
var LS_LIST = 'xz27_list2_';
var LIST_CACHE_MS = 6 * 60 * 60 * 1000;
var MAX_BYTES = 75 * 1024 * 1024;
var MAX_FLASH = 25 * 1000 * 1000;
var MAX_PY = 1000 * 1000;

var defaults = [];
var customList = [];
var sources = [];
var gamesById = {};
var errorsById = {};
var pending = 0;
var requested = {};
var active = 'all';
var tabMode = false;
var debugOn = false;

function lsGet(k) { try { return window.localStorage.getItem(k); } catch (e) { return null; } }
function lsSet(k, v) { try { window.localStorage.setItem(k, v); } catch (e) {} }
function lsDel(k) { try { window.localStorage.removeItem(k); } catch (e) {} }

function esc(s) { return escHtml(s); }
function errText(e) { return e && e.message ? String(e.message).replace(/^Error:\s*/, '') : String(e); }
function fmtMB(bytes) { return (bytes / 1048576).toFixed(1) + ' MB'; }
function prettify(s) { return s.replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim(); }
function hue(name) {
  var h = 0;
  for (var i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) % 360;
  return h;
}
function initials(name) {
  var w = name.split(/\s+/).filter(Boolean);
  return (w.length > 1 ? w[0][0] + w[1][0] : name.slice(0, 2)).toUpperCase();
}
function appUrl() { return location.href.split('#')[0].split('?')[0]; }
function cleanName(s) { return String(s || '').replace(/\s+/g, ' ').trim().slice(0, 60); }

var MIME_BY_EXT = {
  html: 'text/html', htm: 'text/html', css: 'text/css', js: 'text/javascript', mjs: 'text/javascript',
  json: 'application/json', txt: 'text/plain', xml: 'application/xml', wasm: 'application/wasm',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', svg: 'image/svg+xml',
  webp: 'image/webp', ico: 'image/x-icon', bmp: 'image/bmp', avif: 'image/avif',
  mp3: 'audio/mpeg', ogg: 'audio/ogg', wav: 'audio/wav', m4a: 'audio/mp4', flac: 'audio/flac',
  mp4: 'video/mp4', webm: 'video/webm', swf: 'application/x-shockwave-flash',
  woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf'
};
function mimeOf(path) {
  var ext = (path.split('.').pop() || '').toLowerCase();
  return MIME_BY_EXT[ext] || 'application/octet-stream';
}

function blobToDataUri(blob) {
  return new Promise(function (resolve, reject) {
    var r = new FileReader();
    r.onload = function () { resolve(String(r.result || '')); };
    r.onerror = function () { reject(new Error('Could not read file.')); };
    r.readAsDataURL(blob);
  });
}

/* ------------------------------------------------------------------ */
/* Sources (GitHub repos)                                             */
/* ------------------------------------------------------------------ */

function normalize(s) {
  var src = {
    owner: String(s.owner || ''),
    repo: String(s.repo || ''),
    branch: String(s.branch || 'HEAD'),
    folder: String(s.folder || '').replace(/^\/|\/$/g, '')
  };
  if (!/^[\w.-]+$/.test(src.owner) || !/^[\w.-]+$/.test(src.repo) ||
      !/^[\w.\/-]+$/.test(src.branch) || src.folder.indexOf('..') !== -1) {
    throw new Error('Invalid repository settings.');
  }
  return src;
}
function srcId(src) { return src.owner + '/' + src.repo + '@' + src.branch + '/' + src.folder; }
function prefixOf(src) { return src.folder ? src.folder + '/' : ''; }

function loadRepoSources() {
  var list = defaults;
  var raw = lsGet(LS_SOURCES);
  if (raw) { try { list = JSON.parse(raw); } catch (e) { list = defaults; } }
  if (!Array.isArray(list)) list = defaults;
  var out = [];
  list.forEach(function (s) {
    try {
      var src = normalize(s);
      out.push({ id: srcId(src), label: s.label || src.repo, src: src });
    } catch (e) { /* skip a bad entry instead of breaking the whole site */ }
  });
  return out;
}

function saveRepoSources(list) {
  lsSet(LS_SOURCES, JSON.stringify(list.map(function (s) {
    return { label: s.label, owner: s.src.owner, repo: s.src.repo, branch: s.src.branch, folder: s.src.folder };
  })));
}

function parseRepoUrl(url) {
  var m = /github\.com\/([^\/\s]+)\/([^\/\s#?]+?)(?:\.git)?(?:\/tree\/([^\/\s]+)(?:\/([^\s#?]*?))?)?\/?(?:[#?].*)?$/i
    .exec(String(url || '').trim());
  if (!m) throw new Error('That does not look like a GitHub repo URL.');
  var src = normalize({ owner: m[1], repo: m[2], branch: m[3] || 'HEAD', folder: m[4] || '' });
  return { id: srcId(src), label: src.repo, src: src };
}

function computeSources() {
  var list = loadRepoSources();
  var types = {};
  customList.forEach(function (g) { types[g.type] = true; });
  if (types.html || types.folder) list.push({ id: 'custom', label: 'My games', src: { custom: true, kind: 'html' } });
  if (types.py) list.push({ id: 'python', label: 'Python games', src: { custom: true, kind: 'py' } });
  if (types.swf) list.push({ id: 'flash', label: 'Flash games', src: { custom: true, kind: 'swf' } });
  return list;
}

/* ------------------------------------------------------------------ */
/* Uploaded games (IndexedDB)                                         */
/* ------------------------------------------------------------------ */

var dbPromise = null;
function openDb() {
  if (!dbPromise) {
    dbPromise = new Promise(function (resolve, reject) {
      if (!window.indexedDB) { reject(new Error('This browser cannot store uploaded games.')); return; }
      var r = indexedDB.open('xz27', 1);
      r.onupgradeneeded = function () { r.result.createObjectStore('games', { keyPath: 'id' }); };
      r.onsuccess = function () { resolve(r.result); };
      r.onerror = function () { reject(r.error || new Error('Browser storage is unavailable.')); };
    });
    dbPromise.catch(function () { dbPromise = null; });
  }
  return dbPromise;
}
function store(mode, fn) {
  return openDb().then(function (d) {
    return new Promise(function (resolve, reject) {
      var t = d.transaction('games', mode);
      var req = fn(t.objectStore('games'));
      t.oncomplete = function () { resolve(req ? req.result : undefined); };
      t.onerror = function () { reject(t.error || new Error('Storage failed.')); };
      t.onabort = function () { reject(t.error || new Error('Storage failed (is the disk full?).')); };
    });
  });
}
function listCustom() {
  return store('readonly', function (s) { return s.getAll(); })
    .then(function (rows) { return rows || []; }, function () { return []; });
}
function getCustom(id) { return store('readonly', function (s) { return s.get(id); }); }
function putCustom(rec) {
  rec.id = 'g' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  rec.added = Date.now();
  return store('readwrite', function (s) { return s.put(rec); });
}
function deleteCustom(id) { return store('readwrite', function (s) { return s.delete(id); }); }

function customGames(kind) {
  return customList.filter(function (g) {
    if (kind === 'py') return g.type === 'py';
    if (kind === 'swf') return g.type === 'swf';
    return g.type !== 'py' && g.type !== 'swf';
  }).map(function (g) { return { name: g.name, path: g.id }; })
    .sort(function (a, b) { return a.name.localeCompare(b.name); });
}

/* ------------------------------------------------------------------ */
/* Game lists from GitHub                                             */
/* ------------------------------------------------------------------ */

function fetchJson(url, opts) {
  return fetch(url, opts).then(function (r) {
    if (!r.ok) { var e = new Error('HTTP ' + r.status); e.status = r.status; throw e; }
    return r.json();
  });
}

function listViaJsDelivr(src) {
  if (src.branch === 'HEAD') return Promise.reject(new Error('jsDelivr needs an explicit branch'));
  var url = 'https://data.jsdelivr.com/v1/packages/gh/' + src.owner + '/' + src.repo + '@' + src.branch + '?structure=flat';
  return fetchJson(url).then(function (j) {
    var files = j.files || [];
    if (!files.length) throw new Error('empty');
    return files.map(function (f) { return String(f.name).replace(/^\//, ''); });
  });
}

function listRepoFiles(src) {
  var errors = [];
  var url = 'https://api.github.com/repos/' + src.owner + '/' + src.repo +
            '/git/trees/' + encodeURIComponent(src.branch) + '?recursive=1';
  return fetchJson(url, { headers: { 'Accept': 'application/vnd.github+json' } })
    .then(function (j) {
      var paths = (j.tree || []).filter(function (n) { return n.type === 'blob'; })
        .map(function (n) { return n.path; });
      if (!j.truncated) return paths;
      // Very large repos come back cut off — prefer the complete jsDelivr listing.
      return listViaJsDelivr(src).catch(function () { return paths; });
    })
    .catch(function (e) {
      errors.push('GitHub ' + (e.status || errText(e)));
      return listViaJsDelivr(src).catch(function (e2) {
        errors.push('jsDelivr ' + errText(e2));
        throw new Error('Could not list ' + src.owner + '/' + src.repo + ' (' + errors.join(', ') +
          '). GitHub may be rate-limiting you; try again later.');
      });
    });
}

function getGames(src, force) {
  var key = LS_LIST + srcId(src);
  if (!force) {
    var raw = lsGet(key);
    if (raw) {
      try {
        var c = JSON.parse(raw);
        if (c && Date.now() - c.t < LIST_CACHE_MS && Array.isArray(c.games)) return Promise.resolve(c.games);
      } catch (e) {}
    }
  }
  var prefix = prefixOf(src);
  return listRepoFiles(src).then(function (paths) {
    var best = {};
    paths.forEach(function (path) {
      if (path.indexOf(prefix) !== 0) return;
      var type = /\.html?$/i.test(path) ? 'html' : /\.swf$/i.test(path) ? 'swf' : /\.py$/i.test(path) ? 'py' : null;
      if (!type) return;
      var rel = path.slice(prefix.length).split('/');
      var k, score;
      if (rel.length === 1) {
        k = rel[0].replace(/\.(html?|swf|py)$/i, '');
        score = 0;
      } else {
        k = rel[0];
        var isRootIndex = rel.length === 2 && /^index\.html?$/i.test(rel[1]);
        score = isRootIndex ? 1 : rel.length + 1;
      }
      if (type !== 'html') k = type + ':' + k;   // a .swf/.py never replaces an .html game of the same name
      if (!best[k] || score < best[k].score) best[k] = { name: prettify(k.replace(/^(swf|py):/, '')), path: path, type: type, score: score };
    });
    var games = Object.keys(best).map(function (k) { return { name: best[k].name, path: best[k].path, type: best[k].type }; })
      .sort(function (a, b) { return a.name.localeCompare(b.name); });
    lsSet(key, JSON.stringify({ t: Date.now(), games: games }));
    return games;
  });
}

/* ------------------------------------------------------------------ */
/* Building a game page                                               */
/* ------------------------------------------------------------------ */

function rawUrl(src, path) {
  return 'https://raw.githubusercontent.com/' + src.owner + '/' + src.repo + '/' +
         src.branch + '/' + path.split('/').map(encodeURIComponent).join('/');
}

function checkGamePath(src, path) {
  if (typeof path !== 'string' || path.indexOf(prefixOf(src)) !== 0 || path.indexOf('..') !== -1) {
    throw new Error('Invalid game path.');
  }
}

// Turns a relative reference into a repo path ('' prefix check keeps it inside the source folder).
function resolveRepo(baseDir, ref, src) {
  if (/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(ref)) return null;
  ref = ref.split('#')[0].split('?')[0];
  if (!ref) return null;
  var parts = ref.charAt(0) === '/' ? [] : baseDir.split('/').filter(Boolean);
  ref.split('/').forEach(function (seg) {
    if (seg === '..') parts.pop();
    else if (seg && seg !== '.') {
      try { parts.push(decodeURIComponent(seg)); } catch (e) { parts.push(seg); }
    }
  });
  var out = parts.join('/');
  return out.indexOf(prefixOf(src)) === 0 ? out : null;
}

function inlineRepoAssets(html, baseDir, src) {
  var scriptRe = /<script\b([^>]*?)\bsrc\s*=\s*["']([^"']+)["']([^>]*)>\s*<\/script>/gi;
  var linkRe = /<link\b[^>]*>/gi;
  var imgRe = /(<img\b[^>]*?\bsrc\s*=\s*["'])([^"']+)(["'])/gi;
  var wanted = {};
  var m;
  while ((m = scriptRe.exec(html))) { var p1 = resolveRepo(baseDir, m[2], src); if (p1) wanted[p1] = true; }
  (html.match(linkRe) || []).forEach(function (tag) {
    if (!/rel\s*=\s*["']stylesheet["']/i.test(tag)) return;
    var h = /href\s*=\s*["']([^"']+)["']/i.exec(tag);
    var p2 = h && resolveRepo(baseDir, h[1], src);
    if (p2) wanted[p2] = true;
  });
  while ((m = imgRe.exec(html))) { var p3 = resolveRepo(baseDir, m[2], src); if (p3) wanted[p3] = true; }

  var paths = Object.keys(wanted);
  if (!paths.length) return Promise.resolve(html);

  var blobs = {};
  return Promise.all(paths.map(function (p) {
    return fetch(rawUrl(src, p)).then(function (r) {
      if (!r.ok) return;
      return r.blob().then(function (b) { blobs[p] = b; });
    }).catch(function () {});
  })).then(function () {
    var texts = {}, uris = {};
    var jobs = [];
    Object.keys(blobs).forEach(function (p) {
      jobs.push(blobs[p].text().then(function (t) { texts[p] = t; }));
      jobs.push(blobToDataUri(new Blob([blobs[p]], { type: mimeOf(p) })).then(function (u) { uris[p] = u; }));
    });
    return Promise.all(jobs).then(function () { return { texts: texts, uris: uris }; });
  }).then(function (d) {
    html = html.replace(scriptRe, function (whole, before, s, after) {
      var p = resolveRepo(baseDir, s, src);
      if (!p || d.texts[p] === undefined) return whole;
      return '<script' + before + after + '>' + d.texts[p].replace(/<\/script/gi, '<\\/script') + '<\/script>';
    });
    html = html.replace(linkRe, function (tag) {
      if (!/rel\s*=\s*["']stylesheet["']/i.test(tag)) return tag;
      var h = /href\s*=\s*["']([^"']+)["']/i.exec(tag);
      var p = h && resolveRepo(baseDir, h[1], src);
      if (!p || d.texts[p] === undefined) return tag;
      return '<style>' + d.texts[p].replace(/<\/style/gi, '<\\/style') + '</style>';
    });
    html = html.replace(imgRe, function (whole, pre, s, post) {
      var p = resolveRepo(baseDir, s, src);
      if (!p || !d.uris[p]) return whole;
      return pre + d.uris[p] + post;
    });
    return html;
  });
}

function loadRepoGame(src, path) {
  checkGamePath(src, path);
  return fetch(rawUrl(src, path)).then(function (r) {
    if (!r.ok) throw new Error('Could not load game (' + r.status + ').');
    return r.text();
  }).then(function (html) {
    return inlineRepoAssets(html, path.substring(0, path.lastIndexOf('/') + 1), src);
  });
}

/* ---- folder games (uploaded folders) ---- */

var xzGames = {};          // gameId -> { files, base }; read by the game page through window.parent / opener
window.__xzGames = xzGames;

// Runs INSIDE the game page. Redirects requests for bundled files to blob: URLs.
function folderShim(gid) {
  var H = null, G = null;
  try { H = (window.parent && window.parent !== window) ? window.parent : window.opener; G = H.__xzGames[gid]; } catch (e) {}
  if (!G) return;
  var FILES = G.files, BASE = G.base || '';
  var urls = {};

  function norm(u) {
    if (typeof u !== 'string') return null;
    if (u.indexOf(':') !== -1 || u.indexOf('//') === 0) return null;
    var q = u.indexOf('?'); if (q !== -1) u = u.slice(0, q);
    var hh = u.indexOf('#'); if (hh !== -1) u = u.slice(0, hh);
    if (!u) return null;
    var parts = u.charAt(0) === '/' ? [] : BASE.split('/').filter(Boolean);
    u.split('/').forEach(function (s) {
      if (s === '..') parts.pop();
      else if (s && s !== '.') { try { parts.push(decodeURIComponent(s)); } catch (e) { parts.push(s); } }
    });
    return parts.join('/');
  }
  function local(u) {
    var p = norm(u);
    return (p !== null && Object.prototype.hasOwnProperty.call(FILES, p)) ? p : null;
  }
  function urlFor(p) {
    if (!urls[p]) urls[p] = URL.createObjectURL(FILES[p].blob);
    return urls[p];
  }
  function swap(u) { var p = local(u); return p === null ? u : urlFor(p); }

  try {
    var realFetch = window.fetch;
    if (realFetch) window.fetch = function (input, init) {
      return realFetch.call(this, typeof input === 'string' ? swap(input) : input, init);
    };
  } catch (e) {}
  try {
    var realOpen = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function () {
      var a = Array.prototype.slice.call(arguments);
      a[1] = swap(a[1]);
      return realOpen.apply(this, a);
    };
  } catch (e) {}
  function patchProp(proto, prop) {
    try {
      var d = Object.getOwnPropertyDescriptor(proto, prop);
      if (!d || !d.set) return;
      Object.defineProperty(proto, prop, {
        configurable: true, enumerable: d.enumerable, get: d.get,
        set: function (v) { d.set.call(this, swap(v)); }
      });
    } catch (e) {}
  }
  patchProp(HTMLImageElement.prototype, 'src');
  patchProp(HTMLMediaElement.prototype, 'src');
  patchProp(HTMLSourceElement.prototype, 'src');
  patchProp(HTMLScriptElement.prototype, 'src');
  patchProp(HTMLLinkElement.prototype, 'href');
  try {
    var realSet = Element.prototype.setAttribute;
    var tags = { IMG: 1, SOURCE: 1, AUDIO: 1, VIDEO: 1, SCRIPT: 1, LINK: 1 };
    Element.prototype.setAttribute = function (name, value) {
      if ((name === 'src' || name === 'href') && tags[this.tagName]) value = swap(value);
      return realSet.call(this, name, value);
    };
  } catch (e) {}
  try {
    var RealAudio = window.Audio;
    window.Audio = function (src) {
      var a = new RealAudio();
      if (src !== undefined) a.src = src;
      return a;
    };
    window.Audio.prototype = RealAudio.prototype;
  } catch (e) {}
}

function buildFolderPage(rec, gid) {
  var files = rec.files, entry = rec.entry;
  if (!entry || !files[entry]) return Promise.reject(new Error('No start page found for game folder.'));
  var baseDir = entry.indexOf('/') === -1 ? '' : entry.substring(0, entry.lastIndexOf('/') + 1);
  var urls = {};
  function urlOf(p) { return urls[p] || (urls[p] = URL.createObjectURL(files[p].blob)); }

  function resolve(dir, ref) {
    if (/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(ref)) return null;
    ref = ref.split('#')[0].split('?')[0];
    if (!ref) return null;
    var parts = ref.charAt(0) === '/' ? [] : dir.split('/').filter(Boolean);
    ref.split('/').forEach(function (seg) {
      if (seg === '..') parts.pop();
      else if (seg && seg !== '.') { try { parts.push(decodeURIComponent(seg)); } catch (e) { parts.push(seg); } }
    });
    return parts.join('/');
  }
  function cssUrls(css, dir) {
    return css.replace(/url\(\s*(['"]?)([^)'"]+)\1\s*\)/g, function (w, q, ref) {
      var p = resolve(dir, ref.trim());
      return (p && files[p]) ? 'url(' + urlOf(p) + ')' : w;
    });
  }

  return files[entry].blob.text().then(function (html) {
    var wanted = [];
    (html.match(/<link\b[^>]*>/gi) || []).forEach(function (tag) {
      if (!/rel\s*=\s*["']stylesheet["']/i.test(tag)) return;
      var hm = /href\s*=\s*["']([^"']+)["']/i.exec(tag);
      var p = hm && resolve(baseDir, hm[1]);
      if (p && files[p]) wanted.push(p);
    });
    var sre = /<script\b([^>]*?)\bsrc\s*=\s*["']([^"']+)["']([^>]*)>\s*<\/script>/gi, m;
    while ((m = sre.exec(html))) {
      var sp = resolve(baseDir, m[2]);
      if (sp && files[sp]) wanted.push(sp);
    }
    var texts = {};
    return Promise.all(wanted.map(function (p) {
      return files[p].blob.text().then(function (t) { texts[p] = t; });
    })).then(function () { return { html: html, texts: texts }; });
  }).then(function (d) {
    var html = d.html, texts = d.texts;

    html = html.replace(/<link\b[^>]*>/gi, function (tag) {
      var hm = /href\s*=\s*["']([^"']+)["']/i.exec(tag);
      if (!hm) return tag;
      var p = resolve(baseDir, hm[1]);
      if (!p || !files[p]) return tag;
      if (/rel\s*=\s*["']stylesheet["']/i.test(tag)) {
        var dir = p.indexOf('/') === -1 ? '' : p.substring(0, p.lastIndexOf('/') + 1);
        return '<style>' + cssUrls(texts[p], dir).replace(/<\/style/gi, '<\\/style') + '</style>';
      }
      if (/rel\s*=\s*["'][^"']*icon[^"']*["']/i.test(tag)) {
        return tag.replace(hm[0], function () { return 'href="' + urlOf(p) + '"'; });
      }
      return tag;
    });
    html = html.replace(/(<style\b[^>]*>)([\s\S]*?)(<\/style>)/gi, function (w, o, css, c2) {
      return o + cssUrls(css, baseDir) + c2;
    });
    html = html.replace(/\bstyle\s*=\s*(["'])([^"']*)\1/gi, function (w, q, css) {
      return 'style=' + q + cssUrls(css, baseDir) + q;
    });
    html = html.replace(/<(?:img|source|audio|video|embed)\b[^>]*>/gi, function (tag) {
      return tag.replace(/\b(src|poster)\s*=\s*(["'])([^"']+)\2/gi, function (w, attr, q, ref) {
        var p = resolve(baseDir, ref);
        return (p && files[p]) ? attr + '=' + q + urlOf(p) + q : w;
      });
    });
    html = html.replace(/<script\b([^>]*?)\bsrc\s*=\s*["']([^"']+)["']([^>]*)>\s*<\/script>/gi, function (w, before, ref, after) {
      var p = resolve(baseDir, ref);
      if (!p || texts[p] === undefined) return w;
      return '<script' + before + after + '>' + texts[p].replace(/<\/script/gi, '<\\/script') + '<\/script>';
    });

    xzGames[gid] = { files: files, base: baseDir };
    var shim = '<script>(' + folderShim.toString() + ')(' + JSON.stringify(gid) + ');<\/script>';
    return injectAtHead(html, shim);
  });
}

/* ---- page decoration ---- */

function injectAtHead(html, snippet) {
  var headRe = /<head(?:\s[^>]*)?>/i, htmlRe = /<html(?:\s[^>]*)?>/i;
  if (headRe.test(html)) return html.replace(headRe, function (m) { return m + snippet; });
  if (htmlRe.test(html)) return html.replace(htmlRe, function (m) { return m + snippet; });
  return snippet + html;
}

function injectBackButton(html) {
  var btn =
    '<a href="' + esc(appUrl()) + '" target="_top" onclick="if(window.opener){window.close();return false;}" ' +
    'style="position:fixed;top:10px;left:10px;z-index:2147483647;padding:8px 14px;border-radius:999px;' +
    'background:#14121f;color:#fff;font:600 14px system-ui,sans-serif;text-decoration:none;' +
    'box-shadow:0 2px 10px rgba(0,0,0,.4);opacity:.85">&larr; xz 27</a>';
  var pos = Math.max(html.lastIndexOf('</body>'), html.lastIndexOf('</BODY>'));
  if (pos !== -1) {
    var open = Math.max(html.lastIndexOf('<script', pos), html.lastIndexOf('<SCRIPT', pos));
    var close = Math.max(html.lastIndexOf('</script', pos), html.lastIndexOf('</SCRIPT', pos));
    if (open <= close) return html.slice(0, pos) + btn + html.slice(pos);
  }
  return html + btn;
}

// Runs INSIDE the game page when "Show errors" is on.
function errorLogger() {
  try {
    var win = window, seen = {}, order = [], box = null, hidden = false;
    function draw() {
      var doc = win.document;
      if (!box || !box.parentNode) {
        box = doc.createElement('div');
        box.style.cssText = 'position:fixed;left:8px;bottom:8px;z-index:2147483647;max-width:min(92vw,720px);' +
          'max-height:40vh;overflow:auto;padding:8px 10px;border-radius:8px;background:rgba(120,0,24,.94);' +
          'color:#fff;font:12px/1.35 ui-monospace,monospace;white-space:pre-wrap;' +
          'overflow-wrap:anywhere;cursor:pointer';
        box.addEventListener('click', function () { hidden = !hidden; draw(); });
        (doc.body || doc.documentElement).appendChild(box);
      }
      var lines = order.slice(-8).map(function (m) { return (seen[m] > 1 ? '(x' + seen[m] + ') ' : '') + m; });
      box.textContent = hidden ? 'Errors: ' + order.length + ' (click to show)'
        : 'Errors from game (click to hide):\n' + lines.join('\n');
    }
    function add(msg) {
      msg = String(msg).slice(0, 400);
      if (seen[msg]) seen[msg]++; else { seen[msg] = 1; order.push(msg); }
      try { draw(); } catch (e) {}
    }
    win.addEventListener('error', function (e) {
      var t = e.target;
      if (t && t !== win && t.tagName) {
        add('Could not load <' + t.tagName.toLowerCase() + '> ' + String(t.src || t.href || '').slice(0, 120));
      } else {
        add((e.message || 'Error') + (e.filename ? ' (' + String(e.filename).split('/').pop().slice(0, 40) + ':' + e.lineno + ')' : ''));
      }
    }, true);
    win.addEventListener('unhandledrejection', function (e) {
      var r = e.reason;
      add('Promise rejected: ' + (r && r.message ? r.message : r));
    });
    win.document.addEventListener('securitypolicyviolation', function (e) {
      add('Blocked by security policy: ' + e.violatedDirective + ' ' + String(e.blockedURI || '').slice(0, 80));
    });
    var realError = win.console && win.console.error;
    if (realError) {
      win.console.error = function () {
        try { add(Array.prototype.slice.call(arguments).map(String).join(' ')); } catch (e) {}
        return realError.apply(win.console, arguments);
      };
    }
  } catch (e) {}
}

function decorate(html) {
  if (debugOn) html = injectAtHead(html, '<script>(' + errorLogger.toString() + ')();<\/script>');
  return injectBackButton(html);
}

function needsOwnTab(text) {
  if (/requestPointerLock|mozRequestPointerLock|webkitRequestPointerLock|pointerLockElement/.test(text)) return true;
  return /eaglercraft/i.test(text.slice(0, 200000));
}

/* ------------------------------------------------------------------ */
/* Playing                                                            */
/* ------------------------------------------------------------------ */

// Resolves to { html } for every kind of game.
function buildGame(s, g) {
  if (s.src && s.src.custom) {
    return getCustom(String(g.path)).then(function (rec) {
      if (!rec) throw new Error('Unknown game.');
      if (rec.type === 'py') return { html: pythonRunnerHtml(rec.name, String(rec.code || '')) };
      if (rec.type === 'swf') return { html: flashRunnerHtml(rec.name, URL.createObjectURL(rec.blob)) };
      if (rec.type === 'folder') return buildFolderPage(rec, rec.id).then(function (html) { return { html: html }; });
      return { html: String(rec.html || '') };
    });
  }
  var src = normalize(s.src);
  if (g.type === 'swf') {
    checkGamePath(src, g.path);
    return fetch(rawUrl(src, g.path)).then(function (r) {
      if (!r.ok) throw new Error('Could not load game (' + r.status + ').');
      return r.blob();
    }).then(function (b) { return { html: flashRunnerHtml(g.name, URL.createObjectURL(b)) }; });
  }
  if (g.type === 'py') {
    checkGamePath(src, g.path);
    return fetch(rawUrl(src, g.path)).then(function (r) {
      if (!r.ok) throw new Error('Could not load game (' + r.status + ').');
      return r.text();
    }).then(function (code) { return { html: pythonRunnerHtml(g.name, code) }; });
  }
  return loadRepoGame(src, g.path).then(function (html) { return { html: html }; });
}

function showPlayer(blobUrl) {
  $('frame').src = blobUrl;
  $('player').classList.add('on');
}

function deliver(html, target) {
  var url = URL.createObjectURL(new Blob([decorate(html)], { type: 'text/html;charset=utf-8' }));
  if (target && target !== window) { target.location.href = url; return; }
  showPlayer(url);
}

function setLoading(text) {
  $('overlay').textContent = text;
  $('overlay').classList.add('on');
}

function openLoadingTab() {
  var win = null;
  try { win = window.open('about:blank', '_blank'); } catch (e) { win = null; }
  return win;
}

function showPlayError(e, target) {
  if (target && target !== window) { try { target.close(); } catch (x) {} }
  $('overlay').classList.remove('on');
  $('notice').textContent = errText(e);
}

function askForTab(html) {
  var dlg = $('tabAsk');
  $('tabAskMsg').textContent = '';
  dlg.classList.add('on');
  $('overlay').classList.remove('on');
  function close() { dlg.classList.remove('on'); }
  $('tabAskOpen').onclick = function () {
    var win = openLoadingTab();
    if (!win) { $('tabAskMsg').textContent = 'Your browser blocked the pop-up window.'; return; }
    close();
    try { deliver(html, win); } catch (e) { showPlayError(e, win); }
  };
  $('tabAskHere').onclick = function () { close(); try { deliver(html, window); } catch (e) { showPlayError(e); } };
  $('tabAskCancel').onclick = close;
}

function play(s, g, forceTab) {
  var win = null;
  if (forceTab || tabMode) {
    win = openLoadingTab();
    if (!win) $('notice').textContent = 'Browser blocked new tab window.';
  }
  setLoading('Loading game…');
  buildGame(s, g).then(function (r) {
    $('overlay').classList.remove('on');
    if (win) { deliver(r.html, win); return; }
    if (needsOwnTab(r.html)) { askForTab(r.html); return; }
    deliver(r.html, window);
  }).catch(function (e) { showPlayError(e, win); });
}

/* ------------------------------------------------------------------ */
/* Game grid                                                          */
/* ------------------------------------------------------------------ */

function renderChips() {
  var box = $('sources');
  box.innerHTML = '';
  function chip(id, label) {
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'chip';
    b.textContent = label;
    b.setAttribute('aria-pressed', String(active === id));
    b.addEventListener('click', function () { active = id; renderChips(); render(); });
    box.appendChild(b);
  }
  if (sources.length > 1) chip('all', 'All');
  sources.forEach(function (s) { chip(s.id, s.label); });
}

function visibleGames() {
  var q = $('search').value.trim().toLowerCase();
  var out = [];
  sources.forEach(function (s) {
    if (active !== 'all' && active !== s.id) return;
    (gamesById[s.id] || []).forEach(function (g) {
      if (g.name.toLowerCase().indexOf(q) !== -1) out.push({ g: g, s: s });
    });
  });
  out.sort(function (a, b) { return a.g.name.localeCompare(b.g.name); });
  return out;
}

function render() {
  var q = $('search').value.trim();
  var list = visibleGames();
  var grid = $('grid');
  grid.innerHTML = '';
  var multi = sources.length > 1 && active === 'all';

  list.forEach(function (item) {
    var b = document.createElement('button');
    b.className = 'game';
    b.type = 'button';
    var tile = document.createElement('div');
    tile.className = 'tile';
    var h = hue(item.g.name);
    tile.style.background = 'linear-gradient(135deg, hsl(' + h + ' 55% 38%), hsl(' + ((h + 40) % 360) + ' 60% 28%))';
    tile.textContent = initials(item.g.name);
    var t = document.createElement('div');
    t.className = 'title';
    t.textContent = item.g.name;
    b.appendChild(tile);
    b.appendChild(t);
    if (multi) {
      var f = document.createElement('div');
      f.className = 'from';
      f.textContent = item.s.label;
      b.appendChild(f);
    }
    b.addEventListener('click', function (e) { play(item.s, item.g, !!(e.ctrlKey || e.metaKey || e.shiftKey)); });
    grid.appendChild(b);
  });

  var errs = Object.keys(errorsById).map(function (id) {
    var s = sources.filter(function (x) { return x.id === id; })[0];
    return (s ? s.label : id) + ': ' + errorsById[id];
  });
  $('notice').textContent = errs.join('\n');

  var total = 0;
  sources.forEach(function (s) { total += (gamesById[s.id] || []).length; });
  $('count').textContent = total ? list.length + (q || active !== 'all' ? ' of ' + total : '') + ' games' : '';

  var st = $('status');
  if (pending > 0 && !list.length) { st.style.display = ''; st.textContent = 'Loading games…'; }
  else if (!list.length) { st.style.display = ''; st.textContent = total ? 'No games match.' : 'No games found.'; }
  else { st.style.display = 'none'; }
}

function loadSource(s, force) {
  requested[s.id] = true;
  pending++;
  delete errorsById[s.id];
  var p = s.src.custom ? Promise.resolve(customGames(s.src.kind)) : getGames(s.src, !!force);
  p.then(function (list) { gamesById[s.id] = list || []; },
    function (e) { gamesById[s.id] = []; errorsById[s.id] = errText(e); })
    .then(function () { pending--; render(); });
}

function loadAll(force) {
  gamesById = {}; errorsById = {}; requested = {};
  render();
  sources.forEach(function (s) { loadSource(s, force); });
}

// Re-reads uploaded games + sources after any change in the manage panel.
function refreshState() {
  return listCustom().then(function (rows) {
    customList = rows;
    renderAdminList();
    renderCustomList();
    var prevActive = active;
    sources = computeSources();
    var stillThere = sources.some(function (x) { return x.id === prevActive; });
    if (!stillThere || sources.length <= 1) {
      active = sources.length > 1 ? 'all' : (sources[0] ? sources[0].id : 'all');
    }
    renderChips();
    // uploaded-game sources are always re-read; repo sources only if they were never loaded
    ['custom', 'python', 'flash'].forEach(function (id) { requested[id] = false; });
    sources.forEach(function (x) { if (!requested[x.id]) loadSource(x, false); });
    Object.keys(gamesById).forEach(function (id) {
      if (!sources.some(function (x) { return x.id === id; })) delete gamesById[id];
    });
    render();
  });
}

/* ------------------------------------------------------------------ */
/* Manage panel                                                       */
/* ------------------------------------------------------------------ */

function adminSay(text, ok) {
  var m = $('adminMsg');
  m.textContent = text || '';
  m.className = ok ? 'ok' : '';
}

function renderAdminList() {
  var ul = $('adminList');
  ul.innerHTML = '';
  var list = loadRepoSources();
  list.forEach(function (s) {
    var li = document.createElement('li');
    var meta = document.createElement('div');
    meta.className = 'meta';
    meta.innerHTML = '<b>' + esc(s.label) + '</b><small>' + esc(s.src.owner + '/' + s.src.repo +
      (s.src.folder ? ' / ' + s.src.folder : '')) + '</small>';
    var rm = document.createElement('button');
    rm.type = 'button';
    rm.className = 'ghost danger';
    rm.textContent = 'Remove';
    rm.addEventListener('click', function () {
      saveRepoSources(loadRepoSources().filter(function (x) { return x.id !== s.id; }));
      adminSay('Removed.', true);
      refreshState();
    });
    li.appendChild(meta);
    li.appendChild(rm);
    ul.appendChild(li);
  });
  if (!list.length) ul.innerHTML = '<li><div class="meta"><small>No sources yet.</small></div></li>';
}

function renderCustomList() {
  var ul = $('customList');
  ul.innerHTML = '';
  customList.slice().sort(function (a, b) { return a.name.localeCompare(b.name); }).forEach(function (g) {
    var li = document.createElement('li');
    var meta = document.createElement('div');
    meta.className = 'meta';
    var typeLabel = g.type === 'py' ? 'Python game' : g.type === 'swf' ? 'Flash game' :
      g.type === 'folder' ? 'Folder game' : 'Uploaded HTML game';
    meta.innerHTML = '<b>' + esc(g.name) + '</b><small>' + typeLabel + '</small>';
    var pl = document.createElement('button');
    pl.type = 'button';
    pl.className = 'ghost';
    pl.textContent = 'Play';
    pl.addEventListener('click', function () {
      closeAdmin();
      play({ src: { custom: true, kind: g.type } }, { path: g.id });
    });
    var rm = document.createElement('button');
    rm.type = 'button';
    rm.className = 'ghost danger';
    rm.textContent = 'Remove';
    rm.addEventListener('click', function () {
      if (!confirm('Remove "' + g.name + '"?')) return;
      deleteCustom(g.id).then(function () { adminSay('Removed.', true); return refreshState(); })
        .catch(function (e) { adminSay(errText(e)); });
    });
    li.appendChild(meta);
    li.appendChild(pl);
    li.appendChild(rm);
    ul.appendChild(li);
  });
}

var adders = [];

// Generic "choose a file or paste text, then save" form (HTML and Python games).
function setupAdder(c) {
  var text = '';
  function clear() {
    text = '';
    $(c.name).value = ''; $(c.code).value = ''; $(c.file).value = ''; $(c.info).textContent = '';
  }
  $(c.pick).addEventListener('click', function () { $(c.file).click(); });
  $(c.file).addEventListener('change', function (ev) {
    var f = ev.target.files && ev.target.files[0];
    text = ''; $(c.info).textContent = '';
    if (!f) return;
    if (f.size > c.max) { adminSay('File is ' + fmtMB(f.size) + ', limit is ' + c.limitLabel + '.'); ev.target.value = ''; return; }
    f.text().then(function (t) {
      text = t;
      $(c.info).textContent = f.name + ' (' + Math.max(1, Math.round(f.size / 1024)) + ' KB)';
      $(c.code).value = '';
      if (!$(c.name).value.trim()) $(c.name).value = f.name.replace(c.ext, '').replace(/[-_]+/g, ' ');
      adminSay('');
    }, function () { adminSay('Could not read file.'); });
  });
  $(c.btn).addEventListener('click', function () {
    var name = cleanName($(c.name).value);
    var body = text || $(c.code).value;
    if (!name) { adminSay('Give the game a name.'); return; }
    if (!body.trim()) { adminSay('Select a file or paste code first.'); return; }
    if (body.length > c.max) { adminSay('Exceeds limit (' + c.limitLabel + ').'); return; }
    var rec = c.build(name, body);
    if (typeof rec === 'string') { adminSay(rec); return; }
    $(c.btn).disabled = true;
    adminSay('Saving…', true);
    putCustom(rec).then(function () {
      clear();
      adminSay(c.done, true);
      return refreshState();
    }).catch(function (e) { adminSay(errText(e)); })
      .then(function () { $(c.btn).disabled = false; });
  });
  adders.push({ reset: clear });
}

setupAdder({ name: 'gName', pick: 'gPick', file: 'gFile', info: 'gFileInfo', code: 'gCode', btn: 'gAdd',
  ext: /\.html?$/i, max: MAX_BYTES, limitLabel: '75 MB',
  build: function (name, body) {
    if (body.indexOf('<') === -1) return 'That does not look like HTML.';
    return { name: name, type: 'html', html: body };
  },
  done: 'Game added. Find it under "My games".' });
setupAdder({ name: 'pName', pick: 'pPick', file: 'pFile', info: 'pFileInfo', code: 'pCode', btn: 'pAdd',
  ext: /\.py$/i, max: MAX_PY, limitLabel: 'about 1 MB',
  build: function (name, body) { return { name: name, type: 'py', code: body }; },
  done: 'Python game added. Find it under "Python games".' });

(function setupFlashAdder() {
  var flashFile = null;
  function clearFlash() {
    flashFile = null;
    $('flashName').value = ''; $('flashFile').value = ''; $('flashFileInfo').textContent = '';
  }
  $('flashPick').addEventListener('click', function () { $('flashFile').click(); });
  $('flashFile').addEventListener('change', function (ev) {
    var f = ev.target.files && ev.target.files[0];
    flashFile = null; $('flashFileInfo').textContent = '';
    if (!f) return;
    if (f.size > MAX_FLASH) { adminSay('Flash file is ' + fmtMB(f.size) + ', limit is 25 MB.'); ev.target.value = ''; return; }
    flashFile = f;
    $('flashFileInfo').textContent = f.name + ' (' + fmtMB(f.size) + ')';
    if (!$('flashName').value.trim()) $('flashName').value = f.name.replace(/\.swf$/i, '').replace(/[-_]+/g, ' ');
    adminSay('');
  });
  $('flashAdd').addEventListener('click', function () {
    var name = cleanName($('flashName').value);
    if (!name) { adminSay('Give the game a name.'); return; }
    if (!flashFile) { adminSay('Select a .swf file first.'); return; }
    $('flashAdd').disabled = true;
    adminSay('Saving Flash game…', true);
    putCustom({ name: name, type: 'swf', blob: new Blob([flashFile], { type: 'application/x-shockwave-flash' }) })
      .then(function () {
        clearFlash();
        adminSay('Flash game added. Find it under "Flash games".', true);
        return refreshState();
      }).catch(function (e) { adminSay(errText(e)); })
      .then(function () { $('flashAdd').disabled = false; });
  });
  adders.push({ reset: clearFlash });
})();

/* ---- folder upload ---- */

var folderFiles = [];

function skipFile(path) {
  var parts = path.split('/');
  var base = parts[parts.length - 1];
  return base === '.DS_Store' || base === 'Thumbs.db' || parts.indexOf('__MACOSX') !== -1 ||
         parts.indexOf('.git') !== -1 || parts.indexOf('node_modules') !== -1;
}
function pickEntry(paths) {
  var best = null, bestScore = Infinity;
  paths.forEach(function (p) {
    if (!/\.html?$/i.test(p)) return;
    var depth = p.split('/').length - 1;
    var score = depth * 2 + (/(^|\/)index\.html?$/i.test(p) ? 0 : 1);
    if (score < bestScore) { best = p; bestScore = score; }
  });
  return best;
}
function clearFolder() {
  folderFiles = [];
  $('fName').value = ''; $('fFiles').value = ''; $('fInfo').textContent = '';
}

$('fPick').addEventListener('click', function () { $('fFiles').click(); });
$('fFiles').addEventListener('change', function (ev) {
  var list = Array.prototype.slice.call(ev.target.files || []);
  folderFiles = [];
  $('fInfo').textContent = '';
  if (!list.length) return;
  var root = (list[0].webkitRelativePath || '').split('/')[0];
  var total = 0, hasHtml = false;
  list.forEach(function (f) {
    var rel = (f.webkitRelativePath || f.name).split('/').slice(1).join('/') || f.name;
    if (skipFile(rel)) return;
    total += f.size;
    if (/\.html?$/i.test(rel)) hasHtml = true;
    folderFiles.push({ path: rel, file: f });
  });
  if (!hasHtml) { folderFiles = []; adminSay('No .html file found in folder.'); return; }
  if (total > MAX_BYTES) { folderFiles = []; adminSay('Folder size ' + fmtMB(total) + ' exceeds 75 MB limit.'); return; }
  $('fInfo').textContent = folderFiles.length + ' files, ' + (total >= 1000000 ? fmtMB(total) : Math.max(1, Math.round(total / 1024)) + ' KB');
  if (!$('fName').value.trim() && root) $('fName').value = root.replace(/[-_]+/g, ' ');
  adminSay('');
});

$('fAdd').addEventListener('click', function () {
  var name = cleanName($('fName').value);
  if (!name) { adminSay('Give the game a name.'); return; }
  if (!folderFiles.length) { adminSay('Choose a folder first.'); return; }
  var files = {};
  folderFiles.forEach(function (x) { files[x.path] = { type: mimeOf(x.path), blob: new Blob([x.file], { type: mimeOf(x.path) }) }; });
  var entry = pickEntry(Object.keys(files));
  if (!entry) { adminSay('No .html file found in folder.'); return; }
  $('fAdd').disabled = true; $('fPick').disabled = true;
  adminSay('Saving folder…', true);
  putCustom({ name: name, type: 'folder', entry: entry, files: files }).then(function () {
    adminSay('Folder game saved (' + Object.keys(files).length + ' files).', true);
    clearFolder();
    return refreshState();
  }).catch(function (e) { adminSay(errText(e)); })
    .then(function () { $('fAdd').disabled = false; $('fPick').disabled = false; });
});
adders.push({ reset: clearFolder });

/* ---- open / close ---- */

function openAdmin() { $('admin').classList.add('on'); }
function closeAdmin() {
  $('admin').classList.remove('on');
  adders.forEach(function (a) { a.reset(); });
  adminSay('');
}

function addSource() {
  var url = $('newUrl').value.trim();
  if (!url) return;
  try {
    var added = parseRepoUrl(url);
    var label = $('newLabel').value.trim();
    if (label) added.label = label.slice(0, 40);
    var list = loadRepoSources().filter(function (s) { return s.id !== added.id; });
    list.push(added);
    saveRepoSources(list);
    $('newUrl').value = ''; $('newLabel').value = '';
    adminSay('Added source.', true);
    refreshState();
  } catch (e) { adminSay(errText(e)); }
}

function resetSources() {
  if (!confirm('Reset the source list back to the defaults in sources.json?')) return;
  lsDel(LS_SOURCES);
  adminSay('Reset completed.', true);
  refreshState();
}

/* ------------------------------------------------------------------ */
/* Toggles + wiring                                                   */
/* ------------------------------------------------------------------ */

tabMode = lsGet('xz27_tab') === '1';
debugOn = lsGet('xz27_debug') === '1';
function showTabMode() {
  $('tabMode').textContent = 'New tab: ' + (tabMode ? 'On' : 'Off');
  $('tabMode').setAttribute('aria-pressed', String(tabMode));
}
function showDebugMode() {
  $('debugMode').textContent = 'Show errors: ' + (debugOn ? 'On' : 'Off');
  $('debugMode').setAttribute('aria-pressed', String(debugOn));
}
showTabMode();
showDebugMode();
$('tabMode').addEventListener('click', function () {
  tabMode = !tabMode; lsSet('xz27_tab', tabMode ? '1' : '0'); showTabMode();
});
$('debugMode').addEventListener('click', function () {
  debugOn = !debugOn; lsSet('xz27_debug', debugOn ? '1' : '0'); showDebugMode();
});

$('search').addEventListener('input', render);
$('refresh').addEventListener('click', function () { loadAll(true); });
$('adminOpen').addEventListener('click', openAdmin);
$('adminClose').addEventListener('click', closeAdmin);
$('addBtn').addEventListener('click', addSource);
$('newUrl').addEventListener('keydown', function (e) { if (e.key === 'Enter') addSource(); });
$('resetBtn').addEventListener('click', resetSources);
document.addEventListener('keydown', function (e) {
  if (e.key !== 'Escape') return;
  if ($('tabAsk').classList.contains('on')) $('tabAsk').classList.remove('on');
  else closeAdmin();
});

// Coming back with the browser's Back button should not leave a stale game running.
window.addEventListener('pageshow', function () {
  $('overlay').classList.remove('on');
});

(function init() {
  fetch('sources.json', { cache: 'no-cache' })
    .then(function (r) { return r.ok ? r.json() : []; })
    .catch(function () { return []; })
    .then(function (list) {
      defaults = Array.isArray(list) ? list : [];
      return listCustom();
    })
    .then(function (rows) {
      customList = rows;
      sources = computeSources();
      active = sources.length > 1 ? 'all' : (sources[0] ? sources[0].id : 'all');
      renderChips();
      renderAdminList();
      renderCustomList();
      loadAll(false);
    })
    .catch(function (e) {
      $('status').textContent = 'Could not load sources: ' + errText(e);
    });
})();
