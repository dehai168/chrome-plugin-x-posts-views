(() => {
  'use strict';

  if (window.__xViewsHelper) return;
  window.__xViewsHelper = true;

  const SVG_NS = 'http://www.w3.org/2000/svg';
  const VIEWS_ICON = 'M8.75 21V3h2v18h-2zM18 21V8.5h2V21h-2zM4 21l.004-10h2L6 21H4zm9.248 0v-7h2v7h-2z';
  const VIEW_LABEL = /views?|次观看|次浏览|次查看|观看次数|浏览量|閲覧|回表示|조회/i;
  const counts = new Map();

  let queued = false;
  let retries = 0;
  let relayIndex = new Map();
  let relaySrc = null;
  let relaySize = -1;

  function toCount(raw) {
    if (raw == null || raw === '') return null;
    const n = Number(String(raw).replace(/[,，\s]/g, ''));
    if (!Number.isFinite(n) || n < 0) return null;
    return Math.floor(n);
  }

  function pageLang() {
    return (document.documentElement.lang || navigator.language || 'en').toLowerCase();
  }

  function scaled(value) {
    if (value < 10) {
      const rounded = Math.floor(value * 10 + 1e-6) / 10;
      return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
    }
    return String(Math.floor(value + 1e-6));
  }

  function formatCount(n) {
    const lang = pageLang();
    let steps = [[1e9, 'B'], [1e6, 'M'], [1e3, 'K']];
    if (lang.startsWith('zh')) {
      const traditional = /zh-(tw|hk|mo|hant)/.test(lang);
      steps = traditional ? [[1e8, '億'], [1e4, '萬']] : [[1e8, '亿'], [1e4, '万']];
    } else if (lang.startsWith('ja')) {
      steps = [[1e8, '億'], [1e4, '万']];
    }
    for (const [div, unit] of steps) {
      if (n >= div) return scaled(n / div) + unit;
    }
    return String(n);
  }

  function exactLabel(n) {
    const lang = document.documentElement.lang || navigator.language || 'en';
    const num = n.toLocaleString(lang);
    const low = lang.toLowerCase();
    if (low.startsWith('zh')) return num + ' 次观看';
    if (low.startsWith('ja')) return num + ' 回表示';
    if (low.startsWith('ko')) return '조회수 ' + num;
    return num + ' views';
  }

  function viewsFromLabel(label) {
    if (!label) return null;
    const match = label.match(/([\d][\d,，]*)\s*(?:次观看|次浏览|次查看|views?|閲覧|回表示|조회)/i);
    return match ? toCount(match[1]) : null;
  }

  function harvest(root) {
    if (!root || typeof root !== 'object') return false;
    const stack = [root];
    const seen = new WeakSet();
    let found = false;
    while (stack.length) {
      const node = stack.pop();
      if (!node || typeof node !== 'object' || node.nodeType || seen.has(node)) continue;
      seen.add(node);
      const id = node.rest_id || node.id_str;
      if (id && node.views && typeof node.views === 'object' && node.views.count != null) {
        const n = toCount(node.views.count);
        if (n != null) {
          counts.set(String(id), n);
          found = true;
        }
      }
      if (Array.isArray(node)) {
        for (let i = 0; i < node.length; i++) stack.push(node[i]);
      } else {
        for (const key in node) stack.push(node[key]);
      }
    }
    return found;
  }

  function requestUrl(input) {
    if (typeof input === 'string') return input;
    if (input && typeof input.url === 'string') return input.url;
    return '';
  }

  function readResponse(url, res) {
    try {
      if (!/graphql|\/i\/api\/|TweetDetail|timeline/i.test(String(url || ''))) return;
      const type = (res.headers && res.headers.get && res.headers.get('content-type')) || '';
      if (type && !/json|text|javascript/.test(type)) return;
      res.clone().text().then((text) => {
        if (!text || (text.indexOf('"views"') === -1 && text.indexOf('"view_count"') === -1)) return;
        if (harvest(JSON.parse(text))) schedule(40);
      }).catch(() => {});
    } catch (err) {}
  }

  const nativeFetch = window.fetch;
  if (typeof nativeFetch === 'function') {
    window.fetch = function (input, init) {
      return nativeFetch.apply(this, arguments).then((res) => {
        readResponse(requestUrl(input), res);
        return res;
      });
    };
  }

  const nativeOpen = XMLHttpRequest.prototype.open;
  const nativeSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (method, url) {
    this.__xViewsUrl = url;
    return nativeOpen.apply(this, arguments);
  };
  XMLHttpRequest.prototype.send = function () {
    this.addEventListener('load', function () {
      try {
        const url = String(this.__xViewsUrl || '');
        if (!/graphql|\/i\/api\//i.test(url)) return;
        if (this.responseType === 'json') {
          if (harvest(this.response)) schedule(40);
          return;
        }
        if (this.responseType && this.responseType !== 'text') return;
        const text = this.responseText;
        if (!text || text.indexOf('"views"') === -1) return;
        if (harvest(JSON.parse(text))) schedule(40);
      } catch (err) {}
    });
    return nativeSend.apply(this, arguments);
  };

  function fiberKey(el) {
    const keys = Object.keys(el);
    for (let i = 0; i < keys.length; i++) {
      if (keys[i].startsWith('__reactFiber$') || keys[i].startsWith('__reactInternalInstance$')) return keys[i];
    }
    return '';
  }

  function readTweetViews(tweet) {
    if (!tweet || typeof tweet !== 'object') return null;
    const source = tweet.retweeted_status && typeof tweet.retweeted_status === 'object'
      ? tweet.retweeted_status
      : tweet;
    if (source.views && typeof source.views === 'object' && 'count' in source.views) return toCount(source.views.count);
    if (source.view_count != null) return toCount(source.view_count);
    return null;
  }

  function rememberId(ids, value) {
    const id = String(value || '');
    if (/^\d{5,}$/.test(id) && ids.indexOf(id) === -1) ids.push(id);
  }

  function idsFromTweet(ids, tweet) {
    if (!tweet || typeof tweet !== 'object') return;
    rememberId(ids, tweet.id_str);
    rememberId(ids, tweet.rest_id);
    if (tweet.permalink) rememberId(ids, tweet.permalink.restId);
    if (tweet.retweeted_status) rememberId(ids, tweet.retweeted_status.id_str);
    if (typeof tweet.__id === 'string') {
      try {
        const match = /Tweet:(\d+)/.exec(atob(tweet.__id));
        if (match) rememberId(ids, match[1]);
      } catch (err) {}
    }
  }

  function envFromFiber(fiber) {
    let dep = fiber.dependencies && fiber.dependencies.firstContext;
    while (dep) {
      const value = dep.memoizedValue;
      if (value && value.environment && typeof value.environment.getStore === 'function') return value.environment;
      dep = dep.next;
    }
    const props = fiber.memoizedProps;
    const context = props && props.value;
    if (context && context.environment && typeof context.environment.getStore === 'function') return context.environment;
    return null;
  }

  function inspectFiber(group) {
    const key = fiberKey(group);
    const info = { ready: !!key, count: null, env: null, ids: [] };
    if (!key) return info;
    for (let fiber = group[key], depth = 0; fiber && depth < 50; fiber = fiber.return, depth++) {
      const props = fiber.memoizedProps;
      if (props) {
        const viewTweet = props.view && props.view.props && props.view.props.tweet;
        if (info.count == null) info.count = readTweetViews(viewTweet);
        if (info.count == null) info.count = readTweetViews(props.tweet);
        if (info.count == null && props.liveCounts && props.liveCounts.viewCount != null) {
          info.count = toCount(props.liveCounts.viewCount);
        }
        idsFromTweet(info.ids, viewTweet);
        idsFromTweet(info.ids, props.tweet);
      }
      if (!info.env) info.env = envFromFiber(fiber);
    }
    return info;
  }

  function relayRecord(src, id) {
    let record = null;
    try { record = src.get(btoa('Tweet:' + id)); } catch (err) {}
    if (record) return record;
    const recordIds = src.getRecordIDs();
    if (src !== relaySrc || recordIds.length !== relaySize) {
      relaySrc = src;
      relaySize = recordIds.length;
      relayIndex = new Map();
      for (let i = 0; i < recordIds.length; i++) {
        const item = src.get(recordIds[i]);
        if (item && item.rest_id && item.views) relayIndex.set(String(item.rest_id), item);
      }
    }
    return relayIndex.get(id) || null;
  }

  function countFromRelay(env, ids) {
    if (!env || !ids.length) return null;
    let src = null;
    try { src = env.getStore().getSource(); } catch (err) { return null; }
    for (let i = 0; i < ids.length; i++) {
      const record = relayRecord(src, ids[i]);
      if (!record) continue;
      let views = record.views || record.view_count;
      if (views && views.__ref) views = src.get(views.__ref);
      const n = views && typeof views === 'object' ? toCount(views.count) : toCount(views);
      if (n != null) return n;
    }
    return null;
  }

  function addHref(ids, href) {
    const match = /\/status\/(\d+)/.exec(href || '');
    if (match && ids.indexOf(match[1]) === -1) ids.push(match[1]);
  }

  function postRoot(group) {
    return group.closest('[data-href*="/status/"]')
      || group.closest('[data-testid="tweet"]')
      || group.closest('article')
      || group.parentElement;
  }

  function idsFromDom(group) {
    const ids = [];
    const root = postRoot(group);
    if (root && root.getAttribute) addHref(ids, root.getAttribute('data-href'));
    if (root) {
      const times = root.querySelectorAll('a[href*="/status/"] time');
      for (let i = 0; i < times.length; i++) {
        const owner = times[i].closest('[data-href*="/status/"]');
        if (owner && owner !== root) continue;
        addHref(ids, times[i].closest('a').getAttribute('href'));
        break;
      }
    }
    if (!ids.length && !group.closest('[data-href*="/status/"]')) addHref(ids, location.pathname);
    return ids;
  }

  function isHidden(el) {
    const style = getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return true;
    const rect = el.getBoundingClientRect();
    return rect.width < 2 || rect.height < 2;
  }

  function hasVisibleNative(group) {
    const icons = group.querySelectorAll('use[href*="chart"], a[href*="/analytics"], [data-testid="analytics"]');
    for (let i = 0; i < icons.length; i++) {
      if (icons[i].closest('[data-x-views]')) continue;
      const host = icons[i].closest('button, a') || icons[i];
      if (!isHidden(host)) return true;
    }
    const controls = group.querySelectorAll('button, a');
    for (let i = 0; i < controls.length; i++) {
      if (controls[i].closest('[data-x-views]')) continue;
      const label = controls[i].getAttribute('aria-label') || '';
      if (VIEW_LABEL.test(label) && /\d/.test(label) && !isHidden(controls[i])) return true;
    }
    return false;
  }

  function hasViewsSummary(group) {
    const root = postRoot(group);
    if (!root) return false;
    const links = root.querySelectorAll('a');
    for (let i = 0; i < links.length; i++) {
      const link = links[i];
      if (link.closest('[role="group"]') || link.closest('[data-x-views]')) continue;
      const owner = link.closest('[data-href*="/status/"]');
      const rootHref = root.getAttribute && root.getAttribute('data-href');
      if (owner && rootHref && owner.getAttribute('data-href') !== rootHref) continue;
      const text = (link.textContent || '').replace(/\s+/g, '');
      if (text.length > 24) continue;
      if (/^[\d.,]+(?:\.\d+)?(?:[KMB]|万|萬|亿|億)?(?:次)?(?:views?|浏览|观看|查看|閲覧|表示|조회수?)$/i.test(text)) return true;
    }
    return false;
  }

  function isEngagement(group) {
    return !!(group.querySelector('[data-engagement-action="reply"], [data-testid="reply"]'));
  }

  function writeCount(root, text) {
    const visual = root.querySelector('.x-animated-count-visual');
    if (visual) {
      visual.textContent = text;
      return;
    }
    const box = root.querySelector('[data-testid="app-text-transition-container"]');
    if (box) {
      let node = box;
      while (node.firstElementChild) node = node.firstElementChild;
      node.textContent = text;
      return;
    }
    const leaves = root.querySelectorAll('span');
    for (let i = leaves.length - 1; i >= 0; i--) {
      if (!leaves[i].children.length && /\d/.test(leaves[i].textContent || '')) {
        leaves[i].textContent = text;
        return;
      }
    }
    const span = document.createElement('span');
    span.textContent = text;
    span.style.paddingInlineStart = '4px';
    (root.querySelector('button, a') || root).appendChild(span);
  }

  function setIcon(svg) {
    if (document.getElementById('icon-bar-chart')) {
      let use = svg.querySelector('use');
      if (!use) {
        svg.replaceChildren();
        use = document.createElementNS(SVG_NS, 'use');
        svg.appendChild(use);
      }
      use.setAttribute('href', '#icon-bar-chart');
      return;
    }
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'currentColor');
    svg.replaceChildren();
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', VIEWS_ICON);
    svg.appendChild(path);
  }

  function slotOf(group, selector) {
    const el = group.querySelector(selector);
    if (!el) return null;
    let node = el;
    while (node.parentElement && node.parentElement !== group) node = node.parentElement;
    return node.parentElement === group ? node : null;
  }

  function placeAfter(group) {
    const names = ['downvote', 'undownvote', 'like', 'unlike'];
    let after = null;
    for (const child of group.children) {
      if (child.hasAttribute('data-x-views')) continue;
      const action = child.getAttribute('data-engagement-action');
      const match = names.indexOf(action) !== -1 || names.some((name) => child.querySelector('[data-testid="' + name + '"]'));
      if (match) after = child;
    }
    if (after) return after.nextSibling;
    const bookmark = slotOf(group, '[data-engagement-action="bookmark"], [data-testid="bookmark"]');
    return bookmark || null;
  }

  function render(group, id, n) {
    const label = exactLabel(n);
    const text = formatCount(n);
    const existing = group.querySelector(':scope > [data-x-views]');
    if (existing && existing.dataset.xViews === id && existing.dataset.count === String(n)) return;
    if (existing && existing.dataset.xViews === id) {
      writeCount(existing, text);
      existing.dataset.count = String(n);
      const control = existing.querySelector('button, a') || existing;
      control.setAttribute('aria-label', label);
      control.title = label;
      return;
    }
    if (existing) existing.remove();

    const reply = slotOf(group, '[data-engagement-action="reply"], [data-testid="reply"]') || group.firstElementChild;
    if (!reply) return;
    const box = reply.cloneNode(true);
    writeCount(box, text);
    const nodes = box.querySelectorAll('*');
    for (let i = 0; i < nodes.length; i++) {
      if (nodes[i].namespaceURI === SVG_NS) continue;
      nodes[i].removeAttribute('id');
      nodes[i].removeAttribute('data-testid');
      nodes[i].removeAttribute('aria-expanded');
      nodes[i].removeAttribute('aria-haspopup');
      nodes[i].removeAttribute('aria-pressed');
      if (nodes[i].tagName === 'A') nodes[i].removeAttribute('href');
    }
    const svg = box.querySelector('svg');
    if (svg) setIcon(svg);
    box.removeAttribute('id');
    box.setAttribute('data-x-views', id);
    box.dataset.xViews = id;
    box.dataset.count = String(n);
    if (box.hasAttribute('data-engagement-action')) box.setAttribute('data-engagement-action', 'views');
    const control = box.querySelector('button, a') || box;
    if (control.tagName === 'A') control.removeAttribute('href');
    control.setAttribute('aria-label', label);
    control.title = label;
    control.tabIndex = -1;
    box.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
    }, true);
    group.insertBefore(box, placeAfter(group));
  }

  function lookup(group) {
    const fiber = inspectFiber(group);
    const ids = fiber.ids.slice();
    const domIds = idsFromDom(group);
    for (let i = 0; i < domIds.length; i++) if (ids.indexOf(domIds[i]) === -1) ids.push(domIds[i]);
    if (fiber.count != null) return { count: fiber.count, id: ids[0] || '0', waiting: false };
    const relayed = countFromRelay(fiber.env, ids);
    if (relayed != null) return { count: relayed, id: ids[0] || '0', waiting: false };
    for (let i = 0; i < ids.length; i++) {
      if (counts.has(ids[i])) return { count: counts.get(ids[i]), id: ids[i], waiting: false };
    }
    const labeled = viewsFromLabel(group.getAttribute('aria-label'));
    if (labeled != null) return { count: labeled, id: ids[0] || '0', waiting: false };
    return { count: null, id: ids[0] || '', waiting: !fiber.ready };
  }

  function pass() {
    let waiting = false;
    const groups = document.querySelectorAll('[role="group"]');
    for (let i = 0; i < groups.length; i++) {
      const group = groups[i];
      try {
        if (!isEngagement(group)) continue;
        const mine = group.querySelector(':scope > [data-x-views]');
        if (hasVisibleNative(group) || hasViewsSummary(group)) {
          if (mine) mine.remove();
          continue;
        }
        const found = lookup(group);
        if (found.waiting) waiting = true;
        if (found.count == null) continue;
        render(group, found.id, found.count);
      } catch (err) {}
    }
    if (!waiting) retries = 0;
    else if (++retries < 40) schedule(500);
  }

  function schedule(delay) {
    if (queued) return;
    queued = true;
    setTimeout(() => {
      queued = false;
      pass();
    }, delay == null ? 80 : delay);
  }

  function watch() {
    const root = document.documentElement;
    if (!root) return;
    new MutationObserver(() => schedule(80)).observe(root, { childList: true, subtree: true });
    document.addEventListener('x-views-scan', () => pass(), true);
    schedule(0);
  }

  if (document.documentElement) watch();
  else document.addEventListener('DOMContentLoaded', watch, { once: true });
})();
