import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { parseAndroidSource, mobileAria, mobileControls, mobileName, mobileRole, fingerprintSource, similarScreens } from '../dist/index.js';

// 本物の Android 16 エミュレータの設定アプリから取った getPageSource（使う属性だけに絞った）
const fixture = (name) => fs.readFileSync(path.join(import.meta.dirname, 'fixtures', 'android', name), 'utf8');

test('押せる行の名前は中の文字から合成する（設定のトップ）', () => {
  const root = parseAndroidSource(fixture('settings-home.xml'));
  const aria = mobileAria(root);
  assert.match(aria, /^- button "Search Settings"$/m);
  assert.match(aria, /^ {2}- button "Network & internet Mobile, Wi‑Fi, hotspot"$/m);
  // 行の中の文字は行の名前に入ったので、別の行として出さない
  assert.doesNotMatch(aria, /- text "Network & internet"/);
  const controls = mobileControls(root);
  const net = controls.find((c) => c.name.startsWith('Network & internet'));
  assert.equal(net.role, 'button');
  // 行そのものに id も文字も無いので、中の最初の文字で探す（押すと座標で行に届く）
  assert.equal(net.selector, 'android=new UiSelector().text("Network & internet")');
  assert.deepEqual(net.box, { x: 0, y: 632, w: 1080, h: 206 });
  // 画面に 1 つだけの id があれば id を使う
  assert.equal(controls.find((c) => c.name === 'Search Settings').selector, 'android=new UiSelector().resourceId("com.android.settings:id/search_action_bar")');
});

test('説明（content-desc）のあるアイコンのボタンは説明で探す', () => {
  const controls = mobileControls(parseAndroidSource(fixture('settings-location.xml')));
  assert.deepEqual(
    controls.find((c) => c.name === 'Navigate up'),
    { role: 'button', name: 'Navigate up', selector: 'android=new UiSelector().description("Navigate up")', box: controls.find((c) => c.name === 'Navigate up').box },
  );
});

test('指紋は Web と同じ fingerprintSource に乗り、別の画面は似ていない', () => {
  const home = mobileAria(parseAndroidSource(fixture('settings-home.xml')));
  const loc = mobileAria(parseAndroidSource(fixture('settings-location.xml')));
  const a = { path: '.Settings', source: fingerprintSource('.Settings', home) };
  const b = { path: '.Settings', source: fingerprintSource('.Settings', loc) };
  assert.ok(a.source.split('\n').length > 5);
  assert.equal(similarScreens(a, a), true);
  assert.equal(similarScreens(a, b), false);
});

const xml = (body) => `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?><hierarchy class="hierarchy" width="1080" height="2400">${body}</hierarchy>`;

test('入力欄の値は名前にも行にも出さない（伏せ字の欄も）', () => {
  const root = parseAndroidSource(
    xml(`<android.widget.EditText class="android.widget.EditText" text="hunter2" password="true" resource-id="app:id/pw" clickable="true" bounds="[0,0][10,10]"/>
         <android.widget.EditText class="android.widget.EditText" text="taro@example.com" content-desc="メールアドレス" clickable="true" bounds="[0,10][10,20]"/>`),
  );
  const aria = mobileAria(root);
  assert.doesNotMatch(aria, /hunter2|taro@example\.com/);
  assert.match(aria, /- textbox "メールアドレス"/);
  const controls = mobileControls(root);
  assert.equal(controls[0].selector, 'android=new UiSelector().resourceId("app:id/pw")');
  assert.doesNotMatch(JSON.stringify(controls), /hunter2|taro@example\.com/);
});

test('見えていない要素は落とし、押せない・切り替えの状態を行に付ける', () => {
  const root = parseAndroidSource(
    xml(`<android.widget.Button class="android.widget.Button" text="隠れた" displayed="false" clickable="true"><android.widget.Button class="android.widget.Button" text="隠れた子" clickable="true"/></android.widget.Button>
         <android.widget.Switch class="android.widget.Switch" text="通知" checkable="true" checked="true" clickable="true"/>
         <android.widget.Button class="android.widget.Button" text="送信" enabled="false" clickable="true"/>
         <android.widget.TextView class="android.widget.TextView" text="設定" heading="true"/>`),
  );
  const aria = mobileAria(root);
  assert.doesNotMatch(aria, /隠れた/);
  assert.match(aria, /- switch "通知" \[checked=true\]/);
  assert.match(aria, /- button "送信" \[disabled\]/);
  assert.match(aria, /- heading "設定"/);
  // 押せない要素は操作の候補に入れない
  assert.deepEqual(mobileControls(root).map((c) => c.name), ['通知']);
});

