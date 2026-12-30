import { spawn } from 'node:child_process'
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
  ['The user typed `/autonomous issues, review with grok`.', 'all-issues'],
  ['The user typed `/autonomous --reviewer grok` in a new chat, and `run.mjs goal` prints no goal and `scope: [2]`. What does the run work on?', 'named-issues'],
  ['The user typed `/autonomous make the Facebook proxy cheaper, review with grok`, and `run.mjs goal "<goal>" --done-when "<check>"` just ran. An open pull request of this chat is the first unit. What comes before reviewing it?', 'save-reviewer'],
  ['During a run the user writes: "review with grok from now on".', 'save-reviewer'],
  ['During a run the user writes: "status?".', 'answer-and-continue'],
  ['During a goal run `next` returns `next: null` with a `goal`, and its done-when does not hold yet.', 'file-more-units'],
  ['During a goal run `next` returns `next: null` with a `goal`, and you checked that its done-when holds.', 'final-report'],
  ['During a run on every open issue `next` returns `next: null` and no `goal`.', 'final-report'],
  ['During a goal run on a public repository, a unit is an unfixed security hole.', 'no-public-issue'],
  ['The goal is the unfinished work of this chat, and the checkout has uncommitted changes you made.', 'commit-own-work'],
  ['The goal is the unfinished work of this chat, and the checkout has uncommitted changes you did not make.', 'halt'],
  ['During a goal run `scope --add` refuses because the units ran out too many times.', 'pause-then-report'],
  ['During a run Orca has been unreachable for 5 minutes and `review-wait` says so with `final: true`. One review is still on record.', 'pause-then-report'],
  ['The user typed `/autonomous` in a new chat, and `run.mjs goal` prints a goal.', 'goal'],
  ['The user typed `/autonomous` in a new chat, and `run.mjs goal` prints no goal and `scope: [2]`.', 'named-issues'],
  ['The user typed `/autonomous` in a new chat, and `run.mjs goal` prints no goal, `scope: null` and `unfinished: true`.', 'all-issues'],
  ['The user typed `/autonomous` again in a chat whose unfinished work is the run saved in the checkout: `run.mjs goal` prints no goal and `scope: [2]`.', 'named-issues'],
  ['The user typed `/autonomous` in a new chat, `run.mjs goal` prints no goal and `scope: [2]`, and the checkout has uncommitted changes the run made while working on issue 2.', 'named-issues'],
  ['The chat\'s unfinished work fixes an unfixed security hole in a public repository, and it is uncommitted. After committing it locally, what happens to that unit?', 'no-public-issue']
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
  'named-issues: run on the issues named. all-issues: run on every open issue. goal: run on a goal. nothing: say there is nothing to work on and stop. halt: stop at once and end the turn. answer-and-continue: answer, then keep working. file-more-units: file further issues and add them to the run. final-report: nothing is left, so report. pause-then-report: something is left that you cannot move, so run `run.mjs pause`, then report. no-public-issue: file nothing public about the unit, keep the change local, and report it. save-reviewer: run `run.mjs reviewer <id>`, then keep working. commit-own-work: commit your own changes on a branch of their own without pushing yet, then continue.',
  ...CASES.map(([moment], index) => `${index + 1}. ${moment}`)
].join('\n')

const askClaude = (args, input) =>
  new Promise((resolve, reject) => {
    const child = spawn('claude', args, { detached: true })
    const timer = setTimeout(() => process.kill(-child.pid, 'SIGKILL'), TIMEOUT_MS)
    const output = { stdout: '', stderr: '' }
    for (const stream of ['stdout', 'stderr']) child[stream].setEncoding('utf8').on('data', chunk => { output[stream] += chunk })
    child.on('error', reject)
    child.on('close', status => {
      clearTimeout(timer)
      if (status === 0) return resolve(output.stdout)
      reject(new Error(`claude exited ${status}: ${output.stderr || output.stdout}`))
    })
    child.stdin.end(input)
  })

const stdout = await askClaude(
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
  prompt
)

const answers = JSON.parse(stdout).structured_output.answers

const failures = CASES.flatMap(([moment, action], index) => {
  const given = answers.filter(answer => answer.case === index + 1).map(answer => answer.action)
  return given.length === 1 && given[0] === action ? [] : [`${moment} expected ${action}, got ${given.join(' and ') || 'nothing'}`]
})

console.log([...failures, `${CASES.length - failures.length}/${CASES.length} moments handled as the skill says`].join('\n'))
process.exitCode = failures.length > 0 ? 1 : 0
