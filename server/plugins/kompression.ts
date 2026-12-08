import {
  getRequestHeader,
  getResponseHeader,
  getResponseStatus,
  removeResponseHeader,
  setResponseHeader,
} from 'h3'
import { komprimierbarerText, komprimieren } from '../utils/kompression'

/**
 * gzip für HTML-Seiten und JSON-Antworten. Node liefert sonst unkomprimiert aus –
 * eine Materialliste oder ein Lehrwerk mit 200 Einträgen sind dann schnell ein
 * Megabyte, das zu einem Zehntel davon zusammenschrumpft (wiederholte CSS-Klassen).
 * Steht ein Proxy davor, der selbst komprimiert, lässt er bereits komprimierte
 * Antworten in Ruhe.
 */
export default defineNitroPlugin((nitroApp) => {
  nitroApp.hooks.hook('beforeResponse', async (event, response) => {
    const auswahl = komprimierbarerText(
      {
        path: event.path,
        acceptEncoding: getRequestHeader(event, 'accept-encoding'),
        contentEncoding: getResponseHeader(event, 'content-encoding') as string | undefined,
        status: getResponseStatus(event),
      },
      response.body,
    )
    if (!auswahl) return

    if (!getResponseHeader(event, 'content-type')) {
      setResponseHeader(
        event,
        'content-type',
        auswahl.json ? 'application/json' : 'text/html;charset=utf-8',
      )
    }
    response.body = await komprimieren(auswahl.text)
    removeResponseHeader(event, 'content-length')
    setResponseHeader(event, 'content-encoding', 'gzip')
    const vary = getResponseHeader(event, 'vary')
    setResponseHeader(event, 'vary', vary ? `${vary}, Accept-Encoding` : 'Accept-Encoding')
  })
})
