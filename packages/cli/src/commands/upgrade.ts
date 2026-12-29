import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fail, withStdoutRedirected } from '../lib/cli-output.js';
import {
  changedSince,
  type FileEdit,
  jsonLike,
  readSaved,
  restoreJournal,
  type StepResult,
  type StepState,
  writeEdits,
} from '../lib/connect/step.js';
import { contentRootOf } from '../lib/content-root.js';
import { isRecord } from '../lib/is-record.js';
import { messageOf } from '../lib/message-of.js';
import { MIGRATIONS, type Migration, type MigrationPlan, migrationsSince } from '../lib/migrations.js';
import {
  detectPackageManager,
  type LockfileInstall,
  lockfileInstall,
  type PackageManager,
  type PackageManagerCommands,
  packageManagerCommands,
} from '../lib/package-manager.js';
import { type CliManifest, conlocaRange, readCliManifest } from '../lib/project-template.js';
import { planSkillRefresh } from '../lib/skills.js';
import { sourceFilesOf, sourceFolderOf } from '../lib/source-folder.js';
import {
  compareVersions,
  conlocaDependencies,
  installedVersion,
  newerVersionNotice,
  versionFloor,
} from '../lib/versions.js';
import { type ConnectIo, exitCodeOf, gitText, patchOf, pickProject, terminalIo } from './connect.js';
import { printReport, runDoctor } from './doctor.js';

export interface UpgradeOptions {
  project?: string;
  dryRun: boolean;
  json: boolean;
}

export interface UpgradeReport {
  ok: boolean;
  project: string;
  from: string;
  to: string;
  packageManager: PackageManager;
  /** True when a failure put every saved file back; false when nothing needed restoring or a path could not be restored. */
  restored: boolean;
  /** Paths a restore could not put back, relative to the start folder. */
  unrestored: string[];
  steps: { id: string; state: StepState; files?: string[]; message: string }[];
}

interface Step {
  id: string;
  /** What a person reads instead of the id, which stays in `--json`: a migration's id says nothing to them. */
  title?: string;
  result: StepResult;
}

/** The fields of a parsed `package.json` upgrade reads, still unchecked; the rest pass through unchanged. */
interface PackageJson {
  dependencies?: unknown;
  devDependencies?: unknown;
  optionalDependencies?: unknown;
  overrides?: unknown;
  resolutions?: unknown;
  pnpm?: unknown;
  version?: unknown;
}

interface Manifest {
  path: string;
  text: string;
  value: PackageJson;
}

/** What the dry run decided: the edits to write, in order, and where the package manager installs. */
interface Plan {
  cli: CliManifest;
  start: string;
  projectDir: string;
  repoRoot: string;
  install: LockfileInstall;
  /** True when the install folder had no lockfile before the upgrade. */
  noLockfile: boolean;
  commands: PackageManagerCommands;
  manifests: Manifest[];
  manifestEdits: FileEdit[];
  migrations: { migration: Migration; step: Step }[];
  steps: Step[];
  report: UpgradeReport;
}

const OVERRIDE_FIELDS = ['overrides', 'resolutions'] as const;

async function readManifest(path: string): Promise<Manifest | null> {
  try {
    const text = await readFile(path, 'utf8');
    const value: unknown = JSON.parse(text);
    return isRecord(value) ? { path, text, value } : null;
  } catch {
    return null;
  }
}

function needsYou(message: string): StepResult {
  return { state: 'needs-you', message, edits: [] };
}

/** The version upgrade writes for `name`, or null when this CLI does not pin it and leaves the entry alone. */
function targetOf(cli: CliManifest, name: string): string | null {
  const range = conlocaRange(cli, name);
  return range === undefined ? null : versionFloor(range);
}

