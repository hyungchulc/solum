/** The notice about new models leads to them, and not only to the page that they are on. Taken once by the list that shows them. */
let wanted = false
export const openedModels = {
  set: () => { wanted = true },
  take: () => { const was = wanted; wanted = false; return was },
}
