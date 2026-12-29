// @vitest-environment jsdom
import { act, cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { SchedulerRunRecord } from './api'
import { BenchmarkHistory } from './components/BenchmarkHistory'
import { initializeI18n } from './i18n'
beforeEach(()=>{localStorage.clear();act(()=>initializeI18n().setPreference('en'))})
afterEach(cleanup)
const run=(id:string, metrics:SchedulerRunRecord['metrics'], more:Partial<SchedulerRunRecord>={}):SchedulerRunRecord=>({
  id,jobId:'benchmark_eval',jobType:'benchmark_eval',jobName:'Offline retrieval benchmark',owner:'solum_daemon',status:'ok',
  startedAt:'2026-12-29T01:00:00Z',finishedAt:'2026-12-29T01:01:00Z',summary:'Offline retrieval benchmark',metrics,...more
})
it('separates benchmark reports, shows comparable corpus identity and does not turn missing scores into zero',()=>{
  render(<BenchmarkHistory runs={[
    run('1',{schemaVersion:1,datasetFormat:'longmemeval',datasetSha256:'a'.repeat(64),retrievalMode:'hybrid',availableQuestions:500,evaluatedQuestions:5,evidenceQuestions:4,hitAt1:.75,hitAt3:1,hitAt5:1,recallAt5:.625,p50SearchMs:19.75}),
    run('2',{schemaVersion:1,datasetFormat:'locomo',datasetSha256:'b'.repeat(64),retrievalMode:'keyword',availableQuestions:3,evaluatedQuestions:3,evidenceQuestions:0}),
    run('3',{schemaVersion:2}),
    run('4',{top1Pct:100},{jobType:'retrieval_eval',jobId:'retrieval_eval'})
  ]}/>)
  expect(screen.getByText('Benchmark reports (3)')).toBeTruthy()
  const rows=screen.getAllByRole('row')
  expect(within(rows[1]!).getByText('75%')).toBeTruthy()
  expect(within(rows[1]!).getByText('62.5%')).toBeTruthy()
  expect(within(rows[1]!).getByText('5 / 500')).toBeTruthy()
  expect(within(rows[1]!).getByText('a'.repeat(64))).toBeTruthy()
  expect(within(rows[2]!).getAllByText('—')).toHaveLength(5)
  expect(within(rows[3]!).getByText('This benchmark report cannot be displayed.')).toBeTruthy()
})
