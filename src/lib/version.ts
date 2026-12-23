declare const __HIREPUG_VERSION__: string

/** From package.json, set when the app is built (see vite.config.ts). */
export const VERSION = __HIREPUG_VERSION__

export const releaseUrl = `https://github.com/HirePug/hirepug/releases/tag/v${VERSION}`
