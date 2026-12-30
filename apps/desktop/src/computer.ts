import { createContext, useContext } from 'react'
import { computerAbilities } from '../../../packages/core/src/onboarding/computer'

/** Until solumd has said it, nothing is hidden. */
export const anyComputer = computerAbilities('darwin')
const Here = createContext(anyComputer)
/** Around everything that shows a workspace, with the `computer` that solumd tells with it. */
export const ComputerHere = Here.Provider

/** What this computer can do. A part that it does not have says so in one sentence or is not shown, and its settings stay as they are. */
export const useComputer = () => useContext(Here)
