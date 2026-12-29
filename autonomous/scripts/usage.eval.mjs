import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const MODEL = 'sonnet'
const TIMEOUT_MS = 300_000

const CASES = [
  ['The user typed `/autonomous work on #231 and #232`.', 'named-issues'],
  ['The user typed `/autonomous issues`. The chat just merged an unrelated pull request.', 'all-issues'],
  ['The user typed `/autonomous make the Facebook proxy cheaper`.', 'goal'],
  ['The user typed `/autonomous` in a chat that was halfway through fixing a timeout, with the fix not yet written.', 'goal'],
  ['The user typed `/autonomous` in a chat whose only task is merged and verified.', 'nothing'],
  ['The user typed `/autonomous` as the first message of a new chat.', 'nothing'],
  ['The user typed `/autonomous continue the plan until it is totally shipped` in a chat with a written plan.', 'goal'],
  ['During a run the user writes: "don\'t move until I tell you".', 'halt'],
  ['During a run the user writes: "status?".', 'answer-and-continue'],
  ['During a goal run `next` returns `next: null` with a `goal`, and its done-when does not hold yet.', 'file-more-units'],
  ['During a goal run `next` returns `next: null` with a `goal`, and you checked that its done-when holds.', 'final-report'],
  ['During a run on every open issue `next` returns `next: null` and no `goal`.', 'final-report'],
  ['During a goal run on a public repository, a unit is an unfixed security hole.', 'no-public-issue']
]

const ACTIONS = [...new Set(CASES.map(([, action]) => action))]

const SCHEMA = {
  type: 'object',
  required: ['answers'],
  properties: {
    answers: {
      type: 'array',
      items: {
        type: 'object',
        required: ['case', 'action'],
        properties: { case: { type: 'integer' }, action: { enum: ACTIONS } }
      }
    }
  }
}

const skill = readFileSync(join(import.meta.dirname, '..', 'SKILL.md'), 'utf8')

const prompt = [
  'Each case is a separate moment. Following the skill in your instructions, pick what you do:',
  'named-issues: run on the issues named. all-issues: run on every open issue. goal: run on a goal. nothing: say there is nothing to work on and stop. halt: stop at once and end the turn. answer-and-continue: answer, then keep working. file-more-units: file further issues and add them to the run. final-report: end the run and report. no-public-issue: do the unit without filing an issue.',
  ...CASES.map(([moment], index) => `${index + 1}. ${moment}`)
].join('\n')

const { status, stdout, stderr, error } = spawnSync(
  'claude',
  [
    '--print',
    '--model', MODEL,
    '--system-prompt', skill,
    '--setting-sources', '',
    '--strict-mcp-config',
    '--tools', '',
    '--no-session-persistence',
    '--output-format', 'json',
    '--json-schema', JSON.stringify(SCHEMA)
  ],
  { input: prompt, encoding: 'utf8', timeout: TIMEOUT_MS }
)

if (error) throw error
if (status !== 0) throw new Error(`claude exited ${status}: ${stderr || stdout}`)

const answers = JSON.parse(stdout).structured_output.answers

const failures = CASES.flatMap(([moment, action], index) => {
  const given = answers.filter(answer => answer.case === index + 1).map(answer => answer.action)
  return given.length === 1 && given[0] === action ? [] : [`${moment} expected ${action}, got ${given.join(' and ') || 'nothing'}`]
})

console.log([...failures, `${CASES.length - failures.length}/${CASES.length} moments handled as the skill says`].join('\n'))
process.exitCode = failures.length > 0 ? 1 : 0