/** Why the packages cannot be raised safely, or null when they can; `installed` is what node_modules holds now. */
async function refusalOf(
  manifests: Manifest[],
  installed: { name: string; version: string | null }[],
  installDir: string,
  cli: CliManifest,
): Promise<StepResult | null> {
  const entries = manifests.flatMap((manifest) => conlocaDependencies(manifest.value));
  const pinned = entries.find((entry) => entry.spec.includes(':') || entry.spec.includes('/'));
  if (pinned !== undefined) {
    return needsYou(
      `${pinned.name} is "${pinned.spec}", which a version range cannot replace: set it to a version, then run upgrade again`,
    );
  }
  for (const manifest of manifests) {
    const pnpm = manifest.value.pnpm;
    const fields = [
      ...OVERRIDE_FIELDS.map((name) => manifest.value[name]),
      isRecord(pnpm) ? pnpm.overrides : undefined,
    ];
    if (fields.some((field) => field !== undefined && JSON.stringify(field).includes('@conloca/'))) {
      return needsYou(`${manifest.path} pins @conloca packages in overrides or resolutions: remove them first`);
    }
  }
  const workspace = await readFile(join(installDir, 'pnpm-workspace.yaml'), 'utf8').catch(() => '');
  // pnpm itself lists the young releases it installed there, one per line; people also write that list on one line.
  // It pins nothing, so it is blanked, keeping its line ends for the line number below.
  const lines = workspace
    .replaceAll('\r\n', '\n')
    .replace(/^minimumReleaseAgeExclude:(?:[ \t]*\[[^\]]*\].*|\n(?:[ \t]*- .*(?:\n|$))*)/m, (list) =>
      list.replace(/.+/g, ''),
    )
    .split('\n');
  const pin = lines.findIndex((line) => line.includes('@conloca/'));
  if (pin !== -1) {
    return needsYou(
      `pnpm-workspace.yaml names @conloca packages on line ${pin + 1}, "${lines[pin]?.trim()}" (a catalog or override): remove them first`,
    );
  }
  // An installed release counts too: a range may have pulled in one newer than this CLI pins.
  const floors = [
    ...entries.map((entry) => ({ name: entry.name, floor: versionFloor(entry.spec) })),
    ...installed.map((entry) => ({ name: entry.name, floor: entry.version })),
  ];
  for (const { name, floor } of floors) {
    const target = targetOf(cli, name);
    if (floor !== null && target !== null && compareVersions(floor, target) > 0) {
      return needsYou(
        `${name} is at ${floor}, newer than ${target}, which this CLI (${cli.version}) pins; never moving a site back: run npx @conloca/cli@latest upgrade`,
      );
    }
  }
  return null;
}

/**
 * The Conloca packages the site's own files import and no manifest lists, at the version this CLI pins. Only pnpm hides
 * them from those files, so a site of another package manager gets none.
 */
