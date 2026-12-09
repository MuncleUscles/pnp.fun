export const STUDIO_RATE_LIMIT_CODE = -32029;

const numericFields = [
  ['retry_after_seconds', 'retryAfterSeconds'],
  ['limit', 'limit'],
  ['current', 'current'],
];

export function rpcRateLimit(error) {
  let info = null;
  let sawPerDay = false;
  // SDK wrappers may preserve the code only in the original cause.
  for (let depth = 0; depth < 8 && error && typeof error === 'object'; depth++, error = error.cause) {
    if (typeof error.message === 'string' && /per day/i.test(error.message)) sawPerDay = true;
    if (error.code !== STUDIO_RATE_LIMIT_CODE) continue;
    info ??= {};
    const data = error.data;
    for (const [field, key] of numericFields) {
      const value = data?.[field];
      if (Number.isSafeInteger(value) && value >= 0) info[key] ??= value;
    }
    if (data?.bucket === 'standard') info.bucket = 'standard';
    if (data?.window === 'hour' || data?.window === 'day') info.window ??= data.window;
  }
  if (info && !info.window && sawPerDay) info.window = 'day';
  return info;
}

export function isDailyStudioQuotaError(error) {
  return rpcRateLimit(error)?.window === 'day';
}
