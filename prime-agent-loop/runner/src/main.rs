use anyhow::{bail, Context, Result};
use pa_agent::abort::{race_with_abort, AbortController, AbortSignal};
use pa_agent::agent_loop::{run_agent_loop, AgentEventSink, AgentLoopConfig};
use pa_agent::stream::{
    event_stream, AssistantMessageEvent, LlmContext, ModelStream, StreamFn, StreamRequestOptions,
};
use pa_agent::types::*;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::sync::Arc;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::sync::{oneshot, Mutex};

// JS validates image count/MIME/base64/8 MiB total before spawning us. Keep
// the native framing bound high enough for that bounded image envelope while
// preserving the smaller text-only budget at the JS boundary.
const MAX_BODY: usize = 8 * 1024 * 1024;
const MAX_TURNS: u64 = 8;

#[derive(Debug, Deserialize)]
struct Request {
    endpoint: String,
    #[serde(default)]
    request_timeout_seconds: Option<u64>,
    model: String,
    #[serde(default)]
    system_prompt: String,
    #[serde(default)]
    messages: Vec<AgentMessage>,
    #[serde(default)]
    tools: Vec<WireTool>,
    #[serde(default)]
    api_key: Option<String>,
}
#[derive(Debug, Clone, Deserialize, Serialize)]
struct WireTool {
    name: String,
    description: String,
    parameters: Value,
}
#[derive(Debug, Deserialize)]
struct ToolResult {
    kind: String,
    call_id: String,
    result: Value,
    #[serde(default)]
    is_error: bool,
}
#[derive(Debug, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum Output {
    ToolCall {
        call_id: String,
        name: String,
        arguments: Value,
    },
    Assistant {
        text: String,
        message: AssistantMessage,
    },
    Error {
        message: String,
    },
}

struct HostTool {
    wire: WireTool,
    out: Arc<Mutex<tokio::io::BufWriter<tokio::io::Stdout>>>,
    waits: Arc<Mutex<std::collections::HashMap<String, oneshot::Sender<ToolResult>>>>,
}
impl AgentTool for HostTool {
    fn name(&self) -> &str {
        &self.wire.name
    }
    fn description(&self) -> &str {
        &self.wire.description
    }
    fn parameters(&self) -> &Value {
        &self.wire.parameters
    }
    fn execute(
        self: Arc<Self>,
        call_id: String,
        params: Value,
        signal: AbortSignal,
        _update: AgentToolUpdateCallback,
    ) -> pa_agent::BoxFut<'static, Result<AgentToolResult>> {
        Box::pin(async move {
            let (tx, rx) = oneshot::channel();
            self.waits.lock().await.insert(call_id.clone(), tx);
            {
                let mut out = self.out.lock().await;
                let bytes = serde_json::to_vec(&Output::ToolCall {
                    call_id: call_id.clone(),
                    name: self.wire.name.clone(),
                    arguments: params,
                })?;
                out.write_all(&bytes).await?;
                out.write_all(b"\n").await?;
                out.flush().await?;
            }
            let result = race_with_abort(rx, &signal)
                .await
                .context("host tool result")??;
            if result.is_error {
                Ok(AgentToolResult::error(result.result.to_string()))
            } else {
                Ok(AgentToolResult::text(result.result.to_string()))
            }
        })
    }
}

struct OneShotStream {
    inner: pa_agent::stream::AssistantMessageEventStream,
}
impl ModelStream for OneShotStream {
    fn next_event(&mut self) -> pa_agent::BoxFut<'_, Option<AssistantMessageEvent>> {
        Box::pin(self.inner.next_event())
    }
    fn result(&mut self) -> pa_agent::BoxFut<'_, Result<AssistantMessage>> {
        Box::pin(self.inner.result())
    }
    fn close(&mut self) {
        self.inner.close();
    }
}

fn local_base(value: &str) -> Result<String> {
    let mut u = url::Url::parse(value).context("endpoint")?;
    if u.scheme() != "http"
        || !matches!(u.host_str(), Some("127.0.0.1" | "localhost"))
        || u.username() != ""
        || u.password().is_some()
        || u.query().is_some()
        || u.fragment().is_some()
        || !matches!(u.path().trim_end_matches('/'), "/v1" | "/inference/v1")
    {
        bail!("only http://127.0.0.1[:port]/v1 or /inference/v1 is allowed");
    }
    let path = u.path().trim_end_matches('/').to_string();
    u.set_path(&path);
    Ok(u.to_string())
}

