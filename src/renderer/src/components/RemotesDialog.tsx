import { useEffect, useMemo, useRef, useState } from "react";
import type {
  GitHubRepo,
  RemoteCheck,
  RemoteInfo,
  RemoteTags,
} from "../../../shared/api";
import {
  fetchSummary,
  pushRemoteOf,
  remoteBranches,
  splitRemoteBranch,
  suggestRemoteName,
} from "../remoteNames";
import { errorMessage, useStore } from "../store";
import { AccountRepoList } from "./AccountRepoList";

/** After a failed store action: move its error from the app banner (hidden behind the dialog) into the dialog. */
function takeError(): string | null {
  const { error, setError } = useStore.getState();
  setError(null);
  return error;
}

function useModal() {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    ref.current?.showModal();
  }, []);
  return ref;
}

/** Ask before removing a remote, saying what goes with it. Returns whether it was removed. */
export async function confirmRemoveRemote(name: string): Promise<boolean> {
  const s = useStore.getState();
  const prefix = `${name}/`;
  const tracking = s.branches
    .filter((b) => !b.remote && b.upstream?.startsWith(prefix))
    .map((b) => b.name);
  const fetched = remoteBranches(s.branches).filter((b) =>
    b.name.startsWith(prefix),
  ).length;
  const lines = [
    `Remove the remote “${name}”?`,
    "",
    `Nothing changes on the server. ${fetched ? `Its ${fetched} remote ${fetched === 1 ? "branch is" : "branches are"} removed from this computer.` : ""}`.trim(),
  ];
  if (tracking.length)
    lines.push(
      `${tracking.join(", ")} ${tracking.length === 1 ? "stops" : "stop"} tracking it.`,
    );
  if (!confirm(lines.join("\n"))) return false;
  return s.run(`Removing ${name}`, (id) => window.api.remoteRemove(id, name));
}

/** The remotes: a list to fetch, edit and remove them, the default push remote, and the add / edit form. */
export function RemotesDialog() {
  const mode = useStore((s) => s.remotesMode);
  const remotes = useStore((s) => s.remotes);
  const busy = useStore((s) => s.busy);
  const { setDialog, openRemotes, run, fetchRemote } = useStore.getState();
  const ref = useModal();
  // Whether the form was opened from the list (then it goes back there), or straight from elsewhere.
  const [fromList, setFromList] = useState(mode.mode === "list");
  const [problem, setProblem] = useState<string | null>(null);
  const close = () => setDialog(null);

  const editing =
    mode.mode === "edit"
      ? (remotes?.find((r) => r.name === mode.name) ?? null)
      : null;
  const label =
    mode.mode === "add"
      ? "Add a remote"
      : mode.mode === "edit"
        ? `Edit ${mode.name}`
        : "Remotes";

  return (
    <dialog
      ref={ref}
      className="dialog remotes-dialog"
      onCancel={close}
      aria-label={label}
    >
      {mode.mode === "list" && (
        <RemoteList
          remotes={remotes}
          busy={!!busy}
          problem={problem}
          onAdd={() => {
            setProblem(null);
            setFromList(true);
            openRemotes({ mode: "add" });
          }}
          onEdit={(name) => {
            setProblem(null);
            setFromList(true);
            openRemotes({ mode: "edit", name });
          }}
          onFetch={(name) =>
            void fetchRemote(name).then((ok) =>
              setProblem(ok ? null : takeError()),
            )
          }
          onRemove={(name) =>
            void confirmRemoveRemote(name).then((ok) =>
              setProblem(ok ? null : takeError()),
            )
          }
          onPushDefault={(name) =>
            void run("Changing the push remote", (id) =>
              window.api.setPushDefault(id, name),
            ).then((ok) => setProblem(ok ? null : takeError()))
          }
          onClose={close}
        />
      )}
      {mode.mode !== "list" && (
        <RemoteForm
          key={mode.mode === "edit" ? `edit:${mode.name}` : "add"}
          editing={mode.mode === "edit" ? editing : null}
          missing={
            mode.mode === "edit" && !editing && remotes !== null
              ? mode.name
              : null
          }
          remotes={remotes ?? []}
          busy={!!busy}
          backLabel={fromList ? "Back" : "Cancel"}
          onBack={() => (fromList ? openRemotes({ mode: "list" }) : close())}
          onDone={() => (fromList ? openRemotes({ mode: "list" }) : close())}
        />
      )}
    </dialog>
  );
}

