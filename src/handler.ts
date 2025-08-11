import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, GetCommand, PutCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { randomUUID } from "crypto";

type HttpEvent = {
  headers?: Record<string, string | undefined>;
  httpMethod?: string;
  path?: string;
  resource?: string;
  requestContext?: { http?: { method?: string; path?: string } };
  queryStringParameters?: Record<string, string | undefined>;
  body?: string | null;
};

const DATA_TABLE = process.env.DATA_TABLE_NAME as string;
const CACHE_TABLE = process.env.CACHE_TABLE_NAME as string;
const CACHE_TTL_MINUTES = parseInt(process.env.CACHE_TTL_MINUTES || "30", 10);

// Permite lista de orígenes separados por coma o "*"
const ORIGINS = (process.env.ALLOWED_ORIGINS || "*")
  .split(",")
  .map(s => s.trim())
  .filter(Boolean);

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));

const planetCoords = {
  tatooine: { lat: 24, lon: 54 },
  naboo: { lat: 46, lon: 14 },
  hoth: { lat: 78, lon: -15 },
  coruscant: { lat: 40, lon: 34 },
  endor: { lat: 0, lon: -160 },
};

// ---- Tipos auxiliares ----
type PlanetKey = keyof typeof planetCoords;
function hasCoords(p: string): p is PlanetKey {
  return p in planetCoords;
}

// ---- Helpers HTTP/CORS ----
function pickCorsOrigin(reqOrigin?: string): string {
  if (!reqOrigin || ORIGINS.includes("*")) return "*";
  return ORIGINS.includes(reqOrigin) ? reqOrigin : ORIGINS[0] || "*";
}

function response(status: number, payload: unknown, reqOrigin?: string) {
  return {
    statusCode: status,
    headers: {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": pickCorsOrigin(reqOrigin),
      "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
      "Access-Control-Allow-Headers": "*",
    },
    body: JSON.stringify(payload),
  };
}

