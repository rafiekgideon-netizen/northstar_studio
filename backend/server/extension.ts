import type { Session } from '../../src/session/model'
import type { Row } from '../../src/types/planner'
type Names = 'finance' | 'imports' | 'capacity' | 'layouts' | 'reviewPlans'
export type Extension = { [K in Names]: Omit<Row, 'id'> & { id: K; value: Session[K] } }[Names]
