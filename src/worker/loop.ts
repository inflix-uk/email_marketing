import { collections, DatabaseNotConfiguredError, globalCollections } from "@/db";
import { runWithBusiness } from "@/lib/business-context";
import { allBusinessIds } from "@/lib/businesses";
import { processDueAutomations } from "@/lib/automations";
import { processCampaignTypes } from "@/lib/campaign-types";
import { getSettings, isDevMailer, type AppSettings } from "@/lib/settings";
import {
  finalizeCampaigns,
  getCampaignsStats,
  pauseCampaignIfBouncing,
  processBatch,
  recoverStuckSends,
  startDueScheduledCampaigns,
  utcDayKey,
} from "@/lib/sending";

const IDLE_POLL_MS = 2_000;
const ERROR_BACKOFF_MS = 5_000;
const CONFIG_BACKOFF_MS = 60_000;
const SETUP_RETRY_MS = 10_000;
const RECOVERY_INTERVAL_MS = 60_000;
/** Poll interval once today's send limit is used up (nothing can go out until 00:00 UTC or a settings change). */
const LIMIT_POLL_MS = 30_000;

export interface WorkerOptions {
  /** Abort to stop gracefully: in-flight emails finish, then the loop exits. */
  signal: AbortSignal;
  /** Exit as soon as there is nothing due (cron-style runs, tests). */
  once?: boolean;
  /** Only touch these campaigns (tests). Also turns automation emails off unless `automations` is true. */
  campaignIds?: string[];
  /** Send due automation emails on every tick. Default: on, except in campaign-scoped runs. */
  automations?: boolean;
  log?: (line: string) => void;
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
  });
}

const short = (id: string) => id.slice(0, 8);

export function describeMailer(settings: AppSettings): string {
  if (isDevMailer(settings)) return "dev outbox (data/outbox, nothing is really sent)";
  const { host, port } = settings.smtp;
  return `smtp ${host.trim()}:${port}`;
}

function describeSettings(settings: AppSettings): string {
  const limit = settings.dailySendLimit > 0 ? `, daily limit ${settings.dailySendLimit}` : "";
  return `mode: ${describeMailer(settings)}, rate ${Math.round(settings.sendRatePerSecond * 60)}/min${limit}`;
}

/** The database isn't set up yet, or can't be reached. */
function setupProblem(err: unknown): string {
  if (err instanceof DatabaseNotConfiguredError) return "open /setup in the web app to connect MongoDB";
  const message = err instanceof Error ? err.message : String(err);
  return `database unreachable: ${message}`;
}

function isConnectionError(err: unknown): boolean {
  if (err instanceof DatabaseNotConfiguredError) return true;
  const name = (err as { name?: string })?.name ?? "";
  return /MongoServerSelectionError|MongoNetworkError|MongoNetworkTimeoutError|MongoTopologyClosedError/.test(name);
}

/**
 * Wait until the database is configured and reachable (first run: nothing is
 * set up until /setup has been completed in the web app). Returns false when
 * aborted, or in `once` mode when it isn't ready.
 */
async function waitForDatabase(opts: WorkerOptions, log: (line: string) => void): Promise<boolean> {
  let lastProblem = "";
  let lastLogAt = 0;
  while (!opts.signal.aborted) {
    try {
      await globalCollections();
      return true;
    } catch (err) {
      const problem = setupProblem(err);
      // Retry every 10 s; say so when the reason changes, and about once a minute.
      if (problem !== lastProblem || Date.now() - lastLogAt >= 60_000) {
        log(`[worker] waiting for setup... (${problem})`);
        lastProblem = problem;
        lastLogAt = Date.now();
      }
      if (opts.once) return false;
      await sleep(SETUP_RETRY_MS, opts.signal);
    }
  }
  return false;
}

/** What the worker remembers per business between ticks. */
interface BusinessState {
  /** Last settings line logged, to log changes. */
  settingsLine: string;
  /** UTC day for which "daily limit reached" was already logged. */
  limitLoggedFor: string;
  /** Skip this business until then (mail server problem, daily limit used up, an error). */
  restUntil: number;
  /** Last time stuck sends were re-queued for this business. */
  lastRecovery: number;
  /** A tick of this business is still running (businesses run side by side). */
  running: boolean;
}

