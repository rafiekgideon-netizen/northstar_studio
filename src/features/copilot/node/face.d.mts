import type { NodeMotionState } from './controller'

export declare function face(state: NodeMotionState, t?: number): {
  roll: number
  lift: number
  features: string
}
