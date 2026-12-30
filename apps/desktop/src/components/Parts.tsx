import { Children, isValidElement, type ReactNode } from 'react'
import type { Page } from '../App'
import { Captions } from './Captions'
import { HelpWindow } from './HelpWindow'
import { OpenReport, Part } from './Part'

/** A child of these can be absent, as `false`. Its key says its place, or is the key that it has itself. */
const parts = (children: ReactNode) => Children.toArray(children).filter(isValidElement<{ visible?: boolean; close?: () => void }>)

/** Where the views are mounted. Each child can fail alone, so a new view has that by being here. */
export function Pages({ page, children }: { page: Page; children: ReactNode }) {
  // One that stays mounted says itself whether it is on the screen. The others are there only on their page, and two of them can share a place.
  return parts(children).map(child => <Part key={child.key + (child.props.visible === undefined ? ' ' + page : '')} kind="page" visible={child.props.visible}>{child}</Part>)
}

/** The same for everything that lies over the workspace. Each child has a `close`. */
export function Dialogs({ children }: { children: ReactNode }) {
  return parts(children).map(child => {
    const part = <Part key={child.key} kind={child.type === Captions ? 'floating' : 'dialog'} close={child.props.close}>{child}</Part>
    // Help cannot take the report about itself.
    return child.type === HelpWindow ? <OpenReport key={child.key} value={undefined}>{part}</OpenReport> : part
  })
}
