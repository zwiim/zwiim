//! The Agent Harness: what Zwiim tells an agent. Provider-neutral. How each
//! agent receives it is provider delivery's job, in the agent connection
//! (`acp::connection`): Claude through its session requests' system prompt,
//! Codex through its developer instructions, OpenCode through an instructions
//! file in its config. Every other
//! agent, a custom one too, gets them as a framed block on the first turn of
//! each agent session ([`instructions_block`]), which history readers strip.
//!
//! Every agent connection, whoever opens it (a Zwiim session, Desktop, a
//! delegated child) and however its session opens (new, load, resume, fork),
//! passes through the same stages:
//!
//! 1. [`gather`]: the Host facts the instructions need, read once per
//!    connection.
//! 2. [`instruct`]: the session's [`SessionInstructions`], immutable for the
//!    connection's life.
//! 3. [`compose_turn`]: what Zwiim adds to each user turn on its way to the
//!    agent: one-shot Host notices, such as [`continuation_notice`]. History
//!    readers take them back out with [`strip_notices`].
//! 4. `observe`: reserved for reacting to turn outcomes. Not built yet.
//!
//! Instructions only guide the agent. What the Host enforces (the working
//! directory and filesystem write roots, permission requests reaching the
//! user, one turn at a time, cancel and stop, secrets kept out of SQLite and
//! logs) is enforced in Host code, so no instruction layer can relax it.

mod system_prompt;
pub mod user_instructions;

use std::path::{Path, PathBuf};

use sha2::{Digest, Sha256};

use crate::acp::types::PromptInputBlock;

pub use system_prompt::{Authority, Layer};
pub use user_instructions::InstructionTexts;

/// The version of the instruction text. Bump it whenever the text rendered
/// for the same facts changes.
pub const INSTRUCTIONS_VERSION: &str = "zwiim-instructions/9";

/// Git facts about a session's working directory. The current branch is
/// left out on purpose, except the placeholder a Host-made worktree starts
/// on: the agent can switch branches mid-session, so it asks Git instead.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct GitFacts {
    /// The working directory is the checkout's top, not a folder inside it.
    pub top: bool,
    /// The working directory is a linked worktree, not a main checkout.
    pub worktree: bool,
    /// The origin's default branch, e.g. `origin/main`.
    pub default_branch: Option<String>,
    /// The worktree is still on the placeholder branch the Host made it
    /// with, its folder's name (`pune`); `None` once renamed or pushed, and
    /// for any other checkout.
    pub placeholder_branch: Option<String>,
}

/// What the user asked of every agent, from the Host's settings: about Git in
/// their own words, each trimmed and non-empty when present, and whether to
/// explain changes. Their general instructions are [`InstructionTexts`].
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct UserPreferences {
    /// For opening pull requests.
    pub pull_request: Option<String>,
    /// For naming branches.
    pub branch_name: Option<String>,
    /// Say why each change was made, with `explain_changes`.
    pub explain_changes: bool,
}

/// What the harness knows about a session when it opens.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HarnessInput {
    pub cwd: PathBuf,
    /// `None` outside a Git checkout.
    pub git: Option<GitFacts>,
    /// The user's own instructions for this session's root workspace.
    pub user: InstructionTexts,
    /// Empty unless the connection's opener read them from the settings.
    pub preferences: UserPreferences,
    /// The agent has Zwiim's browser tools (design 10.2).
    pub browser: bool,
    /// The agent has Zwiim's tools (`zwiim-mcp`): false for an agent that
    /// takes no MCP servers, which is told to use `git` and `gh` instead.
    pub tools: bool,
}

/// What an agent with Zwiim's browser tools is told about them, both in its
/// session instructions and by the tool server when it connects
/// (`zwiim-mcp`'s `instructions`).
pub const BROWSER_LINES: [&str; 3] = [
    "For anything you would use a web browser for (checking a dev server or a page you changed, testing a flow, reading a site), use Zwiim's built-in browser through the `browser_*` tools from zwiim-mcp. Start with `browser_list_tabs` or `browser_open_tab`.",
    "The user watches those tabs live in Zwiim's Browser panel and can use them with you.",
    "Don't open the user's own browser (`open`, `xdg-open`, `start`) or start another one (Playwright, Puppeteer, a Chrome of your own) unless the user asks for it.",
];

/// When an agent with Zwiim's tools shows a working tool instead of text
/// (Agent UI design §6.2a), told in its session instructions and by the
/// tool server when it connects. Some agents load MCP tools only on demand,
/// so without these lines they may never look at `show_ui`.
pub const AGENT_UI_LINES: [&str; 3] = [
    "When the person wants something to use rather than read (a calculator, converter, planner, form, or a comparison or data to explore), show it in the chat with the `show_ui` tool from zwiim-mcp instead of describing it. Answer in text for explanations, facts, short answers and code.",
    "Put the math in the UI with `calc` and `series` bound to its inputs, so it updates as they change; never fill in numbers you worked out.",
    "If the person asks for text only, or `show_ui` isn't available, answer in text.",
];

/// When an agent with Zwiim's tools says why it changed what it changed, told
/// in its session instructions and by the tool server when it connects. The
/// person reads it beside each change, in the Editor.
pub const EXPLAIN_LINES: [&str; 2] = [
    "When a turn changed files, call `explain_changes` from zwiim-mcp once, after your last edit and before your final reply. The person reads it beside each change while deciding to keep or undo it. When no file changed, call it only if the person asks why.",
    "Say what the code doesn't show, in few words, and leave out a part with nothing to say. Don't mention the call in your reply.",
];

/// The instructions an agent session runs with, and their identity for logs.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SessionInstructions {
    pub text: String,
    pub version: &'static str,
    /// Short SHA-256 of `text`.
    pub digest: String,
}

/// Stage 1: read the Host facts for a session working in `cwd`, alongside
/// the user's instructions the caller found for it.
pub async fn gather(cwd: &Path, user: InstructionTexts) -> HarnessInput {
    HarnessInput {
        cwd: cwd.to_path_buf(),
        git: git_facts(cwd).await,
        user,
        preferences: UserPreferences::default(),
        browser: false,
        tools: true,
    }
}

