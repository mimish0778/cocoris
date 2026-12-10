/**
 * 徒歩経路の取得。地図に「道なり」の線を描くために使う。
 *
 * 1. openrouteservice（VITE_ORS_TOKEN があるとき）
 * 2. FOSSGIS の OSRM 徒歩プロファイル（鍵不要。routing.openstreetmap.de）
 * 3. どちらも失敗したら null を返し、呼び出し側は直線を出したままにする
 *
 * 以前は ORS の鍵が無い／ORS が失敗すると必ず直線になっていた。鍵を設定し忘れた
 * デプロイや、ORS の上限超過・障害でも道なりの経路が出るよう、鍵不要の経路にも落とす。
 */

const ORS_TOKEN: string | undefined = import.meta.env.VITE_ORS_TOKEN;

export const HAS_ORS_TOKEN = Boolean(ORS_TOKEN);

export type RouteProvider = 'ors' | 'osrm';

export interface WalkingRoute {
  feature: GeoJSON.Feature<GeoJSON.LineString>;
  meters: number;
  minutes: number;
  provider: RouteProvider;
}

/** 地図の帰属表示に足す文言（経路の出典） */
export const ROUTE_ATTRIBUTION =
  '｜経路: ' +
  (ORS_TOKEN ? '<a href="https://openrouteservice.org/">openrouteservice</a> / ' : '') +
  '<a href="https://routing.openstreetmap.de/">FOSSGIS OSRM</a> © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';

type LngLat = { lng: number; lat: number };

export async function fetchWalkingRoute(
  from: LngLat,
  to: LngLat,
  signal?: AbortSignal,
): Promise<WalkingRoute | null> {
  if (ORS_TOKEN) {
    try {
      return await fetchOrs(from, to, ORS_TOKEN, signal);
    } catch (e) {
      if (signal?.aborted) return null;
      console.warn('[routing] openrouteservice failed, falling back to OSRM', e);
    }
  }
  try {
    return await fetchOsrm(from, to, signal);
  } catch (e) {
    if (!signal?.aborted) console.error('[routing] OSRM failed, showing straight line', e);
    return null;
  }
}

async function fetchOrs(from: LngLat, to: LngLat, token: string, signal?: AbortSignal): Promise<WalkingRoute> {
  // openrouteservice は api.heigit.org への統合を告知しているが、実測時点で
  // /v2/directions/foot-walking/geojson は 404 だった（旧URLは正常応答）。
  const r = await fetch('https://api.openrouteservice.org/v2/directions/foot-walking/geojson', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8', Authorization: token },
    // ORS は [経度, 緯度] の順
    body: JSON.stringify({ coordinates: [[from.lng, from.lat], [to.lng, to.lat]] }),
    signal,
  });
  if (!r.ok) throw new Error(`ORS HTTP ${r.status}: ${await r.text().catch(() => '')}`);
  const geojson = (await r.json()) as OrsResponse;
  const feature = geojson.features?.[0];
  const summary = feature?.properties?.summary;
  if (!feature || !summary) throw new Error('ORS: no route in response');
  return {
    feature: { type: 'Feature', geometry: feature.geometry, properties: {} },
    meters: Math.round(summary.distance),
    minutes: Math.max(1, Math.round(summary.duration / 60)),
    provider: 'ors',
  };
}

async function fetchOsrm(from: LngLat, to: LngLat, signal?: AbortSignal): Promise<WalkingRoute> {
  // OSRM の URL 中のプロファイル名は無視され、サーバ（routed-foot）で徒歩が決まる
  const coords = `${from.lng},${from.lat};${to.lng},${to.lat}`;
  const url =
    `https://routing.openstreetmap.de/routed-foot/route/v1/foot/${coords}` +
    '?overview=full&geometries=geojson&alternatives=false&steps=false';
  const r = await fetch(url, { signal });
  if (!r.ok) throw new Error(`OSRM HTTP ${r.status}`);
  const json = (await r.json()) as OsrmResponse;
  const route = json.routes?.[0];
  if (json.code !== 'Ok' || !route) throw new Error(`OSRM: ${json.code} ${json.message ?? ''}`);
  return {
    feature: { type: 'Feature', geometry: route.geometry, properties: {} },
    meters: Math.round(route.distance),
    minutes: Math.max(1, Math.round(route.duration / 60)),
    provider: 'osrm',
  };
}

/** openrouteservice /v2/directions/{profile}/geojson のレスポンス形（使う分だけ） */
interface OrsResponse {
  features?: {
    type: 'Feature';
    geometry: GeoJSON.LineString;
    properties: { summary?: { distance: number; duration: number } };
  }[];
}

/** OSRM /route/v1 のレスポンス形（使う分だけ） */
interface OsrmResponse {
  code: string;
  message?: string;
  routes?: { geometry: GeoJSON.LineString; distance: number; duration: number }[];
}

/** 直線（フォールバック）は点線、道なりは実線 */
export const DASH_STRAIGHT = [2, 1.6];
export const DASH_SOLID = [1, 0];
