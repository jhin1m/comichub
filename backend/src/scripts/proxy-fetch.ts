/**
 * Re-export from common/utils so module-level code uses the canonical location.
 * Existing scripts that `await import('./proxy-fetch.js')` keep working unchanged.
 */
export { proxyFetch } from '@/common/utils/proxy-fetch.util.js';
