import review from './review.ts';
// main の英語の辞書。まとまりごとにファイルを分け、ここで 1 つにまとめる（同じ見出しは同じ英語にする）
import app from './app.ts';
import chat from './chat.ts';
import jobs from './jobs.ts';

export const MAIN_PARTS: Record<string, Record<string, string>> = { app, chat, jobs, review };
