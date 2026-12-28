import { expect, test as base, type Page } from '@playwright/test';

const api = 'http://localhost:3101/api';
const email = 'teacher@demo.local';
const password = 'Classroom123!';

const test = base.extend<{ room: { code: string; title: string; headers: { Authorization: string } } }>({
  room: async ({ request }, use, testInfo) => {
    const login = await request.post(`${api}/auth/login`, { data: { email, password } });
    expect(login.ok()).toBeTruthy();
    const headers = { Authorization: `Bearer ${(await login.json()).token}` };
    const title = `Browser test ${testInfo.title}`.slice(0, 100);
    const created = await request.post(`${api}/rooms`, { headers, data: { title, permanent: true } });
    expect(created.ok()).toBeTruthy();
    const { room: { code } } = await created.json();
    try {
      await use({ code, title, headers });
    } finally {
      await request.post(`${api}/rooms/${code}/end`, { headers });
      await request.delete(`${api}/rooms/${code}`, { headers });
    }
  },
});

async function prepare(page: Page, code: string, name: string) {
  await page.goto(`/?room=${code}`, { waitUntil: 'domcontentloaded' });
  await page.getByLabel('Your name').fill(name);
  await page.getByRole('button', { name: 'Continue' }).click();
}

async function join(page: Page, code: string, name: string) {
  await prepare(page, code, name);
  await expect(page.getByText('Microphone ready', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Turn camera off' }).click();
  await page.getByRole('button', { name: 'Join muted' }).click();
  await expect(page.locator('.connection-pill')).toHaveText('Connected', { timeout: 15_000 });
  await expect(page.getByRole('button', { name: 'Unmute microphone' })).toBeVisible();
}

test('an invite keeps its code across refresh and Back', async ({ page, room }) => {
  await page.setViewportSize({ width: 390, height: 750 });
  await page.goto(`/?room=${room.code}`);
  await expect(page.getByRole('heading', { name: room.title })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Continue' })).toBeInViewport();
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { name: room.title })).toBeVisible();
  await page.getByLabel('Your name').fill('Alex');
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('button', { name: 'Join muted' })).toBeVisible();
  await expect(page.getByLabel('Microphone level')).toBeVisible();
  await page.goBack();
  await expect(page.getByRole('heading', { name: room.title })).toBeVisible();
  expect(new URL(page.url()).searchParams.get('room')).toBe(room.code);
});

test('a phone can open chat with the People drawer visible', async ({ page, browser, baseURL, request, room }) => {
  await page.setViewportSize({ width: 390, height: 750 });
  const desktop = await browser.newContext({ baseURL, permissions: ['camera', 'microphone'] });
  try {
    const listener = await desktop.newPage();
    await Promise.all([join(page, room.code, 'Phone'), join(listener, room.code, 'Listener')]);
    await expect.poll(async () => {
      const response = await request.get(`${api}/rooms/${room.code}/attendance`, { headers: room.headers });
      return (await response.json()).attendance.filter((entry: { leftAt: string | null }) => !entry.leftAt).length;
    }).toBe(2);
    await expect(page.locator('.meeting-people-panel')).toHaveCount(0);
    await page.getByRole('button', { name: /people/i }).first().click();
    await expect(page.getByRole('heading', { name: 'People', exact: true })).toBeVisible();
    await page.getByTitle('Open chat', { exact: true }).click();
    await listener.getByTitle('Open chat', { exact: true }).click();
    await page.getByPlaceholder('Send a message…').fill('Hello from the phone');
    await page.getByRole('button', { name: 'Send message' }).click();
    await expect(listener.getByText('Hello from the phone')).toBeVisible();
  } finally {
    await desktop.close();
  }
});

