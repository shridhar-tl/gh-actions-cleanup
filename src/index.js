import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { input, password, select, checkbox, confirm } from '@inquirer/prompts';
import { createClient, authenticate, listAccountRepos } from './github.js';
import { MODES, TARGETS, validatePolicy, describePolicy } from './retention.js';
import { planRepo, executePlan, plannedCount } from './cleanup.js';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function parseArgs(argv) {
  const args = { config: path.join(rootDir, 'config.json'), explicitConfig: false, dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--dry-run') args.dryRun = true;
    else if (argv[i] === '--config') {
      args.config = path.resolve(argv[++i]);
      args.explicitConfig = true;
    }
  }
  return args;
}

function loadConfig(file, explicit) {
  let config = {};
  if (fs.existsSync(file)) {
    config = JSON.parse(fs.readFileSync(file, 'utf8'));
    console.log(`Using config: ${file}`);
  } else if (explicit) {
    console.error(`Config file not found: ${file}`);
    process.exit(1);
  } else {
    console.log('No config.json found. You will be asked for everything at runtime.');
  }
  return {
    accounts: config.accounts ?? [],
    repositories: config.repositories ?? [],
    retention: config.retention ?? null,
    target: config.target ?? null,
    dryRun: config.dryRun ?? false,
  };
}

async function askPolicy() {
  const mode = await select({
    message: 'Retention policy',
    choices: Object.entries(MODES).map(([value, name]) => ({ value, name })),
  });
  const policy = { mode };
  if (['lastRuns', 'lastSuccessfulRuns', 'lastSuccessfulRunsWithArtifacts'].includes(mode)) {
    policy.count = Number(await input({ message: 'How many (X) to retain?', default: '5', validate: (v) => /^\d+$/.test(v) || 'Enter a whole number' }));
  }
  if (mode.startsWith('lastDays')) {
    policy.days = Number(await input({ message: 'How many days (X) to retain?', default: '30', validate: (v) => /^\d+$/.test(v) || 'Enter a whole number' }));
  }
  if (mode !== 'none') {
    policy.perWorkflow = await confirm({ message: 'Apply the retention per workflow (instead of across the whole repository)?', default: false });
  }
  return policy;
}

const splitList = (value) => value.split(/[\s,]+/).map((v) => v.trim()).filter(Boolean);

async function askSources(login) {
  const kind = await select({
    message: 'What do you want to clean?',
    choices: [
      { value: 'accounts', name: 'Pick repositories from a GitHub account / organization' },
      { value: 'repositories', name: 'Specific repositories (owner/repo)' },
      { value: 'both', name: 'Both' },
    ],
  });
  const result = { accounts: [], repositories: [] };
  if (kind !== 'repositories') {
    result.accounts = splitList(await input({ message: 'Account(s) / organization(s), comma separated:', default: login, validate: (v) => splitList(v).length > 0 || 'Enter at least one account' }));
  }
  if (kind !== 'accounts') {
    result.repositories = splitList(await input({ message: 'Repositories as owner/repo, comma separated:', validate: (v) => (splitList(v).length > 0 && splitList(v).every((r) => /^[^/]+\/[^/]+$/.test(r))) || 'Use owner/repo format' }));
  }
  return result;
}

async function askTarget() {
  return select({
    message: 'What should be cleaned up?',
    choices: Object.entries(TARGETS).map(([value, name]) => ({ value, name })),
  });
}