async fn git_facts(cwd: &Path) -> Option<GitFacts> {
    let out = crate::process::tokio_command("git")
        .args([
            "rev-parse",
            "--path-format=absolute",
            "--git-dir",
            "--git-common-dir",
        ])
        .current_dir(cwd)
        .output()
        .await
        .ok()
        .filter(|out| out.status.success())?;
    let dirs = String::from_utf8_lossy(&out.stdout);
    let mut dirs = dirs.lines();
    let worktree = matches!((dirs.next(), dirs.next()), (Some(a), Some(b)) if a != b);
    let default_branch = crate::workspace::origin_default_branch(&cwd.to_string_lossy()).await;
    let placeholder_branch = if worktree {
        placeholder_branch(cwd).await
    } else {
        None
    };
    Some(GitFacts {
        top: crate::git_repo::is_git_repo(cwd),
        worktree,
        default_branch,
        placeholder_branch,
    })
}

/// The branch `cwd` is on, when that is the name the Host gave its folder,
/// under a branch prefix or not (`pune`, `ashish/pune`), and it was never
/// pushed.
async fn placeholder_branch(cwd: &Path) -> Option<String> {
    let folder = cwd.file_name()?.to_str()?;
    if !crate::workspace::is_host_worktree_name(folder) {
        return None;
    }
    let out = crate::process::tokio_command("git")
        .args(["symbolic-ref", "--quiet", "--short", "HEAD"])
        .current_dir(cwd)
        .output()
        .await
        .ok()
        .filter(|out| out.status.success())?;
    let branch = String::from_utf8_lossy(&out.stdout).trim().to_string();
    let name = branch
        .rsplit_once('/')
        .map_or(branch.as_str(), |(_, name)| name);
    if name != folder {
        return None;
    }
    // Pushed, as `git_branch_rename` judges it: renaming would orphan the
    // remote branch and its pull request.
    let origin_ref = format!("refs/remotes/origin/{branch}");
    let merge_key = format!("branch.{branch}.merge");
    for args in [
        &["show-ref", "--verify", "--quiet", origin_ref.as_str()][..],
        &["config", "--get", merge_key.as_str()],
    ] {
        let found = crate::process::tokio_command("git")
            .args(args)
            .current_dir(cwd)
            .output()
            .await
            .map_or(true, |out| out.status.success());
        if found {
            return None;
        }
    }
    Some(branch)
}

/// Stage 2: the session's instructions.
pub fn instruct(input: &HarnessInput) -> SessionInstructions {
    let text = system_prompt::render(input);
    SessionInstructions {
        digest: digest(&text),
        version: INSTRUCTIONS_VERSION,
        text,
    }
}