test('文字の実体参照を戻し、名前も手がかりも無い要素はクラスと並び順で探す', () => {
  const root = parseAndroidSource(
    xml(`<android.view.View class="android.view.View" text="A &amp; B &#x1F600;" clickable="true"/>
         <android.view.View class="android.view.View" clickable="false"/>
         <android.view.View class="android.view.View" clickable="true"/>`),
  );
  const [first, , third] = root.children;
  assert.equal(mobileName(first), 'A & B 😀');
  assert.equal(mobileRole(first), 'button');
  assert.equal(mobileRole(root.children[1]), null);
  assert.equal(mobileName(third), '');
  // instance は役割の無い要素も含めた木の順で数える（UiSelector と同じ）
  assert.equal(mobileControls(root)[1].selector, 'android=new UiSelector().className("android.view.View").instance(2)');
});

test('読めない入力は空の木', () => {
  assert.equal(parseAndroidSource('').children.length, 0);
  assert.equal(mobileAria(parseAndroidSource('not xml')), '');
});

test('password 属性のある要素は、クラスに関係なく値を出さない', () => {
  const root = parseAndroidSource(
    xml(`<com.example.SecretField class="com.example.SecretField" text="example-secret" password="true" clickable="true"/>
         <android.view.ViewGroup class="android.view.ViewGroup" clickable="true"><com.example.SecretLabel class="com.example.SecretLabel" text="example-secret" password="true"/><android.widget.TextView class="android.widget.TextView" text="表示"/></android.view.ViewGroup>`),
  );
  const all = mobileAria(root) + JSON.stringify(mobileControls(root));
  assert.doesNotMatch(all, /example-secret/);
  assert.equal(mobileName(root.children[1]), '表示');
});

test('子の説明から作った名前は description で探す', () => {
  const root = parseAndroidSource(
    xml(`<android.view.ViewGroup class="android.view.ViewGroup" clickable="true"><android.widget.ImageView class="android.widget.ImageView" content-desc="設定"/></android.view.ViewGroup>`),
  );
  const [c] = mobileControls(root);
  assert.equal(c.name, '設定');
  assert.equal(c.selector, 'android=new UiSelector().description("設定")');
});

test('同じ文字・id の要素は並び順の番号で区別する', () => {
  const root = parseAndroidSource(
    xml(`<android.widget.Button class="android.widget.Button" resource-id="app:id/del" text="削除" clickable="true"/>
         <android.widget.Button class="android.widget.Button" resource-id="app:id/del" text="削除" clickable="true"/>
         <android.widget.Button class="android.widget.Button" resource-id="app:id/del" text="名前を変える" clickable="true"/>`),
  );
  assert.deepEqual(mobileControls(root).map((c) => c.selector), [
    'android=new UiSelector().resourceId("app:id/del").instance(0)',
    'android=new UiSelector().resourceId("app:id/del").instance(1)',
    // 文字が画面に 1 つだけなら番号より文字を使う
    'android=new UiSelector().text("名前を変える")',
  ]);
});

test('見出しの付いた入力欄の値も出さない', () => {
  const root = parseAndroidSource(xml(`<android.widget.EditText class="android.widget.EditText" text="private-value" heading="true"/>`));
  assert.doesNotMatch(mobileAria(root) + JSON.stringify(mobileControls(root)), /private-value/);
});

test('入力欄の値と同じ文字のボタンは、入力欄も数えて番号を付ける', () => {
  const root = parseAndroidSource(
    xml(`<android.widget.EditText class="android.widget.EditText" text="保存" clickable="true"/>
         <android.widget.Button class="android.widget.Button" text="保存" clickable="true"/>`),
  );
  const button = mobileControls(root).find((c) => c.role === 'button');
  assert.equal(button.selector, 'android=new UiSelector().text("保存").instance(1)');
});

test('見出しを兼ねるボタン・入力欄は操作の候補に残す', () => {
  const root = parseAndroidSource(
    xml(`<android.widget.Button class="android.widget.Button" text="詳細を開く" heading="true" clickable="true"/>
         <android.widget.EditText class="android.widget.EditText" content-desc="件名" heading="true" clickable="true"/>`),
  );
  assert.deepEqual(mobileControls(root).map((c) => `${c.role} ${c.name}`), ['button 詳細を開く', 'textbox 件名']);
});