// Retry + timeout con AbortController
async function httpGetJson<T = any>(url: string, tries = 3, timeoutMs = 3000): Promise<T> {
  let lastErr: any;
  for (let i = 0; i < tries; i++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        headers: { accept: "application/json", "user-agent": "rimac-lambda/1.0" },
        signal: ctrl.signal,
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return (await res.json()) as T;
    } catch (e) {
      lastErr = e;
      await new Promise(r => setTimeout(r, 250 * (i + 1)));
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr;
}

type Coords = { lat: number; lon: number };

function normalizeFusion(
  planetInfo: any,
  meteo: any | null,
  coords: Coords
) {
  const gravityToMs2 = () => {
    const g = String(planetInfo.gravity || "");
    const match = g.match(/([\d.]+)/);
    return match ? Number(match[1]) * 9.80665 : null;
  };
  return {
    planet: planetInfo.name as string,
    climate_swapi: String(planetInfo.climate || "")
      .split(",")
      .map(s => s.trim())
      .filter(Boolean) as string[],
    population: planetInfo.population === "unknown" ? null : Number(planetInfo.population),
    gravity_m_s2: gravityToMs2(),
    weather_now: meteo?.current_weather
      ? {
          temperature_c: meteo.current_weather.temperature as number,
          windspeed_kmh: meteo.current_weather.windspeed as number,
        }
      : null,
    coords,
    fetched_at: new Date().toISOString(),
  };
}

async function getFromCache(cacheKey: string) {
  const nowSec = Math.floor(Date.now() / 1000);
  const out = await ddb.send(new GetCommand({ TableName: CACHE_TABLE, Key: { pk: cacheKey } }));
  return (out.Item && (out.Item as any).expiresAt > nowSec) ? (out.Item as any).payload : null;
}

async function putInCache(cacheKey: string, payload: unknown, minutes: number) {
  const nowSec = Math.floor(Date.now() / 1000);
  const expiresAt = nowSec + minutes * 60;
  await ddb.send(new PutCommand({ TableName: CACHE_TABLE, Item: { pk: cacheKey, payload, expiresAt } }));
}

async function storeHistory(payload: unknown, planetName: string) {
  const ts = new Date().toISOString();
  await ddb.send(new PutCommand({
    TableName: DATA_TABLE,
    Item: { pk: "FUSIONADOS", sk: ts, type: "fusion", planet: planetName, payload, createdAt: ts },
  }));
}

// ---- Handlers ----
async function handleFusionados(event: HttpEvent) {
  const origin = event.headers?.origin || event.headers?.Origin;
  const raw = (event.queryStringParameters?.planet || "tatooine").trim();
  if (!raw) return response(400, { message: "planet requerido" }, origin);
  const planet = raw.toLowerCase();
  if (!/^[a-z0-9 _-]+$/i.test(planet)) {
    return response(400, { message: "planet inválido" }, origin);
  }

  const cacheKey = `FUSION#${planet}`;
  const cached = await getFromCache(cacheKey);
  if (cached) return response(200, { source: "cache", ...cached }, origin);

  let planetInfo: any;
  try {
    const swapiUrl = `https://swapi.dev/api/planets/?search=${encodeURIComponent(planet)}`;
    const swapi = await httpGetJson<any>(swapiUrl);
    planetInfo = swapi?.results?.[0];
  } catch {
    const swapiUrl2 = `https://swapi.py4e.com/api/planets/?search=${encodeURIComponent(planet)}`;
    const swapi2 = await httpGetJson<any>(swapiUrl2);
    planetInfo = swapi2?.results?.[0];
  }
  if (!planetInfo) return response(404, { message: `Planeta '${planet}' no encontrado en SWAPI` }, origin);

  const coords = hasCoords(planet) ? planetCoords[planet] : undefined;
  if (!coords) {
    const fused = normalizeFusion(planetInfo, null, { lat: 0, lon: 0 });
    await storeHistory(fused, planetInfo.name);
    await putInCache(cacheKey, fused, CACHE_TTL_MINUTES);
    return response(200, { source: "live", note: "Sin coordenadas conocidas; clima omitido", ...fused }, origin);
  }

  const meteoUrl = `https://api.open-meteo.com/v1/forecast?latitude=${coords.lat}&longitude=${coords.lon}&current_weather=true`;
  const meteo = await httpGetJson<any>(meteoUrl);

  const fused = normalizeFusion(planetInfo, meteo, coords);
  await storeHistory(fused, planetInfo.name);
  await putInCache(cacheKey, fused, CACHE_TTL_MINUTES);
  return response(200, { source: "live", ...fused }, origin);
}

async function handleAlmacenar(event: HttpEvent) {
  const origin = event.headers?.origin || event.headers?.Origin;
  const body = event.body ? JSON.parse(event.body) : {};
  const id = body.id || randomUUID();
  const ts = new Date().toISOString();
  await ddb.send(new PutCommand({
    TableName: DATA_TABLE,
    Item: { pk: `CUSTOM#${id}`, sk: ts, type: "custom", payload: body, createdAt: ts },
  }));
  return response(201, { id, createdAt: ts }, origin);
}

async function handleHistorial(event: HttpEvent) {
  const origin = event.headers?.origin || event.headers?.Origin;
  const limit = Math.min(parseInt(event.queryStringParameters?.limit || "20", 10), 100);
  const last = event.queryStringParameters?.cursor
    ? JSON.parse(Buffer.from(event.queryStringParameters.cursor, "base64").toString())
    : undefined;

  const out = await ddb.send(new QueryCommand({
    TableName: DATA_TABLE,
    KeyConditionExpression: "pk = :p",
    ExpressionAttributeValues: { ":p": "FUSIONADOS" },
    ScanIndexForward: true,
    Limit: limit,
    ExclusiveStartKey: last,
  }));
  const cursor = (out as any).LastEvaluatedKey ? Buffer.from(JSON.stringify((out as any).LastEvaluatedKey)).toString("base64") : null;
  return response(200, { items: (out as any).Items || [], cursor }, origin);
}

export async function main(event: HttpEvent = {} as HttpEvent) {
  const method = (event.httpMethod || event.requestContext?.http?.method || "GET").toUpperCase();
  const path = event.resource || event.path || event.requestContext?.http?.path || "";
  const origin = event.headers?.origin || event.headers?.Origin;

  if (method === "OPTIONS") return response(200, { ok: true }, origin);

  try {
    if (path.endsWith("/fusionados") && method === "GET") return await handleFusionados(event);
    if (path.endsWith("/almacenar") && method === "POST") return await handleAlmacenar(event);
    if (path.endsWith("/historial") && method === "GET") return await handleHistorial(event);
    return response(404, { message: "Ruta no encontrada" }, origin);
  } catch (err: any) {
    console.error("Error:", { message: err?.message, stack: err?.stack, path, method });
    return response(500, { message: "Error interno", detail: err?.message }, origin);
  }
}
