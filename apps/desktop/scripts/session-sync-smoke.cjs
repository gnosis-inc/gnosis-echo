// node apps/desktop/scripts/session-sync-smoke.cjs
// 実際のElectronとBrowserHostで、Cookie反映の失敗・閉じるとの競合・ログアウト保存を検証する。
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const { buildSync } = require('esbuild');
const root = path.resolve(__dirname, '../../..');
const dir = fs.mkdtempSync(path.join(root, 'node_modules/.cache/session-sync-'));
const bundle = path.join(dir, 'smoke.cjs');
try {
  buildSync({ stdin: { contents: `
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {app, BrowserWindow} = require('electron');
const {BrowserPanes} = require('./apps/desktop/src/main/browser/browser-panes.ts');
const {BrowserHost, sessionHostsForSync} = require('./apps/desktop/src/main/browser/browser-host.ts');
const {applySessionState, sessionSecretSource, withSessionState, invalidateSessionState} = require('./apps/desktop/src/main/browser/session-sync.ts');
const {readStorageState, writeStorageState, cookiesToElectron} = require('@gnosis-echo/core');
const dir = ${JSON.stringify(dir)};
app.setPath('userData', path.join(dir, 'profile'));
app.disableHardwareAcceleration();
const cookie = value => ({name:'SID', value, domain:'mail.example.test', path:'/', expires:-1, httpOnly:true, secure:true, sameSite:'Lax'});
const patch = new Map([['mail.example.test', [cookie('new')]]]);
const deferred = () => { let resolve; const promise = new Promise(r => resolve=r); return {promise, resolve}; };
const hosts = [];
let win;
const value = async h => (await h.ses.cookies.get({})).find(c => c.name==='SID')?.value;
async function make(name, share=true, existingFile) {
  console.log('session-sync smoke: opening', name);
  const file = existingFile || path.join(dir, name+'.json');
  if (!existingFile) writeStorageState(file, {cookies:[cookie('old')], origins:[]});
  const preload = path.join(dir, 'preload.cjs'); fs.writeFileSync(preload, '');
  const panes = new BrowserPanes({win:()=>win, preload, emitState:()=>{}, emitPane:()=>{}, emitHistory:()=>{}, log:()=>{}, syncSessionLogout:()=>share});
  await panes.a.open({projectRoot:dir, projectKey:name, baseUrl:'about:blank', url:'about:blank', storagePath:file, account:'default', device:'pc', common:true});
  const h = panes.a.host; hosts.push(h);
  console.log('session-sync smoke: opened', name);
  return {h, file, panes};
}
function receive(file, targets, write = s => writeStorageState(file,s)) {
  return applySessionState({file, read:()=>readStorageState(file) || {cookies:[],origins:[]}, write, hosts:()=>targets}, patch);
}
async function run() {
  win = new BrowserWindow({show:false});
  // 反映途中で閉じても古い状態を書き戻さない。同時に開いたセッションも受信後を読む。
  {
    const {h,file} = await make('close');
    const entered=deferred(), release=deferred();
    const set=h.ses.cookies.set.bind(h.ses.cookies);
    h.ses.cookies.set=async c=>{if(c.value==='new'){entered.resolve();await release.promise;}return set(c);};
    const received=receive(file,[h]); await entered.promise; console.log('session-sync smoke: receiving');
    const close=h.close(); const opening=make('opening',true,file);
    assert.equal(readStorageState(file).cookies[0].value,'old');
    release.resolve(); await Promise.all([received,close]); console.log('session-sync smoke: closed');
    const {h:opened}=await opening;
    assert.equal(readStorageState(file).cookies[0].value,'new');
    assert.equal(await value(opened),'new'); await opened.close();
  }
  // 一覧から外した後、保存待ちで閉じている実物も受信対象に残す。
  for (const how of ['closeSession','closeCommon']) {
    const {h,file,panes}=await make('removed-'+how);
    const entered=deferred(), release=deferred();
    const held=withSessionState(file,async()=>{entered.resolve();await release.promise;}); await entered.promise;
    const received=applySessionState({file,read:()=>readStorageState(file),write:s=>writeStorageState(file,s),hosts:()=>sessionHostsForSync(file,panes.everyHost())},patch);
    const closing=how==='closeSession'?panes.a.closeSession('common:default@pc'):panes.a.closeCommon();
    assert.equal(panes.everyHost().includes(h),false);
    assert.deepEqual(sessionHostsForSync(file,panes.everyHost()),[h]);
    assert.deepEqual(sessionHostsForSync(file+'.other',panes.everyHost()),[]);
    release.resolve(); await Promise.all([held,received,closing]);
    assert.equal(readStorageState(file).cookies[0].value,'new');
    assert.deepEqual(sessionHostsForSync(file,panes.everyHost()),[]);
  }
  // 削除失敗・追加失敗・ファイル保存失敗は、メモリと保存を以前の正常な状態に戻す。
  for(const failure of ['remove','set','save']) {
    const {h,file}=await make(failure);
    const cookies=h.ses.cookies;
    const remove=cookies.remove.bind(cookies), set=cookies.set.bind(cookies);
    let fail=true;
    if(failure==='remove')cookies.remove=async(...args)=>{if(fail){fail=false;throw Error('remove');}return remove(...args);};
    if(failure==='set')cookies.set=async c=>{if(c.value==='new')throw Error('set');return set(c);};
    await assert.rejects(receive(file,[h],failure==='save'?()=>{throw Error('save');}:undefined));
    assert.equal(await value(h),'old'); await h.flushState();
    assert.equal(readStorageState(file).cookies[0].value,'old');
    cookies.remove=remove; cookies.set=set; await h.close();
  }
  // 復元も失敗した場合は、不完全なメモリを保存で確定しない。
  {
    const {h,file}=await make('rollback');
    h.ses.cookies.set=async()=>{throw Error('set');};
    await assert.rejects(receive(file,[h])); await h.flushState(); await h.close();
    assert.equal(readStorageState(file).cookies[0].value,'old');
  }
  // 後のセッションが失敗した場合も、先に反映したセッションを復元する。
  {
    const {h:a,file}=await make('first'); const {h:b}=await make('second',true,file);
    const set=b.ses.cookies.set.bind(b.ses.cookies);
    b.ses.cookies.set=async c=>{if(c.value==='new')throw Error('set');return set(c);};
    await assert.rejects(receive(file,[a,b]));
    assert.equal(await value(a),'old');assert.equal(await value(b),'old');
    await Promise.all([a.close(),b.close()]);
    assert.equal(readStorageState(file).cookies[0].value,'old');
  }
  for(const share of [true,false]) {
    const {h,file}=await make('logout-'+share,share);
    const src=sessionSecretSource({read:()=>readStorageState(file), apply:()=>{}}); src.read();
    await h.ses.cookies.remove('https://mail.example.test/','SID'); await h.flushState();
    assert.equal(readStorageState(file).cookies.length,share?0:1);
    if(share) {
      assert.deepEqual(src.read(),{});
      await h.ses.cookies.set(cookiesToElectron([cookie('new')])[0]); await h.flushState();
      assert.equal(src.read()['d:mail.example.test'].cookies[0].value,'new');
    }
    await h.close();
  }
  // 保存キューで待っている間に新しいログインが保存されたら、古い受信内容を当てない。
  {
    const {h,file}=await make('local-change'); const expected=readStorageState(file);
    await h.ses.cookies.set(cookiesToElectron([cookie('local-change')])[0]);
    const entered=deferred(), release=deferred(); const exp=h.exportState.bind(h);
    h.exportState=async()=>{entered.resolve();await release.promise;return exp();};
    const saving=h.flushState(); await entered.promise;
    const received=applySessionState({file,read:()=>readStorageState(file),write:s=>writeStorageState(file,s),hosts:()=>[h]},patch,expected);
    const rejected=assert.rejects(received,/次の同期/); release.resolve(); await Promise.all([saving,rejected]);
    assert.equal(await value(h),'local-change'); assert.equal(readStorageState(file).cookies[0].value,'local-change'); await h.close();
  }
  // Cookie変更後の800msの保存待ちでも、ログイン・ログアウトを受信で消さない。
  for(const logout of [false,true]) {
    const {h,file}=await make('unsaved-'+logout);
    if(logout)await h.ses.cookies.remove('https://mail.example.test/','SID');
    else await h.ses.cookies.set(cookiesToElectron([cookie('local-login')])[0]);
    assert.equal(readStorageState(file).cookies[0].value,'old');
    await assert.rejects(receive(file,[h]),/次の同期/);
    assert.equal(await value(h),logout?undefined:'local-login');
    assert.equal(readStorageState(file).cookies[0].value,'old');
    await h.flushState();
    assert.equal(readStorageState(file).cookies[0]?.value,logout?undefined:'local-login');
    await h.close();
  }
  // 受信中の「ログイン状態を消す」が、届いた状態の保存で取り消されない。
  {
    const {h,file}=await make('clear'); const entered=deferred(), release=deferred();
    const set=h.ses.cookies.set.bind(h.ses.cookies);
    h.ses.cookies.set=async c=>{if(c.value==='new'){entered.resolve();await release.promise;}return set(c);};
    const received=receive(file,[h]); await entered.promise;
    const cleared=withSessionState(file,async()=>{invalidateSessionState(file);await h.closeForSessionSync();fs.rmSync(file);});
    release.resolve(); await Promise.all([received,cleared]); assert.equal(fs.existsSync(file),false);
  }
  // 読めない保存は、共有中でも空のログアウトとして上書きしない。
  {
    const file=path.join(dir,'unreadable.json'); fs.writeFileSync(file,'not a saved session');
    const {h}=await make('unreadable',true,file); await h.flushState(); await h.close();
    assert.equal(fs.readFileSync(file,'utf8'),'not a saved session');
  }
  // 保存のCookieをElectronへ復元できなかった場合も、空のログアウトを保存しない。
  {
    const file=path.join(dir,'invalid-cookie.json');
    const state={cookies:[{...cookie('old'),domain:'['}],origins:[]}; writeStorageState(file,state);
    const {h}=await make('invalid-cookie',true,file); await h.flushState(); await h.close();
    assert.deepEqual(readStorageState(file),state);
  }
  // ページの応答を待っていても、Cookie復元後は別端末の受信を止めない。
  {
    const file=path.join(dir,'page-wait.json'); writeStorageState(file,{cookies:[cookie('old')],origins:[]});
    const entered=deferred(), release=deferred();
    const h=new BrowserHost({win:()=>win,preload:path.join(dir,'preload.cjs'),emitState:()=>{},emitHistory:()=>{},log:()=>{}});
    h.go=async()=>{entered.resolve();await release.promise;};
    const opening=h.open({projectRoot:dir,projectKey:'page-wait',baseUrl:'about:blank',storagePath:file,account:'default',device:'pc',common:true});
    await entered.promise; await receive(file,[h]);
    assert.equal(readStorageState(file).cookies[0].value,'new');
    release.resolve(); await opening; await h.close();
  }
  // ページのIndexedDBが永久待ちでも保存・他のセッション・受信が進み、遅い応答が受信結果を上書きしない。
  const server=require('node:http').createServer((req,res)=>res.end('<!doctype html><title>storage test</title>'));
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  try {
    const origin='http://127.0.0.1:'+server.address().port;
    for(const share of [true,false]) {
      const {h,file}=await make('idb-wait-'+share,share);
      const {h:peer}=await make('idb-peer-'+share,share,file);
      await h.go(origin);
      const wc=h.active.view.webContents;
      await wc.executeJavaScript('globalThis.savedDatabases=indexedDB.databases; indexedDB.databases=()=>new Promise(r=>{globalThis.finishDatabases=r;}); void 0');
      const previous={origin,localStorage:[],indexedDB:[{name:'keep',version:1,stores:[]}]};
      h.storage={...h.storage,origins:[previous]}; peer.storage={...peer.storage,origins:[previous]}; writeStorageState(file,h.storage);
      const entered=deferred(); const execute=wc.executeJavaScript.bind(wc);
      wc.executeJavaScript=(script,...args)=>{if(script.includes('await indexedDB.databases()'))entered.resolve();return execute(script,...args);};
      const saving=h.flushState(); await entered.promise;
      const peerSaving=peer.flushState();
      const received=receive(file,[h,peer]);
      let timer;
      try {
        await Promise.race([Promise.all([saving,peerSaving,received]),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('storage export held the shared queue')),8000);})]);
      } finally {clearTimeout(timer);}
      assert.equal(readStorageState(file).cookies[0].value,'new');
      assert.deepEqual(readStorageState(file).origins,[previous]);
      await wc.executeJavaScript('finishDatabases([]); indexedDB.databases=savedDatabases; void 0');
      await new Promise(resolve=>setImmediate(resolve));
      assert.equal(readStorageState(file).cookies[0].value,'new');
      assert.deepEqual(readStorageState(file).origins,[previous]);
      await Promise.all([h.close(),peer.close()]);
    }
    // 保存後のログイン確認も、読取だけを打ち切る。遅い返事で古い状態を保存・成功扱いにしない。
    for(const kind of ['password','handed']) {
      const {h,file}=await make('login-wait-'+kind);
      await h.go(origin);
      const wc=h.active.view.webContents;
      const entered=deferred(), release=deferred();
      const execute=wc.executeJavaScript.bind(wc), isolated=wc.executeJavaScriptInIsolatedWorld.bind(wc);
      let confirmed=false;
      const waiting={resolve:()=>{confirmed=true;}}; h.loginWait=waiting;
      if(kind==='password')wc.executeJavaScript=(script,...args)=>{
        if(script.includes('input[type=password]')){entered.resolve();return release.promise;}
        return execute(script,...args);
      };
      else {
        h.autoLogin='handed';h.handedAt={tab:h.active,step:{action:'fill',selector:'#code',describe:'code'},seen:false};
        wc.executeJavaScriptInIsolatedWorld=()=>{entered.resolve();return release.promise;};
      }
      const saving=h.flushState(); await entered.promise;
      const received=receive(file,[h]); let timer;
      try {
        await Promise.race([Promise.all([saving,received]),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('login check held the shared queue')),8000);})]);
      } finally {clearTimeout(timer);}
      release.resolve(false); await new Promise(resolve=>setImmediate(resolve));
      assert.equal(confirmed,false);assert.equal(h.loginWait,waiting);
      assert.equal(readStorageState(file).cookies[0].value,'new');
      wc.executeJavaScript=execute;wc.executeJavaScriptInIsolatedWorld=isolated;
      h.loginWait=null;h.autoLogin=null;h.handedAt=null;await h.close();
    }
  } finally {await new Promise(resolve=>server.close(resolve));}
  console.log('session-sync smoke: 21 scenarios passed');
}
app.whenReady().then(run).then(()=>app.exit(0)).catch(error=>{console.error(error);app.exit(1);});
`, resolveDir: root, loader: 'js' }, outfile: bundle, bundle: true, platform: 'node', format: 'cjs', external: ['electron', '@napi-rs/keyring'], logLevel: 'warning' });
  const env = { ...process.env, GNOSIS_ECHO_SESSION_KEY: require('node:crypto').randomBytes(32).toString('base64') };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.GNOSIS_ECHO_SESSION_KEYCHAIN;
  const child = spawnSync(require('electron'), [bundle], { cwd: root, env, stdio: 'inherit', timeout: 60_000, killSignal: 'SIGKILL' });
  if (child.error) throw child.error;
  process.exitCode = child.status ?? 1;
} finally { fs.rmSync(dir, { recursive: true, force: true }); }
