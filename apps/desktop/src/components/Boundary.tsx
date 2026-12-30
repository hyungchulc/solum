import { Component, useState, type ReactNode } from 'react'
import { faultOf, keptWords, shortReport, tellFault, writing, type Fault } from '../faults'

export interface Failure {
  fault?: Fault
  /** What somebody was writing there. */
  words: readonly string[]
  /** How often it was tried again. */
  tries: number
  again: () => void
}
interface State { failed: boolean; fault?: Fault; words: readonly string[]; tries: number }
type Written = ReturnType<typeof writing>

/** Keeps a mistake while something is drawn, or in an effect, to that part. It is drawn again only when somebody asks for it. */
export class Boundary extends Component<{ children: ReactNode; failure: (failure: Failure) => ReactNode }, State> {
  state: State = { failed: false, words: [], tries: 0 }
  static getDerivedStateFromError() { return { failed: true } }
  /** The part is still in the window here, with what was written in it. */
  getSnapshotBeforeUpdate(_: unknown, before: State): Written | null { return this.state.failed && !before.failed ? writing() : null }
  componentDidUpdate(_: unknown, __: State, written: Written | null) {
    const words = (written ?? []).filter(({ field }) => !field.isConnected).map(({ text }) => text)
    if (!words.length) return
    keptWords.add(words)
    this.setState({ words })
  }
  componentDidCatch(error: unknown, { componentStack }: { componentStack?: string | null }) {
    const fault = faultOf(error, componentStack)
    tellFault(fault)
    this.setState({ fault })
  }
  render() {
    const { failed, fault, words, tries } = this.state
    return failed ? this.props.failure({ fault, words, tries, again: () => this.setState({ failed: false, tries: tries + 1 }) }) : this.props.children
  }
}

/** `text` goes nowhere by itself. */
export function ShortReport({ fault, hint, children }: { fault?: Fault; hint: string; children: (text: string) => ReactNode }) {
  const [text] = useState(() => shortReport(fault))
  return <div className="space-y-2"><p className="muted">{hint}</p>{children(text)}</div>
}
