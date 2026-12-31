export const ONE_RESUME_PER_DAY_ERROR = "One resume per day is allowed";

const DAY_MS = 24 * 60 * 60 * 1000;
const LOCAL_WINDOW_MS = 1000;

export function getResumeGenerationWindowMs(
  nodeEnv: string | undefined = process.env.NODE_ENV,
): number {
  return nodeEnv === "development" ? LOCAL_WINDOW_MS : DAY_MS;
}

export function checkLastResumeCooldown(
  lastCreatedAt: Date | string | null | undefined,
  nowMs: number = Date.now(),
  windowMs: number = getResumeGenerationWindowMs(),
): { allowed: boolean; retryAfterMs: number } {
  if (!lastCreatedAt) {
    return { allowed: true, retryAfterMs: 0 };
  }

  const lastMs =
    lastCreatedAt instanceof Date
      ? lastCreatedAt.getTime()
      : new Date(lastCreatedAt).getTime();
  if (Number.isNaN(lastMs)) {
    return { allowed: true, retryAfterMs: 0 };
  }

  const retryAfterMs = Math.max(0, windowMs - (nowMs - lastMs));
  return { allowed: retryAfterMs <= 0, retryAfterMs };
}
