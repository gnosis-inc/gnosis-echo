/**
 * 担当者の顔のアイコンを、画面で出せる data URL にする（画面は外の画像を読めない決まりなので main が取る）。
 * 取りに行くのは GitHub の画像の置き場だけで、ログインの情報は送らない。取れない人は avatar を外す（画面は頭文字の丸を出す）
 */
const HOST = 'avatars.githubusercontent.com';
const MAX_BYTES = 100_000;
/** 一度に取る人数の上限。前にいる人から取る */
const MAX_PEOPLE = 40;

const cache = new Map<string, string>();

async function load(url: string, fetchImpl: typeof fetch): Promise<string | null> {
  const hit = cache.get(url);
  if (hit) return hit;
  const u = URL.parse(url);
  if (!u || u.protocol !== 'https:' || u.host !== HOST) return null;
  try {
    const res = await fetchImpl(u, { redirect: 'error', signal: AbortSignal.timeout(3000) });
    const type = (res.headers.get('content-type') ?? '').split(';')[0]!.trim();
    if (!res.ok || !/^image\/(png|jpeg|gif|webp)$/.test(type)) return null;
    const bytes = Buffer.from(await res.arrayBuffer());
    if (bytes.length > MAX_BYTES) return null;
    const data = `data:${type};base64,${bytes.toString('base64')}`;
    cache.set(url, data);
    return data;
  } catch {
    return null;
  }
}

export async function withAvatarData<T extends { avatar?: string }>(people: T[], fetchImpl: typeof fetch = fetch): Promise<T[]> {
  return Promise.all(
    people.map(async (p, i) => {
      const { avatar, ...rest } = p;
      const data = avatar && i < MAX_PEOPLE ? await load(avatar, fetchImpl) : null;
      return { ...rest, ...(data ? { avatar: data } : {}) } as T;
    }),
  );
}
