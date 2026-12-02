import { createHash } from 'node:crypto';
import { proxyURL } from './proxy-process.mjs';

const officialAPI = 'https://api.commandcode.ai';
const activeStatuses = new Set(['active', 'trialing', 'past_due']);
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

export function nonnegative(value) {
  return Number.isFinite(value) && value >= 0 ? value : undefined;
}

function epoch(value) {
  const result = typeof value === 'string' ? Date.parse(value)
    : typeof value === 'number' && value < 1e12 ? 1000 * value : value;
  return Number.isFinite(result) && result > 0 ? result : undefined;
}

function windowUsage(value, now) {
  const used = nonnegative(value?.used);
  if (used === undefined) return;
  const cap = nonnegative(value.cap);
  const resetAt = epoch(value.resetAt);
  if (resetAt !== undefined && resetAt <= now) return;
  return { used, ...(cap === undefined ? {} : { cap }), ...(resetAt === undefined ? {} : { resetAt }) };
}

function totals(value) {
  const input = nonnegative(value?.totalTokensIn);
  const output = nonnegative(value?.totalTokensOut);
  const fields = Object.fromEntries(Object.entries({
    requests: nonnegative(value?.totalCount),
    input,
    output,
    total: nonnegative(value?.totalTokens) ?? (input !== undefined && output !== undefined ? input + output : undefined),
    cost: nonnegative(value?.totalCost),
  }).filter(([, field]) => field !== undefined));
  return Object.keys(fields).length ? fields : undefined;
}

function accountHash(credential) {
  return credential && createHash('sha256').update(credential.key).digest('hex');
}

function subscribe(job, signal) {
  job.listeners++;
  let abort;
  return new Promise((resolve, reject) => {
    abort = () => reject(signal.reason);
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
    job.promise.then(resolve, reject);
  }).finally(() => {
    signal?.removeEventListener('abort', abort);
    job.listeners--;
    if (!job.listeners && !job.done) job.controller.abort();
  });
}