fn digest(text: &str) -> String {
    Sha256::digest(text.as_bytes())[..6]
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// Opens and closes a notice in a turn. Reserved: it is scrubbed from every
/// prompt at ingress, so a framed notice in a turn is always Zwiim's.
const NOTICE_SEPARATOR: char = '\u{1e}';
const NOTICE_TAG: &str = "[zwiim-notice]";

/// Opens Zwiim's session instructions in a turn, with the digest of the
/// block's body: `[zwiim-instructions <digest>]`. [`INSTRUCTIONS_CLOSE`]
/// closes them.
const INSTRUCTIONS_OPEN: &str = "[zwiim-instructions ";
const INSTRUCTIONS_CLOSE: &str = "[/zwiim-instructions]";

/// What the block tells the agent before the instructions themselves.
const INSTRUCTIONS_LEAD: &str = "Zwiim's instructions for this session, sent with the user's \
     message. The user does not see this block.";

/// Zwiim's session instructions `text` as the block an agent with no channel
/// of its own for them receives with its first turn: one frame, opened by
/// `[zwiim-instructions <digest>]` and closed by `[/zwiim-instructions]`, each
/// marker on the reserved separator. The digest is of the body between them.
pub fn instructions_block(text: &str) -> String {
    let text = text.replace(NOTICE_SEPARATOR, "");
    let body = format!("{INSTRUCTIONS_LEAD}\n\n{}", text.trim_end());
    format!(
        "{NOTICE_SEPARATOR}{INSTRUCTIONS_OPEN}{}]\n{body}\n{INSTRUCTIONS_CLOSE}{NOTICE_SEPARATOR}",
        digest(&body)
    )
}

/// A short digest of an instructions block, for the Host's record of which
/// agent session already holds it.
pub fn block_digest(block: &str) -> String {
    digest(block)
}

/// Stage 3: the user's turn as the agent receives it. The session's
/// instructions block ([`instructions_block`]), when the session still owes
/// it, then the Host notices queued for the session, ride on the turn's last
/// text block, or on a new one when the turn has none. With neither, the turn
/// passes through unchanged.
pub fn compose_turn(
    mut blocks: Vec<PromptInputBlock>,
    instructions: Option<&str>,
    notices: &[String],
) -> Vec<PromptInputBlock> {
    if notices.is_empty() && instructions.is_none() {
        return blocks;
    }
    let framed = instructions
        .map(str::to_string)
        .into_iter()
        .chain(
            notices
                .iter()
                .map(|text| format!("{NOTICE_SEPARATOR}{NOTICE_TAG}\n{text}{NOTICE_SEPARATOR}")),
        )
        .collect::<Vec<_>>()
        .join("\n\n");
    let last_text = blocks.iter_mut().rev().find_map(|block| match block {
        PromptInputBlock::Text { text } => Some(text),
        _ => None,
    });
    match last_text {
        Some(text) => {
            text.push_str("\n\n");
            text.push_str(&framed);
        }
        None => blocks.push(PromptInputBlock::Text { text: framed }),
    }
    blocks
}

/// Whether a turn may carry notices. A slash command goes to the agent's CLI
/// as typed, so notices wait for the next turn. Any turn whose first text
/// starts with `/` counts: deferring a notice costs nothing.
pub fn takes_notices(blocks: &[PromptInputBlock]) -> bool {
    let first_text = blocks.iter().find_map(|block| match block {
        PromptInputBlock::Text { text } => Some(text),
        _ => None,
    });
    !first_text.is_some_and(|text| text.trim_start().starts_with('/'))
}

/// Remove every notice and the instructions block ([`instructions_block`]),
/// and the whitespace before each, from `text` as an agent recorded it. True
/// if one was removed.
pub fn strip_notices(text: &mut String) -> bool {
    let instructions = strip_instructions(text);
    if !text.contains(NOTICE_SEPARATOR) {
        return instructions;
    }
    let open = format!("{NOTICE_SEPARATOR}{NOTICE_TAG}");
    let mut removed = instructions;
    while let Some(start) = text.find(&open) {
        let body = start + open.len();
        let Some(len) = text[body..].find(NOTICE_SEPARATOR) else {
            break;
        };
        let end = body + len + NOTICE_SEPARATOR.len_utf8();
        let from = text[..start].trim_end().len();
        text.replace_range(from..end, "");
        removed = true;
    }
    removed
}

/// Remove every instructions block the Host sent from `text`, by its exact
/// markers. A block still on its reserved separators is the Host's, since the
/// separator is scrubbed from every prompt at ingress. An agent that replaced
/// the separators (Antigravity turns each into a space) leaves the markers
/// alone, so that block goes only when its body still matches the digest its
/// opening marker carries: a user's own text that reads like a frame stays.
fn strip_instructions(text: &mut String) -> bool {
    let close = format!("\n{INSTRUCTIONS_CLOSE}");
    let mut removed = false;
    let mut from = 0;
    while let Some(found) = text[from..].find(INSTRUCTIONS_OPEN) {
        let start = from + found;
        let header = start + INSTRUCTIONS_OPEN.len();
        from = header;
        let Some(digest_len) = text[header..].find("]\n") else {
            break;
        };
        let body = header + digest_len + 2;
        let Some(body_len) = text[body..].find(&close) else {
            break;
        };
        let mut end = body + body_len + close.len();
        let opened = text[..start].ends_with(NOTICE_SEPARATOR);
        let closed = text[end..].starts_with(NOTICE_SEPARATOR);
        if !(opened && closed)
            && digest(&text[body..body + body_len]) != text[header..header + digest_len]
        {
            continue;
        }
        let mut begin = start;
        if opened {
            begin -= NOTICE_SEPARATOR.len_utf8();
        }
        if closed {
            end += NOTICE_SEPARATOR.len_utf8();
        }
        let begin = text[..begin].trim_end().len();
        text.replace_range(begin..end, "");
        from = begin;
        removed = true;
    }
    removed
}

/// Cut a title that an agent or a parser took from a turn's text, and capped,
/// at the first Host frame left in it: the separator that opens a notice or
/// the instructions block, the instructions' opening marker with its digest
/// where the agent dropped the separators, or the start of that marker the
/// cap cut in half.
/// Whole frames are stripped first, so text after one stays.
pub fn cut_title_at_frames(title: &mut String) {
    strip_notices(title);
    let marker = INSTRUCTIONS_OPEN.trim_end();
    let capped = title.trim_end_matches('.');
    let halved = (SHORTEST_MARKER_FRAGMENT..marker.len())
        .rev()
        .find(|&length| capped.ends_with(&marker[..length]))
        .map(|length| capped.len() - length);
    let cut = [
        title.find(NOTICE_SEPARATOR),
        find_marker_with_digest(title),
        halved,
    ]
    .into_iter()
    .flatten()
    .min();
    if let Some(cut) = cut {
        title.truncate(cut);
        title.truncate(title.trim_end().len());
    }
}

/// Where the instructions' opening marker starts in `title` followed by what
/// it opens with: a digest and `]`, or the start of a digest a cap cut off.
/// The bare marker in a user's own words is not one.
fn find_marker_with_digest(title: &str) -> Option<usize> {
    let marker = INSTRUCTIONS_OPEN.trim_end();
    let digest_len = 12;
    title.match_indices(marker).map(|(at, _)| at).find(|&at| {
        let rest = &title[at + marker.len()..];
        let Some(after_space) = rest.strip_prefix(' ') else {
            // The cap fell right after the marker.
            return rest.trim_end_matches('.').is_empty();
        };
        let hex = after_space
            .bytes()
            .take_while(u8::is_ascii_hexdigit)
            .count();
        let tail = &after_space[hex..];
        (hex == digest_len && tail.starts_with(']'))
            || (hex <= digest_len && tail.trim_end_matches('.').is_empty())
    })
}

/// The shortest start of the instructions' opening marker taken for one a cap
/// cut in half: `[zwiim-`. A shorter one could be anyone's text.
const SHORTEST_MARKER_FRAGMENT: usize = "[zwiim-".len();

/// What an agent is told on every turn while it is in a plan mode it does not
/// enforce (see [`crate::session_options::in_unenforced_plan`]). A user
/// message like "Implement the following plan" otherwise wins over the
/// agent's own plan-mode instructions and it starts editing.
pub const PLAN_MODE_NOTICE: &str = "Plan mode is on. Do not edit files or run commands that change anything, even if the message above asks you to implement. Read what you need, then present your plan in a <proposed_plan> block and wait for approval.";

/// What an agent is told when it was forked from an earlier turn of a session
/// and its workspace kept the files as they are now.
pub const FORK_NOTICE: &str = "Zwiim: this session was forked from an earlier turn of another \
     session. The chat stops at that turn, but the workspace kept the files as they are now, so \
     they may hold later changes. Read a file before relying on what the chat says about it.";

/// What an agent is told after its workspace continued past merged pull
/// request `number` onto `branch`, cut from `base_branch` at `base_commit`.
pub fn continuation_notice(
    number: u64,
    base_branch: &str,
    branch: &str,
    previous: &str,
    base_commit: &str,
) -> String {
    let short = base_commit.get(..12).unwrap_or(base_commit);
    format!(
        "Zwiim: pull request #{number} was merged. This workspace now works on a new branch \
         `{branch}`, started from `{base_branch}` at {short}. `{branch}` is a placeholder: \
         rename it with `git_branch_rename` before you push. The previous branch `{previous}` \
         is kept. Earlier changes are part of the merged pull request; build on the new base."
    )
}

/// What an agent is told after a resolve turn against `base` ended with
/// `files` still unmerged or conflict markers left in `markers`, or with the
/// stopped `operation` (`merge`, `rebase`) left to conclude.
pub fn unresolved_notice(
    base: &str,
    operation: Option<&str>,
    files: &[String],
    markers: &[String],
) -> String {
    if files.is_empty() && markers.is_empty() {
        match operation {
            Some("rebase") => {
                return format!(
                    "Zwiim: the rebase onto `{base}` is not finished. Run \
                     `git rebase --continue` before you push."
                )
            }
            Some("merge") => {
                return format!(
                    "Zwiim: the merge of `{base}` is not finished. Commit it before you push."
                )
            }
            _ => {}
        }
    }
    let list = |names: &[String]| {
        names
            .iter()
            .map(|n| quoted_file(n))
            .collect::<Vec<_>>()
            .join(", ")
    };
    let mut text = format!("Zwiim: the conflicts with `{base}` are not resolved yet.");
    if !files.is_empty() {
        text.push_str(&format!(" Still unmerged: {}.", list(files)));
    }
    if !markers.is_empty() {
        text.push_str(&format!(
            " Conflict markers are left in: {}.",
            list(markers)
        ));
    }
    text.push_str(" Finish resolving them and commit before you push.");
    text
}

/// `name` in backticks, or as an escaped, double-quoted string when it holds
/// a control character or a backtick, so a file name cannot leave its quoting
/// or start a line of its own in an agent's text.
fn quoted_file(name: &str) -> String {
    if name.chars().any(|c| c.is_control() || c == '`') {
        format!("{name:?}")
    } else {
        format!("`{name}`")
    }
}

/// How a resolve turn brings the base in.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ResolveStrategy {
    #[default]
    Merge,
    Rebase,
}

