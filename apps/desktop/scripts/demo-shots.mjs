// 本物の renderer を screens.mjs と同じモックで開き、デモの中身を入れて撮る。LP（lp-shots.mjs）と紹介記事（article-shots.mjs）が使う。
//
// ブラウザの中のページは、アプリでは native の view が描く。ここでは renderer が知らせてきた場所（browserBounds）に
// デモのページをその大きさで描いて重ねる。要るもの: ffmpeg（録画の見本を作る）。webp にするなら cwebp
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { UA, mock, serve } from './screens.mjs';

const { chromium } = createRequire(new URL('../../../packages/runner/package.json', import.meta.url))('playwright');
/** できあがりの幅（比率は 16:10） */
const WIDTH = 1600;

/** 左の欄とタイトルバーを除いた本文だけを撮る */
const shootMain = async (page) => {
  const { x, y } = await page.evaluate(() => ({ x: document.querySelector('.echo-pet-home').getBoundingClientRect().left, y: document.querySelector('header').getBoundingClientRect().bottom }));
  const { width, height } = page.viewportSize();
  return page.screenshot({ clip: { x: x + 1, y, width: width - x - 1, height: height - y } });
};

/** 後ろを左上、手前を右下にずらして 1 枚にする（後ろの題の列が左に残る幅） */
const stack = (back, front) => {
  const img = (body, at) => `<img src="data:image/png;base64,${body.toString('base64')}" style="${at}">`;
  return `<style>body{margin:0;background:#dfe4f1}img{position:absolute;width:68%;border-radius:10px;box-shadow:0 18px 50px -12px #1b243f73,0 0 0 1px #1b243f24}</style>${img(back, 'left:2.5%;top:4%')}${img(front, 'right:2.5%;bottom:4%')}`;
};

const png = async (browser, html, size) => {
  const page = await browser.newPage({ viewport: size, deviceScaleFactor: 2 });
  await page.setContent(html);
  const body = await page.screenshot();
  await page.close();
  return body;
};

/** 結果の録画を sec の所で止める。位置だけ変わって前のコマが写ることがあるので、そのコマが描かれるまで待つ */
export const stopVideo = (page, sec) => page.locator('.rplayer video').evaluate((v, sec) => new Promise((done) => {
  const drawn = (_now, frame) => (Math.abs(frame.mediaTime - sec) < 0.2 ? done() : v.requestVideoFrameCallback(drawn));
  v.pause();
  v.requestVideoFrameCallback(drawn);
  v.currentTime = sec;
}), sec);

/** テストの結果に出る録画の見本（渡した画面を 1.5 秒ずつ）。base64 の webm */
function record(dir, images) {
  const list = images.map((body, i) => {
    const file = path.join(dir, `${i}.png`);
    writeFileSync(file, body);
    return file;
  });
  const file = path.join(dir, 'video.webm');
  execFileSync('ffmpeg', ['-v', 'error', '-y', ...list.flatMap((f) => ['-loop', '1', '-t', '1.5', '-i', f]), '-filter_complex', `concat=n=${list.length},scale=1280:800,format=yuv420p`, '-r', '10', '-c:v', 'libvpx-vp9', '-b:v', '2M', file]);
  return readFileSync(file).toString('base64');
}

/**
 * 場面を 1600×1000 で撮って out に書く（同じ名前は上書き）。
 * - scenes: { name, width（撮るときの窓の幅。狭いほど字が大きい）, run(page), page（中に映すページの html を返す）, chat, pet, tools（会話・ペット・道具の窓の大きさや場所）, back, values（その場面だけの返り値） }
 * - pages(lang): デモのページの html（名前 → html）。写しにして demo に渡す
 * - film: 録画の見本に使うページの名前（順に。録画を写さないなら省く）
 * - demo(lang, shots, video): window.echo の返り値
 * - file(name, lang): できあがりのファイル名。.webp なら cwebp で縮める
 */
