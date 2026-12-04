// Shared HTTP helper: timeouts and normalised errors for upstream providers.
const config = require('./config');

class ProviderError extends Error {
  constructor(provider, message, status = 502, code = 'UPSTREAM_ERROR', retryAfter = null) {
    super(message);
    this.provider = provider;
    this.status = status;
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

async function request(provider, url, options = {}, timeoutMs = config.upstreamTimeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...options, signal: controller.signal });
    if (!res.ok) {
      throw new ProviderError(provider, `${provider} responded with HTTP ${res.status}`,
        res.status === 429 ? 429 : 502, res.status === 429 ? 'RATE_LIMITED' : 'UPSTREAM_HTTP_ERROR',
        res.headers.get('retry-after'));
    }
    return await res.json();
  } catch (err) {
    if (err instanceof ProviderError) throw err;
    if (err.name === 'AbortError') {
      throw new ProviderError(provider, `${provider} did not respond in time`, 504, 'UPSTREAM_TIMEOUT');
    }
    throw new ProviderError(provider, `Unable to connect to ${provider}`, 502, 'UPSTREAM_UNREACHABLE');
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { request, ProviderError };