async function resolveRepositories(octokit, config, me) {
  const selected = new Set(config.repositories);

  for (const account of config.accounts) {
    console.log(`\nFetching repositories for "${account}"...`);
    let repos;
    try {
      repos = await listAccountRepos(octokit, account, me);
    } catch (err) {
      console.error(`  Could not list repositories for ${account}: ${err.message}`);
      continue;
    }
    if (!repos.length) {
      console.log('  No repositories found.');
      continue;
    }
    const chosen = await checkbox({
      message: `Select repositories to clean in ${account}`,
      pageSize: 20,
      choices: repos
        .filter((r) => !r.archived)
        .sort((a, b) => a.full_name.localeCompare(b.full_name))
        .map((r) => ({ value: r.full_name, name: `${r.full_name}${r.private ? ' (private)' : ''}`, checked: selected.has(r.full_name) })),
    });
    chosen.forEach((name) => selected.add(name));
  }

  return [...selected].filter((name) => /^[^/\s]+\/[^/\s]+$/.test(name));
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const config = loadConfig(args.config, args.explicitConfig);

  console.log('GitHub Actions Cleaner\n');
  const token = await password({ message: 'GitHub personal access token (needs repo + workflow scope):', mask: '*' });
  const octokit = createClient(token.trim());

  let me;
  try {
    me = await authenticate(octokit);
  } catch (err) {
    console.error(`Authentication failed: ${err.message}`);
    process.exit(1);
  }
  console.log(`Authenticated as ${me.login}${me.scopes.length ? ` (scopes: ${me.scopes.join(', ')})` : ''}`);

  if (!config.accounts.length && !config.repositories.length) {
    Object.assign(config, await askSources(me.login));
  }

  const repos = await resolveRepositories(octokit, config, me.login);
  if (!repos.length) {
    console.log('No repositories selected. Nothing to do.');
    return;
  }

  const policy = config.retention ?? (await askPolicy());
  validatePolicy(policy);
  const target = config.target ?? (await askTarget());
  if (!TARGETS[target]) throw new Error(`Unknown target "${target}". Valid: ${Object.keys(TARGETS).join(', ')}`);

  let dryRun = args.dryRun || config.dryRun;
  if (!dryRun) {
    dryRun = await confirm({ message: 'Run as a dry run first (nothing deleted, only a preview)?', default: true });
  }

  console.log(`\nPolicy : ${describePolicy(policy)}`);
  console.log(`Target : ${TARGETS[target]}`);
  console.log(`Mode   : ${dryRun ? 'DRY RUN' : 'LIVE'}`);
  console.log(`Repos  : ${repos.length}\n`);

  const plans = [];
  for (const fullName of repos) {
    process.stdout.write(`Scanning ${fullName}... `);
    try {
      const plan = await planRepo(octokit, fullName, policy, target);
      plans.push(plan);
      console.log(`${plan.total} runs, retain ${plan.keep.length}, ${target === 'artifacts' ? `${plan.artifactsToDelete.length} artifacts` : `${plan.remove.length} runs`} to delete`);
    } catch (err) {
      console.log(`failed (${err.message})`);
    }
  }

  const totalToDelete = plans.reduce((sum, p) => sum + plannedCount(p, target), 0);
  if (!totalToDelete) {
    console.log('\nNothing to delete.');
    return;
  }
  if (dryRun) {
    console.log(`\nDry run complete. ${totalToDelete} item(s) would be deleted.`);
    return;
  }

  const go = await confirm({ message: `Permanently delete ${totalToDelete} item(s) across ${plans.length} repo(s)? This cannot be undone.`, default: false });
  if (!go) {
    console.log('Cancelled.');
    return;
  }

  let deleted = 0;
  let failed = 0;
  for (const plan of plans) {
    if (!plannedCount(plan, target)) continue;
    console.log(`\n${plan.fullName}`);
    const result = await executePlan(octokit, plan, target);
    deleted += result.done;
    failed += result.failures.length;
    [...new Set(result.failures)].forEach((msg) => console.log(`  error: ${msg}`));
  }
  console.log(`\nDone. Deleted ${deleted}, failed ${failed}.`);
}

main().catch((err) => {
  if (err?.name === 'ExitPromptError') {
    console.log('\nAborted.');
    process.exit(0);
  }
  console.error(err.message ?? err);
  process.exit(1);
});
