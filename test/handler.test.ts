// test/handler.test.ts
jest.mock("@aws-sdk/lib-dynamodb", () => {
  const mockSend = jest.fn();
  return {
    DynamoDBDocumentClient: { from: () => ({ send: mockSend }) },
    GetCommand: class {},
    PutCommand: class {},
    QueryCommand: class {},
    __mockSend: mockSend,
  };
});
const { __mockSend } = require("@aws-sdk/lib-dynamodb");

let fetchMock: jest.Mock;

beforeEach(() => {
  jest.resetAllMocks();
  process.env.DATA_TABLE_NAME = "DataTable";
  process.env.CACHE_TABLE_NAME = "CacheTable";
  process.env.CACHE_TTL_MINUTES = "30";
  (global as any).fetch = jest.fn();
  fetchMock = global.fetch as unknown as jest.Mock;
});

import { main as handler } from "../src/handler";

function makeEvent(path: string, method: string = "GET", query?: any, body?: any) {
  return {
    resource: path,
    path,
    httpMethod: method,
    queryStringParameters: query,
    body: body ? JSON.stringify(body) : undefined,
  };
}

test("fusionados cache hit", async () => {
  const now = Math.floor(Date.now() / 1000);
  __mockSend.mockResolvedValueOnce({
    Item: { pk: "FUSION#tatooine", expiresAt: now + 600, payload: { planet: "Tatooine" } },
  });

  const res = await handler(makeEvent("/api/fusionados", "GET", { planet: "Tatooine" }));
  const body = JSON.parse(res.body as string);

  expect(res.statusCode).toBe(200);
  expect(body.source).toBe("cache");
});

test("fusionados miss + live", async () => {
  __mockSend.mockResolvedValueOnce({ Item: undefined });

  fetchMock
    .mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        results: [{ name: "Tatooine", climate: "arid", gravity: "1 standard", population: "200000" }],
      }),
    } as any)
    .mockResolvedValueOnce({
      ok: true,
      json: async () => ({ current_weather: { temperature: 33.3, windspeed: 8.8 } }),
    } as any);

  __mockSend.mockResolvedValueOnce({}); // put history
  __mockSend.mockResolvedValueOnce({}); // put cache

  const res = await handler(makeEvent("/api/fusionados", "GET", { planet: "Tatooine" }));
  const body = JSON.parse(res.body as string);

  expect(res.statusCode).toBe(200);
  expect(body.source).toBe("live");
  expect(body.climate_swapi).toEqual(["arid"]);
});

test("almacenar 201", async () => {
  __mockSend.mockResolvedValueOnce({});
  const res = await handler(makeEvent("/api/almacenar", "POST", undefined, { hola: "rimac" }));
  expect(res.statusCode).toBe(201);
});

test("historial", async () => {
  __mockSend.mockResolvedValueOnce({
    Items: [{ pk: "FUSIONADOS", sk: "1" }],
    LastEvaluatedKey: { pk: "FUSIONADOS", sk: "1" },
  });
  const res = await handler(makeEvent("/api/historial", "GET", { limit: "1" }));
  const body = JSON.parse(res.body as string);
  expect(res.statusCode).toBe(200);
  expect(Array.isArray(body.items)).toBe(true);
});