test('same-name students stay separate and a rejoin preserves attendance identity', async ({ page, browser, baseURL, request, room }) => {
  const secondStudent = await browser.newContext({ baseURL, permissions: ['camera', 'microphone'] });
  try {
    const second = await secondStudent.newPage();
    await Promise.all([join(page, room.code, 'Alex'), join(second, room.code, 'Alex')]);
    const attendance = async () => (await request.get(`${api}/rooms/${room.code}/attendance`, { headers: room.headers })).json();
    await expect.poll(async () => (await attendance()).attendance.length).toBe(2);
    const original = (await attendance()).attendance;
    expect(new Set(original.map((entry: { participantId: string }) => entry.participantId)).size).toBe(2);

    await page.getByTitle('Leave classroom', { exact: true }).click();
    await expect.poll(async () => (await attendance()).attendance.filter((entry: { leftAt: string | null }) => entry.leftAt).length).toBe(1);
    await join(page, room.code, 'Alex');
    await expect.poll(async () => (await attendance()).attendance.filter((entry: { leftAt: string | null }) => entry.leftAt).length).toBe(0);
    expect((await attendance()).attendance.map((entry: { participantId: string }) => entry.participantId).sort())
      .toEqual(original.map((entry: { participantId: string }) => entry.participantId).sort());

    const csv = await request.get(`${api}/rooms/${room.code}/attendance.csv`, { headers: room.headers });
    expect(csv.ok()).toBeTruthy();
    expect((await csv.text()).split('\r\n').slice(1)).toHaveLength(2);

    await page.goto('/');
    await page.getByRole('button', { name: 'Host sign in' }).click();
    await page.getByLabel('Email address').fill(email);
    await page.getByLabel('Password', { exact: true }).fill(password);
    await page.locator('form').getByRole('button', { name: 'Sign in' }).click();
    await page.locator('article').filter({ hasText: room.title }).getByRole('button', { name: /attendance/i }).click();
    await expect(page.getByRole('dialog').getByText('Alex', { exact: true })).toHaveCount(2);
  } finally {
    await secondStudent.close();
  }
});

test('a shared dialog closes on Escape and restores focus', async ({ page }) => {
  await page.goto('/');
  const trigger = page.getByRole('button', { name: 'Schedule for later' });
  await trigger.click();
  const dialog = page.getByRole('dialog', { name: 'Schedule a meeting' });
  await expect(dialog.getByLabel('Meeting title')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
});

test('private notes flush on close and recover after a failed save', async ({ page, room }) => {
  await join(page, room.code, 'Alex');
  const openNotes = async () => {
    await page.getByTitle('More controls').click();
    await page.getByRole('button', { name: /my notes|private notes|^notes$/i }).click();
  };
  await openNotes();
  const content = page.getByRole('textbox', { name: 'Note content' });
  await content.fill('Saved when the panel closes');
  const saved = page.waitForResponse(response => response.url().endsWith('/api/notes') && response.request().method() === 'POST');
  await page.getByRole('button', { name: 'Close panel' }).click();
  expect((await saved).ok()).toBeTruthy();

  await openNotes();
  await expect(content).toHaveValue('Saved when the panel closes');
  await page.route('**/api/notes', async (route) => {
    if (route.request().method() === 'POST') await route.abort();
    else await route.continue();
  });
  await content.fill('Recovered after failed sync');
  await page.getByRole('button', { name: 'Close panel' }).click();
  await join(page, room.code, 'Alex');
  await openNotes();
  await expect(content).toHaveValue('Recovered after failed sync');
  await page.unroute('**/api/notes');
  await page.getByRole('button', { name: 'Retry sync' }).click();
  await expect(page.getByText('Saved privately', { exact: true })).toBeVisible();
});

test('the Android-sized home gives joining priority and still offers hosting', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Join a class' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Join meeting' })).toBeInViewport();
  await expect(page.getByRole('heading', { name: 'Classroom home' })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Download Judo Android app' })).toBeInViewport();
  await expect(page.getByRole('link', { name: 'ARNAB', exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await page.getByLabel('Your name').fill('Avery');
  await page.getByLabel('Meeting code or invite link').fill('ABCD');
  const dock = page.getByRole('navigation', { name: 'Classroom home' });
  await dock.getByRole('button', { name: 'Host' }).click();
  await expect(page.getByRole('heading', { name: 'Host a meeting' })).toBeVisible();
  await page.goBack();
  await expect(page.getByLabel('Your name')).toHaveValue('Avery');
  await expect(page.getByLabel('Meeting code or invite link')).toHaveValue('ABCD');
  await dock.getByRole('button', { name: 'Host' }).click();
  await page.reload();
  await page.getByRole('button', { name: 'Schedule for later' }).click();
  await expect(page.getByRole('dialog', { name: 'Schedule a meeting' })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Host sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Welcome back.' })).toBeVisible();
  expect(await page.evaluate(() => window.dispatchEvent(new Event('judo-back', { cancelable: true })))).toBe(false);
  await expect(page.getByRole('heading', { name: 'Host a meeting' })).toBeVisible();
  await dock.getByRole('button', { name: 'Join' }).click();
  await expect(page.getByRole('heading', { name: 'Join a class' })).toBeVisible();
});

test('a small phone keeps call actions reachable and handles Android Back in order', async ({ page, room }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await join(page, room.code, 'Alex');
  for (const label of ['Unmute microphone', 'Turn camera on', 'Open chat', 'More controls', 'Leave classroom']) {
    const control = page.getByTitle(label, { exact: true });
    await expect(control).toBeInViewport();
    expect((await control.boundingBox())?.width).toBeGreaterThanOrEqual(44);
  }
  await page.getByTitle('More controls').click();
  await expect(page.getByRole('dialog', { name: 'Meeting controls' })).toBeVisible();
  await page.getByRole('button', { name: 'People', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'People', exact: true })).toBeVisible();

  const androidBack = () => page.evaluate(() => window.dispatchEvent(new Event('judo-back', { cancelable: true })));
  expect(await androidBack()).toBe(false);
  await expect(page.getByRole('heading', { name: 'People', exact: true })).toBeHidden();
  expect(await androidBack()).toBe(false);
  await expect(page.getByRole('dialog', { name: 'Leave this class?' })).toBeVisible();
  await page.getByRole('button', { name: 'Stay in class' }).click();

  await page.getByTitle('Open chat').click();
  const composer = page.getByPlaceholder('Send a message…');
  await composer.focus();
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('judo-keyboard', { detail: { visible: true } })));
  await expect(page.getByTitle('Leave classroom')).toBeHidden();
  await expect(composer).toBeInViewport();
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('judo-keyboard', { detail: { visible: false } })));
  await expect(page.getByTitle('Leave classroom')).toBeInViewport();
});


