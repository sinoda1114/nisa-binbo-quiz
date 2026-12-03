import { beforeEach, describe, expect, test } from "vitest";
import workerApp from "../../src/worker";
import { ADMIN_GLOBAL_MAX_FAILURES, ADMIN_PIN_CUMULATIVE_MAX_FAILURES } from "../../src/worker/event-room";
import { hmacSha256Hex } from "../../src/worker/cookie";
import { EVENT_ID } from "../../src/worker/event-id";
import type { Env } from "../../src/worker/env";
import { RESET_ANSWER, adminRequest, resetAll} from "./helpers";

const PIN = "13572468";
const RECOVERY_TOKEN = "recovery-token-0123456789abcdef0123456789";
const ORIGIN = "https://quiz.example";
let ipSerial = 0;

async function requestWithSecret(path: string, token: string, secretEnv: Partial<Env>, ip?: string): Promise<Response> {
  const { env } = await import("cloudflare:workers");
  const headers = new Headers({ Authorization: `Bearer ${token}`, Origin: ORIGIN });
  if (ip) headers.set("CF-Connecting-IP", ip);
  return workerApp.fetch(new Request(`${ORIGIN}${path}`, { headers }), { ...env, ...secretEnv } as Env);
}

async function requestAdminPin(path: string, token: string, ip: string): Promise<Response> {
  return requestWithSecret(path, token, { ADMIN_TOKEN: PIN, ADMIN_RECOVERY_TOKEN: RECOVERY_TOKEN }, ip);
}

/** リセットのテストで使う現在の世代。誤答の計上より先に世代が照合されるので、確認時点の値が要る */
async function fetchGeneration(envObj: Env, token: string, ip: string): Promise<number> {
  const res = await workerApp.fetch(
    new Request(`${ORIGIN}/api/admin/stats`, { headers: { Authorization: `Bearer ${token}`, "CF-Connecting-IP": ip } }),
    envObj,
  );
  return ((await res.json()) as { generation: number }).generation;
}

beforeEach(async () => {
  // イベントのリセットは本番と同じく認証記録を残すので、テストの分離は専用の RPC で行う。
  // 回答の完全ロックが残ったままだとリセット自体が 403 になるので、認証記録の消去を先に行う
  const { env } = await import("cloudflare:workers");
  await (env.EVENT_ROOM.get(env.EVENT_ROOM.idFromName(EVENT_ID)) as unknown as { testOnlyClearAdminAuth(): void }).testOnlyClearAdminAuth();
  const res = await resetAll();
  expect(res.status).toBe(200);
});

