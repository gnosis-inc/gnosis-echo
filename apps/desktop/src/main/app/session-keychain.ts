import path from 'node:path';
import { app } from 'electron';
import { currentEdition, EDITION_ENV, prepareSessionKey, setKeyringFrom } from '@gnosis-echo/core';
import { isDevEdition } from './app-name.ts';

// 版（配布版 / 開発版）を決めて、子のランナー・CLI にも同じ置き場とキーチェーンを使わせる（core の edition.ts）。
// 入れたアプリは自分の名前だけで決める（ほかの echo から起動されて受け継いだ値は使わない）
process.env[EDITION_ENV] = app.isPackaged ? (isDevEdition(app) ? 'dev' : 'release') : currentEdition();

// 配布版の本体（app.asar）には node_modules が無く、キーチェーンの部品はランナーの隣にある
if (app.isPackaged) setKeyringFrom(path.join(process.resourcesPath, 'runner', 'cli.cjs'));

// ログイン状態の保存を OS のキーチェーンの鍵で暗号化する（core の session-crypt）。ここでは読むだけの設定にする。
// 鍵を作るのは、単一起動の権利を取ったあとの配布版の本体だけ（index.ts）。開発起動は作らない
// （開発版の Electron が作った鍵は配布版から読めず、配布版が平文で書き続けるため）。
// 子のランナー・同梱の CLI はこの設定を受け継ぐ。ほかのモジュールが保存を読む前に動くよう、index.ts の先頭で読み込む
prepareSessionKey(false);
