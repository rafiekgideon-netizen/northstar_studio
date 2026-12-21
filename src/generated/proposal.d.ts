import type { ProposalEnvelope } from '../types/planner'

declare function matches(input: unknown): input is ProposalEnvelope

export default matches
