import { fmtInt } from '../../lib/format'
import { dayOf, evidence, REPO_BLOB } from './data'
import { Ext, Section, tile } from './parts'

/** The `scale` key of evidence.json, written by api/scripts/loadtest/report.py from the load test's results files. */
type Run = {
  label: string
  people: number
  succeeded: number
  failed: number
  errors: Record<string, number>
  e2e_s: {
    p50: number | null
    p95: number | null
    p99: number | null
    max: number | null
  }
  wall_s: number
  max_place_in_line: number | null
  engine_s_p50: number | null
}
type Projection = {
  max_instances: number
  vcpu: number
  needs_quota_increase: boolean
  done_p50_s: number
  done_p95_s: number
  last_done_s: number
  per_hour: number
  burst_engine_usd: number
}
export type Scale = {
  tested_on: string
  where: string
  people: number
  photos: string
  measured: {
    no_line: Run
    line: Run
    other_no_line?: Run & { photos: string }
  }
  model_check: {
    workers: number
    engine_s_p50: number
    predicted_last_s: number
    measured_wall_s: number
  }
  production: {
    engine_s_median: number
    runs_seen: number
    engine_usd_per_checkin: number
    checkin_usd: number
    now_max_instances: number
    quota_vcpu: number
  }
  projection: Projection[]
  cloud_run?: {
    people: number
    max_instances: number
    as_deployed: { succeeded: number }
    with_retry: { succeeded: number; wall_s: number; e2e_s: { p50: number; p95: number } }
    queue_burst?: QueueBurst
    instances_started?: number
  }
}
export type QueueBurst = {
  tested_on: string
  people: number
  engine_max_instances: number
  succeeded: number
  failed: number
  queued_closed_and_measured: number
  wall_s: number
  e2e_s: { p50: number; p95: number }
  per_hour: number
  earlier_runs: { succeeded: number; failed: number; never_started: number; note: string }[]
}

const scale = (evidence as { scale?: Scale }).scale

/** US dollars: "$4.70", or cents under a dollar. Arithmetic on the recorded per-check-in figures only. */
const usd = (x: number) => (x >= 100 ? `$${fmtInt(Math.round(x))}` : x >= 1 ? `$${x.toFixed(2)}` : x >= 0.01 ? `${Math.round(x * 100)}¢` : `${(x * 100).toFixed(1)}¢`)
/** The cost rows: the burst, then 10 times and 100 times it. */
const COST_MULTIPLES = [1, 10, 100]

/** 41 s, or 8.9 min from 90 s up. */
const span = (s: number | null) => (s === null ? 'n/a' : s >= 90 ? `${(s / 60).toFixed(1)} min` : `${Math.round(s)} s`)

function RunTile({ r, title, note }: { r: Run; title: string; note: string }) {
  const errors = Object.values(r.errors).reduce((a, b) => a + b, 0)
  return (
    <div className={`flex flex-col gap-1.5 ${tile}`}>
      <span className="flex items-baseline justify-between gap-3">
        <h3 className="m-0 text-[15px] font-normal">{title}</h3>
        <span className="text-[12px] text-ink-2">measured locally</span>
      </span>
      <span className="text-[30px] leading-none tracking-[-0.02em] tnum">
        {r.succeeded} <span className="text-[.5em] tracking-normal">of {r.people} measured</span>
      </span>
      <span className="text-[13.5px] leading-[1.45] text-ink-2">
        {errors ? `${errors} saw an error screen. ` : 'Nobody saw an error. '}
        {r.succeeded ? `Done in ${span(r.e2e_s.p50)} for half, ${span(r.e2e_s.p95)} for 95%.` : ''}
      </span>
      <span className="text-[12.5px] leading-[1.45] text-ink-2">{note}</span>
    </div>
  )
}

function Stat({ big, small, note }: { big: string; small: string; note: string }) {
  return (
    <div className={`flex flex-col gap-1 ${tile}`}>
      <span className="text-[30px] leading-none tracking-[-0.02em] tnum">
        {big} <span className="text-[.5em] tracking-normal">{small}</span>
      </span>
      <span className="text-[13px] leading-[1.45] text-ink-2">{note}</span>
    </div>
  )
}

