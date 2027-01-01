/** 設定 → 結果の保存先の入力欄。形の正しさは main（core の ResultPlace）が確かめる */
import { t } from './i18n.js';

export type ResultsKind = 'echo' | 'gcs' | 's3' | 'azure';
type Place = { kind: ResultsKind; workspace?: string; bucket?: string; region?: string; endpoint?: string; container?: string; folder?: string };
export type ResultsDraft = {
  kind: ResultsKind | '';
  workspace: string;
  bucket: string;
  region: string;
  endpoint: string;
  container: string;
  folder: string;
  json: string;
  accessKeyId: string;
  secretAccessKey: string;
  sas: string;
  photos: boolean;
};

export const RESULT_KINDS: Array<{ kind: ResultsKind; label: string }> = [
  { kind: 'echo', label: t('echo の公式') },
  { kind: 'gcs', label: 'Google Cloud Storage' },
  { kind: 's3', label: 'Amazon S3' },
  { kind: 'azure', label: 'Azure Blob Storage' },
];

/** 今の場所を欄へ。鍵は画面に戻さない */
export function draftOf(v: { place?: Place; photos: boolean } | null): ResultsDraft {
  const p = v?.place;
  return {
    kind: p?.kind ?? '',
    workspace: p?.workspace ?? '',
    bucket: p?.bucket ?? '',
    region: p?.region ?? '',
    endpoint: p?.endpoint ?? '',
    container: p?.container ?? '',
    folder: p?.folder ?? '',
    json: '',
    accessKeyId: '',
    secretAccessKey: '',
    sas: '',
    photos: v?.photos ?? true,
  };
}

const PLACE = { echo: ['workspace'], gcs: ['bucket', 'folder'], s3: ['bucket', 'region', 'endpoint', 'folder'], azure: ['container', 'folder'] } as const;
const KEY = { echo: [], gcs: ['json'], s3: ['accessKeyId', 'secretAccessKey'], azure: ['sas'] } as const;
const OPTIONAL = ['folder', 'endpoint'];

const pick = (d: ResultsDraft, names: readonly (keyof ResultsDraft)[]) =>
  Object.fromEntries(names.map((n) => [n, String(d[n]).trim()]).filter(([, v]) => v));

export const placeOf = (d: ResultsDraft) => ({ kind: d.kind, ...(d.kind ? pick(d, PLACE[d.kind]) : {}) });
export const keyOf = (d: ResultsDraft) => ({ kind: d.kind, ...(d.kind ? pick(d, KEY[d.kind]) : {}) });
/** 要る欄が埋まったか */
export const ready = (d: ResultsDraft): boolean => !!d.kind && [...PLACE[d.kind], ...KEY[d.kind]].every((n) => OPTIONAL.includes(n) || String(d[n]).trim() !== '');
/** 保存済みの場所から書き換えている途中か（鍵を入れ始めたときも）。写真の可否だけの違いは数えない */
export const editing = (d: ResultsDraft, v: Parameters<typeof draftOf>[0]): boolean => JSON.stringify({ ...d, photos: true }) !== JSON.stringify({ ...draftOf(v), photos: true });