test('desktop shows both workspaces and preserves a join form across resize', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Classroom home' })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Download Judo Android app' })).toHaveAttribute('href', /\/downloads\/android\/latest\.apk$/);
  await expect(page.getByRole('link', { name: 'ARNAB', exact: true })).toBeVisible();
  const join = page.getByRole('region', { name: 'Join a class' });
  const host = page.getByRole('region', { name: 'Host a meeting' });
  const bounds = await join.boundingBox();
  expect((await host.boundingBox())!.x).toBeGreaterThanOrEqual(bounds!.x + bounds!.width);
  await expect(page.getByRole('button', { name: 'Schedule for later' })).toBeInViewport();
  await page.getByLabel('Your name').fill('Avery');
  await page.setViewportSize({ width: 375, height: 667 });
  await expect(join).toBeVisible();
  await expect(host).toBeHidden();
  await expect(page.getByLabel('Your name')).toHaveValue('Avery');
});

test('the Android WebView layout exposes native settings and the mobile host view', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, userAgent: 'Mozilla/5.0 Android JudoAndroidApp', viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    await page.addInitScript(() => Object.assign(window, { JudoNative: { openSettings: () => document.body.dataset.opened = 'settings' } }));
    await page.goto('/');
    await page.getByRole('button', { name: 'App settings' }).click();
    await expect(page.locator('body')).toHaveAttribute('data-opened', 'settings');
    await page.getByRole('button', { name: 'Host', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Create a reusable room' })).toBeVisible();
    expect(await page.evaluate(() => window.dispatchEvent(new Event('judo-back', { cancelable: true })))).toBe(false);
    await expect(page.getByLabel('Meeting code or invite link')).toBeInViewport();
    await expect(page.getByRole('link', { name: 'Download Judo Android app' })).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Classroom home' })).toHaveCount(0);
  } finally {
    await context.close();
  }
});
