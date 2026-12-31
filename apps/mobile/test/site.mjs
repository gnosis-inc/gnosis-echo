// ページの操作を確かめる試験サイト。手元のブラウザ（verify-page.mjs）とアプリ（native.mjs）で同じものを使う
import http from 'node:http';
const html = (title, body) => `<!doctype html><html lang="ja"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><style>body{font:16px system-ui;margin:16px}input,button,select{font:inherit;min-height:40px}.cover{position:fixed;inset:0;background:#0006;color:white}.hide{position:absolute;opacity:0;width:1px;height:1px}</style>${body}</html>`;
const LOGIN = html('ログイン', `<h1>ログイン</h1>
<form id="f"><label>メール<input type="email" name="mail" required></label><label>合言葉<input type="password" name="pass"></label>
<label><input type="checkbox" class="hide" id="keep"><span>ログインを保つ</span></label><button>ログイン</button></form>
<p role="alert" id="e"></p><a href="/lab">試験の部品</a>
<script>f.onsubmit=e=>{e.preventDefault();setTimeout(()=>{if(f.pass.value==='himitsu')location.href='/home?keep='+keep.checked;else document.getElementById('e').textContent='メールか合言葉が違います'},400)}</script>`);
const HOME = html('ホーム', `<h1>ようこそ</h1><p id="q"></p><script>q.textContent='保つ: '+new URLSearchParams(location.search).get('keep')</script><a href="/lab">試験の部品</a>`);
const lab = other => html('試験の部品', `<h1>試験の部品</h1><ul id="log"></ul>
<button id="plain">ふつうのボタン</button><button disabled>使えないボタン</button>
<div id="touch" role="button" tabindex="0">指だけのボタン</div>
<a href="/home?keep=blank" target="_blank">別の窓で開く</a>
<button id="ask">消す</button><button id="copy">写す</button><button id="win">窓を開く</button>
<label>色<select id="color"><option>赤</option><option>青</option></select></label>
<label>日付<input type="date" id="date"></label>
<label>検索<input id="search"></label>
<div contenteditable aria-label="本文" id="body" style="border:1px solid;min-height:40px"></div>
<label>React 風<input id="ctl"></label>
<my-card></my-card>
<iframe title="同じサイト" src="/inner" height="90"></iframe>
<iframe title="別のサイト" src="${other}/inner" height="90"></iframe>
<a href="https://www.jcb.co.jp/">カードの会社</a> <a href="/jump">転送でカードの会社</a>
<button id="open">確認を開く</button><dialog id="d"><p>保存しますか</p><button id="yes">保存する</button></dialog>
<div style="height:1600px"></div><button id="far">いちばん下</button>
<script>
const say=s=>{const li=document.createElement('li');li.textContent=s;log.append(li)};
plain.onclick=e=>say('押した trusted='+e.isTrusted);
touch.addEventListener('touchstart',e=>e.preventDefault());touch.addEventListener('touchend',()=>say('指を離した'));touch.onclick=()=>say('指のあとの click');
ask.onclick=()=>say('答え: '+confirm('本当に消しますか'));
copy.onclick=()=>navigator.clipboard?navigator.clipboard.writeText('x').then(()=>say('写せた'),e=>say('写せない '+e.name)):say('写せない なし');
win.onclick=()=>{if(!window.open('/home?keep=popup'))say('窓が開かない')};
color.onchange=()=>say('色 '+color.value);date.onchange=()=>say('日付 '+date.value);
search.onkeydown=e=>{if(e.key==='Enter')say('検索 '+search.value)};
body.oninput=()=>say('本文 '+body.innerText.trim());
{let v='';ctl.oninput=e=>{v=ctl.value.toUpperCase();ctl.value=v}}
customElements.define('my-card',class extends HTMLElement{constructor(){super();const r=this.attachShadow({mode:'open'});r.innerHTML='<button>影の中</button>';r.querySelector('button').onclick=()=>say('影を押した')}});
window.open_=1;document.getElementById('open').onclick=()=>d.showModal();yes.onclick=()=>{d.close();say('保存した')};far.onclick=()=>say('下を押した');
</script>`);
const INNER = html('中', `<button onclick="this.textContent='中を押した'">中のボタン</button>`);

/** port と port+1 で立てる（+1 は「別のサイト」の埋め込み用）。host: アプリから見た名前 */
export async function serve(port, host = '127.0.0.1') {
  const other = `http://${host}:${port + 1}`;
  const on = (req, res) => {
    const path = new URL(req.url, 'http://x').pathname;
    if (path === '/jump') return res.writeHead(302, { location: 'https://www.jcb.co.jp/' }).end();
    const page = { '/login': LOGIN, '/home': HOME, '/lab': lab(other), '/inner': INNER }[path];
    res.writeHead(page ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' }).end(page ?? 'なし');
  };
  const servers = [http.createServer(on), http.createServer(on)];
  await Promise.all(servers.map((s, i) => new Promise((ok, ng) => s.once('error', ng).listen(port + i, '127.0.0.1', ok))));
  return { url: `http://${host}:${port}`, close: () => servers.forEach(s => { s.closeAllConnections(); s.close(); }) };
}
