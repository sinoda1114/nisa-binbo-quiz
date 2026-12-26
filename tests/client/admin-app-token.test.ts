import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import { forbiddenResponse, jsonResponse, registerAdminDom, renderAdmin, stats, submitToken, cleanupAdminDom, unregisterAdminDom, flush } from "./admin-app-test-utils";

beforeAll(registerAdminDom);
afterEach(cleanupAdminDom);
afterAll(unregisterAdminDom);

describe("管理画面のトークン入力", () => {

  test("管理セッションで再開できるときは入力フォームを出さない", async () => {
    const { dispose, fetchMock } = await renderAdmin(async () => jsonResponse(stats()));
    try {
      await flush(5);
      expect(fetchMock).toHaveBeenCalled();
      const init = fetchMock.mock.calls[0]?.[1] as { headers?: Record<string, string> } | undefined;
      expect(init?.headers?.Authorization).toBeUndefined();
      expect(document.querySelector("form input[type=password]")).toBeNull();
      expect(document.body.textContent).toContain("状態");
    } finally {
      dispose();
    }
  });

  test("シークレットの重複を集計が知らせたときだけ、名前を出す", async () => {
    for (const duplicateSecrets of [undefined, [["COOKIE_SECRET", "ADMIN_TOKEN"]]]) {
      const { dispose, fetchMock } = await renderAdmin(async () => jsonResponse(structuredClone(stats({ duplicateSecrets }))));
      try {
        await flush(5);
        const warning = () => [...document.querySelectorAll("[role=alert]")].find((el) => el.textContent?.includes("COOKIE_SECRET と ADMIN_TOKEN が同じ値です"));
        const first = warning();
        expect(first !== undefined).toBe(duplicateSecrets !== undefined);
        // 定期取得で要素を作り直すと、読み上げが 2 秒ごとに繰り返される
        const calls = fetchMock.mock.calls.length;
        await new Promise((resolve) => setTimeout(resolve, 2100));
        expect(fetchMock.mock.calls.length).toBeGreaterThan(calls);
        expect(warning()).toBe(first);
      } finally {
        dispose();
      }
    }
  });

  test("使えない文字のトークンは送信せず、貼り付けを確かめる案内を出す", async () => {
    const { dispose, fetchMock } = await renderAdmin(async () => forbiddenResponse());
    try {
      await submitToken("space in token-0123456789abcdef0");
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(document.body.textContent).toContain("管理トークンに使えない文字が入っています。貼り付けを確かめてください");
      expect(document.querySelector("form input[type=password]")).not.toBeNull();
    } finally {
      dispose();
    }
  });


  test("ロック中は待って開き直す案内を出し、入力フォームへ戻す", async () => {
    const { dispose } = await renderAdmin(async (_path, init) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      // セッションの確認は未ログインで 403、PIN の照合だけロックで 429 を返す
      if (!headers.Authorization) return forbiddenResponse();
      return { ok: false, json: async () => ({ error: "rate-limited" }), headers: { get: () => "600" } } as unknown as Response;
    });
    try {
      await submitToken("13572468");
      expect(document.body.textContent).toContain("確認が多すぎます。10分ほど待ってから開き直してください");
      expect(document.querySelector("form input[type=password]")).not.toBeNull();
    } finally {
      dispose();
    }
  });


  test("初回の照合が終わるまで定期取得を重ねない", async () => {
    const finishFirst: { current?: (res: Response) => void } = {};
    let first = true;
    const { dispose, fetchMock } = await renderAdmin((_path, init) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      if (!headers.Authorization) return Promise.resolve(forbiddenResponse());
      if (first) {
        first = false;
        return new Promise<Response>((resolve) => {
          finishFirst.current = resolve;
        });
      }
      return Promise.resolve(jsonResponse(stats()));
    });
    try {
      await submitToken("13572468");
      expect(fetchMock).toHaveBeenCalledTimes(2);
      await new Promise((resolve) => setTimeout(resolve, 2100));
      expect(fetchMock).toHaveBeenCalledTimes(2);
      finishFirst.current?.(jsonResponse(stats()));
    } finally {
      finishFirst.current?.(jsonResponse(stats()));
      dispose();
    }
  });


  test("PIN の初回認証に成功したあとは Cookie だけで定期取得する", async () => {
    // PIN が通るとサーバーはセッション Cookie を発行する。それ以降は Cookie だけで届く振る舞いを真似る
    let cookieSet = false;
    const { dispose, fetchMock } = await renderAdmin(async (_path, init) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      if (headers.Authorization) {
        cookieSet = true;
        return jsonResponse(stats());
      }
      return cookieSet ? jsonResponse(stats()) : forbiddenResponse();
    });
    try {
      await submitToken("13572468");
      expect(document.body.textContent).toContain("状態");
      await new Promise((resolve) => setTimeout(resolve, 2100));
      const calls = fetchMock.mock.calls;
      const explicitIndex = calls.findIndex(([, init]) => Boolean((init?.headers as Record<string, string> | undefined)?.Authorization));
      expect(explicitIndex).toBeGreaterThanOrEqual(0);
      expect(calls.length).toBeGreaterThan(explicitIndex + 1);
      for (const [, init] of calls.slice(explicitIndex + 1)) {
        expect((init?.headers as Record<string, string> | undefined)?.Authorization).toBeUndefined();
      }
    } finally {
      dispose();
    }
  });


  test("初回認証が通信エラーでも入力フォームへ戻し、定期取得で再送しない", async () => {
    const { dispose, fetchMock } = await renderAdmin((_path, init) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      if (!headers.Authorization) return Promise.resolve(forbiddenResponse());
      return Promise.reject(new TypeError("network down"));
    });
    try {
      await submitToken("13572468");
      expect(document.querySelector("form input[type=password]")).not.toBeNull();
      const callsAtError = fetchMock.mock.calls.length;
      await new Promise((resolve) => setTimeout(resolve, 2100));
      expect(fetchMock.mock.calls.length).toBe(callsAtError);
    } finally {
      dispose();
    }
  });

  test("照合の確定が期限切れのときはログアウトを呼ばず、入力フォームへ戻す", async () => {
    // サーバーは Cookie を発行する前に拒否している。ログアウトを呼ぶと別タブの有効なセッションまで消える
    const { dispose, fetchMock } = await renderAdmin(async (_path, init) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      if (!headers.Authorization) return forbiddenResponse();
      return { ok: false, json: async () => ({ error: "auth-expired" }), headers: { get: () => null } } as unknown as Response;
    });
    try {
      await submitToken("13572468");
      await flush(5);
      expect(document.querySelector("form input[type=password]")).not.toBeNull();
      expect(fetchMock.mock.calls.map(([path]) => path)).not.toContain("/api/admin/logout");
    } finally {
      dispose();
    }
  });

  test.each([
    ["同期クイズを開始", { ok: true, status: 200, body: { ok: true, alreadyStarted: true } }, "同期クイズはすでに始まっています"],
    ["受付を開始", { ok: false, status: 409, body: { error: "invalid-transition", reason: "sync-started" } }, "次の回にはリセットが必要です"],
  ])("開始後に「%s」を押すと、理由を案内する", async (label, reply, message) => {
    const { dispose } = await renderAdmin(async (_path, init) =>
      init?.method === "POST"
        ? { ok: reply.ok, status: reply.status, json: async () => reply.body, headers: { get: () => null } } as unknown as Response
        : jsonResponse(stats({ eventStatus: "closed" })),
    );
    window.confirm = () => true;
    try {
      await flush(5);
      [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.includes(label))?.click();
      await flush(5);
      expect(document.querySelector("[role=alert]")?.textContent).toContain(message);
    } finally {
      dispose();
    }
  });

  test("初回の照合が終わるまで管理操作を押せない", async () => {
    const finishFirst: { current?: (res: Response) => void } = {};
    let first = true;
    const { dispose } = await renderAdmin((_path, init) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      if (!headers.Authorization) return Promise.resolve(forbiddenResponse());
      if (first) {
        first = false;
        return new Promise<Response>((resolve) => {
          finishFirst.current = resolve;
        });
      }
      return Promise.resolve(jsonResponse(stats()));
    });
    try {
      await submitToken("13572468");
      const button = [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.includes("受付を開始"));
      expect(button?.disabled).toBe(true);
    } finally {
      finishFirst.current?.(jsonResponse(stats()));
      dispose();
    }
  });

  test("Cookie が無効なブラウザーでは案内してフォームへ戻す", async () => {
    // 正しい PIN でもセッション Cookie が残らない環境では、そのまま進むと以降の操作がすべて 403 になる。
    // サインインを確定せず、Cookie を有効にする案内を出す
    const { dispose } = await renderAdmin(async (path, init) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      if (path === "/api/admin/logout") return jsonResponse({ ok: true });
      return headers.Authorization ? jsonResponse(stats()) : forbiddenResponse();
    });
    try {
      await submitToken("13572468");
      await flush(5);
      expect(document.body.textContent).toContain("Cookie を有効にしてから入り直してください");
      expect(document.querySelector("form input[type=password]")).not.toBeNull();
    } finally {
      dispose();
    }
  });

  test("Cookie 確認が通信障害で失敗するときはログアウトを確かめて通信の案内を出す", async () => {
    // 403 ではなく切断・タイムアウトのときは Cookie の有無を判別できない。発行済みのセッションが残り得るので
    // ログアウトを呼び、案内は通信の失敗にする（共有端末で再読み込みだけで入れる状態を残さない）
    // 最初のセッション確認（PIN 入力前）は通常どおり 403 を返し、PIN 認証の成功後にだけ通信が切れた状態を作る
    let pinAccepted = false;
    const { dispose } = await renderAdmin(async (path, init) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      if (path === "/api/admin/logout") return jsonResponse({ ok: true });
      if (headers.Authorization) {
        pinAccepted = true;
        return jsonResponse(stats());
      }
      if (pinAccepted) throw new TypeError("network error");
      return forbiddenResponse();
    });
    try {
      await submitToken("13572468");
      await flush(5);
      expect(document.body.textContent).toContain("認証の確認の途中で通信が切れました");
      expect(document.body.textContent).not.toContain("Cookie を有効にしてから入り直してください");
      expect(document.querySelector("form input[type=password]")).not.toBeNull();
    } finally {
      dispose();
    }
  });

  test("管理画面からログアウトすると入力フォームへ戻る", async () => {
    let cookieSet = false;
    const { dispose } = await renderAdmin(async (path, init) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      if (path === "/api/admin/logout") return jsonResponse({ ok: true });
      if (headers.Authorization) {
        cookieSet = true;
        return jsonResponse(stats());
      }
      return cookieSet ? jsonResponse(stats()) : forbiddenResponse();
    });
    try {
      await submitToken("13572468");
      expect(document.body.textContent).toContain("状態");
      const button = [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.includes("ログアウト"));
      expect(button).toBeDefined();
      button?.click();
      await flush(5);
      expect(document.querySelector("form input[type=password]")).not.toBeNull();
    } finally {
      dispose();
    }
  });



  test("使えるトークンでは管理情報を取得してサインインする", async () => {
    const { dispose, fetchMock } = await renderAdmin(async (_path, init) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      return headers.Authorization ? jsonResponse(stats()) : forbiddenResponse();
    });
    try {
      await submitToken("0123456789abcdef0123456789abcdef");
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/admin/stats",
        expect.objectContaining({ headers: expect.objectContaining({ Authorization: "Bearer 0123456789abcdef0123456789abcdef" }) }),
      );
      expect(document.body.textContent).toContain("状態");
      expect(document.querySelector("form input[type=password]")).toBeNull();
    } finally {
      dispose();
    }
  });
});