export function createUsageService({
  getCredential, baseURL = officialAPI, fetch: fetchImpl = fetch, now = Date.now,
  timeoutMs = 25_000, refreshMs = 45_000, failureBackoffMs = 15_000,
}) {
  const base = proxyURL(baseURL);
  let identity;
  let cached;
  let pending;
  let stopped = false;

  function invalidate() {
    pending?.controller.abort();
    pending = undefined;
    cached = undefined;
  }

  async function query(path, params, key, parent) {
    const url = new URL(base + path);
    for (const [name, value] of Object.entries(params)) {
      if (value !== undefined) url.searchParams.set(name, value);
    }

    const controller = new AbortController();
    const abort = () => controller.abort();
    const timer = setTimeout(abort, timeoutMs);
    parent.addEventListener('abort', abort, { once: true });
    if (parent.aborted) abort();
    try {
      const response = await fetchImpl(url, {
        headers: { authorization: 'Bearer ' + key }, redirect: 'error', signal: controller.signal,
      });
      if (!response.ok) return;
      const raw = await response.json();
      if (isRecord(raw) && raw.success !== false) return raw;
    } catch {
      // Keep raw remote errors out of the usage and RPC surfaces.
    } finally {
      clearTimeout(timer);
      parent.removeEventListener('abort', abort);
    }
  }

  async function refresh(credential, previous, signal) {
    const checkedAt = now();
    const unavailable = { state: 'unavailable', source: credential.source, fields: {}, checkedAt };
    const who = await query('/alpha/whoami', { limits: '1' }, credential.key, signal);
    const orgId = typeof who?.org?.id === 'string' && who.org.id ? who.org.id : undefined;
    const personal = who?.org == null && who?.success === true && isRecord(who.user);
    if (!orgId && !personal) return { snapshot: unavailable, failed: true };

    const scoped = { orgId };
    const subscriptionResponse = await query('/alpha/billing/subscriptions', scoped, credential.key, signal);
    const subscription = subscriptionResponse?.data;
    if (!subscriptionResponse) return { snapshot: unavailable, failed: true };
    const periodStart = epoch(subscription?.currentPeriodStart);
    const periodEnd = epoch(subscription?.currentPeriodEnd);
    const current = periodStart !== undefined && periodEnd !== undefined && periodStart <= checkedAt && periodEnd > checkedAt;
    const active = activeStatuses.has(subscription?.status) && (periodEnd === undefined || periodEnd > checkedAt);
    const period = current && active ? { start: periodStart, end: periodEnd } : undefined;
    const plan = active && typeof subscription?.planId === 'string' && /^[a-z0-9_-]{1,64}$/i.test(subscription.planId)
      && !subscription.planId.includes(credential.key)
      ? subscription.planId : undefined;

    const [credits, summary] = await Promise.all([
      query('/alpha/billing/credits', scoped, credential.key, signal),
      period ? query('/alpha/usage/summary', { ...scoped, since: subscription.currentPeriodStart }, credential.key, signal)
        : undefined,
    ]);
    const updatedAt = now();
    // Credits and summary must both have arrived for the same still-current period.
    if (period && period.end <= updatedAt) {
      return { snapshot: { ...unavailable, checkedAt: updatedAt }, failed: true };
    }
    const remaining = nonnegative(credits?.credits?.monthlyCredits);
    const spent = nonnegative(summary?.totalMonthlyCredits);
    const monthly = period && remaining !== undefined && spent !== undefined && Number.isFinite(remaining + spent)
      ? { used: spent, cap: remaining + spent } : undefined;
    const scope = period ? JSON.stringify([orgId ?? null, period.start, period.end]) : undefined;
    const old = scope && previous?.scope === scope ? previous.snapshot.fields : {};
    const fields = {};

    function field(name, value, missed = false) {
      if (value !== undefined) fields[name] = { value, updatedAt, stale: false };
      else if (missed && old[name] && (old[name].value?.resetAt ?? Infinity) > updatedAt) {
        fields[name] = { ...old[name], stale: true };
      }
    }

    field('plan', plan);
    field('fiveHour', windowUsage(credits?.windowLimits?.fiveHour, updatedAt), !credits);
    field('weekly', windowUsage(credits?.windowLimits?.weekly, updatedAt), !credits);
    field('extra', nonnegative(credits?.credits?.purchasedCredits), !credits);
    field('monthly', monthly, !!period && (!credits || !summary));
    field('totals', totals(summary), !!period && !summary);

    const failed = !credits || (!!period && !summary);
    const state = Object.keys(fields).length ? (failed ? 'partial' : 'ready') : 'unavailable';
    return { scope, failed, snapshot: { state, source: credential.source, fields, checkedAt: updatedAt, period } };
  }

  return {
    async load({ force = false, signal } = {}) {
      signal?.throwIfAborted();
      const credential = await getCredential();
      signal?.throwIfAborted();
      if (stopped) return { state: 'unavailable', fields: {} };
      const account = accountHash(credential);
      if (account !== identity) {
        invalidate();
        identity = account;
      }
      if (!account) return { state: 'disconnected', fields: {} };
      if (cached) {
        const { period, fields } = cached.snapshot;
        const at = now();
        if (period?.end <= at || fields.fiveHour?.value.resetAt <= at || fields.weekly?.value.resetAt <= at) {
          cached = undefined;
        }
      }
      if (pending?.controller.signal.aborted) pending = undefined;
      if (!pending && cached && ((!force && now() < cached.nextAt) ||
        (cached.failed && now() < cached.nextAt))) {
        return { ...cached.snapshot, source: credential.source };
      }
      if (!pending) {
        const job = { controller: new AbortController(), listeners: 0, done: false };
        pending = job;
        job.promise = refresh(credential, cached, job.controller.signal).then(async result => {
          if (job.controller.signal.aborted || pending !== job) return { state: 'unavailable', fields: {} };
          const current = await getCredential();
          if (job.controller.signal.aborted || pending !== job || accountHash(current) !== account) {
            return { state: 'unavailable', fields: {} };
          }
          const snapshot = { ...result.snapshot, source: current.source };
          cached = { ...result, snapshot, nextAt: now() + (result.failed ? failureBackoffMs : refreshMs) };
          return snapshot;
        }).finally(() => {
          job.done = true;
          if (pending === job) pending = undefined;
        });
      }
      return subscribe(pending, signal);
    },
    close() {
      stopped = true;
      invalidate();
    },
  };
}
