import { CHECK_REGISTRY } from './registry.js';
import type { CheckContext, CheckResult, CheckRunOptions } from './types.js';

/** Runs deterministic checks against already-extracted page facts; it performs no network requests. */
export function runPageChecks(context: CheckContext, options: CheckRunOptions = {}): CheckResult[] {
  const enabled = options.enabledChecks ? new Set(options.enabledChecks) : null;
  const disabled = new Set(options.disabledChecks ?? []);

  return CHECK_REGISTRY
    .filter((check) => check.scope === 'page' && check.defaultEnabled)
    .filter((check) => enabled === null || enabled.has(check.id))
    .filter((check) => !disabled.has(check.id))
    .map((check) => check.run(context));
}