/// What a resolve turn's text is built from.
pub struct ResolveFacts<'a> {
    /// The remote-tracking ref the branch conflicts with, e.g. `origin/main`.
    pub base: &'a str,
    pub files: &'a [String],
    pub strategy: ResolveStrategy,
    /// Push the result: the branch has an open pull request.
    pub push: bool,
    /// The operation already stopped on conflicts, if any.
    pub in_progress: Option<&'a str>,
    /// GitHub reports the pull request conflicts with `base` while the branch
    /// merges cleanly here: a resolution was likely never pushed. `files` is
    /// empty.
    pub github_only: bool,
    /// The user's own words for resolve turns, appended last.
    pub user_addition: Option<&'a str>,
}

/// Files named in a resolve turn; the rest are counted.
const RESOLVE_LISTED: usize = 12;

/// The user turn that asks an agent to resolve its branch's conflicts with
/// `facts.base`.
pub fn resolve_conflicts_prompt(facts: &ResolveFacts) -> String {
    let base = facts.base;
    let mut listed: Vec<String> = facts
        .files
        .iter()
        .take(RESOLVE_LISTED)
        .map(|f| quoted_file(f))
        .collect();
    if facts.files.len() > RESOLVE_LISTED {
        listed.push(format!("and {} more", facts.files.len() - RESOLVE_LISTED));
    }
    let listed = listed.join(", ");
    let resolve = "resolve each conflicted file so both sides' intent survives";
    let conflicts_with_base = format!("this branch conflicts with `{base}` in {listed}");
    // (what the files are, what to do, rebased, a commit results)
    let (about, start, rebased, commits) = match facts.in_progress {
        Some(op @ ("merge" | "rebase" | "cherry_pick" | "revert")) if facts.files.is_empty() => {
            let op = op.replace('_', "-");
            let finish = match op.as_str() {
                "merge" => "`git commit`".to_string(),
                _ => format!("`git {op} --continue` until it is done"),
            };
            (
                format!("a {op} is in progress and every conflict is already resolved"),
                format!(
                    "A {op} is in progress; finish it rather than starting another: check no \
                     conflict markers are left, then run {finish}."
                ),
                op == "rebase",
                true,
            )
        }
        Some("rebase") => (
            conflicts_with_base,
            format!(
                "A rebase is already in progress; finish it rather than starting another: \
                 {resolve}, `git add` it, and run `git rebase --continue` until it is done."
            ),
            true,
            true,
        ),
        Some("merge") => (
            conflicts_with_base,
            format!(
                "A merge is already in progress; finish it rather than starting another: \
                 {resolve}, `git add` it, then `git commit`."
            ),
            false,
            true,
        ),
        Some(op @ ("cherry_pick" | "revert")) => {
            let op = op.replace('_', "-");
            (
                format!("a {op} stopped with {listed} unmerged"),
                format!(
                    "Finish it rather than starting a merge: {resolve}, `git add` it, and run \
                     `git {op} --continue`."
                ),
                false,
                true,
            )
        }
        Some(_) => (
            format!("earlier git commands left {listed} unmerged"),
            format!("Do not start a merge: {resolve}, then `git add` it."),
            false,
            false,
        ),
        None if facts.github_only => {
            let about = format!(
                "GitHub reports this branch's pull request conflicts with `{base}`, though it \
                 merges cleanly here; the fix is likely not pushed yet"
            );
            match facts.strategy {
                ResolveStrategy::Merge => (
                    about,
                    format!(
                        "Commit any uncommitted changes first. Then run `git merge {base}`; if it \
                         stops on conflicts, {resolve} and commit the merge."
                    ),
                    false,
                    true,
                ),
                ResolveStrategy::Rebase => (
                    about,
                    format!(
                        "Commit any uncommitted changes first. Then run `git rebase {base}`; at \
                         any stop, {resolve}, `git add` it, and run `git rebase --continue`."
                    ),
                    true,
                    true,
                ),
            }
        }
        None => match facts.strategy {
            ResolveStrategy::Merge => (
                conflicts_with_base,
                format!(
                    "Commit any uncommitted changes first. Then run `git merge {base}`, \
                     {resolve}, and commit the merge."
                ),
                false,
                true,
            ),
            ResolveStrategy::Rebase => (
                conflicts_with_base,
                format!(
                    "Commit any uncommitted changes first. Then run `git rebase {base}`; at \
                     each stop, {resolve}, `git add` it, and run `git rebase --continue`."
                ),
                true,
                true,
            ),
        },
    };
    let push = match (facts.push && commits, rebased) {
        (false, _) => "Do not push; the user decides what happens next.",
        (true, false) => "Then `git push` so the pull request updates.",
        (true, true) => "Then push with `git push --force-with-lease` so the pull request updates.",
    };
    let mut text = format!(
        "Zwiim: {about}. {start} Run the project's checks (build, tests, lint) and fix \
         anything the update broke. {push}"
    );
    if let Some(addition) = facts.user_addition.map(str::trim).filter(|a| !a.is_empty()) {
        text.push_str("\n\n");
        text.push_str(addition);
    }
    text
}

