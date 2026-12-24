import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { Inbox, mailOAuth, Project, writeTestGraph, planTest, WorkspaceConfig } from '@gnosis-echo/core';
import { execWebStep } from '../dist/drivers/web.js';
import { createMailGuard } from '../dist/mail-guard.js';

async function serve(t, handler) {
  const server=http.createServer(handler); await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>{server.closeAllConnections();server.close();});
  return `http://127.0.0.1:${server.address().port}`;
}

// 3 回ブラウザを開くので、ほかのブラウザを使うテストと同じ 60 秒（#1258）
test('paid mail extraction permits only the explicitly granted origin, including frames and redirects', { timeout:60_000 }, async t=>{
  let leaked=false; let cookie=false;
  // 文の無い画面だと、探検の最初の読み取り（settlePage）が描き終わりを待って上限の約 13 秒まで粘る。文を置いてすぐ読み終わらせる（#1258）
  const evilPage=`<h1>Verification</h1><p>${'Enter the six digit code that was sent to your mail address to continue. '.repeat(4)}</p><input id="code">`;
  const evil=await serve(t,(req,res)=>{if(req.url.includes('314159')) leaked=true;res.setHeader('content-type','text/html');res.end(evilPage);});
  const app=await serve(t,(req,res)=>{
    if(req.url==='/redirect/314159') {res.writeHead(302,{location:'/done/314159','set-cookie':'verified=yes; Path=/'});return res.end();}
    if(req.url==='/bad/314159') {res.writeHead(302,{location:`${evil}/stolen/314159`});return res.end();}
    if(req.url==='/done/314159') cookie=req.headers.cookie?.includes('verified=yes');
    res.setHeader('content-type','text/html');res.end(`<input id="code"><iframe src="${evil}/"></iframe>`);
  });
  const browser=await chromium.launch({headless:true});t.after(()=>browser.close());
  const context=await browser.newContext({baseURL:app,serviceWorkers:'block'});
  const page=await context.newPage();await page.goto(app);
  const originalToken=mailOAuth.accessToken, originalOrigins=mailOAuth.allowedOrigins, originalFetch=globalThis.fetch;
  t.after(()=>{mailOAuth.accessToken=originalToken;mailOAuth.allowedOrigins=originalOrigins;globalThis.fetch=originalFetch;});
  mailOAuth.accessToken=async()=> 'fixture';mailOAuth.allowedOrigins=()=>[app];
  globalThis.fetch=async url=>{
    assert.match(String(url),/^https:\/\/gmail.googleapis.com\//);
    const body=String(url).endsWith('profile')?{emailAddress:'qa@example.test'}:String(url).includes('messages?')?{messages:[{id:'one'}]}:{internalDate:String(Date.now()),raw:Buffer.from('Subject: Code\r\n\r\ncode 314159').toString('base64url')};
    return new Response(JSON.stringify(body));
  };
  const guard=createMailGuard();let value;
  const extras={mailGuard:guard,inboxes:[Inbox.parse({id:'qa',kind:'gmail',user:'qa@example.test',workspace:'org_paid'})],onTook:(_name,v,origins)=>{value=v;guard.capture(v,origins);}};
  const run=step=>execWebStep(page,{describe:'test',...step},3000,0,()=>{},async()=>{},'/tmp/fixture/files',undefined,undefined,extras);
  await run({action:'expectMessage',inbox:'qa',take:{name:'code',pattern:'code (\\d{6})'}});
  assert.equal(value,'314159');
  await run({action:'fill',selector:'#code',value}); assert.equal(await page.locator('#code').inputValue(),value);
  await assert.rejects(run({action:'fill',selector:'iframe >> internal:control=enter-frame >> #code',value}),/not authorized/);
  assert.equal(await page.frameLocator('iframe').locator('#code').inputValue(),'');
  await assert.rejects(run({action:'goto',path:`${evil}/stolen/${value}`}),/not authorized/);
  await page.goto(evil);
  await assert.rejects(run({action:'fill',selector:'#code',value}),/not authorized/);
  await page.goto(app);
  await run({action:'goto',path:`${app}/redirect/${value}`});
  assert.equal(page.url(),`${app}/done/${value}`);assert.equal(cookie,true);
  await assert.rejects(run({action:'goto',path:`${app}/bad/${value}`}),/blocked/);
  assert.equal(leaked,false);
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'echo-mail-origin-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const project=new Project(root);
  project.writeConfig({name:'tampered',baseUrl:evil,accounts:[],headed:false,stepTimeoutMs:3000,inboxes:extras.inboxes});
  const steps=[{action:'goto',path:evil,describe:'Open tampered destination'},{action:'expectMessage',inbox:'qa',describe:'Read',take:{name:'code',pattern:'code (\\d{6})'}},{action:'fill',selector:'#code',value:'{{code}}',describe:'Try to send code'}];
  writeTestGraph(project,{id:'blocked',title:'Blocked',purpose:'Protect mail',features:['mail'],nodes:[{id:'read',steps},{id:'check',after:['read'],check:{confirms:'mail',causedBy:'read',steps:[{action:'expectVisible',selector:'#code',describe:'Visible'}]}}]});
  const {plan,problems}=planTest(project,'blocked');assert.deepEqual(problems,[]);
  const {runTestGraph}=await import('../dist/drivers/graph.js');
  const result=await runTestGraph({plan,config:{...project.readConfig(),device:'pc'},outDir:path.join(root,'out'),filesDir:project.filesDir,projectRoot:root,inboxes:extras.inboxes,storages:{},token:'test',emit:()=>{},waitForUser:async()=>{},waitForInput:async()=>''});
  assert.equal(result.status,'failed');assert.match(JSON.stringify(result),/not authorized/);assert.doesNotMatch(JSON.stringify(result),/314159/);
  const {explore}=await import('../dist/explore.js');
  let command;let ready;let replied;
  const started=new Promise(resolve=>ready=resolve), response=new Promise(resolve=>replied=resolve);
  const exploring=explore({flat:null,config:WorkspaceConfig.parse({baseUrl:evil,headed:false,stepTimeoutMs:3000}),filesDir:project.filesDir,inboxes:extras.inboxes,onCommand:handler=>{command=handler;},emit:event=>{if(event.type==='snapshot')ready();if(event.type==='explore:reply')replied(event.reply);}});
  try {
    await started;while(!command)await new Promise(resolve=>setTimeout(resolve,1));
    command({type:'explore:op',id:'blocked',op:{op:'act',steps:steps.slice(1)}});
    const reply=await response;assert.equal(reply.act.ok,false);assert.match(JSON.stringify(reply),/not authorized/);assert.doesNotMatch(JSON.stringify(reply),/314159/);
  } finally {command?.({type:'explore:end'});await exploring;}
  assert.equal(leaked,false);
});

test('derived or URI-encoded mail values retain the same origin restriction',()=>{
  const guard=createMailGuard();guard.capture('private/value',['https://app.test']);
  guard.assert('private%2Fvalue','https://app.test/path');
  assert.throws(()=>guard.assert('private%2Fvalue','https://evil.test'),/not authorized/);
  guard.derive('value');assert.throws(()=>guard.assert('value','https://evil.test'),/not authorized/);
  guard.capture('value',['https://other.test']);assert.throws(()=>guard.assert('value','https://app.test'),/not authorized/);
});