fn to_openai(m: &Message) -> Value {
    match m {
        Message::User(u) => {
            json!({"role":"user","content":match &u.content {
                UserContent::Text(t)=>Value::String(t.clone()),
                UserContent::Parts(p)=>Value::Array(p.iter().map(|x| match x {
                    UserPart::Text(t)=>json!({"type":"text","text":t.text}),
                    UserPart::Image(image)=>json!({"type":"image_url","image_url":{"url":format!("data:{};base64,{}",image.mime_type,image.data)}}),
                }).collect())
            }})
        }
        Message::Assistant(a) => {
            json!({"role":"assistant","content":a.content.iter().filter_map(|x| if let AssistantContent::Text(t)=x {Some(t.text.clone())} else {None}).collect::<Vec<_>>().join(""),"tool_calls":a.tool_calls().iter().map(|t|json!({"id":t.id,"type":"function","function":{"name":t.name,"arguments":t.arguments.to_string()}})).collect::<Vec<_>>() })
        }
        Message::ToolResult(t) => {
            json!({"role":"tool","tool_call_id":t.tool_call_id,"content":t.content.iter().map(|x|match x {ToolResultContent::Text(t)=>t.text.clone(), _=>String::new()}).collect::<Vec<_>>().join("\n")})
        }
    }
}

async fn stream_request(
    model: Model,
    context: LlmContext,
    options: StreamRequestOptions,
    client: reqwest::Client,
) -> Result<Box<dyn ModelStream>> {
    let endpoint = local_base(&model.base_url)?;
    let mut messages = Vec::new();
    if let Some(system) = context.system_prompt.filter(|s| !s.is_empty()) {
        messages.push(json!({"role":"system","content":system}));
    }
    messages.extend(context.messages.iter().map(to_openai));
    let mut payload = json!({"model":model.id,"messages":messages,"stream":false,"max_tokens":options.max_tokens.unwrap_or(512).min(512),"temperature":options.temperature.unwrap_or(0.2),"chat_template_kwargs":{"enable_thinking":false}});
    if !context.tools.is_empty() {
        payload["tools"] = json!(context.tools.iter().map(|t|json!({"type":"function","function":{"name":t.name,"description":t.description,"parameters":t.parameters}})).collect::<Vec<_>>());
    }
    let mut req = client.post(endpoint + "/chat/completions").json(&payload);
    if let Some(key) = options.api_key {
        if !key.is_empty() {
            req = req.bearer_auth(key);
        }
    }
    let value: Value = req.send().await?.error_for_status()?.json().await?;
    let msg = value
        .get("choices")
        .and_then(|x| x.get(0))
        .and_then(|x| x.get("message"))
        .context("model response missing message")?;
    let mut content = Vec::new();
    if let Some(text) = msg.get("content").and_then(Value::as_str) {
        if !text.is_empty() {
            content.push(AssistantContent::Text(TextContent {
                text: text.to_string(),
                text_signature: None,
            }));
        }
    }
    for call in msg
        .get("tool_calls")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        let f = call.get("function").context("tool call missing function")?;
        content.push(AssistantContent::ToolCall(ToolCall {
            id: call
                .get("id")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_string(),
            name: f
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_string(),
            arguments: serde_json::from_str(
                f.get("arguments").and_then(Value::as_str).unwrap_or("{}"),
            )?,
            thought_signature: None,
        }));
    }
    let stop = if content
        .iter()
        .any(|x| matches!(x, AssistantContent::ToolCall(_)))
    {
        StopReason::ToolUse
    } else {
        StopReason::Stop
    };
    let message = AssistantMessage {
        content,
        api: model.api,
        provider: model.provider,
        model: model.id,
        response_model: None,
        response_id: value.get("id").and_then(Value::as_str).map(str::to_owned),
        diagnostics: None,
        usage: Usage::zero(),
        stop_reason: stop,
        error_message: None,
        stop_reason_raw: None,
        timestamp: pa_agent::now_ms(),
    };
    let (handle, consumer) = event_stream();
    handle.push(AssistantMessageEvent::Done {
        reason: stop,
        message: message.clone(),
    });
    handle.end(Some(message));
    Ok(Box::new(OneShotStream { inner: consumer }))
}