interface TickResult {
  busy: boolean;
}

export async function runWorker(opts: WorkerOptions): Promise<void> {
  const { signal } = opts;
  const log = opts.log ?? ((line: string) => console.log(line));
  const scope = opts.campaignIds ? { campaignIds: opts.campaignIds } : {};
  const automations = opts.automations ?? !opts.campaignIds;

  log("[worker] starting");
  if (!(await waitForDatabase(opts, log))) {
    log("[worker] stopped");
    return;
  }
  log("[worker] started - sending for every business, each with its own email server and limits");

  const states = new Map<string, BusinessState>();
  let waitingForDb = false;

  while (!signal.aborted) {
    let busy = false;
    let pause = IDLE_POLL_MS;
    try {
      // Each business is its own workspace: run the usual tick once per business.
      const ids = await allBusinessIds();
      if (waitingForDb) {
        log("[worker] database is back - resuming");
        waitingForDb = false;
      }
      // Businesses run side by side: each has its own email server, pacing and
      // limits, so a slow or broken one never holds up the others.
      const due = ids.flatMap((id) => {
        let state = states.get(id);
        if (!state) {
          state = { settingsLine: "", limitLoggedFor: "", restUntil: 0, lastRecovery: 0, running: false };
          states.set(id, state);
        }
        return state.restUntil > Date.now() || state.running ? [] : [{ id, state }];
      });
      const results = await Promise.allSettled(
        due.map(async ({ id, state }) => {
          state.running = true;
          try {
            const recover = Date.now() - state.lastRecovery > RECOVERY_INTERVAL_MS;
            if (recover) state.lastRecovery = Date.now();
            return await runWithBusiness(id, () => tick(state, { opts, log, scope, automations, recover }));
          } finally {
            state.running = false;
          }
        }),
      );
      for (const r of results) {
        if (r.status === "fulfilled") busy ||= r.value.busy;
        else throw r.reason; // only connection errors get here (tick() handles the rest)
      }
    } catch (err) {
      busy = false;
      if (isConnectionError(err)) {
        if (!waitingForDb) log(`[worker] waiting for setup... (${setupProblem(err)})`);
        waitingForDb = true;
        pause = SETUP_RETRY_MS;
      } else {
        console.error("[worker] loop error (continuing):", err);
        pause = ERROR_BACKOFF_MS;
      }
    }

    if (busy) continue;
    if (opts.once) break;
    await sleep(pause, signal);
  }
  log("[worker] stopped");
}

interface TickContext {
  opts: WorkerOptions;
  log: (line: string) => void;
  scope: { campaignIds?: string[] };
  automations: boolean;
  recover: boolean;
}

