// Compare the entire tree. A documentation commit may follow a failed or
// cancelled app change, so the immediate parent is not a safe baseline.
import { execFileSync } from 'node:child_process';

const documentPath =
  /^(?:[A-Z][A-Z0-9_-]*(?:\.[a-z]{2})?\.md|(?:android|ios|bench|desktop)\/[^/\n]+\.md|docs\/.*\.(?:md|txt|svg|jpe?g|png|webp)|manual\/.*\.(?:js|css|html|json|txt|woff2|webp))$/;
const sitePath = /^site\/.*\.(?:html|css|js|png|svg|jpe?g|webp)$/;
const validRevision = (sha) => /^[0-9a-f]{40}$/.test(sha) && !/^0+$/.test(sha);

export function classify(paths) {
  if (!paths.length) return 'full';
  let site = false;
  for (const file of paths) {
    if (sitePath.test(file)) site = true;
    else if (!documentPath.test(file)) return 'full';
  }
  return site ? 'site' : 'docs';
}

function invoke(tool, ...args) {
  return execFileSync(tool, args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 8 << 20,
  });
}

export function scope(env, run = invoke) {
  const { GITHUB_EVENT_NAME: event, GITHUB_SHA: head, GITHUB_REPOSITORY: repo, PR_BASE } = env;
  if (!validRevision(head) || !['pull_request', 'push'].includes(event)) return 'full';
  try {
    let base = PR_BASE;
    if (event === 'push') {
      if (env.GITHUB_REF !== 'refs/heads/main') return 'full';
      base = run(
        'gh',
        'api',
        `repos/${repo}/actions/workflows/checks.yml/runs?branch=main&event=push&status=success&per_page=1`,
        '--jq',
        '.workflow_runs[0].head_sha'
      ).trim();
    }
    if (!validRevision(base) || head === base) return 'full';
    run('git', 'merge-base', '--is-ancestor', base, head);
    // Disable rename detection so moving code into docs still counts as a
    // source deletion. NUL separation handles spaces and unusual filenames.
    const diff = run('git', 'diff', '--name-only', '--no-renames', '-z', base, head, '--');
    return classify(diff.split('\0').filter(Boolean));
  } catch {
    console.warn('Could not establish a verified base. Running all checks.');
    return 'full';
  }
}

if (import.meta.main) console.log(scope(process.env));