async fn run(
    req: Request,
    out: Arc<Mutex<tokio::io::BufWriter<tokio::io::Stdout>>>,
    waits: Arc<Mutex<std::collections::HashMap<String, oneshot::Sender<ToolResult>>>>,
) -> Result<()> {
    let base = local_base(&req.endpoint)?;
    if req.model.trim().is_empty() {
        bail!("model required");
    }
    let tools: Vec<Arc<dyn AgentTool>> = req
        .tools
        .into_iter()
        .map(|wire| {
            Arc::new(HostTool {
                wire,
                out: out.clone(),
                waits: waits.clone(),
            }) as Arc<dyn AgentTool>
        })
        .collect();
    let model = Model {
        id: req.model.clone(),
        name: req.model,
        api: "openai-completions".into(),
        provider: "agoragentic-local".into(),
        base_url: base,
        reasoning: false,
        cost: UsageCost::default(),
        context_window: 32768,
        max_tokens: 512,
        max_tokens_explicit: false,
    };
    let mut context = AgentContext {
        system_prompt: req.system_prompt,
        messages: req.messages.clone(),
        tools,
    };
    let prompt = context
        .messages
        .pop()
        .context("a user message is required")?;
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(std::time::Duration::from_secs(
            req.request_timeout_seconds.unwrap_or(120).clamp(1, 600),
        ))
        .build()?;
    let stream: StreamFn = Arc::new(move |m, c, o| {
        let client = client.clone();
        Box::pin(async move { stream_request(m, c, o, client).await })
    });
    let turns = Arc::new(std::sync::atomic::AtomicU64::new(0));
    let turn_guard = turns.clone();
    let stop_after = Arc::new(
        move |_ctx: ShouldStopAfterTurnContext| -> pa_agent::BoxFut<'static, Result<bool>> {
            let turn_guard = turn_guard.clone();
            Box::pin(async move {
                Ok(turn_guard.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1 >= MAX_TURNS)
            })
        },
    );
    let mut config = AgentLoopConfig {
        model,
        api_key: req.api_key,
        temperature: Some(0.2),
        max_tokens: Some(512),
        reasoning: ThinkingLevel::Off,
        convert_to_llm: AgentLoopConfig::default_convert_to_llm(),
        tool_execution: ToolExecutionMode::Sequential,
        ..AgentLoopConfig::new(Model::unknown(), AgentLoopConfig::default_convert_to_llm())
    };
    config.should_stop_after_turn = Some(stop_after);
    let controller = AbortController::new();
    let signal = controller.signal();
    let sink: AgentEventSink = Arc::new(|_| Box::pin(async { Ok(()) }));
    let produced = run_agent_loop(
        vec![prompt],
        context,
        &config,
        sink,
        Some(&signal),
        Some(&stream),
    )
    .await?;
    if let Some(AgentMessage::Standard(Message::Assistant(a))) = produced.last() {
        if a.stop_reason == StopReason::ToolUse {
            bail!("Prime Agent stopped at the tool limit without a final answer");
        }
        let text = a
            .content
            .iter()
            .filter_map(|x| {
                if let AssistantContent::Text(t) = x {
                    Some(t.text.as_str())
                } else {
                    None
                }
            })
            .collect::<String>();
        let mut writer = out.lock().await;
        let bytes = serde_json::to_vec(&Output::Assistant {
            text,
            message: a.clone(),
        })?;
        writer.write_all(&bytes).await?;
        writer.write_all(b"\n").await?;
        writer.flush().await?;
    }
    Ok(())
}

#[tokio::main]
async fn main() -> Result<()> {
    let out = Arc::new(Mutex::new(tokio::io::BufWriter::new(tokio::io::stdout())));
    let waits = Arc::new(Mutex::new(std::collections::HashMap::<
        String,
        oneshot::Sender<ToolResult>,
    >::new()));
    let mut lines = BufReader::new(tokio::io::stdin()).lines();
    let first = lines.next_line().await?.context("request required")?;
    if first.len() > MAX_BODY {
        bail!("request too large");
    }
    let req: Request = serde_json::from_str(&first)?;
    let wait_map = waits.clone();
    tokio::spawn(async move {
        while let Ok(Some(line)) = lines.next_line().await {
            if let Ok(result) = serde_json::from_str::<ToolResult>(&line) {
                if result.kind == "tool_result" {
                    if let Some(tx) = wait_map.lock().await.remove(&result.call_id) {
                        let _ = tx.send(result);
                    }
                }
            }
        }
    });
    if let Err(error) = run(req, out.clone(), waits).await {
        let mut writer = out.lock().await;
        if let Ok(bytes) = serde_json::to_vec(&Output::Error {
            message: error.to_string(),
        }) {
            let _ = writer.write_all(&bytes).await;
        }
        let _ = writer.write_all(b"\n").await;
        let _ = writer.flush().await;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn openai_conversion_preserves_bounded_image_parts() {
        let message: Message = serde_json::from_value(json!({
            "role": "user",
            "content": [
                { "type": "text", "text": "Read this" },
                { "type": "image", "data": "AQI=", "mimeType": "image/png" }
            ]
        }))
        .expect("fixture message");
        let converted = to_openai(&message);
        assert_eq!(
            converted["content"][0],
            json!({"type":"text","text":"Read this"})
        );
        assert_eq!(
            converted["content"][1],
            json!({"type":"image_url","image_url":{"url":"data:image/png;base64,AQI="}})
        );
    }

    #[test]
    fn local_base_accepts_magnitude_inference_path_and_strips_trailing_slash() {
        assert_eq!(
            local_base("http://127.0.0.1:10100/inference/v1/").unwrap(),
            "http://127.0.0.1:10100/inference/v1"
        );
        assert_eq!(
            local_base("http://localhost:10100/v1/").unwrap(),
            "http://localhost:10100/v1"
        );
    }

    #[test]
    fn local_base_keeps_query_hash_credentials_and_non_loopback_rejected() {
        for value in [
            "http://127.0.0.1:10100/inference/v1?x=1",
            "http://127.0.0.1:10100/inference/v1#x",
            "http://user@127.0.0.1:10100/inference/v1",
            "https://127.0.0.1:10100/inference/v1",
            "http://0.0.0.0:10100/inference/v1",
        ] {
            assert!(
                local_base(value).is_err(),
                "accepted unsafe endpoint: {value}"
            );
        }
    }
}
