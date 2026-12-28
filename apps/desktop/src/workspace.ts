import { createContext, useContext } from 'react'
import { api, type Api } from './api'

const Here = createContext<Api>(api)
/** Around everything that shows a workspace, with the `apiOf` that workspace. */
export const WorkspaceApi = Here.Provider

/**
 * The api of the workspace that a component was made for. It stays that also when a handler has waited for something and the app
 * shows another workspace by then: whatever comes after is refused.
 */
export const useApi = () => useContext(Here)