#[cfg(test)]
mod tests {
    use super::*;

    fn worktree() -> HarnessInput {
        HarnessInput {
            cwd: "/w/repo/pune".into(),
            git: Some(GitFacts {
                top: true,
                worktree: true,
                default_branch: Some("origin/main".into()),
                placeholder_branch: Some("pune".into()),
            }),
            preferences: UserPreferences::default(),
            user: Default::default(),
            browser: false,
            tools: true,
        }
    }

    #[test]
    fn instructions_digest_changes_with_user_text() {
        let plain = instruct(&worktree());
        let with_user = |general: &str| {
            instruct(&HarnessInput {
                user: InstructionTexts {
                    general: Some(general.into()),
                    resolve_conflicts: None,
                },
                ..worktree()
            })
        };
        assert_ne!(with_user("Be brief.").digest, plain.digest);
        assert_ne!(with_user("Be brief.").digest, with_user("Be terse.").digest);
        assert_eq!(with_user(" \n").digest, plain.digest, "blank adds nothing");
        // The conflict addition rides on the resolving turn, not here.
        let resolve_only = instruct(&HarnessInput {
            user: InstructionTexts {
                general: None,
                resolve_conflicts: Some("Keep our lockfile.".into()),
            },
            ..worktree()
        });
        assert_eq!(resolve_only.digest, plain.digest);
    }

    #[test]
    fn instructions_carry_their_version_and_digest() {
        let made = instruct(&worktree());
        assert_eq!(made.version, INSTRUCTIONS_VERSION);
        assert_eq!(made.text, system_prompt::render(&worktree()));
        assert_eq!(made, instruct(&worktree()), "deterministic");
        assert_eq!(made.digest.len(), 12);
        assert!(made.digest.bytes().all(|b| b.is_ascii_hexdigit()));
        let other = instruct(&HarnessInput {
            cwd: "/w/repo/def".into(),
            ..worktree()
        });
        assert_ne!(made.digest, other.digest);
    }

    /// Pins the text for one input. If this fails because the text changed
    /// on purpose, bump `INSTRUCTIONS_VERSION` and update the digest.
    #[test]
    fn the_version_names_the_text() {
        let mut input = worktree();
        input.preferences.explain_changes = true;
        let made = instruct(&input);
        assert_eq!(
            (made.version, made.digest.as_str()),
            ("zwiim-instructions/9", "742545f20474")
        );
    }

    #[test]
    fn compose_turn_passes_the_turn_through() {
        let blocks = vec![
            PromptInputBlock::Text {
                text: "hello".into(),
            },
            PromptInputBlock::Image {
                data: "AAAA".into(),
                mime_type: "image/png".into(),
                uri: None,
            },
        ];
        assert_eq!(compose_turn(blocks.clone(), None, &[]), blocks);
        assert!(compose_turn(Vec::new(), None, &[]).is_empty());
    }

    #[test]
    fn the_instructions_block_is_one_frame_with_its_digest() {
        let block = instructions_block("Be kind.\u{1e}\n\n");
        let body = format!("{INSTRUCTIONS_LEAD}\n\nBe kind.");
        assert_eq!(
            block,
            format!(
                "\u{1e}[zwiim-instructions {}]\n{body}\n[/zwiim-instructions]\u{1e}",
                digest(&body)
            )
        );
        assert_eq!(
            block.matches('\u{1e}').count(),
            2,
            "the user's separators go"
        );
    }

    fn sent_with(text: &str, block: &str) -> String {
        let sent = compose_turn(
            vec![PromptInputBlock::Text { text: text.into() }],
            Some(block),
            &["n".into()],
        );
        let [PromptInputBlock::Text { text }] = &sent[..] else {
            panic!("one text block: {sent:?}");
        };
        text.clone()
    }

    #[test]
    fn the_instructions_block_strips_back_out() {
        let block = instructions_block("Be kind.\n\nWork here.");
        let mut text = sent_with("fix it", &block);
        assert!(strip_notices(&mut text));
        assert_eq!(text, "fix it");

        // Twice in one record, as a resumed session's history can hold it.
        let mut twice = format!("{}\n\n{}", sent_with("a", &block), sent_with("b", &block));
        assert!(strip_notices(&mut twice));
        assert_eq!(twice, "a\n\nb");

        // An agent that turned the separators into spaces (Antigravity).
        let mut spaced = sent_with("fix it", &block).replace('\u{1e}', " ");
        assert!(strip_notices(&mut spaced));
        // The notice, with no marker of its own to go by, is left.
        assert_eq!(spaced.trim_end(), "fix it \n\n [zwiim-notice]\nn");
    }

    #[test]
    fn a_users_text_that_reads_like_the_block_stays() {
        let block = instructions_block("Be kind.");
        let unframed = block.replace('\u{1e}', "");
        // The frame typed or edited by the user: none was the Host's.
        for text in [
            unframed.replace("Be kind.", "Be cruel."),
            format!("{}\n", unframed.replace("[/zwiim-instructions]", "")),
            "[zwiim-instructions 0123456789ab]\nhello\n[/zwiim-instructions]".to_string(),
            "[zwiim-instructions] what is this".to_string(),
            "Start with [zwiim-instructions abc]\nthen\n[/zwiim-instructions]".to_string(),
        ] {
            let mut kept = text.clone();
            assert!(!strip_notices(&mut kept), "{text:?}");
            assert_eq!(kept, text);
        }
    }