export async function shoot({ out, langs, scenes, pages, film, demo, now, file: fileName }) {
  const server = await serve();
  const browser = await chromium.launch();
  const tmp = mkdtempSync(path.join(tmpdir(), 'demo-shots-'));
  const errors = [];
  mkdirSync(out, { recursive: true });
  try {
    for (const lang of langs) {
      const size = { width: 1280, height: 800 };
      const images = {};
      for (const [key, html] of Object.entries(pages(lang))) images[key] = await png(browser, html, size);
      const shots = Object.fromEntries(Object.entries(images).map(([key, body]) => [key, `data:image/png;base64,${body.toString('base64')}`]));
      const values = demo(lang, shots, film ? record(tmp, film.map((key) => images[key])) : '');
      await Promise.all(scenes.map(async (scene) => {
        const height = (scene.width * 10) / 16;
        const page = await browser.newPage({ viewport: { width: scene.width, height }, deviceScaleFactor: WIDTH / scene.width, userAgent: UA.mac, locale: lang === 'ja' ? 'ja-JP' : 'en-US', timezoneId: 'Asia/Tokyo' });
        page.setDefaultTimeout(15_000);
        page.on('pageerror', (e) => errors.push(`${scene.name}/${lang}: ${e.message}`));
        page.on('console', (m) => m.type() === 'error' && errors.push(`${scene.name}/${lang}: ${m.text()}`));
        await page.clock.setFixedTime(new Date(now));
        await page.addInitScript(mock, { values: { ...values, ...scene.values?.(values) }, props: { lang } });
        await page.addInitScript(({ shots, chat, pet, tools }) => {
          const echo = window.echo;
          window.echo = new Proxy(echo, { get: (target, name) => {
            if (name === 'browserBounds') return (rect) => { window.__page = rect; };
            if (name === 'loadScreenshot') return async (_run, _test, file) => shots[file] ?? null;
            if (name === 'loadResult') return async () => {
              const v = await target.loadResult();
              return { ...v, video: Uint8Array.from(atob(v.video), (c) => c.charCodeAt(0)) };
            };
            return target[name];
          } });
          if (pet) localStorage.setItem('echo.petPlace', JSON.stringify(pet));
          if (tools) localStorage.setItem('echo.toolWindow', JSON.stringify({ ...tools, spot: null }));
          if (!chat) return;
          localStorage.setItem('echo.petOpen', '1');
          localStorage.setItem('echo.petSize', JSON.stringify(chat));
        }, { shots, chat: scene.chat, pet: scene.pet, tools: scene.tools });
        await page.goto(`http://127.0.0.1:${server.address().port}/`);
        await page.waitForLoadState('networkidle');
        await page.addStyleTag({ content: '*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}' });
        // 左上の信号機は macOS が描くので、モックには出ない。同じ所に描く
        await page.evaluate(() => {
          const h = document.querySelector('header').getBoundingClientRect().height;
          const lights = document.createElement('div');
          lights.style.cssText = `position:fixed;z-index:9;left:13px;top:${h / 2 - 6}px;display:flex;gap:8px`;
          lights.innerHTML = ['#ff5f57', '#febc2e', '#28c840'].map((c) => `<i style="width:12px;height:12px;border-radius:50%;background:${c}"></i>`).join('');
          document.body.append(lights);
        });
        let back;
        if (scene.back) {
          await scene.back(page);
          await page.waitForTimeout(300);
          back = await shootMain(page);
          // 録画の高さは窓の高さで決まる。低い窓にして、再生の帯まで入れる
          await page.setViewportSize({ width: scene.width, height: 470 });
        }
        await scene.run(page);
        await page.waitForTimeout(500);
        if (scene.page) {
          const rect = await page.evaluate(() => window.__page);
          const body = await png(browser, scene.page(lang), { width: Math.round(rect.width), height: Math.round(rect.height) });
          await page.evaluate(async ({ rect, src }) => {
            const img = new Image();
            img.src = src;
            img.style.cssText = `position:fixed;z-index:1;left:${rect.x}px;top:${rect.y}px;width:${rect.width}px;height:${rect.height}px`;
            document.body.append(img);
            await img.decode();
          }, { rect, src: `data:image/png;base64,${body.toString('base64')}` });
        }
        const file = path.join(tmp, `${scene.name}.${lang}.png`);
        await page.mouse.move(0, 0);
        const shot = back ? await shootMain(page) : await page.screenshot();
        writeFileSync(file, back ? await png(browser, stack(back, shot), { width: WIDTH / 2, height: (WIDTH / 2) * 10 / 16 }) : shot);
        const to = path.join(out, fileName(scene.name, lang));
        if (to.endsWith('.webp')) execFileSync('cwebp', ['-quiet', '-q', '86', '-m', '6', '-sharp_yuv', file, '-o', to]);
        else copyFileSync(file, to);
        await page.close();
      }));
    }
  } finally {
    await browser.close();
    server.close();
    rmSync(tmp, { recursive: true, force: true });
  }
  if (errors.length) {
    console.error(`ページのエラー:\n${errors.map((e) => `  ${e}`).join('\n')}`);
    process.exit(1);
  }
  console.log(`${scenes.length * langs.length} 枚撮った → ${out}`);
}
