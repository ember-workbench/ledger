// The Ember build replaces these macros. The tests run ember-source in Node, as a development build.
export const isDevelopingApp = () => true
export const isTesting = () => true
export const macroCondition = (value: boolean) => value
export const getOwnConfig = () => ({})
export const getGlobalConfig = () => ({})