async function unlistedPackages(
  manifests: Manifest[],
  projectDir: string,
  folder: string,
  pm: PackageManager,
  cli: CliManifest,
): Promise<[string, string][]> {
  if (pm !== 'pnpm') return [];
  const src = join(projectDir, folder);
  const names = await sourceFilesOf(projectDir, folder).catch((): string[] => []);
  const texts = await Promise.all(
    names.filter((name) => /\.(?:astro|[cm]?[jt]sx?)$/.test(name)).map((name) => readFile(join(src, name), 'utf8')),
  );
  const listed = new Set(manifests.flatMap((manifest) => conlocaDependencies(manifest.value).map(({ name }) => name)));
  const imported = texts.flatMap((text) =>
    Array.from(text.matchAll(/\b(?:from|import)\s*\(?\s*['"](@conloca\/[a-z-]+)/g), ([, name = '']) => name),
  );
  return [...new Set(imported)].flatMap((name): [string, string][] => {
    const range = listed.has(name) ? undefined : conlocaRange(cli, name);
    return range === undefined ? [] : [[name, range]];
  });
}

/** Every manifest's Conloca entries set to the version this CLI pins (unpinned ones left alone), plus the `added` packages in the project's dependencies. */
function manifestEditsOf(
  manifests: Manifest[],
  ranges: (name: string) => string | undefined,
  added: [string, string][],
): FileEdit[] {
  return manifests.flatMap((manifest, index) => {
    const value = structuredClone(manifest.value);
    for (const entry of conlocaDependencies(value)) {
      const section = value[entry.section];
      const range = ranges(entry.name);
      if (isRecord(section) && range !== undefined) section[entry.name] = range;
    }
    const dependencies = isRecord(value.dependencies) ? value.dependencies : {};
    const devDependencies = isRecord(value.devDependencies) ? value.devDependencies : {};
    const missing = index === 0 ? added.filter(([name]) => !(name in dependencies) && !(name in devDependencies)) : [];
    if (missing.length > 0) {
      const entries = Object.entries({ ...dependencies, ...Object.fromEntries(missing) });
      entries.sort(([a], [b]) => a.localeCompare(b));
      value.dependencies = Object.fromEntries(entries);
    }
    const after = jsonLike(manifest.text, value);
    return after === manifest.text ? [] : [{ path: manifest.path, before: manifest.text, after }];
  });
}

function reportOf(plan: Pick<Plan, 'start' | 'steps' | 'report'>): UpgradeReport {
  const { start, steps, report } = plan;
  report.steps = steps.map((step) => {
    const files = step.result.edits.map((edit) => relative(start, edit.path));
    return {
      id: step.id,
      state: step.result.state,
      ...(files.length > 0 ? { files } : {}),
      message: step.result.message,
    };
  });
  report.ok = steps.every((step) => step.result.state !== 'failed' && step.result.state !== 'needs-you');
  console.log('');
  for (const step of steps) {
    console.log(`${step.result.state.padEnd(9)} ${step.title ?? step.id}: ${step.result.message}`);
    if (step.result.state === 'needs-you')
      for (const line of step.result.lines ?? []) console.log(`            ${line}`);
  }
  return report;
}

async function runMigrationPlan(migration: Migration, projectDir: string, repoRoot: string): Promise<MigrationPlan> {
  try {
    return await migration.plan({ projectDir, repoRoot });
  } catch (error) {
    return { state: 'failed', message: `could not plan the change: ${messageOf(error)}`, edits: [], packages: [] };
  }
}

/** Pick the project, refuse what cannot be raised safely, and dry-run every migration; a report means stop here. */
async function planUpgrade(
  path: string,
  options: UpgradeOptions,
  io: ConnectIo,
  cli: CliManifest,
  migrations: readonly Migration[],
): Promise<Plan | UpgradeReport> {
  const start = resolve(path);
  const to = cli.version;
  // --show-cdup, not --show-toplevel, as in connect: the top level comes back with symlinks resolved.
  const up = await gitText(['rev-parse', '--show-cdup'], start);
  const gitRoot = up === null ? null : resolve(start, up);
  const report: UpgradeReport = {
    ok: false,
    project: '.',
    from: '0.0.0',
    to,
    packageManager: 'npm',
    restored: false,
    unrestored: [],
    steps: [],
  };
  const picked = await pickProject(start, gitRoot, options, io);
  if (!('dir' in picked)) {
    // Without pickProject's `conloca connect --project` lines: its message already names --project for this command.
    const result: StepResult = { state: picked.state, message: picked.message, edits: [] };
    return reportOf({ start, steps: [{ id: 'project', result }], report });
  }

  const projectDir = picked.dir;
  const repoRoot = gitRoot ?? projectDir;
  const found = lockfileInstall(projectDir, repoRoot);
  const install = found ?? {
    packageManager: 'npm',
    lockfile: join(projectDir, 'package-lock.json'),
    installDir: projectDir,
  };
  const commands = packageManagerCommands(install.packageManager);
  report.project = relative(start, projectDir) || '.';
  report.packageManager = install.packageManager;
  const steps: Step[] = [
    { id: 'project', result: { state: 'done', message: `Astro project ${report.project}`, edits: [] } },
  ];
  const stop = (id: string, result: StepResult) => reportOf({ start, steps: [...steps, { id, result }], report });

  const project = await readManifest(join(projectDir, 'package.json'));
  if (project === null)
    return stop('packages', { state: 'failed', message: `no readable package.json in ${report.project}`, edits: [] });
  const workspace =
    install.installDir === projectDir ? null : await readManifest(join(install.installDir, 'package.json'));
  const manifests = workspace === null ? [project] : [project, workspace];
  if (conlocaDependencies(project.value).length === 0) {
    return stop('packages', {
      state: 'needs-you',
      message: 'the site has no @conloca package yet: connect it instead',
      lines: [`npx @conloca/cli@${to} connect ${report.project}`],
      edits: [],
    });
  }
  const installed = await installedVersions(manifests, projectDir, install.installDir);
  const refusal = await refusalOf(manifests, installed, install.installDir, cli);
  if (refusal !== null) return stop('packages', refusal);
  // The lowest declared version of each package: each migration belongs to the package that introduced it.
  const floors = new Map<string, string>();
  for (const entry of manifests.flatMap((manifest) => conlocaDependencies(manifest.value))) {
    const floor = versionFloor(entry.spec);
    const known = floors.get(entry.name);
    if (floor !== null && (known === undefined || compareVersions(floor, known) < 0)) floors.set(entry.name, floor);
  }
  const lowest = [...floors.values()];
  lowest.sort(compareVersions);
  report.from = lowest[0] ?? '0.0.0';

  const planned = await Promise.all(
    migrationsSince(floors, migrations).map(async (migration) => ({
      migration,
      step: {
        id: migration.id,
        title: migration.description,
        result: await runMigrationPlan(migration, projectDir, repoRoot),
      },
    })),
  );
  const folder = (await sourceFolderOf(projectDir)) ?? 'src';
  const unlisted = await unlistedPackages(manifests, projectDir, folder, install.packageManager, cli);
  const added = [...planned.flatMap(({ step }) => step.result.packages), ...unlisted];
  const manifestEdits = manifestEditsOf(manifests, (name) => conlocaRange(cli, name), added);
  const packages: Step = {
    id: 'packages',
    result:
      manifestEdits.length === 0
        ? { state: 'done', message: 'every @conloca package is at the version this CLI pins', edits: [] }
        : {
            state: 'changed',
            message: [
              'raises each @conloca package to the version this CLI pins',
              ...unlisted.map(([name]) => `adds ${name}, which files in ${folder || '.'}/ import`),
            ].join('; '),
            edits: manifestEdits,
          },
  };
  steps.push(packages, ...planned.map(({ step }) => step));
  for (const step of steps) for (const edit of step.result.edits) console.log(patchOf(edit, start));

  const blocked = planned.find(({ step }) => step.result.state === 'failed' || step.result.state === 'needs-you');
  if (blocked !== undefined || options.dryRun) {
    if (blocked !== undefined) {
      packages.result = {
        state: 'skipped',
        message: `nothing written: "${blocked.step.title}" stopped the upgrade`,
        edits: [],
      };
    }
    return reportOf({ start, steps, report });
  }
  return {
    cli,
    start,
    projectDir,
    repoRoot,
    install,
    noLockfile: found === null,
    commands,
    manifests,
    manifestEdits,
    migrations: planned,
    steps,
    report,
  };
}

/** The installed version of every Conloca package of `manifests`, looking up from the project to the install folder. */
async function installedVersions(
  manifests: Manifest[],
  projectDir: string,
  installDir: string,
): Promise<{ name: string; version: string | null }[]> {
  const names = new Set(
    manifests.flatMap((manifest) => conlocaDependencies(manifest.value).map((entry) => entry.name)),
  );
  return Promise.all(
    [...names].map(async (name) => ({ name, version: await installedVersion(name, projectDir, installDir) })),
  );
}

/** Whether every Conloca package is installed, each at the version upgrade wrote for it. */
async function versionsStep(plan: Plan): Promise<StepResult> {
  const installed = await installedVersions(plan.manifests, plan.projectDir, plan.install.installDir);
  const off = installed.flatMap(({ name, version }) => {
    const target = targetOf(plan.cli, name);
    if (version !== null && (target === null || version === target)) return [];
    return [`${name} ${version ?? 'not installed'}${target === null ? '' : ` (upgrade wrote ${target})`}`];
  });
  if (off.length > 0) {
    return {
      state: 'failed',
      message: `installed @conloca packages differ from what upgrade wrote: ${off.join(', ')}`,
      edits: [],
    };
  }
  return { state: 'done', message: 'every @conloca package is installed at the version this CLI pins', edits: [] };
}

/** Re-plan one migration against the disk, then write its edits after `save` has kept each file. */
async function applyMigration(
  migration: Migration,
  plan: Plan,
  save: (paths: string[]) => Promise<void>,
): Promise<StepResult> {
  // Re-planned, not the dry run's edits: an earlier migration may have edited the same file.
  const result = await runMigrationPlan(migration, plan.projectDir, plan.repoRoot);
  if (result.state !== 'done' && result.state !== 'changed') {
    return { ...result, state: 'failed', message: `on writing: ${result.message}` };
  }
  const stale = await changedSince(result.edits);
  if (stale.length > 0) return { ...result, state: 'failed', message: `${stale.join(', ')} changed since the dry run` };
  await save(result.edits.map((edit) => edit.path));
  await writeEdits(result.edits);
  return result;
}

/** Write the planned changes, saving every file first; on any failure put the saved files back. */
async function applyUpgrade(plan: Plan, io: ConnectIo): Promise<UpgradeReport> {
  const { start, projectDir, install, commands, steps, report } = plan;
  const journal = new Map<string, Buffer | null>();
  // Folders a write creates (writeEdits makes them), so a restore takes them away again.
  const folders = new Set<string>();
  const save = async (paths: string[]) => {
    const fresh = paths.filter((path) => !journal.has(path));
    const contents = await Promise.all(fresh.map(readSaved));
    for (const [index, path] of fresh.entries()) {
      journal.set(path, contents[index] ?? null);
      // A file that exists has its folder; only an absent one can need folders made.
      for (let dir = dirname(path); !existsSync(dir); dir = dirname(dir)) folders.add(dir);
    }
  };
  await save([...plan.manifests.map((manifest) => manifest.path), install.lockfile]);
  const saved = journal.size;
  let current: Step = { id: 'install', result: { state: 'done', message: 'nothing to install', edits: [] } };
  steps.push(current);
  try {
    if (plan.manifestEdits.length > 0) {
      await writeEdits(plan.manifestEdits);
      current.result = (await io.run(commands.install, install.installDir))
        ? { state: 'changed', message: `ran ${commands.install}`, edits: [] }
        : { state: 'failed', message: `${commands.install} failed`, edits: [] };
    }
    for (const { migration, step } of plan.migrations) {
      if (current.result.state === 'failed') break;
      current = step;
      // oxlint-disable-next-line no-await-in-loop -- in order: each re-plan reads what the one before wrote.
      step.result = await applyMigration(migration, plan, save);
    }
    if (!steps.some((step) => step.result.state === 'failed')) {
      // Current before the await: a throw while planning is the skills step's failure.
      current = { id: 'skills', result: { state: 'done', message: 'nothing to refresh', edits: [] } };
      steps.push(current);
      current.result = await planSkillRefresh(projectDir, report.to);
      await save(current.result.edits.map((edit) => edit.path));
      // A `differs` result carries the SKILL.new.md beside the edited page.
      await writeEdits(current.result.edits);
      current = { id: 'versions', result: await versionsStep(plan) };
      steps.push(current);
      current = { id: 'doctor', result: { state: 'done', message: 'doctor found no errors', edits: [] } };
      steps.push(current);
      const contentRoot = contentRootOf(projectDir);
      const doctor = await runDoctor(projectDir, contentRoot, { live: false });
      printReport(contentRoot, doctor);
      if (!doctor.ok) current.result = { state: 'failed', message: 'doctor found errors (listed above)', edits: [] };
    }
  } catch (error) {
    current.result = { state: 'failed', message: messageOf(error), edits: [] };
  }

  const failed = steps.find((step) => step.result.state === 'failed');
  // Something was written once the manifests were, or once a later file was saved for writing.
  if (failed !== undefined && (plan.manifestEdits.length > 0 || journal.size > saved)) {
    const lockfile = basename(install.lockfile);
    const created = plan.noLockfile && existsSync(install.lockfile);
    const unrestored = await restoreJournal(journal, folders);
    report.unrestored = unrestored.map((path) => relative(start, path));
    report.restored = unrestored.length === 0;
    const reinstall = plan.noLockfile ? commands.install : commands.frozenInstall;
    const manifests = plan.manifests.length === 1 ? 'package.json' : `${plan.manifests.length} package.json files`;
    const others = journal.size - plan.manifests.length - 1;
    const restored = [
      manifests,
      ...(plan.noLockfile ? [] : [lockfile]),
      ...(others > 0 ? [`${others} more files`] : []),
    ];
    failed.result.message += report.restored
      ? `; restored ${restored.join(', ')}${created ? ` and removed the new ${lockfile}` : ''}; run '${reinstall}' to put node_modules back`
      : `; could not restore ${report.unrestored.join(', ')}`;
  }
  return reportOf({ start, steps, report });
}

/**
 * Bring every @conloca package of a site to the version `cli` (this CLI's manifest) pins: refuse what a range cannot
 * replace, dry-run every migration, raise the packages in one install, apply the migrations, refresh the agent skills,
 * then check the installed versions and run doctor. Any failure puts the saved files back. Never commits or pushes.
 */
export async function runUpgrade(
  path: string,
  options: UpgradeOptions,
  io: ConnectIo,
  cli: CliManifest,
  migrations: readonly Migration[] = MIGRATIONS,
): Promise<UpgradeReport> {
  const plan = await planUpgrade(path, options, io, cli, migrations);
  return 'install' in plan ? applyUpgrade(plan, io) : plan;
}

/** The `conloca upgrade` command: runs the upgrade, prints the report, exits 0, 1 or 2. */
export async function upgrade(path: string, options: UpgradeOptions): Promise<never> {
  let report: UpgradeReport;
  try {
    const cli = await readCliManifest();
    const pm = detectPackageManager({ userAgent: process.env.npm_config_user_agent });
    const notice = await newerVersionNotice(cli.version, pm, process.argv.slice(2));
    if (notice !== null) console.error(notice);
    report = await withStdoutRedirected(options.json, () => runUpgrade(path, options, terminalIo(options.json), cli));
  } catch (error) {
    fail(options.json, messageOf(error));
  }
  if (options.json) console.log(JSON.stringify(report));
  process.exit(exitCodeOf(report));
}
