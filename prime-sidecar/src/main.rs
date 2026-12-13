//! Agoragentic's typed, bounded Prime goal sidecar.
//!
//! The limit/accounting rules below are adapted from the MIT-licensed Prime Agent
//! repository (PrimeIntellect-ai/prime-agent), pinned in audit/SOURCE.json. The
//! desktop supplies model/tool and child results; this process never executes a
//! host shell, evaluates code, or invents a model response.

use serde::{Deserialize, Serialize};
use std::io::{self, BufRead, Write};
use std::time::{SystemTime, UNIX_EPOCH};

#[cfg(windows)]
mod game_load;

const MAX_GOAL_CHARS: usize = 4000;
const DEFAULT_MAX_STEPS: u64 = 12;
const DEFAULT_MAX_TOKENS: u64 = 80_000;
const DEFAULT_TIMEOUT_MS: u64 = 30 * 60 * 1000;
const MAX_CHILD_RESULTS: usize = 64;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Status { Idle, Active, Paused, Complete, BudgetLimited, Error }

#[derive(Clone, Debug, Serialize, Deserialize)]
struct ChildResult { id: String, status: String, exit_code: Option<i32>, summary: String }

#[derive(Clone, Debug, Serialize, Deserialize)]
struct Run {
    run_id: String,
    goal: String,
    status: Status,
    steps: u64,
    tokens: u64,
    max_steps: u64,
    max_tokens: u64,
    timeout_ms: u64,
    started_at: u64,
    updated_at: u64,
    checkpoint: Option<String>,
    children: Vec<ChildResult>,
    exit_code: Option<i32>,
    reason: Option<String>,
}

#[derive(Deserialize)]
#[serde(tag = "command", rename_all = "snake_case")]
enum Command {
    Start { goal: String, run_id: Option<String>, max_steps: Option<u64>, max_tokens: Option<u64>, timeout_ms: Option<u64> },
    Status { run_id: String },
    Checkpoint { run_id: String, summary: String },
    ChildResult { run_id: String, id: String, status: String, exit_code: Option<i32>, summary: String },
    Turn { run_id: String, token_delta: u64, terminal: bool },
    Stop { run_id: String },
}

#[derive(Serialize)]
struct Reply<'a> { ok: bool, event: &'a str, run: Option<&'a Run>, error: Option<String> }

fn now() -> u64 { SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0) }
fn error(event: &str, message: impl Into<String>) -> String {
    serde_json::to_string(&Reply { ok: false, event, run: None, error: Some(message.into()) }).unwrap()
}
fn reply(event: &str, run: &Run) -> String {
    serde_json::to_string(&Reply { ok: true, event, run: Some(run), error: None }).unwrap()
}
fn find<'a>(runs: &'a mut Option<Run>, id: &str) -> Result<&'a mut Run, String> {
    match runs.as_mut().filter(|r| r.run_id == id) { Some(run) => Ok(run), None => Err("unknown run_id".into()) }
}
fn normalize(value: Option<u64>, default: u64) -> u64 { value.filter(|v| *v > 0).unwrap_or(default) }

fn apply(cmd: Command, current: &mut Option<Run>) -> String {
    match cmd {
        Command::Start { goal, run_id, max_steps, max_tokens, timeout_ms } => {
            let goal = goal.trim().to_string();
            if goal.is_empty() { return error("start", "goal must not be empty"); }
            if goal.chars().count() > MAX_GOAL_CHARS { return error("start", "goal exceeds 4000 characters"); }
            let t = now();
            let run = Run { run_id: run_id.filter(|id| !id.is_empty()).unwrap_or_else(|| format!("prime-{}", t)), goal, status: Status::Active, steps: 0, tokens: 0,
                max_steps: normalize(max_steps, DEFAULT_MAX_STEPS).min(DEFAULT_MAX_STEPS),
                max_tokens: normalize(max_tokens, DEFAULT_MAX_TOKENS).min(DEFAULT_MAX_TOKENS),
                timeout_ms: normalize(timeout_ms, DEFAULT_TIMEOUT_MS).min(DEFAULT_TIMEOUT_MS), started_at: t, updated_at: t,
                checkpoint: None, children: Vec::new(), exit_code: None, reason: None };
            *current = Some(run); reply("started", current.as_ref().unwrap())
        }
        Command::Status { run_id } => match find(current, &run_id) { Ok(run) => reply("status", run), Err(e) => error("status", e) },
        Command::Checkpoint { run_id, summary } => match find(current, &run_id) {
            Ok(run) => { if summary.trim().is_empty() { return error("checkpoint", "summary must not be empty"); }
                run.checkpoint = Some(summary.chars().take(4000).collect()); run.updated_at = now(); reply("checkpointed", run) },
            Err(e) => error("checkpoint", e)
        },
        Command::ChildResult { run_id, id, status, exit_code, summary } => match find(current, &run_id) {
            Ok(run) => { if id.trim().is_empty() || status.trim().is_empty() { return error("child_result", "id and status required"); }
                if run.children.len() >= MAX_CHILD_RESULTS { return error("child_result", "child result limit reached"); }
                run.children.push(ChildResult { id: id.chars().take(128).collect(), status: status.chars().take(64).collect(), exit_code, summary: summary.chars().take(4000).collect() });
                run.updated_at = now(); reply("child_recorded", run) },
            Err(e) => error("child_result", e)
        },
        Command::Turn { run_id, token_delta, terminal } => match find(current, &run_id) {
            Ok(run) => {
                if !matches!(run.status, Status::Active) { return error("turn", "run is not active"); }
                run.steps = run.steps.saturating_add(1);
                run.tokens = run.tokens.saturating_add(token_delta);
                run.updated_at = now();
                if run.steps >= run.max_steps { run.status = Status::BudgetLimited; run.exit_code = Some(2); run.reason = Some("max_steps".into()); }
                else if run.tokens >= run.max_tokens { run.status = Status::BudgetLimited; run.exit_code = Some(2); run.reason = Some("max_tokens".into()); }
                else if terminal { run.status = Status::Complete; run.exit_code = Some(0); run.reason = Some("terminal_evidence".into()); }
                else if run.updated_at.saturating_sub(run.started_at) >= run.timeout_ms { run.status = Status::BudgetLimited; run.exit_code = Some(2); run.reason = Some("timeout_ms".into()); }
                reply("turn_recorded", run)
            },
            Err(e) => error("turn", e)
        },
        Command::Stop { run_id } => match find(current, &run_id) {
            Ok(run) => { if matches!(run.status, Status::Active) { run.status = Status::Paused; run.reason = Some("host_stop".into()); run.exit_code = Some(130); run.updated_at = now(); } reply("stopped", run) },
            Err(e) => error("stop", e)
        },
    }
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    #[cfg(windows)]
    if args.get(1).map(String::as_str) == Some("--game-load") {
        let parent = args.get(2).and_then(|v| v.parse::<u32>().ok()).unwrap_or(0);
        game_load::run(parent);
        return;
    }
    let stdin = io::stdin(); let mut current: Option<Run> = None;
    for line in stdin.lock().lines() {
        let line = match line { Ok(line) => line, Err(e) => { eprintln!("read error: {e}"); break; } };
        if line.len() > 16_384 { println!("{}", error("invalid", "request exceeds 16KiB")); continue; }
        let out = match serde_json::from_str::<Command>(&line) { Ok(command) => apply(command, &mut current), Err(e) => error("invalid", format!("invalid command: {e}")) };
        println!("{out}"); let _ = io::stdout().flush();
    }
}
