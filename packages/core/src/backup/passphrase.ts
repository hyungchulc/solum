/** For the app too, so it has nothing of Node in it. */
export const PASSPHRASE_LEAST = 12;

/** One letter can be typed in more than one way, such as Hangul on a Mac. This is the one that keyboards mostly send. */
export const normalPassphrase = (passphrase: string) => passphrase.normalize("NFC");

/** In characters, as a person counts them. */
export const isLongEnough = (passphrase: string) => [...normalPassphrase(passphrase)].length >= PASSPHRASE_LEAST;
