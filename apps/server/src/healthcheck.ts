export interface HealthcheckResult {
  ok: boolean;
  status?: number;
  error?: string;
}

export interface HealthcheckOptions {
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

/**
 * Resolves the local `/healthz` URL to probe based on `HOST` and `PORT`.
 * Wildcard bind addresses (`0.0.0.0`, `::`) map to loopback (`127.0.0.1`, `[::1]`).
 */
export function resolveHealthcheckUrl(
  env: Record<string, string | undefined> = process.env,
): string {
  const rawPort = env.PORT?.trim();
  const portText = rawPort && rawPort.length > 0 ? rawPort : '8080';
  if (!/^\d+$/.test(portText)) {
    throw new Error(`invalid PORT: ${portText}`);
  }
  const port = Number(portText);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`invalid PORT: ${portText}`);
  }

  const rawHost = env.HOST?.trim();
  let host: string;
  if (!rawHost || rawHost === '0.0.0.0' || rawHost === '*') {
    host = '127.0.0.1';
  } else if (rawHost === '::' || rawHost === '[::]') {
    host = '[::1]';
  } else if (rawHost.includes(':') && !(rawHost.startsWith('[') && rawHost.endsWith(']'))) {
    host = `[${rawHost}]`;
  } else {
    host = rawHost;
  }

  return `http://${host}:${port}/healthz`;
}

/**
 * Probes the local server's `/healthz` endpoint for shell-less container healthchecks
 * (`brinketask --healthcheck`). Returns `ok: true` strictly on HTTP 200.
 */
export async function runHealthcheck({
  env = process.env,
  fetchImpl = fetch,
  timeoutMs = 4_000,
}: HealthcheckOptions = {}): Promise<HealthcheckResult> {
  let url: string;
  try {
    url = resolveHealthcheckUrl(env);
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }

  try {
    const response = await fetchImpl(url, {
      method: 'GET',
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    });
    // Drain/cancel the body so the underlying socket closes cleanly.
    await response.body?.cancel();
    return response.status === 200
      ? { ok: true, status: response.status }
      : { ok: false, status: response.status };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}