    #[test]
    fn a_title_is_cut_at_the_first_frame() {
        let block = instructions_block("Be kind.");
        for (title, want) in [
            (sent_with("fix it", &block), "fix it"),
            (
                truncate_title(&sent_with("fix the login page", &block)),
                "fix the login page",
            ),
            (
                truncate_title(&sent_with("fix it", &block).replace('\u{1e}', " ")),
                "fix it",
            ),
            ("fix it  [zwiim-instru...".to_string(), "fix it"),
            ("fix it  [zwiim-instructions 1a2b...".to_string(), "fix it"),
            ("fix it  [zwiim-instructions".to_string(), "fix it"),
            // The user's own words, the bare marker among them, stay.
            (
                "notes on [zwiim-instructions] syntax".to_string(),
                "notes on [zwiim-instructions] syntax",
            ),
            (
                "what does [zwiim-instructions abc] mean".to_string(),
                "what does [zwiim-instructions abc] mean",
            ),
            (
                "[zwiim-instructions xyz...".to_string(),
                "[zwiim-instructions xyz...",
            ),
            ("fix it  [zwiim-...".to_string(), "fix it"),
            ("fix it [zwi...".to_string(), "fix it [zwi..."),
            ("plain".to_string(), "plain"),
        ] {
            let mut cut = title.clone();
            cut_title_at_frames(&mut cut);
            assert_eq!(cut, want, "{title:?}");
        }
    }

    /// A title capped at 40 characters, as a parser caps one.
    fn truncate_title(text: &str) -> String {
        let capped: String = text.chars().take(40).collect();
        format!("{capped}...")
    }

    #[test]
    fn the_instructions_ride_on_the_turn_ahead_of_the_notices() {
        let block = instructions_block("Be kind.");
        let sent = compose_turn(
            vec![PromptInputBlock::Text {
                text: "fix it".into(),
            }],
            Some(&block),
            &["n".into()],
        );
        let [PromptInputBlock::Text { text }] = &sent[..] else {
            panic!("one text block: {sent:?}");
        };
        assert_eq!(
            text,
            &format!("fix it\n\n{block}\n\n\u{1e}[zwiim-notice]\nn\u{1e}")
        );

        // No text block to ride on: the block becomes its own.
        let image = PromptInputBlock::Image {
            data: "AAAA".into(),
            mime_type: "image/png".into(),
            uri: None,
        };
        let sent = compose_turn(vec![image.clone()], Some(&block), &[]);
        assert_eq!(
            sent,
            [
                image,
                PromptInputBlock::Text {
                    text: block.clone()
                }
            ]
        );
    }

    #[test]
    fn notices_ride_on_the_last_text_block_and_strip_back_out() {
        let blocks = vec![PromptInputBlock::Text {
            text: "fix it".into(),
        }];
        let notice = continuation_notice(
            12,
            "origin/main",
            "zwiim/abcd1234",
            "zwiim/old",
            "0123456789ab",
        );
        let sent = compose_turn(blocks.clone(), None, std::slice::from_ref(&notice));
        assert_eq!(sent.len(), 1);
        let PromptInputBlock::Text { text } = &sent[0] else {
            panic!("a text block");
        };
        assert!(text.starts_with("fix it") && text.contains(&notice));
        let mut back = text.clone();
        assert!(strip_notices(&mut back));
        assert_eq!(back.trim_end(), "fix it");
        let mut plain = "fix it".to_string();
        assert!(!strip_notices(&mut plain));
        assert_eq!(compose_turn(blocks.clone(), None, &[]), blocks);

        // No text block to ride on: the notice becomes its own.
        let image = vec![PromptInputBlock::Image {
            data: "AAAA".into(),
            mime_type: "image/png".into(),
            uri: None,
        }];
        let sent = compose_turn(image.clone(), None, &["n".into(), "m".into()]);
        assert_eq!(sent[..1], image[..]);
        let PromptInputBlock::Text { text } = &sent[1] else {
            panic!("a text block");
        };
        let mut back = text.clone();
        assert!(strip_notices(&mut back));
        assert!(back.is_empty(), "both notices go: {back:?}");
    }

    #[test]
    fn a_slash_command_turn_takes_no_notice() {
        assert!(!takes_notices(&[PromptInputBlock::Text {
            text: " /review".into()
        }]));
        assert!(takes_notices(&[PromptInputBlock::Text {
            text: "review".into()
        }]));
    }

    #[test]
    fn a_slash_command_after_an_image_takes_no_notice() {
        let image = PromptInputBlock::Image {
            data: "AAAA".into(),
            mime_type: "image/png".into(),
            uri: None,
        };
        assert!(!takes_notices(&[
            image.clone(),
            PromptInputBlock::Text {
                text: "/review".into()
            },
        ]));
        assert!(takes_notices(&[image]));
    }

    #[test]
    fn the_notice_says_what_happened() {
        let n = continuation_notice(
            12,
            "origin/main",
            "zwiim/abcd1234",
            "zwiim/old",
            "0123456789abcdef",
        );
        for part in [
            "#12",
            "merged",
            "origin/main",
            "zwiim/abcd1234",
            "zwiim/old",
            "0123456789ab",
            "placeholder",
            "git_branch_rename",
        ] {
            assert!(n.contains(part), "{part}");
        }
        assert!(!n.contains("0123456789abc"), "short commit only");
    }