function RemoteList(props: {
  remotes: RemoteInfo[] | null;
  busy: boolean;
  problem: string | null;
  onAdd(): void;
  onEdit(name: string): void;
  onFetch(name: string): void;
  onRemove(name: string): void;
  onPushDefault(name: string | null): void;
  onClose(): void;
}) {
  const {
    remotes,
    busy,
    problem,
    onAdd,
    onEdit,
    onFetch,
    onRemove,
    onPushDefault,
    onClose,
  } = props;
  const upstream = useStore((s) => s.status?.branch.upstream ?? null);
  const head = useStore((s) => s.status?.branch.head ?? null);
  const def = remotes?.find((r) => r.pushDefault)?.name ?? "";
  const pushesTo = pushRemoteOf(remotes, upstream);

  return (
    <div>
      <h2>Remotes</h2>
      {remotes === null && <p className="muted">Loading…</p>}
      {remotes?.length === 0 && (
        <p className="muted remotes-empty">
          This repository has no remotes yet. Add one to fetch from it and push
          to it, or use Publish to create a repository for it on a host you’re
          signed in to.
        </p>
      )}
      {!!remotes?.length && (
        <ul className="remote-list" aria-label="Remotes">
          {remotes.map((r) => {
            const summary = fetchSummary(r);
            return (
              <li key={r.name} className="remote-item">
                <div className="remote-item-text">
                  <span className="remote-item-name">
                    {r.name}
                    {r.pushDefault && (
                      <span
                        className="tag"
                        title="Push goes here for every branch"
                      >
                        push
                      </span>
                    )}
                  </span>
                  <span className="mono remote-item-url" title={r.url}>
                    {r.url}
                  </span>
                  {r.pushUrl && (
                    <span
                      className="mono remote-item-url"
                      title={`Pushes go to ${r.pushUrl}`}
                    >
                      <span className="muted">push: </span>
                      {r.pushUrl}
                    </span>
                  )}
                  {summary && (
                    <span className="muted remote-item-meta">{summary}</span>
                  )}
                </div>
                <div className="remote-item-actions">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => onFetch(r.name)}
                    title={`Download what is new on ${r.name}`}
                  >
                    Fetch
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => onEdit(r.name)}
                    aria-label={`Edit ${r.name}`}
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => onRemove(r.name)}
                    aria-label={`Remove ${r.name}`}
                  >
                    Remove
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {!!remotes?.length && (
        <label className="remote-push-default">
          Push goes to
          <select
            value={def}
            disabled={busy}
            onChange={(e) => onPushDefault(e.target.value || null)}
          >
            <option value="">Each branch’s upstream (Git’s default)</option>
            {remotes.map((r) => (
              <option key={r.name} value={r.name}>
                {r.name}, for every branch
              </option>
            ))}
          </select>
          <span className="muted hint">
            {def
              ? `Push and new branches go to ${def}. Pull still uses each branch’s upstream: handy for a fork (pull from upstream, push to your copy).`
              : head && pushesTo
                ? `Push sends ${head} to ${pushesTo}${upstream ? "" : " (its first push makes it the upstream)"}.`
                : "Push sends each branch to the remote it tracks."}
          </span>
        </label>
      )}
      {problem && (
        <p className="warn" role="alert">
          {problem}
        </p>
      )}
      <div className="dialog-actions">
        <button
          type="button"
          className="grow-left"
          disabled={busy}
          onClick={onAdd}
        >
          + Add remote
        </button>
        <button type="button" className="primary" onClick={onClose}>
          Close
        </button>
      </div>
    </div>
  );
}

type Source = "url" | "accounts";

function RemoteForm(props: {
  editing: RemoteInfo | null;
  missing: string | null;
  remotes: RemoteInfo[];
  busy: boolean;
  backLabel: string;
  onBack(): void;
  onDone(): void;
}) {
  const { editing, missing, remotes, busy, backLabel, onBack, onDone } = props;
  const adding = !editing;
  const taken = remotes.map((r) => r.name).filter((n) => n !== editing?.name);
  const account = useStore(
    (s) => s.account ?? s.enterpriseAccount ?? s.hostAccounts[0] ?? null,
  );
  const repos = useStore((s) => s.githubRepos);
  const reposLoading = useStore((s) => s.githubReposLoading);
  const reposError = useStore((s) => s.githubReposError);
  const branches = useStore((s) => s.branches);
  const { loadGitHubRepos, run, setDialog } = useStore.getState();

  const [source, setSource] = useState<Source>("url");
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<GitHubRepo | null>(null);
  const [name, setName] = useState(
    editing?.name ?? (taken.includes("origin") ? "" : "origin"),
  );
  const [nameTouched, setNameTouched] = useState(!!editing);
  const [url, setUrl] = useState(editing?.url ?? "");
  const [pushUrl, setPushUrl] = useState(editing?.pushUrl ?? "");
  const [tags, setTags] = useState<RemoteTags>(editing?.tags ?? "default");
  const [someBranches, setSomeBranches] = useState(!!editing?.branches);
  const [branchList, setBranchList] = useState(
    editing?.branches?.join(", ") ?? "",
  );
  const [fetchNow, setFetchNow] = useState(true);
  const [check, setCheck] = useState<{
    url: string;
    result: RemoteCheck | null;
  } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [more, setMore] = useState(
    !!editing &&
      (!!editing.pushUrl ||
        editing.tags !== "default" ||
        !!editing.branches ||
        editing.customFetch),
  );

  useEffect(() => {
    if (
      source === "accounts" &&
      account &&
      repos === null &&
      !reposLoading &&
      !reposError
    )
      void loadGitHubRepos();
  }, [source, account, repos, reposLoading, reposError, loadGitHubRepos]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = repos ?? [];
    return q
      ? list.filter(
          (r) =>
            r.fullName.toLowerCase().includes(q) ||
            r.description?.toLowerCase().includes(q),
        )
      : list;
  }, [repos, query]);

  if (missing) {
    return (
      <div>
        <h2>Edit remote</h2>
        <p className="warn">There is no remote named {missing} any more.</p>
        <div className="dialog-actions">
          <button type="button" onClick={onBack}>
            {backLabel}
          </button>
        </div>
      </div>
    );
  }
  if (!adding && !editing) return null;

  const trimmedName = name.trim();
  const nameProblem = !trimmedName
    ? null
    : taken.includes(trimmedName)
      ? `There is a remote named ${trimmedName} already.`
      : /\s/.test(trimmedName)
        ? "A remote name can’t contain spaces."
        : /^-|\.\.|[~^:?*[\\]|\.lock$|^\.|\/$|\/\//.test(trimmedName)
          ? "Use letters, digits, “-”, “_”, “.” or “/”, without “..”."
          : null;
  const trimmedUrl = url.trim();
  const branchNames = branchList
    .split(/[\s,]+/)
    .map((b) => b.trim())
    .filter(Boolean);
  const branchesValue = someBranches ? branchNames : null;
  const checked = check && check.url === trimmedUrl ? check.result : undefined;
  const checking =
    check !== null && check.url === trimmedUrl && check.result === null;
  // Renaming moves the remote's branches; say which local branches follow.
  const renamed = editing && trimmedName && trimmedName !== editing.name;
  const followers = renamed
    ? branches
        .filter((b) => !b.remote && b.upstream?.startsWith(`${editing.name}/`))
        .map((b) => b.name)
    : [];

  const runCheck = async (): Promise<RemoteCheck | null> => {
    const at = trimmedUrl;
    if (!at) return null;
    setCheck({ url: at, result: null });
    const repoId = useStore.getState().repoId;
    if (!repoId) return null;
    let result: RemoteCheck;
    try {
      result = await window.api.remoteCheck(repoId, at);
    } catch (e) {
      result = {
        ok: false,
        branches: 0,
        defaultBranch: null,
        error: errorMessage(e),
      };
    }
    setCheck((c) => (c && c.url === at ? { url: at, result } : c));
    return result;
  };

  const pick = (r: GitHubRepo) => {
    setPicked(r);
    setUrl(r.cloneUrl);
    if (!nameTouched) setName(suggestRemoteName(r.owner, taken));
  };

  const submit = async () => {
    setProblem(null);
    const request = {
      name: trimmedName,
      url: trimmedUrl,
      pushUrl: pushUrl.trim(),
      tags,
      branches: branchesValue,
    };
    if (adding) {
      // Connect first, unless that was just done for this URL; a failure asks before adding anyway.
      const result = checked ?? (await runCheck());
      if (result && !result.ok && !(checked && !checked.ok)) return;
      let fetchError: string | null = null;
      const ok = await run(`Adding ${trimmedName}`, async (id) => {
        fetchError = (await window.api.remoteAdd(id, request, fetchNow))
          .fetchError;
      });
      if (!ok) return setProblem(takeError());
      if (fetchError)
        useStore
          .getState()
          .setError(
            `Added ${trimmedName}, but fetching it failed:\n${fetchError}`,
          );
      else
        useStore
          .getState()
          .setNotice(
            `Added ${trimmedName}${fetchNow ? " and fetched it" : ""}.`,
          );
      if (fetchError) setDialog(null);
      else onDone();
      return;
    }
    const ok = await run(`Saving ${editing!.name}`, (id) =>
      window.api.remoteEdit(id, editing!.name, request),
    );
    if (!ok) return setProblem(takeError());
    onDone();
  };

  const failedCheck = checked && !checked.ok;
  const canSubmit =
    !!trimmedName &&
    !!trimmedUrl &&
    !nameProblem &&
    !busy &&
    !checking &&
    (!someBranches || branchNames.length > 0);

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (canSubmit) void submit();
      }}
    >
      <h2>{adding ? "Add a remote" : `Edit ${editing!.name}`}</h2>
      {adding && (
        <div className="seg" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={source === "url"}
            className={source === "url" ? "active" : ""}
            onClick={() => setSource("url")}
          >
            URL
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={source === "accounts"}
            className={source === "accounts" ? "active" : ""}
            onClick={() => setSource("accounts")}
          >
            Your repositories
          </button>
        </div>
      )}

      {adding && source === "accounts" && !account && (
        <p className="muted">
          Sign in to GitHub, GitLab, Gitea or Bitbucket (Settings → Accounts) to
          choose from your repositories.
        </p>
      )}
      {adding && source === "accounts" && account && (
        <div className="remote-repos">
          <div className="clone-search">
            <input
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter your repositories"
              aria-label="Filter repositories"
            />
            <button
              type="button"
              className="ghost"
              disabled={reposLoading}
              onClick={() => void loadGitHubRepos()}
              title="Reload the list"
            >
              ↻
            </button>
          </div>
          <AccountRepoList
            repos={repos}
            filtered={filtered}
            loading={reposLoading}
            loadError={reposError}
            query={query}
            selectedUrl={picked?.cloneUrl ?? null}
            onSelect={pick}
            onPick={(r) => {
              pick(r);
              setSource("url");
            }}
            onRetry={() => void loadGitHubRepos()}
          />
        </div>
      )}

      <div className="remote-fields">
        <label>
          Name
          <input
            autoFocus={adding ? source === "url" : true}
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              setNameTouched(true);
            }}
            placeholder={
              taken.includes("origin") ? "upstream, backup, my-fork…" : "origin"
            }
            spellCheck={false}
            aria-invalid={!!nameProblem}
          />
        </label>
        {nameProblem && <p className="warn">{nameProblem}</p>}
        {renamed && followers.length > 0 && (
          <p className="muted hint">
            {followers.join(", ")} will track {trimmedName} instead.
          </p>
        )}
        <label>
          URL
          <span className="remote-url-row">
            <input
              className="mono"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://github.com/owner/repo.git  or  git@github.com:owner/repo.git"
              spellCheck={false}
            />
            <button
              type="button"
              disabled={!trimmedUrl || checking}
              onClick={() => void runCheck()}
              title="Connect to it without adding it"
            >
              Check
            </button>
          </span>
        </label>
        <p
          className={`remote-check ${checked && !checked.ok ? "warn" : "muted"}`}
          role="status"
          aria-live="polite"
        >
          {checking
            ? "Connecting…"
            : checked?.ok
              ? checked.branches === 0
                ? "Connected: it has no branches yet."
                : `Connected: ${checked.branches} ${checked.branches === 1 ? "branch" : "branches"}${checked.defaultBranch ? `, default ${checked.defaultBranch}` : ""}.`
              : checked
                ? `Couldn’t connect: ${checked.error}`
                : "\u00a0"}
        </p>

        <details
          className="remote-more"
          open={more}
          onToggle={(e) =>
            setMore((e.currentTarget as HTMLDetailsElement).open)
          }
        >
          <summary>More options</summary>
          <div className="remote-more-body">
            <label>
              Push URL
              <input
                className="mono"
                value={pushUrl}
                onChange={(e) => setPushUrl(e.target.value)}
                placeholder="The same as the URL"
                spellCheck={false}
              />
              <span className="muted hint">
                To fetch from one address and push to another (e.g. HTTPS to
                fetch, SSH to push).
              </span>
            </label>
            <label>
              Tags
              <select
                value={tags}
                onChange={(e) => setTags(e.target.value as RemoteTags)}
              >
                <option value="default">
                  Tags on the commits fetched (Git’s default)
                </option>
                <option value="all">All tags</option>
                <option value="none">No tags</option>
              </select>
            </label>
            <fieldset
              className="remote-branches"
              disabled={!!editing?.customFetch}
            >
              <legend>Branches to fetch</legend>
              <label className="check">
                <input
                  type="radio"
                  name="remote-branches"
                  checked={!someBranches}
                  onChange={() => setSomeBranches(false)}
                />
                <span>All branches</span>
              </label>
              <label className="check">
                <input
                  type="radio"
                  name="remote-branches"
                  checked={someBranches}
                  onChange={() => setSomeBranches(true)}
                />
                <span>Only these</span>
              </label>
              {someBranches && (
                <input
                  className="mono"
                  value={branchList}
                  onChange={(e) => setBranchList(e.target.value)}
                  placeholder="main, release/*"
                  aria-label="Branches to fetch"
                  spellCheck={false}
                />
              )}
              {editing?.customFetch && (
                <span className="muted hint">
                  This remote has hand-written fetch settings; DiffStation leaves
                  them as they are.
                </span>
              )}
            </fieldset>
          </div>
        </details>

        {adding && (
          <label className="check">
            <input
              type="checkbox"
              checked={fetchNow}
              onChange={(e) => setFetchNow(e.target.checked)}
            />
            <span>Fetch it after adding</span>
          </label>
        )}
      </div>

      {problem && (
        <p className="warn" role="alert">
          {problem}
        </p>
      )}
      <div className="dialog-actions">
        <button type="button" onClick={onBack}>
          {backLabel}
        </button>
        <button type="submit" className="primary" disabled={!canSubmit}>
          {adding ? (failedCheck ? "Add anyway" : "Add remote") : "Save"}
        </button>
      </div>
    </form>
  );
}

