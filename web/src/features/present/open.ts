import type { NavigateFunction } from 'react-router-dom'

import { enterDemo, leaveDemo } from '../../data/useData'
import { presenter, type PresentCard } from '../../lib/presenter'

/** Open a card: Mei's read-only journey for her cards, the presenter's own guest account for the rest. */
export function openCard(card: PresentCard, navigate: NavigateFunction) {
  presenter.at(card.id)
  if (card.demo) enterDemo()
  else leaveDemo()
  navigate(card.to)
}
