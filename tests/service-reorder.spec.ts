import { test, expect, type Page, type Route } from '@playwright/test';

// 서비스 순서 바꾸기(관리 화면 손잡이)와 그 순서를 쓰는 화면을 확인한다.
// Supabase 요청은 모두 page.route 로 가로채므로 실제 DB 없이 돈다(NEXT_PUBLIC_SUPABASE_* 는 아무 값이나 되면 된다).

interface MockService {
  id: string;
  name: string;
  url: string;
  threshold_ms: number;
  created_at: string;
  sort_order: number;
}

const SERVICES: MockService[] = Array.from({ length: 16 }, (_, i) => {
  const n = String(i + 1).padStart(2, '0');
  return {
    id: `00000000-0000-4000-8000-0000000000${n}`,
    name: `Service ${n}`,
    url: `https://service-${n}.example.com`,
    threshold_ms: 3000,
    created_at: `2026-01-${n}T00:00:00Z`,
    sort_order: i + 1,
  };
});

const names = (ids: string[]) => ids.map((id) => SERVICES.find((s) => s.id === id)?.name);

function fakeJwt() {
  const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const exp = Math.floor(Date.now() / 1000) + 3600;
  return `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: 'u1', email: 'admin@example.com', role: 'authenticated', exp })}.sig`;
}

interface Backend {
  reorderCalls: string[][];
  serviceQueries: URL[];
  failReorder: boolean;
}

async function mockSupabase(page: Page, opts: { summaries?: object[] } = {}): Promise<Backend> {
  const backend: Backend = { reorderCalls: [], serviceQueries: [], failReorder: false };
  let order = SERVICES.map((s) => s.id);
  const json = (route: Route, body: unknown, status = 200) =>
    route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

  // 나중에 등록한 route 가 먼저 맞춰진다. 맨 처음 것은 나머지 REST 요청의 기본값이다.
  await page.route('**/rest/v1/**', (route) => json(route, []));
  await page.route('**/rest/v1/daily_status_summary**', (route) => json(route, opts.summaries ?? []));
  await page.route('**/rest/v1/services**', (route) => {
    backend.serviceQueries.push(new URL(route.request().url()));
    const byId = new Map(SERVICES.map((s) => [s.id, s]));
    return json(
      route,
      order.map((id, i) => ({ ...byId.get(id), sort_order: i + 1, service_status_logs: [] })),
    );
  });
  await page.route('**/rest/v1/rpc/reorder_services', (route) => {
    const ids = (route.request().postDataJSON() as { ids: string[] }).ids;
    backend.reorderCalls.push(ids);
    if (backend.failReorder) {
      return json(route, { code: '42501', message: 'not permitted', details: null, hint: null }, 403);
    }
    order = ids;
    return route.fulfill({ status: 204, body: '' });
  });
  await page.route('**/rest/v1/users**', (route) =>
    json(route, {
      id: 'u1',
      email: 'admin@example.com',
      name: 'Admin',
      role: 'admin',
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
    }),
  );
  const user = {
    id: 'u1',
    aud: 'authenticated',
    role: 'authenticated',
    email: 'admin@example.com',
    app_metadata: {},
    user_metadata: {},
    created_at: '2026-01-01T00:00:00Z',
  };
  await page.route('**/auth/v1/user**', (route) => json(route, user));
  await page.route('**/auth/v1/token**', (route) =>
    json(route, {
      access_token: fakeJwt(),
      token_type: 'bearer',
      expires_in: 3600,
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      refresh_token: 'refresh-token',
      user,
    }),
  );
  return backend;
}

async function openAdmin(page: Page) {
  await page.goto('/?enable_login=true');
  await page.getByRole('button', { name: 'Login' }).click();
  await page.locator('#email').fill('admin@example.com');
  await page.locator('#password').fill('password');
  await page.locator('button[type="submit"]').click();
  await expect(page.locator('#email')).toBeHidden();
  await page.goto('/admin');
  await expect(page.getByRole('button', { name: /^Reorder Service 01/ })).toBeVisible();
}

async function rowOrder(page: Page) {
  const labels = await page.getByRole('button', { name: /^Reorder / }).evaluateAll((els) =>
    els.map((el) => el.getAttribute('aria-label') ?? ''),
  );
  return labels.map((l) => l.replace(/^Reorder (.+), position .*$/, '$1'));
}

const grip = (page: Page, name: string) => page.getByRole('button', { name: new RegExp(`^Reorder ${name},`) });

// 손잡이 가운데를 잡고 targetY(뷰포트 기준)까지 끈다
async function dragGrip(page: Page, name: string, targetY: number, opts: { holdMs?: number; release?: boolean } = {}) {
  const box = (await grip(page, name).boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, targetY, { steps: 20 });
  if (opts.holdMs) await page.waitForTimeout(opts.holdMs);
  if (opts.release !== false) await page.mouse.up();
}

