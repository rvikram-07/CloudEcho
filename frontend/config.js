/**
 * CloudEcho Public Frontend Configuration
 *
 * SECURITY: Never put API keys, Cloudflare tokens, secrets, or D1 database IDs here.
 * This file contains ONLY the public API base URL for the cloudecho-api Worker.
 *
 * - Local dev (scripts/local-dev-server.mjs): automatically uses window.location.origin.
 * - Cloudflare Pages deployment: set apiBaseUrl to your deployed Worker URL, e.g.:
 *   https://cloudecho-api.<your-subdomain>.workers.dev
 */
const isLocalHost =
  window.location.hostname === 'localhost' ||
  window.location.hostname === '127.0.0.1';

window.CLOUDECHO_CONFIG = Object.freeze({
  apiBaseUrl: isLocalHost
    ? window.location.origin
    : 'https://cloudecho-api.rvikram9486.workers.dev',
  appName: 'CloudEcho',
  defaultRefreshMs: 5000,
});
