import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Where private mode is on besides the settings: for one message, for the conversation, for a project. All that is asked on the way to an
 * answer runs inside of it, whoever asks, so that no request of it can be forgotten. It only adds: nothing in here can say that private
 * mode is off.
 */
const place = new AsyncLocalStorage<() => boolean>();

/** `on` is asked again for each request, because the user can switch it on while the answer is made. */
export function inPrivatePlace<T>(on: () => boolean, work: () => T): T {
  const around = place.getStore();
  return place.run(around ? () => around() || on() : on, work);
}

/** For what goes on by itself and is no part of the answer. */
export const outsidePrivatePlace = <T>(work: () => T): T => place.run(() => false, work);

export const isPrivatePlace = (): boolean => place.getStore()?.() === true;
