/**
 * DSH Start-Up — single source of version truth.
 * index.js re-exports PLUGIN_VERSION for backward compatibility with tests
 * and integrations that imported it from the entry module.
 */
export const PLUGIN_VERSION = '0.2.9'
export const USER_AGENT = `dsh-start-up/${PLUGIN_VERSION}`
