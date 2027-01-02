import { DEFAULT_SOLUM_SETTINGS } from '../../../packages/core/src/settings/settings'

// Most tests of the whole app begin on Home, and are about something else than which view opens first. Those of the first screen ask for it.
DEFAULT_SOLUM_SETTINGS.general.defaultLandingView = 'Home'

// jsdom loads no pictures, so one is decoded as soon as somebody waits for it.
if (typeof HTMLImageElement !== 'undefined') HTMLImageElement.prototype.decode = async () => {}
