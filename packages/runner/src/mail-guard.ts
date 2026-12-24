/** Runtime permissions follow extracted paid-mail values, not mutable project YAML. */
export function createMailGuard() {
  const entries = new Map<string, Set<string>>();
  const forms = (value: string) => [value, encodeURIComponent(value)];
  const includes = (input: unknown, value: string): boolean => {
    if (typeof input === 'string') return forms(value).some((form) => input.includes(form));
    if (Array.isArray(input)) return input.some((part) => includes(part, value));
    if (input && typeof input === 'object') return Object.values(input).some((part) => includes(part, value));
    return false;
  };
  function capture(value: string, origins: string[]) {
    if (!value) return;
    const previous = entries.get(value);
    entries.set(value, new Set(previous ? origins.filter((origin) => previous.has(origin)) : origins));
  }
  return {
    capture,
    derive(value: string) {
      // A later take can extract a substring of a value already placed in the app.
      for (const [secret, origins] of [...entries]) if (value && forms(secret).some((form) => form.includes(value))) capture(value, [...origins]);
    },
    contains(input: unknown) { return [...entries.keys()].some((secret) => includes(input, secret)); },
    assert(input: unknown, destination: string) {
      let origin = ''; try { origin = new URL(destination).origin; } catch { /* denied below */ }
      for (const [secret, origins] of entries) if (includes(input, secret) && !origins.has(origin)) throw new Error('Mail value destination is not authorized; reconnect mail with the intended application origin');
    },
  };
}
export type MailGuard = ReturnType<typeof createMailGuard>;

/** Follow HTTP redirects one at a time, checking each destination before sending.
 * Browser routing otherwise treats a redirect chain as one request. */
export async function gotoWithMailGuard(page: import('playwright').Page, url: string, guard: MailGuard, timeoutMs: number): Promise<void> {
  const { blockedSite } = await import('@gnosis-echo/core');
  if (page.context().serviceWorkers().length) throw new Error('Open verification links in an isolated run without service workers');
  const deadline = Date.now() + timeoutMs;
  let next: string | undefined;
  let failure: Error | undefined;
  let intercepted = false;
  const handler = async (route: import('playwright').Route) => {
    if (!route.request().isNavigationRequest() || route.request().frame() !== page.mainFrame()) return route.fallback();
    intercepted = true;
    try {
      const target = route.request().url();
      guard.assert(url, target);
      if (blockedSite(target)) throw new Error('This mail destination is blocked');
      const response = await route.fetch({ maxRedirects: 0, timeout: Math.max(1, deadline - Date.now()) });
      if ([301,302,303,307,308].includes(response.status())) {
        const location = response.headers().location;
        if (!location) throw new Error('Invalid verification link redirect');
        next = new URL(location, target).href;
        guard.assert(url, next);
        if (blockedSite(next)) throw new Error('This mail destination is blocked');
        // The next browser navigation is a new, checked request (not an automatic redirect).
        await route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>Continue verification</title>' });
      } else await route.fulfill({ response, headers: { ...response.headers(), 'referrer-policy': 'no-referrer' } });
      await response.dispose();
    } catch {
      failure = new Error('Verification link was blocked or failed; only the explicitly allowed mail destination may receive it');
      await route.abort().catch(() => {});
    }
  };
  await page.route('**/*', handler);
  try {
    let target = url;
    for (let i = 0; i < 10; i++) {
      if (Date.now() >= deadline) throw new Error('Verification link timed out');
      next = undefined; intercepted = false;
      try { await page.goto(target, { waitUntil: 'domcontentloaded', timeout: Math.max(1, deadline - Date.now()) }); }
      catch { throw failure ?? new Error('Verification link could not be opened'); }
      if (failure) throw failure;
      if (!intercepted) throw new Error('Verification link routing could not be verified');
      if (!next) return;
      target = next;
    }
    throw new Error('Too many verification link redirects');
  } finally { await page.unroute('**/*', handler); }
}