/** The burst on Cloud Run, the queue, autoscaling and cost, all from evidence.json `scale` (written by api/scripts/loadtest/report.py). */
function Headline({ s, q }: { s: Scale; q: QueueBurst }) {
  const p = s.production
  const cr = s.cloud_run
  return (
    <>
      <div className="grid gap-2 sm:grid-cols-3">
        <Stat big={`${q.succeeded} of ${q.people}`} small="measured" note={`${q.failed} failed. All ${q.people} pressed Measure at the same instant, on Cloud Run, ${dayOf(q.tested_on)}.`} />
        <Stat big={`${q.queued_closed_and_measured}`} small="after the app closed" note="Each of these was put in the queue and the app was closed on it; all were still measured." />
        <Stat big={span(q.e2e_s.p95)} small="for 95%" note={`Half were done in ${span(q.e2e_s.p50)}; the last of ${q.people} in ${span(q.wall_s)} (${fmtInt(q.per_hour)} an hour).`} />
      </div>
      <p className="m-0 max-w-[640px] text-[13px] leading-[1.5] text-ink-2">
        The test ran on a temporary private copy of the api and the measurement engine (up to {q.engine_max_instances} engine instances), with the real database and storage, {q.people} test people and the demo sample’s photos; it was deleted afterwards. Gemini was left out, because
        it scales on Vertex AI rather than on the engine. The first two tries were not clean: {q.earlier_runs.map((r) => `${r.succeeded} of ${q.people} measured (${r.note})`).join('; and ')}. Both causes were fixed before the run above.{' '}
        <Ext href={`${REPO_BLOB}infra/README.md`}>The run notes</Ext>
      </p>

      <h3 className="m-0 pt-1 text-[17px] font-normal">If you close the app, it is still measured</h3>
      <ol className="m-0 flex list-none flex-col gap-1.5 p-0 text-[13.5px] leading-[1.45]">
        {[
          'You press Measure. If an engine slot is free, your check-in is measured at once.',
          'If not, it goes to a Cloud Tasks queue, and the app shows your place in line and about how long it will take. The place is the queue’s count when you joined, so it is approximate.',
          'You can close the app. The queue calls the engine for you as engines free up, and the result is waiting in Home.',
          'If the engine fails, the queue tries again. A check-in delivered twice is measured once.',
        ].map((t, i) => (
          <li key={t} className={`flex gap-3 ${tile}`}>
            <span className="text-ink-2 tnum">{i + 1}</span>
            <span>{t}</span>
          </li>
        ))}
      </ol>

      <h3 className="m-0 pt-1 text-[17px] font-normal">It scales out by itself</h3>
      <ul className="m-0 flex list-disc flex-col gap-1 pl-5 text-[13.5px] leading-[1.5] text-ink-2">
        <li>Each engine instance has 2 vCPU and measures one check-in at a time (concurrency 1), so more people start more instances instead of slowing each other.</li>
        {cr?.instances_started ? <li>In the 50-at-once Cloud Run test, {cr.instances_started} instances started within a second of the burst; each was ready about 10 s later.</li> : null}
        <li>
          Production allows up to {p.now_max_instances} engine instances today, a cap that keeps cost bounded while traffic is small; raising it is one deploy setting (--max-instances), which is how the test ran {q.engine_max_instances}. The region’s quota is {p.quota_vcpu} vCPU (read from the Cloud Quotas API); the {q.people}-at-once test ran up to {q.engine_max_instances} instances with no quota error.
        </li>
        <li>The final run had 3 api instances warm. With none warm, the first run saw Cloud Run turn away 29 requests, so a burst needs warm api instances.</li>
      </ul>

      <h3 className="m-0 pt-1 text-[17px] font-normal">Cost: one check-in, then 10 and 100 times the burst</h3>
      <table className="w-full border-collapse text-left text-[13.5px] tnum">
        <thead>
          <tr className="text-[12px] text-ink-2">
            <th scope="col" className="py-1.5 pr-3 font-normal">
              Check-ins
            </th>
            <th scope="col" className="py-1.5 pr-3 font-normal">
              Engine time
            </th>
            <th scope="col" className="py-1.5 font-normal">
              Whole check-in, with Gemini
            </th>
          </tr>
        </thead>
        <tbody>
          {COST_MULTIPLES.map((m) => (
            <tr key={m} className="border-t border-ink/10">
              <td className="py-2 pr-3">{fmtInt(q.people * m)}</td>
              <td className="py-2 pr-3">{usd(q.people * m * p.engine_usd_per_checkin)}</td>
              <td className="py-2">{usd(q.people * m * p.checkin_usd)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="m-0 max-w-[640px] text-[13px] leading-[1.5] text-ink-2">
        One check-in costs {usd(p.engine_usd_per_checkin)} of engine time and {usd(p.checkin_usd)} in all: production’s median of {p.engine_s_median} s per check-in ({p.runs_seen} runs in the logs) at Cloud Run list prices, as in “What it costs” above. The larger rows are that figure times the
        count, not tests. Cost grows in a straight line because a check-in is billed only while it is measured. Idle minimum instances, storage and the database are not included.
      </p>
    </>
  )
}

/**
 * "200 at once": the load test (api/scripts/loadtest), measured on one laptop with and without the line in front of
 * the engine (api/app/engine_gate.py), and what production's own engine time gives at a few instance counts,
 * labelled as a projection. The line is env-gated (ENGINE_SLOTS unset: off); it is on in production (ENGINE_SLOTS=3, infra/api-env.yaml), which the copy says.
 * Left out when evidence.json has no `scale` key.
 */
export function ScaleSection() {
  if (!scale) return null
  const { no_line, line, other_no_line: other } = scale.measured
  const p = scale.production
  const c = scale.model_check
  return (
    <Section
      id="scale"
      title="200 check-ins at once"
      lead={`${scale.people} people press Measure at the same moment. Measured on Cloud Run first; the earlier laptop tests and the projection are below.`}
    >
      {scale.cloud_run?.queue_burst ? <Headline s={scale} q={scale.cloud_run.queue_burst} /> : null}
      <h3 className="m-0 pt-1 text-[17px] font-normal">Earlier tests, on one laptop ({dayOf(scale.tested_on)})</h3>
      <div className="grid gap-2 sm:grid-cols-2">
        <RunTile r={no_line} title="Without a line" note="With the line off: the engine takes one check-in per instance, and every request past that is turned away." />
        <RunTile
          r={line}
          title="With the line"
          note={`On in production (3 engine slots per api instance); load test measured locally. Extra check-ins wait their turn instead of failing${line.max_place_in_line ? ` (places in line up to ${line.max_place_in_line})` : ''}; a wait longer than one request is asked again by the app, keeping its place.`}
        />
      </div>
      <p className="m-0 text-[13px] leading-[1.5] text-ink-2">
        Photos: {scale.photos}.{other ? ` With ${other.photos} and no line, ${other.succeeded} of ${other.people} were measured.` : ''} {c.workers} engine processes stood in for Cloud Run instances, {span(c.engine_s_p50)} per check-in under
        load. The line predicts the last of {scale.people} done at {span(c.predicted_last_s)}; it took {span(c.measured_wall_s)}.
      </p>

      {scale.cloud_run ? (
        <p className="m-0 max-w-[640px] text-[13.5px] leading-[1.5] text-ink-2">
          Measured on Cloud Run: {scale.cloud_run.people} at once on {scale.cloud_run.max_instances} engine instances, {scale.cloud_run.with_retry.succeeded} of {scale.cloud_run.people} measured when a refused check-in asks again (half done in {span(scale.cloud_run.with_retry.e2e_s.p50)}, all in {span(scale.cloud_run.with_retry.wall_s)}); with no retry, {scale.cloud_run.as_deployed.succeeded} of {scale.cloud_run.people}.
        </p>
      ) : null}


      <h3 className="m-0 pt-1 text-[17px] font-normal">In production, projected</h3>
      <p className="m-0 max-w-[640px] text-[13.5px] leading-[1.5] text-ink-2">
        A projection, not measured on Cloud Run: production’s median of {p.engine_s_median} s per face check-in ({p.runs_seen} runs in the logs) put through the same line, which is on in production (3 engine slots per api instance). Each instance measures one check-in at a time.
      </p>
      <div>
        <table className="w-full border-collapse text-left text-[13.5px] tnum">
          <thead>
            <tr className="text-[12px] text-ink-2">
              <th scope="col" className="py-1.5 pr-3 font-normal">
                Engine instances
              </th>
              <th scope="col" className="py-1.5 pr-3 font-normal">
                Half done
              </th>
              <th scope="col" className="py-1.5 pr-3 font-normal">
                All {scale.people} done
              </th>
              <th scope="col" className="hidden py-1.5 font-normal sm:table-cell">
                Per hour
              </th>
            </tr>
          </thead>
          <tbody>
            {scale.projection.map((r) => (
              <tr key={r.max_instances} className="border-t border-ink/10">
                <td className="py-2 pr-3">
                  {r.max_instances}
                  {r.max_instances === p.now_max_instances || r.needs_quota_increase ? (
                    <span className="block text-[12px] text-ink-2 sm:inline sm:text-[13.5px]">
                      <span className="hidden sm:inline"> · </span>
                      {r.max_instances === p.now_max_instances ? 'today' : 'needs more quota'}
                    </span>
                  ) : null}
                </td>
                <td className="py-2 pr-3">{span(r.done_p50_s)}</td>
                <td className="py-2 pr-3">{span(r.last_done_s)}</td>
                <td className="hidden py-2 sm:table-cell">{fmtInt(r.per_hour)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="m-0 text-[13px] leading-[1.5] text-ink-2">
        More instances only finish the burst sooner: Cloud Run bills each instance while it measures, so {scale.people} check-ins cost the same ${scale.projection[0]?.burst_engine_usd.toFixed(2)} of engine time at any count, and an idle
        instance above the minimum costs nothing. Past {Math.floor(p.quota_vcpu / 2)} engine instances (2 vCPU each) the region’s {p.quota_vcpu} vCPU quota has to be raised first. Gemini’s part and cold starts are not in these rows.{' '}
        <Ext href={`${REPO_BLOB}api/scripts/loadtest/report.py`}>How this is computed</Ext>
      </p>
    </Section>
  )
}