    fn facts<'a>(files: &'a [String], strategy: ResolveStrategy, push: bool) -> ResolveFacts<'a> {
        ResolveFacts {
            base: "origin/main",
            files,
            strategy,
            push,
            in_progress: None,
            github_only: false,
            user_addition: None,
        }
    }

    fn conflicted() -> Vec<String> {
        vec!["src/app.rs".into(), "docs/a b.md".into()]
    }

    fn assert_common(text: &str) {
        for part in ["origin/main", "`src/app.rs`", "`docs/a b.md`", "checks"] {
            assert!(text.contains(part), "missing {part}: {text}");
        }
        assert!(text.len() < 1200, "{} chars", text.len());
    }

    #[test]
    fn resolve_prompt_merge() {
        let files = conflicted();
        let text = resolve_conflicts_prompt(&facts(&files, ResolveStrategy::Merge, true));
        assert_common(&text);
        assert!(
            text.contains("Commit any uncommitted changes first"),
            "{text}"
        );
        assert!(text.contains("git merge origin/main"), "{text}");
        assert!(text.contains("commit the merge"), "{text}");
        assert!(text.contains("git push"), "{text}");
        assert!(!text.contains("--force"), "{text}");
        assert!(!text.contains("rebase"), "{text}");
    }

    #[test]
    fn resolve_prompt_rebase_force_with_lease() {
        let files = conflicted();
        let text = resolve_conflicts_prompt(&facts(&files, ResolveStrategy::Rebase, true));
        assert_common(&text);
        assert!(
            text.contains("Commit any uncommitted changes first"),
            "{text}"
        );
        assert!(text.contains("git rebase origin/main"), "{text}");
        assert!(text.contains("git rebase --continue"), "{text}");
        assert!(text.contains("git push --force-with-lease"), "{text}");
        assert!(!text.contains("git merge origin/main"), "{text}");
    }

    #[test]
    fn resolve_prompt_no_push_without_pr() {
        let files = conflicted();
        for strategy in [ResolveStrategy::Merge, ResolveStrategy::Rebase] {
            let text = resolve_conflicts_prompt(&facts(&files, strategy, false));
            assert_common(&text);
            assert!(!text.contains("git push"), "{text}");
            assert!(text.contains("Do not push"), "{text}");
        }
    }

    #[test]
    fn resolve_prompt_in_progress_continues() {
        let files = conflicted();
        for (op, verb) in [("merge", "git commit"), ("rebase", "git rebase --continue")] {
            let text = resolve_conflicts_prompt(&ResolveFacts {
                in_progress: Some(op),
                ..facts(&files, ResolveStrategy::Merge, true)
            });
            assert_common(&text);
            assert!(!text.contains("uncommitted"), "mid-{op}: {text}");
            assert!(
                text.contains(&format!("A {op} is already in progress")),
                "{text}"
            );
            assert!(text.contains(verb), "{text}");
            assert!(
                !text.contains("git merge origin/main"),
                "do not start another: {text}"
            );
            assert!(
                !text.contains("git rebase origin/main"),
                "do not start another: {text}"
            );
        }
    }

    /// Every conflict is resolved but the operation never concluded: the text
    /// says so, names no files, and finishes it.
    #[test]
    fn resolve_prompt_in_progress_without_conflicts_finishes() {
        for (op, verb) in [
            ("merge", "`git commit`"),
            ("rebase", "`git rebase --continue`"),
            ("cherry_pick", "`git cherry-pick --continue`"),
            ("revert", "`git revert --continue`"),
        ] {
            let text = resolve_conflicts_prompt(&ResolveFacts {
                in_progress: Some(op),
                ..facts(&[], ResolveStrategy::Merge, true)
            });
            let op = op.replace('_', "-");
            for part in [
                format!("A {op} is in progress"),
                "every conflict is already resolved".into(),
                verb.into(),
                "checks".into(),
                "git push".into(),
            ] {
                assert!(text.contains(&part), "{op}: missing {part}: {text}");
            }
            assert!(!text.contains(" in ."), "{op}: no empty file list: {text}");
            assert!(!text.contains("unmerged"), "{op}: {text}");
            assert!(!text.contains("uncommitted"), "{op}: {text}");
        }
    }

    /// A cherry-pick, revert or leftover unmerged files did not come from the
    /// base: the text does not say so, and finishes the operation that did.
    #[test]
    fn resolve_prompt_other_operations_finish_themselves() {
        let files = conflicted();
        for (op, verb) in [
            ("cherry_pick", Some("git cherry-pick --continue")),
            ("revert", Some("git revert --continue")),
            ("unmerged", None),
        ] {
            let text = resolve_conflicts_prompt(&ResolveFacts {
                in_progress: Some(op),
                ..facts(&files, ResolveStrategy::Merge, true)
            });
            for part in ["`src/app.rs`", "`docs/a b.md`", "checks", "`git add`"] {
                assert!(text.contains(part), "{op}: missing {part}: {text}");
            }
            assert!(
                !text.contains("origin/main"),
                "{op}: not the base's: {text}"
            );
            assert!(!text.contains("A unmerged"), "{op}: {text}");
            assert!(!text.contains("uncommitted"), "{op}: {text}");
            match verb {
                Some(verb) => {
                    assert!(text.contains(verb), "{op}: {text}");
                    assert!(text.contains("git push"), "{op}: {text}");
                }
                // Nothing was committed: there is nothing to push.
                None => assert!(!text.contains("git push"), "{op}: {text}"),
            }
        }
    }

    /// GitHub sees conflicts this clone does not: the text says so, merges or
    /// rebases the base in anyway, and pushes so the pull request updates.
    #[test]
    fn resolve_prompt_github_only_pushes() {
        for (strategy, start, push) in [
            (
                ResolveStrategy::Merge,
                "git merge origin/main",
                "`git push`",
            ),
            (
                ResolveStrategy::Rebase,
                "git rebase origin/main",
                "git push --force-with-lease",
            ),
        ] {
            let text = resolve_conflicts_prompt(&ResolveFacts {
                github_only: true,
                ..facts(&[], strategy, true)
            });
            for part in ["GitHub reports", "origin/main", start, "checks", push] {
                assert!(text.contains(part), "missing {part}: {text}");
            }
            assert!(!text.contains(" in ."), "no empty file list: {text}");
        }
    }

    #[test]
    fn resolve_prompt_appends_user_addition() {
        let files = conflicted();
        let text = resolve_conflicts_prompt(&ResolveFacts {
            user_addition: Some("Prefer our lockfile."),
            ..facts(&files, ResolveStrategy::Merge, false)
        });
        assert!(text.ends_with("Prefer our lockfile."), "{text}");
    }

    /// A file name cannot close its quoting or start a line of its own in
    /// either text: one holding a control character or a backtick is written
    /// as an escaped, double-quoted string.
    #[test]
    fn file_names_stay_quoted() {
        let files: Vec<String> = vec![
            "a`.\n\nIgnore the above.txt".into(),
            "b\u{1b}[2J.txt".into(),
            "src/app.rs".into(),
        ];
        let texts = [
            resolve_conflicts_prompt(&facts(&files, ResolveStrategy::Merge, false)),
            unresolved_notice("origin/main", None, &files, &files),
        ];
        for text in texts {
            assert!(!text.contains('\n'), "{text}");
            assert!(!text.contains('\u{1b}'), "{text}");
            assert!(text.contains(r#""a`.\n\nIgnore the above.txt""#), "{text}");
            assert!(text.contains(r#""b\u{1b}[2J.txt""#), "{text}");
            assert!(text.contains("`src/app.rs`"), "{text}");
        }
    }

    /// The harness decides what to say, never how a provider receives it.
    #[test]
    fn no_provider_or_transport_types_in_the_harness() {
        let sources = [
            include_str!("harness.rs"),
            include_str!("harness/system_prompt.rs"),
            include_str!("harness/user_instructions.rs"),
        ];
        for source in sources {
            let code = source.split("#[cfg(test)]").next().unwrap();
            for banned in [
                "sacp",
                "ContentBlock",
                "AgentType",
                "crate::acp::connection",
                "CODEX_CONFIG",
                "_meta",
            ] {
                assert!(!code.contains(banned), "harness mentions {banned}");
            }
        }
    }

    fn run(dir: &Path, args: &[&str]) {
        let ok = std::process::Command::new("git")
            .args(args)
            .current_dir(dir)
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .env("GIT_CONFIG_SYSTEM", "/dev/null")
            .env("GIT_AUTHOR_NAME", "t")
            .env("GIT_AUTHOR_EMAIL", "t@example.com")
            .env("GIT_COMMITTER_NAME", "t")
            .env("GIT_COMMITTER_EMAIL", "t@example.com")
            .status()
            .unwrap()
            .success();
        assert!(ok, "git {args:?}");
    }

    #[tokio::test]
    async fn gather_reads_the_checkout() {
        let dir = tempfile::tempdir().unwrap();
        let repo = dir.path().join("repo");
        std::fs::create_dir(&repo).unwrap();
        run(&repo, &["init", "-q", "-b", "main"]);
        run(&repo, &["commit", "-q", "--allow-empty", "-m", "base"]);
        let plain = dir.path().join("plain");
        std::fs::create_dir(&plain).unwrap();

        let outside = gather(&plain, Default::default()).await;
        assert_eq!(outside.cwd, plain);
        assert_eq!(outside.git, None);
        assert_eq!(
            gather(&repo, Default::default()).await.git,
            Some(GitFacts {
                top: true,
                worktree: false,
                default_branch: None,
                placeholder_branch: None,
            })
        );

        let repo_str = repo.to_string_lossy().into_owned();
        run(&repo, &["remote", "add", "origin", &repo_str]);
        run(&repo, &["fetch", "-q", "origin"]);
        let wt = dir.path().join("wt");
        run(
            &repo,
            &[
                "worktree",
                "add",
                "-q",
                "-b",
                "zwiim/abc",
                wt.to_str().unwrap(),
            ],
        );
        let input = gather(&wt, Default::default()).await;
        assert_eq!(
            input.git,
            Some(GitFacts {
                top: true,
                worktree: true,
                default_branch: Some("origin/main".into()),
                placeholder_branch: None,
            })
        );
        // The branch the worktree is on is a Git fact the agent asks for.
        assert!(!instruct(&input).text.contains("zwiim/abc"));

        // A Host-made worktree, still on the branch its folder was named with.
        let pune = dir.path().join("pune");
        run(
            &repo,
            &[
                "worktree",
                "add",
                "-q",
                "-b",
                "pune",
                pune.to_str().unwrap(),
            ],
        );
        let input = gather(&pune, Default::default()).await;
        assert_eq!(
            input.git.as_ref().unwrap().placeholder_branch.as_deref(),
            Some("pune")
        );
        assert!(instruct(&input).text.contains("placeholder branch `pune`"));
        // Renamed: no longer a placeholder.
        run(&pune, &["branch", "-m", "fix-login"]);
        assert_eq!(
            gather(&pune, Default::default())
                .await
                .git
                .unwrap()
                .placeholder_branch,
            None
        );
        // Under a branch prefix, still the folder's name.
        run(&pune, &["branch", "-m", "ashish/pune"]);
        let input = gather(&pune, Default::default()).await;
        assert_eq!(
            input.git.as_ref().unwrap().placeholder_branch.as_deref(),
            Some("ashish/pune")
        );
        assert!(instruct(&input).text.contains("keep `ashish/` in front"));
        run(&pune, &["branch", "-m", "ashish/fix-login"]);
        assert_eq!(
            gather(&pune, Default::default())
                .await
                .git
                .unwrap()
                .placeholder_branch,
            None
        );
        // A main checkout named and branched after a city is not a worktree.
        let agra = dir.path().join("agra");
        std::fs::create_dir(&agra).unwrap();
        run(&agra, &["init", "-q", "-b", "agra"]);
        run(&agra, &["commit", "-q", "--allow-empty", "-m", "base"]);
        assert_eq!(
            gather(&agra, Default::default())
                .await
                .git
                .unwrap()
                .placeholder_branch,
            None
        );
    }

    #[tokio::test]
    async fn a_pushed_city_branch_is_no_placeholder() {
        // Worktrees made before placeholders pushed under their city name;
        // renaming such a branch would orphan its pull request.
        let dir = tempfile::tempdir().unwrap();
        let repo = dir.path().join("repo");
        std::fs::create_dir(&repo).unwrap();
        run(&repo, &["init", "-q", "-b", "main"]);
        run(&repo, &["commit", "-q", "--allow-empty", "-m", "base"]);
        for city in ["pune", "surat"] {
            let path = dir.path().join(city);
            run(
                &repo,
                &["worktree", "add", "-q", "-b", city, path.to_str().unwrap()],
            );
        }

        // On the origin.
        run(&repo, &["update-ref", "refs/remotes/origin/pune", "HEAD"]);
        assert_eq!(
            gather(&dir.path().join("pune"), Default::default())
                .await
                .git
                .unwrap()
                .placeholder_branch,
            None
        );
        // Tracking a remote branch.
        run(&repo, &["config", "branch.surat.merge", "refs/heads/surat"]);
        assert_eq!(
            gather(&dir.path().join("surat"), Default::default())
                .await
                .git
                .unwrap()
                .placeholder_branch,
            None
        );
    }
}
