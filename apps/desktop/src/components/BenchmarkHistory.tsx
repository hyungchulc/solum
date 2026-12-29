import type { SchedulerRunRecord } from '../api'
import { formatNumber, useI18n } from '../i18n'
import { Disclosure, stamp } from './ui'

/** Kept separate from the workspace's own retrieval and answer scores. The rows are manual offline reports, not scheduled jobs. */
export function BenchmarkHistory({ runs }: { runs: SchedulerRunRecord[] }) {
  const { t, locale } = useI18n()
  const reports = runs.filter(run => run.jobType === 'benchmark_eval' && run.jobId === 'benchmark_eval')
  const number = (value: string | number | undefined) => typeof value === 'number' ? formatNumber(locale, value) : '—'
  const percent = (value: string | number | undefined) => typeof value === 'number' ? number(Math.round(value * 10_000) / 100) + '%' : '—'
  return <section className="card space-y-3" aria-label={t('Offline retrieval benchmark')}>
    <h2>{t('Offline retrieval benchmark')}</h2>
    <p className="muted">{t('Manual public-dataset retrieval runs. They do not test your memory, use embeddings, or score answers. Run the offline benchmark command to add a report here.')}</p>
    {!reports.length ? <p className="muted">{t('No benchmark reports yet.')}</p> :
      <Disclosure title={t('Benchmark reports ({count})',{count:formatNumber(locale,reports.length)})} defaultOpen>
        <p className="muted">{t('From the latest 50 scheduler runs. Compare matching dataset hashes, retrieval modes and question counts.')}</p>
        <div className="table-wrap"><table><thead><tr><th>{t('Finished')}</th><th>{t('Dataset')}</th><th>{t('Queries')}</th><th>{t('Top 1')}</th><th>{t('Top 3')}</th><th>{t('Hit at 5')}</th><th>{t('Evidence recall at 5')}</th><th>{t('Median search (ms)')}</th></tr></thead>
        <tbody>{reports.map(run => {
          const m = run.metrics, supported = run.status === 'ok' && m.schemaVersion === 1
          return <tr key={run.id}><td className="whitespace-nowrap">{stamp(run.finishedAt,locale)}</td>
            {supported ? <><td><strong>{m.datasetFormat === 'longmemeval' ? 'LongMemEval' : m.datasetFormat === 'locomo' ? 'LoCoMo' : '—'} · {m.retrievalMode}</strong>
              <p className="muted break-all" title={String(m.datasetSha256??'')}>{m.datasetSha256}</p></td>
              <td className="tabular-nums">{number(m.evaluatedQuestions)} / {number(m.availableQuestions)}<p className="muted">{t('Evidence questions: {count}',{count:number(m.evidenceQuestions)})}</p></td>
              <td>{percent(m.hitAt1)}</td><td>{percent(m.hitAt3)}</td><td>{percent(m.hitAt5)}</td><td>{percent(m.recallAt5)}</td><td>{number(m.p50SearchMs)}</td></> :
              <td colSpan={7} className="muted">{t('This benchmark report cannot be displayed.')}</td>}</tr>
        })}</tbody></table></div>
      </Disclosure>}
  </section>
}
