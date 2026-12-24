/**
 * 起動のいちばん最初に、画面の言語を決めて環境変数 GNOSIS_ECHO_LANG に書く（main/index.ts の最初の import）。
 * core の文はモジュールを読んだときの言語で決まり、子のランナー・CLI も同じ環境変数を見るので、ほかの import より先に置く。
 * ここでは core を読まない（読むと先に core の文が日本語で決まってしまう）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { app } from 'electron';
import { isLanguageSetting, preferredLanguages, resolveLang } from './language.ts';

function savedSetting(): unknown {
  try {
    return (JSON.parse(fs.readFileSync(path.join(app.getPath('userData'), 'settings.json'), 'utf8')) as { language?: unknown }).language;
  } catch {
    return undefined;
  }
}

/** 「OS に合わせる」ときに見る言語の並び。起動の --lang があればそれが先 */
export const systemLanguages = (): string[] => preferredLanguages(app.commandLine.getSwitchValue('lang'), app.getPreferredSystemLanguages());

const saved = savedSetting();
process.env.GNOSIS_ECHO_LANG = resolveLang(isLanguageSetting(saved) ? saved : undefined, systemLanguages());
