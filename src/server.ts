import express from "express";
import { createApp } from "./app";
import { loadConfig } from "./config";
import { CompanySync, RoleSync } from "./execution/companySync";
import { Executor } from "./execution/executor";
import { COMPANIES, ROLES } from "./mapping/boards";
import { Worker } from "./execution/worker";
import { createLogger } from "./logger";
import { MondayClient } from "./monday/client";
import { SchemaGuard } from "./monday/schema";
import { Store } from "./store/store";

/**
 * Unconfigured mode: monday code only lets you set env vars after a first successful
 * deploy, and a deploy succeeds only if the container listens. So with invalid config we
 * listen on PORT, report the problem, and refuse all work (503) instead of crashing.
 */
function startUnconfigured(reason: string): never {
  const port = Number(process.env.PORT) || 8080;
  const app = express();
  app.get("/healthz", (_req, res) => res.status(503).json({ ok: false, configured: false, reason }));
  app.use((_req, res) => res.status(503).json({ error: "service not configured", reason }));
  app.listen(port, () => console.error(`UNCONFIGURED: ${reason}. Listening on ${port}, refusing all requests.`));
  return undefined as never;
}

let loaded: ReturnType<typeof loadConfig> | undefined;
try {
  loaded = loadConfig();
} catch (e) {
  startUnconfigured((e as Error).message);
}
if (loaded) main(loaded);

function main(config: ReturnType<typeof loadConfig>): void {
const log = createLogger(config.LOG_LEVEL);
const store = new Store(config.DB_PATH, Date.now, config.LEASE_SECONDS * 1000, config.MAX_ATTEMPTS);
const api = new MondayClient({ token: config.MONDAY_API_TOKEN, apiVersion: config.MONDAY_API_VERSION });
// Companies board: its own client with a short timeout and one read retry (engineering judgment), so a slow companies
// board can never hold up applying approvals for long.
const companySync = config.COMPANY_BOARD_SYNC
  ? new CompanySync(
      new MondayClient({ token: config.MONDAY_API_TOKEN, apiVersion: config.MONDAY_API_VERSION, readRetries: 1, timeoutMs: 10_000 }),
      COMPANIES,
      log,
    )
  : undefined;
// Roles board: the same kind of separate short-timeout client (ROLE_BOARD_SYNC).
const roleSync = config.ROLE_BOARD_SYNC
  ? new RoleSync(
      new MondayClient({ token: config.MONDAY_API_TOKEN, apiVersion: config.MONDAY_API_VERSION, readRetries: 1, timeoutMs: 10_000 }),
      ROLES,
      log,
    )
  : undefined;
const executor = new Executor({
  api,
  store,
  schema: new SchemaGuard(api),
  log,
  convert: { phoneCountry: config.DEFAULT_PHONE_COUNTRY },
  registrationApply: config.REGISTRATION_APPLY,
  registrationLinkEmptyEmail: config.REGISTRATION_LINK_EMPTY_EMAIL,
  referralApply: config.REFERRAL_APPLY,
  failureReasonWrite: config.FAILURE_REASON_WRITE,
  companySync,
  roleSync,
  registrationDepartmentOther: config.REGISTRATION_DEPARTMENT_OTHER,
  parentStatusRuleV2: config.PARENT_STATUS_RULE_V2,
  registrationLinkEducation: config.REGISTRATION_LINK_EDUCATION,
  registrationLinkFillEmpty: config.REGISTRATION_LINK_FILL_EMPTY,
  referralToAlumni: config.REFERRAL_TO_ALUMNI,
  maxAttemptsReason: config.MAX_ATTEMPTS_REASON,
});
log.info("referral_to_alumni", { enabled: config.REFERRAL_TO_ALUMNI });
log.info("max_attempts_reason", { enabled: config.MAX_ATTEMPTS_REASON });
const linkOn = config.REGISTRATION_APPLY && config.REGISTRATION_LINK_EMPTY_EMAIL;
log.info("parent_status_rule_v2", { enabled: config.PARENT_STATUS_RULE_V2 });
log.info("registration_link_education", { enabled: linkOn && config.REGISTRATION_LINK_EDUCATION });
log.info("registration_link_fill_empty", { enabled: linkOn && config.REGISTRATION_LINK_FILL_EMPTY });
log.info("registration_apply", { enabled: config.REGISTRATION_APPLY });
log.info("registration_link_empty_email", { enabled: config.REGISTRATION_APPLY && config.REGISTRATION_LINK_EMPTY_EMAIL });
log.info("company_board_sync", { enabled: config.COMPANY_BOARD_SYNC, configured: companySync?.enabled ?? false });
log.info("role_board_sync", { enabled: config.ROLE_BOARD_SYNC, configured: roleSync?.enabled ?? false });
log.info("registration_department_other", { enabled: config.REGISTRATION_APPLY && config.REGISTRATION_DEPARTMENT_OTHER });
log.info("referral_apply", { enabled: config.REFERRAL_APPLY });
const worker = new Worker(store, executor, log);
const app = createApp({ store, log, config, executor, kick: () => worker.kick(20_000) });

const server = app.listen(config.PORT, () => {
  log.info("listening", { port: config.PORT });
  if (!config.WEBHOOK_TOKEN && !config.MONDAY_SIGNING_SECRET) log.warn("webhook endpoint has no authentication configured");
});
worker.start();

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    worker.stop();
    server.close(() => {
      store.close();
      process.exit(0);
    });
  });
}
}