/** Push the current branch to one or more chosen remotes. */
export function PushToDialog() {
  const remotes = useStore((s) => s.remotes);
  const status = useStore((s) => s.status);
  const busy = useStore((s) => s.busy);
  const { setDialog, pushToRemotes } = useStore.getState();
  const ref = useModal();
  const head = status?.branch.head ?? null;
  const upstream = status?.branch.upstream ?? null;
  const first = pushRemoteOf(remotes, upstream);
  const [chosen, setChosen] = useState<string[]>(first ? [first] : []);
  const [target, setTarget] = useState(
    () =>
      (upstream && remotes
        ? (splitRemoteBranch(
            upstream,
            remotes.map((r) => r.name),
          )?.branch ?? head)
        : head) ?? "",
  );
  const [makeUpstream, setMakeUpstream] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const close = () => setDialog(null);
  if (!head || !remotes) return null;

  const one = chosen.length === 1 ? chosen[0] : null;
  const t = target.trim();
  const willTrack = one && t ? `${one}/${t}` : null;
  const tracksAlready = willTrack !== null && willTrack === upstream;
  const toggle = (name: string) =>
    setChosen((c) =>
      c.includes(name)
        ? c.filter((x) => x !== name)
        : remotes.map((r) => r.name).filter((n) => n === name || c.includes(n)),
    );

  return (
    <dialog
      ref={ref}
      className="dialog push-to-dialog"
      onCancel={close}
      aria-label={`Push ${head}`}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!chosen.length || !t) return;
          void pushToRemotes(chosen, t, !!one && makeUpstream).then((ok) =>
            ok ? close() : setProblem(takeError()),
          );
        }}
      >
        <h2>Push {head}</h2>
        <fieldset className="push-to-remotes">
          <legend>To</legend>
          {remotes.map((r) => (
            <label key={r.name} className="check">
              <input
                type="checkbox"
                checked={chosen.includes(r.name)}
                onChange={() => toggle(r.name)}
              />
              <span className="push-to-remote" title={r.pushUrl ?? r.url}>
                <strong>{r.name}</strong>{" "}
                <span className="muted mono">{r.pushUrl ?? r.url}</span>
              </span>
            </label>
          ))}
          {remotes.length > 1 && (
            <button
              type="button"
              className="link"
              onClick={() =>
                setChosen(
                  chosen.length === remotes.length
                    ? []
                    : remotes.map((r) => r.name),
                )
              }
            >
              {chosen.length === remotes.length ? "Choose none" : "Choose all"}
            </button>
          )}
        </fieldset>
        <label>
          As branch
          <input
            className="mono"
            value={target}
            onChange={(e) => setTarget(e.target.value)}
            spellCheck={false}
          />
        </label>
        <label className="check">
          <input
            type="checkbox"
            checked={!!one && (makeUpstream || !upstream || tracksAlready)}
            disabled={!one || !upstream || tracksAlready}
            onChange={(e) => setMakeUpstream(e.target.checked)}
          />
          <span>
            {!one
              ? "Pushing to several remotes leaves the upstream as it is"
              : tracksAlready
                ? `${head} tracks ${willTrack} already`
                : !upstream
                  ? `${head} will track ${willTrack ?? "…"} (it tracks nothing yet)`
                  : `Make ${head} track ${willTrack ?? "…"} instead of ${upstream}`}
          </span>
        </label>
        {problem && (
          <p className="warn" role="alert">
            {problem}
          </p>
        )}
        <div className="dialog-actions">
          <button type="button" onClick={close}>
            Cancel
          </button>
          <button
            type="submit"
            className="primary"
            disabled={!chosen.length || !t || !!busy}
          >
            {chosen.length > 1 ? `Push to ${chosen.length} remotes` : "Push"}
          </button>
        </div>
      </form>
    </dialog>
  );
}

