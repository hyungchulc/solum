import { isOld, coordinates, type Nowhere, type Position } from '../../../../packages/core/src/connectors/position'
import { intlLocale, useI18n, type MessageKey } from '../i18n'
import { ago } from '../limits'
import { stamp } from './ui'

/** Why there is no position, and what helps. */
export const nowhereTexts: Record<Nowhere, MessageKey> = {
  'not-asked': 'macOS has not asked you yet whether Solum may use your location. Switch it on under Connections, Location.',
  denied: 'macOS does not let Solum use your location. Allow Solum in System Settings, under Privacy & Security, Location Services.',
  restricted: 'This Mac does not let Solum use the location. Whoever manages it can change that.',
  'services-off': 'Location Services are off for the whole Mac. Switch them on in System Settings, under Privacy & Security.',
  timeout: 'macOS gave no position in time. Try again, with Wi-Fi switched on.',
  unknown: 'macOS could not find out where this Mac is. It needs Wi-Fi switched on for that.',
}

/** One position in the words of the user. */
export function PositionFound({ position }: { position: Position }) {
  const { t, locale } = useI18n(), [latitude, longitude] = coordinates(position), { accuracy, at, read, exact } = position
  const near = accuracy < 1000, within = new Intl.NumberFormat(intlLocale(locale), { style: 'unit', unit: near ? 'meter' : 'kilometer' }).format(near ? Math.max(1, Math.ceil(accuracy)) : Math.ceil(accuracy / 1000))
  return <>
    <p>{t(exact ? 'Exact position: latitude {latitude}, longitude {longitude}, within about {within}. Measured {time}.' : 'Rounded position: latitude {latitude}, longitude {longitude}, within about {within}. Measured {time}.', { latitude, longitude, within, time: stamp(new Date(at).toISOString(), locale) })}</p>
    {isOld(position) && <p className="warning rounded-lg p-3">{t('This is an old position, from {time}. You may be somewhere else by now.', { time: ago(locale, new Date(at).toISOString(), read) })}</p>}
  </>
}