/** One pass over the current business (runWithBusiness). Connection errors are thrown; others are logged. */
async function tick(state: BusinessState, ctx: TickContext): Promise<TickResult> {
  const { opts, scope } = ctx;
  const { signal } = opts;
  let tag = "[worker] [business]";
  const log = (line: string) => ctx.log(line.replace(/^\[worker\]/, tag));
  try {
    const settings = await getSettings();
    tag = `[worker] [${settings.businessName || short(settings.businessId ?? "")}]`;
    // Settings are cached for 5 s, so this is cheap; log when they change.
    const current = describeSettings(settings);
    if (current !== state.settingsLine) {
      log(`[worker] ${state.settingsLine ? "settings changed" : "ready"} - ${current}`);
      state.settingsLine = current;
    }

    if (ctx.recover) {
      const n = await recoverStuckSends(undefined, scope);
      if (n > 0) log(`[worker] re-queued ${n} email(s) left mid-send by a stopped worker`);
    }

    const scheduled = await startDueScheduledCampaigns(new Date(), scope);
    for (const c of scheduled.started) {
      log(`[worker] campaign "${c.name}" (${short(c.id)}): scheduled time reached - queued ${c.queued} email(s)`);
    }
    for (const c of scheduled.reverted) {
      log(`[worker] campaign "${c.name}" (${short(c.id)}): could not start, moved back to draft - ${c.reason}`);
    }
    for (const c of scheduled.errors) {
      console.error(`${tag} campaign "${c.name}" (${short(c.id)}): error while starting, will retry`, c.error);
    }

    const batch = await processBatch({ ...scope, shouldStop: () => signal.aborted });
    for (const ab of batch.abDecided) {
      log(`[worker] campaign ${short(ab.campaignId)}: A/B test decided - subject ${ab.winner} wins, sending it to the rest`);
    }
    if (batch.campaignIds.length > 0) await logProgress(batch.campaignIds, log);
    if (batch.dailyLimitReached && state.limitLoggedFor !== utcDayKey()) {
      state.limitLoggedFor = utcDayKey();
      log(`[worker] daily send limit reached (${settings.dailySendLimit}) - the queue continues after 00:00 UTC`);
    }

    const finished = await finalizeCampaigns(scope);
    for (const c of finished) await logFinished(c, log);

    // Campaign types: A/B winners, auto resends, RSS runs (never throws).
    const typed = signal.aborted ? { lines: [], actions: 0 } : await processCampaignTypes(scope);
    for (const line of typed.lines) log(line);

    // Automation emails (welcome series, drips). Their own module; a failure
    // there must never stop campaign sending.
    let automated = 0;
    if (ctx.automations && !signal.aborted) {
      try {
        automated = await processDueAutomations({ signal });
      } catch (err) {
        console.error(`${tag} automation error (continuing):`, err);
      }
    }

    // Only real progress counts as busy, so a failing database can't cause a hot loop.
    const progressed = batch.sent + batch.failed + batch.retried + batch.skipped + (automated > 0 ? automated : 0);
    const busy = progressed > 0 || scheduled.started.length > 0 || finished.length > 0 || typed.actions > 0;
    if (batch.dailyLimitReached && !busy) state.restUntil = Date.now() + LIMIT_POLL_MS;
    if (batch.errors > 0) {
      console.error(`${tag} database error while sending - retrying in 5s`);
      state.restUntil = Date.now() + ERROR_BACKOFF_MS;
      return { busy: false };
    }
    if (batch.configError) {
      // Only this business waits: the others have their own email servers.
      state.restUntil = Date.now() + CONFIG_BACKOFF_MS;
      console.error(
        `\n${tag} !!! MAIL SERVER PROBLEM - sending for this business paused for 60s !!!\n` +
          `${tag} ${batch.configError}\n` +
          `${tag} Check the email sending settings of this business. No emails were marked as failed.\n`,
      );
      return { busy: false };
    }
    return { busy };
  } catch (err) {
    if (isConnectionError(err)) throw err;
    // Only this business waits; the others carry on.
    console.error(`${tag} error - this business retries in 5s:`, err);
    state.restUntil = Date.now() + ERROR_BACKOFF_MS;
    return { busy: false };
  }
}

async function logProgress(ids: string[], log: (line: string) => void): Promise<void> {
  const { campaigns } = await collections();
  const [rows, stats] = await Promise.all([
    campaigns.find({ _id: { $in: ids } }, { projection: { _id: 1, name: 1, totalRecipients: 1 } }).toArray(),
    getCampaignsStats(ids),
  ]);
  for (const c of rows) {
    const s = stats.get(c._id);
    if (!s) continue;
    const extra = [
      s.failed && `${s.failed} failed`,
      s.skipped && `${s.skipped} skipped`,
      s.bounced && `${s.bounced} bounced`,
    ].filter(Boolean);
    log(
      `[worker] campaign "${c.name}" (${short(c._id)}): sent ${s.sent}/${c.totalRecipients || s.total}` +
        (extra.length ? ` (${extra.join(", ")})` : ""),
    );
    // Too many hard bounces: stop before the sender reputation suffers.
    const paused = await pauseCampaignIfBouncing(c._id, s);
    if (paused) log(`[worker] campaign "${c.name}" (${short(c._id)}): PAUSED - ${paused.reason}`);
  }
}

async function logFinished(c: { id: string; name: string }, log: (line: string) => void): Promise<void> {
  const s = (await getCampaignsStats([c.id])).get(c.id);
  log(
    `[worker] campaign "${c.name}" (${short(c.id)}): finished - ${s?.sent ?? 0} sent, ${s?.failed ?? 0} failed, ${s?.skipped ?? 0} skipped`,
  );
}