/** A remote branch picker, grouped by remote. */
function RemoteBranchSelect(props: {
  value: string;
  onChange(v: string): void;
  none?: string;
  label: string;
}) {
  const branches = useStore((s) => s.branches);
  const remotes = useStore((s) => s.remotes);
  const names = (remotes ?? []).map((r) => r.name);
  const groups = new Map<string, string[]>();
  for (const b of remoteBranches(branches)) {
    const remote = splitRemoteBranch(b.name, names)?.remote ?? "";
    groups.set(remote, [...(groups.get(remote) ?? []), b.name]);
  }
  return (
    <select
      value={props.value}
      onChange={(e) => props.onChange(e.target.value)}
      aria-label={props.label}
    >
      {props.none !== undefined && <option value="">{props.none}</option>}
      {[...groups].map(([remote, list]) => (
        <optgroup key={remote} label={remote}>
          {list.map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </optgroup>
      ))}
    </select>
  );
}

/** The remote branch with the same name as `head` on the push remote, else on any remote. */
function sameNamed(
  head: string | null,
  remotes: RemoteInfo[] | null,
  branchNames: string[],
  prefer: string | null,
): string {
  if (!head) return "";
  const order = [prefer, ...(remotes ?? []).map((r) => r.name)].filter(
    Boolean,
  ) as string[];
  for (const r of order)
    if (branchNames.includes(`${r}/${head}`)) return `${r}/${head}`;
  return "";
}

/** Pull any remote branch into the current one, once. */
export function PullFromDialog() {
  const status = useStore((s) => s.status);
  const remotes = useStore((s) => s.remotes);
  const branches = useStore((s) => s.branches);
  const busy = useStore((s) => s.busy);
  const { setDialog, pullFrom } = useStore.getState();
  const ref = useModal();
  const head = status?.branch.head ?? "HEAD";
  const upstream = status?.branch.upstream ?? null;
  const all = remoteBranches(branches).map((b) => b.name);
  const [value, setValue] = useState(
    upstream && all.includes(upstream)
      ? upstream
      : sameNamed(status?.branch.head ?? null, remotes, all, null) ||
          (all[0] ?? ""),
  );
  const [problem, setProblem] = useState<string | null>(null);
  const close = () => setDialog(null);
  const split = value
    ? splitRemoteBranch(
        value,
        (remotes ?? []).map((r) => r.name),
      )
    : null;

  return (
    <dialog
      ref={ref}
      className="dialog"
      onCancel={close}
      aria-label="Pull from a remote branch"
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!split) return;
          void pullFrom(split.remote, split.branch).then((ok) =>
            ok ? close() : setProblem(takeError()),
          );
        }}
      >
        <h2>Pull into {head}</h2>
        {all.length === 0 ? (
          <p className="muted">
            There are no remote branches yet: fetch first.
          </p>
        ) : (
          <label>
            From
            <RemoteBranchSelect
              value={value}
              onChange={setValue}
              label="Remote branch"
            />
            <span className="muted hint">
              Fetches it and merges it into {head} (or rebases, if Git’s
              pull.rebase is set), once. {head} keeps tracking{" "}
              {upstream ?? "nothing"}.
            </span>
          </label>
        )}
        {problem && (
          <p className="warn" role="alert">
            {problem}
          </p>
        )}
        <div className="dialog-actions">
          <button type="button" onClick={close}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={!split || !!busy}>
            Pull
          </button>
        </div>
      </form>
    </dialog>
  );
}

