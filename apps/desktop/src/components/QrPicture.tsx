import { useMemo } from 'react'
import { qrCode } from '../qrCode'

/** Without it a reader does not find the code. In squares of the code. */
const BORDER = 4
/** In pixels, for one square. So a usual code is read from an arm's length. */
const SQUARE = 5

/** A text for a camera, drawn here and sent nowhere. Dark on white also when the app is dark, because not every reader takes it the other way round. */
export function QrPicture({text,label}:{text:string;label:string}) {
  const rows = useMemo(()=>qrCode(text),[text])
  // Too long for any code. The text itself is beside it.
  if (!rows) return null
  const size = rows.length+2*BORDER
  const dark = rows.map((row,y)=>[...row.map(Number).join('').matchAll(/1+/g)].map(({0:run,index:x})=>`M${x} ${y}h${run.length}v1h-${run.length}z`).join('')).join('')
  return <svg role="img" aria-label={label} className="max-w-full h-auto" width={size*SQUARE} height={size*SQUARE} viewBox={`${-BORDER} ${-BORDER} ${size} ${size}`} shapeRendering="crispEdges">
    <rect x={-BORDER} y={-BORDER} width={size} height={size} fill="white"/><path d={dark} fill="black"/></svg>
}
