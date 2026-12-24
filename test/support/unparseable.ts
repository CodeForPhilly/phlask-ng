// A commit on top of a submission's branch that adds a record file that does
// not parse, as someone pushing to the branch by hand might: the data API
// then cannot read that submission's changes (`changes: null` on the list).
// Also any other file, such as an attachment. Plain git plumbing on a bare
// repository, with an invented author.

function git(gitDir: string, args: string[], env: Record<string, string> = {}, input?: string) {
  const result = Bun.spawnSync(["git", `--git-dir=${gitDir}`, ...args], {
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Invented Pusher",
      GIT_AUTHOR_EMAIL: "invented-pusher@example.invalid",
      GIT_COMMITTER_NAME: "Invented Pusher",
      GIT_COMMITTER_EMAIL: "invented-pusher@example.invalid",
      ...env,
    },
    stdin: input === undefined ? undefined : new TextEncoder().encode(input),
  });
  if (result.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr.toString()}`);
  }
  return result.stdout.toString().trim();
}

/** Adds `file` holding `content` to `ref`'s tip in one new commit; returns the commit. */
export function pushFile(gitDir: string, ref: string, file: string, content: string): string {
  const index = `${gitDir}/phlask-test-index-${crypto.randomUUID()}`;
  const env = { GIT_INDEX_FILE: index };
  const parent = git(gitDir, ["rev-parse", "--verify", `${ref}^{commit}`]);
  git(gitDir, ["read-tree", parent], env);
  const blob = git(gitDir, ["hash-object", "-w", "--stdin"], {}, content);
  git(gitDir, ["update-index", "--add", "--cacheinfo", `100644,${blob},${file}`], env);
  const tree = git(gitDir, ["write-tree"], env);
  Bun.spawnSync(["rm", "-f", index]);
  const commit = git(gitDir, ["commit-tree", tree, "-p", parent, "-m", "Invented: a hand edit"]);
  git(gitDir, ["update-ref", ref, commit, parent]);
  return commit;
}

/** Adds `file` (default an invented water record) holding text that is no TOML to `ref`'s tip; returns the new commit. */
export function pushUnparseable(
  gitDir: string,
  ref: string,
  file = "resources/water/2100000999.toml",
): string {
  return pushFile(gitDir, ref, file, 'this = = is not [ toml\nname = "Invented, broken\n');
}
