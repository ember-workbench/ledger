// The Embroider build replaces these macros. This app builds with Vite and no Embroider, so the
// macros are functions. A production build of the app is not a development build.
export const isDevelopingApp = (): boolean => import.meta.env.DEV
export const isTesting = (): boolean => false
export const macroCondition = (value: boolean): boolean => value
export const getOwnConfig = (): Record<string, unknown> => ({})
export const getGlobalConfig = (): Record<string, unknown> => ({})