describe("短い管理 PIN", () => {
  test("8桁の管理トークンで管理 API を開ける", async () => {
    const res = await requestAdminPin("/api/admin/stats", PIN, `198.51.100.${++ipSerial}`);
    expect(res.status).toBe(200);
  });

  test("7桁以下は設定ミスとして 500、参加コードはこれまでどおり 32 文字未満を拒否する", async () => {
    const shortAdmin = await requestWithSecret("/api/admin/stats", "1234567", { ADMIN_TOKEN: "1234567", ADMIN_RECOVERY_TOKEN: RECOVERY_TOKEN }, `198.51.100.${++ipSerial}`);
    expect(shortAdmin.status).toBe(500);

    const { env } = await import("cloudflare:workers");
    const join = await workerApp.fetch(
      new Request(`${ORIGIN}/api/join`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: ORIGIN },
        body: JSON.stringify({ nickname: "ぴん", code: "12345678" }),
      }),
      { ...env, JOIN_CODE: "12345678" } as Env,
    );
    expect(join.status).toBe(500);
  });


  test("PIN 運用で非常用トークンが無ければ設定ミスとして全経路を止める", async () => {
    const { env } = await import("cloudflare:workers");
    const secretEnv = { ADMIN_TOKEN: PIN, ADMIN_RECOVERY_TOKEN: undefined } as Partial<Env>;
    const stats = await requestWithSecret("/api/admin/stats", PIN, secretEnv, `198.51.100.${++ipSerial}`);
    expect(stats.status).toBe(500);
    expect((await stats.json() as { error: string }).error).toBe("server-misconfigured");
    const health = await workerApp.fetch(new Request(`${ORIGIN}/api/health`), { ...env, ...secretEnv } as Env);
    expect(health.status).toBe(500);
  });


  test("正しい PIN の並行要求は照合中の枠だけでは拒否しない", async () => {
    const ip = `198.51.100.${++ipSerial}`;
    const results = await Promise.all(Array.from({ length: 7 }, () => requestAdminPin("/api/admin/stats", PIN, ip)));
    expect(results.map((r) => r.status)).toEqual(Array(7).fill(200));
  });

  test("同じ送信元で 5 回間違えると、次の確認は 429 で止める", async () => {
    const ip = `198.51.100.${++ipSerial}`;
    for (let i = 0; i < 5; i++) {
      expect((await requestAdminPin("/api/admin/stats", "00000000", ip)).status).toBe(403);
    }
    const blocked = await requestAdminPin("/api/admin/stats", PIN, ip);
    expect(blocked.status).toBe(429);
    expect(await blocked.json()).toEqual({ error: "rate-limited" });
    expect(Number(blocked.headers.get("Retry-After"))).toBeGreaterThan(0);
  });

  test("正しい PIN が入ると失敗回数をリセットする", async () => {
    const ip = `198.51.100.${++ipSerial}`;
    for (let round = 0; round < 2; round++) {
      for (let i = 0; i < 4; i++) {
        expect((await requestAdminPin("/api/admin/stats", "00000000", ip)).status).toBe(403);
      }
      expect((await requestAdminPin("/api/admin/stats", PIN, ip)).status).toBe(200);
    }
  });


  test("送信元を変えた失敗も全体の上限で止める", async () => {
    for (let i = 0; i < ADMIN_GLOBAL_MAX_FAILURES; i++) {
      expect((await requestAdminPin("/api/admin/stats", "00000000", `203.0.113.${i}`)).status).toBe(403);
    }
    const blocked = await requestAdminPin("/api/admin/stats", PIN, "203.0.113.250");
    expect(blocked.status).toBe(429);
  });



  test("PIN で認証した管理セッションは、その送信元がロックされても使える", async () => {
    const ip = `198.51.100.${++ipSerial}`;
    const first = await requestAdminPin("/api/admin/stats", PIN, ip);
    expect(first.status).toBe(200);
    const cookie = first.headers.get("Set-Cookie")?.split(";", 1)[0];
    expect(cookie).toMatch(/^__Host-admin=/);

    for (let i = 0; i < 5; i++) {
      expect((await requestAdminPin("/api/admin/stats", "00000000", ip)).status).toBe(403);
    }
    expect((await requestAdminPin("/api/admin/stats", PIN, ip)).status).toBe(429);

    const { env } = await import("cloudflare:workers");
    const session = await workerApp.fetch(
      new Request(`${ORIGIN}/api/admin/stats`, { headers: { Cookie: cookie ?? "", "CF-Connecting-IP": ip } }),
      { ...env, ADMIN_TOKEN: PIN, ADMIN_RECOVERY_TOKEN: RECOVERY_TOKEN } as Env,
    );
    expect(session.status).toBe(200);
  });


  test("有効な管理セッションでも、添えた Bearer が違えば 403 にする", async () => {
    const ip = `198.51.100.${++ipSerial}`;
    const first = await requestAdminPin("/api/admin/stats", PIN, ip);
    const cookie = first.headers.get("Set-Cookie")?.split(";", 1)[0];
    const { env } = await import("cloudflare:workers");
    const res = await workerApp.fetch(
      new Request(`${ORIGIN}/api/admin/stats`, {
        headers: { Cookie: cookie ?? "", Authorization: "Bearer 00000000", "CF-Connecting-IP": ip },
      }),
      { ...env, ADMIN_TOKEN: PIN, ADMIN_RECOVERY_TOKEN: RECOVERY_TOKEN } as Env,
    );
    expect(res.status).toBe(403);
  });

  test("32文字以上の管理トークンでは管理セッションを発行しない", async () => {
    const { env } = await import("cloudflare:workers");
    const res = await requestWithSecret("/api/admin/stats", env.ADMIN_TOKEN, {}, `198.51.100.${++ipSerial}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("Set-Cookie")).toBeNull();
  });

  test("非常用トークンは PIN のロック中でも使える", async () => {
    const ip = `198.51.100.${++ipSerial}`;
    const secrets = { ADMIN_TOKEN: PIN, ADMIN_RECOVERY_TOKEN: RECOVERY_TOKEN } as Partial<Env>;
    for (let i = 0; i < 5; i++) {
      expect((await requestWithSecret("/api/admin/stats", "00000000", secrets, ip)).status).toBe(403);
    }
    expect((await requestWithSecret("/api/admin/stats", PIN, secrets, ip)).status).toBe(429);
    expect((await requestWithSecret("/api/admin/stats", RECOVERY_TOKEN, secrets, ip)).status).toBe(200);
  });


  test("有効な管理セッションでも、明示した PIN の照合はロックの対象にする", async () => {
    const ip = `198.51.100.${++ipSerial}`;
    const first = await requestAdminPin("/api/admin/stats", PIN, ip);
    const cookie = first.headers.get("Set-Cookie")?.split(";", 1)[0];
    const { env } = await import("cloudflare:workers");
    for (let i = 0; i < 5; i++) {
      const wrong = await workerApp.fetch(
        new Request(`${ORIGIN}/api/admin/stats`, {
          headers: { Cookie: cookie ?? "", Authorization: "Bearer 00000000", "CF-Connecting-IP": ip },
        }),
        { ...env, ADMIN_TOKEN: PIN, ADMIN_RECOVERY_TOKEN: RECOVERY_TOKEN } as Env,
      );
      expect(wrong.status).toBe(403);
    }
    const explicit = await workerApp.fetch(
      new Request(`${ORIGIN}/api/admin/stats`, {
        headers: { Cookie: cookie ?? "", Authorization: `Bearer ${PIN}`, "CF-Connecting-IP": ip },
      }),
      { ...env, ADMIN_TOKEN: PIN, ADMIN_RECOVERY_TOKEN: RECOVERY_TOKEN } as Env,
    );
    expect(explicit.status).toBe(429);
  });

  test("Bearer の大文字小文字を変えた誤入力や壊れた Authorization をセッションで通さない", async () => {
    const ip = `198.51.100.${++ipSerial}`;
    const first = await requestAdminPin("/api/admin/stats", PIN, ip);
    const cookie = first.headers.get("Set-Cookie")?.split(";", 1)[0];
    const { env } = await import("cloudflare:workers");
    for (const authorization of ["bearer 00000000", "Bearer", "Basic 00000000"]) {
      const res = await workerApp.fetch(
        new Request(`${ORIGIN}/api/admin/stats`, {
          headers: { Cookie: cookie ?? "", Authorization: authorization, "CF-Connecting-IP": ip },
        }),
        { ...env, ADMIN_TOKEN: PIN, ADMIN_RECOVERY_TOKEN: RECOVERY_TOKEN } as Env,
      );
      expect(res.status).toBe(403);
    }
  });

  test("管理画面のログアウトは管理セッション Cookie を消す", async () => {
    const ip = `198.51.100.${++ipSerial}`;
    const first = await requestAdminPin("/api/admin/stats", PIN, ip);
    const cookie = first.headers.get("Set-Cookie")?.split(";", 1)[0];
    const { env } = await import("cloudflare:workers");
    const res = await workerApp.fetch(
      new Request(`${ORIGIN}/api/admin/logout`, {
        method: "POST",
        headers: { Cookie: cookie ?? "", "Content-Type": "application/json", Origin: ORIGIN, "CF-Connecting-IP": ip },
        body: "{}",
      }),
      { ...env, ADMIN_TOKEN: PIN, ADMIN_RECOVERY_TOKEN: RECOVERY_TOKEN } as Env,
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("Set-Cookie")).toContain("__Host-admin=");
    expect(res.headers.get("Set-Cookie")).toMatch(/Max-Age=0|Expires=/);
  });


  test("ログアウトは認証なしでも Cookie を消せる", async () => {
    const { env } = await import("cloudflare:workers");
    // 長いトークン運用では管理セッションが発行されず、Cookie も無い。それでも終了できることが必要
    for (const secretEnv of [{ ADMIN_TOKEN: PIN, ADMIN_RECOVERY_TOKEN: RECOVERY_TOKEN }, {}] as Partial<Env>[]) {
      const res = await workerApp.fetch(
        new Request(`${ORIGIN}/api/admin/logout`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Origin: ORIGIN },
          body: "{}",
        }),
        { ...env, ...secretEnv } as Env,
      );
      expect(res.status).toBe(200);
      expect(res.headers.get("Set-Cookie")).toContain("__Host-admin=");
    }
  });

  test("非常用トークンは長い管理トークンの運用では受け付けない", async () => {
    const { env } = await import("cloudflare:workers");
    const secrets = { ADMIN_RECOVERY_TOKEN: RECOVERY_TOKEN } as Partial<Env>;
    const res = await requestWithSecret("/api/admin/stats", RECOVERY_TOKEN, secrets, `198.51.100.${++ipSerial}`);
    expect(env.ADMIN_TOKEN.length).toBeGreaterThanOrEqual(32);
    expect(res.status).toBe(403);
  });

  test("管理セッション Cookie はブラウザーを閉じると消えるセッション Cookie にする", async () => {
    const first = await requestAdminPin("/api/admin/stats", PIN, `198.51.100.${++ipSerial}`);
    expect(first.headers.get("Set-Cookie")).toContain("__Host-admin=");
    expect(first.headers.get("Set-Cookie")).not.toContain("Max-Age");
  });

  test("イベントをリセットしても PIN のロックは残る", async () => {
    const ip = `198.51.100.${++ipSerial}`;
    const secrets = { ADMIN_TOKEN: PIN, ADMIN_RECOVERY_TOKEN: RECOVERY_TOKEN } as Partial<Env>;
    for (let i = 0; i < 5; i++) {
      expect((await requestWithSecret("/api/admin/stats", "00000000", secrets, ip)).status).toBe(403);
    }
    expect((await requestWithSecret("/api/admin/stats", PIN, secrets, ip)).status).toBe(429);
    const { env } = await import("cloudflare:workers");
    const statsRes = await workerApp.fetch(
      new Request(`${ORIGIN}/api/admin/stats`, { headers: { Authorization: `Bearer ${RECOVERY_TOKEN}`, "CF-Connecting-IP": ip } }),
      { ...env, ...secrets } as Env,
    );
    const generation = ((await statsRes.json()) as { generation: number }).generation;
    const reset = await workerApp.fetch(
      new Request(`${ORIGIN}/api/admin/reset`, {
        method: "POST",
        headers: { Authorization: `Bearer ${RECOVERY_TOKEN}`, "Content-Type": "application/json", Origin: ORIGIN, "CF-Connecting-IP": ip },
        body: JSON.stringify({ confirm: "RESET", answer: RESET_ANSWER, generation }),
      }),
      { ...env, ...secrets } as Env,
    );
    expect(reset.status).toBe(200);
    expect((await requestWithSecret("/api/admin/stats", PIN, secrets, ip)).status).toBe(429);
  });

  test("PIN や管理セッションではリセットを受け付けない", async () => {
    const ip = `198.51.100.${++ipSerial}`;
    const secrets = { ADMIN_TOKEN: PIN, ADMIN_RECOVERY_TOKEN: RECOVERY_TOKEN } as Partial<Env>;
    const { env } = await import("cloudflare:workers");
    const statsRes = await requestWithSecret("/api/admin/stats", PIN, secrets, ip);
    const generation = ((await statsRes.json()) as { generation: number }).generation;
    const resetWithPin = await workerApp.fetch(
      new Request(`${ORIGIN}/api/admin/reset`, {
        method: "POST",
        headers: { Authorization: `Bearer ${PIN}`, "Content-Type": "application/json", Origin: ORIGIN, "CF-Connecting-IP": ip },
        body: JSON.stringify({ confirm: "RESET", answer: RESET_ANSWER, generation }),
      }),
      { ...env, ...secrets } as Env,
    );
    expect(resetWithPin.status).toBe(403);
    expect(((await resetWithPin.json()) as { error: string }).error).toBe("reset-requires-recovery");
    // PIN が正しくてもダメ。セッションでも同様。誤り回数にも数えない（回答の照合へ届かない）
    const sessionCookie = statsRes.headers.get("Set-Cookie")?.split(";")[0] ?? "";
    expect(sessionCookie).toContain("__Host-admin=");
    const resetWithSession = await workerApp.fetch(
      new Request(`${ORIGIN}/api/admin/reset`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: ORIGIN, "CF-Connecting-IP": ip, Cookie: sessionCookie },
        body: JSON.stringify({ confirm: "RESET", answer: RESET_ANSWER, generation }),
      }),
      { ...env, ...secrets } as Env,
    );
    expect(((await resetWithSession.json()) as { error: string }).error).toBe("reset-requires-recovery");
  });

  test("秘密の質問を 3 回間違えると完全にロックされ、正解も受け付けない", async () => {
    const ip = `198.51.100.${++ipSerial}`;
    const secrets = { ADMIN_TOKEN: PIN, ADMIN_RECOVERY_TOKEN: RECOVERY_TOKEN } as Partial<Env>;
    const { env } = await import("cloudflare:workers");
    const generation = await fetchGeneration({ ...env, ...secrets } as Env, RECOVERY_TOKEN, ip);
    const resetWith = (answer: string) =>
      workerApp.fetch(
        new Request(`${ORIGIN}/api/admin/reset`, {
          method: "POST",
          headers: { Authorization: `Bearer ${RECOVERY_TOKEN}`, "Content-Type": "application/json", Origin: ORIGIN, "CF-Connecting-IP": ip },
          body: JSON.stringify({ confirm: "RESET", answer, generation }),
        }),
        { ...env, ...secrets } as Env,
      );
    // 1 回目と 2 回目は回答の誤り。3 回目の誤りで完全にロックされる
    for (let i = 0; i < 3; i++) {
      const res = await resetWith("ちがう小学校");
      expect(res.status).toBe(403);
      expect(((await res.json()) as { error: string }).error).toBe("bad-reset-answer");
    }
    // 4 回目は正解でもロックで拒否される
    const locked = await resetWith(RESET_ANSWER);
    expect(locked.status).toBe(403);
    expect(((await locked.json()) as { error: string }).error).toBe("reset-locked");
  });

  test("長い管理トークンの運用でも間違い回答は回数に数える", async () => {
    const ip = `198.51.100.${++ipSerial}`;
    const { env } = await import("cloudflare:workers");
    const longToken = env.ADMIN_TOKEN;
    expect(longToken.length).toBeGreaterThanOrEqual(32);
    const generation = await fetchGeneration(env, longToken, ip);
    const resetWith = (answer: string) =>
      workerApp.fetch(
        new Request(`${ORIGIN}/api/admin/reset`, {
          method: "POST",
          headers: { Authorization: `Bearer ${longToken}`, "Content-Type": "application/json", Origin: ORIGIN, "CF-Connecting-IP": ip },
          body: JSON.stringify({ confirm: "RESET", answer, generation }),
        }),
        env,
      );
    for (let i = 0; i < 3; i++) {
      expect((await resetWith("ちがう小学校")).status).toBe(403);
    }
    const locked = await resetWith(RESET_ANSWER);
    expect(((await locked.json()) as { error: string }).error).toBe("reset-locked");
  });

  test("非常用トークンで入っても間違い回答は回数に数える", async () => {
    const ip = `198.51.100.${++ipSerial}`;
    const secrets = { ADMIN_TOKEN: PIN, ADMIN_RECOVERY_TOKEN: RECOVERY_TOKEN } as Partial<Env>;
    const { env } = await import("cloudflare:workers");
    const generation = await fetchGeneration({ ...env, ...secrets } as Env, RECOVERY_TOKEN, ip);
    const resetWith = (answer: string) =>
      workerApp.fetch(
        new Request(`${ORIGIN}/api/admin/reset`, {
          method: "POST",
          headers: { Authorization: `Bearer ${RECOVERY_TOKEN}`, "Content-Type": "application/json", Origin: ORIGIN, "CF-Connecting-IP": ip },
          body: JSON.stringify({ confirm: "RESET", answer, generation }),
        }),
        { ...env, ...secrets } as Env,
      );
    for (let i = 0; i < 3; i++) {
      expect((await resetWith("ちがう小学校")).status).toBe(403);
    }
    const locked = await resetWith(RESET_ANSWER);
    expect(((await locked.json()) as { error: string }).error).toBe("reset-locked");
  });

  test("間違い回答は送信元を変えても全体で数える", async () => {
    const secrets = { ADMIN_TOKEN: PIN, ADMIN_RECOVERY_TOKEN: RECOVERY_TOKEN } as Partial<Env>;
    const { env } = await import("cloudflare:workers");
    const generation = await fetchGeneration({ ...env, ...secrets } as Env, RECOVERY_TOKEN, "203.0.113.0");
    const resetFrom = async (ip: string, answer: string) => {
      const res = await workerApp.fetch(
        new Request(`${ORIGIN}/api/admin/reset`, {
          method: "POST",
          headers: { Authorization: `Bearer ${RECOVERY_TOKEN}`, "Content-Type": "application/json", Origin: ORIGIN, "CF-Connecting-IP": ip },
          body: JSON.stringify({ confirm: "RESET", answer, generation }),
        }),
        { ...env, ...secrets } as Env,
      );
      return res;
    };
    // 送信元を変えて 3 回間違える。IP を替える攻撃でも全体で 3 回に達する
    for (let i = 0; i < 3; i++) {
      expect((await resetFrom(`203.0.113.${i}`, "ちがう小学校")).status).toBe(403);
    }
    // 新しい送信元からの正解もロックで拒否される
    const locked = await resetFrom("203.0.113.6", RESET_ANSWER);
    expect(((await locked.json()) as { error: string }).error).toBe("reset-locked");
  });

  test("空白だけの回答の設定は server-misconfigured にする", async () => {
    const { env } = await import("cloudflare:workers");
    const res = await workerApp.fetch(
      new Request(`${ORIGIN}/api/health`, { headers: { "CF-Connecting-IP": `198.51.100.${++ipSerial}` } }),
      { ...env, ADMIN_RESET_ANSWER: "   " } as Env,
    );
    expect(res.status).toBe(500);
    const body = (await res.json()) as { error: string; secret?: string };
    expect(body.error).toBe("server-misconfigured");
    expect(body.secret).toBeUndefined();
  });

  test("シークレットの回答を更新するとロックが解ける", async () => {
    const ip = `198.51.100.${++ipSerial}`;
    const secrets = { ADMIN_TOKEN: PIN, ADMIN_RECOVERY_TOKEN: RECOVERY_TOKEN } as Partial<Env>;
    const { env } = await import("cloudflare:workers");
    const generation = await fetchGeneration({ ...env, ...secrets } as Env, RECOVERY_TOKEN, ip);
    const resetWith = (answer: string) =>
      workerApp.fetch(
        new Request(`${ORIGIN}/api/admin/reset`, {
          method: "POST",
          headers: { Authorization: `Bearer ${RECOVERY_TOKEN}`, "Content-Type": "application/json", Origin: ORIGIN, "CF-Connecting-IP": ip },
          body: JSON.stringify({ confirm: "RESET", answer, generation }),
        }),
        { ...env, ...secrets } as Env,
      );
    // 3 回間違えて完全にロックする
    for (let i = 0; i < 3; i++) {
      expect((await resetWith("ちがう小学校")).status).toBe(403);
    }
    expect(((await (await resetWith(RESET_ANSWER)).json()) as { error: string }).error).toBe("reset-locked");
    // 回答を更新すると別の値として数え直すのでロックは解ける。照合は Durable Object が自分の env で行うので、
    // 本番でシークレットを入れ替えた状態はバインディングの値を直接変えて真似る。ただし新しい回答で送る必要がある
    const original = env.ADMIN_RESET_ANSWER;
    env.ADMIN_RESET_ANSWER = "あたらしい回答";
    try {
      const generationAfter = await fetchGeneration({ ...env, ...secrets } as Env, RECOVERY_TOKEN, ip);
      const unlocked = await workerApp.fetch(
        new Request(`${ORIGIN}/api/admin/reset`, {
          method: "POST",
          headers: { Authorization: `Bearer ${RECOVERY_TOKEN}`, "Content-Type": "application/json", Origin: ORIGIN, "CF-Connecting-IP": ip },
          body: JSON.stringify({ confirm: "RESET", answer: "あたらしい回答", generation: generationAfter }),
        }),
        { ...env, ...secrets } as Env,
      );
      expect(unlocked.status).toBe(200);
    } finally {
      env.ADMIN_RESET_ANSWER = original;
    }
  });

  test("必須シークレットが欠けていてもログアウトは Cookie を消す", async () => {
    const { env } = await import("cloudflare:workers");
    const res = await workerApp.fetch(
      new Request(`${ORIGIN}/api/admin/logout`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: ORIGIN, "CF-Connecting-IP": `198.51.100.${++ipSerial}` },
        body: "{}",
      }),
      { ...env, ADMIN_RESET_ANSWER: "" } as Env,
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("Set-Cookie")).toContain("__Host-admin=");
  });

  test("並行して送られた回答も 3 回の上限を超えない", async () => {
    const ip = `198.51.100.${++ipSerial}`;
    const secrets = { ADMIN_TOKEN: PIN, ADMIN_RECOVERY_TOKEN: RECOVERY_TOKEN } as Partial<Env>;
    const { env } = await import("cloudflare:workers");
    const generation = await fetchGeneration({ ...env, ...secrets } as Env, RECOVERY_TOKEN, ip);
    const resetWith = (answer: string) =>
      workerApp.fetch(
        new Request(`${ORIGIN}/api/admin/reset`, {
          method: "POST",
          headers: { Authorization: `Bearer ${RECOVERY_TOKEN}`, "Content-Type": "application/json", Origin: ORIGIN, "CF-Connecting-IP": ip },
          body: JSON.stringify({ confirm: "RESET", answer, generation }),
        }),
        { ...env, ...secrets } as Env,
      );
    // 異なる誤答 6 つを同時に送る。直列に確定するので、失敗として計上されるのは正確に 3 件で、
    // 残りはロック済みとして拒否される。バラバラに計上されると 6 件とも誤答になり、上限を超えて照合できる
    const results = await Promise.all([1, 2, 3, 4, 5, 6].map((i) => resetWith(`ちがう${i}`)));
    const bodies = await Promise.all(results.map(async (r) => ((await r.json()) as { error?: string }).error));
    expect(bodies.filter((b) => b === "bad-reset-answer").length).toBe(3);
    expect(bodies.filter((b) => b === "reset-locked").length).toBe(3);
    // あらためて正解を送ってもロックされている。並行の中に正解が混ざっても、3 回目の失敗のあとでは消去を実行しない
    const locked = await resetWith(RESET_ANSWER);
    expect(((await locked.json()) as { error: string }).error).toBe("reset-locked");
  });

  test("IPv6 は /64 へ丸めて数えるので、ホスト部を変えても送信元ごとの上限を回避できない", async () => {
    const prefix = `2001:db8:${(ipSerial++).toString(16).padStart(4, "0")}:aaaa`;
    for (let i = 0; i < 5; i++) {
      expect((await requestAdminPin("/api/admin/stats", "00000000", `${prefix}::${i + 1}`)).status).toBe(403);
    }
    // 6 回目は /64 の中の別アドレスから正しい PIN を送っても止まる
    expect((await requestAdminPin("/api/admin/stats", PIN, `${prefix}::ffff`)).status).toBe(429);
    // 別の /64 からは入れる
    expect((await requestAdminPin("/api/admin/stats", PIN, `${prefix.slice(0, -4)}bbbb::1`)).status).toBe(200);
  });

  test("PIN の失敗が累計の上限に達すると永久に止まり、管理トークンの入れ替えで解ける", async () => {
    // 窓の制限に邪魔されないよう、Durable Object の内側で時間を進めながら累計を上限の 1 つ手前まで積む。
    // 終了時点が実時刻より 10 分前より前になるよう並べ、HTTP で確かめるときに時間窓のロックが残らないようにする
    const { env } = await import("cloudflare:workers");
    const stub = env.EVENT_ROOM.get(env.EVENT_ROOM.idFromName(EVENT_ID)) as unknown as {
      beginAdminAuth(keys: string[], id: string, cumulativeKey?: string, now?: number): Promise<number>;
      finishAdminAuth(keys: string[], id: string, success: boolean, cumulativeKey?: string, now?: number): Promise<boolean>;
    };
    const cumulativeKey = await hmacSha256Hex(`pin-cumulative:${PIN}`, RECOVERY_TOKEN);
    const spacingMs = 11 * 60 * 1000;
    const base = Date.now() - (ADMIN_PIN_CUMULATIVE_MAX_FAILURES + 2) * spacingMs;
    for (let i = 0; i < ADMIN_PIN_CUMULATIVE_MAX_FAILURES - 1; i++) {
      const now = base + i * spacingMs;
      const id = `attempt-${i}`;
      expect(await stub.beginAdminAuth(["global"], id, cumulativeKey, now)).toBe(0);
      await stub.finishAdminAuth(["global"], id, false, cumulativeKey, now);
    }
    // 期限切れの記録の掃除を確実に一度走らせる。掃除は前回から 60 秒以上空いた呼び出しで起きる。
    // 累計行が掃除で消える作りだと、このあとの 1 回の失敗では上限に届かない
    const sweep = Date.now();
    await stub.beginAdminAuth(["global"], "sweep-1", cumulativeKey, sweep);
    await stub.finishAdminAuth(["global"], "sweep-1", true, cumulativeKey, sweep);
    await stub.beginAdminAuth(["global"], "sweep-2", cumulativeKey, sweep + 61 * 1000);
    await stub.finishAdminAuth(["global"], "sweep-2", true, cumulativeKey, sweep + 61 * 1000);
    const ip = `198.51.100.${++ipSerial}`;
    const secrets = { ADMIN_TOKEN: PIN, ADMIN_RECOVERY_TOKEN: RECOVERY_TOKEN } as Partial<Env>;
    // 掃除をまたいで残った累計へ、あと 1 回の失敗で上限に達する
    expect((await requestWithSecret("/api/admin/stats", "00000000", secrets, ip)).status).toBe(403);
    // PIN は永久に止まり、時間ベースのロックと区別できる応答になる
    const retired = await requestWithSecret("/api/admin/stats", PIN, secrets, ip);
    expect(retired.status).toBe(403);
    expect(await retired.json()).toEqual({ error: "pin-retired" });
    expect(retired.headers.get("Retry-After")).toBeNull();
    // 非常用トークンは影響を受けない
    expect((await requestWithSecret("/api/admin/stats", RECOVERY_TOKEN, secrets, ip)).status).toBe(200);
    // 運営者が管理トークンを入れ替えると別の累計になるので解除される（攻撃者には入れ替えられない）
    const original = env.ADMIN_TOKEN;
    env.ADMIN_TOKEN = "24681357";
    try {
      expect((await requestWithSecret("/api/admin/stats", "24681357", { ADMIN_TOKEN: "24681357", ADMIN_RECOVERY_TOKEN: RECOVERY_TOKEN }, ip)).status).toBe(200);
    } finally {
      env.ADMIN_TOKEN = original;
    }
  });

  test("累計が上限の手前で照合中の試行があるときは、永久停止ではなく確定を待つ", async () => {
    // 確定 499 + 照合中 1 件のとき、新しい要求は pin-retired（-1）を返さない。
    // 照合中には正しい PIN も混じり得るので、確定済みだけが 500 に達したときだけ永久停止にする
    const { env } = await import("cloudflare:workers");
    const stub = env.EVENT_ROOM.get(env.EVENT_ROOM.idFromName(EVENT_ID)) as unknown as {
      beginAdminAuth(keys: string[], id: string, cumulativeKey?: string, now?: number): Promise<number>;
      finishAdminAuth(keys: string[], id: string, success: boolean, cumulativeKey?: string, now?: number): Promise<boolean>;
    };
    const cumulativeKey = await hmacSha256Hex(`pin-cumulative:${PIN}`, RECOVERY_TOKEN);
    const spacingMs = 11 * 60 * 1000;
    const base = Date.now() - (ADMIN_PIN_CUMULATIVE_MAX_FAILURES + 2) * spacingMs;
    for (let i = 0; i < ADMIN_PIN_CUMULATIVE_MAX_FAILURES - 1; i++) {
      const now = base + i * spacingMs;
      expect(await stub.beginAdminAuth(["global"], `attempt-${i}`, cumulativeKey, now)).toBe(0);
      await stub.finishAdminAuth(["global"], `attempt-${i}`, false, cumulativeKey, now);
    }
    // 照合中の試行を 1 件残す
    expect(await stub.beginAdminAuth(["global"], "inflight", cumulativeKey)).toBe(0);
    // 新しい要求は永久停止ではなく、先行の確定を待つ。成功で確定すれば累計は 499 のままで枠が空く
    const waiting = stub.beginAdminAuth(["global"], "waiter", cumulativeKey);
    await new Promise((resolve) => setTimeout(resolve, 200));
    await stub.finishAdminAuth(["global"], "inflight", true, cumulativeKey);
    expect(await waiting).toBe(0);
    await stub.finishAdminAuth(["global"], "waiter", true, cumulativeKey);
    // 失敗で確定して累計が 500 に達すると、次は永久停止になる
    expect(await stub.beginAdminAuth(["global"], "last", cumulativeKey)).toBe(0);
    await stub.finishAdminAuth(["global"], "last", false, cumulativeKey);
    expect(await stub.beginAdminAuth(["global"], "after-cap", cumulativeKey)).toBe(-1);
  });

  test("並べ替えの鍵を更新してもリセット回答のロックは解けない", async () => {
    const ip = `198.51.100.${++ipSerial}`;
    const secrets = { ADMIN_TOKEN: PIN, ADMIN_RECOVERY_TOKEN: RECOVERY_TOKEN } as Partial<Env>;
    const { env } = await import("cloudflare:workers");
    const generation = await fetchGeneration({ ...env, ...secrets } as Env, RECOVERY_TOKEN, ip);
    const resetWith = (answer: string) =>
      workerApp.fetch(
        new Request(`${ORIGIN}/api/admin/reset`, {
          method: "POST",
          headers: { Authorization: `Bearer ${RECOVERY_TOKEN}`, "Content-Type": "application/json", Origin: ORIGIN, "CF-Connecting-IP": ip },
          body: JSON.stringify({ confirm: "RESET", answer, generation }),
        }),
        { ...env, ...secrets } as Env,
      );
    // 3 回間違えて完全にロックする
    for (let i = 0; i < 3; i++) {
      expect((await resetWith("ちがう小学校")).status).toBe(403);
    }
    // 並べ替えの鍵だけを更新しても、回答の累計は引き継がれる（ロックは回答の値にだけ紐づく）
    const original = env.SHUFFLE_SECRET;
    env.SHUFFLE_SECRET = "rotated-shuffle-secret-0123456789abcdef";
    try {
      expect(((await (await resetWith(RESET_ANSWER)).json()) as { error: string }).error).toBe("reset-locked");
    } finally {
      env.SHUFFLE_SECRET = original;
    }
  });

  test("開いた時点より前にリセットがあると、画面からの消去は成立しない", async () => {
    const ip = `198.51.100.${++ipSerial}`;
    const secrets = { ADMIN_TOKEN: PIN, ADMIN_RECOVERY_TOKEN: RECOVERY_TOKEN } as Partial<Env>;
    const { env } = await import("cloudflare:workers");
    const resetWith = (answer: string, generation: number) =>
      workerApp.fetch(
        new Request(`${ORIGIN}/api/admin/reset`, {
          method: "POST",
          headers: { Authorization: `Bearer ${RECOVERY_TOKEN}`, "Content-Type": "application/json", Origin: ORIGIN, "CF-Connecting-IP": ip },
          body: JSON.stringify({ confirm: "RESET", answer, generation }),
        }),
        { ...env, ...secrets } as Env,
      );
    const stats = await requestWithSecret("/api/admin/stats", PIN, secrets, ip);
    const generation = ((await stats.json()) as { generation: number }).generation;
    // 画面を開いたあとに別のリセットが成立すると世代が進む
    expect((await resetWith(RESET_ANSWER, generation)).status).toBe(200);
    // 開いたままの画面からの送信は、世代が変わっているので成立しない
    const staleRes = await resetWith(RESET_ANSWER, generation);
    expect(staleRes.status).toBe(409);
    expect(((await staleRes.json()) as { error: string }).error).toBe("stale-generation");
    // 新しい世代を送れば成立する
    const stats2 = await requestWithSecret("/api/admin/stats", PIN, secrets, ip);
    const generation2 = ((await stats2.json()) as { generation: number }).generation;
    expect(generation2).toBeGreaterThan(generation);
    expect((await resetWith(RESET_ANSWER, generation2)).status).toBe(200);
  });

  test("シークレットの反映がずれている間は消去も誤答の計上もしない", async () => {
    // ワーカー側だけ新しい回答で動いている状態を真似る。Durable Object はプールの設定のままなので、
    // 指紋が合わず、再試行を促す応答になる。誤答にも数えないので、反映後の再試行は回数を消費しない
    const ip = `198.51.100.${++ipSerial}`;
    const secrets = { ADMIN_TOKEN: PIN, ADMIN_RECOVERY_TOKEN: RECOVERY_TOKEN, ADMIN_RESET_ANSWER: "rotated-answer-not-yet-in-do" } as Partial<Env>;
    const { env } = await import("cloudflare:workers");
    const statsRes = await workerApp.fetch(
      new Request(`${ORIGIN}/api/admin/stats`, { headers: { Authorization: `Bearer ${RECOVERY_TOKEN}`, "CF-Connecting-IP": ip } }),
      { ...env, ...secrets } as Env,
    );
    const generation = ((await statsRes.json()) as { generation: number }).generation;
    const res = await workerApp.fetch(
      new Request(`${ORIGIN}/api/admin/reset`, {
        method: "POST",
        headers: { Authorization: `Bearer ${RECOVERY_TOKEN}`, "Content-Type": "application/json", Origin: ORIGIN, "CF-Connecting-IP": ip },
        body: JSON.stringify({ confirm: "RESET", answer: "rotated-answer-not-yet-in-do", generation }),
      }),
      { ...env, ...secrets } as Env,
    );
    expect(res.status).toBe(409);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe("config-skew");
  });

  test("世代の違う要求は回答の誤り回数に数えない", async () => {
    const ip = `198.51.100.${++ipSerial}`;
    const secrets = { ADMIN_TOKEN: PIN, ADMIN_RECOVERY_TOKEN: RECOVERY_TOKEN } as Partial<Env>;
    const { env } = await import("cloudflare:workers");
    const generation = await fetchGeneration({ ...env, ...secrets } as Env, RECOVERY_TOKEN, ip);
    const resetWith = (answer: string, gen: number) =>
      workerApp.fetch(
        new Request(`${ORIGIN}/api/admin/reset`, {
          method: "POST",
          headers: { Authorization: `Bearer ${RECOVERY_TOKEN}`, "Content-Type": "application/json", Origin: ORIGIN, "CF-Connecting-IP": ip },
          body: JSON.stringify({ confirm: "RESET", answer, generation: gen }),
        }),
        { ...env, ...secrets } as Env,
      );
    // 古い世代に誤答を乗せても 3 回の枠を消費しない。消費すると、受付の再開前に開いた画面や
    // 遅れて届いた再送だけで、現行のイベントのリセットが永久にロックされてしまう
    for (let i = 0; i < 3; i++) {
      const stale = await resetWith("ちがう小学校", generation - 1);
      expect(stale.status).toBe(409);
    }
    // 枠が残っていれば正しい世代と回答で消せる。数えられていれば 3 回目で完全ロックになる
    expect((await resetWith(RESET_ANSWER, generation)).status).toBe(200);
  });

  test("同時に送られた要求も送信元ごとの上限を超えない", async () => {
    const ip = `198.51.100.${++ipSerial}`;
    const responses = await Promise.all(Array.from({ length: 10 }, () => requestAdminPin("/api/admin/stats", "00000000", ip)));
    const statuses = responses.map((res) => res.status).sort();
    expect(statuses).toEqual([403, 403, 403, 403, 403, 429, 429, 429, 429, 429]);
  });

  test("正しい PIN が入っても全体の失敗回数は消えない", async () => {
    for (let i = 0; i < ADMIN_GLOBAL_MAX_FAILURES - 1; i++) {
      expect((await requestAdminPin("/api/admin/stats", "00000000", `203.0.113.${i}`)).status).toBe(403);
    }
    expect((await requestAdminPin("/api/admin/stats", PIN, "203.0.113.240")).status).toBe(200);
    expect((await requestAdminPin("/api/admin/stats", "00000000", "203.0.113.241")).status).toBe(403);
    expect((await requestAdminPin("/api/admin/stats", PIN, "203.0.113.242")).status).toBe(429);
  });

  test("Bearer トークンが無い要求は失敗回数に入らない", async () => {
    const { env } = await import("cloudflare:workers");
    const ip = `198.51.100.${++ipSerial}`;
    for (let i = 0; i < 5; i++) {
      const res = await workerApp.fetch(
        new Request(`${ORIGIN}/api/admin/stats`, { headers: { "CF-Connecting-IP": ip } }),
        { ...env, ADMIN_TOKEN: PIN, ADMIN_RECOVERY_TOKEN: RECOVERY_TOKEN } as Env,
      );
      expect(res.status).toBe(403);
    }
    expect((await requestAdminPin("/api/admin/stats", PIN, ip)).status).toBe(200);
  });

  test("32文字以上の管理トークンでは従来どおりロックしない", async () => {
    const { env } = await import("cloudflare:workers");
    const ip = `198.51.100.${++ipSerial}`;
    for (let i = 0; i < 5; i++) {
      const wrong = await requestWithSecret("/api/admin/stats", "wrong-admin-token-000000000000000", {}, ip);
      expect(wrong.status).toBe(403);
    }
    const ok = await requestWithSecret("/api/admin/stats", env.ADMIN_TOKEN, {}, ip);
    expect(ok.status).toBe(200);
  });

  test("別の送信元は、ロックされた送信元の失敗に入らない", async () => {
    const lockedIp = `198.51.100.${++ipSerial}`;
    for (let i = 0; i < 5; i++) {
      expect((await requestAdminPin("/api/admin/stats", "00000000", lockedIp)).status).toBe(403);
    }
    expect((await requestAdminPin("/api/admin/stats", PIN, lockedIp)).status).toBe(429);
    expect((await requestAdminPin("/api/admin/stats", PIN, `198.51.100.${++ipSerial}`)).status).toBe(200);
  });
});

