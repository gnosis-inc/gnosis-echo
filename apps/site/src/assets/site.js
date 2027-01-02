// gnosis-echo.com の動き。JS が無くても、ダウンロードのボタンは /dl/latest/<種類> から今の版を落とせる。
(() => {
  'use strict';

  const store = {
    get(k) { try { return localStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch { /* 保存できなくても動く */ } },
  };

  // 英語のページは /en/ の下（<html lang="en">）。検索の索引と、ここで出す文言を言語で選ぶ
  const en = document.documentElement.lang === 'en';
  const base = en ? '/en/' : '/';
  const T = en
    ? {
        locale: 'en-US',
        published: (d) => ` · Released ${d}`,
        shareTitle: 'Download echo',
        copied: 'Copied. Open it in the browser on your computer.',
        noResults: 'No results. Try other words, or ask on GitHub.',
      }
    : {
        locale: 'ja-JP',
        published: (d) => ` · ${d} 公開`,
        shareTitle: 'echo をダウンロード',
        copied: 'コピーしました。PC のブラウザで開いてください。',
        noResults: '見つかりませんでした。言いかえて探すか、GitHub で質問してください。',
      };

  // ---- ペット（トップの右下・できることの案内役）---------------------------------
  // 右下のペットは JS があるときだけ出す。押すと案内が開き、Esc・×・ペットをもう一度押すと閉じる（ページを読みながら開いておける）。案内役は画面に入ったら 1 回だけ動く
  const pet = document.querySelector('[data-pet]');
  if (pet) {
    const toggle = pet.querySelector('[data-pet-toggle]');
    const panel = pet.querySelector('.pet-panel');
    const setOpen = (open, focus = true) => {
      panel.hidden = !open;
      toggle.setAttribute('aria-expanded', String(open));
      toggle.classList.toggle('pet-idle', !open);
      toggle.classList.toggle('pet-happy', open);
      if (!focus) return;
      if (open) panel.querySelector('input')?.focus();
      else toggle.focus({ preventScroll: true });
    };
    toggle.addEventListener('click', () => setOpen(panel.hidden));
    pet.querySelectorAll('[data-pet-close]').forEach((b) => b.addEventListener('click', () => setOpen(false, b.tagName === 'BUTTON')));
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !panel.hidden) setOpen(false); });
    pet.hidden = false;
  }
  if ('IntersectionObserver' in window) {
    const seen = new IntersectionObserver((entries) => {
      for (const e of entries) if (e.isIntersecting) { e.target.classList.add('awake'); seen.unobserve(e.target); }
    }, { threshold: 0.6 });
    document.querySelectorAll('.lp-guide').forEach((g) => seen.observe(g));
  }

  // ---- 端末と OS ------------------------------------------------------------
  const ua = navigator.userAgent;
  const uaPlatform = navigator.userAgentData?.platform ?? navigator.platform ?? '';
  // iPad は Mac の UA を名乗るので、タッチ点の数でも見分ける
  const isMobile =
    navigator.userAgentData?.mobile === true ||
    /iPhone|iPod|Android|Mobile/i.test(ua) ||
    (/Mac/i.test(uaPlatform) && navigator.maxTouchPoints > 1);
  if (isMobile) document.documentElement.dataset.device = 'mobile';

  const detectedOs = /Win/i.test(uaPlatform) || /Windows/i.test(ua) ? 'win' : 'mac';
  let os = store.get('echo-os') ?? detectedOs;
  // ダウンロード欄に無い OS（その OS の配布物をまだ置いていない）なら、ある方を出す
  const tabOs = [...document.querySelectorAll('[data-os-tab]')].map((b) => b.dataset.osTab);
  if (tabOs.length && !tabOs.includes(os)) os = tabOs[0];

  function applyOs(next, remember) {
    os = next;
    if (remember) store.set('echo-os', next);
    document.querySelectorAll('[data-os-tab]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.osTab === os)));
    document.querySelectorAll('[data-os-panel]').forEach((p) => { p.hidden = p.dataset.osPanel !== os; });
    document.querySelectorAll('.os-block').forEach((p) => { p.hidden = p.dataset.os !== os; });
  }
  document.querySelectorAll('[data-os-tab]').forEach((b) => b.addEventListener('click', () => applyOs(b.dataset.osTab, true)));
  document.querySelectorAll('[role=tablist]').forEach((list) =>
    list.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      const tabs = [...list.querySelectorAll('[role=tab]')];
      const i = tabs.indexOf(document.activeElement);
      if (i < 0) return;
      const next = tabs[(i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
      next.focus();
      next.click();
    }),
  );
  applyOs(os, false);

  // ---- 今の版 ----------------------------------------------------------------
  // ボタンの行き先は /dl/latest/<種類>（Worker が今の版のファイルへ転送する）なので JS が無くても落とせる。
  // ここでは版・公開日・大きさを /api/release から足すだけ
  const mb = (bytes) => `${Math.round(bytes / 1024 / 1024)} MB`;
  const dl = document.querySelector('[data-download]');
  if (dl) {
    fetch('/api/release', { headers: { accept: 'application/json' } })
      .then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
      .then((rel) => {
        const version = dl.querySelector('[data-release-version]');
        if (version && rel.version) version.textContent = `v${rel.version}`;
        const date = dl.querySelector('[data-release-date]');
        if (date && rel.releaseDate) {
          date.textContent = T.published(new Date(rel.releaseDate).toLocaleDateString(T.locale));
        }
        for (const [kind, asset] of Object.entries(rel.assets ?? {})) {
          dl.querySelectorAll(`[data-size-for="${kind}"]`).forEach((s) => { s.textContent = mb(asset.size); });
        }
      })
      .catch(() => {
        // 取れなくてもボタンはそのまま使える（版と大きさが出ないだけ）
      });
  }

  // ---- Google Analytics ------------------------------------------------------
  // 本番の build だけ <html data-ga-id> に測定 ID が入る。無ければ何も読まない・送らない
  const gaId = document.documentElement.dataset.gaId;
  const track = (name, params) => window.gtag?.('event', name, params);
  // echo の中では計測を読み込まない（echo が送信を止めるので、コンソールに失敗が並ぶだけになる）
  if (gaId && !window.__gnosisEcho) {
    window.dataLayer = window.dataLayer || [];
    window.gtag = function gtag() { window.dataLayer.push(arguments); };
    window.gtag('js', new Date());
    window.gtag('config', gaId, { allow_google_signals: false, allow_ad_personalization_signals: false });
    const s = document.createElement('script');
    s.async = true;
    s.src = `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(gaId)}`;
    document.head.append(s);
  }

  // ダウンロードのクリック。direct はファイルそのもの（/dl/）へ飛んだか（Release ページへ飛んだ昔の形と区別する）
  document.querySelectorAll('[data-asset]').forEach((a) =>
    a.addEventListener('click', () =>
      track('download_click', {
        os: a.closest('[data-os-card]')?.dataset.osCard ?? a.dataset.osPanel ?? os,
        asset: a.dataset.asset,
        version: document.querySelector('[data-release-version]')?.textContent ?? '',
        direct: /\/dl\//.test(a.href),
      }),
    ),
  );
  // サーバー版の先行登録へ進んだ数（登録まで済んだかは Clerk の Waitlist で見る）
  document.querySelector('[data-waitlist]')?.addEventListener('click', () => track('waitlist_click'));

  // ---- スマホ：PC に送る ----------------------------------------------------
  const status = document.querySelector('[data-copy-status]');
  const pageUrl = location.origin + base;
  document.querySelector('[data-share]')?.addEventListener('click', async () => {
    if (navigator.share) {
      try { await navigator.share({ title: T.shareTitle, url: pageUrl }); } catch { /* 閉じただけ */ }
    } else {
      copyLink();
    }
  });
  document.querySelector('[data-copy-link]')?.addEventListener('click', copyLink);
  async function copyLink() {
    try {
      await navigator.clipboard.writeText(pageUrl);
      if (status) status.textContent = T.copied;
    } catch {
      if (status) status.textContent = pageUrl;
    }
  }

  // ---- ヘルプ検索 ------------------------------------------------------------
  // 上の帯・トップの「使い方を探す」・ペットの案内に同じ検索欄がある。索引は 1 回だけ読む
  let index = null;

  const norm = (s) => s.normalize('NFKC').toLowerCase();
  async function loadIndex() {
    if (index) return index;
    const r = await fetch(`${base}search-index.json`);
    index = (await r.json()).map((d) => ({
      ...d,
      hay: norm([d.title, d.description, d.keywords.join(' '), d.text].join(' ')),
      head: norm([d.title, d.keywords.join(' ')].join(' ')),
    }));
    return index;
  }

  const boxes = [...document.querySelectorAll('[data-search]')];
  boxes.forEach((box) => {
    const input = box.querySelector('input');
    const list = box.querySelector('.search-results');
    let items = [];
    let active = -1;

    function score(d, words) {
      let s = 0;
      for (const w of words) {
        if (!d.hay.includes(w)) return 0;
        s += d.head.includes(w) ? 10 : 1;
      }
      return s;
    }

    function render() {
      list.replaceChildren();
      if (!input.value.trim()) { close(); return; }
      if (!items.length) {
        const li = document.createElement('li');
        li.className = 'search-empty';
        li.textContent = T.noResults;
        list.append(li);
      }
      items.forEach((d, i) => {
        const li = document.createElement('li');
        li.id = `${list.id}-${i}`;
        li.setAttribute('role', 'option');
        li.setAttribute('aria-selected', String(i === active));
        const a = document.createElement('a');
        a.href = d.url;
        a.textContent = d.title;
        const sub = document.createElement('span');
        sub.textContent = d.section + (d.description ? ` · ${d.description}` : '');
        a.append(sub);
        li.append(a);
        list.append(li);
      });
      list.hidden = false;
      input.setAttribute('aria-expanded', 'true');
      if (active >= 0) input.setAttribute('aria-activedescendant', `${list.id}-${active}`);
      else input.removeAttribute('aria-activedescendant');
    }
    function close() {
      list.hidden = true;
      input.setAttribute('aria-expanded', 'false');
      input.removeAttribute('aria-activedescendant');
    }

    input.addEventListener('focus', () => { loadIndex().catch(() => {}); });
    input.addEventListener('input', async () => {
      const words = norm(input.value).split(/\s+/).filter(Boolean);
      const docs = await loadIndex().catch(() => []);
      items = docs
        .map((d) => ({ d, s: score(d, words) }))
        .filter((x) => x.s > 0)
        .sort((a, b) => b.s - a.s)
        .slice(0, 8)
        .map((x) => x.d);
      active = items.length ? 0 : -1;
      render();
    });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        if (!items.length) return;
        e.preventDefault();
        active = (active + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length;
        render();
      } else if (e.key === 'Enter' && items[active]) {
        e.preventDefault();
        location.href = items[active].url;
      } else if (e.key === 'Escape') {
        close();
        input.blur();
      }
    });
    document.addEventListener('click', (e) => { if (!box.contains(e.target)) close(); });
    if (box !== boxes[0]) return;
    document.addEventListener('keydown', (e) => {
      if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target;
      if (t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      e.preventDefault();
      input.focus();
    });
  });
})();