test.describe('Admin - service reorder', () => {
  test('drag with the handle moves a service and saves the whole order once', async ({ page }) => {
    const backend = await mockSupabase(page);
    await page.setViewportSize({ width: 1280, height: 1600 });
    await openAdmin(page);
    expect(backend.serviceQueries.some((u) => u.searchParams.get('order')?.startsWith('sort_order.asc'))).toBe(true);

    const first = (await grip(page, 'Service 01').boundingBox())!;
    await dragGrip(page, 'Service 16', first.y + 4);

    await expect.poll(() => rowOrder(page)).toEqual(['Service 16', ...SERVICES.slice(0, 15).map((s) => s.name)]);
    await expect(page.getByRole('status')).toContainText('Order saved');
    expect(backend.reorderCalls).toHaveLength(1);
    expect(names(backend.reorderCalls[0])).toEqual(await rowOrder(page));
  });

  test('dragging to the window edge scrolls the page', async ({ page }) => {
    const backend = await mockSupabase(page);
    await page.setViewportSize({ width: 1280, height: 600 });
    await openAdmin(page);

    await grip(page, 'Service 16').scrollIntoViewIfNeeded();
    const before = await page.evaluate(() => window.scrollY);
    expect(before).toBeGreaterThan(0);
    await dragGrip(page, 'Service 16', 4, { holdMs: 2500 });

    expect(await page.evaluate(() => window.scrollY)).toBeLessThan(before);
    await expect.poll(() => rowOrder(page).then((o) => o[0])).toBe('Service 16');
    expect(backend.reorderCalls).toHaveLength(1);
  });

  test('Escape cancels a drag without saving', async ({ page }) => {
    const backend = await mockSupabase(page);
    await page.setViewportSize({ width: 1280, height: 1600 });
    await openAdmin(page);

    const first = (await grip(page, 'Service 01').boundingBox())!;
    await dragGrip(page, 'Service 05', first.y + 4, { release: false });
    await page.keyboard.press('Escape');
    await page.mouse.up();

    await expect(page.getByRole('status')).toContainText('Move cancelled');
    expect(await rowOrder(page)).toEqual(SERVICES.map((s) => s.name));
    expect(backend.reorderCalls).toHaveLength(0);
  });

  test('arrow keys on the handle move one step and keep focus', async ({ page }) => {
    const backend = await mockSupabase(page);
    await openAdmin(page);

    await grip(page, 'Service 03').focus();
    await page.keyboard.press('ArrowUp');
    await expect.poll(() => rowOrder(page).then((o) => o.slice(0, 3))).toEqual(['Service 01', 'Service 03', 'Service 02']);
    await expect(grip(page, 'Service 03')).toBeFocused();
    await expect(page.getByRole('status')).toContainText('Order saved');

    await page.keyboard.press('ArrowDown');
    await expect.poll(() => rowOrder(page).then((o) => o.slice(0, 3))).toEqual(['Service 01', 'Service 02', 'Service 03']);
    await expect(grip(page, 'Service 03')).toBeFocused();
    await expect.poll(() => backend.reorderCalls.length).toBe(2);
  });

  test('a failed save puts the old order back and shows the error', async ({ page }) => {
    const backend = await mockSupabase(page);
    backend.failReorder = true;
    await openAdmin(page);

    await grip(page, 'Service 02').focus();
    await page.keyboard.press('ArrowUp');

    await expect(page.getByText(/Failed to save the new order: not permitted/)).toBeVisible();
    await expect(page.getByRole('status')).toContainText('Order not saved');
    expect(await rowOrder(page)).toEqual(SERVICES.map((s) => s.name));
    expect(backend.reorderCalls).toHaveLength(1);
  });
});

test('dashboard reads services in sort order', async ({ page }) => {
  const backend = await mockSupabase(page);
  await page.goto('/');
  await expect.poll(() => backend.serviceQueries.length).toBeGreaterThan(0);
  expect(backend.serviceQueries.every((u) => u.searchParams.get('order')?.startsWith('sort_order.asc'))).toBe(true);
});

test('history day detail lists services in sort order', async ({ page }) => {
  const today = new Date();
  const key = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
  // service_id 순(서버 정렬)과 sort_order 가 다르게 섞어 둔다
  const picks = [
    { s: SERVICES[0], sort: 3 },
    { s: SERVICES[1], sort: 1 },
    { s: SERVICES[2], sort: 2 },
  ];
  const summaries = picks.map(({ s, sort }, i) => ({
    id: `sum-${i}`,
    service_id: s.id,
    date: key,
    status: 'OK',
    ok_count: 96,
    warn_count: 0,
    error_count: 0,
    avg_response_time: 120,
    updated_at: `${key}T12:00:00Z`,
    services: { name: s.name, url: s.url, sort_order: sort },
  }));
  await mockSupabase(page, { summaries });
  await page.goto('/history');
  await page.locator(`[title^="${today.toLocaleDateString('ko-KR')} ·"]`).first().click();

  const ys = await Promise.all(
    ['Service 02', 'Service 03', 'Service 01'].map(async (n) => (await page.getByText(n, { exact: true }).boundingBox())!.y),
  );
  expect(ys[0]).toBeLessThan(ys[1]);
  expect(ys[1]).toBeLessThan(ys[2]);
});
