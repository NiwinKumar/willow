import type { SessionView } from '../lib/api'

/**
 * The demo journey shows only places that were measured: a finished check-in whose photo quality passed.
 * A failed one (no face found, too few frames) is kept in the data, never shown in Mei's day view or insights.
 */
export function measuredViews(views: SessionView[]): SessionView[] {
  return views.filter((v) => v.session.status === 'done' && v.result?.quality?.passed !== false)
}