/** Choose the remote branch a local branch tracks (pulls from, and pushes to by default). */
export function UpstreamDialog() {
  const branchName = useStore((s) => s.upstreamBranch);
  const branches = useStore((s) => s.branches);
  const remotes = useStore((s) => s.remotes);
  const busy = useStore((s) => s.busy);
  const { setDialog, run } = useStore.getState();
  const ref = useModal();
  const branch =
    branches.find((b) => !b.remote && b.name === branchName) ?? null;
  const all = remoteBranches(branches).map((b) => b.name);
  const [value, setValue] = useState(
    branch?.upstream ?? sameNamed(branchName, remotes, all, null),
  );
  const [problem, setProblem] = useState<string | null>(null);
  const close = () => setDialog(null);
  if (!branchName) return null;
  const current = branch?.upstream ?? "";

  return (
    <dialog
      ref={ref}
      className="dialog"
      onCancel={close}
      aria-label={`Upstream of ${branchName}`}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (value === current) return close();
          void run(
            value ? `Tracking ${value}` : `Untracking ${branchName}`,
            (id) => window.api.setUpstream(id, branchName, value || null),
          ).then((ok) => (ok ? close() : setProblem(takeError())));
        }}
      >
        <h2>Upstream of {branchName}</h2>
        <label>
          Tracks
          <RemoteBranchSelect
            value={value}
            onChange={setValue}
            none="Nothing (stop tracking)"
            label="Remote branch"
          />
          <span className="muted hint">
            Pull brings in its commits, the ↑ ↓ counts compare with it, and Push
            sends {branchName} there (unless a push remote is set under
            Remotes).
          </span>
        </label>
        {all.length === 0 && (
          <p className="muted">
            There are no remote branches yet: fetch, or push the branch first.
          </p>
        )}
        {problem && (
          <p className="warn" role="alert">
            {problem}
          </p>
        )}
        <div className="dialog-actions">
          <button type="button" onClick={close}>
            Cancel
          </button>
          <button
            type="submit"
            className="primary"
            disabled={!!busy || !branch}
          >
            Save
          </button>
        </div>
      </form>
    </dialog>
  );
}