// ---- はじめるページ（/start/）--------------------------------------------------
// つないだかどうかは、アプリが echo:setup（{ repo, ai, account } の真偽だけ）で知らせる。届くまではボタンを出さない
// （ふつうのブラウザ・知らせを送らない古い版では、設定の場所の文字が残る）
(() => {
  'use strict';
  if (window.__gnosisEcho) document.documentElement.dataset.inEcho = '';
  const root = document.querySelector('[data-start]');
  if (!root) return;
  const connect = new Map([...root.querySelectorAll('[data-change]')].map((a) => [a, a.textContent]));
  window.addEventListener('echo:setup', (e) => {
    root.querySelectorAll('[data-start-where]').forEach((x) => { x.hidden = true; });
    root.querySelectorAll('[data-start-link], [data-start-mark]').forEach((x) => { x.hidden = false; });
    root.querySelectorAll('[data-start-row]').forEach((row) => {
      const done = e.detail?.[row.dataset.startRow] === true;
      const link = row.querySelector('[data-start-link]');
      row.classList.toggle('done', done);
      row.querySelector('[data-start-done]').hidden = !done;
      link.textContent = done ? link.dataset.change : connect.get(link);
    });
  });
})();

// ---- 試すページ（/try/）--------------------------------------------------------
// どこにも送らない。ログインは書いてある ID・パスワードと比べ、ログイン中の印は localStorage に置く
// （echo のブラウザがセッションとして保存・復元するのを試せるように）
(() => {
  'use strict';

  const fill = (tpl, vars) => tpl.replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? ''));
  const show = (el, text) => { if (!el) return; el.textContent = text; el.hidden = false; };

  // 別窓の側: 色を選んだら開いた側へ伝えて閉じる
  document.querySelectorAll('[data-try-pick]').forEach((b) =>
    b.addEventListener('click', () => {
      window.opener?.postMessage({ echoTryColor: b.dataset.tryPick }, location.origin);
      window.close();
    }),
  );

  const root = document.querySelector('[data-try]');
  if (!root) return;
  const store = {
    get(k) { try { return localStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch { /* 保存できなくても動く */ } },
  };

  // 一度に一つの体験だけを表示する。フォーム中のパスワード欄を隠し、
  // echo がフォームの送信をログインとして保存しないようにする。
  // JS が動かない場合は全節をそのまま読める。
  const sections = [...root.querySelectorAll('.try-sec')];
  const showSection = () => {
    const selected = sections.find((s) => `#${s.id}` === location.hash) ?? sections.find((s) => s.id === 'form');
    for (const section of sections) section.hidden = section !== selected;
    root.querySelectorAll('.try-toc a').forEach((a) => {
      if (a.hash === `#${selected.id}`) a.setAttribute('aria-current', 'step');
      else a.removeAttribute('aria-current');
    });
    if (location.hash === `#${selected.id}`) selected.scrollIntoView({ block: 'start' });
  };
  window.addEventListener('hashchange', showSection);
  showSection();

  // ログイン
  const login = root.querySelector('[data-try-login]');
  const signed = root.querySelector('[data-try-signed]');
  const renderLogin = () => {
    const user = store.get('echo-try-user');
    login.hidden = !!user;
    signed.hidden = !user;
    if (user) root.querySelector('[data-try-who]').textContent = fill(login.dataset.signedIn, { id: user });
  };
  login.addEventListener('submit', (e) => {
    e.preventDefault();
    const f = new FormData(login);
    const ok = f.get('username') === login.dataset.id && f.get('password') === login.dataset.password;
    root.querySelector('[data-try-wrong]').hidden = ok;
    if (!ok) return;
    store.set('echo-try-user', login.dataset.id);
    login.reset();
    renderLogin();
  });
  root.querySelector('[data-try-logout]').addEventListener('click', () => { store.set('echo-try-user', null); renderLogin(); });
  renderLogin();

  // フォーム
  const form = root.querySelector('[data-try-form]');
  const result = root.querySelector('[data-try-result]');
  const invalid = root.querySelector('[data-try-invalid]');
  form.addEventListener('invalid', () => { invalid.hidden = false; result.hidden = true; }, true);
  form.addEventListener('input', () => { invalid.hidden = true; result.hidden = true; });
  form.addEventListener('change', () => { result.hidden = true; });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const values = new FormData(form);
    invalid.hidden = true;
    root.querySelector('[data-try-sent]').textContent = fill(form.dataset.sent, { name: values.get('name'), plan: values.get('plan') });
    result.hidden = false;
    result.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  });
  root.querySelector('[data-try-reset]').addEventListener('click', () => {
    form.reset();
    result.hidden = true;
    invalid.hidden = true;
    form.elements.name.focus();
  });

  // ファイル
  const file = root.querySelector('[data-try-file]');
  file.addEventListener('change', () => {
    const f = file.files?.[0];
    if (!f) return;
    const size = f.size < 1024 ? `${f.size} B` : f.size < 1024 ** 2 ? `${(f.size / 1024).toFixed(1)} KB` : `${(f.size / 1024 ** 2).toFixed(1)} MB`;
    show(root.querySelector('[data-try-picked]'), fill(file.dataset.picked, { name: f.name, size }));
  });

  // ドラッグ＆ドロップ
  const board = root.querySelector('[data-try-board]');
  const done = board.querySelector('[data-try-col="done"]');
  const count = root.querySelector('[data-try-count]');
  board.querySelectorAll('[data-try-card]').forEach((c) =>
    c.addEventListener('dragstart', (e) => {
      e.dataTransfer.setData('text/plain', c.dataset.tryCard);
      e.dataTransfer.effectAllowed = 'move';
    }),
  );
  board.querySelectorAll('[data-try-col]').forEach((col) => {
    col.addEventListener('dragover', (e) => { e.preventDefault(); col.classList.add('over'); });
    col.addEventListener('dragleave', () => col.classList.remove('over'));
    col.addEventListener('drop', (e) => {
      e.preventDefault();
      col.classList.remove('over');
      const card = board.querySelector(`[data-try-card="${CSS.escape(e.dataTransfer.getData('text/plain'))}"]`);
      if (!card) return;
      col.append(card);
      count.textContent = fill(board.dataset.count, { n: done.querySelectorAll('[data-try-card]').length });
    });
  });

  // 別窓
  const color = root.querySelector('[data-try-color]');
  root.querySelector('[data-try-popup]').addEventListener('click', (e) => {
    window.open(e.currentTarget.dataset.tryPopup, 'echo-try-popup', 'popup,width=420,height=320');
  });
  window.addEventListener('message', (e) => {
    if (e.origin !== location.origin || typeof e.data?.echoTryColor !== 'string') return;
    show(color, fill(color.dataset.picked, { c: e.data.echoTryColor }));
  });

  // 通信
  const list = root.querySelector('[data-try-items]');
  const failed = root.querySelector('[data-try-failed]');
  root.querySelectorAll('[data-try-load]').forEach((b) =>
    b.addEventListener('click', async () => {
      failed.hidden = true;
      list.replaceChildren();
      try {
        const res = await fetch(b.dataset.tryLoad, { cache: 'no-store' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const { items } = await res.json();
        list.replaceChildren(...items.map((it) => Object.assign(document.createElement('li'), { textContent: `#${it.id} ${it.name}` })));
      } catch (err) {
        show(failed, fill(b.dataset.failed ?? '{s}', { s: err instanceof Error ? err.message : String(err) }));
      }
    }),
  );
})();
